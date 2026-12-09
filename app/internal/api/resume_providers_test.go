package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"jobdesk/internal/appcfg"
	"jobdesk/internal/store"
)

// newTestServerWithProviders 和 newTestServer 一样，但把 ProviderStore 一起返回，
// 方便验证 /api/providers 的摘要行为（密钥不能出现在响应里）。
func newTestServerWithProviders(t *testing.T, onFilterRules func(appcfg.FilterRules)) (http.Handler, *store.Store, *appcfg.ProviderStore) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	root := t.TempDir()
	providers := appcfg.NewProviderStore(appcfg.Paths{
		Root:       root,
		Providers:  filepath.Join(root, "providers.json"),
		Settings:   filepath.Join(root, "settings.json"),
		ModelsJSON: filepath.Join(root, "models.json"),
	})
	var opts []Option
	if onFilterRules != nil {
		opts = append(opts, WithOnFilterRulesChange(onFilterRules))
	}
	return New(st, providers, nil, append([]Option{WithAllowNoToken()}, opts...)...), st, providers
}

func doJSON(t *testing.T, handler http.Handler, method, target, body string) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Buffer
	if body == "" {
		reader = &bytes.Buffer{}
	} else {
		reader = bytes.NewBufferString(body)
	}
	req := newReq(method, target, reader)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func TestPostAndGetResume(t *testing.T) {
	handler, _, _ := newTestServerWithProviders(t, nil)

	empty := doJSON(t, handler, http.MethodGet, "/api/resume", "")
	if empty.Code != http.StatusOK {
		t.Fatalf("初始 GET status=%d body=%s", empty.Code, empty.Body.String())
	}
	var emptyBody struct {
		Resume *store.Resume `json:"resume"`
	}
	if err := json.Unmarshal(empty.Body.Bytes(), &emptyBody); err != nil {
		t.Fatal(err)
	}
	if emptyBody.Resume != nil {
		t.Fatalf("还没有简历时应返回 null，得到 %+v", emptyBody.Resume)
	}

	bad := doJSON(t, handler, http.MethodPost, "/api/resume", `{"name":`)
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("非法 JSON status=%d，想要 400", bad.Code)
	}

	posted := doJSON(t, handler, http.MethodPost, "/api/resume",
		`{"name":"张三","phone":"13800000000","text":"简历正文","sections":[{"key":"work","label":"经历","text":"做了一件事"}]}`)
	if posted.Code != http.StatusOK {
		t.Fatalf("POST status=%d body=%s", posted.Code, posted.Body.String())
	}

	got := doJSON(t, handler, http.MethodGet, "/api/resume", "")
	var body struct {
		Resume *store.Resume `json:"resume"`
	}
	if err := json.Unmarshal(got.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Resume == nil {
		t.Fatal("GET 没有返回刚存进去的简历")
	}
	if body.Resume.Name != "张三" || body.Resume.Phone != "13800000000" {
		t.Fatalf("简历字段不对: %+v", body.Resume)
	}
	if !body.Resume.IsActive {
		t.Fatal("保存后的简历应当是 active 版本")
	}
	if body.Resume.Source != "boss" || body.Resume.Label != "BOSS 在线简历" {
		t.Fatalf("source/label 默认值不对: %+v", body.Resume)
	}
	if body.Resume.SyncedAt == 0 {
		t.Fatal("syncedAt 应当被自动填上")
	}
}

