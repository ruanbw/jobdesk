package resume

import (
	"bytes"
	"compress/flate"
	"compress/zlib"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	maxDecompressedStreamBytes = 32 << 20 // 单流解压上限 32MB 防解压炸弹
	maxCMapRangeEntries        = 65536
	// 全局资源预算：恶意 PDF 可靠大量小对象/区间在单流上限之下打满 CPU 与内存，
	// 任一超限即停止解析（返回已拿到的部分或空），不让解析器无限烧。
	maxPDFInputBytes        = 32 << 20
	maxPDFObjects           = 20000
	maxPDFTotalDecompressed = 64 << 20
	maxPDFOutputTextBytes   = 8 << 20
	maxCMapTotalEntries     = 65536
	maxCMapTokens           = 200000
	// 全部 CMap 保留条目上限：单 CMap 上限 65536 之外再卡总量，防大量小流各自解析满额后留存吃内存。
	// 取 512K 是因为导出 PDF 的常规/粗体字体满 BMP 区间各需 65536 条，两个字体就已 131072 条。
	maxCMapRetainedEntries = 1 << 19
	maxContentArrayDepth   = 64
	maxContentTokens       = 200000
	maxPDFDictScanBytes    = 256 << 10
)

type pdfObject struct {
	num    int
	gen    int
	body   []byte // 对象完整内容（不含 obj / endobj）
	dict   []byte // 对象顶层字典（含 << >>），可能为空
	stream []byte // 原始流字节，可能为空
	hasStr bool
}

type pdfCMap struct {
	entries  map[string]string
	codeLens []int // 降序排列的字节长度，如 [2, 1]
}

/** 内容流提取的全局预算：Form XObject 的 Do 递归此前只有深度上限，
 *  分支因子^深度可指数膨胀（每层重复解码+分词）。调用次数/总 token/总解码字节任一超限即截断。 */
type contentBudget struct {
	doCalls      int
	tokens       int
	decodedBytes int
}

const (
	maxFormDoCalls        = 2048
	maxContentTotalTokens = 2000000
)

func newPDFCMap() *pdfCMap {
	return &pdfCMap{entries: make(map[string]string)}
}

func (c *pdfCMap) add(src []byte, dst string) {
	// src/dst 长度也计入预算面：超长条目单个就能占大块内存，直接拒绝
	if len(src) == 0 || len(src) > 8 || dst == "" || len(dst) > 128 {
		return
	}
	key := string(src)
	if _, exists := c.entries[key]; !exists && len(c.entries) >= maxCMapTotalEntries {
		return
	}
	c.entries[key] = dst
}

func (c *pdfCMap) finalize() {
	lenSet := make(map[int]struct{})
	for k := range c.entries {
		lenSet[len(k)] = struct{}{}
	}
	c.codeLens = c.codeLens[:0]
	for l := range lenSet {
		c.codeLens = append(c.codeLens, l)
	}
	sort.Sort(sort.Reverse(sort.IntSlice(c.codeLens)))
}

func (c *pdfCMap) merge(other *pdfCMap) {
	if other == nil {
		return
	}
	for k, v := range other.entries {
		if len(c.entries) >= maxCMapTotalEntries {
			break
		}
		if _, exists := c.entries[k]; !exists {
			c.entries[k] = v
		}
	}
}

func (c *pdfCMap) decode(raw []byte) (string, bool) {
	if c == nil || len(c.entries) == 0 || len(raw) == 0 {
		return "", false
	}
	if len(c.codeLens) == 0 {
		c.finalize()
	}
	var out strings.Builder
	matched := 0
	for i := 0; i < len(raw); {
		found := false
		for _, cl := range c.codeLens {
			if i+cl <= len(raw) {
				if mapped, ok := c.entries[string(raw[i:i+cl])]; ok {
					out.WriteString(mapped)
					i += cl
					matched++
					found = true
					break
				}
			}
		}
		if !found {
			// 未命中的单字节按可打印 ASCII 保留，避免整段丢弃
			b := raw[i]
			if b >= 0x20 && b <= 0x7E {
				out.WriteByte(b)
			}
			i++
		}
	}
	return out.String(), matched > 0
}

// ExtractPDFText 对外暴露 PDF 文本提取，聊天附件等场景复用同一套解析。
func ExtractPDFText(data []byte) (string, error) { return extractPDFText(data) }

func extractPDFText(data []byte) (string, error) {
	if len(data) > maxPDFInputBytes {
		return "", errors.New("PDF 文件过大")
	}
	if !bytes.Contains(data[:min(len(data), 1024)], []byte("%PDF-")) {
		return "", errors.New("无效的 PDF 文件头")
	}

	pureText := extractPDFTextPureGo(data)
	best := pureText
	bestScore := scoreExtractedText(best)

	if !isAcceptableExtractedText(pureText) {
		for _, candidate := range extractPDFTextFallbacks(data) {
			if sc := scoreExtractedText(candidate); sc > bestScore {
				best = candidate
				bestScore = sc
			}
		}
	}

	// 候选只按分数比大小，而空正文分数为 0：几十个字母的 PDF 元数据（Producer、
	// 时间戳）就能胜出，于是扫描件被当成「有正文」存进库，反而永远走不到
	// 「可能是纯图片扫描件」的提示。这里统一卡一道闸。
	if !isAcceptableExtractedText(best) {
		return "", errors.New("未能从 PDF 中提取到有效文字：可能是纯图片扫描件，或文件已加密，请另存为文本后重试")
	}

	return best, nil
}

