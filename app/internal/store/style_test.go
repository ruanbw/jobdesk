package store

import "testing"

func TestTemplateStyleNormalizeClampsAndFallsBack(t *testing.T) {
	style := TemplateStyle{
		NameAlign:   "middle",
		NameSize:    99,
		FontSize:    1,
		LineHeight:  9,
		Heading:     "shadow",
		EntryLayout: "grid",
		EntryAccent: "underline",
		Tags:        "space",
		Bullet:      "arrow",
		MetaSep:     "slash",
		SectionGap:  1,
		MarginX:     100,
		MarginY:     5,
		TextColor:   "red",
		MutedColor:  "#12345",
		AccentColor: "#GGGGGG",
	}
	style.Normalize()

	if style.NameAlign != "left" {
		t.Errorf("NameAlign = %q，期望 left", style.NameAlign)
	}
	if style.NameSize != 24 {
		t.Errorf("NameSize = %v，期望 clamp 到 24", style.NameSize)
	}
	if style.FontSize != 8.4 {
		t.Errorf("FontSize = %v，期望 clamp 到 8.4", style.FontSize)
	}
	if style.LineHeight != 1.8 {
		t.Errorf("LineHeight = %v，期望 clamp 到 1.8", style.LineHeight)
	}
	if style.Heading != "rule" {
		t.Errorf("Heading = %q，期望 rule", style.Heading)
	}
	if style.EntryLayout != "inline" {
		t.Errorf("EntryLayout = %q，期望 inline", style.EntryLayout)
	}
	if style.EntryAccent != "none" {
		t.Errorf("EntryAccent = %q，期望 none", style.EntryAccent)
	}
	if style.Tags != "inline" {
		t.Errorf("Tags = %q，期望 inline", style.Tags)
	}
	if style.Bullet != "dot" {
		t.Errorf("Bullet = %q，期望 dot", style.Bullet)
	}
	if style.MetaSep != "dot" {
		t.Errorf("MetaSep = %q，期望 dot", style.MetaSep)
	}
	if style.SectionGap != 2.5 {
		t.Errorf("SectionGap = %v，期望 clamp 到 2.5", style.SectionGap)
	}
	if style.MarginX != 22 {
		t.Errorf("MarginX = %v，期望 clamp 到 22", style.MarginX)
	}
	if style.MarginY != 10 {
		t.Errorf("MarginY = %v，期望 clamp 到 10", style.MarginY)
	}
	if style.TextColor != classicStyle.TextColor || style.MutedColor != classicStyle.MutedColor || style.AccentColor != classicStyle.AccentColor {
		t.Errorf("非法颜色未回落经典值: %+v", style)
	}
}

func TestTemplateStyleNormalizeKeepsValidValues(t *testing.T) {
	style := TemplateStyle{
		NameAlign: "center", NameSize: 20, FontSize: 9.2, LineHeight: 1.6,
		Heading: "boxed", EntryLayout: "stacked", EntryAccent: "band",
		Tags: "comma", Bullet: "dash", MetaSep: "pipe",
		SectionGap: 4.8, MarginX: 16, MarginY: 14,
		TextColor: "#0D9488", MutedColor: "#6C727C", AccentColor: "#334155",
	}
	want := style
	style.Normalize()
	if style != want {
		t.Fatalf("合法样式被改动:\n got = %+v\nwant = %+v", style, want)
	}
}

// 0 表示「字段缺失」：部分字段有值、其余为 0 时，0 字段应回到默认值，
// 而不是被夹成最小值（8.4pt 正文 / 12mm 边距）。
func TestTemplateStyleNormalizeZeroFieldsUseDefaults(t *testing.T) {
	style := TemplateStyle{AccentColor: "#0d9488"}
	style.Normalize()
	if style.FontSize != classicStyle.FontSize {
		t.Errorf("FontSize = %v，期望默认 %v", style.FontSize, classicStyle.FontSize)
	}
	if style.MarginX != classicStyle.MarginX || style.MarginY != classicStyle.MarginY {
		t.Errorf("边距 = %v/%v，期望默认 %v/%v", style.MarginX, style.MarginY, classicStyle.MarginX, classicStyle.MarginY)
	}
	if style.NameSize != classicStyle.NameSize || style.SectionGap != classicStyle.SectionGap {
		t.Errorf("姓名/分区间距 = %v/%v，期望默认 %v/%v", style.NameSize, style.SectionGap, classicStyle.NameSize, classicStyle.SectionGap)
	}
	if style.AccentColor != "#0d9488" {
		t.Errorf("已有的强调色被改写: %q", style.AccentColor)
	}
}

