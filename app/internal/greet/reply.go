package greet

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"bossapp/internal/appcfg"
	"bossapp/internal/llm"
	"bossapp/internal/store"
)

// 支持的多轮回复沟通场景。
const (
	ScenarioAuto      = "auto"
	ScenarioSalary    = "salary"
	ScenarioLeaving   = "leaving"
	ScenarioInterview = "interview"
	ScenarioFollowup  = "followup"
)

// ChatTurn 表示聊天记录中的单条消息。
type ChatTurn struct {
	Role string `json:"role"` // "hr" | "me"
	Text string `json:"text"`
}

// ReplyRequest 是多轮回复生成请求。
type ReplyRequest struct {
	Job      store.Job  `json:"job"`
	Messages []ChatTurn `json:"messages"`
	Scenario string     `json:"scenario"` // "auto" | "salary" | "leaving" | "interview" | "followup"
	Hint     string     `json:"hint"`
}

// ReplyResult 是多轮回复生成结果：包含沟通策略与 2~3 条候选回复。
type ReplyResult struct {
	Replies  []string `json:"replies"`
	Strategy string   `json:"strategy"`
}

// ReplySystem 是多轮智能回复的角色设定与输出约束。
const ReplySystem = `你是求职者本人，正在 BOSS 直聘聊天窗口里与招聘方（HR 或业务面试官）进行多轮沟通。

硬性要求：
- 严格以求职者本人第一人称口吻回复，自然、真诚、口语化、简洁干练（符合 BOSS 即时聊天习惯，每条 1-3 句，尽量不超过 120 字，不要分点列表，不要 emoji）。
- 只能引用我简历里真实存在的经历、技能与数据；简历里没有的项目、技术栈或年限绝不编造。
- 绝不暴露 AI、模型、助手或“生成”等字样，也不要说“根据我的简历”。
- 结合最近聊天上下文、岗位信息、沟通场景以及我给的补充要点，提供 2-3 条角度或语气略有不同的候选回复（如：直接务实版 / 热情推进版 / 稳重留余地版），便于我直接点击发送。
- 同时给出 1 句简短实用的沟通策略建议（不超过 60 字），点明这一轮回复的核心意图或注意点。
- 只输出一个合法 JSON 对象，不要包含额外解释文字，格式严格如下：
{"strategy":"一句话沟通策略建议","replies":["候选回复1","候选回复2","候选回复3"]}`

type scenarioSpec struct {
	Label string
	Guide string
}

var scenarioSpecs = map[string]scenarioSpec{
	ScenarioAuto: {
		Label: "智能续聊",
		Guide: "结合对方最新消息自然衔接：正面回应对方关心的问题，顺带体现与岗位的贴合点或礼貌推进下一步沟通。",
	},
	ScenarioSalary: {
		Label: "谈薪资预期",
		Guide: "结合岗位薪资区间、我的真实背景与补充要点，不卑不亢地表达薪资预期，保持谈判弹性，避免把话说死或显得生硬。",
	},
	ScenarioLeaving: {
		Label: "解释离职原因/空窗期",
		Guide: "客观正向、简明扼要地解释离职原因或空窗期，聚焦职业发展、业务调整或能力沉淀，不贬低前雇主，并将话题自然拉回对当前岗位的价值。",
	},
	ScenarioInterview: {
		Label: "约面试时间/确认细节",
		Guide: "积极配合约面节奏，清晰给出方便的时间段或确认面试形式、地点与面试重点，高效促成面试落地。",
	},
	ScenarioFollowup: {
		Label: "发完简历后跟进/破冰催回复",
		Guide: "礼貌不打扰地跟进，用 1 个与岗位强相关的真实亮点或具体小问题自然唤起对方注意力，避免生硬催促或低姿态。",
	},
}

// NormalizeScenario 把未知或空场景归一化为默认的 "auto"。
func NormalizeScenario(raw string) string {
	key := strings.ToLower(strings.TrimSpace(raw))
	if _, ok := scenarioSpecs[key]; ok {
		return key
	}
	return ScenarioAuto
}

const (
	maxChatTurns     = 20
	maxTurnRuneLimit = 400
	maxHintRuneLimit = 300
)

func sanitizeTurns(messages []ChatTurn) []ChatTurn {
	cleaned := make([]ChatTurn, 0, len(messages))
	for _, msg := range messages {
		text := strings.TrimSpace(msg.Text)
		if text == "" {
			continue
		}
		role := strings.ToLower(strings.TrimSpace(msg.Role))
		if role == "me" || role == "self" || role == "user" {
			role = "me"
		} else {
			role = "hr"
		}
		cleaned = append(cleaned, ChatTurn{
			Role: role,
			Text: clamp(text, maxTurnRuneLimit),
		})
	}
	if len(cleaned) > maxChatTurns {
		cleaned = cleaned[len(cleaned)-maxChatTurns:]
	}
	return cleaned
}

