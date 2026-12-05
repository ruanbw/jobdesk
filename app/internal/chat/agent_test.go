package chat

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"bossapp/internal/store"
)

func newTestService(t *testing.T) *Service {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return New(st, "runtime", t.TempDir(), t.TempDir(), func(string, any) {})
}

func TestAgentInfoCreatesDirsAndDefaultMCP(t *testing.T) {
	svc := newTestService(t)
	info, err := svc.Info()
	if err != nil {
		t.Fatalf("info: %v", err)
	}
	if _, err := os.Stat(info.SkillsDir); err != nil {
		t.Errorf("skills 目录未创建: %v", err)
	}
	if !strings.Contains(info.MCPText, "mcpServers") {
		t.Errorf("默认 mcp 模板不对: %s", info.MCPText)
	}
	if len(info.Skills) != 0 {
		t.Errorf("初始不该有 skills: %v", info.Skills)
	}
}

func TestAgentInfoListsSkills(t *testing.T) {
	svc := newTestService(t)
	info, _ := svc.Info()
	for _, name := range []string{"design-taste", "browser-use"} {
		if err := os.MkdirAll(filepath.Join(info.SkillsDir, name), 0o755); err != nil {
			t.Fatal(err)
		}
	}

	again, err := svc.Info()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(again.Skills, ",") != "browser-use,design-taste" {
		t.Errorf("skills 列表 = %v", again.Skills)
	}
}

func TestSaveMCPValidatesAndWrites(t *testing.T) {
	svc := newTestService(t)

	if err := svc.SaveMCP(`{"mcpServers": {"fs": {"command": "npx"}}}`); err != nil {
		t.Fatalf("save: %v", err)
	}
	info, _ := svc.Info()
	if !strings.Contains(info.MCPText, "\"fs\"") {
		t.Errorf("写回内容不对: %s", info.MCPText)
	}

	if err := svc.SaveMCP(`{"mcpServers": {`); err == nil {
		t.Error("坏 JSON 应报错")
	}
	if err := svc.SaveMCP(`{"mcpServers": {"bad name": {}}}`); err == nil || !strings.Contains(err.Error(), "非法字符") {
		t.Errorf("非法服务名应报错，得到 %v", err)
	}
}

func TestSaveMCPEmptyFallsBack(t *testing.T) {
	svc := newTestService(t)
	if err := svc.SaveMCP("   "); err != nil {
		t.Fatalf("空内容应写成空配置: %v", err)
	}
	info, _ := svc.Info()
	if !strings.Contains(info.MCPText, "mcpServers") {
		t.Errorf("空配置内容不对: %s", info.MCPText)
	}
}

func TestWriteModelsFillsApiKeyPlaceholder(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	dataDir := t.TempDir()
	if _, err := st.UpsertProvider(store.Provider{
		Name: "magpie", Kind: "openai", BaseURL: "http://localhost:3425/v1",
		APIKey:       "", // 本地网关没有 key：pi 的 schema 要求非空
		DefaultModel: "auto/deepseek-v4.1-flash",
	}); err != nil {
		t.Fatal(err)
	}

	svc := New(st, "runtime", dataDir, t.TempDir(), func(string, any) {})
	if err := svc.writeModels(); err != nil {
		t.Fatalf("writeModels: %v", err)
	}

	raw, err := os.ReadFile(filepath.Join(dataDir, "pi-agent", "models.json"))
	if err != nil {
		t.Fatal(err)
	}

	var config struct {
		Providers map[string]struct {
			BaseURL string           `json:"baseUrl"`
			API     string           `json:"api"`
			APIKey  string           `json:"apiKey"`
			Models  []map[string]any `json:"models"`
		} `json:"providers"`
	}
	if err := json.Unmarshal(raw, &config); err != nil {
		t.Fatalf("models.json 不是合法 JSON: %v", err)
	}

	boss, ok := config.Providers["boss"]
	if !ok {
		t.Fatal("缺少 boss provider")
	}
	if boss.APIKey == "" {
		t.Error("apiKey 为空会让 pi 拒绝加载（must not have fewer than 1 characters）")
	}
	if boss.API != "openai-completions" || boss.BaseURL == "" || len(boss.Models) == 0 {
		t.Errorf("models.json 内容不对: %+v", boss)
	}
}
