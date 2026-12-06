package appcfg

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"jobdesk/internal/store"
)

func testPaths(t *testing.T) Paths {
	t.Helper()
	root := t.TempDir()
	piDir := filepath.Join(root, ".pi")
	paths := Paths{
		Root:          root,
		Providers:     filepath.Join(root, "providers.json"),
		Settings:      filepath.Join(root, "settings.json"),
		PiDir:         piDir,
		ModelsJSON:    filepath.Join(piDir, "models.json"),
		MCPJSON:       filepath.Join(piDir, "mcp.json"),
		SkillsDir:     filepath.Join(piDir, "skills"),
		SessionsDir:   filepath.Join(piDir, "sessions"),
		Conversations: filepath.Join(root, "conversations"),
	}
	for _, dir := range []string{root, piDir, paths.SkillsDir, paths.SessionsDir, paths.Conversations} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return paths
}

func TestWriteModelsMapsProtocolAndIncludesDefault(t *testing.T) {
	ps := NewProviderStore(testPaths(t))

	cases := []struct {
		kind    string
		wantAPI string
	}{
		{"openai", "openai-completions"},
		{"anthropic", "anthropic-messages"},
		{"gemini", "google-generative-ai"},
	}

	for _, tc := range cases {
		saved, err := ps.UpsertProvider(store.Provider{
			ID:           "p1",
			Name:         tc.kind,
			Kind:         tc.kind,
			BaseURL:      "https://api.example.test",
			APIKey:       "sk-test",
			Models:       []string{"other-model"},
			DefaultModel: "default-model",
		})
		if err != nil {
			t.Fatalf("upsert %s: %v", tc.kind, err)
		}
		if saved.UpdatedAt == 0 {
			t.Errorf("%s: UpdatedAt should be set", tc.kind)
		}

		raw, err := os.ReadFile(ps.Paths().ModelsJSON)
		if err != nil {
			t.Fatalf("read models.json: %v", err)
		}
		var cfg struct {
			Providers map[string]struct {
				API    string           `json:"api"`
				Models []map[string]any `json:"models"`
			} `json:"providers"`
		}
		if err := json.Unmarshal(raw, &cfg); err != nil {
			t.Fatalf("parse models.json: %v", err)
		}
		provider := cfg.Providers["jobdesk"]
		if provider.API != tc.wantAPI {
			t.Errorf("kind=%s: api=%q, want %q", tc.kind, provider.API, tc.wantAPI)
		}
		if len(provider.Models) != 2 || provider.Models[0]["id"] != "default-model" {
			t.Errorf("kind=%s: default model should be included, got %+v", tc.kind, provider.Models)
		}
	}

	if _, err := ps.UpsertProvider(store.Provider{
		ID:      "p2",
		Name:    "fallback",
		Kind:    "openai",
		BaseURL: "https://api.example.test/v1",
		APIKey:  "sk-test",
		Models:  []string{"gpt-4o-mini", "gpt-4o"},
	}); err != nil {
		t.Fatalf("upsert fallback provider: %v", err)
	}
	got, ok := ps.DefaultModel()
	if !ok || got.DefaultModel != "gpt-4o-mini" {
		t.Fatalf("DefaultModel() = (%+v, %v), want gpt-4o-mini", got, ok)
	}
	if _, err := os.Stat(ps.Paths().ModelsJSON); err != nil {
		t.Fatalf("models.json should be created from Models fallback: %v", err)
	}

	if err := ps.DeleteProvider("p2"); err != nil {
		t.Fatalf("delete p2: %v", err)
	}
	if err := ps.DeleteProvider("p1"); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if _, err := os.Stat(ps.Paths().ModelsJSON); !os.IsNotExist(err) {
		t.Errorf("models.json should be removed when no default provider remains, err=%v", err)
	}
}

func TestSettingsNormalizationAndConcurrency(t *testing.T) {
	ps := NewProviderStore(testPaths(t))

	if err := ps.SaveSettings(Settings{Theme: "invalid", IntervalHours: 0}); err != nil {
		t.Fatalf("save settings: %v", err)
	}
	got := ps.LoadSettings()
	if got.Theme != "auto" || got.IntervalHours != 1 {
		t.Errorf("unexpected normalized settings: %+v", got)
	}

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, err := ps.UpsertProvider(store.Provider{
				Name:         "p",
				BaseURL:      "https://example.test/v1",
				DefaultModel: "gpt-4o-mini",
			})
			if err != nil {
				t.Errorf("concurrent upsert %d: %v", idx, err)
			}
		}(i)
	}
	wg.Wait()

	list, err := ps.ListProviders()
	if err != nil || len(list) != 8 {
		t.Fatalf("concurrent list len=%d, err=%v", len(list), err)
	}
}