func extractPDFTextPureGo(data []byte) string {
	objects := parsePDFObjects(data)
	if len(objects) == 0 {
		return ""
	}

	cmapsByObj := make(map[int]*pdfCMap)
	globalCMap := newPDFCMap()
	totalCMapEntries := 0
	totalDecompressed := 0

	for num, obj := range objects {
		if !obj.hasStr {
			continue
		}
		decoded, err := decodePDFStream(obj.dict, obj.stream, objects)
		if err != nil || len(decoded) == 0 {
			continue
		}
		totalDecompressed += len(decoded)
		if totalDecompressed > maxPDFTotalDecompressed {
			break
		}
		if bytes.Contains(decoded, []byte("beginbfchar")) || bytes.Contains(decoded, []byte("beginbfrange")) {
			// 全局条目预算跨全部 CMap 累计：此前每个 CMap 各自拿一份 65536 额度，
			// 两万个小流就能解析出 GB 级映射表（merge 的封顶拦不住逐个留存的 cmapsByObj）。
			// 单个仍卡 65536，总保留量卡 maxCMapRetainedEntries（导出 PDF 两套字体的满区间映射约需 131072 条）。
			remaining := maxCMapTotalEntries
			if left := maxCMapRetainedEntries - totalCMapEntries; left < remaining {
				remaining = left
			}
			if remaining <= 0 {
				break
			}
			cm := parseToUnicodeCMap(decoded, remaining)
			totalCMapEntries += len(cm.entries)
			if len(cm.entries) > 0 {
				cmapsByObj[num] = cm
				globalCMap.merge(cm)
			}
		}
	}
	globalCMap.finalize()

	fontCMaps := make(map[int]*pdfCMap)
	for num, obj := range objects {
		if len(obj.dict) == 0 {
			continue
		}
		if ref, ok := dictRef(obj.dict, "ToUnicode"); ok {
			if cm, exists := cmapsByObj[ref]; exists {
				fontCMaps[num] = cm
			}
		}
	}
	// Type0 字体有时把 ToUnicode 放在自身或 DescendantFonts，兜底检查一次
	for num, obj := range objects {
		if _, ok := fontCMaps[num]; ok || len(obj.dict) == 0 {
			continue
		}
		for _, desc := range dictRefList(obj.dict, "DescendantFonts") {
			if cm, exists := fontCMaps[desc]; exists {
				fontCMaps[num] = cm
				break
			}
		}
	}

	pages := collectPDFPages(objects)
	var out strings.Builder
	budget := &contentBudget{}
	// 解码缓存：多页共享同一内容流时只解压一次。旧实现每页重复解压同一条 32MB 流，
	// 总解压预算只在页内 break，页间照样放大成「页数 × 单流大小」的计算量。
	decodedCache := make(map[int][]byte)
	decodeObjectStream := func(num int, obj *pdfObject) ([]byte, bool) {
		if cached, ok := decodedCache[num]; ok {
			return cached, true
		}
		stream, err := decodePDFStream(obj.dict, obj.stream, objects)
		if err != nil || len(stream) == 0 {
			return nil, false
		}
		totalDecompressed += len(stream)
		if totalDecompressed > maxPDFTotalDecompressed {
			return nil, false
		}
		decodedCache[num] = stream
		return stream, true
	}

	decompressedExceeded := false
	if len(pages) > 0 {
		for _, page := range pages {
			if decompressedExceeded || totalDecompressed > maxPDFTotalDecompressed {
				break
			}
			pageFonts := resolvePageFonts(page.resDict, objects, fontCMaps)
			pageXObjs := resolvePageXObjects(page.resDict, objects)
			contentRefs := dictRefList(page.obj.dict, "Contents")
			var pageText strings.Builder
			for _, ref := range contentRefs {
				cObj, ok := objects[ref]
				if !ok || !cObj.hasStr {
					continue
				}
				stream, ok := decodeObjectStream(ref, cObj)
				if !ok {
					if totalDecompressed > maxPDFTotalDecompressed {
						decompressedExceeded = true
						break
					}
					continue
				}
				part := extractContentStreamText(stream, pageFonts, pageXObjs, globalCMap, objects, fontCMaps, 0, budget)
				if strings.TrimSpace(part) != "" {
					if pageText.Len() > 0 {
						pageText.WriteByte('\n')
					}
					pageText.WriteString(strings.TrimSpace(part))
				}
			}
			if pageText.Len() > 0 {
				if out.Len() > 0 {
					out.WriteString("\n\n")
				}
				out.WriteString(pageText.String())
			}
			if out.Len() > maxPDFOutputTextBytes {
				break
			}
		}
	}

	if strings.TrimSpace(out.String()) == "" {
		nums := make([]int, 0, len(objects))
		for num := range objects {
			nums = append(nums, num)
		}
		sort.Ints(nums)
		for _, num := range nums {
			obj := objects[num]
			if !obj.hasStr {
				continue
			}
			if _, isCMap := cmapsByObj[num]; isCMap {
				continue
			}
			if dictName(obj.dict, "Type") == "ObjStm" || dictName(obj.dict, "Type") == "XRef" {
				continue
			}
			if dictName(obj.dict, "Subtype") == "Image" {
				continue
			}
			if totalDecompressed > maxPDFTotalDecompressed {
				break
			}
			stream, ok := decodeObjectStream(num, obj)
			if !ok {
				continue
			}
			if out.Len() > maxPDFOutputTextBytes {
				break
			}
			if !bytes.Contains(stream, []byte("BT")) && !bytes.Contains(stream, []byte("Tj")) && !bytes.Contains(stream, []byte("TJ")) {
				continue
			}
			part := extractContentStreamText(stream, nil, nil, globalCMap, objects, fontCMaps, 0, budget)
			if strings.TrimSpace(part) != "" {
				if out.Len() > 0 {
					out.WriteByte('\n')
				}
				out.WriteString(strings.TrimSpace(part))
			}
		}
	}

	text := out.String()
	if len(text) > maxPDFOutputTextBytes {
		text = text[:maxPDFOutputTextBytes]
		for len(text) > 0 && !utf8.ValidString(text) {
			text = text[:len(text)-1]
		}
	}
	return cleanExtractedPDFText(text)
}

