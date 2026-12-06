package resume

import (
	"bytes"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"bossapp/internal/store"
)

var (
	phoneRe = regexp.MustCompile(`(?:^|[^\d])(?:\+?86[-\s]?)?(1[3-9]\d[\s-]?\d{4}[\s-]?\d{4})(?:[^\d]|$)`)
	emailRe = regexp.MustCompile(`[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}`)
	// Markdown 标题：# 姓名，## / ### 分区
	mdHeadingRe = regexp.MustCompile(`^(#{1,6})\s+(.+?)\s*#*$`)
	// 显式「姓名：张三」
	nameFieldRe = regexp.MustCompile(`^(?:姓\s*名|Name)\s*[:：]\s*(.+)$`)
	// 清理标题装饰符号
	headingPrefixRe = regexp.MustCompile(`^(?:[一二三四五六七八九十]+[、.．\s]+|\d+[、.．)）]\s*|[【\[◆●■▪▸►▌|·\-—=*#★☆]+\s*)`)
	headingSuffixRe = regexp.MustCompile(`[\s】\]◆●■▪▸►▌|·\-—=*#★☆:：]+$`)
)

type sectionPattern struct {
	key      string
	keywords []string
}

var knownSections = []sectionPattern{
	{
		key: "advantage",
		keywords: []string{
			"个人优势", "核心优势", "个人简介", "个人总结", "自我评价", "自我介绍", "个人概述", "简介",
			"summary", "profile", "about me", "personal summary", "professional summary",
		},
	},
	{
		key: "expectation",
		keywords: []string{
			"期望职位", "求职意向", "期望工作", "职业目标", "意向岗位",
			"job objective", "career objective", "objective",
		},
	},
	{
		key: "work",
		keywords: []string{
			"工作经历", "工作经验", "任职经历", "职业经历", "工作履历", "实习经历", "实习经验", "工作及实习经历",
			"work experience", "experience", "employment", "professional experience", "internship",
		},
	},
	{
		key: "project",
		keywords: []string{
			"项目经历", "项目经验", "代表项目", "核心项目", "个人项目", "开源项目", "主要项目",
			"projects", "project experience", "selected projects", "open source",
		},
	},
	{
		key: "education",
		keywords: []string{
			"教育经历", "教育背景", "学历背景", "学术背景", "校园经历", "教育情况",
			"education", "educational background", "academic background",
		},
	},
	{
		key: "skills",
		keywords: []string{
			"专业技能", "技能特长", "技能清单", "技术栈", "核心技能", "个人技能", "掌握技能", "技能",
			"skills", "technical skills", "core skills", "tech stack",
		},
	},
	{
		key: "awards",
		keywords: []string{
			"获奖经历", "荣誉奖项", "个人荣誉", "奖项证书", "资格证书", "获奖情况", "所获荣誉", "证书",
			"awards", "honors", "certifications", "honors & awards",
		},
	},
	{
		key: "portfolio",
		keywords: []string{
			"作品集", "个人作品", "博客与开源", "社交链接", "相关链接",
			"portfolio", "links",
		},
	},
	{
		key: "other",
		keywords: []string{
			"附加信息", "其他信息", "兴趣爱好", "语言能力", "基本信息", "个人资料", "联系方式",
			"additional information", "languages", "interests", "basic info",
		},
	},
}

