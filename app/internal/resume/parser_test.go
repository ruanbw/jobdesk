package resume

import (
	"bytes"
	"compress/zlib"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
)

func TestParseMarkdownResume(t *testing.T) {
	md := "\xEF\xBB\xBF" + `# 张三 | 高级后端工程师

手机：138-1234-5678 | 邮箱：zhangsan@example.com

## 个人优势
8 年 Go 与分布式系统架构经验，主导过日均十亿级请求核心网关重构。

## 工作经历
某互联网科技公司 · 后端架构师（2021.03 - 至今）
- 负责订单与支付中台高可用改造，P99 延迟下降 45%。

### 项目经历
高并发撮合引擎
- 使用 Go + Kafka + Redis 构建低延迟撮合服务。

## 专业技能
Go、MySQL、Redis、Kubernetes、gRPC
`

	got, err := Parse("zhangsan-resume.md", []byte(md), "")
	if err != nil {
		t.Fatalf("Parse markdown failed: %v", err)
	}
	if got.Name != "张三" {
		t.Errorf("Name = %q, want %q", got.Name, "张三")
	}
	if got.Phone != "13812345678" {
		t.Errorf("Phone = %q, want %q", got.Phone, "13812345678")
	}
	if got.Email != "zhangsan@example.com" {
		t.Errorf("Email = %q, want %q", got.Email, "zhangsan@example.com")
	}
	if got.Source != "markdown" {
		t.Errorf("Source = %q, want markdown", got.Source)
	}
	if got.Label != "zhangsan-resume.md" {
		t.Errorf("Label = %q, want zhangsan-resume.md", got.Label)
	}
	if !strings.Contains(got.Text, "高并发撮合引擎") || !strings.Contains(got.Text, "Go、MySQL") {
		t.Errorf("Text missing original content: %q", got.Text)
	}

	wantLabels := []string{"个人优势", "工作经历", "项目经历", "专业技能"}
	if len(got.Sections) != len(wantLabels) {
		t.Fatalf("got %d sections (%+v), want %d", len(got.Sections), got.Sections, len(wantLabels))
	}
	for i, want := range wantLabels {
		if got.Sections[i].Label != want {
			t.Errorf("section[%d].Label = %q, want %q", i, got.Sections[i].Label, want)
		}
		if strings.TrimSpace(got.Sections[i].Text) == "" {
			t.Errorf("section[%d].Text is empty", i)
		}
	}
}

func TestParsePlainTextChineseHeadings(t *testing.T) {
	txt := `李四
电话: +86 13987654321  邮箱: lisi.dev@corp.cn

期望职位
后端开发工程师 / 上海 / 30-45K

个人优势
熟悉云原生与微服务治理，具备从 0 到 1 搭建高可用系统的经验。

【工作经历】
2020-2025 星辰科技 高级研发工程师
负责数据同步平台研发，吞吐提升 3 倍。

项目经历
实时风控规则引擎：支持动态热更新与毫秒级决策。

专业技能：Go / TypeScript / PostgreSQL / Docker

教育经历
复旦大学 软件工程 本科（2016 - 2020）
`

	got, err := Parse("李四简历.txt", []byte(txt), "李四-2026版")
	if err != nil {
		t.Fatalf("Parse txt failed: %v", err)
	}
	if got.Name != "李四" {
		t.Errorf("Name = %q, want 李四", got.Name)
	}
	if got.Phone != "13987654321" {
		t.Errorf("Phone = %q, want 13987654321", got.Phone)
	}
	if got.Email != "lisi.dev@corp.cn" {
		t.Errorf("Email = %q, want lisi.dev@corp.cn", got.Email)
	}
	if got.Source != "text" || got.Label != "李四-2026版" {
		t.Errorf("Source/Label = %q/%q", got.Source, got.Label)
	}

	sectionByKey := make(map[string]string)
	for _, s := range got.Sections {
		sectionByKey[s.Key] = s.Text
	}
	for _, key := range []string{"expectation", "advantage", "work", "project", "skills", "education"} {
		if strings.TrimSpace(sectionByKey[key]) == "" {
			t.Errorf("expected section key %q to be extracted, got sections: %+v", key, got.Sections)
		}
	}
	if !strings.Contains(sectionByKey["skills"], "Go / TypeScript") {
		t.Errorf("inline colon section content lost: %q", sectionByKey["skills"])
	}
}

