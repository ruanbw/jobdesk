package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"bossapp/internal/appcfg"
	"bossapp/internal/greet"
	"bossapp/internal/store"
)

func newTestServer(t *testing.T, onTheme func(string)) http.Handler {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	root := t.TempDir()
	providers := appcfg.NewProviderStore(appcfg.Paths{
		Root:      root,
		Providers: filepath.Join(root, "providers.json"),
		Settings:  filepath.Join(root, "settings.json"),
	})
	return New(st, providers, nil, WithOnThemeChange(onTheme))
}

func TestGuardAndCORSOrigins(t *testing.T) {
	handler := newTestServer(t, nil)

	allowed := []string{
		"",
		"chrome-extension://abcdefghijklmnop",
		"moz-extension://1234-5678",
	}
	for _, origin := range allowed {
		req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Errorf("origin %q: status=%d, want 200", origin, rec.Code)
		}
		if origin != "" && rec.Header().Get("Access-Control-Allow-Origin") != origin {
			t.Errorf("origin %q: ACAO=%q", origin, rec.Header().Get("Access-Control-Allow-Origin"))
		}
	}

	blocked := []string{"https://evil.example", "http://localhost:3000", "null", "file://"}
	for _, origin := range blocked {
		req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
		req.Header.Set("Origin", origin)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("origin %q: status=%d, want 403", origin, rec.Code)
		}
	}
}

