package agentmcp

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestServeInitializeAndToolsList(t *testing.T) {
	out := runSession(t, []string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05"}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`,
	}, Options{})

	if len(out) != 2 {
		t.Fatalf("期望 2 条响应（通知不响应），实际 %d: %v", len(out), out)
	}
	var init struct {
		Result struct {
			ProtocolVersion string `json:"protocolVersion"`
			ServerInfo      struct {
				Name string `json:"name"`
			} `json:"serverInfo"`
		} `json:"result"`
	}
	if err := json.Unmarshal(out[0], &init); err != nil {
		t.Fatal(err)
	}
	if init.Result.ProtocolVersion != "2024-11-05" {
		t.Fatalf("protocolVersion = %q", init.Result.ProtocolVersion)
	}
	if init.Result.ServerInfo.Name != ServerName {
		t.Fatalf("serverInfo.name = %q", init.Result.ServerInfo.Name)
	}

	var listed struct {
		Result struct {
			Tools []struct {
				Name        string         `json:"name"`
				InputSchema map[string]any `json:"inputSchema"`
			} `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(out[1], &listed); err != nil {
		t.Fatal(err)
	}
	names := make([]string, 0, len(listed.Result.Tools))
	for _, tool := range listed.Result.Tools {
		names = append(names, tool.Name)
		if tool.InputSchema["type"] != "object" {
			t.Fatalf("%s 的 inputSchema 不是 object", tool.Name)
		}
	}
	for _, want := range []string{
		"resume_style_get", "resume_style_update", "resume_template_apply",
		"resume_design_save", "resume_template_save",
	} {
		if !contains(names, want) {
			t.Fatalf("tools/list 缺少 %s（实际 %v）", want, names)
		}
	}
}

func TestServeToolCallForwardsToHost(t *testing.T) {
	var gotAuth string
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		if r.URL.Path != "/api/agent/tool" {
			t.Errorf("path = %s", r.URL.Path)
		}
		var body struct {
			Tool string          `json:"tool"`
			Args json.RawMessage `json:"args"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode: %v", err)
		}
		if body.Tool != "resume_style_update" {
			t.Errorf("tool = %s", body.Tool)
		}
		if !strings.Contains(string(body.Args), "accentColor") {
			t.Errorf("args = %s", body.Args)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":     true,
			"result": map[string]any{"changed": []string{"强调色"}},
		})
	}))
	defer host.Close()

	out := runSession(t, []string{
		`{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"resume_style_update","arguments":{"accentColor":"#2563eb"}}}`,
	}, Options{APIBase: host.URL, Token: "secret-token"})

	if gotAuth != "Bearer secret-token" {
		t.Fatalf("Authorization = %q", gotAuth)
	}
	if len(out) != 1 {
		t.Fatalf("期望 1 条响应，实际 %v", out)
	}
	var resp struct {
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(out[0], &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Result.IsError {
		t.Fatalf("不应是错误结果: %s", resp.Result.Content[0].Text)
	}
	if !strings.Contains(resp.Result.Content[0].Text, "强调色") {
		t.Fatalf("结果文本 = %q", resp.Result.Content[0].Text)
	}
}

func TestServeToolCallReportsHostError(t *testing.T) {
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": "当前没有绑定的设计工作区"})
	}))
	defer host.Close()

	out := runSession(t, []string{
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"resume_design_save","arguments":{}}}`,
	}, Options{APIBase: host.URL, Token: "t"})

	var resp struct {
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(out[0], &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.Result.IsError {
		t.Fatal("宿主返回错误时应标记 isError")
	}
	if !strings.Contains(resp.Result.Content[0].Text, "设计工作区") {
		t.Fatalf("错误文本 = %q", resp.Result.Content[0].Text)
	}
}

func TestServeUnknownMethod(t *testing.T) {
	out := runSession(t, []string{`{"jsonrpc":"2.0","id":9,"method":"no/such"}`}, Options{})
	var resp struct {
		Error struct {
			Code int `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(out[0], &resp); err != nil {
		t.Fatal(err)
	}
	if resp.Error.Code != -32601 {
		t.Fatalf("error.code = %d", resp.Error.Code)
	}
}

func TestEnsureServerPreservesOtherServers(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "mcp.json")
	if err := os.WriteFile(path, []byte(`{
  "mcpServers": {
    "filesystem": {"command": "npx", "args": ["-y", "server-filesystem"]}
  },
  "autoEnableCodemode": false
}`), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := EnsureServer(path, "/opt/JobDesk", "http://127.0.0.1:7382", "tok"); err != nil {
		t.Fatal(err)
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Schema            string `json:"$schema"`
		AutoEnableCodemod *bool  `json:"autoEnableCodemode"`
		MCPServers        map[string]struct {
			Command  string            `json:"command"`
			Args     []string          `json:"args"`
			Env      map[string]string `json:"env"`
			Exposure string            `json:"exposure"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if doc.AutoEnableCodemod == nil || *doc.AutoEnableCodemod {
		t.Fatal("顶层未知字段没有被保留")
	}
	if doc.Schema == "" {
		t.Fatal("缺少 $schema")
	}
	if _, ok := doc.MCPServers["filesystem"]; !ok {
		t.Fatal("用户自己的 MCP 服务被冲掉了")
	}
	builtin, ok := doc.MCPServers[ServerName]
	if !ok {
		t.Fatal("没有写入内置服务")
	}
	if builtin.Command != "/opt/JobDesk" || len(builtin.Args) != 1 || builtin.Args[0] != "--agent-mcp" {
		t.Fatalf("内置服务命令不对: %+v", builtin)
	}
	if builtin.Env[EnvAPI] != "http://127.0.0.1:7382" || builtin.Env[EnvToken] != "tok" {
		t.Fatalf("内置服务 env 不对: %+v", builtin.Env)
	}
	if builtin.Exposure != "direct" {
		t.Fatalf("exposure = %q，必须是 direct 才会直接声明给模型", builtin.Exposure)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mcp.json 权限 = %v，token 在里面必须 0600", info.Mode().Perm())
	}
}

func TestEnsureServerCreatesFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sub", "mcp.json")
	if err := EnsureServer(path, "/bin/app", "http://127.0.0.1:1", "t"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
}

func runSession(t *testing.T, lines []string, opts Options) [][]byte {
	t.Helper()
	in := strings.NewReader(strings.Join(lines, "\n") + "\n")
	var buf strings.Builder
	serve(opts, in, &buf)

	var out [][]byte
	scanner := bufio.NewScanner(strings.NewReader(buf.String()))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if !json.Valid([]byte(line)) {
			t.Fatalf("输出不是合法 JSON: %s", line)
		}
		out = append(out, []byte(line))
	}
	return out
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}