// Parse 解析本地上传的 PDF / Markdown / 纯文本简历，产出统一的 store.Resume 结构。
func Parse(filename string, data []byte, label string) (store.Resume, error) {
	if len(data) == 0 {
		return store.Resume{}, errors.New("简历文件内容为空")
	}

	ext := strings.ToLower(strings.TrimSpace(filepath.Ext(filename)))
	source := ""
	switch ext {
	case ".pdf":
		source = "pdf"
	case ".md", ".markdown":
		source = "markdown"
	case ".txt":
		source = "text"
	default:
		if bytes.HasPrefix(bytes.TrimSpace(data), []byte("%PDF-")) {
			source = "pdf"
		} else {
			return store.Resume{}, fmt.Errorf("不支持的简历格式 %q，仅支持 PDF、Markdown (.md) 或纯文本 (.txt)", ext)
		}
	}

	var rawText string
	var err error
	if source == "pdf" {
		rawText, err = extractPDFText(data)
		if err != nil {
			return store.Resume{}, err
		}
	} else {
		rawText = string(stripUTF8BOM(data))
	}

	text := normalizeResumeText(rawText)
	if strings.TrimSpace(text) == "" {
		if source == "pdf" {
			return store.Resume{}, errors.New("未能从 PDF 中提取到有效文字（可能是纯图片扫描件）")
		}
		return store.Resume{}, errors.New("简历内容为空")
	}

	finalLabel := strings.TrimSpace(label)
	if finalLabel == "" {
		finalLabel = strings.TrimSpace(filepath.Base(filename))
	}
	if finalLabel == "" || finalLabel == "." || finalLabel == string(filepath.Separator) {
		finalLabel = "本地导入简历"
	}

	return parseStructuredText(text, source, finalLabel), nil
}

func stripUTF8BOM(b []byte) []byte {
	return bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
}

