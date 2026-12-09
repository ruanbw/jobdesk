package resume

import (
	"bytes"
	"compress/zlib"
	"strconv"
	"strings"
	"testing"
	"time"
)

// F1 回归：内容流嵌套数组深度无上限时旧实现递归爆栈（fatal error 不可恢复）。
func TestTokenizeContentStreamDeepNestingDoesNotCrash(t *testing.T) {
	data := []byte(strings.Repeat("[", 100000) + strings.Repeat("]", 100000))
	toks := tokenizeContentStream(data)
	if len(toks) == 0 {
		t.Fatal("应返回部分 token 而不是崩溃")
	}
}

// F2 回归：未闭合字典头反复全文件扫描的二次方问题，构造后应快速返回。
func TestParsePDFObjectsUnclosedDictTerminates(t *testing.T) {
	var buf bytes.Buffer
	buf.WriteString("%PDF-1.4\n")
	for i := 0; i < 20000; i++ {
		buf.WriteString("1 0 obj <<\n")
	}
	objects := parsePDFObjects(buf.Bytes())
	_ = objects // 只要不挂死即通过（测试框架超时即失败）
}

// 解压超限应报错而不是截断当成功。
func TestInflateStreamOverflowErrors(t *testing.T) {
	var buf bytes.Buffer
	zw := zlib.NewWriter(&buf)
	_, _ = zw.Write(bytes.Repeat([]byte("a"), maxDecompressedStreamBytes+1024))
	_ = zw.Close()
	if _, err := inflateStream(buf.Bytes()); err == nil {
		t.Fatal("超过单流上限的解压应报错")
	}
}

// Predictor 参数溢出回归：Columns 填到近 int64 上限时行宽溢出成 0/负数，旧实现死循环或 panic。
func TestApplyPredictorHugeColumnsDoesNotHangOrPanic(t *testing.T) {
	parms := []byte("<</DecodeParms <</Predictor 2 /Columns 2305843009213693952 /Colors 1 /BitsPerComponent 8>>>>")
	data := bytes.Repeat([]byte("abcd"), 1024)
	out := applyPredictorIfNeeded(parms, data)
	if len(out) != len(data) {
		t.Fatalf("参数越界时应原样返回，得到长度 %d", len(out))
	}

	parmsPNG := []byte("<</DecodeParms <</Predictor 12 /Columns 9223372036854775807 /Colors 4 /BitsPerComponent 16>>>>")
	out = applyPredictorIfNeeded(parmsPNG, data)
	if len(out) != len(data) {
		t.Fatalf("PNG Predictor 越界时应原样返回，得到长度 %d", len(out))
	}
}

// 流 /Length 接近 int 上限不能让 sStart+length 回绕后负下标 panic。
func TestParsePDFObjectsHugeStreamLengthDoesNotPanic(t *testing.T) {
	var buf bytes.Buffer
	buf.WriteString("%PDF-1.4\n1 0 obj\n<</Length 9223372036854775807>>\nstream\nhello\nendstream\nendobj\n")
	objects := parsePDFObjects(buf.Bytes())
	if len(objects) == 0 {
		t.Fatal("应至少解析出对象而不是 panic")
	}
}

// ASCII85 的 'z' 膨胀（1 字节→4 字节）不能绕过单流解压上限。
func TestDecodeASCII85ExpansionCapped(t *testing.T) {
	raw := []byte(strings.Repeat("z", (maxDecompressedStreamBytes/4)+1024))
	dict := []byte("<</Filter /ASCII85Decode>>")
	if _, err := decodePDFStream(dict, raw, nil); err == nil {
		t.Fatal("ASCII85 输出超过单流上限应报错")
	}
}

// ObjStm 偏移重叠回归：交替 0/大偏移不能把同一大区间反复切出存入对象表。
func TestParsePDFObjectsObjStmOverlappingOffsetsRejected(t *testing.T) {
	header := "1 0 2 30000000 3 0 4 30000000 "
	payload := header + "<< /Title (x) >>"
	var buf bytes.Buffer
	buf.WriteString("%PDF-1.5\n5 0 obj\n")
	buf.WriteString("<</Type /ObjStm /N 4 /First " + strconv.Itoa(len(header)) + " /Length " + strconv.Itoa(len(payload)) + ">>\nstream\n")
	buf.WriteString(payload)
	buf.WriteString("\nendstream\nendobj\n")

	objects := parsePDFObjects(buf.Bytes())
	if _, ok := objects[1]; !ok {
		t.Fatal("正常递增的首个条目应保留")
	}
	for _, num := range []int{2, 3, 4} {
		if _, ok := objects[num]; ok {
			t.Fatalf("重叠/越界条目 %d 不应被提取", num)
		}
	}
}

// entryLimit 是调用方按全局保留预算算出的剩余额度，单 CMap 不能突破它（此前每个 CMap 各自拿满额）。
func TestParseToUnicodeCMapRespectsEntryLimit(t *testing.T) {
	var buf bytes.Buffer
	buf.WriteString("200 beginbfrange\n")
	for i := 0; i < 200; i++ {
		buf.WriteString("<0000> <FFFF> <0000>\n")
	}
	buf.WriteString("endbfrange\n")
	cm := parseToUnicodeCMap(buf.Bytes(), 10)
	if len(cm.entries) > 10 {
		t.Fatalf("条目数 %d 超过调用方额度 10", len(cm.entries))
	}
}

// tokenizeCMap 对微型 token 泛滥也要封顶。
func TestTokenizeCMapTokenCap(t *testing.T) {
	data := []byte(strings.Repeat("<> ", maxCMapTokens*2))
	toks := tokenizeCMap(data)
	if len(toks) > maxCMapTokens {
		t.Fatalf("token 数 %d 超过上限 %d", len(toks), maxCMapTokens)
	}
}

// Form XObject 的 Do 递归全局调用预算：自引用表单大量 Do 不能指数展开。
func TestFormDoRecursionBudget(t *testing.T) {
	formStream := []byte(strings.Repeat("/Fm1 Do ", 3000))
	objects := map[int]*pdfObject{
		2: {num: 2, dict: []byte("<</Subtype /Form>>"), stream: formStream, hasStr: true},
	}
	pageStream := []byte(strings.Repeat("/Fm1 Do ", 3000))
	budget := &contentBudget{}
	done := make(chan string, 1)
	go func() {
		done <- extractContentStreamText(pageStream, nil, map[string]int{"Fm1": 2}, nil, objects, nil, 0, budget)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("Form Do 递归未被预算截断（疑似指数膨胀）")
	}
	if budget.doCalls > maxFormDoCalls+64 {
		t.Fatalf("Do 调用数 %d 超过预算上限 %d", budget.doCalls, maxFormDoCalls)
	}
}

// CMap 总条目上限：大量 bfrange 区间不能把映射表撑爆。
func TestParseToUnicodeCMapTotalCap(t *testing.T) {
	var buf bytes.Buffer
	buf.WriteString("1 begincodespacerange <00> <FF> endcodespacerange\n")
	buf.WriteString("200 beginbfrange\n")
	for i := 0; i < 200; i++ {
		// 每条区间跨 65536 个码位，互不相同
		buf.WriteString("<0000> <FFFF> <0000>\n")
	}
	buf.WriteString("endbfrange\n")
	cm := parseToUnicodeCMap(buf.Bytes(), maxCMapTotalEntries)
	if len(cm.entries) > maxCMapTotalEntries {
		t.Fatalf("CMap 条目数 %d 超过总上限 %d", len(cm.entries), maxCMapTotalEntries)
	}
}
