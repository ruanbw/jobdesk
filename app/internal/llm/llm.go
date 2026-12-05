package llm

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/anthropics/anthropic-sdk-go"
	anthropicopt "github.com/anthropics/anthropic-sdk-go/option"
	"github.com/openai/openai-go"
	openaiopt "github.com/openai/openai-go/option"
	"google.golang.org/genai"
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

func newOpenAIClient(baseURL, apiKey string, httpClient *http.Client) openai.Client {
	opts := []openaiopt.RequestOption{
		openaiopt.WithBaseURL(baseURL + "/"),
		openaiopt.WithHTTPClient(httpClient),
		openaiopt.WithMaxRetries(0),
	}
	if apiKey != "" {
		opts = append(opts, openaiopt.WithAPIKey(apiKey))
	} else {
		opts = append(opts, openaiopt.WithAPIKey(""), openaiopt.WithHeaderDel("Authorization"))
	}
	return openai.NewClient(opts...)
}

func newAnthropicClient(baseURL, apiKey string, httpClient *http.Client) (anthropic.Client, error) {
	if apiKey == "" {
		return anthropic.Client{}, errors.New("这个平台需要 API key")
	}
	// anthropic-sdk-go 内部会自动拼 /v1/messages、/v1/models
	root := strings.TrimSuffix(baseURL, "/v1")
	return anthropic.NewClient(
		anthropicopt.WithBaseURL(root),
		anthropicopt.WithAPIKey(apiKey),
		anthropicopt.WithHTTPClient(httpClient),
		anthropicopt.WithMaxRetries(0),
	), nil
}

func newGeminiClient(ctx context.Context, baseURL, apiKey string, httpClient *http.Client) (*genai.Client, error) {
	if apiKey == "" {
		return nil, errors.New("Gemini 需要 API key")
	}
	root, apiVersion := splitGeminiBaseURL(baseURL)
	return genai.NewClient(ctx, &genai.ClientConfig{
		APIKey:     apiKey,
		Backend:    genai.BackendGeminiAPI,
		HTTPClient: httpClient,
		HTTPOptions: genai.HTTPOptions{
			BaseURL:    root,
			APIVersion: apiVersion,
		},
	})
}

func splitGeminiBaseURL(base string) (rootURL, apiVersion string) {
	for _, ver := range []string{"v1beta", "v1alpha", "v1"} {
		suffix := "/" + ver
		if strings.HasSuffix(base, suffix) {
			return strings.TrimSuffix(base, suffix), ver
		}
	}
	return base, "v1beta"
}

func formatSDKError(err error) error {
	if err == nil {
		return nil
	}
	var openAIErr *openai.Error
	if errors.As(err, &openAIErr) && openAIErr.StatusCode > 0 {
		msg := strings.TrimSpace(openAIErr.RawJSON())
		if msg == "" {
			msg = openAIErr.Message
		}
		return fmt.Errorf("HTTP %d: %s", openAIErr.StatusCode, truncateRunes(msg, 300))
	}
	var anthropicErr *anthropic.Error
	if errors.As(err, &anthropicErr) && anthropicErr.StatusCode > 0 {
		msg := strings.TrimSpace(anthropicErr.RawJSON())
		if msg == "" {
			msg = anthropicErr.Error()
		}
		return fmt.Errorf("HTTP %d: %s", anthropicErr.StatusCode, truncateRunes(msg, 300))
	}
	var genaiErr genai.APIError
	if errors.As(err, &genaiErr) && genaiErr.Code > 0 {
		return fmt.Errorf("HTTP %d: %s", genaiErr.Code, truncateRunes(strings.TrimSpace(genaiErr.Message), 300))
	}
	return err
}

// FetchModels 用平台对应的官方 SDK 拉取模型列表。
func FetchModels(ctx context.Context, kind, baseURL, apiKey string) ([]string, error) {
	base := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if base == "" {
		return nil, errors.New("base URL 不能为空")
	}

	var ids []string
	switch kind {
	case KindAnthropic:
		client, err := newAnthropicClient(base, apiKey, fetchHTTPClient)
		if err != nil {
			return nil, err
		}
		page, err := client.Models.List(ctx, anthropic.ModelListParams{})
		if err != nil {
			return nil, formatSDKError(err)
		}
		ids = make([]string, 0, len(page.Data))
		for _, model := range page.Data {
			if model.ID != "" {
				ids = append(ids, model.ID)
			}
		}

	case KindGemini:
		client, err := newGeminiClient(ctx, base, apiKey, fetchHTTPClient)
		if err != nil {
			return nil, err
		}
		page, err := client.Models.List(ctx, nil)
		if err != nil {
			return nil, formatSDKError(err)
		}
		ids = make([]string, 0, len(page.Items))
		for _, model := range page.Items {
			id := strings.TrimPrefix(model.Name, "models/")
			if id != "" {
				ids = append(ids, id)
			}
		}

	default: // OpenAI 兼容
		client := newOpenAIClient(base, apiKey, fetchHTTPClient)
		page, err := client.Models.List(ctx)
		if err != nil {
			return nil, formatSDKError(err)
		}
		ids = make([]string, 0, len(page.Data))
		for _, model := range page.Data {
			if model.ID != "" {
				ids = append(ids, model.ID)
			}
		}
	}

	// 生图/视频/语音/向量模型不能对话，直接过滤
	return FilterChatModels(sortUnique(ids)), nil
}

func sortUnique(ids []string) []string {
	slices.Sort(ids)
	return slices.Compact(ids)
}
