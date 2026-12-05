package llm

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// ChatRequest 描述一次补全调用，三种协议各自翻译成自己的请求体。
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

// Chat 发一次对话补全，返回纯文本。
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

	endpoint, headers, body, err := buildChat(req, base)
	if err != nil {
		return "", err
	}

	payload, err := json.Marshal(body)
	if err != nil {
		return "", err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	for key, value := range headers {
		httpReq.Header.Set(key, value)
	}

	resp, err := chatHTTPClient.Do(httpReq)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		snippet := truncateRunes(strings.TrimSpace(string(raw)), 300)
		return "", fmt.Errorf("HTTP %d: %s", resp.StatusCode, snippet)
	}

	return parseChat(req.Kind, raw)
}

func buildChat(req ChatRequest, base string) (string, map[string]string, any, error) {
	switch req.Kind {
	case KindAnthropic:
		if req.APIKey == "" {
			return "", nil, nil, errors.New("这个平台需要 API key")
		}
		endpoint := base + "/messages"
		if !strings.HasSuffix(base, "/v1") {
			endpoint = base + "/v1/messages"
		}
		body := map[string]any{
			"model":       req.Model,
			"max_tokens":  req.MaxTokens,
			"messages":    req.Messages,
			"temperature": req.Temperature,
		}
		if req.System != "" {
			body["system"] = req.System
		}
		return endpoint, map[string]string{
			"x-api-key":         req.APIKey,
			"anthropic-version": "2023-06-01",
		}, body, nil

	case KindGemini:
		if req.APIKey == "" {
			return "", nil, nil, errors.New("Gemini 需要 API key")
		}
		parts := make([]map[string]any, 0, len(req.Messages))
		for _, message := range req.Messages {
			role := "user"
			if message.Role == "assistant" {
				role = "model"
			}
			parts = append(parts, map[string]any{"role": role, "parts": []map[string]string{{"text": message.Content}}})
		}
		body := map[string]any{
			"contents": parts,
			"generationConfig": map[string]any{
				"maxOutputTokens": req.MaxTokens,
				"temperature":     req.Temperature,
			},
		}
		if req.System != "" {
			body["systemInstruction"] = map[string]any{"parts": []map[string]string{{"text": req.System}}}
		}
		endpoint := fmt.Sprintf("%s/models/%s:generateContent?key=%s", base, url.PathEscape(req.Model), url.QueryEscape(req.APIKey))
		return endpoint, nil, body, nil

	default: // OpenAI 兼容
		headers := map[string]string{}
		if req.APIKey != "" {
			headers["Authorization"] = "Bearer " + req.APIKey
		}
		messages := make([]Message, 0, len(req.Messages)+1)
		if req.System != "" {
			messages = append(messages, Message{Role: "system", Content: req.System})
		}
		messages = append(messages, req.Messages...)
		body := map[string]any{
			"model":       req.Model,
			"messages":    messages,
			"max_tokens":  req.MaxTokens,
			"temperature": req.Temperature,
		}
		return base + "/chat/completions", headers, body, nil
	}
}

func parseChat(kind string, body []byte) (string, error) {
	// 有些网关会把错误放进 200 响应里
	var failure struct {
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(body, &failure) == nil && failure.Error != nil && failure.Error.Message != "" {
		return "", fmt.Errorf("上游返回错误: %s", failure.Error.Message)
	}

	switch kind {
	case KindAnthropic:
		var payload struct {
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			return "", err
		}
		var builder strings.Builder
		for _, part := range payload.Content {
			if part.Type == "text" {
				builder.WriteString(part.Text)
			}
		}
		return strings.TrimSpace(builder.String()), nil

	case KindGemini:
		var payload struct {
			Candidates []struct {
				Content struct {
					Parts []struct {
						Text string `json:"text"`
					} `json:"parts"`
				} `json:"content"`
			} `json:"candidates"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			return "", err
		}
		var builder strings.Builder
		for _, candidate := range payload.Candidates {
			for _, part := range candidate.Content.Parts {
				builder.WriteString(part.Text)
			}
		}
		return strings.TrimSpace(builder.String()), nil

	default:
		var payload struct {
			Choices []struct {
				Message struct {
					Content string `json:"content"`
				} `json:"message"`
			} `json:"choices"`
		}
		if err := json.Unmarshal(body, &payload); err != nil {
			return "", err
		}
		if len(payload.Choices) == 0 {
			return "", errors.New("响应里没有 choices")
		}
		return strings.TrimSpace(payload.Choices[0].Message.Content), nil
	}
}
