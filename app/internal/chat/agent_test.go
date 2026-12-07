package chat

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"jobdesk/internal/appcfg"
	"jobdesk/internal/store"
)

func newTestProviderStore(t *testing.T) *appcfg.ProviderStore {
	t.Helper()
	root := t.TempDir()
	piDir := filepath.Join(root, ".pi")
	paths := appcfg.Paths{
		Root:          root,
		Providers:     filepath.Join(root, "providers.json"),
		Settings:      filepath.Join(root, "settings.json"),
		PiDir:         piDir,
		ModelsJSON:    filepath.Join(piDir, "models.json"),
		MCPJSON:       filepath.Join(piDir, "mcp.json"),
		SkillsDir:     filepath.Join(piDir, "skills"),
		Conversations: filepath.Join(root, "conversations"),
	}
	for _, dir := range []string{paths.PiDir, paths.SkillsDir, paths.Conversations} {
		_ = os.MkdirAll(dir, 0o755)
	}
	return appcfg.NewProviderStore(paths)
}

func newTestService(t *testing.T) *Service {
	t.Helper()
	return New(newTestProviderStore(t), "runtime", func(string, any) {})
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
	var names []string
	for _, skill := range again.Skills {
		if !skill.Enabled {
			t.Errorf("默认应启用: %+v", skill)
		}
		names = append(names, skill.Name)
	}
	if strings.Join(names, ",") != "browser-use,design-taste" {
		t.Errorf("skills 列表 = %v", names)
	}
}

func TestAgentInfoReadsSkillDescription(t *testing.T) {
	svc := newTestService(t)
	info, _ := svc.Info()
	dir := filepath.Join(info.SkillsDir, "pdf-tools")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	skill := "---\nname: pdf-tools\ndescription: Extract text and tables from PDF files.\n---\n\n# PDF tools\n"
	if err := os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(skill), 0o600); err != nil {
		t.Fatal(err)
	}

	again, err := svc.Info()
	if err != nil {
		t.Fatal(err)
	}
	if len(again.Skills) != 1 || again.Skills[0].Description != "Extract text and tables from PDF files." {
		t.Errorf("description 未解析: %+v", again.Skills)
	}
}

func TestSetSkillEnabledMovesDirectory(t *testing.T) {
	svc := newTestService(t)
	info, _ := svc.Info()
	if err := os.MkdirAll(filepath.Join(info.SkillsDir, "browser-use"), 0o755); err != nil {
		t.Fatal(err)
	}

	if err := svc.SetSkillEnabled("browser-use", false); err != nil {
		t.Fatalf("停用: %v", err)
	}
	if _, err := os.Stat(filepath.Join(info.SkillsDir, "browser-use")); !os.IsNotExist(err) {
		t.Error("停用后不应还在 skills 目录")
	}
	after, _ := svc.Info()
	if len(after.Skills) != 1 || after.Skills[0].Enabled {
		t.Errorf("停用后列表不对: %+v", after.Skills)
	}

	if err := svc.SetSkillEnabled("browser-use", true); err != nil {
		t.Fatalf("启用: %v", err)
	}
	if _, err := os.Stat(filepath.Join(info.SkillsDir, "browser-use")); err != nil {
		t.Error("启用后应回到 skills 目录")
	}

	if err := svc.SetSkillEnabled("../etc", false); err == nil {
		t.Error("非法技能名应报错")
	}
}

func TestSetMCPEnabledTogglesFlag(t *testing.T) {
	svc := newTestService(t)
	if err := svc.SaveMCP(`{"mcpServers": {"fs": {"command": "npx", "args": ["-y", "pkg"]}}}`); err != nil {
		t.Fatal(err)
	}

	if err := svc.SetMCPEnabled("fs", false); err != nil {
		t.Fatalf("停用: %v", err)
	}
	info, _ := svc.Info()
	var found *MCPServerInfo
	for i := range info.MCPServers {
		if info.MCPServers[i].Name == "fs" {
			found = &info.MCPServers[i]
		}
	}
	if found == nil {
		t.Fatalf("没找到 fs: %+v", info.MCPServers)
	}
	if found.Enabled || found.Kind != "local" || !strings.Contains(found.Target, "npx") {
		t.Errorf("停用后条目不对: %+v", *found)
	}
	if !strings.Contains(info.MCPText, `"enabled": false`) {
		t.Errorf("mcp.json 没写回 enabled: %s", info.MCPText)
	}

	if err := svc.SetMCPEnabled("missing", true); err == nil {
		t.Error("不存在的服务应报错")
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
	providers := newTestProviderStore(t)
	svc := New(providers, "runtime", func(string, any) {})

	if _, err := providers.UpsertProvider(store.Provider{
		Name: "magpie", Kind: "openai", BaseURL: "http://localhost:3425/v1",
		APIKey:       "", // 本地网关没有 key：pi 的 schema 要求非空
		DefaultModel: "auto/deepseek-v4.1-flash",
	}); err != nil {
		t.Fatal(err)
	}

	list, err := providers.ListProviders()
	if err != nil {
		t.Fatal(err)
	}
	if err := providers.WriteModels(list); err != nil {
		t.Fatalf("WriteModels: %v", err)
	}

	raw, err := os.ReadFile(svc.paths.ModelsJSON)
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

	provider, ok := config.Providers["jobdesk"]
	if !ok {
		t.Fatal("缺少 jobdesk provider")
	}
	if provider.APIKey == "" {
		t.Error("apiKey 为空会让 pi 拒绝加载（must not have fewer than 1 characters）")
	}
	if provider.API != "openai-completions" || provider.BaseURL == "" || len(provider.Models) == 0 {
		t.Errorf("models.json 内容不对: %+v", provider)
	}
}

func TestRejectsUnsafeSessionIDAndOpenDir(t *testing.T) {
	svc := newTestService(t)

	for _, bad := range []string{"", "..", "../etc", "a/b", "a\\b"} {
		if err := svc.DeleteSession(bad); err == nil {
			t.Errorf("DeleteSession(%q) 应拒绝非法 ID", bad)
		}
	}

	if err := svc.OpenDir("/etc"); err == nil {
		t.Error("OpenDir 不应允许打开配置目录以外的路径")
	}
}

func TestServiceCloseIsIdempotent(t *testing.T) {
	svc := newTestService(t)

	if err := svc.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	// 退出路径可能重复调用；关两次不应 panic（stopSweep 只能 close 一次）
	if err := svc.Close(); err != nil {
		t.Fatalf("second close: %v", err)
	}
}

func TestCloseIdleClientsSkipsActiveSessions(t *testing.T) {
	svc := newTestService(t)
	// 记录一个刚活动过的会话：不该被回收（clients 为空，这里验证 lastActive 语义）
	svc.touchClient("recent")
	svc.closeIdleClients()

	svc.mu.Lock()
	_, tracked := svc.lastActive["recent"]
	svc.mu.Unlock()
	if !tracked {
		t.Error("活跃会话不应被巡检清掉")
	}
}
