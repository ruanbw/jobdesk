package llm

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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

const (
	KindOpenAI    = "openai"
	KindAnthropic = "anthropic"
	KindGemini    = "gemini"
)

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
	fetchHTTPClient = limitedHTTPClient(20 * time.Second)
)

// maxLLMResponseBytes 响应体上限：SDK 解码前不设限时，恶意/被接管的自定义网关
// 可在超时内流式灌入数 GB JSON 吃光内存（MaxTokens 只是请求参数，约束不了对方）。
const maxLLMResponseBytes = 32 << 20

type limitedTransport struct {
	base http.RoundTripper
	max  int64
}

func (t *limitedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	base := t.base
	if base == nil {
		base = http.DefaultTransport
	}
	resp, err := base.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	resp.Body = &limitedBody{ReadCloser: resp.Body, remaining: t.max}
	return resp, nil
}

type limitedBody struct {
	io.ReadCloser
	remaining int64
}

func (b *limitedBody) Read(p []byte) (int, error) {
	if b.remaining <= 0 {
		return 0, fmt.Errorf("响应体超过 %d 字节上限", maxLLMResponseBytes)
	}
	if int64(len(p)) > b.remaining {
		p = p[:b.remaining]
	}
	n, err := b.ReadCloser.Read(p)
	b.remaining -= int64(n)
	return n, err
}

func limitedHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:   timeout,
		Transport: &limitedTransport{max: maxLLMResponseBytes},
	}
}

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

func Presets() []Preset { return loadCatalog().Providers }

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
		// 分页取全：默认一页 20 个，上游模型超过一页时后面的永远选不到。上限仍封顶防畸形上游无限翻页。
		params := anthropic.ModelListParams{Limit: anthropic.Int(1000)}
		for pageCount := 0; pageCount < 20; pageCount++ {
			page, err := client.Models.List(ctx, params)
			if err != nil {
				return nil, formatSDKError(err)
			}
			for _, model := range page.Data {
				if model.ID != "" {
					ids = append(ids, model.ID)
				}
			}
			if !page.HasMore || page.LastID == "" {
				break
			}
			params.AfterID = anthropic.String(page.LastID)
		}

	case KindGemini:
		client, err := newGeminiClient(ctx, base, apiKey, fetchHTTPClient)
		if err != nil {
			return nil, err
		}
		page, err := client.Models.List(ctx, &genai.ListModelsConfig{PageSize: 1000})
		if err != nil {
			return nil, formatSDKError(err)
		}
		// 跟 NextPageToken 翻到最后一页（同样封顶页数防畸形上游）
		for pageCount := 0; pageCount < 20; pageCount++ {
			for _, model := range page.Items {
				id := strings.TrimPrefix(model.Name, "models/")
				if id != "" {
					ids = append(ids, id)
				}
			}
			if page.NextPageToken == "" {
				break
			}
			next, err := page.Next(ctx)
			if err != nil {
				if errors.Is(err, genai.ErrPageDone) {
					break
				}
				return nil, formatSDKError(err)
			}
			page = next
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

	return FilterChatModels(sortUnique(ids)), nil
}

func sortUnique(ids []string) []string {
	slices.Sort(ids)
	return slices.Compact(ids)
}
