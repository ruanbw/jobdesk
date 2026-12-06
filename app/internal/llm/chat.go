package llm

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/openai/openai-go"
	"github.com/openai/openai-go/shared"
	"google.golang.org/genai"
)

type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type ChatRequest struct {
	Kind        string
	BaseURL     string
	APIKey      string
	Model       string
	System      string
	Messages    []Message
	MaxTokens   int
	Temperature float64
}

var chatHTTPClient = &http.Client{Timeout: 90 * time.Second}

func Chat(ctx context.Context, req ChatRequest) (string, error) {
	base := strings.TrimRight(strings.TrimSpace(req.BaseURL), "/")
	if base == "" {
		return "", errors.New("base URL 不能为空")
	}
	if strings.TrimSpace(req.Model) == "" {
		return "", errors.New("没有选择默认模型")
	}
	if req.MaxTokens <= 0 {
		req.MaxTokens = 800
	}

	switch req.Kind {
	case KindAnthropic:
		return chatAnthropic(ctx, req, base)
	case KindGemini:
		return chatGemini(ctx, req, base)
	default:
		return chatOpenAI(ctx, req, base)
	}
}

func chatOpenAI(ctx context.Context, req ChatRequest, base string) (string, error) {
	client := newOpenAIClient(base, req.APIKey, chatHTTPClient)

	messages := make([]openai.ChatCompletionMessageParamUnion, 0, len(req.Messages)+1)
	if req.System != "" {
		messages = append(messages, openai.SystemMessage(req.System))
	}
	for _, msg := range req.Messages {
		if msg.Role == "assistant" {
			messages = append(messages, openai.AssistantMessage(msg.Content))
		} else {
			messages = append(messages, openai.UserMessage(msg.Content))
		}
	}

	params := openai.ChatCompletionNewParams{
		Model:    shared.ChatModel(req.Model),
		Messages: messages,
	}
	// o 系与 gpt-5 只接受 max_completion_tokens，且不支持自定义 temperature；
	// 其余模型仍发 max_tokens + temperature，避免第三方网关不认新参数。
	if isReasoningChatModel(req.Model) {
		params.MaxCompletionTokens = openai.Int(int64(req.MaxTokens))
	} else {
		params.MaxTokens = openai.Int(int64(req.MaxTokens))
		params.Temperature = openai.Float(req.Temperature)
	}

	resp, err := client.Chat.Completions.New(ctx, params)
	if err != nil {
		return "", formatSDKError(err)
	}
	if msg := embeddedErrorMessage(resp.RawJSON()); msg != "" {
		return "", fmt.Errorf("上游返回错误: %s", msg)
	}
	if len(resp.Choices) == 0 {
		return "", errors.New("响应里没有 choices")
	}
	return strings.TrimSpace(resp.Choices[0].Message.Content), nil
}

// isReasoningChatModel 判断是否为 OpenAI 的 o 系 / gpt-5 系列：它们只接受
// max_completion_tokens，且不接受自定义 temperature（非 1 直接 400）。
func isReasoningChatModel(model string) bool {
	m := strings.ToLower(strings.TrimSpace(model))
	if strings.HasPrefix(m, "gpt-5") {
		return true
	}
	// o1 / o3 / o4-mini / o3-pro…；不误伤 omni、o200k 这类
	if len(m) >= 2 && m[0] == 'o' && m[1] >= '1' && m[1] <= '9' {
		return true
	}
	return false
}

func chatAnthropic(ctx context.Context, req ChatRequest, base string) (string, error) {
	client, err := newAnthropicClient(base, req.APIKey, chatHTTPClient)
	if err != nil {
		return "", err
	}

	messages := make([]anthropic.MessageParam, 0, len(req.Messages))
	for _, msg := range req.Messages {
		if msg.Role == "assistant" {
			messages = append(messages, anthropic.NewAssistantMessage(anthropic.NewTextBlock(msg.Content)))
		} else {
			messages = append(messages, anthropic.NewUserMessage(anthropic.NewTextBlock(msg.Content)))
		}
	}

	params := anthropic.MessageNewParams{
		Model:       anthropic.Model(req.Model),
		MaxTokens:   int64(req.MaxTokens),
		Messages:    messages,
		Temperature: anthropic.Float(req.Temperature),
	}
	if req.System != "" {
		params.System = []anthropic.TextBlockParam{{Text: req.System}}
	}

	resp, err := client.Messages.New(ctx, params)
	if err != nil {
		return "", formatSDKError(err)
	}
	if msg := embeddedErrorMessage(resp.RawJSON()); msg != "" {
		return "", fmt.Errorf("上游返回错误: %s", msg)
	}

	var builder strings.Builder
	for _, part := range resp.Content {
		if part.Type == "text" {
			builder.WriteString(part.Text)
		}
	}
	return strings.TrimSpace(builder.String()), nil
}

func chatGemini(ctx context.Context, req ChatRequest, base string) (string, error) {
	client, err := newGeminiClient(ctx, base, req.APIKey, chatHTTPClient)
	if err != nil {
		return "", err
	}

	contents := make([]*genai.Content, 0, len(req.Messages))
	for _, msg := range req.Messages {
		role := genai.Role(genai.RoleUser)
		if msg.Role == "assistant" {
			role = genai.RoleModel
		}
		contents = append(contents, genai.NewContentFromText(msg.Content, role))
	}

	temp := float32(req.Temperature)
	cfg := &genai.GenerateContentConfig{
		MaxOutputTokens: int32(req.MaxTokens),
		Temperature:     &temp,
	}
	if req.System != "" {
		cfg.SystemInstruction = genai.NewContentFromText(req.System, genai.RoleUser)
	}

	resp, err := client.Models.GenerateContent(ctx, req.Model, contents, cfg)
	if err != nil {
		return "", formatSDKError(err)
	}
	return strings.TrimSpace(resp.Text()), nil
}

// 有些网关会把错误放进 200 响应里
func embeddedErrorMessage(raw string) string {
	if raw == "" {
		return ""
	}
	var failure struct {
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal([]byte(raw), &failure) == nil && failure.Error != nil {
		return failure.Error.Message
	}
	return ""
}