func normalizeResumeText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	lines := strings.Split(s, "\n")
	out := make([]string, 0, len(lines))
	blankRun := 0
	for _, line := range lines {
		trimmedRight := strings.TrimRightFunc(line, unicode.IsSpace)
		if strings.TrimSpace(trimmedRight) == "" {
			blankRun++
			if blankRun <= 1 && len(out) > 0 {
				out = append(out, "")
			}
			continue
		}
		blankRun = 0
		out = append(out, trimmedRight)
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func parseStructuredText(text, source, label string) store.Resume {
	phone := extractPhone(text)
	email := extractEmail(text)
	name := extractName(text)
	sections := splitSections(text, source == "markdown")

	return store.Resume{
		Name:     name,
		Phone:    phone,
		Email:    email,
		Sections: sections,
		Text:     text,
		Source:   source,
		Label:    label,
		SyncedAt: time.Now().UnixMilli(),
	}
}

func extractPhone(text string) string {
	m := phoneRe.FindStringSubmatch(text)
	if len(m) < 2 {
		return ""
	}
	// 去除中间空格或横杠，返回干净的 11 位手机号
	var b strings.Builder
	for _, r := range m[1] {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func extractEmail(text string) string {
	return emailRe.FindString(text)
}

func extractName(text string) string {
	lines := strings.Split(text, "\n")

	// 1. 优先取首个 Markdown 一级标题 `# 姓名`
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		if m := mdHeadingRe.FindStringSubmatch(line); len(m) == 3 && len(m[1]) == 1 {
			if candidate := cleanNameCandidate(m[2]); candidate != "" {
				return candidate
			}
		}
	}

	// 2. 扫描前 8 行非空文本：支持「姓名：张三」或首行姓名
	nonEmpty := 0
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		nonEmpty++
		if nonEmpty > 8 {
			break
		}
		if m := nameFieldRe.FindStringSubmatch(line); len(m) == 2 {
			if candidate := cleanNameCandidate(m[1]); candidate != "" {
				return candidate
			}
		}
		// 跳过二级以下标题和已知章节标题
		if m := mdHeadingRe.FindStringSubmatch(line); len(m) == 3 {
			continue
		}
		if _, _, _, ok := matchPlainHeading(line); ok {
			continue
		}
		if nonEmpty == 1 {
			if candidate := cleanNameCandidate(line); candidate != "" {
				return candidate
			}
		}
	}
	return ""
}

func cleanNameCandidate(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.Trim(s, "*_`~#【】[]()（） ")
	if s == "" {
		return ""
	}
	// 常见格式：「张三 | 高级 Go 工程师」或「张三 - 个人简历」
	for _, sep := range []string{" | ", "|", "｜", " · ", " / ", " - ", " — "} {
		if idx := strings.Index(s, sep); idx > 0 {
			left := strings.TrimSpace(s[:idx])
			if left != "" && !strings.Contains(left, "@") && extractPhone(left) == "" {
				s = left
				break
			}
		}
	}
	// 去除常见简历标题后缀
	for _, suffix := range []string{"的个人简历", "个人简历", "的简历", "简历", "Resume", "CV"} {
		if strings.HasSuffix(s, suffix) && len(s) > len(suffix) {
			s = strings.TrimSpace(strings.TrimSuffix(s, suffix))
			s = strings.TrimRight(s, "-—·_ ")
		}
	}
	if s == "" {
		return ""
	}
	// 排除联系方式或已知章节名
	if strings.Contains(s, "@") || extractPhone(s) != "" {
		return ""
	}
	if _, _, _, ok := matchPlainHeading(s); ok {
		return ""
	}
	// 排除列表项和过长句子
	if strings.HasPrefix(s, "-") || strings.HasPrefix(s, "•") || strings.HasPrefix(s, ">") {
		return ""
	}
	runeLen := utf8.RuneCountInString(s)
	if runeLen < 2 || runeLen > 24 {
		return ""
	}
	return s
}

func splitSections(text string, isMarkdown bool) []store.Section {
	lines := strings.Split(text, "\n")
	type rawSection struct {
		key   string
		label string
		lines []string
	}

	var sections []rawSection
	var preamble []string
	var cur *rawSection

	flushCurrent := func() {
		if cur != nil {
			sections = append(sections, *cur)
			cur = nil
		}
	}

	for _, rawLine := range lines {
		trimmed := strings.TrimSpace(rawLine)

		// 1. Markdown `## ` / `### ` 标题拆分
		if m := mdHeadingRe.FindStringSubmatch(trimmed); len(m) == 3 {
			level := len(m[1])
			heading := cleanHeadingLabel(m[2])
			if level == 1 {
				// 一级标题通常是姓名，放入前言而非正文分区
				if cur == nil {
					preamble = append(preamble, rawLine)
					continue
				}
			}
			if level == 2 || level == 3 {
				if heading != "" {
					flushCurrent()
					key := canonicalSectionKey(heading)
					cur = &rawSection{key: key, label: heading}
					continue
				}
			}
		}

		// 2. 常见中文 / 英文简历章节标题（纯文本 / PDF / 无 # 标记的 Markdown）
		if !isMarkdown || cur == nil || !strings.HasPrefix(trimmed, "#") {
			if key, heading, rest, ok := matchPlainHeading(trimmed); ok {
				flushCurrent()
				cur = &rawSection{key: key, label: heading}
				if rest != "" {
					cur.lines = append(cur.lines, rest)
				}
				continue
			}
		}

		if cur != nil {
			cur.lines = append(cur.lines, rawLine)
		} else {
			preamble = append(preamble, rawLine)
		}
	}
	flushCurrent()

	// 组装最终非空分区，保证 Key 唯一
	usedKeys := make(map[string]int)
	result := make([]store.Section, 0, len(sections))
	nextKey := func(base string) string {
		if base == "" {
			base = "section"
		}
		usedKeys[base]++
		if usedKeys[base] == 1 {
			return base
		}
		return fmt.Sprintf("%s-%d", base, usedKeys[base])
	}

	for _, sec := range sections {
		body := strings.TrimSpace(strings.Join(sec.lines, "\n"))
		if body == "" {
			continue
		}
		result = append(result, store.Section{
			Key:   nextKey(sec.key),
			Label: sec.label,
			Text:  body,
		})
	}

	// 如果前面还有实质性前言内容（如未归类的个人简介，不只是姓名+联系方式），保留为「基本信息」
	if len(result) > 0 {
		preText := trimHeaderLinesFromPreamble(preamble)
		if utf8.RuneCountInString(preText) >= 20 {
			result = append([]store.Section{{
				Key:   nextKey("basic"),
				Label: "基本信息",
				Text:  preText,
			}}, result...)
		}
	}

	// 如果没识别到任何分区，保留完整正文为一个分区，避免前端空分区展示
	if len(result) == 0 && strings.TrimSpace(text) != "" {
		result = append(result, store.Section{
			Key:   "content",
			Label: "简历正文",
			Text:  text,
		})
	}

	return result
}

func trimHeaderLinesFromPreamble(preamble []string) string {
	var kept []string
	for i, raw := range preamble {
		t := strings.TrimSpace(raw)
		if t == "" {
			continue
		}
		if i == 0 && strings.HasPrefix(t, "# ") {
			continue
		}
		if isPureContactLine(t) {
			continue
		}
		kept = append(kept, raw)
	}
	return strings.TrimSpace(strings.Join(kept, "\n"))
}

func isPureContactLine(line string) bool {
	if extractPhone(line) == "" && extractEmail(line) == "" {
		return false
	}
	rest := phoneRe.ReplaceAllString(line, " ")
	rest = emailRe.ReplaceAllString(rest, " ")
	for _, tok := range []string{"手机号", "手机", "电话", "联系方式", "邮箱", "电子邮箱", "Phone", "Tel", "Email", "Mail", "Mobile"} {
		rest = strings.ReplaceAll(rest, tok, "")
		rest = strings.ReplaceAll(rest, strings.ToLower(tok), "")
	}
	rest = strings.Trim(rest, " \t|｜·/:-—：,，;；()（）[]【】")
	return utf8.RuneCountInString(rest) < 6
}

func cleanHeadingLabel(s string) string {
	s = strings.TrimSpace(s)
	s = strings.Trim(s, "*_`~")
	s = headingPrefixRe.ReplaceAllString(s, "")
	s = headingSuffixRe.ReplaceAllString(s, "")
	return strings.TrimSpace(s)
}

func canonicalSectionKey(label string) string {
	lower := strings.ToLower(strings.TrimSpace(label))
	for _, pat := range knownSections {
		for _, kw := range pat.keywords {
			if lower == kw || strings.Contains(lower, kw) {
				return pat.key
			}
		}
	}
	return slugifyKey(label)
}

func slugifyKey(label string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(label) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		} else if unicode.Is(unicode.Han, r) {
			b.WriteRune(r)
		} else if (r == ' ' || r == '-' || r == '_') && b.Len() > 0 {
			s := b.String()
			if s[len(s)-1] != '-' {
				b.WriteByte('-')
			}
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "section"
	}
	return out
}