func parsePDFObjects(data []byte) map[int]*pdfObject {
	objects := make(map[int]*pdfObject)
	n := len(data)
	i := 0

	for i < n {
		num, gen, afterObj, ok := matchObjHeader(data, i)
		if !ok {
			i++
			continue
		}

		pos := skipPDFWhitespace(data, afterObj)
		var dict []byte
		if pos+1 < n && data[pos] == '<' && data[pos+1] == '<' {
			endDict := findMatchingDictEnd(data, pos)
			if endDict > pos {
				dict = data[pos:endDict]
				pos = skipPDFWhitespace(data, endDict)
			}
		}

		var streamData []byte
		hasStream := false
		if bytes.HasPrefix(data[pos:], []byte("stream")) && (pos+6 == n || isPDFWhitespace(data[pos+6])) {
			sStart := pos + 6
			if sStart < n && data[sStart] == '\r' {
				sStart++
			}
			if sStart < n && data[sStart] == '\n' {
				sStart++
			}
			sEnd := -1
			// 先判 length <= n-sStart 而不是 sStart+length <= n：Length 接近 int 上限时加法会回绕为负、绕过检查后在负下标 panic
			if length, ok := dictInt(dict, "Length"); ok && length >= 0 && sStart <= n && length <= n-sStart {
				check := skipPDFWhitespace(data, sStart+length)
				if bytes.HasPrefix(data[check:], []byte("endstream")) {
					sEnd = sStart + length
					pos = check + len("endstream")
				}
			}
			if sEnd < 0 {
				if idx := bytes.Index(data[sStart:], []byte("endstream")); idx >= 0 {
					sEnd = sStart + idx
					pos = sEnd + len("endstream")
					// 去除紧邻 endstream 前的单个 EOL
					if sEnd > sStart && data[sEnd-1] == '\n' {
						sEnd--
						if sEnd > sStart && data[sEnd-1] == '\r' {
							sEnd--
						}
					} else if sEnd > sStart && data[sEnd-1] == '\r' {
						sEnd--
					}
				}
			}
			if sEnd >= sStart {
				streamData = data[sStart:sEnd]
				hasStream = true
			}
		}

		endObjRel := bytes.Index(data[pos:], []byte("endobj"))
		var bodyEnd int
		if endObjRel >= 0 {
			bodyEnd = pos + endObjRel
			i = bodyEnd + len("endobj")
		} else {
			// 找不到 endobj 时本对象延到文件尾并停止扫描：逐个 4KB 前进的对象
			// 会让每一步都从当前位置重扫剩余全文（二次方），且多半是损坏文件。
			bodyEnd = n
			i = n
		}

		body := data[afterObj:bodyEnd]
		if len(dict) == 0 {
			if ds := bytes.Index(body, []byte("<<")); ds >= 0 {
				if de := findMatchingDictEnd(body, ds); de > ds {
					dict = body[ds:de]
				}
			}
		}

		objects[num] = &pdfObject{
			num:    num,
			gen:    gen,
			body:   body,
			dict:   dict,
			stream: streamData,
			hasStr: hasStream,
		}
		if len(objects) >= maxPDFObjects {
			break
		}
	}

	var objStms []*pdfObject
	for _, obj := range objects {
		if obj.hasStr && dictName(obj.dict, "Type") == "ObjStm" {
			objStms = append(objStms, obj)
		}
	}
	objStmDecompressed := 0
	for _, stm := range objStms {
		count, okN := dictInt(stm.dict, "N")
		first, okF := dictInt(stm.dict, "First")
		if !okN || !okF || count <= 0 || first <= 0 || count > maxPDFObjects {
			continue
		}
		decoded, err := decodePDFStream(stm.dict, stm.stream, objects)
		if err != nil || first > len(decoded) {
			continue
		}
		objStmDecompressed += len(decoded)
		if objStmDecompressed > maxPDFTotalDecompressed {
			break
		}
		// 表头只增量读取前 2N 个整数：整段 Fields 会对 32MB 表头物化数百万 token，与 N<=20000 的上限脱节
		headerFields := make([]string, 0, count*2)
		for i := 0; i < first && len(headerFields) < count*2; {
			for i < first && isPDFWhitespace(decoded[i]) {
				i++
			}
			if i >= first {
				break
			}
			j := i
			for j < first && !isPDFWhitespace(decoded[j]) {
				j++
			}
			headerFields = append(headerFields, string(decoded[i:j]))
			i = j
		}
		if len(headerFields) < count*2 {
			continue
		}
		type entry struct {
			num int
			off int
		}
		entries := make([]entry, 0, count)
		prevOff := -1
		for k := 0; k < count; k++ {
			oNum, err1 := strconv.Atoi(headerFields[k*2])
			oOff, err2 := strconv.Atoi(headerFields[k*2+1])
			// 偏移必须严格递增：旧实现允许交替 0/大偏移，同一大区间被反复切出拷贝存入对象表（内存放大）
			if err1 != nil || err2 != nil || oOff <= prevOff || first+oOff > len(decoded) {
				continue
			}
			prevOff = oOff
			entries = append(entries, entry{num: oNum, off: oOff})
		}
		for k, e := range entries {
			start := first + e.off
			end := len(decoded)
			if k+1 < len(entries) {
				end = first + entries[k+1].off
			}
			if start < 0 || start >= end || end > len(decoded) {
				continue
			}
			if _, exists := objects[e.num]; exists {
				continue
			}
			// 拷贝总量计入同一预算：每个对象至多拷贝一次、区间互不重叠，总量不超过解压缓冲本身
			objStmDecompressed += end - start
			if objStmDecompressed > maxPDFTotalDecompressed {
				break
			}
			// 必须拷贝：切片会钉住整个 ObjStm 解压缓冲，多个大 ObjStm 各钉一份 32MB
			body := append([]byte(nil), bytes.TrimSpace(decoded[start:end])...)
			var dict []byte
			if ds := bytes.Index(body, []byte("<<")); ds >= 0 {
				if de := findMatchingDictEnd(body, ds); de > ds {
					dict = body[ds:de]
				}
			}
			objects[e.num] = &pdfObject{
				num:  e.num,
				body: body,
				dict: dict,
			}
			if len(objects) >= maxPDFObjects {
				break
			}
		}
		if len(objects) >= maxPDFObjects {
			break
		}
	}

	return objects
}

func matchObjHeader(data []byte, pos int) (num, gen, after int, ok bool) {
	n := len(data)
	if pos >= n || data[pos] < '0' || data[pos] > '9' {
		return 0, 0, 0, false
	}
	if pos > 0 && !isPDFWhitespace(data[pos-1]) && !isPDFDelimiter(data[pos-1]) {
		return 0, 0, 0, false
	}
	p := pos
	for p < n && data[p] >= '0' && data[p] <= '9' {
		p++
	}
	if p == pos || p-pos > 9 {
		return 0, 0, 0, false
	}
	numVal, err := strconv.Atoi(string(data[pos:p]))
	if err != nil {
		return 0, 0, 0, false
	}
	p2 := skipPDFWhitespace(data, p)
	if p2 == p {
		return 0, 0, 0, false
	}
	gStart := p2
	for p2 < n && data[p2] >= '0' && data[p2] <= '9' {
		p2++
	}
	if p2 == gStart || p2-gStart > 6 {
		return 0, 0, 0, false
	}
	genVal, err := strconv.Atoi(string(data[gStart:p2]))
	if err != nil {
		return 0, 0, 0, false
	}
	p3 := skipPDFWhitespace(data, p2)
	if p3 == p2 || !bytes.HasPrefix(data[p3:], []byte("obj")) {
		return 0, 0, 0, false
	}
	end := p3 + 3
	if end < n && !isPDFWhitespace(data[end]) && !isPDFDelimiter(data[end]) {
		return 0, 0, 0, false
	}
	return numVal, genVal, end, true
}

func findMatchingDictEnd(data []byte, start int) int {
	n := len(data)
	// 有界扫描：未闭合的 << 若扫到文件尾，每个 obj 头都重复全文件扫描即成二次方。
	// 合法字典远小于此上限；超限视为未闭合。
	if limit := start + maxPDFDictScanBytes; limit < n {
		n = limit
	}
	depth := 0
	for i := start; i < n; i++ {
		switch data[i] {
		case '(':
			i = skipLiteralString(data, i) - 1
		case '%':
			for i < n && data[i] != '\n' && data[i] != '\r' {
				i++
			}
		case '<':
			if i+1 < n && data[i+1] == '<' {
				depth++
				i++
			}
		case '>':
			if i+1 < n && data[i+1] == '>' {
				depth--
				i++
				if depth == 0 {
					return i + 1
				}
			}
		}
	}
	return -1
}

func skipLiteralString(data []byte, start int) int {
	n := len(data)
	depth := 0
	for i := start; i < n; i++ {
		switch data[i] {
		case '\\':
			i++ // 跳过转义字符
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				return i + 1
			}
		}
	}
	return n
}

func skipPDFWhitespace(data []byte, pos int) int {
	for pos < len(data) && isPDFWhitespace(data[pos]) {
		pos++
	}
	return pos
}

func isPDFWhitespace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n' || b == '\f' || b == 0
}

func isPDFDelimiter(b byte) bool {
	switch b {
	case '(', ')', '<', '>', '[', ']', '{', '}', '/', '%':
		return true
	}
	return false
}

func decodePDFStream(dict, raw []byte, objects map[int]*pdfObject) ([]byte, error) {
	filters := dictFilters(dict)
	cur := raw
	for _, filter := range filters {
		switch filter {
		case "FlateDecode", "Fl":
			out, err := inflateStream(cur)
			if err != nil {
				return nil, err
			}
			cur = applyPredictorIfNeeded(dict, out)
		case "ASCIIHexDecode", "AHx":
			cur = decodeASCIIHex(cur)
		case "ASCII85Decode", "A85":
			out, err := decodeASCII85(cur)
			if err != nil {
				return nil, err
			}
			cur = out
		case "":
		default:
			// 未实现的滤镜（如 DCTDecode 图像流），跳过
			return nil, fmt.Errorf("unsupported filter %s", filter)
		}
		// 每个滤镜阶段统一卡上限：此前只有 Flate 限长，ASCII85 的 'z' 膨胀（1→4 字节）可绕过单流上限
		if len(cur) > maxDecompressedStreamBytes {
			return nil, errors.New("PDF 流解压后超过大小上限")
		}
	}
	return cur, nil
}

