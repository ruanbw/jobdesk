package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"jobdesk/internal/appcfg"
	"jobdesk/internal/greet"
	"jobdesk/internal/store"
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
	return New(st, providers, nil, WithOnThemeChange(onTheme), WithAllowNoToken())
}

func TestGuardAndCORSOrigins(t *testing.T) {
	handler := newTestServer(t, nil)

	allowed := []string{
		"",
		"chrome-extension://abcdefghijklmnop",
		"moz-extension://1234-5678",
	}
	for _, origin := range allowed {
		req := newReq(http.MethodGet, "/healthz", nil)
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
		req := newReq(http.MethodGet, "/healthz", nil)
		req.Header.Set("Origin", origin)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("origin %q: status=%d, want 403", origin, rec.Code)
		}
	}
}

// newReq 构造指向本机回环地址的请求。guard 会校验 Host（防 DNS rebinding），
// httptest 默认的 example.com 会被拒绝，因此测试统一走这个 helper。
func newReq(method, target string, body io.Reader) *http.Request {
	req := httptest.NewRequest(method, target, body)
	req.Host = "127.0.0.1:7382"
	return req
}

func TestGuardRejectsRebindingHost(t *testing.T) {
	handler := newTestServer(t, nil)

	// 攻击者域名 rebind 到 127.0.0.1：浏览器视为同源，不发 Origin。
	for _, host := range []string{"evil.example:7382", "evil.example", "10.0.0.2:7382"} {
		req := httptest.NewRequest(http.MethodGet, "/api/resume", nil)
		req.Host = host
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("host %q: status=%d, want 403", host, rec.Code)
		}
	}

	for _, host := range []string{"127.0.0.1:7382", "localhost:7382", "[::1]:7382", "127.0.0.1"} {
		req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
		req.Host = host
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Errorf("host %q: status=%d, want 200", host, rec.Code)
		}
	}
}

func TestPostSettingsTriggersThemeCallback(t *testing.T) {
	var notified string
	handler := newTestServer(t, func(theme string) { notified = theme })

	req := newReq(http.MethodPost, "/api/settings", bytes.NewBufferString(`{"theme":"dark"}`))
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

	optReq := newReq(http.MethodOptions, "/api/jobs", nil)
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

	postReq := newReq(http.MethodPost, "/api/jobs", bytes.NewBufferString(`{"id":"j1","title":"Go 工程师","company":"ACME"}`))
	postReq.Header.Set("Content-Type", "application/json")
	postRec := httptest.NewRecorder()
	handler.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("post job status=%d body=%s", postRec.Code, postRec.Body.String())
	}

	badVisit := newReq(http.MethodPost, "/api/visits", bytes.NewBufferString(`{}`))
	badVisit.Header.Set("Content-Type", "application/json")
	badVisitRec := httptest.NewRecorder()
	handler.ServeHTTP(badVisitRec, badVisit)
	if badVisitRec.Code != http.StatusBadRequest {
		t.Fatalf("bad visit status=%d, want 400", badVisitRec.Code)
	}

	badTheme := newReq(http.MethodPost, "/api/settings", bytes.NewBufferString(`{"theme":"neon"}`))
	badTheme.Header.Set("Content-Type", "application/json")
	badThemeRec := httptest.NewRecorder()
	handler.ServeHTTP(badThemeRec, badTheme)
	if badThemeRec.Code != http.StatusBadRequest {
		t.Fatalf("bad theme status=%d, want 400", badThemeRec.Code)
	}

	plainReq := newReq(http.MethodPost, "/api/jobs", bytes.NewBufferString(`{}`))
	plainReq.Header.Set("Content-Type", "text/plain")
	plainRec := httptest.NewRecorder()
	handler.ServeHTTP(plainRec, plainReq)
	if plainRec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("plain post status=%d, want 415", plainRec.Code)
	}
}

