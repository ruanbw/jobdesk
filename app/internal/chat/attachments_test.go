package chat

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"jobdesk/internal/appcfg"
)

func buildDocx(t *testing.T, paragraphs ...string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	doc, err := zw.Create("word/document.xml")
	if err != nil {
		t.Fatal(err)
	}
	var xml strings.Builder
	xml.WriteString(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`)
	for _, p := range paragraphs {
		xml.WriteString("<w:p><w:r><w:t>" + p + "</w:t></w:r></w:p>")
	}
	xml.WriteString("</w:body></w:document>")
	if _, err := doc.Write([]byte(xml.String())); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestExtractAttachmentText(t *testing.T) {
	text, kind, err := extractAttachmentText("jd.md", "text/markdown", []byte("# 岗位\n要求 Go"))
	if err != nil || kind != "文本" || !strings.Contains(text, "要求 Go") {
		t.Fatalf("text attachment = %q, %q, %v", text, kind, err)
	}

	text, kind, err = extractAttachmentText("resume.docx", "", buildDocx(t, "第一段", "第二段"))
	if err != nil {
		t.Fatalf("docx: %v", err)
	}
	if kind != "Word 文档" || text != "第一段\n第二段" {
		t.Fatalf("docx = %q (%s)", text, kind)
	}

	if _, _, err := extractAttachmentText("scan.png", "image/png", []byte("x")); err == nil {
		// 图片不会被当作文本处理，调用方会走 prepareImage；这里只保证二进制不会误判
		t.Fatal("图像不应进入文本提取")
	}
	if _, _, err := extractAttachmentText("data.xlsx", "", []byte("xx")); err == nil {
		t.Fatal("不支持的格式应报错")
	}
}

func TestSafeAttachmentName(t *testing.T) {
	cases := map[string]string{
		"../../etc/passwd": "passwd",
		"岗位 JD.pdf":        "岗位 JD.pdf",
		"":                 "attachment-1",
		"..":               "attachment-1",
	}
	for input, want := range cases {
		if got := safeAttachmentName(input, 0); got != want {
			t.Errorf("safeAttachmentName(%q) = %q, want %q", input, got, want)
		}
	}
	long := strings.Repeat("很长的名字", 40) + ".pdf"
	got := safeAttachmentName(long, 0)
	if runes := []rune(got); len(runes) > 80 || !strings.HasSuffix(got, ".pdf") {
		t.Errorf("长文件名未截断: %d %q", len(runes), got)
	}
}

func TestUniqueAttachmentName(t *testing.T) {
	dir := t.TempDir()
	first, err := writeUniqueAttachment(dir, "a.txt", []byte("x"))
	if err != nil {
		t.Fatal(err)
	}
	if first != "a.txt" {
		t.Fatalf("首写文件名应为 a.txt，得到 %q", first)
	}
	second, err := writeUniqueAttachment(dir, "a.txt", []byte("y"))
	if err != nil {
		t.Fatal(err)
	}
	if second != "a-2.txt" {
		t.Fatalf("重名附件应加序号，得到 %q", second)
	}
	// 首个文件内容不应被第二次写入覆盖
	content, _ := os.ReadFile(filepath.Join(dir, first))
	if string(content) != "x" {
		t.Fatalf("同名附件互相覆盖了: %q", content)
	}
}

func TestSafeAttachmentNameLongExtension(t *testing.T) {
	// 扩展名本身超过 80 rune 时不能 panic（旧实现切片下界为负）
	name := "a." + strings.Repeat("x", 100)
	got := safeAttachmentName(name, 0)
	if runes := []rune(got); len(runes) > 80 {
		t.Errorf("超长扩展名文件名未收敛: %d %q", len(runes), got)
	}
	if !strings.HasPrefix(got, "attachment-1-") {
		t.Errorf("超长扩展名应走哈希名，得到 %q", got)
	}
}

func TestPrepareAttachments(t *testing.T) {
	root := t.TempDir()
	svc := &Service{paths: appcfg.Paths{Conversations: root}}
	id := "test-session"

	png := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	prepared, err := svc.prepareAttachments(id, []Attachment{
		{Name: "截图.png", MimeType: "image/png", Data: base64.StdEncoding.EncodeToString(png)},
		{Name: "../../岗位.md", MimeType: "text/markdown", Data: base64.StdEncoding.EncodeToString([]byte("# JD"))},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared.images) != 1 || prepared.images[0].MimeType != "image/png" {
		t.Fatalf("图片应走 images 通道: %+v", prepared.images)
	}
	dir := filepath.Join(root, id, attachmentsSubdir)
	if _, err := os.Stat(filepath.Join(dir, "截图.png")); err != nil {
		t.Errorf("图片未落盘: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "岗位.md.txt")); err != nil {
		t.Errorf("文档文本未落盘: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root, "岗位.md.txt")); err == nil {
		t.Error("附件不应写到 attachments 目录之外")
	}
	if len(prepared.notes) != 2 || !strings.Contains(prepared.notes[1], "attachments/岗位.md.txt") {
		t.Errorf("附件说明不符: %v", prepared.notes)
	}

	if _, err := svc.prepareAttachments(id, []Attachment{
		{Name: "a.exe", MimeType: "application/octet-stream", Data: base64.StdEncoding.EncodeToString([]byte("MZ"))},
	}); err == nil {
		t.Error("不支持的二进制格式应报错")
	}
}

// 第一个附件成功落盘、第二个失败时已写文件必须回滚，不能留半成品给后续轮次的模型扫到。
func TestPrepareAttachmentsRollsBackOnFailure(t *testing.T) {
	root := t.TempDir()
	svc := &Service{paths: appcfg.Paths{Conversations: root}}
	id := "rollback-session"

	_, err := svc.prepareAttachments(id, []Attachment{
		{Name: "ok.md", MimeType: "text/markdown", Data: base64.StdEncoding.EncodeToString([]byte("# JD"))},
		{Name: "bad.exe", MimeType: "application/octet-stream", Data: base64.StdEncoding.EncodeToString([]byte("MZ"))},
	})
	if err == nil {
		t.Fatal("第二个附件应失败")
	}
	dir := filepath.Join(root, id, attachmentsSubdir)
	entries, readErr := os.ReadDir(dir)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if len(entries) != 0 {
		t.Fatalf("失败后附件目录应回滚为空，实际残留 %v", entries)
	}
}

// 同名图片第二次上传实际存为 <name>-2，说明文字必须指向真实文件名。
func TestPrepareImageDuplicateNameNoteUsesSavedName(t *testing.T) {
	root := t.TempDir()
	svc := &Service{paths: appcfg.Paths{Conversations: root}}
	id := "dup-session"
	png := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	att := Attachment{Name: "截图.png", MimeType: "image/png", Data: base64.StdEncoding.EncodeToString(png)}

	if _, err := svc.prepareAttachments(id, []Attachment{att}); err != nil {
		t.Fatal(err)
	}
	prepared, err := svc.prepareAttachments(id, []Attachment{att})
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared.notes) != 1 || !strings.Contains(prepared.notes[0], "截图-2.png") {
		t.Fatalf("第二次同名图片说明应指向实际落盘名，得到 %v", prepared.notes)
	}
}
