package greet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"jobdesk/internal/appcfg"
	"log"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"jobdesk/internal/llm"
	"jobdesk/internal/store"
)

const System = `你是求职者本人，正在 BOSS 直聘上给招聘方发第一条消息。

要求：
- 中文，整条不超过 120 字（含标点），只写一段，不要分点、不要 emoji、不要空话开场。
- 第一句说明来意并点出岗位名称。
- 中间 1-2 句只引用简历里真实存在的经历/技能，挑与岗位要求最贴近的两三个点；简历里没有的内容一律不许编造。
- 最后一句问一个具体问题（例如团队当前的技术方向、这个岗位最看重的能力）。
- 不要出现"您好，我是……"这类模板句，不要提到 AI、模型或"生成"。`

const LowMatchSystem = `你是求职者本人，正在 BOSS 直聘上给招聘方发第一条消息。

已知：这个岗位的核心技术栈与我的简历有明显差距（差距见用户消息）。
要求：
- 中文，整条不超过 120 字（含标点），只写一段，不要分点、不要 emoji。
- 绝不编造简历里没有的技术栈经验，不要暗示自己做过该技术栈的项目。
- 第一句说明来意并点出岗位名称，可以坦白说明我是不同技术栈。
- 用 1 句写出简历里可以迁移过去的真实能力（如底层调试、性能优化、并发、工程化），只引用简历里有的。
- 用 1 句说明我愿意转的原因或已经在做的准备；简历里没有学习证据就不要写进度。
- 最后问一个具体问题（例如这个岗位更看重哪些底层能力、团队是否接受跨栈转岗）。`

type Brief struct {
	JobID       string
	Title       string
	Company     string
	Meta        []string
	Tags        []string
	Description string
}

func Build(job Brief, resumeText string) (system string, user string) {
	var builder strings.Builder
	builder.WriteString("岗位信息：\n")
	builder.WriteString("职位：" + fallback(job.Title, "（未知）") + "\n")
	if job.Company != "" {
		builder.WriteString("公司：" + job.Company + "\n")
	}
	if len(job.Meta) > 0 {
		builder.WriteString("条件：" + strings.Join(job.Meta, " / ") + "\n")
	}
	if len(job.Tags) > 0 {
		builder.WriteString("标签：" + strings.Join(job.Tags, "、") + "\n")
	}
	if job.Description != "" {
		builder.WriteString("职位描述：\n" + clamp(job.Description, 2000) + "\n")
	}
	builder.WriteString("\n我的简历：\n")
	builder.WriteString(fallback(strings.TrimSpace(resumeText), "（简历为空，只能写与岗位相关且不涉及个人经历的简短自荐）"))
	return System, builder.String()
}

// Normalize 去掉模型偶尔加的前后缀、引号和多余空行。
func Normalize(raw string) string {
	text := strings.TrimSpace(raw)
	text = strings.Trim(text, "\"'“”『』「」")

	for _, prefix := range []string{"打招呼语：", "问候语：", "消息：", "回复："} {
		text = strings.TrimPrefix(text, prefix)
	}
	text = strings.TrimSpace(text)

	lines := make([]string, 0, 4)
	for _, line := range strings.Split(text, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			lines = append(lines, trimmed)
		}
	}
	return strings.Join(lines, " ")
}

type Options struct {
	Tone         string `json:"tone,omitempty"`
	MaxChars     int    `json:"maxChars,omitempty"`
	ExtraNote    string `json:"extraNote,omitempty"`
	CustomPrompt string `json:"customPrompt,omitempty"`
	Variants     int    `json:"variants,omitempty"`
}

var toneGuides = map[string]string{
	"professional": "表达风格（专业克制）：沉稳理性、用词专业平实，以事实与岗位匹配度为核心，不夸大、不卑不亢。",
	"enthusiastic": "表达风格（积极主动）：展现出对岗位与团队的真诚兴趣和推进意愿，语气热情大方但不浮夸、不谄媚。",
	"concise":      "表达风格（精炼短句）：语句极简干练，尽量使用短句直奔重点，去掉一切修饰废话，提升阅读效率。",
	"story":        "表达风格（项目成果导向）：优先突出简历中真实可核验的项目落地结果、性能/业务提升数据与解决过的关键难题（严禁编造简历中不存在的数字）。",
}

