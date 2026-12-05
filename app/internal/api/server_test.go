package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"bossapp/internal/appcfg"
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
