// Package agentmcp 把 JobDesk 的内置工具暴露成一个 MCP stdio server。
//
// 为什么用 MCP 而不是 pi 扩展：随应用打包的 pi 运行时只带 dist（没有 jiti /
// node_modules），加载 .ts / .js 扩展都会报 "Cannot find module 'jiti'"。
// 而 MCP 是 pi 的 builtin 扩展，开箱即用，应用也已经通过 mcp.json 管理外部
// MCP 服务，内置工具走同一条路最稳。
//
// 协议：JSON-RPC 2.0，newline-delimited（stdio transport），只实现工具相关
// 的 initialize / tools/list / tools/call，足够 pi 使用。
package agentmcp

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// 环境变量名：写进 mcp.json 的 env，MCP server 从这里读回调地址与 token。
const (
	EnvAPI   = "JOBDESK_AGENT_API"
	EnvToken = "JOBDESK_AGENT_TOKEN"
)

// ServerName 是 mcp.json 里的服务名，工具名会变成 mcp__jobdesk__<tool>。
const ServerName = "jobdesk"

const protocolFallback = "2024-11-05"

// Options 是 MCP server 的运行时配置。
type Options struct {
	APIBase string
	Token   string
	Version string
	// Root 工作区根目录（会话目录）；为空时用进程 cwd（pi 以会话目录为 cwd 拉起本进程）。
	Root string
}

// Serve 在标准输入输出上运行 MCP server，返回进程退出码。
func Serve(opts Options) int {
	return serve(opts, os.Stdin, os.Stdout)
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

func serve(opts Options, in io.Reader, out io.Writer) int {
	client := &http.Client{Timeout: 60 * time.Second}
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 0, 64*1024), 8<<20)

	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var req rpcRequest
		if err := json.Unmarshal(line, &req); err != nil {
			continue
		}
		// 通知（没有 id）不需要响应
		if len(req.ID) == 0 || string(req.ID) == "null" {
			continue
		}

		result, rpcErr := handle(client, opts, req)
		response := rpcResponse{JSONRPC: "2.0", ID: req.ID}
		if rpcErr != nil {
			response.Error = rpcErr
		} else {
			response.Result = result
		}
		payload, err := json.Marshal(response)
		if err != nil {
			continue
		}
		if _, err := out.Write(append(payload, '\n')); err != nil {
			return 1
		}
	}
	if err := scanner.Err(); err != nil {
		return 1
	}
	return 0
}

func handle(client *http.Client, opts Options, req rpcRequest) (any, *rpcError) {
	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		version := params.ProtocolVersion
		if version == "" {
			version = protocolFallback
		}
		return map[string]any{
			"protocolVersion": version,
			"capabilities": map[string]any{
				"tools": map[string]any{"listChanged": false},
			},
			"serverInfo": map[string]any{
				"name":    ServerName,
				"title":   "JobDesk 求职台",
				"version": fallback(opts.Version, "0.1.0"),
			},
		}, nil

	case "ping":
		return map[string]any{}, nil

	case "tools/list":
		return map[string]any{"tools": toolDefinitions()}, nil

	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			return nil, &rpcError{Code: -32602, Message: "invalid params: " + err.Error()}
		}
		if params.Name == "" {
			return nil, &rpcError{Code: -32602, Message: "missing tool name"}
		}
		var text string
		var isError bool
		if strings.HasPrefix(params.Name, "workspace_") {
			text, isError = callWorkspace(opts, params.Name, params.Arguments)
		} else {
			text, isError = callTool(client, opts, params.Name, params.Arguments)
		}
		return map[string]any{
			"content": []map[string]any{{"type": "text", "text": text}},
			"isError": isError,
		}, nil

	case "resources/list":
		return map[string]any{"resources": []any{}}, nil

	case "prompts/list":
		return map[string]any{"prompts": []any{}}, nil

	default:
		return nil, &rpcError{Code: -32601, Message: "method not found: " + req.Method}
	}
}

// callTool 把工具调用转发给运行中的应用（本机 HTTP + Bearer token）。
func callTool(client *http.Client, opts Options, name string, args json.RawMessage) (string, bool) {
	if opts.APIBase == "" || opts.Token == "" {
		return "JobDesk 工具通道未配置（缺少 JOBDESK_AGENT_API / JOBDESK_AGENT_TOKEN），无法操作设计稿。", true
	}
	if len(args) == 0 || string(args) == "null" {
		args = json.RawMessage("{}")
	}
	sessionDir := opts.Root
	if sessionDir == "" {
		wd, err := os.Getwd()
		if err != nil {
			// 取不到 cwd 时不能传空串冒充未知会话：桥接层对写工具是 fail-closed，空串会被拒，
			// 但先在这里明确报错，避免拿错误信息误导排障方向
			return "无法确定会话工作区目录，无法操作设计稿：" + err.Error(), true
		}
		sessionDir = wd
	}
	payload, err := json.Marshal(map[string]any{
		"tool":       name,
		"args":       args,
		"sessionDir": sessionDir,
	})
	if err != nil {
		return "参数序列化失败：" + err.Error(), true
	}

	request, err := http.NewRequest(http.MethodPost, opts.APIBase+"/api/agent/tool", bytes.NewReader(payload))
	if err != nil {
		return "请求构造失败：" + err.Error(), true
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+opts.Token)

	response, err := client.Do(request)
	if err != nil {
		return "连接 JobDesk 失败：" + err.Error(), true
	}
	defer response.Body.Close()

	var body struct {
		OK     bool            `json:"ok"`
		Result json.RawMessage `json:"result"`
		Error  string          `json:"error"`
	}
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		return fmt.Sprintf("JobDesk 返回无法解析（HTTP %d）：%v", response.StatusCode, err), true
	}
	if response.StatusCode != http.StatusOK || body.Error != "" {
		if body.Error == "" {
			return fmt.Sprintf("JobDesk 请求失败（HTTP %d）", response.StatusCode), true
		}
		return body.Error, true
	}
	if len(body.Result) == 0 {
		return "{}", false
	}
	return string(body.Result), false
}