// 老数据里的 entryAccent=bar 统一按 band 读（bar 在 PDF 里要占满 1/24 网格，已弃用）。
func TestTemplateStyleNormalizeMapsLegacyBarToBand(t *testing.T) {
	style := classicStyle
	style.EntryAccent = "bar"
	style.Normalize()
	if style.EntryAccent != "band" {
		t.Fatalf("EntryAccent = %q，期望 band", style.EntryAccent)
	}
}

func TestTemplateStyleNormalizeZeroFallsBackToClassic(t *testing.T) {
	var style TemplateStyle
	style.Normalize()
	if style != classicStyle {
		t.Fatalf("零值样式未回落经典细线:\n got = %+v\nwant = %+v", style, classicStyle)
	}
}

func TestBuiltinTemplates(t *testing.T) {
	templates := BuiltinTemplates()
	wantKeys := []string{
		"preset:minimal", "preset:classic", "preset:teal", "preset:compact",
		"preset:editorial", "preset:bar", "preset:airy",
	}
	if len(templates) != len(wantKeys) {
		t.Fatalf("内置模板数 = %d，期望 %d", len(templates), len(wantKeys))
	}

	seen := make(map[string]bool, len(templates))
	for i, tpl := range templates {
		if tpl.Key != wantKeys[i] {
			t.Errorf("第 %d 套 key = %q，期望 %q", i, tpl.Key, wantKeys[i])
		}
		if seen[tpl.Key] {
			t.Errorf("重复的模板 key: %q", tpl.Key)
		}
		seen[tpl.Key] = true
		if !tpl.Builtin {
			t.Errorf("%s 未标记 Builtin", tpl.Key)
		}
		if tpl.Title == "" {
			t.Errorf("%s 缺少中文名", tpl.Key)
		}

		style := tpl.Style
		normalized := style
		normalized.Normalize()
		if normalized != style {
			t.Errorf("%s 的预设样式不是完整合法值: %+v", tpl.Key, style)
		}
		if style.FontSize < 8.4 || style.FontSize > 10.4 || style.NameSize < 18 || style.NameSize > 24 {
			t.Errorf("%s 的字号越界: %+v", tpl.Key, style)
		}
	}

	minimal := templates[0].Style
	if minimal.Heading != "plain" || minimal.NameSize != 22 || minimal.TextColor != "#111827" {
		t.Errorf("极简黑白参数不符: %+v", minimal)
	}
	airy := templates[6].Style
	if airy.LineHeight != 1.75 || airy.MarginX != 20 || airy.MarginY != 18 {
		t.Errorf("留白舒展参数不符: %+v", airy)
	}
}

func TestResolveStylePrecedence(t *testing.T) {
	explicit := TemplateStyle{
		NameAlign: "center", NameSize: 24, FontSize: 10, LineHeight: 1.7,
		Heading: "boxed", EntryLayout: "stacked", EntryAccent: "rule",
		Tags: "comma", Bullet: "dash", MetaSep: "pipe",
		SectionGap: 6, MarginX: 20, MarginY: 18,
		TextColor: "#000000", MutedColor: "#444444", AccentColor: "#888888",
	}

	// 显式样式优先于模板 ID
	got := ResolveStyle("preset:airy", &explicit)
	if got != explicit {
		t.Fatalf("显式样式未优先生效:\n got = %+v\nwant = %+v", got, explicit)
	}

	// 只有模板 ID 时取内置预设
	compact := ResolveStyle("preset:compact", nil)
	if compact.FontSize != 8.6 || compact.Tags != "comma" || compact.Bullet != "dash" {
		t.Fatalf("preset:compact 解析错误: %+v", compact)
	}

	// 未知 / 空 ID 回落经典细线
	if got := ResolveStyle("preset:missing", nil); got != classicStyle {
		t.Fatalf("未知 ID 未回落经典细线: %+v", got)
	}
	if got := ResolveStyle("", nil); got != classicStyle {
		t.Fatalf("空 ID 未回落经典细线: %+v", got)
	}

	// 显式零值样式同样回落经典细线（显式优先，但零值整体回落）
	var zero TemplateStyle
	if got := ResolveStyle("preset:compact", &zero); got != classicStyle {
		t.Fatalf("显式零值样式未回落经典细线: %+v", got)
	}
}

