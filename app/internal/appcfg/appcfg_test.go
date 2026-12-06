package appcfg

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"bossapp/internal/store"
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
		boss := cfg.Providers["boss"]
		if boss.API != tc.wantAPI {
			t.Errorf("kind=%s: api=%q, want %q", tc.kind, boss.API, tc.wantAPI)
		}
		if len(boss.Models) != 2 || boss.Models[0]["id"] != "default-model" {
			t.Errorf("kind=%s: default model should be included, got %+v", tc.kind, boss.Models)
		}
	}

	// 仅填写 Models 未显式选 DefaultModel 时，也应自动回退到第一项并生成 models.json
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

	// 删除最后一个提供商后应移除旧 models.json，不残留过期配置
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

	// 1. 旧版 settings.json 不包含 greetPrefs 时应自动补齐默认值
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

	// 2. 边界值与非法值归一化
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