func TestPostReplyEndpoint(t *testing.T) {
	disabled := newTestServer(t, nil)
	req503 := newReq(http.MethodPost, "/api/reply", bytes.NewBufferString(`{"messages":[{"role":"hr","text":"你好"}]}`))
	req503.Header.Set("Content-Type", "application/json")
	rec503 := httptest.NewRecorder()
	disabled.ServeHTTP(rec503, req503)
	if rec503.Code != http.StatusServiceUnavailable {
		t.Fatalf("disabled status=%d, want 503", rec503.Code)
	}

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
	handler := New(st, providers, nil, WithAllowNoToken(), WithReply(func(_ context.Context, req greet.ReplyRequest) (greet.ReplyResult, error) {
		received = req
		if req.Hint == "fail" {
			return greet.ReplyResult{}, errors.New("upstream error")
		}
		return greet.ReplyResult{
			Strategy: "礼貌确认面试时间",
			Replies:  []string{"周三下午方便。", "周四上午也可以。"},
		}, nil
	}))

	emptyReq := newReq(http.MethodPost, "/api/reply", bytes.NewBufferString(`{"messages":[],"scenario":"interview"}`))
	emptyReq.Header.Set("Content-Type", "application/json")
	emptyRec := httptest.NewRecorder()
	handler.ServeHTTP(emptyRec, emptyReq)
	if emptyRec.Code != http.StatusBadRequest {
		t.Fatalf("empty messages status=%d, want 400", emptyRec.Code)
	}

	okBody := `{"job":{"id":"j1","title":"Go 工程师"},"messages":[{"role":"hr","text":"方便约面试吗？"}],"scenario":"interview","hint":"周三下午"}`
	okReq := newReq(http.MethodPost, "/api/reply", bytes.NewBufferString(okBody))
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

	errReq := newReq(http.MethodPost, "/api/reply", bytes.NewBufferString(`{"messages":[{"role":"hr","text":"你好"}],"hint":"fail"}`))
	errReq.Header.Set("Content-Type", "application/json")
	errRec := httptest.NewRecorder()
	handler.ServeHTTP(errRec, errReq)
	if errRec.Code != http.StatusBadGateway {
		t.Fatalf("error status=%d, want 502", errRec.Code)
	}
}