func TestResumeStyleRoundTrip(t *testing.T) {
	st := openTestStore(t)

	compact := ResolveStyle("preset:compact", nil)
	saved, err := st.SaveResumeWithID(Resume{
		Name:       "李四",
		Text:       "简历正文",
		TemplateID: "preset:compact",
		Style:      &compact,
	})
	if err != nil {
		t.Fatalf("SaveResumeWithID: %v", err)
	}
	if saved.TemplateID != "preset:compact" || saved.Style == nil || *saved.Style != compact {
		t.Fatalf("保存结果缺少模板样式: %+v", saved)
	}

	latest, err := st.LatestResume()
	if err != nil || latest == nil {
		t.Fatalf("LatestResume: %v", err)
	}
	if latest.TemplateID != "preset:compact" || latest.Style == nil || *latest.Style != compact {
		t.Fatalf("读回样式不完整: %+v", latest)
	}

	// 旧数据没有 templateId/style：读出也要是完整样式（classic）
	if _, err := st.SaveResumeWithID(Resume{Name: "王五", Text: "简历正文"}); err != nil {
		t.Fatalf("保存旧式简历: %v", err)
	}
	latest, err = st.LatestResume()
	if err != nil || latest == nil {
		t.Fatalf("LatestResume: %v", err)
	}
	if latest.TemplateID != "" {
		t.Errorf("旧数据 TemplateID = %q，期望空", latest.TemplateID)
	}
	if latest.Style == nil || *latest.Style != classicStyle {
		t.Fatalf("旧数据未补全经典样式: %+v", latest.Style)
	}
}

func TestSaveResumeDesignUpdatesInPlace(t *testing.T) {
	st := openTestStore(t)

	saved, err := st.SaveResumeWithID(Resume{Name: "赵六", Text: "简历正文"})
	if err != nil {
		t.Fatalf("SaveResumeWithID: %v", err)
	}
	airy := ResolveStyle("preset:airy", nil)
	updated, err := st.SaveResumeDesign(saved.ID, "preset:airy", airy)
	if err != nil {
		t.Fatalf("SaveResumeDesign: %v", err)
	}
	if updated.ID != saved.ID || updated.TemplateID != "preset:airy" || updated.Style == nil || *updated.Style != airy {
		t.Fatalf("样式未写回简历: %+v", updated)
	}

	list, err := st.ListResumes()
	if err != nil {
		t.Fatalf("ListResumes: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("改样式不应新增版本，列表长度 = %d", len(list))
	}
	if list[0].TemplateID != "preset:airy" || list[0].Style == nil || *list[0].Style != airy {
		t.Fatalf("列表读到的样式不一致: %+v", list[0])
	}

	if _, err := st.SaveResumeDesign(999, "preset:airy", airy); err == nil {
		t.Fatal("不存在的简历应返回错误")
	}
	if _, err := st.SaveResumeDesign(0, "preset:airy", airy); err == nil {
		t.Fatal("非法 ID 应返回错误")
	}
}

func TestSaveResumeTemplateStyleRoundTrip(t *testing.T) {
	st := openTestStore(t)

	teal := ResolveStyle("preset:teal", nil)
	created, err := st.SaveResumeTemplate(ResumeTemplate{
		Title: "青线自定义",
		Key:   "preset:minimal", // 用户模板不能占用内置 key
		Style: teal,
	})
	if err != nil {
		t.Fatalf("SaveResumeTemplate: %v", err)
	}
	if created.Key != "" {
		t.Errorf("用户模板 Key = %q，期望为空", created.Key)
	}
	if created.Style != teal {
		t.Errorf("保存的样式被改动: %+v", created.Style)
	}
	if created.Doc.HasContent() {
		t.Errorf("空 Doc 不应被补内容: %+v", created.Doc)
	}

	// Doc 不再必填；只有样式也能存
	list, err := st.ListResumeTemplates()
	if err != nil {
		t.Fatalf("ListResumeTemplates: %v", err)
	}
	if len(list) != 1 || list[0].Style != teal {
		t.Fatalf("模板样式未持久化: %+v", list)
	}

	updatedStyle := ResolveStyle("preset:airy", nil)
	if _, err := st.SaveResumeTemplate(ResumeTemplate{ID: created.ID, Title: "青线自定义 v2", Style: updatedStyle}); err != nil {
		t.Fatalf("更新模板: %v", err)
	}
	list, err = st.ListResumeTemplates()
	if err != nil {
		t.Fatalf("ListResumeTemplates: %v", err)
	}
	if len(list) != 1 || list[0].Style != updatedStyle {
		t.Fatalf("更新后的样式未持久化: %+v", list)
	}
}