func inflateStream(raw []byte) ([]byte, error) {
	trimmed := bytes.TrimLeft(raw, " \t\r\n")
	if len(trimmed) == 0 {
		return nil, nil
	}
	if zr, err := zlib.NewReader(bytes.NewReader(trimmed)); err == nil {
		defer zr.Close()
		out, rErr := io.ReadAll(io.LimitReader(zr, maxDecompressedStreamBytes+1))
		if len(out) > maxDecompressedStreamBytes {
			return nil, errors.New("PDF 流解压后超过大小上限")
		}
		if len(out) > 0 || rErr == nil {
			return out, nil
		}
	}
	// 部分 PDF 流缺少 zlib 头，回退 raw flate
	fr := flate.NewReader(bytes.NewReader(trimmed))
	defer fr.Close()
	out, err := io.ReadAll(io.LimitReader(fr, maxDecompressedStreamBytes+1))
	if len(out) > maxDecompressedStreamBytes {
		return nil, errors.New("PDF 流解压后超过大小上限")
	}
	if len(out) > 0 {
		return out, nil
	}
	return nil, err
}

func applyPredictorIfNeeded(dict, data []byte) []byte {
	parms := dictSubDict(dict, "DecodeParms")
	if len(parms) == 0 {
		return data
	}
	predictor, ok := dictInt(parms, "Predictor")
	if !ok || predictor <= 1 {
		return data
	}
	columns, ok := dictInt(parms, "Columns")
	if !ok || columns <= 0 {
		columns = 1
	}
	colors, ok := dictInt(parms, "Colors")
	if !ok || colors <= 0 {
		colors = 1
	}
	bpc, ok := dictInt(parms, "BitsPerComponent")
	if !ok || bpc <= 0 {
		bpc = 8
	}
	// 参数范围校验 + int64 checked 乘法：Columns 填到 2^61 量级时 (Columns*Colors*BPC+7)/8 会溢出成 0 或负数，
	// 行循环永不前进（死循环占满一核）或负下标 panic。合法 PDF 的列数远小于 100 万、颜色分量不超过 32。
	if colors > 32 || bpc > 16 || columns > 1<<20 {
		return data
	}
	rawRowBits := int64(columns) * int64(colors) * int64(bpc)
	rowBytes := int((rawRowBits + 7) / 8)
	bpp := int((int64(colors)*int64(bpc) + 7) / 8)
	if rowBytes <= 0 || bpp < 1 || bpp > rowBytes || rowBytes > maxDecompressedStreamBytes {
		return data
	}

	if predictor == 2 {
		// TIFF Predictor 2
		out := make([]byte, len(data))
		copy(out, data)
		for rowStart := 0; rowStart+rowBytes <= len(out); rowStart += rowBytes {
			for x := bpp; x < rowBytes; x++ {
				out[rowStart+x] += out[rowStart+x-bpp]
			}
		}
		return out
	}

	if predictor >= 10 && predictor <= 15 {
		// PNG Predictor：每行前有 1 字节滤镜类型
		stride := rowBytes + 1
		if stride <= 1 || len(data) < stride {
			return data
		}
		rows := len(data) / stride
		out := make([]byte, 0, rows*rowBytes)
		prev := make([]byte, rowBytes)
		cur := make([]byte, rowBytes)
		for r := 0; r < rows; r++ {
			row := data[r*stride : (r+1)*stride]
			filterType := row[0]
			src := row[1:]
			for x := 0; x < rowBytes; x++ {
				var left, up, upLeft byte
				if x >= bpp {
					left = cur[x-bpp]
					upLeft = prev[x-bpp]
				}
				up = prev[x]
				switch filterType {
				case 0:
					cur[x] = src[x]
				case 1:
					cur[x] = src[x] + left
				case 2:
					cur[x] = src[x] + up
				case 3:
					cur[x] = src[x] + byte((int(left)+int(up))/2)
				case 4:
					cur[x] = src[x] + paethPredictor(left, up, upLeft)
				default:
					cur[x] = src[x]
				}
			}
			out = append(out, cur...)
			copy(prev, cur)
		}
		return out
	}

	return data
}

func paethPredictor(a, b, c byte) byte {
	pa := int(b) - int(c)
	pb := int(a) - int(c)
	pc := pa + pb
	if pa < 0 {
		pa = -pa
	}
	if pb < 0 {
		pb = -pb
	}
	if pc < 0 {
		pc = -pc
	}
	if pa <= pb && pa <= pc {
		return a
	}
	if pb <= pc {
		return b
	}
	return c
}

func decodeASCIIHex(raw []byte) []byte {
	var clean []byte
	for _, b := range raw {
		if b == '>' {
			break
		}
		if (b >= '0' && b <= '9') || (b >= 'a' && b <= 'f') || (b >= 'A' && b <= 'F') {
			clean = append(clean, b)
		}
	}
	if len(clean)%2 == 1 {
		clean = append(clean, '0')
	}
	out := make([]byte, len(clean)/2)
	_, _ = hex.Decode(out, clean)
	return out
}

func decodeASCII85(raw []byte) ([]byte, error) {
	var out bytes.Buffer
	var group [5]byte
	count := 0
	for i := 0; i < len(raw); i++ {
		b := raw[i]
		if isPDFWhitespace(b) {
			continue
		}
		if b == '~' && i+1 < len(raw) && raw[i+1] == '>' {
			break
		}
		if b == 'z' && count == 0 {
			out.Write([]byte{0, 0, 0, 0})
			continue
		}
		if b < '!' || b > 'u' {
			return nil, errors.New("invalid ASCII85 byte")
		}
		group[count] = b - '!'
		count++
		if count == 5 {
			var v uint32
			for k := 0; k < 5; k++ {
				v = v*85 + uint32(group[k])
			}
			out.Write([]byte{byte(v >> 24), byte(v >> 16), byte(v >> 8), byte(v)})
			count = 0
		}
	}
	if count > 1 {
		for k := count; k < 5; k++ {
			group[k] = 84
		}
		var v uint32
		for k := 0; k < 5; k++ {
			v = v*85 + uint32(group[k])
		}
		tmp := [4]byte{byte(v >> 24), byte(v >> 16), byte(v >> 8), byte(v)}
		out.Write(tmp[:count-1])
	}
	return out.Bytes(), nil
}

