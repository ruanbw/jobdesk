package llm

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestChatOpenAICompatible(t *testing.T) {
	var gotPath, gotAuth string
	var gotBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotAuth = r.URL.Path, r.Header.Get("Authorization")
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &gotBody)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{"content": "你好，看到岗位很匹配。"}}},
		})
	}))
	defer server.Close()

	text, err := Chat(context.Background(), ChatRequest{
		Kind: KindOpenAI, BaseURL: server.URL + "/v1/", APIKey: "sk-1", Model: "gpt-4o-mini",
		System: "你是求职者", Messages: []Message{{Role: "user", Content: "岗位：Go 后端"}},
	})
	if err != nil {
		t.Fatalf("chat: %v", err)
	}
	if text != "你好，看到岗位很匹配。" {
		t.Errorf("text = %q", text)
	}
	if gotPath != "/v1/chat/completions" || gotAuth != "Bearer sk-1" {
		t.Errorf("path/auth = %q / %q", gotPath, gotAuth)
	}
	if gotBody["model"] != "gpt-4o-mini" {
		t.Errorf("model = %v", gotBody["model"])
	}
	messages, _ := gotBody["messages"].([]any)
	if len(messages) != 2 {
		t.Fatalf("messages = %v（应把 system 前置）", messages)
	}
	if first, _ := messages[0].(map[string]any); first["role"] != "system" {
		t.Errorf("第一条应是 system: %v", first)
	}
}

func TestChatAnthropic(t *testing.T) {
	var gotPath, gotKey, gotVersion string
	var gotBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotKey, gotVersion = r.URL.Path, r.Header.Get("x-api-key"), r.Header.Get("anthropic-version")
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &gotBody)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"content": []map[string]string{{"type": "text", "text": "您好，我做过类似的系统。"}},
		})
	}))
	defer server.Close()

	text, err := Chat(context.Background(), ChatRequest{
		Kind: KindAnthropic, BaseURL: server.URL, APIKey: "sk-ant", Model: "claude-sonnet-4-5",
		System: "你是求职者", Messages: []Message{{Role: "user", Content: "岗位：Go 后端"}}, MaxTokens: 256,
	})
	if err != nil {
		t.Fatalf("chat: %v", err)
	}
	if text != "您好，我做过类似的系统。" {
		t.Errorf("text = %q", text)
	}
	if gotPath != "/v1/messages" || gotKey != "sk-ant" || gotVersion != "2023-06-01" {
		t.Errorf("path/key/version = %q / %q / %q", gotPath, gotKey, gotVersion)
	}
	systemBlocks, _ := gotBody["system"].([]any)
	if len(systemBlocks) != 1 {
		t.Fatalf("system = %v", gotBody["system"])
	}
	if first, _ := systemBlocks[0].(map[string]any); first["text"] != "你是求职者" {
		t.Errorf("system[0] = %v", first)
	}
	if gotBody["max_tokens"] != float64(256) {
		t.Errorf("max_tokens = %v", gotBody["max_tokens"])
	}
}

func TestChatGemini(t *testing.T) {
	var gotPath, gotKey string
	var gotBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotKey = r.Header.Get("x-goog-api-key")
		if gotKey == "" {
			gotKey = r.URL.Query().Get("key")
		}
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &gotBody)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"candidates": []map[string]any{{
				"content": map[string]any{"parts": []map[string]string{{"text": "您好，我在简历里写了 Go 经验。"}}},
			}},
		})
	}))
	defer server.Close()

	text, err := Chat(context.Background(), ChatRequest{
		Kind: KindGemini, BaseURL: server.URL + "/v1beta", APIKey: "g-key", Model: "gemini-2.5-flash",
		System: "你是求职者", Messages: []Message{{Role: "user", Content: "岗位：Go 后端"}},
	})
	if err != nil {
		t.Fatalf("chat: %v", err)
	}
	if text != "您好，我在简历里写了 Go 经验。" {
		t.Errorf("text = %q", text)
	}
	if gotPath != "/v1beta/models/gemini-2.5-flash:generateContent" || gotKey != "g-key" {
		t.Errorf("path/key = %q / %q", gotPath, gotKey)
	}
	if _, ok := gotBody["systemInstruction"]; !ok {
		t.Errorf("缺 systemInstruction: %v", gotBody)
	}
}

func TestChatReportsHTTPError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		w.Write([]byte(`{"error":{"message":"model not found"}}`))
	}))
	defer server.Close()

	_, err := Chat(context.Background(), ChatRequest{
		Kind: KindOpenAI, BaseURL: server.URL, Model: "nope", Messages: []Message{{Role: "user", Content: "hi"}},
	})
	if err == nil || !strings.Contains(err.Error(), "HTTP 400") {
		t.Fatalf("err = %v", err)
	}
}

func TestChatRequiresModel(t *testing.T) {
	if _, err := Chat(context.Background(), ChatRequest{Kind: KindOpenAI, BaseURL: "https://example.test/v1"}); err == nil {
		t.Fatal("缺模型应报错")
	}
}

func TestChatOpenAIReasoningModelUsesMaxCompletionTokens(t *testing.T) {
	var gotBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &gotBody)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{"content": "好"}}},
		})
	}))
	defer server.Close()

	for _, model := range []string{"o4-mini", "o3", "gpt-5", "gpt-5-mini"} {
		gotBody = nil
		if _, err := Chat(context.Background(), ChatRequest{
			Kind: KindOpenAI, BaseURL: server.URL + "/v1", Model: model,
			Messages: []Message{{Role: "user", Content: "hi"}}, MaxTokens: 900, Temperature: 0.7,
		}); err != nil {
			t.Fatalf("%s: chat: %v", model, err)
		}
		if gotBody["max_completion_tokens"] == nil {
			t.Errorf("%s: 应发 max_completion_tokens，实际 body=%v", model, gotBody)
		}
		if _, ok := gotBody["max_tokens"]; ok {
			t.Errorf("%s: 不应再发 max_tokens（o 系/gpt-5 会 400）", model)
		}
		if _, ok := gotBody["temperature"]; ok {
			t.Errorf("%s: 不应发 temperature（只接受默认值 1）", model)
		}
	}
}

func TestChatOpenAIPlainModelKeepsLegacyParams(t *testing.T) {
	var gotBody map[string]any

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		json.Unmarshal(raw, &gotBody)
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"choices": []map[string]any{{"message": map[string]string{"content": "好"}}},
		})
	}))
	defer server.Close()

	// 第三方 OpenAI 兼容网关不一定认 max_completion_tokens，普通模型必须保持原样
	for _, model := range []string{"gpt-4o-mini", "deepseek-chat", "omni-moderation"} {
		gotBody = nil
		if _, err := Chat(context.Background(), ChatRequest{
			Kind: KindOpenAI, BaseURL: server.URL + "/v1", Model: model,
			Messages: []Message{{Role: "user", Content: "hi"}}, MaxTokens: 900, Temperature: 0.7,
		}); err != nil {
			t.Fatalf("%s: chat: %v", model, err)
		}
		if gotBody["max_tokens"] == nil {
			t.Errorf("%s: 应发 max_tokens，实际 body=%v", model, gotBody)
		}
		if gotBody["temperature"] != 0.7 {
			t.Errorf("%s: temperature = %v, want 0.7", model, gotBody["temperature"])
		}
	}
}