func enrichJob(st *store.Store, job store.Job) store.Job {
	if st == nil || strings.TrimSpace(job.ID) == "" || strings.TrimSpace(job.Description) != "" {
		return job
	}
	saved, err := st.GetJob(strings.TrimSpace(job.ID))
	if err != nil || saved == nil {
		return job
	}
	if strings.TrimSpace(job.Title) == "" {
		job.Title = saved.Title
	}
	if strings.TrimSpace(job.Salary) == "" {
		job.Salary = saved.Salary
	}
	if strings.TrimSpace(job.Company) == "" {
		job.Company = saved.Company
	}
	if len(job.Meta) == 0 && len(saved.Meta) > 0 {
		job.Meta = saved.Meta
	}
	if len(job.Tags) == 0 && len(saved.Tags) > 0 {
		job.Tags = saved.Tags
	}
	if strings.TrimSpace(job.Description) == "" {
		job.Description = saved.Description
	}
	if strings.TrimSpace(job.URL) == "" {
		job.URL = saved.URL
	}
	return job
}

// BuildReplyPrompt 组装多轮回复的 system 与 user prompt。
func BuildReplyPrompt(req ReplyRequest, resumeText string) (system string, user string) {
	scenario := NormalizeScenario(req.Scenario)
	spec := scenarioSpecs[scenario]
	turns := sanitizeTurns(req.Messages)

	var builder strings.Builder
	builder.WriteString("沟通场景：" + spec.Label + "（" + scenario + "）\n")
	builder.WriteString("场景要求：" + spec.Guide + "\n")

	builder.WriteString("\n岗位信息：\n")
	builder.WriteString("职位：" + fallback(req.Job.Title, "（未知）") + "\n")
	if strings.TrimSpace(req.Job.Company) != "" {
		builder.WriteString("公司：" + strings.TrimSpace(req.Job.Company) + "\n")
	}
	if strings.TrimSpace(req.Job.Salary) != "" {
		builder.WriteString("薪资：" + strings.TrimSpace(req.Job.Salary) + "\n")
	}
	if len(req.Job.Meta) > 0 {
		builder.WriteString("条件：" + strings.Join(req.Job.Meta, " / ") + "\n")
	}
	if len(req.Job.Tags) > 0 {
		builder.WriteString("标签：" + strings.Join(req.Job.Tags, "、") + "\n")
	}
	if strings.TrimSpace(req.Job.Description) != "" {
		builder.WriteString("职位描述：\n" + clamp(strings.TrimSpace(req.Job.Description), 1800) + "\n")
	}

	builder.WriteString("\n我的简历：\n")
	builder.WriteString(fallback(strings.TrimSpace(resumeText), "（简历为空，切勿虚构具体项目经历、年限或技术栈，围绕当前对话礼貌务实回应）") + "\n")

	builder.WriteString("\n最近聊天记录（按时间从早到晚）：\n")
	for _, turn := range turns {
		speaker := "HR"
		if turn.Role == "me" {
			speaker = "我"
		}
		builder.WriteString(speaker + "：" + turn.Text + "\n")
	}

	if hint := strings.TrimSpace(req.Hint); hint != "" {
		builder.WriteString("\n我的补充要点（请自然融入候选回复中）：\n" + clamp(hint, maxHintRuneLimit) + "\n")
	}

	return ReplySystem, builder.String()
}

// GenerateReply 结合本地最新简历、岗位 JD 与最近聊天记录，生成 2~3 条候选回复及沟通策略。
func GenerateReply(ctx context.Context, st *store.Store, providerStore *appcfg.ProviderStore, req ReplyRequest) (ReplyResult, error) {
	turns := sanitizeTurns(req.Messages)
	if len(turns) == 0 {
		return ReplyResult{}, errors.New("聊天记录为空：请先打开包含对话内容的聊天窗口再试")
	}
	req.Messages = turns

	if providerStore == nil {
		return ReplyResult{}, errors.New("还没有可用的模型：先在「模型」页添加平台并选择默认模型")
	}
	found, ok := providerStore.DefaultModel()
	if !ok {
		return ReplyResult{}, errors.New("还没有可用的模型：先在「模型」页添加平台并选择默认模型")
	}
	provider := &found
	if !llm.IsChatModel(provider.DefaultModel) {
		return ReplyResult{}, fmt.Errorf("默认模型 %s 不是对话模型（生图/视频/语音类），请在「模型」页换一个", provider.DefaultModel)
	}

	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()

	resumeText := ""
	if st != nil {
		resume, err := st.LatestResume()
		if err != nil {
			return ReplyResult{}, err
		}
		if resume != nil {
			resumeText = resumeAsText(resume)
		}
		req.Job = enrichJob(st, req.Job)
	}

	system, user := BuildReplyPrompt(req, resumeText)

	// 推理型模型可能把 token 花在思考内容上，空正文时放大预算重试一次
	for _, limit := range []int{1500, 3000} {
		raw, err := llm.Chat(ctx, llm.ChatRequest{
			Kind:        provider.Kind,
			BaseURL:     provider.BaseURL,
			APIKey:      provider.APIKey,
			Model:       provider.DefaultModel,
			System:      system,
			Messages:    []llm.Message{{Role: "user", Content: user}},
			MaxTokens:   limit,
			Temperature: 0.7,
		})
		if err != nil {
			return ReplyResult{}, err
		}
		if strings.TrimSpace(raw) == "" {
			continue
		}
		result, parseErr := parseReplyResult(raw)
		if parseErr == nil && len(result.Replies) > 0 {
			return result, nil
		}
	}

	return ReplyResult{}, errors.New("模型没有返回可用的候选回复，请换一个对话模型或再试一次")
}

