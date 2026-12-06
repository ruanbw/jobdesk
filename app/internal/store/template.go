package store

import (
	"encoding/json"
	"errors"
	"strings"
)

// 模板分区类型：键值对（求职期望）、条目（工作/项目/教育）、标签（技能）、正文段落。
const (
	TemplateKindFields  = "fields"
	TemplateKindEntries = "entries"
	TemplateKindTags    = "tags"
	TemplateKindText    = "text"
)

// TemplateField 是「求职期望」这类标签 + 取值的分区条目。
type TemplateField struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

// TemplateEntry 是一段经历条目的结构化表示（一条工作 / 项目 / 教育经历）。
type TemplateEntry struct {
	Title    string   `json:"title"`
	Subtitle string   `json:"subtitle"`
	Period   string   `json:"period"`
	Bullets  []string `json:"bullets"`
}

// TemplateSection 是简历模板中的一个分区；Kind 决定编辑器与 PDF 的呈现方式。
type TemplateSection struct {
	Key     string          `json:"key"`
	Label   string          `json:"label"`
	Kind    string          `json:"kind"`
	Fields  []TemplateField `json:"fields"`
	Entries []TemplateEntry `json:"entries"`
	Tags    []string        `json:"tags"`
	Text    string          `json:"text"`
}

// TemplateDoc 是一份可编辑、可导出 PDF 的结构化简历内容。
type TemplateDoc struct {
	Name     string            `json:"name"`
	Phone    string            `json:"phone"`
	Email    string            `json:"email"`
	Label    string            `json:"label"`
	Sections []TemplateSection `json:"sections"`
}

// ResumeTemplate 是可复用的简历模板：标题 + 结构化内容。
type ResumeTemplate struct {
	ID        int64       `json:"id"`
	Title     string      `json:"title"`
	Doc       TemplateDoc `json:"doc"`
	CreatedAt int64       `json:"createdAt"`
	UpdatedAt int64       `json:"updatedAt"`
}

type resumeTemplateRecord struct {
	ID        int64  `gorm:"primaryKey;column:id"`
	Title     string `gorm:"column:title;not null;default:''"`
	Doc       string `gorm:"column:doc;not null;default:'{}'"`
	CreatedAt int64  `gorm:"column:created_at;not null;default:0"`
	UpdatedAt int64  `gorm:"column:updated_at;not null;default:0"`
}

func (resumeTemplateRecord) TableName() string { return "resume_templates" }

// Normalize 清理空白字段并保证切片非 nil，避免前端拿到 null 反复判空。
func (d *TemplateDoc) Normalize() {
	d.Name = strings.TrimSpace(d.Name)
	d.Phone = strings.TrimSpace(d.Phone)
	d.Email = strings.TrimSpace(d.Email)
	d.Label = strings.TrimSpace(d.Label)
	if d.Sections == nil {
		d.Sections = []TemplateSection{}
	}
	for i := range d.Sections {
		sec := &d.Sections[i]
		sec.Key = strings.TrimSpace(sec.Key)
		sec.Label = strings.TrimSpace(sec.Label)
		sec.Text = strings.TrimSpace(sec.Text)
		switch sec.Kind {
		case TemplateKindFields, TemplateKindEntries, TemplateKindTags, TemplateKindText:
		default:
			sec.Kind = TemplateKindText
		}
		sec.Fields = normalizeFields(sec.Fields)
		sec.Entries = normalizeEntries(sec.Entries)
		sec.Tags = normalizeTags(sec.Tags)
	}
}

func normalizeFields(in []TemplateField) []TemplateField {
	out := make([]TemplateField, 0, len(in))
	for _, f := range in {
		label := strings.TrimSpace(f.Label)
		value := strings.TrimSpace(f.Value)
		if label == "" && value == "" {
			continue
		}
		out = append(out, TemplateField{Label: label, Value: value})
	}
	return out
}

