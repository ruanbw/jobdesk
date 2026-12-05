package llm

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestFetchModelsOpenAICompatible(t *testing.T) {
	var gotPath, gotAuth string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotAuth = r.URL.Path, r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]string{{"id": "gpt-4o-mini"}, {"id": "gpt-4o"}, {"id": "gpt-4o"}},
		})
	}))
	defer server.Close()

	models, err := FetchModels(context.Background(), KindOpenAI, server.URL+"/v1/", "sk-test")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if gotPath != "/v1/models" {
		t.Errorf("path = %q, want /v1/models", gotPath)
	}
	if gotAuth != "Bearer sk-test" {
		t.Errorf("auth = %q", gotAuth)
	}
	if strings.Join(models, ",") != "gpt-4o,gpt-4o-mini" {
		t.Errorf("models = %v, want sorted and deduped", models)
	}
}

func TestFetchModelsAnthropic(t *testing.T) {
	var gotPath, gotKey, gotVersion string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotKey = r.Header.Get("x-api-key")
		gotVersion = r.Header.Get("anthropic-version")
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"data": []map[string]string{{"id": "claude-sonnet-4-5"}},
		})
	}))
	defer server.Close()

	models, err := FetchModels(context.Background(), KindAnthropic, server.URL, "sk-ant")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if gotPath != "/v1/models" {
		t.Errorf("path = %q, want /v1/models", gotPath)
	}
	if gotKey != "sk-ant" || gotVersion != "2023-06-01" {
		t.Errorf("headers = %q / %q", gotKey, gotVersion)
	}
	if len(models) != 1 || models[0] != "claude-sonnet-4-5" {
		t.Errorf("models = %v", models)
	}
}

func TestFetchModelsGemini(t *testing.T) {
	var gotPath, gotKey string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotKey = r.Header.Get("x-goog-api-key")
		if gotKey == "" {
			gotKey = r.URL.Query().Get("key")
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"models": []map[string]string{{"name": "models/gemini-2.5-flash"}, {"name": "models/gemini-2.5-pro"}},
		})
	}))
	defer server.Close()

	models, err := FetchModels(context.Background(), KindGemini, server.URL+"/v1beta", "g-key")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if gotPath != "/v1beta/models" || gotKey != "g-key" {
		t.Errorf("path/key = %q / %q", gotPath, gotKey)
	}
	if strings.Join(models, ",") != "gemini-2.5-flash,gemini-2.5-pro" {
		t.Errorf("models = %v（应去掉 models/ 前缀）", models)
	}
}

func TestFetchModelsReportsHTTPError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte(`{"error":"invalid api key"}`))
	}))
	defer server.Close()

	_, err := FetchModels(context.Background(), KindOpenAI, server.URL, "wrong")
	if err == nil || !strings.Contains(err.Error(), "HTTP 401") {
		t.Fatalf("err = %v, want HTTP 401", err)
	}
}

func TestFetchModelsWithoutKeyForGemini(t *testing.T) {
	if _, err := FetchModels(context.Background(), KindGemini, "https://example.test/v1beta", ""); err == nil {
		t.Fatal("expected error when Gemma key missing")
	}
}
