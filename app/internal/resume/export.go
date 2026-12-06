package resume

import (
	_ "embed"
	"errors"
	"strings"

	"github.com/johnfercher/maroto/v2"
	"github.com/johnfercher/maroto/v2/pkg/components/col"
	"github.com/johnfercher/maroto/v2/pkg/components/line"
	"github.com/johnfercher/maroto/v2/pkg/components/row"
	"github.com/johnfercher/maroto/v2/pkg/components/text"
	"github.com/johnfercher/maroto/v2/pkg/config"
	"github.com/johnfercher/maroto/v2/pkg/consts/align"
	"github.com/johnfercher/maroto/v2/pkg/consts/breakline"
	"github.com/johnfercher/maroto/v2/pkg/consts/fontstyle"
	"github.com/johnfercher/maroto/v2/pkg/consts/linestyle"
	"github.com/johnfercher/maroto/v2/pkg/consts/orientation"
	"github.com/johnfercher/maroto/v2/pkg/consts/pagesize"
	"github.com/johnfercher/maroto/v2/pkg/core"
	"github.com/johnfercher/maroto/v2/pkg/core/entity"
	"github.com/johnfercher/maroto/v2/pkg/fontrepository"
	"github.com/johnfercher/maroto/v2/pkg/props"

	"jobdesk/internal/store"
)

// 中文字体随二进制内嵌：导出 PDF 不依赖用户机器上装了什么字体。
// Noto Sans SC，SIL Open Font License 1.1（见 fonts/OFL.txt）。
//
//go:embed fonts/NotoSansSC-Regular.ttf
var fontRegular []byte

//go:embed fonts/NotoSansSC-Bold.ttf
var fontBold []byte

const (
	fontFamily  = "noto"
	gridColumns = 24
)

var (
	inkColor   = &props.Color{Red: 31, Green: 35, Blue: 40}
	mutedColor = &props.Color{Red: 108, Green: 114, Blue: 124}
	ruleColor  = &props.Color{Red: 223, Green: 226, Blue: 231}
)

// ExportPDF 把结构化简历渲染成 A4 单栏 PDF，返回文件字节。
func ExportPDF(doc store.TemplateDoc) ([]byte, error) {
	doc.Normalize()
	if !doc.HasContent() {
		return nil, errors.New("简历内容为空，无法导出")
	}

	fonts, err := loadFonts()
	if err != nil {
		return nil, err
	}

	cfg := config.NewBuilder().
		WithPageSize(pagesize.A4).
		WithOrientation(orientation.Vertical).
		WithLeftMargin(16).
		WithRightMargin(16).
		WithTopMargin(14).
		WithBottomMargin(14).
		WithMaxGridSize(gridColumns).
		WithCustomFonts(fonts).
		WithDefaultFont(&props.Font{Family: fontFamily, Style: fontstyle.Normal, Size: 9.2}).
		WithTitle(resumeFileName(doc), true).
		WithAuthor(doc.Name, true).
		WithCreator("jobdesk-app", false).
		Build()

	m := maroto.New(cfg)
	addHeader(m, doc)
	for _, sec := range doc.Sections {
		addSection(m, sec)
	}

	document, err := m.Generate()
	if err != nil {
		return nil, err
	}
	raw := document.GetBytes()
	if len(raw) == 0 {
		return nil, errors.New("PDF 生成失败：内容为空")
	}
	return raw, nil
}

// resumeFileName 只用于 PDF 元数据标题，文件名由调用方按模板名生成。
func resumeFileName(doc store.TemplateDoc) string {
	name := strings.TrimSpace(doc.Name)
	if name == "" {
		name = "简历"
	}
	return name + " - 简历"
}

func loadFonts() ([]entity.CustomFont, error) {
	repo := fontrepository.New().
		AddUTF8FontFromBytes(fontFamily, fontstyle.Normal, fontRegular).
		AddUTF8FontFromBytes(fontFamily, fontstyle.Bold, fontBold)
	return repo.Load()
}

func addHeader(m core.Maroto, doc store.TemplateDoc) {
	name := strings.TrimSpace(doc.Name)
	if name == "" {
		name = "未填写姓名"
	}
	m.AddRows(text.NewAutoRow(name, props.Text{Size: 19, Style: fontstyle.Bold, Color: inkColor}))

	meta := make([]string, 0, 3)
	if doc.Label != "" {
		meta = append(meta, doc.Label)
	}
	if doc.Phone != "" {
		meta = append(meta, doc.Phone)
	}
	if doc.Email != "" {
		meta = append(meta, doc.Email)
	}
	if len(meta) > 0 {
		m.AddRows(text.NewAutoRow(strings.Join(meta, "   ·   "), props.Text{
			Size: 9, Color: mutedColor, Top: 1.4, BreakLineStrategy: breakline.DashStrategy,
		}))
	}
}

