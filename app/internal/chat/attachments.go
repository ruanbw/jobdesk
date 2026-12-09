package chat

import (
	"archive/zip"
	"bytes"
	"crypto/sha1"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode"
	"unicode/utf8"

	"jobdesk/internal/piagent"
	"jobdesk/internal/resume"
)

// Attachment 是前端随消息一起提交的附件；Data 为 base64（不含 data: 前缀）。
type Attachment struct {
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
	Data     string `json:"data"`
}

// ReadAttachmentFile 读取用户通过原生文件选择器选中的文件。
// WKWebView 不支持 <input type="file">，所以桌面端的选文件走 Wails Dialogs + 这里读取。
func ReadAttachmentFile(path string) (Attachment, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return Attachment{}, errors.New("文件路径为空")
	}
	info, err := os.Stat(path)
	if err != nil {
		return Attachment{}, fmt.Errorf("读取文件失败: %w", err)
	}
	if !info.Mode().IsRegular() {
		return Attachment{}, errors.New("只能选择普通文件")
	}
	if info.Size() > maxAttachmentBytes {
		return Attachment{}, fmt.Errorf("文件超过 %s", humanSize(maxAttachmentBytes))
	}
	f, err := os.Open(path)
	if err != nil {
		return Attachment{}, fmt.Errorf("读取文件失败: %w", err)
	}
	defer f.Close()
	// 先 Stat 后 ReadFile 之间文件可能被增长/替换：改 Open + LimitReader 按上限读入
	raw, err := io.ReadAll(io.LimitReader(f, maxAttachmentBytes+1))
	if err != nil {
		return Attachment{}, fmt.Errorf("读取文件失败: %w", err)
	}
	if len(raw) > maxAttachmentBytes {
		return Attachment{}, fmt.Errorf("文件超过 %s", humanSize(maxAttachmentBytes))
	}
	return Attachment{
		Name:     filepath.Base(path),
		MimeType: mime.TypeByExtension(strings.ToLower(filepath.Ext(path))),
		Data:     base64.StdEncoding.EncodeToString(raw),
	}, nil
}

const (
	// 单个附件解码后的上限，防止一次把几百 MB 塞进 RPC 与 pi 会话文件
	maxAttachmentBytes = 20 << 20
	// 单条消息附件数量与总量的上限（前端也会限制，后端是权威校验）
	maxAttachmentsPerMsg = 8
	maxAttachmentsTotal  = 32 << 20
	// 单个附件提取出的文本上限；超出部分截断，完整原文仍留在附件目录
	maxAttachmentText = 200 << 10
	attachmentsSubdir = "attachments"
)

// preparedAttachments 是附件落盘后的结果：图片直接随消息发给模型，
// 其余文件提取成文本放到会话目录，提示 Agent 用 workspace_read 工具读取。
type preparedAttachments struct {
	images []piagent.Image
	notes  []string
}