func ResolveOptions(opts Options, prefs appcfg.GreetPrefs) Options {
	base := appcfg.NormalizeGreetPrefs(prefs)

	tone := strings.ToLower(strings.TrimSpace(opts.Tone))
	if _, ok := toneGuides[tone]; !ok {
		tone = base.Tone
	}

	maxChars := base.MaxChars
	if opts.MaxChars > 0 {
		maxChars = opts.MaxChars
		if maxChars < 60 {
			maxChars = 60
		} else if maxChars > 240 {
			maxChars = 240
		}
	}

	extraNote := base.ExtraNote
	if trimmed := strings.TrimSpace(opts.ExtraNote); trimmed != "" {
		extraNote = trimmed
	}

	customPrompt := base.CustomPrompt
	if trimmed := strings.TrimSpace(opts.CustomPrompt); trimmed != "" {
		customPrompt = trimmed
	}

	variants := base.DefaultVariants
	if opts.Variants > 0 {
		variants = opts.Variants
		if variants > 3 {
			variants = 3
		}
	}

	return Options{
		Tone:         tone,
		MaxChars:     maxChars,
		ExtraNote:    extraNote,
		CustomPrompt: customPrompt,
		Variants:     variants,
	}
}

func BuildSystemPrompt(lowMatch bool, opts Options) string {
	resolved := ResolveOptions(opts, appcfg.DefaultGreetPrefs())

	var builder strings.Builder
	if lowMatch {
		builder.WriteString("你是求职者本人，正在 BOSS 直聘上给招聘方发第一条消息。\n\n")
		builder.WriteString("已知：这个岗位的核心技术栈与我的简历有明显差距（差距见用户消息）。\n")
		builder.WriteString("要求：\n")
		builder.WriteString(fmt.Sprintf("- 中文，每条不超过 %d 字（含标点），只写一段，不要分点、不要 emoji。\n", resolved.MaxChars))
		builder.WriteString("- 绝不编造简历里没有的技术栈经验，不要暗示自己做过该技术栈的项目。\n")
		builder.WriteString("- 第一句说明来意并点出岗位名称，可以坦白说明我是不同技术栈。\n")
		builder.WriteString("- 用 1 句写出简历里可以迁移过去的真实能力（如底层调试、性能优化、并发、工程化），只引用简历里有的。\n")
		builder.WriteString("- 用 1 句说明我愿意转的原因或已经在做的准备；简历里没有学习证据就不要写进度。\n")
		builder.WriteString("- 最后问一个具体问题（例如这个岗位更看重哪些底层能力、团队是否接受跨栈转岗）。\n")
		builder.WriteString("- 不要提到 AI、模型或\"生成\"。")
	} else {
		builder.WriteString("你是求职者本人，正在 BOSS 直聘上给招聘方发第一条消息。\n\n")
		builder.WriteString("要求：\n")
		builder.WriteString(fmt.Sprintf("- 中文，每条不超过 %d 字（含标点），只写一段，不要分点、不要 emoji、不要空话开场。\n", resolved.MaxChars))
		builder.WriteString("- 第一句说明来意并点出岗位名称。\n")
		builder.WriteString("- 中间 1-2 句只引用简历里真实存在的经历/技能，挑与岗位要求最贴近的两三个点；简历里没有的内容一律不许编造。\n")
		builder.WriteString("- 最后一句问一个具体问题（例如团队当前的技术方向、这个岗位最看重的能力）。\n")
		builder.WriteString("- 不要出现\"您好，我是……\"这类模板句，不要提到 AI、模型或\"生成\"。")
	}

	if guide, ok := toneGuides[resolved.Tone]; ok {
		builder.WriteString("\n- " + guide)
	}
	if resolved.ExtraNote != "" {
		builder.WriteString("\n- 个人补充信息（自然融入正文，不要生硬罗列）：" + clamp(resolved.ExtraNote, 300))
	}
	if resolved.CustomPrompt != "" {
		builder.WriteString("\n- 额外自定义要求（在不违背「绝不编造简历外经历」原则的前提下遵守）：" + clamp(resolved.CustomPrompt, 500))
	}

	if resolved.Variants > 1 {
		var angles []string
		if lowMatch {
			angles = []string{
				"版本 1 侧重坦诚说明跨栈背景与转岗动机",
				"版本 2 侧重可迁移的真实底层工程能力",
				"版本 3 侧重结合业务方向向团队提出具体问题",
			}
		} else {
			angles = []string{
				"版本 1 侧重技术栈与岗位核心要求匹配切入",
				"版本 2 侧重真实项目成果数据与解决的难题切入",
				"版本 3 侧重业务场景理解与向团队提问互动切入",
			}
		}
		if resolved.Variants < len(angles) {
			angles = angles[:resolved.Variants]
		}
		builder.WriteString(fmt.Sprintf("\n- 多版本输出：请一次性输出 %d 个不同切入角度的版本（%s），彼此表述要有明显区分，每条都必须独立完整且不超过 %d 字。",
			resolved.Variants, strings.Join(angles, "；"), resolved.MaxChars))
		builder.WriteString("\n- 只输出一个合法 JSON 对象，不要包含额外解释文字或 Markdown 代码块，格式严格如下：\n{\"variants\":[\"版本1正文\",\"版本2正文\",\"版本3正文\"]}")
	}

	return builder.String()
}