func normalizeEntries(in []TemplateEntry) []TemplateEntry {
	out := make([]TemplateEntry, 0, len(in))
	for _, e := range in {
		entry := TemplateEntry{
			Title:    strings.TrimSpace(e.Title),
			Subtitle: strings.TrimSpace(e.Subtitle),
			Period:   strings.TrimSpace(e.Period),
			Bullets:  make([]string, 0, len(e.Bullets)),
		}
		for _, b := range e.Bullets {
			if b = strings.TrimSpace(b); b != "" {
				entry.Bullets = append(entry.Bullets, b)
			}
		}
		if entry.Title == "" && entry.Subtitle == "" && entry.Period == "" && len(entry.Bullets) == 0 {
			continue
		}
		out = append(out, entry)
	}
	return out
}

func normalizeTags(in []string) []string {
	out := make([]string, 0, len(in))
	for _, t := range in {
		if t = strings.TrimSpace(t); t != "" {
			out = append(out, t)
		}
	}
	return out
}

// HasContent 判断模板内容是否为空（决定是否还允许导出）。
func (d TemplateDoc) HasContent() bool {
	if d.Name != "" || d.Label != "" {
		return true
	}
	for _, sec := range d.Sections {
		if len(sec.Fields) > 0 || len(sec.Entries) > 0 || len(sec.Tags) > 0 || sec.Text != "" {
			return true
		}
	}
	return false
}

func recordToTemplate(rec resumeTemplateRecord) ResumeTemplate {
	var doc TemplateDoc
	if strings.TrimSpace(rec.Doc) != "" {
		_ = json.Unmarshal([]byte(rec.Doc), &doc)
	}
	doc.Normalize()
	return ResumeTemplate{
		ID:        rec.ID,
		Title:     rec.Title,
		Doc:       doc,
		CreatedAt: rec.CreatedAt,
		UpdatedAt: rec.UpdatedAt,
	}
}

// ListResumeTemplates 按最近编辑时间倒序返回全部模板。
func (s *Store) ListResumeTemplates() ([]ResumeTemplate, error) {
	var recs []resumeTemplateRecord
	if err := s.db.Order("updated_at DESC, id DESC").Find(&recs).Error; err != nil {
		return nil, err
	}
	out := make([]ResumeTemplate, 0, len(recs))
	for _, rec := range recs {
		out = append(out, recordToTemplate(rec))
	}
	return out, nil
}

// SaveResumeTemplate 新建（ID 为空）或更新模板，返回落库后的完整记录。
func (s *Store) SaveResumeTemplate(tpl ResumeTemplate) (*ResumeTemplate, error) {
	title := strings.TrimSpace(tpl.Title)
	tpl.Doc.Normalize()
	if title == "" {
		title = strings.TrimSpace(tpl.Doc.Name)
	}
	if title == "" {
		title = "未命名模板"
	}
	if !tpl.Doc.HasContent() {
		return nil, errors.New("模板内容为空")
	}
	raw, err := json.Marshal(tpl.Doc)
	if err != nil {
		return nil, err
	}
	now := nowMillis()
	rec := resumeTemplateRecord{
		ID:        tpl.ID,
		Title:     title,
		Doc:       string(raw),
		CreatedAt: tpl.CreatedAt,
		UpdatedAt: now,
	}
	if rec.CreatedAt == 0 {
		rec.CreatedAt = now
	}
	if rec.ID <= 0 {
		if err := s.db.Create(&rec).Error; err != nil {
			return nil, err
		}
	} else {
		res := s.db.Model(&resumeTemplateRecord{}).Where("id = ?", rec.ID).Updates(map[string]any{
			"title":      rec.Title,
			"doc":        rec.Doc,
			"updated_at": rec.UpdatedAt,
		})
		if res.Error != nil {
			return nil, res.Error
		}
		if res.RowsAffected == 0 {
			return nil, errors.New("模板不存在")
		}
	}
	saved := recordToTemplate(rec)
	return &saved, nil
}

// DeleteResumeTemplate 删除指定模板。
func (s *Store) DeleteResumeTemplate(id int64) error {
	if id <= 0 {
		return errors.New("无效的模板 ID")
	}
	res := s.db.Where("id = ?", id).Delete(&resumeTemplateRecord{})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return errors.New("模板不存在")
	}
	return nil
}
