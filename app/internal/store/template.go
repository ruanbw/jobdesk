package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
)

// 模板分区类型：键值对（求职期望）、条目（工作/项目/教育）、标签（技能）、正文段落。
const (
	TemplateKindFields  = "fields"
	TemplateKindEntries = "entries"
	TemplateKindTags    = "tags"
	TemplateKindText    = "text"
)

// ID 是分区内的稳定标识，供前端拖拽排序与跨分区移动定位条目（dnd-kit 要求稳定 id）。
type TemplateField struct {
	ID    string `json:"id,omitempty"`
	Label string `json:"label"`
	Value string `json:"value"`
}

type TemplateEntry struct {
	ID       string   `json:"id,omitempty"`
	Title    string   `json:"title"`
	Subtitle string   `json:"subtitle"`
	Period   string   `json:"period"`
	Bullets  []string `json:"bullets"`
}

type TemplateSection struct {
	Key     string          `json:"key"`
	Label   string          `json:"label"`
	Kind    string          `json:"kind"`
	Fields  []TemplateField `json:"fields"`
	Entries []TemplateEntry `json:"entries"`
	Tags    []string        `json:"tags"`
	Text    string          `json:"text"`
}

type TemplateDoc struct {
	Name     string            `json:"name"`
	Phone    string            `json:"phone"`
	Email    string            `json:"email"`
	Label    string            `json:"label"`
	Sections []TemplateSection `json:"sections"`
}

type ResumeTemplate struct {
	ID int64 `json:"id"`
	// Key 只有内置模板非空（preset:*）；用户模板的标识是 ID 的字符串形式。
	Key       string        `json:"key,omitempty"`
	Title     string        `json:"title"`
	Style     TemplateStyle `json:"style"`
	Builtin   bool          `json:"builtin,omitempty"`
	Doc       TemplateDoc   `json:"doc"`
	CreatedAt int64         `json:"createdAt"`
	UpdatedAt int64         `json:"updatedAt"`
}

type resumeTemplateRecord struct {
	ID        int64  `gorm:"primaryKey;column:id"`
	Title     string `gorm:"column:title;not null;default:''"`
	Doc       string `gorm:"column:doc;not null;default:'{}'"`
	Style     string `gorm:"column:style;not null;default:''"`
	CreatedAt int64  `gorm:"column:created_at;not null;default:0"`
	UpdatedAt int64  `gorm:"column:updated_at;not null;default:0"`
}

func (resumeTemplateRecord) TableName() string { return "resume_templates" }

// Normalize 清理空白字段、保证切片非 nil（避免前端拿到 null 反复判空），
// 并给缺失 id 的字段 / 条目补上分区内稳定 id。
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
	ids := make([]string, 0, len(in))
	for _, f := range in {
		label := strings.TrimSpace(f.Label)
		value := strings.TrimSpace(f.Value)
		if label == "" && value == "" {
			continue
		}
		id := strings.TrimSpace(f.ID)
		out = append(out, TemplateField{ID: id, Label: label, Value: value})
		ids = append(ids, id)
	}
	for i, id := range fillItemIDs(ids, "f") {
		out[i].ID = id
	}
	return out
}

func normalizeEntries(in []TemplateEntry) []TemplateEntry {
	out := make([]TemplateEntry, 0, len(in))
	ids := make([]string, 0, len(in))
	for _, e := range in {
		entry := TemplateEntry{
			ID:       strings.TrimSpace(e.ID),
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
		ids = append(ids, entry.ID)
	}
	for i, id := range fillItemIDs(ids, "e") {
		out[i].ID = id
	}
	return out
}

// fillItemIDs 给缺失或重复的 id 补上分区内最小的空号（f1/f2、e1/e2…）。
// 已有 id 原样保留、顺序不动，所以反复调用结果不变；历史数据没有 id 时一次补全。
func fillItemIDs(ids []string, prefix string) []string {
	out := make([]string, len(ids))
	used := make(map[string]bool, len(ids))
	for i, id := range ids {
		if id == "" || used[id] {
			continue
		}
		used[id] = true
		out[i] = id
	}
	next := 0
	for i := range out {
		if out[i] != "" {
			continue
		}
		for {
			next++
			candidate := fmt.Sprintf("%s%d", prefix, next)
			if used[candidate] {
				continue
			}
			used[candidate] = true
			out[i] = candidate
			break
		}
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
		if err := json.Unmarshal([]byte(rec.Doc), &doc); err != nil {
			log.Printf("模板 %d 的 doc JSON 损坏（已回退为空文档）: %v", rec.ID, err)
		}
	}
	doc.Normalize()
	var style *TemplateStyle
	if strings.TrimSpace(rec.Style) != "" {
		var parsed TemplateStyle
		if err := json.Unmarshal([]byte(rec.Style), &parsed); err == nil {
			style = &parsed
		} else {
			log.Printf("模板 %d 的 style JSON 损坏（已回退默认样式）: %v", rec.ID, err)
		}
	}
	return ResumeTemplate{
		ID:        rec.ID,
		Title:     rec.Title,
		Style:     ResolveStyle("", style),
		Doc:       doc,
		CreatedAt: rec.CreatedAt,
		UpdatedAt: rec.UpdatedAt,
	}
}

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

func (s *Store) SaveResumeTemplate(tpl ResumeTemplate) (*ResumeTemplate, error) {
	title := strings.TrimSpace(tpl.Title)
	tpl.Doc.Normalize()
	// 模板 = 样式参数：Doc 仍可保存（历史模板照旧读），但不再要求非空。
	tpl.Key = ""                             // Key 只由 BuiltinTemplates 产生，用户模板不能占用 preset key
	tpl.Style = ResolveStyle("", &tpl.Style) // 零值 / 非法样式在落库前就补全
	if title == "" {
		title = strings.TrimSpace(tpl.Doc.Name)
	}
	if title == "" {
		title = "未命名模板"
	}
	raw, err := json.Marshal(tpl.Doc)
	if err != nil {
		return nil, err
	}
	styleRaw, err := json.Marshal(tpl.Style)
	if err != nil {
		return nil, err
	}
	now := nowMillis()
	rec := resumeTemplateRecord{
		ID:        tpl.ID,
		Title:     title,
		Doc:       string(raw),
		Style:     string(styleRaw),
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
			"style":      rec.Style,
			"updated_at": rec.UpdatedAt,
		})
		if res.Error != nil {
			return nil, res.Error
		}
		if res.RowsAffected == 0 {
			return nil, errors.New("模板不存在")
		}
		// 更新路径不回写 created_at：从库回读再拼返回值，否则返回的 createdAt 是入参伪造的「现在」
		if err := s.db.First(&rec, rec.ID).Error; err != nil {
			return nil, err
		}
	}
	saved := recordToTemplate(rec)
	return &saved, nil
}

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