func TestPostSettingsTriggersThemeCallback(t *testing.T) {
	var notified string
	handler := newTestServer(t, func(theme string) { notified = theme })

	req := httptest.NewRequest(http.MethodPost, "/api/settings", bytes.NewBufferString(`{"theme":"dark"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if notified != "dark" {
		t.Errorf("notified=%q, want dark", notified)
	}
}

func TestJobsVisitsAndValidation(t *testing.T) {
	handler := newTestServer(t, nil)

	// CORS preflight for extension origin
	optReq := httptest.NewRequest(http.MethodOptions, "/api/jobs", nil)
	optReq.Header.Set("Origin", "chrome-extension://abcdefghijklmnop")
	optReq.Header.Set("Access-Control-Request-Method", "POST")
	optRec := httptest.NewRecorder()
	handler.ServeHTTP(optRec, optReq)
	if optRec.Code != http.StatusNoContent {
		t.Fatalf("options status=%d, want 204", optRec.Code)
	}
	if optRec.Header().Get("Access-Control-Allow-Origin") != "chrome-extension://abcdefghijklmnop" {
		t.Errorf("options ACAO=%q", optRec.Header().Get("Access-Control-Allow-Origin"))
	}

	// POST /api/jobs
	postReq := httptest.NewRequest(http.MethodPost, "/api/jobs", bytes.NewBufferString(`{"id":"j1","title":"Go 工程师","company":"ACME"}`))
	postReq.Header.Set("Content-Type", "application/json")
	postRec := httptest.NewRecorder()
	handler.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("post job status=%d body=%s", postRec.Code, postRec.Body.String())
	}

	// POST /api/visits missing jobId should fail Gin binding validation
	badVisit := httptest.NewRequest(http.MethodPost, "/api/visits", bytes.NewBufferString(`{}`))
	badVisit.Header.Set("Content-Type", "application/json")
	badVisitRec := httptest.NewRecorder()
	handler.ServeHTTP(badVisitRec, badVisit)
	if badVisitRec.Code != http.StatusBadRequest {
		t.Fatalf("bad visit status=%d, want 400", badVisitRec.Code)
	}

	// POST /api/settings invalid theme should fail Gin oneof validation
	badTheme := httptest.NewRequest(http.MethodPost, "/api/settings", bytes.NewBufferString(`{"theme":"neon"}`))
	badTheme.Header.Set("Content-Type", "application/json")
	badThemeRec := httptest.NewRecorder()
	handler.ServeHTTP(badThemeRec, badTheme)
	if badThemeRec.Code != http.StatusBadRequest {
		t.Fatalf("bad theme status=%d, want 400", badThemeRec.Code)
	}

	// Non-JSON POST should be rejected with 415
	plainReq := httptest.NewRequest(http.MethodPost, "/api/jobs", bytes.NewBufferString(`{}`))
	plainReq.Header.Set("Content-Type", "text/plain")
	plainRec := httptest.NewRecorder()
	handler.ServeHTTP(plainRec, plainReq)
	if plainRec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("plain post status=%d, want 415", plainRec.Code)
	}
}

func TestPostReplyEndpoint(t *testing.T) {
	// 未注入 WithReply 时返回 503
	disabled := newTestServer(t, nil)
	req503 := httptest.NewRequest(http.MethodPost, "/api/reply", bytes.NewBufferString(`{"messages":[{"role":"hr","text":"你好"}]}`))
	req503.Header.Set("Content-Type", "application/json")
	rec503 := httptest.NewRecorder()
	disabled.ServeHTTP(rec503, req503)
	if rec503.Code != http.StatusServiceUnavailable {
		t.Fatalf("disabled status=%d, want 503", rec503.Code)
	}

	// 注入 WithReply 后验证校验、成功与失败响应
	st, err := store.Open(filepath.Join(t.TempDir(), "reply.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	root := t.TempDir()
	providers := appcfg.NewProviderStore(appcfg.Paths{
		Root:      root,
		Providers: filepath.Join(root, "providers.json"),
		Settings:  filepath.Join(root, "settings.json"),
	})

	var received greet.ReplyRequest
	handler := New(st, providers, nil, WithReply(func(_ context.Context, req greet.ReplyRequest) (greet.ReplyResult, error) {
		received = req
		if req.Hint == "fail" {
			return greet.ReplyResult{}, errors.New("upstream error")
		}
		return greet.ReplyResult{
			Strategy: "礼貌确认面试时间",
			Replies:  []string{"周三下午方便。", "周四上午也可以。"},
		}, nil
	}))

	// 空聊天记录返回 400
	emptyReq := httptest.NewRequest(http.MethodPost, "/api/reply", bytes.NewBufferString(`{"messages":[],"scenario":"interview"}`))
	emptyReq.Header.Set("Content-Type", "application/json")
	emptyRec := httptest.NewRecorder()
	handler.ServeHTTP(emptyRec, emptyReq)
	if emptyRec.Code != http.StatusBadRequest {
		t.Fatalf("empty messages status=%d, want 400", emptyRec.Code)
	}

	// 正常请求返回 200 并透传参数
	okBody := `{"job":{"id":"j1","title":"Go 工程师"},"messages":[{"role":"hr","text":"方便约面试吗？"}],"scenario":"interview","hint":"周三下午"}`
	okReq := httptest.NewRequest(http.MethodPost, "/api/reply", bytes.NewBufferString(okBody))
	okReq.Header.Set("Content-Type", "application/json")
	okRec := httptest.NewRecorder()
	handler.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("ok status=%d body=%s", okRec.Code, okRec.Body.String())
	}
	if received.Scenario != "interview" || received.Hint != "周三下午" || len(received.Messages) != 1 {
		t.Errorf("unexpected forwarded req: %+v", received)
	}
	var parsed greet.ReplyResult
	if err := json.Unmarshal(okRec.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if parsed.Strategy != "礼貌确认面试时间" || len(parsed.Replies) != 2 {
		t.Errorf("unexpected response: %+v", parsed)
	}

	// 生成器报错返回 502
	errReq := httptest.NewRequest(http.MethodPost, "/api/reply", bytes.NewBufferString(`{"messages":[{"role":"hr","text":"你好"}],"hint":"fail"}`))
	errReq.Header.Set("Content-Type", "application/json")
	errRec := httptest.NewRecorder()
	handler.ServeHTTP(errRec, errReq)
	if errRec.Code != http.StatusBadGateway {
		t.Fatalf("error status=%d, want 502", errRec.Code)
	}
}
