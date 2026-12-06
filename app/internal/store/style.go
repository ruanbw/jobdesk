package store

import "math"

// TemplateStyle 是简历模板的样式参数。模板 = 一组样式值，
// 前端预览与 PDF 导出都从同一份值渲染，避免两套硬编码外观。
type TemplateStyle struct {
	NameAlign   string  `json:"nameAlign"`   // left | center
	NameSize    float64 `json:"nameSize"`    // pt，18~24
	FontSize    float64 `json:"fontSize"`    // 正文 pt，8.4~10.4
	LineHeight  float64 `json:"lineHeight"`  // 1.35~1.8
	Heading     string  `json:"heading"`     // plain | rule | accentRule | boxed
	EntryLayout string  `json:"entryLayout"` // inline | stacked
	EntryAccent string  `json:"entryAccent"` // none | rule | bar
	Tags        string  `json:"tags"`        // inline | comma
	Bullet      string  `json:"bullet"`      // dot | dash
	MetaSep     string  `json:"metaSep"`     // dot | pipe
	SectionGap  float64 `json:"sectionGap"`  // mm，2.5~6.5
	MarginX     float64 `json:"marginX"`     // mm，12~22
	MarginY     float64 `json:"marginY"`     // mm，10~20
	TextColor   string  `json:"textColor"`   // #rrggbb
	MutedColor  string  `json:"mutedColor"`  // #rrggbb
	AccentColor string  `json:"accentColor"` // #rrggbb
}

// classicStyle 既是「经典细线」预设，也是样式回落时的基准。
var classicStyle = TemplateStyle{
	NameAlign:   "left",
	NameSize:    19,
	FontSize:    9.2,
	LineHeight:  1.55,
	Heading:     "rule",
	EntryLayout: "inline",
	EntryAccent: "none",
	Tags:        "inline",
	Bullet:      "dot",
	MetaSep:     "dot",
	SectionGap:  4.2,
	MarginX:     16,
	MarginY:     14,
	TextColor:   "#1f2328",
	MutedColor:  "#6c727c",
	AccentColor: "#1f2328",
}

type builtinTemplateDef struct {
	key   string
	title string
	style TemplateStyle
}

// 内置模板 ID 固定（preset:*），不能改；新增只能往后加。
var builtinTemplateDefs = []builtinTemplateDef{
	{
		key: "preset:minimal", title: "极简黑白",
		style: TemplateStyle{
			NameAlign: "left", NameSize: 22, FontSize: 9.2, LineHeight: 1.6,
			Heading: "plain", EntryLayout: "inline", EntryAccent: "none",
			Tags: "inline", Bullet: "dot", MetaSep: "dot",
			SectionGap: 4.8, MarginX: 16, MarginY: 14,
			TextColor: "#111827", MutedColor: "#6b7280", AccentColor: "#111827",
		},
	},
	{
		key: "preset:classic", title: "经典细线",
		style: classicStyle,
	},
	{
		key: "preset:teal", title: "青线强调",
		style: TemplateStyle{
			NameAlign: "left", NameSize: 20, FontSize: 9.2, LineHeight: 1.55,
			Heading: "accentRule", EntryLayout: "inline", EntryAccent: "none",
			Tags: "inline", Bullet: "dot", MetaSep: "pipe",
			SectionGap: 4.4, MarginX: 16, MarginY: 14,
			TextColor: "#1f2328", MutedColor: "#6c727c", AccentColor: "#0d9488",
		},
	},
	{
		key: "preset:compact", title: "技术紧凑",
		style: TemplateStyle{
			NameAlign: "left", NameSize: 18, FontSize: 8.6, LineHeight: 1.42,
			Heading: "rule", EntryLayout: "inline", EntryAccent: "none",
			Tags: "comma", Bullet: "dash", MetaSep: "pipe",
			SectionGap: 3.2, MarginX: 14, MarginY: 12,
			TextColor: "#14171f", MutedColor: "#5b6472", AccentColor: "#1f2937",
		},
	},
	{
		key: "preset:editorial", title: "居中抬头",
		style: TemplateStyle{
			NameAlign: "center", NameSize: 21, FontSize: 9.2, LineHeight: 1.6,
			Heading: "boxed", EntryLayout: "stacked", EntryAccent: "rule",
			Tags: "comma", Bullet: "dot", MetaSep: "dot",
			SectionGap: 4.8, MarginX: 16, MarginY: 14,
			TextColor: "#1f2328", MutedColor: "#6c727c", AccentColor: "#334155",
		},
	},
	{
		key: "preset:bar", title: "侧条强调",
		style: TemplateStyle{
			NameAlign: "left", NameSize: 19, FontSize: 9.2, LineHeight: 1.55,
			Heading: "accentRule", EntryLayout: "inline", EntryAccent: "bar",
			Tags: "inline", Bullet: "dot", MetaSep: "dot",
			SectionGap: 4.4, MarginX: 16, MarginY: 14,
			TextColor: "#1f2328", MutedColor: "#6c727c", AccentColor: "#1d4ed8",
		},
	},
	{
		key: "preset:airy", title: "留白舒展",
		style: TemplateStyle{
			NameAlign: "left", NameSize: 20, FontSize: 9.6, LineHeight: 1.75,
			Heading: "plain", EntryLayout: "stacked", EntryAccent: "none",
			Tags: "inline", Bullet: "dot", MetaSep: "dot",
			SectionGap: 5.6, MarginX: 20, MarginY: 18,
			TextColor: "#1f2328", MutedColor: "#71717a", AccentColor: "#1f2328",
		},
	},
}