func promptFor(assessment Assessment, job Brief, resumeText string) (system, user string) {
	system, user = Build(job, resumeText)
	if assessment.Level != "low" {
		return system, user
	}

	system = LowMatchSystem
	if len(assessment.Gaps) > 0 {
		user += "\n\n已知差距（不要假装具备）：" + strings.Join(assessment.Gaps, "、")
	}
	return system, user
}

func promptForWithOptions(assessment Assessment, job Brief, resumeText string, opts Options) (system, user string) {
	_, user = Build(job, resumeText)
	lowMatch := assessment.Level == "low"
	if lowMatch && len(assessment.Gaps) > 0 {
		user += "\n\n已知差距（不要假装具备）：" + strings.Join(assessment.Gaps, "、")
	}
	return BuildSystemPrompt(lowMatch, opts), user
}

type Result struct {
	Text        string     `json:"text"`
	Variants    []string   `json:"variants"`
	Assessment  Assessment `json:"assessment"`
	Violations  []string   `json:"violations"`
	Regenerated bool       `json:"regenerated"`
}

func Generate(ctx context.Context, st *store.Store, providerStore *appcfg.ProviderStore, job Brief) (Result, error) {
	return GenerateWithOptions(ctx, st, providerStore, job, Options{})
}

func GenerateWithOptions(ctx context.Context, st *store.Store, providerStore *appcfg.ProviderStore, job Brief, opts Options) (Result, error) {
	if providerStore == nil {
		return Result{}, errors.New("还没有可用的模型：先在「模型」页添加平台并选择默认模型")
	}
	found, ok := providerStore.DefaultModel()
	if !ok {
		return Result{}, errors.New("还没有可用的模型：先在「模型」页添加平台并选择默认模型")
	}
	provider := &found
	if !llm.IsChatModel(provider.DefaultModel) {
		return Result{}, fmt.Errorf("默认模型 %s 不是对话模型（生图/视频/语音类），请在「模型」页换一个", provider.DefaultModel)
	}

	effective := ResolveOptions(opts, providerStore.LoadSettings().GreetPrefs)

	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()

	resume, err := st.LatestResume()
	if err != nil {
		return Result{}, err
	}
	resumeText := ""
	var resumeStamp int64
	if resume != nil {
		resumeText = resumeAsText(resume)
		resumeStamp = resume.SyncedAt
	}

	// 评估失败不影响生成：退化成通用 prompt，但不能伪造一个 medium 写进库，
	// 否则会覆盖用户之前的真实评估，并让 FindAssertions 因 gaps 为空而完全失效。
	assessment, assessErr := Assess(ctx, provider, job, resumeText, resumeStamp)
	if assessErr != nil {
		assessment = Assessment{Level: "", Gaps: []string{}, Transferable: []string{}, Failed: true}
		log.Printf("评估岗位匹配度失败 (job=%s): %v", job.JobID, assessErr)
	}

	system, user := promptForWithOptions(assessment, job, resumeText, effective)

	if effective.Variants <= 1 {
		// 推理型模型可能把 token 全花在 reasoning 上、正文为空：放大预算重试一次
		for _, limit := range []int{1500, 3000} {
			request := llm.ChatRequest{
				Kind:        provider.Kind,
				BaseURL:     provider.BaseURL,
				APIKey:      provider.APIKey,
				Model:       provider.DefaultModel,
				System:      system,
				Messages:    []llm.Message{{Role: "user", Content: user}},
				MaxTokens:   limit,
				Temperature: 0.6,
			}
			text, err := llm.Chat(ctx, request)
			if err != nil {
				return Result{Assessment: assessment}, err
			}
			if normalized := Normalize(text); normalized != "" {
				final, violations, regenerated, err := enforce(normalized, assessment, provider, system, user, ctx)
				// 字数硬上限：提示词约束之外生成后按 MaxChars 截到句界，防止超长正文直接落库
				final = clampChars(final, effective.MaxChars)
				if err == nil {
					persistJobGreeting(st, job.JobID, assessment, final)
				}
				return Result{
					Text:        final,
					Variants:    []string{final},
					Assessment:  assessment,
					Violations:  violations,
					Regenerated: regenerated,
				}, err
			}
		}
		return Result{Assessment: assessment}, errors.New("模型没返回正文（可能只输出了推理内容），换一个对话模型或再点一次")
	}

	// 多版本模式：重写单条违规版本时使用单版本 System Prompt，避免重写时又吐出 JSON
	singleOpts := effective
	singleOpts.Variants = 1
	singleSystem := BuildSystemPrompt(assessment.Level == "low", singleOpts)

	for _, limit := range []int{2200, 4000} {
		request := llm.ChatRequest{
			Kind:        provider.Kind,
			BaseURL:     provider.BaseURL,
			APIKey:      provider.APIKey,
			Model:       provider.DefaultModel,
			System:      system,
			Messages:    []llm.Message{{Role: "user", Content: user}},
			MaxTokens:   limit,
			Temperature: 0.7,
		}
		raw, err := llm.Chat(ctx, request)
		if err != nil {
			return Result{Assessment: assessment}, err
		}
		if strings.TrimSpace(raw) == "" {
			continue
		}
		parsed, parseErr := parseVariants(raw, effective.Variants)
		if parseErr != nil || len(parsed) == 0 {
			continue
		}

		finalVariants := make([]string, 0, len(parsed))
		allViolations := make([]string, 0)
		seenViolation := make(map[string]bool)
		anyRegenerated := false

		for _, item := range parsed {
			final, violations, regenerated, enforceErr := enforce(item, assessment, provider, singleSystem, user, ctx)
			if regenerated {
				anyRegenerated = true
			}
			for _, v := range violations {
				key := strings.ToLower(v)
				if !seenViolation[key] {
					seenViolation[key] = true
					allViolations = append(allViolations, v)
				}
			}
			finalVariants = append(finalVariants, clampChars(final, effective.MaxChars))
			if enforceErr != nil {
				return Result{
					Text:        finalVariants[0],
					Variants:    finalVariants,
					Assessment:  assessment,
					Violations:  allViolations,
					Regenerated: anyRegenerated,
				}, enforceErr
			}
		}

		persistJobGreeting(st, job.JobID, assessment, finalVariants[0])
		return Result{
			Text:        finalVariants[0],
			Variants:    finalVariants,
			Assessment:  assessment,
			Violations:  allViolations,
			Regenerated: anyRegenerated,
		}, nil
	}

	return Result{Assessment: assessment}, errors.New("模型没返回可用的多版本打招呼语（可能只输出了推理内容），换一个对话模型或再点一次")
}