func TestListProvidersHidesSecrets(t *testing.T) {
	handler, _, providers := newTestServerWithProviders(t, nil)

	empty := doJSON(t, handler, http.MethodGet, "/api/providers", "")
	var emptyBody struct {
		Ready     bool  `json:"ready"`
		Providers []any `json:"providers"`
	}
	if err := json.Unmarshal(empty.Body.Bytes(), &emptyBody); err != nil {
		t.Fatal(err)
	}
	if emptyBody.Ready || len(emptyBody.Providers) != 0 {
		t.Fatalf("没有提供商时 = %+v", emptyBody)
	}

	if _, err := providers.UpsertProvider(store.Provider{
		Name:         "自建网关",
		Kind:         "openai",
		BaseURL:      "http://127.0.0.1:3425/v1",
		APIKey:       "sk-super-secret",
		Models:       []string{"m1"},
		DefaultModel: "m1",
	}); err != nil {
		t.Fatal(err)
	}

	rec := doJSON(t, handler, http.MethodGet, "/api/providers", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if bytes.Contains(rec.Body.Bytes(), []byte("sk-super-secret")) || bytes.Contains(rec.Body.Bytes(), []byte("apiKey")) {
		t.Fatalf("响应里不该出现密钥字段: %s", rec.Body.String())
	}

	var body struct {
		Ready     bool `json:"ready"`
		Providers []struct {
			ID           string `json:"id"`
			Name         string `json:"name"`
			Kind         string `json:"kind"`
			BaseURL      string `json:"baseUrl"`
			DefaultModel string `json:"defaultModel"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if !body.Ready || len(body.Providers) != 1 {
		t.Fatalf("body = %+v", body)
	}
	provider := body.Providers[0]
	if provider.ID == "" || provider.Name != "自建网关" || provider.DefaultModel != "m1" || provider.BaseURL != "http://127.0.0.1:3425/v1" {
		t.Fatalf("摘要字段不对: %+v", provider)
	}
}

func TestPostSettingsTriggersFilterRulesCallback(t *testing.T) {
	var notified appcfg.FilterRules
	calls := 0
	handler, _, _ := newTestServerWithProviders(t, func(rules appcfg.FilterRules) {
		calls++
		notified = rules
	})

	rec := doJSON(t, handler, http.MethodPost, "/api/settings", `{
		"filterRules": {"enabled": true, "excludeCompanies": ["外包"], "minSalaryK": 15, "hideInactiveHR": true}
	}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if calls != 1 {
		t.Fatalf("回调次数 = %d", calls)
	}
	if !notified.Enabled || notified.MinSalaryK != 15 || len(notified.ExcludeCompanies) != 1 || notified.ExcludeCompanies[0] != "外包" {
		t.Fatalf("回调收到的规则 = %+v", notified)
	}

	var body struct {
		FilterRules appcfg.FilterRules `json:"filterRules"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.FilterRules.MinSalaryK != 15 {
		t.Fatalf("响应里的规则 = %+v", body.FilterRules)
	}

	// 只有主题变更时不该触发筛选规则回调
	if rec := doJSON(t, handler, http.MethodPost, "/api/settings", `{"theme":"dark"}`); rec.Code != http.StatusOK {
		t.Fatalf("theme status=%d body=%s", rec.Code, rec.Body.String())
	}
	if calls != 1 {
		t.Fatalf("主题变更不应触发筛选规则回调，次数 = %d", calls)
	}
}

// 严格绑定：未知字段、尾随第二个 JSON、空简历都应 400，而不是被静默吞掉/落库。
func TestPostResumeRejectsUnknownAndTrailing(t *testing.T) {
	handler, _, _ := newTestServerWithProviders(t, nil)

	unknown := doJSON(t, handler, http.MethodPost, "/api/resume",
		`{"name":"张三","text":"正文","nme":"拼写错误"}`)
	if unknown.Code != http.StatusBadRequest {
		t.Fatalf("未知字段应 400，得到 %d body=%s", unknown.Code, unknown.Body.String())
	}

	trailing := doJSON(t, handler, http.MethodPost, "/api/resume",
		`{"name":"张三","text":"正文"} {"second":1}`)
	if trailing.Code != http.StatusBadRequest {
		t.Fatalf("尾随 JSON 应 400，得到 %d body=%s", trailing.Code, trailing.Body.String())
	}

	empty := doJSON(t, handler, http.MethodPost, "/api/resume", `{"name":"只有名字"}`)
	if empty.Code != http.StatusBadRequest {
		t.Fatalf("空内容简历应 400，得到 %d body=%s", empty.Code, empty.Body.String())
	}

	// 服务端托管字段不接受上报（doc/style/templateId）
	forged := doJSON(t, handler, http.MethodPost, "/api/resume",
		`{"name":"张三","text":"正文","templateId":"preset:evil"}`)
	if forged.Code != http.StatusBadRequest {
		t.Fatalf("templateId 是服务端字段应被拒，得到 %d body=%s", forged.Code, forged.Body.String())
	}
}