func TestSettingsGreetPrefsGetAndPost(t *testing.T) {
	themeCalls := 0
	var lastTheme string
	handler := newTestServer(t, func(theme string) {
		themeCalls++
		lastTheme = theme
	})

	getReq := newReq(http.MethodGet, "/api/settings", nil)
	getRec := httptest.NewRecorder()
	handler.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("get settings status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	var initial struct {
		Theme      string            `json:"theme"`
		GreetPrefs appcfg.GreetPrefs `json:"greetPrefs"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &initial); err != nil {
		t.Fatalf("unmarshal initial settings: %v", err)
	}
	if initial.Theme != "auto" || initial.GreetPrefs != appcfg.DefaultGreetPrefs() {
		t.Fatalf("unexpected initial settings: %+v", initial)
	}

	postPrefs := newReq(http.MethodPost, "/api/settings", bytes.NewBufferString(`{
		"greetPrefs": {
			"tone": "story",
			"maxChars": 180,
			"extraNote": "期望 Base 上海",
			"customPrompt": "多突出并发经验",
			"defaultVariants": 3
		}
	}`))
	postPrefs.Header.Set("Content-Type", "application/json")
	postRec := httptest.NewRecorder()
	handler.ServeHTTP(postRec, postPrefs)
	if postRec.Code != http.StatusOK {
		t.Fatalf("post greetPrefs status=%d body=%s", postRec.Code, postRec.Body.String())
	}
	if themeCalls != 0 {
		t.Errorf("theme callback should not fire when theme omitted, calls=%d", themeCalls)
	}

	var updated struct {
		OK         bool              `json:"ok"`
		Theme      string            `json:"theme"`
		GreetPrefs appcfg.GreetPrefs `json:"greetPrefs"`
	}
	if err := json.Unmarshal(postRec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("unmarshal updated settings: %v", err)
	}
	if !updated.OK || updated.Theme != "auto" || updated.GreetPrefs.Tone != "story" ||
		updated.GreetPrefs.MaxChars != 180 || updated.GreetPrefs.ExtraNote != "期望 Base 上海" ||
		updated.GreetPrefs.DefaultVariants != 3 {
		t.Fatalf("unexpected updated settings: %+v", updated)
	}

	postTheme := newReq(http.MethodPost, "/api/settings", bytes.NewBufferString(`{"theme":"light"}`))
	postTheme.Header.Set("Content-Type", "application/json")
	themeRec := httptest.NewRecorder()
	handler.ServeHTTP(themeRec, postTheme)
	if themeRec.Code != http.StatusOK {
		t.Fatalf("post theme status=%d body=%s", themeRec.Code, themeRec.Body.String())
	}
	if themeCalls != 1 || lastTheme != "light" {
		t.Errorf("theme callback = (%d, %q), want (1, light)", themeCalls, lastTheme)
	}

	getReq2 := newReq(http.MethodGet, "/api/settings", nil)
	getRec2 := httptest.NewRecorder()
	handler.ServeHTTP(getRec2, getReq2)
	var after struct {
		Theme      string            `json:"theme"`
		GreetPrefs appcfg.GreetPrefs `json:"greetPrefs"`
	}
	if err := json.Unmarshal(getRec2.Body.Bytes(), &after); err != nil {
		t.Fatalf("unmarshal after settings: %v", err)
	}
	if after.Theme != "light" || after.GreetPrefs.Tone != "story" || after.GreetPrefs.DefaultVariants != 3 {
		t.Fatalf("unexpected persisted settings: %+v", after)
	}

	emptyReq := newReq(http.MethodPost, "/api/settings", bytes.NewBufferString(`{}`))
	emptyReq.Header.Set("Content-Type", "application/json")
	emptyRec := httptest.NewRecorder()
	handler.ServeHTTP(emptyRec, emptyReq)
	if emptyRec.Code != http.StatusBadRequest {
		t.Fatalf("empty settings status=%d, want 400", emptyRec.Code)
	}
}

func TestPostGreetingWithOptionsAndBackwardsCompatibility(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "greet.db"))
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

	var gotJob store.Job
	var gotOpts greet.Options
	handler := New(st, providers, nil, WithAllowNoToken(), WithGreetWithOptions(func(_ context.Context, job store.Job, opts greet.Options) (greet.Result, error) {
		gotJob = job
		gotOpts = opts
		if opts.Variants == 3 {
			return greet.Result{
				Text:     "版本一",
				Variants: []string{"版本一", "版本二", "版本三"},
				Assessment: greet.Assessment{
					Level:        "high",
					Gaps:         []string{},
					Transferable: []string{},
				},
				Violations: []string{},
			}, nil
		}
		return greet.Result{
			Text:       "单版本打招呼语",
			Variants:   []string{"单版本打招呼语"},
			Assessment: greet.Assessment{Level: "medium", Gaps: []string{}, Transferable: []string{}},
			Violations: []string{},
		}, nil
	}))

	legacyReq := newReq(http.MethodPost, "/api/greeting", bytes.NewBufferString(`{"id":"j1","title":"Go 工程师","company":"ACME"}`))
	legacyReq.Header.Set("Content-Type", "application/json")
	legacyRec := httptest.NewRecorder()
	handler.ServeHTTP(legacyRec, legacyReq)
	if legacyRec.Code != http.StatusOK {
		t.Fatalf("legacy greeting status=%d body=%s", legacyRec.Code, legacyRec.Body.String())
	}
	if gotJob.Title != "Go 工程师" || gotOpts != (greet.Options{}) {
		t.Errorf("legacy forwarded = (%+v, %+v)", gotJob, gotOpts)
	}
	var legacyResp greet.Result
	if err := json.Unmarshal(legacyRec.Body.Bytes(), &legacyResp); err != nil {
		t.Fatalf("unmarshal legacy resp: %v", err)
	}
	if legacyResp.Text != "单版本打招呼语" || len(legacyResp.Variants) != 1 {
		t.Errorf("unexpected legacy resp: %+v", legacyResp)
	}

	optsBody := `{"id":"j2","title":"架构师","description":"负责高并发架构","options":{"tone":"concise","maxChars":80,"extraNote":"随时到岗","variants":3}}`
	optsReq := newReq(http.MethodPost, "/api/greeting", bytes.NewBufferString(optsBody))
	optsReq.Header.Set("Content-Type", "application/json")
	optsRec := httptest.NewRecorder()
	handler.ServeHTTP(optsRec, optsReq)
	if optsRec.Code != http.StatusOK {
		t.Fatalf("opts greeting status=%d body=%s", optsRec.Code, optsRec.Body.String())
	}
	if gotJob.Title != "架构师" || gotOpts.Tone != "concise" || gotOpts.MaxChars != 80 || gotOpts.ExtraNote != "随时到岗" || gotOpts.Variants != 3 {
		t.Errorf("unexpected forwarded opts: job=%+v opts=%+v", gotJob, gotOpts)
	}
	var optsResp greet.Result
	if err := json.Unmarshal(optsRec.Body.Bytes(), &optsResp); err != nil {
		t.Fatalf("unmarshal opts resp: %v", err)
	}
	if optsResp.Text != "版本一" || len(optsResp.Variants) != 3 || optsResp.Variants[2] != "版本三" {
		t.Errorf("unexpected opts resp: %+v", optsResp)
	}
}

func TestSettingsFilterRulesEndpoints(t *testing.T) {
	themeCalls := 0
	handler := newTestServer(t, func(string) { themeCalls++ })

	getReq := newReq(http.MethodGet, "/api/settings", nil)
	getRec := httptest.NewRecorder()
	handler.ServeHTTP(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("get settings status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	var got struct {
		Theme       string             `json:"theme"`
		FilterRules appcfg.FilterRules `json:"filterRules"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal get settings: %v", err)
	}
	if got.Theme != "auto" || !got.FilterRules.Enabled || len(got.FilterRules.ExcludeKeywords) != 3 {
		t.Fatalf("unexpected default settings response: %+v", got)
	}

	emptyReq := newReq(http.MethodPost, "/api/settings", bytes.NewBufferString(`{}`))
	emptyReq.Header.Set("Content-Type", "application/json")
	emptyRec := httptest.NewRecorder()
	handler.ServeHTTP(emptyRec, emptyReq)
	if emptyRec.Code != http.StatusBadRequest {
		t.Fatalf("empty post settings status=%d, want 400", emptyRec.Code)
	}

	filterBody := `{"filterRules":{"enabled":true,"excludeCompanies":["某外包公司"],"excludeKeywords":[],"minSalaryK":20,"hideInactiveHR":true,"dimViewed":false,"autoHideFlagged":true}}`
	postReq := newReq(http.MethodPost, "/api/settings", bytes.NewBufferString(filterBody))
	postReq.Header.Set("Content-Type", "application/json")
	postRec := httptest.NewRecorder()
	handler.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("post filterRules status=%d body=%s", postRec.Code, postRec.Body.String())
	}
	if themeCalls != 0 {
		t.Errorf("theme callback should not fire when only updating filterRules, got %d", themeCalls)
	}

	themeReq := newReq(http.MethodPost, "/api/settings", bytes.NewBufferString(`{"theme":"light"}`))
	themeReq.Header.Set("Content-Type", "application/json")
	themeRec := httptest.NewRecorder()
	handler.ServeHTTP(themeRec, themeReq)
	if themeRec.Code != http.StatusOK {
		t.Fatalf("post theme status=%d body=%s", themeRec.Code, themeRec.Body.String())
	}
	if themeCalls != 1 {
		t.Errorf("theme callback count=%d, want 1", themeCalls)
	}

	verifyReq := newReq(http.MethodGet, "/api/settings", nil)
	verifyRec := httptest.NewRecorder()
	handler.ServeHTTP(verifyRec, verifyReq)
	if err := json.Unmarshal(verifyRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal verify settings: %v", err)
	}
	if got.Theme != "light" {
		t.Errorf("theme=%q, want light", got.Theme)
	}
	if got.FilterRules.MinSalaryK != 20 || !got.FilterRules.AutoHideFlagged || got.FilterRules.DimViewed {
		t.Errorf("filterRules not preserved: %+v", got.FilterRules)
	}
	if len(got.FilterRules.ExcludeKeywords) != 0 {
		t.Errorf("cleared excludeKeywords should remain empty, got %v", got.FilterRules.ExcludeKeywords)
	}
	if len(got.FilterRules.ExcludeCompanies) != 1 || got.FilterRules.ExcludeCompanies[0] != "某外包公司" {
		t.Errorf("excludeCompanies=%v, want [某外包公司]", got.FilterRules.ExcludeCompanies)
	}
}