func persistJobGreeting(st *store.Store, jobID string, assessment Assessment, text string) {
	if st == nil || strings.TrimSpace(jobID) == "" || strings.TrimSpace(text) == "" {
		return
	}
	at := time.Now().UnixMilli()
	var err error
	if assessment.Failed {
		// 评估失败：只落正文，保留库里原有的匹配度与缺口
		err = st.SaveJobGreetingOnly(jobID, text, at)
	} else {
		err = st.SaveJobGreeting(jobID, assessment.Level, assessment.Gaps, assessment.Transferable, text, at)
	}
	if err != nil {
		log.Printf("保存岗位打招呼语与匹配度失败 (job=%s): %v", jobID, err)
	}
}

var variantPrefixRe = regexp.MustCompile(`^(?:(?:\d+|[一二三四五])[\.、\)）]\s*|[-*•]\s*|(?:版本|角度|方案|打招呼语)\s*[0-9一二三]?\s*(?:[（(][^）)]*[）)])?\s*[：:]\s*)`)

/** looksLikeJSONFragment 判断一行是否 JSON 残片（被截断输出的行回退解析时最容易混进来）：
 *  以 { / [ 开头、"key": 形态、以 `",` 结尾的引号行。此前逐行回退把 `{"replies":["你好",` 之类
 *  JSON 碎片当成了候选回复/打招呼语正文，还短路了上层放大 token 的重试。 */