var (
	codeFenceRe     = regexp.MustCompile("(?s)```(?:json|JSON)?\\s*(.*?)\\s*```")
	listPrefixRe    = regexp.MustCompile(`^(?:(?:\d+|[一二三四五])[\.、\)）]\s*|[-*•]\s*|(?:候选回复|回复|版本|方案)\s*[0-9一二三]?\s*[：:]\s*)`)
	strategyLabelRe = regexp.MustCompile(`^(?:沟通策略|策略建议|策略|建议)\s*[：:]\s*`)
)

// parseReplyResult 容错解析模型输出：优先解析 JSON（兼容 Markdown 代码块和前后说明文字），失败时回退为逐条文本解析。
func parseReplyResult(raw string) (ReplyResult, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ReplyResult{}, errors.New("模型返回为空")
	}

	// 1. 尝试从代码块或全文中提取 JSON 对象
	candidates := make([]string, 0, 2)
	if match := codeFenceRe.FindStringSubmatch(trimmed); len(match) > 1 {
		candidates = append(candidates, strings.TrimSpace(match[1]))
	}
	candidates = append(candidates, trimmed)

	for _, candidate := range candidates {
		if parsed, ok := tryParseReplyJSON(candidate); ok {
			return parsed, nil
		}
	}

	// 2. 回退解析：按行提取策略与候选回复
	return fallbackParseReply(trimmed)
}

func tryParseReplyJSON(text string) (ReplyResult, bool) {
	start := strings.Index(text, "{")
	end := strings.LastIndex(text, "}")
	if start < 0 || end <= start {
		return ReplyResult{}, false
	}

	var payload struct {
		Strategy string   `json:"strategy"`
		Replies  []string `json:"replies"`
	}
	if err := json.Unmarshal([]byte(text[start:end+1]), &payload); err != nil {
		return ReplyResult{}, false
	}

	replies := cleanReplies(payload.Replies)
	if len(replies) == 0 {
		return ReplyResult{}, false
	}

	return ReplyResult{
		Strategy: Normalize(payload.Strategy),
		Replies:  replies,
	}, true
}

func fallbackParseReply(raw string) (ReplyResult, error) {
	text := raw
	if match := codeFenceRe.FindStringSubmatch(raw); len(match) > 1 {
		text = strings.TrimSpace(match[1])
	}

	var strategy string
	items := make([]string, 0, 3)

	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || line == "{" || line == "}" || line == "[" || line == "]" {
			continue
		}
		if strategyLabelRe.MatchString(line) {
			if strategy == "" {
				strategy = Normalize(strategyLabelRe.ReplaceAllString(line, ""))
			}
			continue
		}
		cleaned := cleanSingleReply(line)
		if cleaned != "" {
			items = append(items, cleaned)
		}
	}

	replies := cleanReplies(items)
	if len(replies) == 0 {
		return ReplyResult{}, errors.New("模型没有返回可解析的候选回复")
	}

	return ReplyResult{
		Strategy: strategy,
		Replies:  replies,
	}, nil
}

func cleanSingleReply(raw string) string {
	text := strings.TrimSpace(raw)
	text = listPrefixRe.ReplaceAllString(text, "")
	text = Normalize(text)
	// 去掉再次暴露在引号内的前缀（如 "回复1：..."）
	text = listPrefixRe.ReplaceAllString(text, "")
	return strings.TrimSpace(text)
}

func cleanReplies(raw []string) []string {
	out := make([]string, 0, 3)
	seen := make(map[string]bool, 3)
	for _, item := range raw {
		cleaned := cleanSingleReply(item)
		if cleaned == "" || seen[cleaned] {
			continue
		}
		seen[cleaned] = true
		out = append(out, cleaned)
		if len(out) >= 3 {
			break
		}
	}
	return out
}