// matchPlainHeading 识别纯文本或 PDF 中的常见中文/英文简历章节标题。
// 支持「工作经历」「【专业技能】」「专业技能：Go / Rust」以及「工作经历 / Work Experience」。
func matchPlainHeading(line string) (key, label, inlineRest string, ok bool) {
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return "", "", "", false
	}
	// 排除列表项和引用
	if strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "* ") || strings.HasPrefix(trimmed, "• ") || strings.HasPrefix(trimmed, ">") {
		return "", "", "", false
	}

	// 先检查「标题：同行内容」格式
	headPart := trimmed
	restPart := ""
	if idx := strings.IndexAny(trimmed, "：:"); idx > 0 {
		left := strings.TrimSpace(trimmed[:idx])
		right := strings.TrimSpace(trimmed[idx+1:])
		if utf8.RuneCountInString(left) <= 16 {
			headPart = left
			restPart = right
		}
	}

	cleaned := cleanHeadingLabel(headPart)
	if cleaned == "" || utf8.RuneCountInString(cleaned) > 32 {
		return "", "", "", false
	}
	// 如果冒号前后面含句号/逗号，一般是正文句子而不是标题
	if strings.ContainsAny(cleaned, "。，,；;！？!?") {
		return "", "", "", false
	}

	lower := strings.ToLower(cleaned)
	// 支持中英双语标题，如「工作经历 / Work Experience」或「工作经历 Work Experience」
	primaryPart := lower
	for _, sep := range []string{"/", "|", "｜", "·"} {
		if idx := strings.Index(primaryPart, sep); idx > 0 {
			primaryPart = strings.TrimSpace(primaryPart[:idx])
			break
		}
	}

	for _, pat := range knownSections {
		for _, kw := range pat.keywords {
			if lower == kw || primaryPart == kw {
				// 使用主标题作为清晰展示标签
				displayLabel := cleaned
				if restPart == "" {
					return pat.key, displayLabel, "", true
				}
				return pat.key, displayLabel, restPart, true
			}
			// 支持「工作经历 Work Experience」空格拼接形式（仅当 kw 为中文标题时）
			if strings.HasPrefix(lower, kw+" ") && utf8.RuneCountInString(cleaned) <= 28 {
				return pat.key, cleaned, restPart, true
			}
		}
	}

	return "", "", "", false
}