func looksLikeJSONFragment(line string) bool {
	t := strings.TrimSpace(line)
	if t == "" {
		return false
	}
	if strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[") {
		return true
	}
	if strings.HasPrefix(t, "\"") && strings.Contains(t, "\":") && !strings.Contains(t[1:], " ") {
		return true
	}
	if strings.HasPrefix(t, "\"") && strings.HasSuffix(t, "\",") {
		return true
	}
	return false
}

/** clampChars 按 rune 硬限长：优先在上限内的最后一个句子边界（。！？；）截断，
 *  找不到像样的边界（不足上限 60%）才在上限处硬切。字数此前只有提示词约束，
 *  模型无视提示输出超长文本时照常落库，用户还要自己删。 */
func clampChars(text string, maxRunes int) string {
	if maxRunes <= 0 {
		return text
	}
	runes := []rune(text)
	if len(runes) <= maxRunes {
		return text
	}
	cut := maxRunes
	for i := maxRunes - 1; i >= 0; i-- {
		switch runes[i] {
		case '。', '！', '？', '；', '.', '!', '?', ';':
			if i+1 >= maxRunes*6/10 {
				cut = i + 1
			}
			goto done
		}
	}
done:
	return strings.TrimSpace(string(runes[:cut]))
}

func parseVariants(raw string, maxCount int) ([]string, error) {
	if maxCount < 1 {
		maxCount = 1
	} else if maxCount > 3 {
		maxCount = 3
	}

	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, errors.New("模型返回为空")
	}

	candidates := make([]string, 0, 2)
	if match := codeFenceRe.FindStringSubmatch(trimmed); len(match) > 1 {
		candidates = append(candidates, strings.TrimSpace(match[1]))
	}
	candidates = append(candidates, trimmed)

	for _, candidate := range candidates {
		if items, ok := tryParseVariantsJSON(candidate, maxCount); ok {
			return items, nil
		}
	}

	text := trimmed
	if match := codeFenceRe.FindStringSubmatch(trimmed); len(match) > 1 {
		text = strings.TrimSpace(match[1])
	}

	lines := make([]string, 0, maxCount)
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || looksLikeJSONFragment(line) || line == "{" || line == "}" || line == "[" || line == "]" {
			continue
		}
		if cleaned := cleanVariant(line); cleaned != "" {
			lines = append(lines, cleaned)
		}
	}

	variants := dedupeVariants(lines, maxCount)
	if len(variants) == 0 {
		return nil, errors.New("模型没有返回可解析的打招呼语版本")
	}
	return variants, nil
}

func tryParseVariantsJSON(text string, maxCount int) ([]string, bool) {
	if start, end := strings.Index(text, "{"), strings.LastIndex(text, "}"); start >= 0 && end > start {
		var payload struct {
			Variants []string `json:"variants"`
		}
		if err := json.Unmarshal([]byte(text[start:end+1]), &payload); err == nil {
			if items := dedupeVariants(payload.Variants, maxCount); len(items) > 0 {
				return items, true
			}
		}
	}

	if start, end := strings.Index(text, "["), strings.LastIndex(text, "]"); start >= 0 && end > start {
		var arr []string
		if err := json.Unmarshal([]byte(text[start:end+1]), &arr); err == nil {
			if items := dedupeVariants(arr, maxCount); len(items) > 0 {
				return items, true
			}
		}
	}

	return nil, false
}