// BuiltinTemplates 返回 7 套内置模板。Key 是稳定的模板标识（preset:*），
// ID 留给数据库里的用户模板（内置模板为 0）。
func BuiltinTemplates() []ResumeTemplate {
	out := make([]ResumeTemplate, 0, len(builtinTemplateDefs))
	for _, def := range builtinTemplateDefs {
		out = append(out, ResumeTemplate{
			Key:     def.key,
			Title:   def.title,
			Style:   def.style,
			Builtin: true,
			// 内置模板只是样式预设，没有文档内容；给空切片而不是 null，前端不必判空。
			Doc: TemplateDoc{Sections: []TemplateSection{}},
		})
	}
	return out
}

// ResolveStyle 把「模板 ID + 可选样式」解析成一份完整样式：
// 显式样式优先（先 Normalize），否则按内置模板 ID 取预设，未知 ID 回落经典细线。
// 纯函数，不查库：用户模板的样式由前端作为快照随简历一起保存。
func ResolveStyle(templateID string, style *TemplateStyle) TemplateStyle {
	if style != nil {
		out := *style
		out.Normalize()
		return out
	}
	for _, def := range builtinTemplateDefs {
		if def.key == templateID {
			return def.style
		}
	}
	return classicStyle
}

// Normalize 把非法枚举回落默认值、数值 clamp 到合法区间、颜色校验为 #rrggbb。
// 16 个字段全为零值时整体回落经典细线，避免「空样式」被 clamp 成一套极小的排版。
func (s *TemplateStyle) Normalize() {
	if s == nil || *s == (TemplateStyle{}) {
		if s != nil {
			*s = classicStyle
		}
		return
	}

	s.NameAlign = enumOr(s.NameAlign, "left", "left", "center")
	s.NameSize = clampFloat(s.NameSize, 18, 24)
	s.FontSize = clampFloat(s.FontSize, 8.4, 10.4)
	s.LineHeight = clampFloat(s.LineHeight, 1.35, 1.8)
	s.Heading = enumOr(s.Heading, "rule", "plain", "rule", "accentRule", "boxed")
	s.EntryLayout = enumOr(s.EntryLayout, "inline", "inline", "stacked")
	s.EntryAccent = enumOr(s.EntryAccent, "none", "none", "rule", "bar")
	s.Tags = enumOr(s.Tags, "inline", "inline", "comma")
	s.Bullet = enumOr(s.Bullet, "dot", "dot", "dash")
	s.MetaSep = enumOr(s.MetaSep, "dot", "dot", "pipe")
	s.SectionGap = clampFloat(s.SectionGap, 2.5, 6.5)
	s.MarginX = clampFloat(s.MarginX, 12, 22)
	s.MarginY = clampFloat(s.MarginY, 10, 20)
	s.TextColor = colorOr(s.TextColor, classicStyle.TextColor)
	s.MutedColor = colorOr(s.MutedColor, classicStyle.MutedColor)
	s.AccentColor = colorOr(s.AccentColor, classicStyle.AccentColor)
}

func enumOr(value, fallback string, allowed ...string) string {
	for _, candidate := range allowed {
		if value == candidate {
			return value
		}
	}
	return fallback
}

func clampFloat(value, min, max float64) float64 {
	if math.IsNaN(value) || value < min {
		return min
	}
	if value > max {
		return max
	}
	return value
}

func colorOr(value, fallback string) string {
	if validHexColor(value) {
		return value
	}
	return fallback
}

func validHexColor(value string) bool {
	if len(value) != 7 || value[0] != '#' {
		return false
	}
	for i := 1; i < len(value); i++ {
		c := value[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') {
			continue
		}
		return false
	}
	return true
}
