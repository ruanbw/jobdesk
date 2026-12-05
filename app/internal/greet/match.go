package greet

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"sync"
	"time"

	"bossapp/internal/llm"
	"bossapp/internal/store"
)

// Assessment 是一次「岗位 × 简历」匹配度判断的结果。
type Assessment struct {
	Level        string   `json:"level"` // high | medium | low
	Gaps         []string `json:"gaps"`
	Transferable []string `json:"transferable"`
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
)

type cacheEntry struct {
	value Assessment
	at    time.Time
}

var (
	cacheMu sync.Mutex
	caches  = map[string]cacheEntry{}
)

func assessKey(provider *store.Provider, job Brief, resumeStamp int64) string {
	desc := job.Description
	if runes := []rune(desc); len(runes) > 200 {
		desc = string(runes[:200])
	}
	return provider.Kind + "|" + provider.DefaultModel + "|" + job.Title + "|" + desc + "|" + strconv.FormatInt(resumeStamp, 10)
}

func pruneCacheLocked(now time.Time) {
	for k, entry := range caches {
		if now.Sub(entry.at) >= assessCacheTTL {
			delete(caches, k)
		}
	}
	for len(caches) >= assessCacheMax {
		var oldestKey string
		var oldestAt time.Time
		for k, entry := range caches {
			if oldestKey == "" || entry.at.Before(oldestAt) {
				oldestKey = k
				oldestAt = entry.at
			}
		}
		if oldestKey == "" {
			break
		}
		delete(caches, oldestKey)
	}
}

// Assess 用配置的模型判断岗位与简历的匹配档位。
func Assess(ctx context.Context, provider *store.Provider, job Brief, resumeText string, resumeStamp int64) (Assessment, error) {
	key := assessKey(provider, job, resumeStamp)
	now := time.Now()

	cacheMu.Lock()
	if entry, ok := caches[key]; ok {
		if now.Sub(entry.at) < assessCacheTTL {
			cacheMu.Unlock()
			return entry.value, nil
		}
		delete(caches, key)
	}
	cacheMu.Unlock()

	_, user := Build(job, resumeText)
	raw, err := llm.Chat(ctx, llm.ChatRequest{
		Kind:        provider.Kind,
		BaseURL:     provider.BaseURL,
		APIKey:      provider.APIKey,
		Model:       provider.DefaultModel,
		System:      assessSystem,
		Messages:    []llm.Message{{Role: "user", Content: user}},
		MaxTokens:   800,
		Temperature: 0,
	})
	if err != nil {
		return Assessment{}, err
	}

	assessment, err := parseAssessment(raw)
	if err != nil {
		return Assessment{}, err
	}

	cacheMu.Lock()
	now = time.Now()
	pruneCacheLocked(now)
	caches[key] = cacheEntry{value: assessment, at: now}
	cacheMu.Unlock()
	return assessment, nil
}

// parseAssessment 容忍模型套代码块、加前后缀的情况。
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

	switch assessment.Level {
	case "high", "medium", "low":
	default:
		assessment.Level = "medium"
	}
	if assessment.Gaps == nil {
		assessment.Gaps = []string{}
	}
	if assessment.Transferable == nil {
		assessment.Transferable = []string{}
	}
	return assessment, nil
}
