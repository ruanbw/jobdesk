package resume

import (
	_ "embed"
	"errors"
	"math"
	"strconv"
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
	// 1pt = 25.4/72mm。maroto 的行高单位是 mm，而字号用 pt。
	ptToMM = 25.4 / 72
)

// ExportPDF 保持旧签名：没有样式时按「经典细线」导出。
func ExportPDF(doc store.TemplateDoc) ([]byte, error) {
	return ExportPDFWithStyle(doc, store.ResolveStyle("preset:classic", nil))
}

// ExportPDFWithStyle 按模板样式渲染 PDF。样式先 Normalize，非法值不会让导出失败。
func ExportPDFWithStyle(doc store.TemplateDoc, style store.TemplateStyle) ([]byte, error) {
	doc.Normalize()
	if !doc.HasContent() {
		return nil, errors.New("简历内容为空，无法导出")
	}
	style.Normalize()

	fonts, err := loadFonts()
	if err != nil {
		return nil, err
	}

	cfg := config.NewBuilder().
		WithPageSize(pagesize.A4).
		WithOrientation(orientation.Vertical).
		WithLeftMargin(style.MarginX).
		WithRightMargin(style.MarginX).
		WithTopMargin(style.MarginY).
		WithBottomMargin(style.MarginY).
		WithMaxGridSize(gridColumns).
		WithCustomFonts(fonts).
		WithDefaultFont(&props.Font{Family: fontFamily, Style: fontstyle.Normal, Size: style.FontSize}).
		WithTitle(resumeFileName(doc), true).
		WithAuthor(doc.Name, true).
		WithCreator("jobdesk-app", false).
		Build()

	r := newStyleRenderer(style)
	m := maroto.New(cfg)
	r.addHeader(m, doc)
	for _, sec := range doc.Sections {
		r.addSection(m, sec)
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

// styleRenderer 把 TemplateStyle 翻译成 maroto 的字号、颜色与间距。
// 派生字号规则（与前端预览一致，基准 FontSize）：
// 分区标题 +1.2、条目标题 +0.6、副标题/字段标签/meta -0.2、时间 -0.6，姓名用 NameSize。
type styleRenderer struct {
	style store.TemplateStyle

	ink    *props.Color
	muted  *props.Color
	accent *props.Color
	rule   *props.Color // 由 muted 向白色调和，作为细线颜色（样式里没有独立的线色）

	nameSize       float64
	fontSize       float64
	sectionSize    float64
	entryTitleSize float64
	subSize        float64
	timeSize       float64
}

func newStyleRenderer(style store.TemplateStyle) *styleRenderer {
	r := &styleRenderer{
		style:          style,
		ink:            colorFromHex(style.TextColor),
		muted:          colorFromHex(style.MutedColor),
		accent:         colorFromHex(style.AccentColor),
		nameSize:       style.NameSize,
		fontSize:       style.FontSize,
		sectionSize:    style.FontSize + 1.2,
		entryTitleSize: style.FontSize + 0.6,
		subSize:        style.FontSize - 0.2,
		timeSize:       style.FontSize - 0.6,
	}
	r.rule = tint(r.muted, 0.75)
	return r
}

func colorFromHex(value string) *props.Color {
	v, err := strconv.ParseUint(strings.TrimPrefix(value, "#"), 16, 32)
	if err != nil {
		return &props.Color{}
	}
	return &props.Color{Red: int(v >> 16 & 0xFF), Green: int(v >> 8 & 0xFF), Blue: int(v & 0xFF)}
}

func tint(c *props.Color, whiteRatio float64) *props.Color {
	mix := func(v int) int {
		return int(math.Round(float64(v)*(1-whiteRatio) + 255*whiteRatio))
	}
	return &props.Color{Red: mix(c.Red), Green: mix(c.Green), Blue: mix(c.Blue)}
}

// linePadding 用 maroto 的 VerticalPadding 近似 CSS 的 line-height。
// maroto 的行间距固定为字号高度，只能靠行间补白把 1.35~1.8 的行高做出来。
func (r *styleRenderer) linePadding(size float64) float64 {
	return (r.style.LineHeight - 1) * size * ptToMM
}

func (r *styleRenderer) metaSeparator() string {
	if r.style.MetaSep == "pipe" {
		return "   |   "
	}
	return "   ·   "
}

func (r *styleRenderer) bulletChar() string {
	if r.style.Bullet == "dash" {
		return "–"
	}
	return "•"
}

func (r *styleRenderer) tagSeparator() string {
	if r.style.Tags == "comma" {
		return "、"
	}
	return " · "
}

func (r *styleRenderer) addHeader(m core.Maroto, doc store.TemplateDoc) {
	name := strings.TrimSpace(doc.Name)
	if name == "" {
		name = "未填写姓名"
	}
	nameAlign := align.Left
	if r.style.NameAlign == "center" {
		nameAlign = align.Center
	}
	m.AddRows(text.NewAutoRow(name, props.Text{Size: r.nameSize, Style: fontstyle.Bold, Color: r.ink, Align: nameAlign}))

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
		m.AddRows(text.NewAutoRow(strings.Join(meta, r.metaSeparator()), props.Text{
			Size: r.subSize, Color: r.muted, Top: 1.4, Align: nameAlign,
			BreakLineStrategy: breakline.DashStrategy,
			VerticalPadding:   r.linePadding(r.subSize),
		}))
	}
}

func (r *styleRenderer) addSection(m core.Maroto, sec store.TemplateSection) {
	empty := len(sec.Fields) == 0 && len(sec.Entries) == 0 && len(sec.Tags) == 0 && strings.TrimSpace(sec.Text) == ""
	if empty {
		return
	}

	m.AddRows(row.New(r.style.SectionGap))
	title := strings.TrimSpace(sec.Label)
	if title == "" {
		title = "未命名分区"
	}
	r.addHeading(m, title)

	switch sec.Kind {
	case store.TemplateKindFields:
		r.addFields(m, sec.Fields)
	case store.TemplateKindEntries:
		r.addEntries(m, sec.Entries)
	case store.TemplateKindTags:
		r.addTags(m, sec.Tags)
	default:
		r.addParagraphs(m, sec.Text)
	}
}

func (r *styleRenderer) addHeading(m core.Maroto, title string) {
	switch r.style.Heading {
	case "plain":
		m.AddRows(text.NewAutoRow(title, props.Text{Size: r.sectionSize, Style: fontstyle.Bold, Color: r.ink}))
	case "boxed":
		// 标题行整行铺 AccentColor 底色，文字反白；行高由文字 + 上下留白自动撑开。
		m.AddRows(row.New().Add(
			col.New().WithStyle(&props.Cell{BackgroundColor: r.accent}).Add(
				text.New(title, props.Text{
					Size: r.sectionSize, Style: fontstyle.Bold, Color: &props.WhiteColor,
					Left: 2, Top: 1.2, Bottom: 1.2,
				}),
			),
		))
	case "accentRule":
		m.AddRows(text.NewAutoRow(title, props.Text{Size: r.sectionSize, Style: fontstyle.Bold, Color: r.accent}))
		m.AddRows(line.NewRow(1.6, props.Line{
			Style: linestyle.Solid, Thickness: 0.5, Color: r.accent, SizePercent: 100,
		}))
	default: // rule
		m.AddRows(text.NewAutoRow(title, props.Text{Size: r.sectionSize, Style: fontstyle.Bold, Color: r.ink}))
		m.AddRows(line.NewRow(1.6, props.Line{
			Style: linestyle.Solid, Thickness: 0.22, Color: r.rule, SizePercent: 100,
		}))
	}
}

func (r *styleRenderer) addFields(m core.Maroto, fields []store.TemplateField) {
	for _, f := range fields {
		m.AddRows(row.New(0.8))
		label := f.Label
		value := f.Value
		if label == "" {
			m.AddRows(r.bodyRow(value))
			continue
		}
		m.AddRows(row.New().Add(
			col.New(gridColumns/4).Add(text.New(label, props.Text{
				Size: r.subSize, Color: r.muted, VerticalPadding: r.linePadding(r.subSize),
			})),
			col.New(gridColumns-gridColumns/4).Add(text.New(value, props.Text{
				Size: r.fontSize, Color: r.ink, BreakLineStrategy: breakline.DashStrategy,
				VerticalPadding: r.linePadding(r.fontSize),
			})),
		))
	}
}

func (r *styleRenderer) addEntries(m core.Maroto, entries []store.TemplateEntry) {
	for i, entry := range entries {
		if i > 0 {
			m.AddRows(row.New(2.4))
		}
		m.AddRows(row.New(0.6))
		r.addEntryHeader(m, entry)
		if entry.Subtitle != "" {
			m.AddRows(text.NewAutoRow(entry.Subtitle, props.Text{
				Size: r.subSize, Color: r.muted, Top: 0.5, BreakLineStrategy: breakline.DashStrategy,
				VerticalPadding: r.linePadding(r.subSize),
			}))
		}
		for _, bullet := range entry.Bullets {
			m.AddRows(r.bulletRow(bullet))
		}
	}
}

func (r *styleRenderer) addEntryHeader(m core.Maroto, entry store.TemplateEntry) {
	title := strings.TrimSpace(entry.Title)
	period := strings.TrimSpace(entry.Period)
	if title == "" && period == "" {
		return
	}

	titleProp := props.Text{Size: r.entryTitleSize, Style: fontstyle.Bold, Color: r.ink, BreakLineStrategy: breakline.DashStrategy}
	periodProp := props.Text{Size: r.timeSize, Color: r.muted}
	bar := r.style.EntryAccent == "bar"

	if r.style.EntryLayout == "stacked" {
		// 时间在标题下一行；bar 时每一行左侧都画一段色条，拼起来是连续的侧条。
		if bar {
			m.AddRows(row.New().Add(
				col.New(1).Add(r.barComponent()),
				col.New(gridColumns-1).Add(text.New(title, titleProp)),
			))
			if period != "" {
				m.AddRows(row.New().Add(
					col.New(1).Add(r.barComponent()),
					col.New(gridColumns-1).Add(text.New(period, periodProp)),
				))
			}
		} else {
			m.AddRows(text.NewAutoRow(title, titleProp))
			if period != "" {
				m.AddRows(text.NewAutoRow(period, periodProp))
			}
		}
	} else {
		periodProp.Align = align.Right
		indent := 0
		if bar {
			indent = 1
		}
		cols := []core.Col{
			col.New(gridColumns - 7 - indent).Add(text.New(title, titleProp)),
			col.New(7).Add(text.New(period, periodProp)),
		}
		if bar {
			cols = append([]core.Col{col.New(1).Add(r.barComponent())}, cols...)
		}
		m.AddRows(row.New().Add(cols...))
	}

	if r.style.EntryAccent == "rule" {
		m.AddRows(line.NewRow(1.2, props.Line{
			Style: linestyle.Solid, Thickness: 0.18, Color: r.rule, SizePercent: 100,
		}))
	}
}

// barComponent 是条目头左侧的竖条。maroto 网格最小 1 格（约 7mm），
// 用竖线代替整块背景，避免色条过宽；OffsetPercent 让线条贴近格子左缘（MakeValid 下限 5%）。
func (r *styleRenderer) barComponent() core.Component {
	return line.New(props.Line{
		Orientation:   orientation.Vertical,
		Thickness:     1.1,
		Color:         r.accent,
		OffsetPercent: 8,
		SizePercent:   100,
	})
}

func (r *styleRenderer) addTags(m core.Maroto, tags []string) {
	if len(tags) == 0 {
		return
	}
	m.AddRows(row.New(1.4))
	m.AddRows(r.bodyRow(strings.Join(tags, r.tagSeparator())))
}

func (r *styleRenderer) addParagraphs(m core.Maroto, raw string) {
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
			m.AddRows(r.bulletRow(strings.TrimSpace(trimBulletPrefix(line))))
			continue
		}
		m.AddRows(r.bodyRow(line))
	}
}

func (r *styleRenderer) bodyRow(value string) core.Row {
	return text.NewAutoRow(value, props.Text{
		Size: r.fontSize, Color: r.ink, Top: 0.8, Bottom: 0.8,
		BreakLineStrategy: breakline.DashStrategy,
		VerticalPadding:   r.linePadding(r.fontSize),
	})
}

func (r *styleRenderer) bulletRow(value string) core.Row {
	return row.New().Add(
		col.New(1).Add(text.New(r.bulletChar(), props.Text{Size: r.fontSize, Color: r.muted, Top: 0.8})),
		col.New(gridColumns-1).Add(text.New(value, props.Text{
			Size: r.fontSize, Color: r.ink, Top: 0.8, Bottom: 0.8,
			BreakLineStrategy: breakline.DashStrategy,
			VerticalPadding:   r.linePadding(r.fontSize),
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