// prepareAttachments 解析前端附件并写入会话目录。
// 注意：SyncContext 只清理 context/jobs，不会动 attachments/。
func (s *Service) prepareAttachments(id string, list []Attachment) (preparedAttachments, error) {
	var out preparedAttachments
	if len(list) == 0 {
		return out, nil
	}
	dir := filepath.Join(s.ConversationDir(id), attachmentsSubdir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return out, err
	}
	if len(list) > maxAttachmentsPerMsg {
		return out, fmt.Errorf("单条消息最多发送 %d 个附件", maxAttachmentsPerMsg)
	}
	totalBytes := 0
	// 本条消息已落盘的文件：中途任一附件失败时整体回滚，否则半成品会留在会话目录，
	// 后续轮次模型 workspace_ls/grep 会把从未成功发送的附件当成当前数据。
	var written []string
	fail := func(err error) (preparedAttachments, error) {
		for _, path := range written {
			_ = os.Remove(path)
		}
		return preparedAttachments{}, err
	}

	for index, att := range list {
		raw, err := base64.StdEncoding.DecodeString(strings.TrimSpace(att.Data))
		if err != nil || len(raw) == 0 {
			return fail(fmt.Errorf("附件 %q 内容无效", att.Name))
		}
		if len(raw) > maxAttachmentBytes {
			return fail(fmt.Errorf("附件 %q 超过 %s", att.Name, humanSize(maxAttachmentBytes)))
		}
		totalBytes += len(raw)
		if totalBytes > maxAttachmentsTotal {
			return fail(fmt.Errorf("附件总大小超过 %s", humanSize(maxAttachmentsTotal)))
		}

		name := safeAttachmentName(att.Name, index)
		mimeType := strings.TrimSpace(att.MimeType)
		if mimeType == "" {
			mimeType = mime.TypeByExtension(strings.ToLower(filepath.Ext(name)))
		}

		if strings.HasPrefix(strings.ToLower(mimeType), "image/") {
			// 前端声明的 mime 不可信：按魔数确认确实是图片，防止任意内容改名当图片送模型
			detected := http.DetectContentType(raw)
			if !strings.HasPrefix(detected, "image/") {
				return fail(fmt.Errorf("附件 %q 不是有效图片（声明类型 %s，实际 %s）", att.Name, mimeType, detected))
			}
			mimeType = detected
			images, savedName, err := prepareImage(dir, name, mimeType, raw)
			if err != nil {
				return fail(err)
			}
			written = append(written, filepath.Join(dir, savedName))
			out.images = append(out.images, images)
			// 说明里用实际落盘名：同名图片第二次上传会存为 <name>-2.<ext>，写错名会让模型打开第一张同名图
			out.notes = append(out.notes, fmt.Sprintf("- 图片 %s（%s）：已随本条消息以图片形式提供，文件在 %s/%s。", savedName, humanSize(len(raw)), attachmentsSubdir, savedName))
			continue
		}

		text, kind, err := extractAttachmentText(name, mimeType, raw)
		if err != nil {
			return fail(err)
		}
		textName, err := writeUniqueAttachment(dir, name+".txt", []byte(text))
		if err != nil {
			return fail(fmt.Errorf("保存附件 %q 失败: %w", name, err))
		}
		written = append(written, filepath.Join(dir, textName))
		out.notes = append(out.notes,
			fmt.Sprintf("- %s（%s，%s）：文本已提取到 %s/%s，需要时用 workspace_read 工具读取。",
				name, kind, humanSize(len(raw)), attachmentsSubdir, textName))
	}
	return out, nil
}

func prepareImage(dir, name, mimeType string, raw []byte) (piagent.Image, string, error) {
	image := piagent.Image{
		Type:     "image",
		Data:     base64.StdEncoding.EncodeToString(raw),
		MimeType: mimeType,
	}
	savedName, err := writeUniqueAttachment(dir, name, raw)
	if err != nil {
		return image, "", fmt.Errorf("保存图片 %q 失败: %w", name, err)
	}
	return image, savedName, nil
}

// attachmentPath 再确认一次最终路径仍在附件目录内（safeAttachmentName 已去掉分隔符，这里是兜底）。
func attachmentPath(dir, name string) (string, error) {
	path := filepath.Join(dir, name)
	rel, err := filepath.Rel(dir, path)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("附件名 %q 非法", name)
	}
	return path, nil
}

// extractAttachmentText 把非图片附件转成可读文本：PDF/DOCX 解析，纯文本直接读。
func extractAttachmentText(name, mimeType string, raw []byte) (string, string, error) {
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".pdf":
		text, err := resume.ExtractPDFText(raw)
		if err != nil {
			return "", "", fmt.Errorf("解析 PDF %q 失败: %w", name, err)
		}
		return truncateAttachmentText(text), "PDF", nil
	case ".docx":
		text, err := docxText(raw)
		if err != nil {
			return "", "", fmt.Errorf("解析 DOCX %q 失败: %w", name, err)
		}
		return truncateAttachmentText(text), "Word 文档", nil
	}

	if isTextual(mimeType, ext) {
		text := strings.ToValidUTF8(string(raw), "")
		text = strings.TrimPrefix(text, "\ufeff")
		if strings.TrimSpace(text) == "" {
			return "", "", fmt.Errorf("附件 %q 没有可读文本", name)
		}
		return truncateAttachmentText(text), "文本", nil
	}
	return "", "", fmt.Errorf("暂不支持 %s 附件（%s），请转成 PDF、Word 或纯文本再发送", name, firstNonEmpty(mimeType, ext, "未知类型"))
}

func isTextual(mimeType, ext string) bool {
	lower := strings.ToLower(mimeType)
	if strings.HasPrefix(lower, "text/") {
		return true
	}
	switch lower {
	case "application/json", "application/xml", "application/yaml", "application/x-yaml",
		"application/javascript", "application/typescript", "application/x-sh", "application/sql":
		return true
	}
	switch ext {
	case ".md", ".markdown", ".txt", ".text", ".log", ".csv", ".tsv", ".json", ".jsonl",
		".yaml", ".yml", ".toml", ".ini", ".conf", ".xml", ".html", ".htm", ".css", ".scss",
		".js", ".jsx", ".ts", ".tsx", ".py", ".go", ".java", ".rb", ".rs", ".sh", ".sql":
		return true
	}
	return false
}

