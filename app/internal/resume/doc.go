package resume

import (
	"fmt"
	"strings"
	"time"

	"bossapp/internal/store"
)

// DocToResume 把结构化简历内容转成一条简历版本快照：
// Sections 供版本对比 / 打招呼语上下文使用，Doc 保留结构以便详情页原样渲染、再次编辑。
func DocToResume(doc store.TemplateDoc) store.Resume {
	doc.Normalize()
	sections := make([]store.Section, 0, len(doc.Sections))
	for _, sec := range doc.Sections {
		text := SectionText(sec)
		if text == "" {
			continue
		}
		key := sec.Key
		if key == "" {
			key = fmt.Sprintf("section-%d", len(sections)+1)
		}
		sections = append(sections, store.Section{Key: key, Label: sec.Label, Text: text})
	}
	normalized := doc
	return store.Resume{
		Name:     doc.Name,
		Phone:    doc.Phone,
		Email:    doc.Email,
		Sections: sections,
		Text:     DocToPlainText(doc),
		Source:   "manual",
		Label:    doc.Label,
		SyncedAt: time.Now().UnixMilli(),
		Doc:      &normalized,
	}
}

// SectionText 把一个分区拍平成纯文本（字段按「标签：值」逐行，条目按标题 / 时间 / 要点逐行）。
func SectionText(sec store.TemplateSection) string {
	switch sec.Kind {
	case store.TemplateKindFields:
		lines := make([]string, 0, len(sec.Fields))
		for _, f := range sec.Fields {
			switch {
			case f.Label != "" && f.Value != "":
				lines = append(lines, f.Label+"："+f.Value)
			case f.Value != "":
				lines = append(lines, f.Value)
			case f.Label != "":
				lines = append(lines, f.Label)
			}
		}
		return strings.Join(lines, "\n")
	case store.TemplateKindEntries:
		blocks := make([]string, 0, len(sec.Entries))
		for _, e := range sec.Entries {
			lines := make([]string, 0, len(e.Bullets)+3)
			if e.Title != "" {
				lines = append(lines, e.Title)
			}
			if e.Subtitle != "" {
				lines = append(lines, e.Subtitle)
			}
			if e.Period != "" {
				lines = append(lines, e.Period)
			}
			for _, b := range e.Bullets {
				lines = append(lines, "• "+b)
			}
			if len(lines) > 0 {
				blocks = append(blocks, strings.Join(lines, "\n"))
			}
		}
		return strings.Join(blocks, "\n")
	case store.TemplateKindTags:
		return strings.Join(sec.Tags, "、")
	default:
		return strings.TrimSpace(sec.Text)
	}
}

// DocToPlainText 生成整份简历的纯文本，用于复制全文与 AI 上下文。
func DocToPlainText(doc store.TemplateDoc) string {
	parts := make([]string, 0, len(doc.Sections)+2)
	contact := make([]string, 0, 3)
	if doc.Label != "" {
		contact = append(contact, doc.Label)
	}
	if doc.Phone != "" {
		contact = append(contact, doc.Phone)
	}
	if doc.Email != "" {
		contact = append(contact, doc.Email)
	}
	if doc.Name != "" || len(contact) > 0 {
		parts = append(parts, strings.TrimSpace(strings.Join([]string{doc.Name, strings.Join(contact, " · ")}, "\n")))
	}
	for _, sec := range doc.Sections {
		text := SectionText(sec)
		if text == "" {
			continue
		}
		label := sec.Label
		if label == "" {
			label = "简历内容"
		}
		parts = append(parts, "## "+label+"\n"+text)
	}
	return strings.TrimSpace(strings.Join(parts, "\n\n"))
}
