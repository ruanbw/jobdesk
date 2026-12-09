package greet

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/hashicorp/golang-lru/v2/expirable"

	"jobdesk/internal/llm"
	"jobdesk/internal/store"
)

type Assessment struct {
	Level        string   `json:"level"` // high | medium | low；评估失败时为空
	Gaps         []string `json:"gaps"`
	Transferable []string `json:"transferable"`
	// Failed 表示这次评估没拿到可用结果（模型没返回、超时、JSON 不可解析）。
	// 此时 Level 为空，且不得把 match_* 写回库。
	Failed bool `json:"failed,omitempty"`
}

const assessSystem = `你是招聘匹配度评估器。给定一份岗位要求和一份候选人简历，只输出一个 JSON 对象，不要任何解释或代码块标记：

{"level":"high|medium|low","gaps":["..."],"transferable":["..."]}

判定标准：
- high：岗位要求的核心技术栈与主要职责，简历里都能找到对应经验。
- medium：方向相同但技术栈部分不同，或经验年限/深度略低于要求。
- low：岗位的核心技术栈（例如 C/C++）在简历里完全没有对应经验，只有可迁移的通用能力。

gaps 写 0-3 条简历真正欠缺的硬性要求，每条不超过 15 字，只写事实，不要建议。
transferable 写 0-3 条简历里能迁移过去的能力，每条不超过 15 字，必须有简历依据。
没有内容就给空数组。`

// 同一岗位 + 同一份简历 + 同一模型的评估缓存 10 分钟，避免每次点生成都多花一次请求
const (
	assessCacheTTL = 10 * time.Minute
	assessCacheMax = 128

	// assessPromptVersion 在改 assessSystem 或 Build 的 user prompt 时递增，
	// 否则改完提示词 10 分钟内仍会命中旧评估。
	assessPromptVersion = "v2"
)

var assessCache = expirable.NewLRU[string, Assessment](assessCacheMax, nil, assessCacheTTL)

// assessKey 覆盖评估的全部输入：岗位（含 JobID，避免同名岗位串味）、模型与
// base URL（同一模型 id 在不同平台能力不同）、简历戳，以及 user prompt 的摘要
// （JD 正文、标签、Meta 都只体现在 prompt 里）。
func assessKey(provider *store.Provider, job Brief, user string, resumeStamp int64) string {
	sum := sha256.Sum256([]byte(user))
	return strings.Join([]string{
		assessPromptVersion,
		job.JobID,
		provider.Kind,
		provider.BaseURL,
		provider.DefaultModel,
		strconv.FormatInt(resumeStamp, 10),
		hex.EncodeToString(sum[:8]),
	}, "|")
}

func Assess(ctx context.Context, provider *store.Provider, job Brief, resumeText string, resumeStamp int64) (Assessment, error) {
	_, user := Build(job, resumeText)
	key := assessKey(provider, job, user, resumeStamp)
	if cached, ok := assessCache.Get(key); ok {
		return cached, nil
	}

	// 推理型模型可能把 token 全花在 reasoning 上、正文为空：放大预算重试一次
	var lastErr error
	for _, limit := range []int{800, 1500} {
		raw, err := llm.Chat(ctx, llm.ChatRequest{
			Kind:        provider.Kind,
			BaseURL:     provider.BaseURL,
			APIKey:      provider.APIKey,
			Model:       provider.DefaultModel,
			System:      assessSystem,
			Messages:    []llm.Message{{Role: "user", Content: user}},
			MaxTokens:   limit,
			Temperature: 0,
		})
		if err != nil {
			return Assessment{}, err
		}
		if strings.TrimSpace(raw) == "" {
			lastErr = errors.New("模型没返回匹配度正文（可能只输出了推理内容）")
			continue
		}

		assessment, err := parseAssessment(raw)
		if err != nil {
			// 解析失败（截断/未知等级）同样走放大预算重试：此前直接返回，上层退化成无差距的通用 prompt，
			// FindAssertions 又因 gaps 为空完全失效。两次解析都失败才对外报错。
			lastErr = err
			continue
		}

		assessCache.Add(key, assessment)
		return assessment, nil
	}
	return Assessment{}, lastErr
}

func parseAssessment(raw string) (Assessment, error) {
	text := strings.TrimSpace(raw)
	text = strings.TrimPrefix(text, "```json")
	text = strings.TrimPrefix(text, "```")
	text = strings.TrimSuffix(text, "```")

	start := strings.Index(text, "{")
	end := strings.LastIndex(text, "}")
	if start < 0 || end <= start {
		return Assessment{}, errors.New("模型没有返回可解析的匹配度 JSON")
	}

	var assessment Assessment
	if err := json.Unmarshal([]byte(text[start:end+1]), &assessment); err != nil {
		return Assessment{}, err
	}

	assessment.Level = strings.ToLower(strings.TrimSpace(assessment.Level))
	switch assessment.Level {
	case "high", "medium", "low":
	default:
		// 未知 level 不能静默改成 medium 落库：那会覆盖岗位原有真实评估，
		// 且与上层「评估失败不得伪造 medium」的约定冲突。按解析失败走重试/失败路径。
		return Assessment{}, fmt.Errorf("模型返回了未知匹配度等级 %q", assessment.Level)
	}
	assessment.Gaps = capAssessmentItems(assessment.Gaps)
	assessment.Transferable = capAssessmentItems(assessment.Transferable)
	return assessment, nil
}

// capAssessmentItems 限制评估条目数与单条长度，避免模型输出把岗位卡撑爆。
func capAssessmentItems(items []string) []string {
	if items == nil {
		return []string{}
	}
	out := make([]string, 0, len(items))
	for _, item := range items {
		item = strings.TrimSpace(item)
		if item == "" {
			continue
		}
		if runes := []rune(item); len(runes) > 50 {
			item = string(runes[:50])
		}
		out = append(out, item)
		if len(out) >= 5 {
			break
		}
	}
	return out
}
