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