func TestParsePDFWithFlateDecodeAndToUnicodeCMap(t *testing.T) {
	cjkLines := []string{
		"王五",
		"个人优势",
		"资深全栈工程师，精通高并发后端与桌面客户端开发。",
		"工作经历",
		"星海科技，负责核心研发平台。",
		"教育经历",
		"清华大学计算机科学与技术本科",
	}

	runeToCID := make(map[rune]uint16)
	var orderedRunes []rune
	nextCID := uint16(0x0001)
	for _, line := range cjkLines {
		for _, r := range line {
			if _, ok := runeToCID[r]; !ok {
				runeToCID[r] = nextCID
				orderedRunes = append(orderedRunes, r)
				nextCID++
			}
		}
	}

	encodeCJKHex := func(s string) string {
		var b strings.Builder
		b.WriteByte('<')
		for _, r := range s {
			cid := runeToCID[r]
			fmt.Fprintf(&b, "%04X", cid)
		}
		b.WriteByte('>')
		return b.String()
	}

	var cmapBuf bytes.Buffer
	cmapBuf.WriteString("/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n")
	cmapBuf.WriteString("1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n")

	splitIdx := min(5, len(orderedRunes))
	fmt.Fprintf(&cmapBuf, "%d beginbfchar\n", splitIdx)
	for _, r := range orderedRunes[:splitIdx] {
		fmt.Fprintf(&cmapBuf, "<%04X> <%04X>\n", runeToCID[r], uint16(r))
	}
	cmapBuf.WriteString("endbfchar\n")

	if splitIdx < len(orderedRunes) {
		rest := orderedRunes[splitIdx:]
		firstCID := runeToCID[rest[0]]
		lastCID := runeToCID[rest[len(rest)-1]]
		cmapBuf.WriteString("1 beginbfrange\n")
		fmt.Fprintf(&cmapBuf, "<%04X> <%04X> [", firstCID, lastCID)
		for _, r := range rest {
			fmt.Fprintf(&cmapBuf, "<%04X> ", uint16(r))
		}
		cmapBuf.WriteString("]\nendbfrange\n")
	}
	cmapBuf.WriteString("endcmap\nend\nend\n")

	var content bytes.Buffer
	content.WriteString("BT\n")
	content.WriteString("/F2 18 Tf 1 0 0 1 50 760 Tm ")
	content.WriteString(encodeCJKHex("王五") + " Tj\n")
	content.WriteString("/F1 11 Tf 1 0 0 1 50 740 Tm [(13700137000) -250 (wangwu@example.com) -220 (\\(Go/React\\))] TJ\n")

	y := 710
	for _, line := range cjkLines[1:] {
		fmt.Fprintf(&content, "/F2 12 Tf 1 0 0 1 50 %d Tm %s Tj\n", y, encodeCJKHex(line))
		y -= 20
	}
	content.WriteString("ET\n")

	pdfBytes := buildMinimalPDF(t, content.Bytes(), cmapBuf.Bytes(), true)

	pureText := extractPDFTextPureGo(pdfBytes)
	for _, want := range []string{"王五", "13700137000", "wangwu@example.com", "(Go/React)", "个人优势", "工作经历", "教育经历", "清华大学"} {
		if !strings.Contains(pureText, want) {
			t.Fatalf("pure Go PDF extraction missing %q\ngot text:\n%s", want, pureText)
		}
	}

	res, err := Parse("王五-简历.pdf", pdfBytes, "")
	if err != nil {
		t.Fatalf("Parse PDF failed: %v", err)
	}
	if res.Source != "pdf" || res.Label != "王五-简历.pdf" {
		t.Errorf("Source/Label = %q/%q", res.Source, res.Label)
	}
	if res.Name != "王五" {
		t.Errorf("Name = %q, want 王五", res.Name)
	}
	if res.Phone != "13700137000" {
		t.Errorf("Phone = %q, want 13700137000", res.Phone)
	}
	if res.Email != "wangwu@example.com" {
		t.Errorf("Email = %q, want wangwu@example.com", res.Email)
	}

	foundKeys := make(map[string]bool)
	for _, s := range res.Sections {
		foundKeys[s.Key] = true
	}
	for _, wantKey := range []string{"advantage", "work", "education"} {
		if !foundKeys[wantKey] {
			t.Errorf("expected section %q in PDF resume, got %+v", wantKey, res.Sections)
		}
	}
}