// docxText 从 word/document.xml 里取正文：w:t 是文字，w:p/w:br 换行。
func docxText(raw []byte) (string, error) {
	reader, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return "", errors.New("不是有效的 DOCX 文件")
	}
	var doc *zip.File
	for _, file := range reader.File {
		if file.Name == "word/document.xml" {
			doc = file
			break
		}
	}
	if doc == nil {
		return "", errors.New("DOCX 缺少 word/document.xml")
	}
	body, err := doc.Open()
	if err != nil {
		return "", err
	}
	defer body.Close()

	decoder := xml.NewDecoder(io.LimitReader(body, 32<<20))
	var builder strings.Builder
	inText := false
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			// 容忍不规范 XML：已读到的文本仍然可用
			break
		}
		switch value := token.(type) {
		case xml.StartElement:
			switch value.Name.Local {
			case "t":
				inText = true
			case "br":
				builder.WriteByte('\n')
			case "tab":
				builder.WriteByte('\t')
			}
		case xml.EndElement:
			switch value.Name.Local {
			case "t":
				inText = false
			case "p":
				builder.WriteByte('\n')
			}
		case xml.CharData:
			if inText {
				builder.Write(value)
			}
		}
	}
	text := strings.TrimSpace(builder.String())
	if text == "" {
		return "", errors.New("未能从 DOCX 中提取到文字")
	}
	return text, nil
}

func truncateAttachmentText(text string) string {
	text = strings.TrimSpace(text)
	if len(text) <= maxAttachmentText {
		return text
	}
	cut := maxAttachmentText
	for cut > 0 && !utf8.RuneStart(text[cut]) {
		cut--
	}
	return text[:cut] + "\n\n[附件文本过长，已截断]"
}

// safeAttachmentName 只保留文件名本身，挡住 ../ 之类的路径穿越。
func safeAttachmentName(name string, index int) string {
	name = strings.TrimSpace(name)
	name = filepath.Base(filepath.ToSlash(name))
	name = strings.Map(func(r rune) rune {
		switch r {
		case '/', '\\', ':', '\x00':
			return '_'
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, name)
	if name == "" || name == "." || name == ".." {
		name = fmt.Sprintf("attachment-%d", index+1)
	}
	if runes := []rune(name); len(runes) > 80 {
		ext := filepath.Ext(name)
		extRunes := []rune(ext)
		if len(extRunes) >= 80 {
			// 扩展名本身就超长时按字节下标截断会下溢 panic：整体改哈希名，短扩展名才保留
			sum := sha1.Sum([]byte(name))
			name = fmt.Sprintf("attachment-%d-%x", index+1, sum[:4])
			if len(extRunes) <= 16 {
				name += ext
			}
		} else {
			name = string(runes[:80-len(extRunes)]) + ext
		}
	}
	return name
}

// writeUniqueAttachment 以 O_CREATE|O_EXCL 占位写文件：同名附件加序号，
// 并发同名上传不会互相覆盖（旧的 Stat 检查再 WriteFile 是非原子的）。
func writeUniqueAttachment(dir, name string, data []byte) (string, error) {
	ext := filepath.Ext(name)
	base := strings.TrimSuffix(name, ext)
	candidate := name
	for i := 2; ; i++ {
		target, err := attachmentPath(dir, candidate)
		if err != nil {
			return "", err
		}
		f, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if err != nil {
			if os.IsExist(err) {
				candidate = fmt.Sprintf("%s-%d%s", base, i, ext)
				continue
			}
			return "", err
		}
		if _, err := f.Write(data); err != nil {
			f.Close()
			os.Remove(target)
			return "", err
		}
		if err := f.Close(); err != nil {
			os.Remove(target)
			return "", err
		}
		return candidate, nil
	}
}

func humanSize(bytes int) string {
	const unit = 1024
	if bytes < unit {
		return fmt.Sprintf("%d B", bytes)
	}
	value := float64(bytes)
	for _, suffix := range []string{"KB", "MB", "GB"} {
		value /= unit
		if value < unit {
			if value < 10 {
				return fmt.Sprintf("%.1f %s", value, suffix)
			}
			return fmt.Sprintf("%.0f %s", value, suffix)
		}
	}
	return fmt.Sprintf("%.1f TB", value/unit)
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}
