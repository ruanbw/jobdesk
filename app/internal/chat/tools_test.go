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

	// 没有任何 mcp.json：只有内置服务在白名单里。
	// pi 内置 read/grep/find/ls 不再放行（对绝对路径/`..` 无包含性检查），
	// 文件读取改走内置 MCP 的 workspace_* 工具（强制限域）。
	allow := svc.toolAllowList()
	if !strings.Contains(allow, "mcp__"+agentmcp.ServerName+"__*") {
		t.Fatalf("白名单缺少内置服务：%s", allow)
	}
	for _, tool := range []string{"read", "grep", "find", "ls"} {
		if strings.Contains(allow, tool) {
			t.Fatalf("白名单不应再包含 pi 内置 %s：%s", tool, allow)
		}
	}

	// 外部服务默认不 direct：未写 exposure/direct 的不进白名单；
	// 显式 exposure=direct 的进白名单；已禁用的不进。
	path := providers.Paths().MCPJSON
	if err := os.WriteFile(path, []byte(`{
  "mcpServers": {
    "my-tools": {"command": "x"},
    "direct-tools": {"command": "z", "exposure": "direct"},
    "off": {"command": "y", "enabled": false, "exposure": "direct"}
  }
}`), 0o600); err != nil {
		t.Fatal(err)
	}

	allow = svc.toolAllowList()
	if strings.Contains(allow, "mcp__my_tools__*") {
		t.Fatalf("未显式 direct 的外部服务不应默认暴露：%s", allow)
	}
	if !strings.Contains(allow, "mcp__direct_tools__*") {
		t.Fatalf("显式 exposure=direct 的服务应加入白名单：%s", allow)
	}
	if strings.Contains(allow, "mcp__off__*") {
		t.Fatalf("已禁用的服务不应加入白名单：%s", allow)
	}
}
