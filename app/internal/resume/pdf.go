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
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	maxDecompressedStreamBytes = 32 << 20 // 32MB 防解压炸弹
	maxCMapRangeEntries        = 65536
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

func newPDFCMap() *pdfCMap {
	return &pdfCMap{entries: make(map[string]string)}
}

func (c *pdfCMap) add(src []byte, dst string) {
	if len(src) == 0 || dst == "" {
		return
	}
	c.entries[string(src)] = dst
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

// extractPDFText 先用纯 Go 标准库提取 PDF 文本；若结果过短或疑似乱码，在支持的环境下自动回退系统工具。
func extractPDFText(data []byte) (string, error) {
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

	return best, nil
}

// extractPDFTextPureGo 使用纯 Go 标准库解析 PDF 对象、FlateDecode 流、ToUnicode CMap 与 BT..ET 文本指令。
func extractPDFTextPureGo(data []byte) string {
	objects := parsePDFObjects(data)
	if len(objects) == 0 {
		return ""
	}

	// 1. 解析所有 ToUnicode CMap，构建 fontObjNum -> *pdfCMap 与全局兜底 CMap
	cmapsByObj := make(map[int]*pdfCMap)
	globalCMap := newPDFCMap()

	for num, obj := range objects {
		if !obj.hasStr {
			continue
		}
		decoded, err := decodePDFStream(obj.dict, obj.stream, objects)
		if err != nil || len(decoded) == 0 {
			continue
		}
		if bytes.Contains(decoded, []byte("beginbfchar")) || bytes.Contains(decoded, []byte("beginbfrange")) {
			cm := parseToUnicodeCMap(decoded)
			if len(cm.entries) > 0 {
				cmapsByObj[num] = cm
				globalCMap.merge(cm)
			}
		}
	}
	globalCMap.finalize()

	// 建立字体对象 -> CMap 映射（读取字体字典中的 /ToUnicode N M R）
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

	// 2. 按页面树顺序提取文本
	pages := collectPDFPages(objects)
	var out strings.Builder

	if len(pages) > 0 {
		for _, page := range pages {
			pageFonts := resolvePageFonts(page.resDict, objects, fontCMaps)
			pageXObjs := resolvePageXObjects(page.resDict, objects)
			contentRefs := dictRefList(page.obj.dict, "Contents")
			var pageText strings.Builder
			for _, ref := range contentRefs {
				cObj, ok := objects[ref]
				if !ok || !cObj.hasStr {
					continue
				}
				stream, err := decodePDFStream(cObj.dict, cObj.stream, objects)
				if err != nil || len(stream) == 0 {
					continue
				}
				part := extractContentStreamText(stream, pageFonts, pageXObjs, globalCMap, objects, fontCMaps, 0)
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
		}
	}

	// 3. 若页面树缺失或未能解析出文本，按对象编号扫描全部含 BT/Tj/TJ 的流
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
			stream, err := decodePDFStream(obj.dict, obj.stream, objects)
			if err != nil || len(stream) == 0 {
				continue
			}
			if !bytes.Contains(stream, []byte("BT")) && !bytes.Contains(stream, []byte("Tj")) && !bytes.Contains(stream, []byte("TJ")) {
				continue
			}
			part := extractContentStreamText(stream, nil, nil, globalCMap, objects, fontCMaps, 0)
			if strings.TrimSpace(part) != "" {
				if out.Len() > 0 {
					out.WriteByte('\n')
				}
				out.WriteString(strings.TrimSpace(part))
			}
		}
	}

	return cleanExtractedPDFText(out.String())
}