func fallback(value, def string) string {
	if value == "" {
		return def
	}
	return value
}

// toolDefinitions 是暴露给模型的工具清单。inputSchema 用标准 JSON Schema。
func toolDefinitions() []map[string]any {
	color := map[string]any{"type": "string", "pattern": "^#[0-9a-fA-F]{6}$"}
	emptySchema := map[string]any{
		"type":                 "object",
		"properties":           map[string]any{},
		"additionalProperties": false,
	}
	styleSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"nameAlign":   map[string]any{"type": "string", "enum": []string{"left", "center"}},
			"nameSize":    map[string]any{"type": "number", "minimum": 18, "maximum": 24},
			"fontSize":    map[string]any{"type": "number", "minimum": 8.4, "maximum": 10.4},
			"lineHeight":  map[string]any{"type": "number", "minimum": 1.35, "maximum": 1.8},
			"heading":     map[string]any{"type": "string", "enum": []string{"plain", "rule", "accentRule", "boxed"}},
			"entryLayout": map[string]any{"type": "string", "enum": []string{"inline", "stacked"}},
			"entryAccent": map[string]any{"type": "string", "enum": []string{"none", "rule", "band"}},
			"tags":        map[string]any{"type": "string", "enum": []string{"inline", "comma"}},
			"bullet":      map[string]any{"type": "string", "enum": []string{"dot", "dash"}},
			"metaSep":     map[string]any{"type": "string", "enum": []string{"dot", "pipe"}},
			"sectionGap":  map[string]any{"type": "number", "minimum": 2.5, "maximum": 6.5},
			"marginX":     map[string]any{"type": "number", "minimum": 12, "maximum": 22},
			"marginY":     map[string]any{"type": "number", "minimum": 10, "maximum": 20},
			"textColor":   color,
			"mutedColor":  color,
			"accentColor": color,
		},
		"additionalProperties": false,
	}

	return []map[string]any{
		{
			"name":        "resume_style_get",
			"title":       "读取简历模板样式",
			"description": "读取当前设计工作区的简历模板样式（16 个参数）、内置模板与「我的模板」列表。调整前先调用它了解现状。",
			"inputSchema": emptySchema,
		},
		{
			"name":        "resume_style_update",
			"title":       "调整简历模板样式",
			"description": "修改简历模板样式的任意子集（只传要改的字段），改动会实时反映到设计预览。字段含 nameAlign、nameSize、fontSize、lineHeight、heading、entryLayout、entryAccent、tags、bullet、metaSep、sectionGap、marginX、marginY、textColor、mutedColor、accentColor。",
			"inputSchema": styleSchema,
		},
		{
			"name":        "resume_template_apply",
			"title":       "套用简历模板",
			"description": "把整套模板样式套用到当前设计草稿。templateId 用内置预设（如 preset:minimal、preset:classic、preset:teal、preset:compact、preset:editorial、preset:bar、preset:airy）或 resume_style_get 返回的「我的模板」ID。",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"templateId": map[string]any{"type": "string", "description": "preset:* 或用户模板 ID"},
				},
				"required":             []string{"templateId"},
				"additionalProperties": false,
			},
		},
		{
			"name":        "resume_design_save",
			"title":       "保存简历设计",
			"description": "把当前设计草稿写入当前选中的简历版本（只改外观，不动内容）。只有在用户明确要求保存时才调用。",
			"inputSchema": emptySchema,
		},
		{
			"name":        "workspace_read",
			"title":       "读取工作区文件",
			"description": "读取当前会话工作区内的文本文件（只能读 context/、attachments/ 等工作区内文件，越界路径会被拒绝）。path 可为相对工作区的路径或留空读不到时报错。",
			"inputSchema": map[string]any{
				"type":                 "object",
				"properties":           map[string]any{"path": map[string]any{"type": "string", "description": "工作区内相对路径，如 context/resume.md"}},
				"required":             []string{"path"},
				"additionalProperties": false,
			},
		},
		{
			"name":        "workspace_ls",
			"title":       "列出工作区目录",
			"description": "列出当前会话工作区内某目录的内容。path 留空时列工作区根目录。",
			"inputSchema": map[string]any{
				"type":                 "object",
				"properties":           map[string]any{"path": map[string]any{"type": "string"}},
				"additionalProperties": false,
			},
		},
		{
			"name":        "workspace_grep",
			"title":       "在工作区内搜索",
			"description": "在工作区文本文件中按正则搜索关键词，返回 文件:行号: 内容。path 可限定子目录，留空搜索整个工作区。",
			"inputSchema": map[string]any{
				"type":                 "object",
				"properties":           map[string]any{"pattern": map[string]any{"type": "string"}, "path": map[string]any{"type": "string"}},
				"required":             []string{"pattern"},
				"additionalProperties": false,
			},
		},
		{
			"name":        "resume_template_save",
			"title":       "存为我的模板",
			"description": "把当前设计草稿存成一套新的「我的模板」，之后可在模板画廊直接套用。",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"title": map[string]any{"type": "string", "description": "模板名称，例如「青线紧凑版」"},
				},
				"additionalProperties": false,
			},
		},
	}
}