func dictValueSlice(dict []byte, key string) []byte {
	if len(dict) < 4 {
		return nil
	}
	inner := dict
	if bytes.HasPrefix(inner, []byte("<<")) && bytes.HasSuffix(inner, []byte(">>")) {
		inner = inner[2 : len(inner)-2]
	}
	target := "/" + key
	n := len(inner)
	depth := 0
	for i := 0; i < n; i++ {
		switch inner[i] {
		case '(':
			i = skipLiteralString(inner, i) - 1
		case '<':
			if i+1 < n && inner[i+1] == '<' {
				depth++
				i++
			}
		case '>':
			if i+1 < n && inner[i+1] == '>' {
				depth--
				i++
			}
		case '/':
			if depth == 0 && bytes.HasPrefix(inner[i:], []byte(target)) {
				after := i + len(target)
				if after == n || isPDFWhitespace(inner[after]) || isPDFDelimiter(inner[after]) {
					valStart := skipPDFWhitespace(inner, after)
					return inner[valStart:]
				}
			}
		}
	}
	return nil
}

func dictName(dict []byte, key string) string {
	v := dictValueSlice(dict, key)
	if len(v) < 2 || v[0] != '/' {
		return ""
	}
	end := 1
	for end < len(v) && !isPDFWhitespace(v[end]) && !isPDFDelimiter(v[end]) {
		end++
	}
	return string(v[1:end])
}

func dictInt(dict []byte, key string) (int, bool) {
	v := dictValueSlice(dict, key)
	if len(v) == 0 {
		return 0, false
	}
	end := 0
	if v[0] == '-' || v[0] == '+' {
		end++
	}
	for end < len(v) && v[end] >= '0' && v[end] <= '9' {
		end++
	}
	if end == 0 {
		return 0, false
	}
	after := skipPDFWhitespace(v, end)
	if after < len(v) && v[after] >= '0' && v[after] <= '9' {
		p := after
		for p < len(v) && v[p] >= '0' && v[p] <= '9' {
			p++
		}
		p2 := skipPDFWhitespace(v, p)
		if p2 < len(v) && v[p2] == 'R' {
			return 0, false
		}
	}
	val, err := strconv.Atoi(string(v[:end]))
	return val, err == nil
}

var refRe = regexp.MustCompile(`^(\d+)\s+\d+\s+R\b`)
var anyRefRe = regexp.MustCompile(`(\d+)\s+\d+\s+R\b`)

func dictRef(dict []byte, key string) (int, bool) {
	v := dictValueSlice(dict, key)
	if len(v) == 0 {
		return 0, false
	}
	m := refRe.FindSubmatch(v)
	if len(m) != 2 {
		return 0, false
	}
	num, err := strconv.Atoi(string(m[1]))
	return num, err == nil
}

func dictRefList(dict []byte, key string) []int {
	v := dictValueSlice(dict, key)
	if len(v) == 0 {
		return nil
	}
	if v[0] == '[' {
		end := findMatchingBracketEnd(v, 0)
		if end <= 0 {
			return nil
		}
		matches := anyRefRe.FindAllSubmatch(v[1:end-1], -1)
		out := make([]int, 0, len(matches))
		for _, m := range matches {
			if num, err := strconv.Atoi(string(m[1])); err == nil {
				out = append(out, num)
			}
		}
		return out
	}
	if num, ok := dictRef(dict, key); ok {
		return []int{num}
	}
	return nil
}

func dictSubDict(dict []byte, key string) []byte {
	v := dictValueSlice(dict, key)
	if len(v) < 4 || v[0] != '<' || v[1] != '<' {
		return nil
	}
	end := findMatchingDictEnd(v, 0)
	if end <= 0 {
		return nil
	}
	return v[:end]
}

func dictFilters(dict []byte) []string {
	v := dictValueSlice(dict, "Filter")
	if len(v) == 0 {
		return nil
	}
	if v[0] == '/' {
		end := 1
		for end < len(v) && !isPDFWhitespace(v[end]) && !isPDFDelimiter(v[end]) {
			end++
		}
		return []string{string(v[1:end])}
	}
	if v[0] == '[' {
		end := findMatchingBracketEnd(v, 0)
		if end <= 0 {
			return nil
		}
		var out []string
		arr := v[1 : end-1]
		for i := 0; i < len(arr); i++ {
			if arr[i] == '/' {
				j := i + 1
				for j < len(arr) && !isPDFWhitespace(arr[j]) && !isPDFDelimiter(arr[j]) {
					j++
				}
				out = append(out, string(arr[i+1:j]))
				i = j - 1
			}
		}
		return out
	}
	return nil
}

func findMatchingBracketEnd(data []byte, start int) int {
	depth := 0
	for i := start; i < len(data); i++ {
		switch data[i] {
		case '(':
			i = skipLiteralString(data, i) - 1
		case '[':
			depth++
		case ']':
			depth--
			if depth == 0 {
				return i + 1
			}
		}
	}
	return -1
}

/** entryLimit 为本 CMap 可新增的条目上限（由调用方按全局保留预算算出）；<0 视为不限（钳到单 CMap 上限），==0 直接返回空表。 */
func parseToUnicodeCMap(data []byte, entryLimit int) *pdfCMap {
	if entryLimit < 0 || entryLimit > maxCMapTotalEntries {
		entryLimit = maxCMapTotalEntries
	}
	cm := newPDFCMap()
	tokens := tokenizeCMap(data)

	for i := 0; i < len(tokens); i++ {
		if len(cm.entries) >= entryLimit {
			break
		}
		switch tokens[i] {
		case "beginbfchar":
			i++
			for i+1 < len(tokens) && tokens[i] != "endbfchar" && len(cm.entries) < entryLimit {
				srcHex := tokens[i]
				dstHex := tokens[i+1]
				if strings.HasPrefix(srcHex, "<") && strings.HasPrefix(dstHex, "<") {
					src := decodeHexToken(srcHex)
					dst := decodeCMapUTF16(decodeHexToken(dstHex))
					cm.add(src, dst)
					i += 2
				} else {
					i++
				}
			}
		case "beginbfrange":
			i++
			for i+2 < len(tokens) && tokens[i] != "endbfrange" {
				startTok := tokens[i]
				endTok := tokens[i+1]
				thirdTok := tokens[i+2]
				if !strings.HasPrefix(startTok, "<") || !strings.HasPrefix(endTok, "<") {
					i++
					continue
				}
				startBytes := decodeHexToken(startTok)
				endBytes := decodeHexToken(endTok)
				if len(startBytes) == 0 || len(startBytes) != len(endBytes) {
					i += 3
					continue
				}
				startVal := bytesToUint64(startBytes)
				endVal := bytesToUint64(endBytes)
				if endVal < startVal || endVal-startVal > maxCMapRangeEntries {
					i += 3
					continue
				}

				if thirdTok == "[" {
					// <start> <end> [ <dst1> <dst2> ... ]
					i += 3
					cur := startVal
					for i < len(tokens) && tokens[i] != "]" {
						if strings.HasPrefix(tokens[i], "<") && cur <= endVal && len(cm.entries) < entryLimit {
							src := uint64ToBytes(cur, len(startBytes))
							dst := decodeCMapUTF16(decodeHexToken(tokens[i]))
							cm.add(src, dst)
							cur++
						}
						i++
					}
					if i < len(tokens) && tokens[i] == "]" {
						i++
					}
				} else if strings.HasPrefix(thirdTok, "<") {
					// <start> <end> <dstStart>
					dstBytes := decodeHexToken(thirdTok)
					if len(dstBytes) > 0 {
						baseDst := make([]byte, len(dstBytes))
						copy(baseDst, dstBytes)
						for code := startVal; code <= endVal && len(cm.entries) < entryLimit; code++ {
							src := uint64ToBytes(code, len(startBytes))
							cm.add(src, decodeCMapUTF16(baseDst))
							incrementBigEndian(baseDst)
						}
					}
					i += 3
				} else {
					i += 3
				}
			}
		}
	}

	cm.finalize()
	return cm
}

