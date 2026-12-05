package llm

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
)

// Kind 决定用哪套协议列模型 / 发请求。
const (
	KindOpenAI    = "openai"
	KindAnthropic = "anthropic"
	KindGemini    = "gemini"
)

// Preset 是 models.dev 目录里的一条平台预设。
type Preset struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Kind    string   `json:"kind"`
	BaseURL string   `json:"baseUrl"`
	Env     []string `json:"env,omitempty"`
	Doc     string   `json:"doc,omitempty"`
}

type catalog struct {
	Source    string   `json:"source"`
	SyncedAt  string   `json:"syncedAt"`
	Providers []Preset `json:"providers"`
}

//go:embed catalog.json
var catalogFS embed.FS

var (
	catalogOnce     sync.Once
	cachedCatalog   catalog
	fetchHTTPClient = &http.Client{Timeout: 20 * time.Second}
)

func loadCatalog() catalog {
	catalogOnce.Do(func() {
		data, err := catalogFS.ReadFile("catalog.json")
		if err != nil {
			return
		}
		_ = json.Unmarshal(data, &cachedCatalog)
	})
	return cachedCatalog
}

// Presets 返回内置平台目录（已按常用程度排序）。
func Presets() []Preset { return loadCatalog().Providers }

// CatalogSyncedAt 返回目录同步日期。
func CatalogSyncedAt() string { return loadCatalog().SyncedAt }

func truncateRunes(s string, max int) string {
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}

// FetchModels 用平台自己的协议拉模型列表。
func FetchModels(ctx context.Context, kind, baseURL, apiKey string) ([]string, error) {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		return nil, errors.New("base URL 不能为空")
	}

	endpoint, headers, err := request(kind, base, apiKey)
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}

	resp, err := fetchHTTPClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		snippet := truncateRunes(strings.TrimSpace(string(body)), 300)
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, snippet)
	}

	models, err := parse(kind, body)
	if err != nil {
		return nil, err
	}
	// 生图/视频/语音/向量模型不能对话，直接过滤
	return FilterChatModels(models), nil
}

func request(kind, base, apiKey string) (string, map[string]string, error) {
	switch kind {
	case KindAnthropic:
		if apiKey == "" {
			return "", nil, errors.New("这个平台需要 API key")
		}
		endpoint := base + "/models"
		if !strings.HasSuffix(base, "/v1") {
			endpoint = base + "/v1/models"
		}
		return endpoint, map[string]string{
			"x-api-key":         apiKey,
			"anthropic-version": "2023-06-01",
		}, nil

	case KindGemini:
		if apiKey == "" {
			return "", nil, errors.New("Gemini 需要 API key")
		}
		return base + "/models?key=" + url.QueryEscape(apiKey), nil, nil

	default: // OpenAI 兼容
		headers := map[string]string{}
		if apiKey != "" {
			headers["Authorization"] = "Bearer " + apiKey
		}
		return base + "/models", headers, nil
	}
}

func parse(kind string, body []byte) ([]string, error) {
	if kind == KindGemini {
		var payload struct {
			Models []struct {
				Name        string `json:"name"`
				DisplayName string `json:"displayName"`
			} `json:"models"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			return nil, err
		}
		ids := make([]string, 0, len(payload.Models))
		for _, model := range payload.Models {
			id := strings.TrimPrefix(model.Name, "models/")
			if id != "" {
				ids = append(ids, id)
			}
		}
		return sortUnique(ids), nil
	}

	var payload struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(payload.Data))
	for _, model := range payload.Data {
		if model.ID != "" {
			ids = append(ids, model.ID)
		}
	}
	return sortUnique(ids), nil
}

func sortUnique(ids []string) []string {
	seen := make(map[string]bool, len(ids))
	out := ids[:0]
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	sort.Strings(out)
	return out
}