func addSection(m core.Maroto, sec store.TemplateSection) {
	empty := len(sec.Fields) == 0 && len(sec.Entries) == 0 && len(sec.Tags) == 0 && strings.TrimSpace(sec.Text) == ""
	if empty {
		return
	}

	m.AddRows(row.New(4.2))
	title := strings.TrimSpace(sec.Label)
	if title == "" {
		title = "未命名分区"
	}
	m.AddRows(text.NewAutoRow(title, props.Text{Size: 10.4, Style: fontstyle.Bold, Color: inkColor}))
	m.AddRows(line.NewRow(1.6, props.Line{
		Style: linestyle.Solid, Thickness: 0.22, Color: ruleColor, SizePercent: 100,
	}))

	switch sec.Kind {
	case store.TemplateKindFields:
		addFields(m, sec.Fields)
	case store.TemplateKindEntries:
		addEntries(m, sec.Entries)
	case store.TemplateKindTags:
		addTags(m, sec.Tags)
	default:
		addParagraphs(m, sec.Text)
	}
}

func addFields(m core.Maroto, fields []store.TemplateField) {
	for _, f := range fields {
		m.AddRows(row.New(0.8))
		label := f.Label
		value := f.Value
		if label == "" {
			m.AddRows(bodyRow(value))
			continue
		}
		m.AddRows(row.New().Add(
			col.New(gridColumns/4).Add(text.New(label, props.Text{Size: 9, Color: mutedColor})),
			col.New(gridColumns-gridColumns/4).Add(text.New(value, props.Text{
				Size: 9.2, Color: inkColor, BreakLineStrategy: breakline.DashStrategy,
			})),
		))
	}
}

func addEntries(m core.Maroto, entries []store.TemplateEntry) {
	for i, entry := range entries {
		if i > 0 {
			m.AddRows(row.New(2.4))
		}
		m.AddRows(row.New(0.6))
		m.AddRows(row.New().Add(
			col.New(gridColumns-7).Add(text.New(entry.Title, props.Text{
				Size: 9.8, Style: fontstyle.Bold, Color: inkColor, BreakLineStrategy: breakline.DashStrategy,
			})),
			col.New(7).Add(text.New(entry.Period, props.Text{
				Size: 8.6, Align: align.Right, Color: mutedColor,
			})),
		))
		if entry.Subtitle != "" {
			m.AddRows(text.NewAutoRow(entry.Subtitle, props.Text{
				Size: 9, Color: mutedColor, Top: 0.5, BreakLineStrategy: breakline.DashStrategy,
			}))
		}
		for _, bullet := range entry.Bullets {
			m.AddRows(bulletRow(bullet))
		}
	}
}

func addTags(m core.Maroto, tags []string) {
	if len(tags) == 0 {
		return
	}
	m.AddRows(row.New(1.4))
	m.AddRows(bodyRow(strings.Join(tags, "   ·   ")))
}

func addParagraphs(m core.Maroto, raw string) {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")
	started := false
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if !started {
			m.AddRows(row.New(1.4))
			started = true
		}
		if isBulletLine(line) {
			m.AddRows(bulletRow(strings.TrimSpace(trimBulletPrefix(line))))
			continue
		}
		m.AddRows(bodyRow(line))
	}
}

func bodyRow(value string) core.Row {
	return text.NewAutoRow(value, props.Text{
		Size: 9.2, Color: inkColor, Top: 0.8, Bottom: 0.8, BreakLineStrategy: breakline.DashStrategy,
	})
}

func bulletRow(value string) core.Row {
	return row.New().Add(
		col.New(1).Add(text.New("•", props.Text{Size: 9.2, Color: mutedColor, Top: 0.8})),
		col.New(gridColumns-1).Add(text.New(value, props.Text{
			Size: 9.2, Color: inkColor, Top: 0.8, Bottom: 0.8, BreakLineStrategy: breakline.DashStrategy,
		})),
	)
}

var bulletPrefixes = []string{"•", "-", "*", "·", "▸", "◆", "●"}

func isBulletLine(line string) bool {
	for _, p := range bulletPrefixes {
		if strings.HasPrefix(line, p) {
			return true
		}
	}
	// 「1. 」「2、」这类有序列表也算要点
	digits := 0
	for _, r := range line {
		if r < '0' || r > '9' {
			break
		}
		digits++
	}
	if digits > 0 && digits <= 2 && digits < len(line) {
		rest := strings.TrimSpace(line[digits:])
		return strings.HasPrefix(rest, ".") || strings.HasPrefix(rest, "、") || strings.HasPrefix(rest, ")") || strings.HasPrefix(rest, "）")
	}
	return false
}

func trimBulletPrefix(line string) string {
	for _, p := range bulletPrefixes {
		if strings.HasPrefix(line, p) {
			return line[len(p):]
		}
	}
	digits := 0
	for _, r := range line {
		if r < '0' || r > '9' {
			break
		}
		digits++
	}
	if digits > 0 {
		rest := line[digits:]
		for _, p := range []string{".", "、", ")", "）"} {
			if strings.HasPrefix(rest, p) {
				return rest[len(p):]
			}
		}
	}
	return line
}