func cleanVariant(raw string) string {
	text := strings.TrimSpace(raw)
	text = variantPrefixRe.ReplaceAllString(text, "")
	text = Normalize(text)
	text = variantPrefixRe.ReplaceAllString(text, "")
	return strings.TrimSpace(text)
}

func dedupeVariants(raw []string, maxCount int) []string {
	out := make([]string, 0, maxCount)
	seen := make(map[string]bool, maxCount)
	for _, item := range raw {
		cleaned := cleanVariant(item)
		if cleaned == "" || seen[cleaned] {
			continue
		}
		seen[cleaned] = true
		out = append(out, cleaned)
		if len(out) >= maxCount {
			break
		}
	}
	return out
}

// 各分区给不同预算，避免「项目经历」这种长分区把后面的技能、自我评价挤掉
var sectionBudget = map[string]int{
	"work":      1600,
	"project":   1600,
	"skills":    900,
	"summary":   700,
	"expect":    400,
	"education": 300,
	"extra":     300,
}

const resumeTotalLimit = 6000

func resumeAsText(resume *store.Resume) string {
	var builder strings.Builder
	if resume.Name != "" {
		builder.WriteString("姓名：" + resume.Name + "\n")
	}

	for _, section := range resume.Sections {
		text := strings.TrimSpace(section.Text)
		if text == "" {
			continue
		}
		budget, ok := sectionBudget[section.Key]
		if !ok {
			budget = 600
		}
		builder.WriteString("【" + section.Label + "】\n" + clamp(text, budget) + "\n")
	}

	if builder.Len() == 0 && resume.Text != "" {
		builder.WriteString(resume.Text)
	}
	return clamp(builder.String(), resumeTotalLimit)
}

func clamp(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}

func fallback(value, empty string) string {
	if strings.TrimSpace(value) == "" {
		return empty
	}
	return value
}

func enforce(text string, assessment Assessment, provider *store.Provider, system, user string, ctx context.Context) (string, []string, bool, error) {
	violations := FindAssertions(text, assessment.Gaps)
	if len(violations) == 0 {
		return text, []string{}, false, nil
	}

	retryUser := user + "\n\n警告：上一版把「" + strings.Join(violations, "、") + "」写成了我的经验，这是不允许的。" +
		"请重写：这些词只能出现在「我没有这方面经验」的表述里，绝不能说熟悉/精通/做过/负责。"

	rewritten, err := llm.Chat(ctx, llm.ChatRequest{
		Kind:        provider.Kind,
		BaseURL:     provider.BaseURL,
		APIKey:      provider.APIKey,
		Model:       provider.DefaultModel,
		System:      system,
		Messages:    []llm.Message{{Role: "user", Content: retryUser}},
		MaxTokens:   1500,
		Temperature: 0.4,
	})
	if err != nil {
		return text, violations, true, err
	}

	second := Normalize(rewritten)
	if second == "" {
		return text, violations, true, nil
	}
	return second, FindAssertions(second, assessment.Gaps), true, nil
}

// 技术名词（C++、Qt、DirectShow、FFmpeg…）：只从差距里抽拉丁字母/数字片段，
// 纯中文的差距（如"无音视频经验"）无法可靠做字符串校验，交给模型自己遵守。
var techToken = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+#./-]{1,}`)

var assertVerb = regexp.MustCompile(`熟悉|精通|擅长|掌握|了解|接触过|多年|\d+\s*年|负责|做过|使用过|开发过|写过|上手过`)

var negation = regexp.MustCompile(`无|没有|未|不具备|不算|并非|不是|零|不熟悉|不精通|不擅长|未接触|没接触|没做过|未做过`)

// 子句分隔符：否定只对同一条子句里的技术词生效，不能跨逗号/分号/句末。
var clauseSep = regexp.MustCompile(`[，。；！？,;!?\n]`)