func TestGreetPrefsNormalizationAndBackwardsCompatibility(t *testing.T) {
	ps := NewProviderStore(testPaths(t))

	legacyJSON := `{"autoCheck":true,"autoDownload":false,"intervalHours":12,"theme":"dark"}`
	if err := os.WriteFile(ps.Paths().Settings, []byte(legacyJSON), 0o600); err != nil {
		t.Fatalf("write legacy settings: %v", err)
	}
	got := ps.LoadSettings()
	if got.Theme != "dark" || got.IntervalHours != 12 {
		t.Fatalf("legacy fields lost: %+v", got)
	}
	wantDefault := DefaultGreetPrefs()
	if got.GreetPrefs != wantDefault {
		t.Fatalf("legacy greetPrefs = %+v, want %+v", got.GreetPrefs, wantDefault)
	}

	cases := []struct {
		name string
		in   GreetPrefs
		want GreetPrefs
	}{
		{
			name: "zero value",
			in:   GreetPrefs{},
			want: DefaultGreetPrefs(),
		},
		{
			name: "invalid tone and low bounds",
			in:   GreetPrefs{Tone: "weird", MaxChars: 20, ExtraNote: "  可随时到岗  ", CustomPrompt: "\n偏技术\n", DefaultVariants: -2},
			want: GreetPrefs{Tone: "professional", MaxChars: 60, ExtraNote: "可随时到岗", CustomPrompt: "偏技术", DefaultVariants: 1},
		},
		{
			name: "upper bounds and uppercase tone",
			in:   GreetPrefs{Tone: "  STORY ", MaxChars: 500, DefaultVariants: 9},
			want: GreetPrefs{Tone: "story", MaxChars: 240, DefaultVariants: 3},
		},
		{
			name: "valid custom",
			in:   GreetPrefs{Tone: "concise", MaxChars: 80, ExtraNote: "期望 Base 上海", CustomPrompt: "不写寒暄", DefaultVariants: 2},
			want: GreetPrefs{Tone: "concise", MaxChars: 80, ExtraNote: "期望 Base 上海", CustomPrompt: "不写寒暄", DefaultVariants: 2},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := ps.SaveSettings(Settings{Theme: "light", IntervalHours: 6, GreetPrefs: tc.in}); err != nil {
				t.Fatalf("save settings: %v", err)
			}
			loaded := ps.LoadSettings()
			if loaded.GreetPrefs != tc.want {
				t.Errorf("GreetPrefs = %+v, want %+v", loaded.GreetPrefs, tc.want)
			}
		})
	}
}

func TestFilterRulesDefaultsNormalizationAndExplicitClear(t *testing.T) {
	ps := NewProviderStore(testPaths(t))

	initial := ps.LoadSettings()
	if !initial.FilterRules.Enabled || !initial.FilterRules.HideInactiveHR || !initial.FilterRules.DimViewed || initial.FilterRules.AutoHideFlagged {
		t.Fatalf("unexpected default filter booleans: %+v", initial.FilterRules)
	}
	if initial.FilterRules.ExcludeCompanies == nil || len(initial.FilterRules.ExcludeCompanies) != 0 {
		t.Fatalf("default excludeCompanies should be empty non-nil slice, got %#v", initial.FilterRules.ExcludeCompanies)
	}
	if len(initial.FilterRules.ExcludeKeywords) != 3 {
		t.Fatalf("default excludeKeywords len=%d, want 3 (%v)", len(initial.FilterRules.ExcludeKeywords), initial.FilterRules.ExcludeKeywords)
	}

	if err := os.WriteFile(ps.Paths().Settings, []byte(`{"theme":"dark","intervalHours":12}`), 0o600); err != nil {
		t.Fatal(err)
	}
	migrated := ps.LoadSettings()
	if migrated.Theme != "dark" || migrated.IntervalHours != 12 {
		t.Fatalf("legacy fields lost: %+v", migrated)
	}
	if !migrated.FilterRules.Enabled || len(migrated.FilterRules.ExcludeKeywords) != 3 {
		t.Fatalf("legacy settings should receive default filterRules: %+v", migrated.FilterRules)
	}

	if err := ps.SaveSettings(Settings{
		Theme:         "light",
		IntervalHours: 6,
		FilterRules: FilterRules{
			Enabled:          false,
			ExcludeCompanies: []string{" 外包A ", "", "外包A", "黑名单B"},
			ExcludeKeywords:  []string{},
			MinSalaryK:       -20,
			HideInactiveHR:   false,
			DimViewed:        false,
			AutoHideFlagged:  true,
		},
	}); err != nil {
		t.Fatalf("save custom filter rules: %v", err)
	}

	got := ps.LoadSettings()
	if got.FilterRules.Enabled || got.FilterRules.HideInactiveHR || got.FilterRules.DimViewed || !got.FilterRules.AutoHideFlagged {
		t.Errorf("booleans not preserved: %+v", got.FilterRules)
	}
	if got.FilterRules.MinSalaryK != 0 {
		t.Errorf("negative minSalaryK should normalize to 0, got %d", got.FilterRules.MinSalaryK)
	}
	if got.FilterRules.ExcludeKeywords == nil || len(got.FilterRules.ExcludeKeywords) != 0 {
		t.Errorf("explicitly cleared excludeKeywords should stay empty, got %#v", got.FilterRules.ExcludeKeywords)
	}
	if len(got.FilterRules.ExcludeCompanies) != 2 || got.FilterRules.ExcludeCompanies[0] != "外包A" || got.FilterRules.ExcludeCompanies[1] != "黑名单B" {
		t.Errorf("excludeCompanies not trimmed/deduped: %#v", got.FilterRules.ExcludeCompanies)
	}
}