// parsePDFObjects 扫描顶层间接对象及 PDF 1.5+ ObjStm 压缩对象流。
func parsePDFObjects(data []byte) map[int]*pdfObject {
	objects := make(map[int]*pdfObject)
	n := len(data)
	i := 0

	for i < n {
		// 查找 `<num> <gen> obj`
		num, gen, afterObj, ok := matchObjHeader(data, i)
		if !ok {
			i++
			continue
		}

		// 从 afterObj 开始寻找字典、可选 stream..endstream 和 endobj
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
			if length, ok := dictInt(dict, "Length"); ok && length >= 0 && sStart+length <= n {
				// 校验 length 后是否紧跟可选空白与 endstream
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
			bodyEnd = min(n, pos+4096)
			i = bodyEnd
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
	}

	// 解包 /Type /ObjStm 压缩对象流（PDF 1.5+）
	var objStms []*pdfObject
	for _, obj := range objects {
		if obj.hasStr && dictName(obj.dict, "Type") == "ObjStm" {
			objStms = append(objStms, obj)
		}
	}
	for _, stm := range objStms {
		count, okN := dictInt(stm.dict, "N")
		first, okF := dictInt(stm.dict, "First")
		if !okN || !okF || count <= 0 || first <= 0 {
			continue
		}
		decoded, err := decodePDFStream(stm.dict, stm.stream, objects)
		if err != nil || first > len(decoded) {
			continue
		}
		headerFields := strings.Fields(string(decoded[:first]))
		if len(headerFields) < count*2 {
			continue
		}
		type entry struct {
			num int
			off int
		}
		entries := make([]entry, 0, count)
		for k := 0; k < count; k++ {
			oNum, err1 := strconv.Atoi(headerFields[k*2])
			oOff, err2 := strconv.Atoi(headerFields[k*2+1])
			if err1 != nil || err2 != nil || oOff < 0 {
				continue
			}
			entries = append(entries, entry{num: oNum, off: oOff})
		}
		for k, e := range entries {
			start := first + e.off
			end := len(decoded)
			if k+1 < len(entries) && first+entries[k+1].off <= len(decoded) {
				end = first + entries[k+1].off
			}
			if start < 0 || start >= end || end > len(decoded) {
				continue
			}
			if _, exists := objects[e.num]; exists {
				continue
			}
			body := bytes.TrimSpace(decoded[start:end])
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

// decodePDFStream 按 /Filter 解码流（支持 FlateDecode、ASCIIHexDecode、ASCII85Decode 及 PNG/TIFF Predictor）。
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
			// 无压缩
		default:
			// 未实现的滤镜（如 DCTDecode 图像流），跳过
			return nil, fmt.Errorf("unsupported filter %s", filter)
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
		out, rErr := io.ReadAll(io.LimitReader(zr, maxDecompressedStreamBytes))
		if len(out) > 0 || rErr == nil {
			return out, nil
		}
	}
	// 部分 PDF 流缺少 zlib 头，回退 raw flate
	fr := flate.NewReader(bytes.NewReader(trimmed))
	defer fr.Close()
	out, err := io.ReadAll(io.LimitReader(fr, maxDecompressedStreamBytes))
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
	bpp := (colors*bpc + 7) / 8
	rowBytes := (columns*colors*bpc + 7) / 8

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

// 字典提取辅助方法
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
	// 排除间接引用 `<num> <gen> R`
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

// parseToUnicodeCMap 解析 PDF ToUnicode CMap（beginbfchar / beginbfrange，支持 UTF-16BE 与代理对）。
func parseToUnicodeCMap(data []byte) *pdfCMap {
	cm := newPDFCMap()
	tokens := tokenizeCMap(data)

	for i := 0; i < len(tokens); i++ {
		switch tokens[i] {
		case "beginbfchar":
			i++
			for i+1 < len(tokens) && tokens[i] != "endbfchar" {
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
						if strings.HasPrefix(tokens[i], "<") && cur <= endVal {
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
						for code := startVal; code <= endVal; code++ {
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
				tokens = append(tokens, "<<")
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
			tokens = append(tokens, string(data[i:j]))
			i = j
			continue
		}
		if b == '>' && i+1 < n && data[i+1] == '>' {
			tokens = append(tokens, ">>")
			i += 2
			continue
		}
		if b == '[' || b == ']' {
			tokens = append(tokens, string(b))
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
		tokens = append(tokens, string(data[i:j]))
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

	// 若未找到 Catalog/Pages，直接按对象编号收集所有 /Type /Page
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

// PDF 内容流词法单元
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
		tok, next, ok := nextContentToken(data, i)
		if !ok {
			break
		}
		tokens = append(tokens, tok)
		i = next
	}
	return tokens
}

func nextContentToken(data []byte, i int) (csToken, int, bool) {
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
			elem, next, ok := nextContentToken(data, j)
			if !ok {
				break
			}
			elems = append(elems, elem)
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

// extractContentStreamText 解析 BT..ET 中的文本指令（Tj / TJ / ' / " 及定位指令），支持 Form XObject 递归。
func extractContentStreamText(
	stream []byte,
	pageFonts map[string]*pdfCMap,
	pageXObjs map[string]int,
	globalCMap *pdfCMap,
	objects map[int]*pdfObject,
	fontCMaps map[int]*pdfCMap,
	depth int,
) string {
	if depth > 6 {
		return ""
	}
	tokens := tokenizeContentStream(stream)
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
			// 递归展开 Form XObject
			if len(operands) >= 1 && operands[len(operands)-1].kind == csTokName && pageXObjs != nil {
				xName := operands[len(operands)-1].str
				if ref, ok := pageXObjs[xName]; ok {
					if xObj, exists := objects[ref]; exists && xObj.hasStr && dictName(xObj.dict, "Subtype") == "Form" {
						if subStream, err := decodePDFStream(xObj.dict, xObj.stream, objects); err == nil && len(subStream) > 0 {
							subRes := resolveDictOrRef(xObj.dict, "Resources", objects)
							subFonts := resolvePageFonts(subRes, objects, fontCMaps)
							if len(subFonts) == 0 {
								subFonts = pageFonts
							}
							subXObjs := resolvePageXObjects(subRes, objects)
							subText := extractContentStreamText(subStream, subFonts, subXObjs, globalCMap, objects, fontCMaps, depth+1)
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
	// UTF-16BE BOM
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
	// PDFDocEncoding / WinAnsi 基础可见字符兜底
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

// isAcceptableExtractedText 判断纯 Go 解析出的 PDF 文本是否足够清晰可读（非空、非乱码）。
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

// extractPDFTextFallbacks 当纯 Go 解析结果不足或含乱码时，尝试系统工具（pdftotext / macOS Quartz / JXA PDFKit / strings）。
func extractPDFTextFallbacks(data []byte) []string {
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

	var candidates []string
	tryCmd := func(name string, args ...string) string {
		if _, err := exec.LookPath(name); err != nil {
			return ""
		}
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, name, args...)
		out, err := cmd.Output()
		if err != nil {
			return ""
		}
		return cleanExtractedPDFText(string(out))
	}

	// 1. pdftotext（Poppler，如已安装）
	if out := tryCmd("pdftotext", "-layout", tmpPath, "-"); out != "" {
		candidates = append(candidates, out)
		if isAcceptableExtractedText(out) {
			return candidates
		}
	}

	// 2. macOS 系统 PDFKit / Quartz（Python3 或内置 osascript JXA）
	if runtime.GOOS == "darwin" {
		pyScript := `import sys
from Quartz import PDFDocument
from Foundation import NSURL
doc = PDFDocument.alloc().initWithURL_(NSURL.fileURLWithPath_(sys.argv[1]))
if doc:
    print(doc.string() or "")`
		if out := tryCmd("python3", "-c", pyScript, tmpPath); out != "" {
			candidates = append(candidates, out)
			if isAcceptableExtractedText(out) {
				return candidates
			}
		}

		jxaScript := `ObjC.import('Foundation');
ObjC.import('PDFKit');
function run(argv) {
  var url = $.NSURL.fileURLWithPath(argv[0]);
  var doc = $.PDFDocument.alloc.initWithURL(url);
  if (!doc || doc.isNil()) return '';
  var s = doc.string;
  return (!s || s.isNil()) ? '' : ObjC.unwrap(s);
}`
		if out := tryCmd("osascript", "-l", "JavaScript", "-e", jxaScript, tmpPath); out != "" {
			candidates = append(candidates, out)
			if isAcceptableExtractedText(out) {
				return candidates
			}
		}
	}

	// 3. 兜底 strings（仅在前序方案都无结果时尝试）
	if len(candidates) == 0 {
		if out := tryCmd("strings", "-n", "4", tmpPath); out != "" {
			candidates = append(candidates, filterPDFStringsNoise(out))
		}
	}

	return candidates
}

// filterPDFStringsNoise 过滤 strings 输出中的 PDF 内部指令行。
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