func tokenizeCMap(data []byte) []string {
	var tokens []string
	push := func(tok string) {
		if len(tokens) < maxCMapTokens {
			tokens = append(tokens, tok)
		}
	}
	n := len(data)
	for i := 0; i < n; {
		b := data[i]
		if isPDFWhitespace(b) {
			i++
			continue
		}
		if b == '%' {
			for i < n && data[i] != '\n' && data[i] != '\r' {
				i++
			}
			continue
		}
		if b == '<' {
			if i+1 < n && data[i+1] == '<' {
				push("<<")
				i += 2
				continue
			}
			j := i + 1
			for j < n && data[j] != '>' {
				j++
			}
			if j < n {
				j++
			}
			push(string(data[i:j]))
			i = j
			continue
		}
		if b == '>' && i+1 < n && data[i+1] == '>' {
			push(">>")
			i += 2
			continue
		}
		if b == '[' || b == ']' {
			push(string(b))
			i++
			continue
		}
		j := i
		for j < n && !isPDFWhitespace(data[j]) && !isPDFDelimiter(data[j]) {
			j++
		}
		if j == i {
			i++
			continue
		}
		push(string(data[i:j]))
		i = j
	}
	return tokens
}

func decodeHexToken(tok string) []byte {
	inner := strings.TrimPrefix(tok, "<")
	inner = strings.TrimSuffix(inner, ">")
	var clean []byte
	for i := 0; i < len(inner); i++ {
		c := inner[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') {
			clean = append(clean, c)
		}
	}
	if len(clean)%2 == 1 {
		clean = append(clean, '0')
	}
	out := make([]byte, len(clean)/2)
	_, _ = hex.Decode(out, clean)
	return out
}

func decodeCMapUTF16(b []byte) string {
	if len(b) == 0 {
		return ""
	}
	if len(b) == 1 {
		return string(rune(b[0]))
	}
	if len(b)%2 == 1 {
		padded := append([]byte{0}, b...)
		b = padded
	}
	u16 := make([]uint16, len(b)/2)
	for i := 0; i < len(u16); i++ {
		u16[i] = uint16(b[i*2])<<8 | uint16(b[i*2+1])
	}
	return string(utf16.Decode(u16))
}

func bytesToUint64(b []byte) uint64 {
	var v uint64
	for _, x := range b {
		v = (v << 8) | uint64(x)
	}
	return v
}

func uint64ToBytes(v uint64, length int) []byte {
	out := make([]byte, length)
	for i := length - 1; i >= 0; i-- {
		out[i] = byte(v & 0xFF)
		v >>= 8
	}
	return out
}

func incrementBigEndian(b []byte) {
	for i := len(b) - 1; i >= 0; i-- {
		b[i]++
		if b[i] != 0 {
			break
		}
	}
}

type pdfPageInfo struct {
	obj     *pdfObject
	resDict []byte
}

func collectPDFPages(objects map[int]*pdfObject) []pdfPageInfo {
	var rootPagesNum int
	for _, obj := range objects {
		if dictName(obj.dict, "Type") == "Catalog" {
			if ref, ok := dictRef(obj.dict, "Pages"); ok {
				rootPagesNum = ref
				break
			}
		}
	}
	if rootPagesNum == 0 {
		for num, obj := range objects {
			if dictName(obj.dict, "Type") == "Pages" && len(dictValueSlice(obj.dict, "Parent")) == 0 {
				rootPagesNum = num
				break
			}
		}
	}

	var pages []pdfPageInfo
	visited := make(map[int]bool)

	var walk func(num int, inheritedRes []byte)
	walk = func(num int, inheritedRes []byte) {
		if visited[num] {
			return
		}
		visited[num] = true
		obj, ok := objects[num]
		if !ok {
			return
		}
		res := resolveDictOrRef(obj.dict, "Resources", objects)
		if len(res) == 0 {
			res = inheritedRes
		}
		typ := dictName(obj.dict, "Type")
		if typ == "Pages" {
			for _, kid := range dictRefList(obj.dict, "Kids") {
				walk(kid, res)
			}
			return
		}
		if typ == "Page" || len(dictValueSlice(obj.dict, "Contents")) > 0 {
			pages = append(pages, pdfPageInfo{obj: obj, resDict: res})
		}
	}

	if rootPagesNum != 0 {
		walk(rootPagesNum, nil)
	}

	if len(pages) == 0 {
		nums := make([]int, 0, len(objects))
		for num := range objects {
			nums = append(nums, num)
		}
		sort.Ints(nums)
		for _, num := range nums {
			obj := objects[num]
			if dictName(obj.dict, "Type") == "Page" {
				res := resolveDictOrRef(obj.dict, "Resources", objects)
				pages = append(pages, pdfPageInfo{obj: obj, resDict: res})
			}
		}
	}

	return pages
}

func resolveDictOrRef(dict []byte, key string, objects map[int]*pdfObject) []byte {
	if sub := dictSubDict(dict, key); len(sub) > 0 {
		return sub
	}
	if ref, ok := dictRef(dict, key); ok {
		if target, exists := objects[ref]; exists {
			return target.dict
		}
	}
	return nil
}

func resolvePageFonts(resDict []byte, objects map[int]*pdfObject, fontCMaps map[int]*pdfCMap) map[string]*pdfCMap {
	fontDict := resolveDictOrRef(resDict, "Font", objects)
	if len(fontDict) == 0 {
		return nil
	}
	refs := parseNameRefDict(fontDict)
	out := make(map[string]*pdfCMap, len(refs))
	for name, objNum := range refs {
		// 即使该字体没有 ToUnicode（值为 nil）也记录键名，避免普通 ASCII 字体误落入全局 CMap
		out[name] = fontCMaps[objNum]
	}
	return out
}

func resolvePageXObjects(resDict []byte, objects map[int]*pdfObject) map[string]int {
	xobjDict := resolveDictOrRef(resDict, "XObject", objects)
	if len(xobjDict) == 0 {
		return nil
	}
	return parseNameRefDict(xobjDict)
}

var nameRefPairRe = regexp.MustCompile(`/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R\b`)

func parseNameRefDict(dict []byte) map[string]int {
	matches := nameRefPairRe.FindAllSubmatch(dict, -1)
	out := make(map[string]int, len(matches))
	for _, m := range matches {
		if num, err := strconv.Atoi(string(m[2])); err == nil {
			out[string(m[1])] = num
		}
	}
	return out
}

type csTokKind int

const (
	csTokOp csTokKind = iota
	csTokNum
	csTokName
	csTokStr
	csTokArray
)

type csToken struct {
	kind  csTokKind
	str   string
	raw   []byte
	num   float64
	array []csToken
}

func tokenizeContentStream(data []byte) []csToken {
	var tokens []csToken
	n := len(data)
	for i := 0; i < n; {
		tok, next, ok := nextContentToken(data, i, 0)
		if !ok {
			break
		}
		tokens = append(tokens, tok)
		if len(tokens) >= maxContentTokens {
			break
		}
		i = next
	}
	return tokens
}

