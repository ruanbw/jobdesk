package chat

import (
	"os"
	"strings"
	"testing"

	"jobdesk/internal/agentmcp"
)

func TestToolAllowListIncludesBuiltinAndConfiguredMCP(t *testing.T) {
	providers := newTestProviderStore(t)
	svc := New(providers, "", nil)

	// 没有任何 mcp.json：内置服务仍然要在白名单里
	allow := svc.toolAllowList()
	for _, tool := range []string{"read", "grep", "find", "ls", "mcp__" + agentmcp.ServerName + "__*"} {
		if !strings.Contains(allow, tool) {
			t.Fatalf("白名单缺少 %s：%s", tool, allow)
		}
	}

	// 用户自己的 MCP 服务（含连字符、禁用项）也要正确列出
	path := providers.Paths().MCPJSON
	if err := os.WriteFile(path, []byte(`{
  "mcpServers": {
    "my-tools": {"command": "x"},
    "off": {"command": "y", "enabled": false}
  }
}`), 0o600); err != nil {
		t.Fatal(err)
	}

	allow = svc.toolAllowList()
	if !strings.Contains(allow, "mcp__my_tools__*") {
		t.Fatalf("用户 MCP 服务未加入白名单：%s", allow)
	}
	if strings.Contains(allow, "mcp__off__*") {
		t.Fatalf("已禁用的服务不应加入白名单：%s", allow)
	}
}
