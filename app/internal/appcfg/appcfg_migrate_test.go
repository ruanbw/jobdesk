package appcfg

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"jobdesk/internal/store"
)

func TestWriteModelsClearsStaleFileWhenNothingUsable(t *testing.T) {
	paths := testPaths(t)
	if err := os.MkdirAll(filepath.Dir(paths.ModelsJSON), 0o755); err != nil {
		t.Fatal(err)
	}

	// 没有可用默认模型（列表为空）时应删掉旧 models.json，避免残留过期密钥
	if err := os.WriteFile(paths.ModelsJSON, []byte(`{"providers":{"jobdesk":{"api":"openai-completions"}}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	ps := NewProviderStore(paths)
	if err := ps.WriteModels(nil); err != nil {
		t.Fatalf("WriteModels(nil): %v", err)
	}
	if _, err := os.Stat(paths.ModelsJSON); !os.IsNotExist(err) {
		t.Fatalf("空列表应当删掉 models.json，stat err = %v", err)
	}

	// 有提供商但缺 baseUrl → 仍然不算可用
	if err := ps.WriteModels([]store.Provider{{ID: "p", Kind: "openai", DefaultModel: "m"}}); err != nil {
		t.Fatalf("WriteModels(no baseUrl): %v", err)
	}
	if _, err := os.Stat(paths.ModelsJSON); !os.IsNotExist(err) {
		t.Fatalf("缺 baseUrl 时不应写 models.json，stat err = %v", err)
	}

	// 文件本来就不存在时也不能报错
	if err := ps.WriteModels(nil); err != nil {
		t.Fatalf("models.json 不存在时应当静默：%v", err)
	}
}

func TestWriteModelsWritesUsableProviderAndDedupes(t *testing.T) {
	paths := testPaths(t)
	ps := NewProviderStore(paths)

	if err := ps.WriteModels([]store.Provider{
		{ID: "empty", Kind: "openai", BaseURL: "https://a.example.test"},
		{
			ID:           "p1",
			Kind:         "anthropic",
			BaseURL:      "https://b.example.test",
			APIKey:       "sk-live",
			Models:       []string{"m2", " m2 ", "", "m1"},
			DefaultModel: "m1",
		},
	}); err != nil {
		t.Fatalf("WriteModels: %v", err)
	}

	raw, err := os.ReadFile(paths.ModelsJSON)
	if err != nil {
		t.Fatalf("读 models.json: %v", err)
	}
	var cfg struct {
		Providers map[string]struct {
			API     string `json:"api"`
			APIKey  string `json:"apiKey"`
			Options struct {
				APIKey string `json:"apiKey"`
			} `json:"options"`
			Models []struct {
				ID string `json:"id"`
			} `json:"models"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		t.Fatalf("解析 models.json: %v", err)
	}
	provider, ok := cfg.Providers["jobdesk"]
	if !ok {
		t.Fatalf("models.json 里没有 jobdesk 提供商: %s", raw)
	}
	if provider.API != "anthropic-messages" {
		t.Fatalf("api = %q", provider.API)
	}
	ids := make([]string, 0, len(provider.Models))
	for _, model := range provider.Models {
		ids = append(ids, model.ID)
	}
	if len(ids) != 2 || ids[0] != "m2" || ids[1] != "m1" {
		t.Fatalf("模型列表应当去空去重且保持原序（默认模型已在其中就不重复插入），得到 %v", ids)
	}

	// ModelsJSON 未配置时是空实现，不该 panic 也不该写文件
	paths.ModelsJSON = ""
	if err := ps.WriteModels([]store.Provider{{BaseURL: "https://x.example.test", DefaultModel: "m"}}); err != nil {
		t.Fatalf("ModelsJSON 为空时应当静默返回: %v", err)
	}
}

func TestMigrateFromDBCopiesProvidersOnce(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	if _, err := st.UpsertProvider(store.Provider{
		ID:           "p1",
		Name:         "旧库提供商",
		Kind:         "openai",
		BaseURL:      "https://api.example.test",
		APIKey:       "sk-old",
		DefaultModel: "m1",
	}); err != nil {
		t.Fatal(err)
	}

	paths := testPaths(t)
	ps := NewProviderStore(paths)
	ps.MigrateFromDB(st)

	list, err := ps.ListProviders()
	if err != nil {
		t.Fatalf("ListProviders: %v", err)
	}
	if len(list) != 1 || list[0].ID != "p1" || list[0].APIKey != "sk-old" {
		t.Fatalf("迁移结果 = %+v", list)
	}
	if _, err := os.Stat(paths.Providers); err != nil {
		t.Fatalf("providers.json 应当被写出: %v", err)
	}
	// 迁移后会同步写 models.json
	if _, err := os.Stat(paths.ModelsJSON); err != nil {
		t.Fatalf("迁移后 models.json 应当存在: %v", err)
	}

	// 已存在 providers.json 时不再覆盖：用户手改的文件优先
	if _, err := st.UpsertProvider(store.Provider{ID: "p2", Name: "新库提供商", BaseURL: "https://b.example.test"}); err != nil {
		t.Fatal(err)
	}
	ps.MigrateFromDB(st)
	list, err = ps.ListProviders()
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].ID != "p1" {
		t.Fatalf("providers.json 已存在时不该被覆盖: %+v", list)
	}
}

func TestMigrateFromDBSkipsEmptyDatabase(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	paths := testPaths(t)
	NewProviderStore(paths).MigrateFromDB(st)
	if _, err := os.Stat(paths.Providers); !os.IsNotExist(err) {
		t.Fatalf("库为空时不该写 providers.json，stat err = %v", err)
	}
}