func TestParsePDFUncompressedAndOperators(t *testing.T) {
	content := []byte("BT\n/F1 12 Tf 14 TL 50 750 Td (Alice Chen) Tj\n(13611112222 alice@test.io) '\n0 0 (Skills: Go \\050Backend\\051) \"\nET\n")
	pdfBytes := buildMinimalPDF(t, content, nil, false)

	text := extractPDFTextPureGo(pdfBytes)
	for _, want := range []string{"Alice Chen", "13611112222", "alice@test.io", "Skills: Go (Backend)"} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in uncompressed PDF output: %q", want, text)
		}
	}
}

func TestParseCMapContiguousRange(t *testing.T) {
	cmapData := []byte(`
begincmap
1 beginbfrange
<0010> <0012> <4E00>
endbfrange
endcmap
`)
	cm := parseToUnicodeCMap(cmapData, maxCMapTotalEntries)
	raw, _ := hex.DecodeString("001000110012")
	got, ok := cm.decode(raw)
	if !ok || got != "\u4E00\u4E01\u4E02" {
		t.Fatalf("contiguous bfrange decode = %q (ok=%v), want %q", got, ok, "\u4E00\u4E01\u4E02")
	}
}

func TestParseErrors(t *testing.T) {
	if _, err := Parse("empty.md", nil, ""); err == nil {
		t.Fatal("empty data should fail")
	}
	if _, err := Parse("resume.docx", []byte("not a pdf"), ""); err == nil {
		t.Fatal("unsupported format should fail")
	}
	if _, err := Parse("bad.pdf", []byte("not really a pdf"), ""); err == nil {
		t.Fatal("invalid PDF header should fail")
	}
}

func buildMinimalPDF(t *testing.T, contentStream, cmapStream []byte, compress bool) []byte {
	t.Helper()

	encodeStream := func(raw []byte) (dictExtra string, payload []byte) {
		if !compress {
			return fmt.Sprintf("/Length %d", len(raw)), raw
		}
		var buf bytes.Buffer
		zw := zlib.NewWriter(&buf)
		if _, err := zw.Write(raw); err != nil {
			t.Fatalf("zlib write: %v", err)
		}
		if err := zw.Close(); err != nil {
			t.Fatalf("zlib close: %v", err)
		}
		return fmt.Sprintf("/Filter /FlateDecode /Length %d", buf.Len()), buf.Bytes()
	}

	var pdf bytes.Buffer
	pdf.WriteString("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")

	offsets := []int{0}
	writeObj := func(num int, body []byte) {
		offsets = append(offsets, pdf.Len())
		fmt.Fprintf(&pdf, "%d 0 obj\n", num)
		pdf.Write(body)
		pdf.WriteString("\nendobj\n")
	}

	writeObj(1, []byte("<< /Type /Catalog /Pages 2 0 R >>"))
	writeObj(2, []byte("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"))

	fontResources := "<< /F1 5 0 R >>"
	if len(cmapStream) > 0 {
		fontResources = "<< /F1 5 0 R /F2 6 0 R >>"
	}
	writeObj(3, []byte(fmt.Sprintf("<< /Type /Page /Parent 2 0 R /Resources << /Font %s >> /Contents 4 0 R >>", fontResources)))

	cDict, cPayload := encodeStream(contentStream)
	var obj4 bytes.Buffer
	fmt.Fprintf(&obj4, "<< %s >>\nstream\n", cDict)
	obj4.Write(cPayload)
	obj4.WriteString("\nendstream")
	writeObj(4, obj4.Bytes())

	writeObj(5, []byte("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"))

	if len(cmapStream) > 0 {
		writeObj(6, []byte("<< /Type /Font /Subtype /Type0 /BaseFont /TestCJK /ToUnicode 7 0 R >>"))
		cmDict, cmPayload := encodeStream(cmapStream)
		var obj7 bytes.Buffer
		fmt.Fprintf(&obj7, "<< %s >>\nstream\n", cmDict)
		obj7.Write(cmPayload)
		obj7.WriteString("\nendstream")
		writeObj(7, obj7.Bytes())
	}

	xrefPos := pdf.Len()
	fmt.Fprintf(&pdf, "xref\n0 %d\n", len(offsets))
	pdf.WriteString("0000000000 65535 f \n")
	for _, off := range offsets[1:] {
		fmt.Fprintf(&pdf, "%010d 00000 n \n", off)
	}
	fmt.Fprintf(&pdf, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets), xrefPos)
	return pdf.Bytes()
}