// negationLookback 是技术词前可接受的否定词距离（rune）。
const negationLookback = 6

func FindAssertions(text string, gaps []string) []string {
	if text == "" || len(gaps) == 0 {
		return []string{}
	}

	lower := strings.ToLower(text)
	lowerRunes := []rune(lower)
	found := make([]string, 0, 3)
	seen := map[string]bool{}

	for _, gap := range gaps {
		for _, token := range techToken.FindAllString(gap, -1) {
			key := strings.ToLower(token)
			if seen[key] || utf8.RuneCountInString(token) < 2 {
				continue
			}
			seen[key] = true

			if !asserts(lower, lowerRunes, key) {
				continue
			}
			found = append(found, token)
		}
	}
	return found
}

func isASCIIAlphaNum(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9')
}

func asserts(lower string, runes []rune, key string) bool {
	keyRunes := utf8.RuneCountInString(key)
	for offset := 0; offset < len(lower); {
		index := strings.Index(lower[offset:], key)
		if index < 0 {
			return false
		}
		start := offset + index
		end := start + len(key)

		// 避免子串误判（如 Go 命中 MongoDB、Qt 命中 MQTT），中文紧邻不受影响。
		// 词尾是符号（C++、C#）时其后跟版本数字（C++17）是正常写法，不能因此跳过整条匹配——
		// 漏检恰好发生在 C/C++ 岗位这类最需要防编造的场景。
		beforeAlphaNum := start > 0 && isASCIIAlphaNum(lower[start-1])
		afterAlphaNum := end < len(lower) && isASCIIAlphaNum(lower[end]) && isASCIIAlphaNum(key[len(key)-1])
		if !beforeAlphaNum && !afterAlphaNum {
			runeStart := utf8.RuneCountInString(lower[:start])
			from, to := clauseBounds(runes, runeStart, keyRunes)
			clause := runes[from:to]
			offset := runeStart - from

			// 否定紧邻技术词才算诚实表述；断言动词只认技术词邻近窗口——同一条子句里
			// 远处的「我熟悉 Java」不能把「不是 C++」里的 C++ 判成编造（误报会洗掉诚实表述）
			if !negatedBefore(clause, offset) && verbNearby(clause, offset, keyRunes) {
				return true
			}
		}
		offset = end
	}
	return false
}

// clauseBounds 返回 runes 中包住 [start, start+length) 这条子句的边界（左闭右开）。
func clauseBounds(runes []rune, start, length int) (int, int) {
	from := 0
	for i := start - 1; i >= 0; i-- {
		if clauseSep.MatchString(string(runes[i])) {
			from = i + 1
			break
		}
	}
	to := len(runes)
	for i := start + length; i < len(runes); i++ {
		if clauseSep.MatchString(string(runes[i])) {
			to = i
			break
		}
	}
	return from, to
}

// verbNearby 判断 clause 中技术词邻近窗口内是否有断言动词（前 14 个 rune 或词尾后 8 个 rune）；
// 窗口覆盖「熟悉 C++ 和 Qt」的并列项与「C++ 只是了解」的动词后置，子句内远处的动词不再算数。
// 与否定词的邻近判定对称：动词离得太远，多半是在说另一件事。
func verbNearby(clause []rune, offset, keyRunes int) bool {
	from := offset - 14
	if from < 0 {
		from = 0
	}
	to := offset + keyRunes + 8
	if to > len(clause) {
		to = len(clause)
	}
	if from >= to {
		return false
	}
	return assertVerb.MatchString(string(clause[from:to]))
}

// negatedBefore 判断技术词（在 clause 内的 rune 偏移 offset）前面是否紧跟着否定词。
// 只看前 negationLookback 个 rune，避免「虽然没有 C++ 经验，但熟悉 Qt」里
// 句首的「没有」把后半句的 Qt 也一起否掉。
func negatedBefore(clause []rune, offset int) bool {
	if offset <= 0 {
		return false
	}
	from := offset - negationLookback
	if from < 0 {
		from = 0
	}
	return negation.MatchString(string(clause[from:offset]))
}