func TestAPITokenRequiredWhenConfigured(t *testing.T) {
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
	handler := New(st, providers, nil, WithAPIToken("test-token-value-0123456789abcdef"))

	// 无令牌的本机进程/扩展调用应被拒（读简历、改设置、烧额度的口子）
	req := newReq(http.MethodGet, "/api/resume", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("无令牌状态=%d, want 401; body=%s", rec.Code, rec.Body.String())
	}

	// 错令牌同样拒绝
	req = newReq(http.MethodGet, "/api/resume", nil)
	req.Header.Set("Authorization", "Bearer wrong-token")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Errorf("错令牌状态=%d, want 401", rec.Code)
	}

	// 对令牌放行
	req = newReq(http.MethodGet, "/api/resume", nil)
	req.Header.Set("Authorization", "Bearer test-token-value-0123456789abcdef")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Errorf("对令牌状态=%d, want 200; body=%s", rec.Code, rec.Body.String())
	}

	// agent/tool 不走连接令牌（有自己的 bridge token，未启用时回 503 而不是 401）
	req = newReq(http.MethodPost, "/api/agent/tool", bytes.NewBufferString(`{"tool":"x"}`))
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code == http.StatusUnauthorized {
		t.Errorf("agent/tool 不应被连接令牌拦截: %s", rec.Body.String())
	}
}

// 未配置连接令牌默认 fail-closed：无令牌服务端拒绝全部 API 请求（此前退化为仅 Origin 校验，
// 空 Origin 的任意本机进程都能读简历/改设置）。只有测试显式 WithAllowNoToken 才放行。
func TestNoTokenConfiguredRejectsRequests(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "notoken.db"))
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
	handler := New(st, providers, nil)
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/healthz"},
		{http.MethodGet, "/api/resume"},
		{http.MethodGet, "/api/jobs"},
		{http.MethodPost, "/api/settings"},
	} {
		req := newReq(tc.method, tc.path, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s %s 无令牌服务端应回 401，得到 %d", tc.method, tc.path, rec.Code)
		}
	}
}