func TestExtractPDFTextRejectsNonTextPDF(t *testing.T) {
	// 只有两个字母的页面：任何候选都达不到「有效正文」的门槛。
	// 修复前这里会返回 "hi" 并当作简历存库（扫描件场景即如此）。
	pdfBytes := buildMinimalPDF(t, []byte("BT\n/F1 12 Tf 50 750 Td (hi) Tj\nET\n"), nil, false)

	if text, err := extractPDFText(pdfBytes); err == nil {
		t.Fatalf("内容不足的 PDF 应报错，实际返回 %q", text)
	}
	if _, err := Parse("scan.pdf", pdfBytes, ""); err == nil {
		t.Fatal("Parse 应把无有效正文的 PDF 判为无法提取")
	}
}

func TestParseMarkdownSingleHashSections(t *testing.T) {
	// 只用 # 做分区的 Markdown：一级标题既是文档标题又是分区标题
	doc := "# 张三\n\n13800001111 zhang@test.io\n\n# 工作经历\n\n某某科技 · 后端工程师 2021-2024\n负责订单服务\n\n# 教育经历\n\n某某大学 · 计算机 本科\n"
	resume, err := Parse("resume.md", []byte(doc), "")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if resume.Name != "张三" {
		t.Errorf("name = %q, want 张三", resume.Name)
	}
	keys := map[string]string{}
	for _, sec := range resume.Sections {
		keys[sec.Key] = sec.Text
	}
	if _, ok := keys["work"]; !ok {
		t.Errorf("缺少 work 分区，实际分区=%v", keys)
	}
	if _, ok := keys["education"]; !ok {
		t.Errorf("缺少 education 分区，实际分区=%v", keys)
	}
	if _, ok := keys["content"]; ok {
		t.Error("分区识别失败时才会回退成单个 content 分区")
	}
}

func TestParseMarkdownMixedHeadingLevels(t *testing.T) {
	// 混用层级：一级标题出现在二级分区之后，不能被并入上一个分区
	doc := "## 工作经历\n\n某某科技 · 后端工程师\n\n# 教育经历\n\n某某大学 · 计算机\n"
	resume, err := Parse("resume.md", []byte(doc), "")
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	work, education := "", ""
	for _, sec := range resume.Sections {
		switch sec.Key {
		case "work":
			work = sec.Text
		case "education":
			education = sec.Text
		}
	}
	if work == "" || education == "" {
		t.Fatalf("两个分区都应该存在，实际=%v", resume.Sections)
	}
	if strings.Contains(work, "教育经历") {
		t.Errorf("「# 教育经历」被并进了工作经历：%q", work)
	}
}
