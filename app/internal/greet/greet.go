// Package greet 把岗位 + 简历拼成 prompt，并调用已配置的模型生成打招呼语。
package greet

import (
	"bossapp/internal/appcfg"
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"bossapp/internal/llm"
	"bossapp/internal/store"
)

// System 是生成打招呼语的角色设定与硬约束。
const System = `你是求职者本人，正在 BOSS 直聘上给招聘方发第一条消息。

要求：
- 中文，整条不超过 120 字（含标点），只写一段，不要分点、不要 emoji、不要空话开场。
- 第一句说明来意并点出岗位名称。
- 中间 1-2 句只引用简历里真实存在的经历/技能，挑与岗位要求最贴近的两三个点；简历里没有的内容一律不许编造。
- 最后一句问一个具体问题（例如团队当前的技术方向、这个岗位最看重的能力）。
- 不要出现"您好，我是……"这类模板句，不要提到 AI、模型或"生成"。`

// LowMatchSystem 用于「岗位技术栈与简历明显不符」时的诚实自荐。
const LowMatchSystem = `你是求职者本人，正在 BOSS 直聘上给招聘方发第一条消息。

已知：这个岗位的核心技术栈与我的简历有明显差距（差距见用户消息）。
要求：
- 中文，整条不超过 120 字（含标点），只写一段，不要分点、不要 emoji。
- 绝不编造简历里没有的技术栈经验，不要暗示自己做过该技术栈的项目。
- 第一句说明来意并点出岗位名称，可以坦白说明我是不同技术栈。
- 用 1 句写出简历里可以迁移过去的真实能力（如底层调试、性能优化、并发、工程化），只引用简历里有的。
- 用 1 句说明我愿意转的原因或已经在做的准备；简历里没有学习证据就不要写进度。
- 最后问一个具体问题（例如这个岗位更看重哪些底层能力、团队是否接受跨栈转岗）。`

// Brief 是生成时用到的岗位摘要。
type Brief struct {
	Title       string
	Company     string
	Meta        []string
	Tags        []string
	Description string
}

// Build 组装一次生成请求的输入。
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

// promptFor 按匹配档位选 prompt：低匹配换成诚实自荐，并把差距显式写进输入。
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

// Result 是生成结果，连同匹配度一起返回给调用方。
type Result struct {
	Text       string     `json:"text"`
	Assessment Assessment `json:"assessment"`
	/** 生成后仍被判定为「把差距说成经验」的技术词 */
	Violations []string `json:"violations"`
	/** 是否因为违规重写过一次 */
	Regenerated bool `json:"regenerated"`
}

// Generate 评估匹配度后，按档位选 prompt 生成打招呼语。
func Generate(ctx context.Context, st *store.Store, providerStore *appcfg.ProviderStore, job Brief) (Result, error) {
	found, ok := providerStore.DefaultModel()
	if !ok {
		return Result{}, errors.New("还没有可用的模型：先在「模型」页添加平台并选择默认模型")
	}
	provider := &found
	if !llm.IsChatModel(provider.DefaultModel) {
		return Result{}, fmt.Errorf("默认模型 %s 不是对话模型（生图/视频/语音类），请在「模型」页换一个", provider.DefaultModel)
	}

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

	// 评估失败不影响生成：退化成通用 prompt
	assessment, err := Assess(ctx, provider, job, resumeText, resumeStamp)
	if err != nil {
		assessment = Assessment{Level: "medium", Gaps: []string{}, Transferable: []string{}}
	}

	system, user := promptFor(assessment, job, resumeText)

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
			return Result{Text: final, Assessment: assessment, Violations: violations, Regenerated: regenerated}, err
		}
	}
	return Result{Assessment: assessment}, errors.New("模型没返回正文（可能只输出了推理内容），换一个对话模型或再点一次")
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

// enforce 做确定性的字符串校验：差距里的技术栈不许被写成自己的经验。
// 命中就带着明确指令重写一次；重写后仍命中则如实返回，交给界面提示。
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

// ---- 生成后加固：差距里的技术栈不许被写成自己的经验 ----
// 技术名词（C++、Qt、DirectShow、FFmpeg…）：只从差距里抽拉丁字母/数字片段，
// 纯中文的差距（如"无音视频经验"）无法可靠做字符串校验，交给模型自己遵守。
var techToken = regexp.MustCompile(`[A-Za-z][A-Za-z0-9+#./-]{1,}`)

// 把差距说成自己的经历
var assertVerb = regexp.MustCompile(`熟悉|精通|擅长|掌握|多年|\d+\s*年|负责|做过|使用过|开发过|写过|上手过`)

// 否定的说法是诚实的，放行
var negation = regexp.MustCompile(`无|没有|未|不具备|不算|并非|零`)

const window = 16 // 以命中词为中心检查的字符数

// FindAssertions 找出「把差距里的技术栈说成自己经验」的片段。
// 返回去重后的技术词；否定表达（"无 C++ 经验"）不算违规。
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

		// 避免子串误判（如 Go 命中 MongoDB、Qt 命中 MQTT），中文紧邻不受影响
		beforeAlphaNum := start > 0 && isASCIIAlphaNum(lower[start-1])
		afterAlphaNum := end < len(lower) && isASCIIAlphaNum(lower[end])
		if !beforeAlphaNum && !afterAlphaNum {
			runeStart := utf8.RuneCountInString(lower[:start])
			from := runeStart - window
			if from < 0 {
				from = 0
			}
			to := runeStart + keyRunes + window
			if to > len(runes) {
				to = len(runes)
			}
			context := string(runes[from:to])

			if !negation.MatchString(context) && assertVerb.MatchString(context) {
				return true
			}
		}
		offset = end
	}
	return false
}