func TestResolveMigratesLegacyHome(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)

	legacy := filepath.Join(home, legacyHomeDirName)
	if err := os.MkdirAll(filepath.Join(legacy, ".pi", "sessions"), 0o755); err != nil {
		t.Fatalf("准备旧目录失败: %v", err)
	}
	marker := filepath.Join(legacy, "providers.json")
	if err := os.WriteFile(marker, []byte("[]"), 0o644); err != nil {
		t.Fatalf("准备旧 providers.json 失败: %v", err)
	}

	paths, err := Resolve()
	if err != nil {
		t.Fatalf("Resolve 失败: %v", err)
	}

	if want := filepath.Join(home, homeDirName); paths.Root != want {
		t.Errorf("Root = %q, 期望 %q", paths.Root, want)
	}
	if _, err := os.Stat(filepath.Join(paths.Root, "providers.json")); err != nil {
		t.Errorf("providers.json 未迁移过来: %v", err)
	}
	if _, err := os.Stat(legacy); !os.IsNotExist(err) {
		t.Errorf("旧目录应已搬走，仍存在: %v", err)
	}
}

func TestLoadSettingsBacksUpBrokenJSON(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)

	paths, err := Resolve()
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}

	broken := `{"theme":"dark",,}`
	if err := os.WriteFile(paths.Settings, []byte(broken), 0o600); err != nil {
		t.Fatalf("写入损坏配置: %v", err)
	}

	store := NewProviderStore(paths)
	if got := store.LoadSettings().Theme; got != defaultSettings().Theme {
		t.Errorf("解析失败应回退默认设置，实际 theme=%q", got)
	}

	backup, err := os.ReadFile(paths.Settings + ".bak")
	if err != nil {
		t.Fatalf("应保留 .bak 备份: %v", err)
	}
	if string(backup) != broken {
		t.Errorf("备份内容 = %q, 期望原文 %q", backup, broken)
	}
}

func TestResolveKeepsUserSettings(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)

	if _, err := Resolve(); err != nil {
		t.Fatalf("首次 Resolve: %v", err)
	}
	paths, err := Resolve()
	if err != nil {
		t.Fatalf("二次 Resolve: %v", err)
	}

	custom := defaultSettings()
	custom.Theme = "light"
	custom.ChatPrompt = "用户自己写的提示词"
	store := NewProviderStore(paths)
	if err := store.SaveSettings(custom); err != nil {
		t.Fatalf("保存设置: %v", err)
	}

	// 再启动一次不应把它覆盖掉（原先每次启动都回写 LoadSettings 的结果）
	if _, err := Resolve(); err != nil {
		t.Fatalf("三次 Resolve: %v", err)
	}
	got := NewProviderStore(paths).LoadSettings()
	if got.ChatPrompt != "用户自己写的提示词" {
		t.Errorf("用户设置被覆盖：chatPrompt = %q", got.ChatPrompt)
	}
	if got.Theme != "light" {
		t.Errorf("用户主题被覆盖：theme = %q", got.Theme)
	}
}
