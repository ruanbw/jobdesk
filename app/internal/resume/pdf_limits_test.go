package resume

import (
	"bytes"
	"compress/zlib"
	"strings"
	"testing"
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
	cm := parseToUnicodeCMap(buf.Bytes())
	if len(cm.entries) > maxCMapTotalEntries {
		t.Fatalf("CMap 条目数 %d 超过总上限 %d", len(cm.entries), maxCMapTotalEntries)
	}
}