func nextContentToken(data []byte, i int, depth int) (csToken, int, bool) {
	n := len(data)
	for i < n {
		if isPDFWhitespace(data[i]) {
			i++
			continue
		}
		if data[i] == '%' {
			for i < n && data[i] != '\n' && data[i] != '\r' {
				i++
			}
			continue
		}
		break
	}
	if i >= n {
		return csToken{}, n, false
	}

	switch data[i] {
	case '(':
		raw, next := parsePDFLiteralString(data, i)
		return csToken{kind: csTokStr, raw: raw}, next, true
	case '<':
		if i+1 < n && data[i+1] == '<' {
			end := findMatchingDictEnd(data, i)
			if end < 0 {
				return csToken{kind: csTokOp, str: "<<"}, i + 2, true
			}
			return csToken{kind: csTokOp, str: string(data[i:end])}, end, true
		}
		j := i + 1
		for j < n && data[j] != '>' {
			j++
		}
		hexRaw := decodeHexToken(string(data[i:min(j+1, n)]))
		if j < n {
			j++
		}
		return csToken{kind: csTokStr, raw: hexRaw}, j, true
	case '[':
		if depth >= maxContentArrayDepth {
			// 嵌套数组深度无上限会递归爆栈（fatal 不可恢复）：超限当普通记号消费一个字符继续解析
			return csToken{kind: csTokOp, str: "["}, i + 1, true
		}
		var elems []csToken
		j := i + 1
		for j < n {
			j = skipPDFWhitespace(data, j)
			if j >= n {
				break
			}
			if data[j] == ']' {
				j++
				break
			}
			elem, next, ok := nextContentToken(data, j, depth+1)
			if !ok {
				break
			}
			elems = append(elems, elem)
			if len(elems) >= maxContentTokens {
				break
			}
			j = next
		}
		return csToken{kind: csTokArray, array: elems}, j, true
	case '/':
		j := i + 1
		for j < n && !isPDFWhitespace(data[j]) && !isPDFDelimiter(data[j]) {
			j++
		}
		return csToken{kind: csTokName, str: string(data[i+1 : j])}, j, true
	case ']', '>', '{', '}':
		return csToken{kind: csTokOp, str: string(data[i])}, i + 1, true
	default:
		j := i
		for j < n && !isPDFWhitespace(data[j]) && !isPDFDelimiter(data[j]) {
			j++
		}
		word := string(data[i:j])
		if f, err := strconv.ParseFloat(word, 64); err == nil {
			return csToken{kind: csTokNum, num: f, str: word}, j, true
		}
		return csToken{kind: csTokOp, str: word}, j, true
	}
}

func parsePDFLiteralString(data []byte, start int) ([]byte, int) {
	n := len(data)
	var out []byte
	depth := 0
	i := start
	for i < n {
		b := data[i]
		if b == '(' {
			if depth > 0 {
				out = append(out, '(')
			}
			depth++
			i++
			continue
		}
		if b == ')' {
			depth--
			i++
			if depth == 0 {
				return out, i
			}
			out = append(out, ')')
			continue
		}
		if b == '\\' && i+1 < n {
			i++
			next := data[i]
			switch next {
			case 'n':
				out = append(out, '\n')
				i++
			case 'r':
				out = append(out, '\r')
				i++
			case 't':
				out = append(out, '\t')
				i++
			case 'b':
				out = append(out, '\b')
				i++
			case 'f':
				out = append(out, '\f')
				i++
			case '(', ')', '\\':
				out = append(out, next)
				i++
			case '\r':
				i++
				if i < n && data[i] == '\n' {
					i++
				}
			case '\n':
				i++
			default:
				if next >= '0' && next <= '7' {
					octVal := int(next - '0')
					i++
					for k := 0; k < 2 && i < n && data[i] >= '0' && data[i] <= '7'; k++ {
						octVal = octVal*8 + int(data[i]-'0')
						i++
					}
					out = append(out, byte(octVal&0xFF))
				} else {
					out = append(out, next)
					i++
				}
			}
			continue
		}
		out = append(out, b)
		i++
	}
	return out, i
}

func extractContentStreamText(
	stream []byte,
	pageFonts map[string]*pdfCMap,
	pageXObjs map[string]int,
	globalCMap *pdfCMap,
	objects map[int]*pdfObject,
	fontCMaps map[int]*pdfCMap,
	depth int,
	budget *contentBudget,
) string {
	if depth > 6 {
		return ""
	}
	if budget == nil {
		budget = &contentBudget{}
	}
	tokens := tokenizeContentStream(stream)
	budget.tokens += len(tokens)
	if budget.tokens > maxContentTotalTokens {
		return ""
	}
	var out strings.Builder
	var operands []csToken

	inText := false
	curFont := ""
	var tmY, prevY, leading float64
	hasY := false

	appendNewline := func() {
		s := out.String()
		if len(s) == 0 || strings.HasSuffix(s, "\n") {
			return
		}
		out.WriteByte('\n')
	}

	appendSpace := func() {
		s := out.String()
		if len(s) == 0 {
			return
		}
		last := s[len(s)-1]
		if last != ' ' && last != '\n' && last != '\t' {
			out.WriteByte(' ')
		}
	}

	decodeBytes := func(raw []byte) string {
		if len(raw) == 0 {
			return ""
		}
		if curFont != "" && pageFonts != nil {
			if cm, fontKnown := pageFonts[curFont]; fontKnown {
				if cm != nil {
					if text, matched := cm.decode(raw); matched {
						return text
					}
				}
				return decodeFallbackPDFBytes(raw)
			}
		}
		if globalCMap != nil && len(globalCMap.entries) > 0 {
			if text, matched := globalCMap.decode(raw); matched {
				return text
			}
		}
		return decodeFallbackPDFBytes(raw)
	}

	emitDecoded := func(raw []byte) {
		if hasY && math.Abs(tmY-prevY) > 1.5 {
			appendNewline()
		}
		text := decodeBytes(raw)
		if text != "" {
			out.WriteString(text)
			prevY = tmY
			hasY = true
		}
	}

	for _, tok := range tokens {
		if out.Len() > maxPDFOutputTextBytes || budget.doCalls > maxFormDoCalls || budget.decodedBytes > maxPDFTotalDecompressed {
			break
		}
		if tok.kind != csTokOp {
			operands = append(operands, tok)
			continue
		}

		op := tok.str
		switch op {
		case "BT":
			inText = true
			tmY = 0
		case "ET":
			if inText {
				appendNewline()
			}
			inText = false
		case "Tf":
			if len(operands) >= 2 && operands[len(operands)-2].kind == csTokName {
				curFont = operands[len(operands)-2].str
			}
		case "TL":
			if len(operands) >= 1 && operands[len(operands)-1].kind == csTokNum {
				leading = operands[len(operands)-1].num
			}
		case "Td", "TD":
			if len(operands) >= 2 {
				ty := operands[len(operands)-1].num
				tx := operands[len(operands)-2].num
				if op == "TD" {
					leading = -ty
				}
				tmY += ty
				if math.Abs(ty) > 1.5 {
					appendNewline()
				} else if tx > 12 {
					appendSpace()
				}
			}
		case "Tm":
			if len(operands) >= 6 {
				newY := operands[len(operands)-1].num
				if hasY && math.Abs(newY-prevY) > 1.5 {
					appendNewline()
				}
				tmY = newY
			}
		case "T*":
			tmY -= leading
			appendNewline()
		case "Tj":
			if len(operands) >= 1 && operands[len(operands)-1].kind == csTokStr {
				emitDecoded(operands[len(operands)-1].raw)
			}
		case "TJ":
			if len(operands) >= 1 && operands[len(operands)-1].kind == csTokArray {
				if hasY && math.Abs(tmY-prevY) > 1.5 {
					appendNewline()
				}
				wrote := false
				for _, elem := range operands[len(operands)-1].array {
					switch elem.kind {
					case csTokStr:
						if s := decodeBytes(elem.raw); s != "" {
							out.WriteString(s)
							wrote = true
						}
					case csTokNum:
						// 负值偏移表示向右移动（词间距）
						if elem.num < -180 {
							appendSpace()
						}
					}
				}
				if wrote {
					prevY = tmY
					hasY = true
				}
			}
		case "'":
			tmY -= leading
			appendNewline()
			if len(operands) >= 1 && operands[len(operands)-1].kind == csTokStr {
				emitDecoded(operands[len(operands)-1].raw)
			}
		case "\"":
			tmY -= leading
			appendNewline()
			if len(operands) >= 1 && operands[len(operands)-1].kind == csTokStr {
				emitDecoded(operands[len(operands)-1].raw)
			}
		case "Do":
			if len(operands) >= 1 && operands[len(operands)-1].kind == csTokName && pageXObjs != nil {
				xName := operands[len(operands)-1].str
				if ref, ok := pageXObjs[xName]; ok {
					if xObj, exists := objects[ref]; exists && xObj.hasStr && dictName(xObj.dict, "Subtype") == "Form" {
						budget.doCalls++
						if budget.doCalls > maxFormDoCalls {
							break
						}
						if subStream, err := decodePDFStream(xObj.dict, xObj.stream, objects); err == nil && len(subStream) > 0 {
							budget.decodedBytes += len(subStream)
							if budget.decodedBytes > maxPDFTotalDecompressed {
								break
							}
							subRes := resolveDictOrRef(xObj.dict, "Resources", objects)
							subFonts := resolvePageFonts(subRes, objects, fontCMaps)
							if len(subFonts) == 0 {
								subFonts = pageFonts
							}
							subXObjs := resolvePageXObjects(subRes, objects)
							subText := extractContentStreamText(subStream, subFonts, subXObjs, globalCMap, objects, fontCMaps, depth+1, budget)
							if strings.TrimSpace(subText) != "" {
								appendNewline()
								out.WriteString(strings.TrimSpace(subText))
								appendNewline()
							}
						}
					}
				}
			}
		}

		operands = operands[:0]
	}

	return out.String()
}

