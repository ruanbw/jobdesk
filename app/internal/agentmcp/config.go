package agentmcp

import (
	"encoding/json"
	"os"
	"path/filepath"

	"jobdesk/internal/atomicfile"
)

// entry 是写进 mcp.json 的内置服务配置。
type entry struct {
	Command     string            `json:"command"`
	Args        []string          `json:"args"`
	Env         map[string]string `json:"env"`
	Exposure    string            `json:"exposure"`
	Description string            `json:"description"`
}

// EnsureServer 在 mcp.json 里维护内置服务条目，保留用户自己配置的其它服务。
//
// token / 端口随应用每次启动都会变，所以启动前都要重写这一条；
// 用户如果在设置里编辑 mcp.json，保存后也会再合并一次，不会把内置条目弄丢。
func EnsureServer(path, executable, apiBase, token string) error {
	if path == "" || executable == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}

	doc := map[string]json.RawMessage{}
	if raw, err := os.ReadFile(path); err == nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, &doc); err != nil {
			// 文件损坏时保留旧内容交给用户处理，不在这里静默清空
			return err
		}
	}

	servers := map[string]json.RawMessage{}
	if raw, ok := doc["mcpServers"]; ok && len(raw) > 0 {
		if err := json.Unmarshal(raw, &servers); err != nil {
			return err
		}
	}

	raw, err := json.Marshal(entry{
		Command: executable,
		Args:    []string{"--agent-mcp"},
		Env: map[string]string{
			EnvAPI:   apiBase,
			EnvToken: token,
		},
		Exposure:    "direct",
		Description: "JobDesk 内置工具：调整当前简历模板设计、保存设计与模板。",
	})
	if err != nil {
		return err
	}
	servers[ServerName] = raw

	serversRaw, err := json.Marshal(servers)
	if err != nil {
		return err
	}
	doc["mcpServers"] = serversRaw
	if _, ok := doc["$schema"]; !ok {
		doc["$schema"] = json.RawMessage(`"https://pi.dev/schemas/mcp.schema.json"`)
	}

	out, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	out = append(out, '\n')
	// token 在文件里，权限收到 0600
	return atomicfile.WriteFile(path, out, 0o600)
}
