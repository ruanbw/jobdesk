package chat

import (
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
	return New(st, "runtime", t.TempDir(), func(string, any) {})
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