func decodeFallbackPDFBytes(raw []byte) string {
	if len(raw) >= 2 && raw[0] == 0xFE && raw[1] == 0xFF {
		return decodeCMapUTF16(raw[2:])
	}
	if utf8.Valid(raw) {
		var b strings.Builder
		for _, r := range string(raw) {
			if r == '\n' || r == '\r' || r == '\t' || unicode.IsPrint(r) {
				b.WriteRune(r)
			}
		}
		return b.String()
	}
	var b strings.Builder
	for _, c := range raw {
		switch {
		case c == '\n' || c == '\r' || c == '\t':
			b.WriteByte(c)
		case c >= 0x20 && c <= 0x7E:
			b.WriteByte(c)
		case c >= 0xA0:
			b.WriteRune(rune(c))
		}
	}
	return b.String()
}

func cleanExtractedPDFText(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r == '\x00' || r == '\uFFFD' || r == '\uFEFF' {
			continue
		}
		if r == '\u00A0' {
			b.WriteByte(' ')
			continue
		}
		if r == '\n' || r == '\r' || r == '\t' || unicode.IsPrint(r) {
			b.WriteRune(r)
		}
	}
	return normalizeResumeText(b.String())
}

func isAcceptableExtractedText(text string) bool {
	meaningful := 0
	total := 0
	bad := 0
	for _, r := range text {
		if unicode.IsSpace(r) {
			continue
		}
		total++
		switch {
		case r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Co, r):
			bad++
		case unicode.Is(unicode.Han, r) || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9'):
			meaningful++
		case strings.ContainsRune("，。、；：！？（）【】《》“”‘’+-*/=.,;:!?()[]{}@#$%&_|~`'\"\\·—–", r):
			meaningful++
		default:
			if r > 0x7E && !unicode.IsLetter(r) && !unicode.IsPunct(r) {
				bad++
			}
		}
	}
	if meaningful < 24 || total == 0 {
		return false
	}
	if float64(bad)/float64(total) > 0.2 {
		return false
	}
	return float64(meaningful)/float64(total) >= 0.55
}

func scoreExtractedText(text string) float64 {
	var score float64
	for _, r := range text {
		if unicode.IsSpace(r) {
			continue
		}
		switch {
		case unicode.Is(unicode.Han, r):
			score += 2.0
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9'):
			score += 1.0
		case r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Co, r):
			score -= 3.0
		case unicode.IsPunct(r):
			score += 0.2
		default:
			score -= 0.5
		}
	}
	return score
}

func extractPDFTextFallbacks(data []byte) []string {
	// 不再用系统原生解析器（python3/Quartz、osascript、strings）吃不可信 PDF：
	// 纯 Go 解析失败往往正是恶意构造，交给原生工具等于扩大攻击面且耗时不可控（四步最坏 ~32s）。
	// 只留 pdftotext，并对输出设上限（管道流式读取，不用 cmd.Output 全量收集）。
	binPath, err := exec.LookPath("pdftotext")
	if err != nil {
		return nil
	}
	tmp, err := os.CreateTemp("", "jobdesk-resume-*.pdf")
	if err != nil {
		return nil
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return nil
	}
	if err := tmp.Close(); err != nil {
		return nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binPath, "-layout", tmpPath, "-")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil
	}
	if err := cmd.Start(); err != nil {
		return nil
	}
	raw, _ := io.ReadAll(io.LimitReader(stdout, maxPDFOutputTextBytes+1))
	_ = cmd.Wait()
	if len(raw) > maxPDFOutputTextBytes {
		raw = raw[:maxPDFOutputTextBytes]
	}
	out := cleanExtractedPDFText(string(raw))
	if out == "" {
		return nil
	}
	return []string{out}
}

func filterPDFStringsNoise(raw string) string {
	lines := strings.Split(raw, "\n")
	var kept []string
	for _, line := range lines {
		t := strings.TrimSpace(line)
		if t == "" {
			continue
		}
		if strings.HasPrefix(t, "%PDF-") || strings.HasPrefix(t, "<<") || strings.HasPrefix(t, ">>") ||
			strings.HasPrefix(t, "/") || strings.HasSuffix(t, " obj") || t == "endobj" ||
			t == "stream" || t == "endstream" || t == "xref" || t == "trailer" || t == "startxref" {
			continue
		}
		kept = append(kept, t)
	}
	return strings.Join(kept, "\n")
}
