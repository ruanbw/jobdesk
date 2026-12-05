package chat

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"bossapp/internal/piagent"
	"bossapp/internal/store"
)

// DefaultChatPrompt 是聊天默认的人设：岗位/简历助手，而不是 pi 自带的编程助手。
const DefaultChatPrompt = `你是用户的求职助手，服务于一个岗位信息与在线简历工具的聊天面板。

要求：
- 用中文回答，先给结论再给理由，能落到具体动作就给步骤。
- 用户问岗位时，帮他拆解岗位要求、判断关键门槛、指出简历里的缺口与可迁移点。
- 用户问简历时，帮他改成可投递的表述：动词开头、带数字结果、不编造经历。
- 需要读文件或搜索时可以使用只读工具；不要修改文件、不要执行有副作用的命令。
- 不知道的信息不要猜，直接说明缺什么。`

// Service 管聊天会话与它们背后的 pi 子进程。
// emit 由宿主注入（Wails 里推到前端事件；测试里收集）。
type Service struct {
	store     *store.Store
	runtime   string // app/runtime：bun + pi
	dataDir   string // app 数据目录（pi-agent 配置：models.json / skills / mcp.json）
	workspace string // 聊天工作区：~/.boss
	emit      func(event string, payload any)

	mu      sync.Mutex
	clients map[string]*piagent.Client
}

func New(st *store.Store, runtimeDir, dataDir, workspace string, emit func(string, any)) *Service {
	return &Service{
		store:     st,
		runtime:   runtimeDir,
		dataDir:   dataDir,
		workspace: workspace,
		emit:      emit,
		clients:   map[string]*piagent.Client{},
	}
}

// ConversationDir 是某个会话的工作目录：~/.boss/conversations/<id>
func (s *Service) ConversationDir(id string) string {
	return filepath.Join(s.workspace, "conversations", id)
}

// SetEmitter 由宿主在 app 创建后注入（Wails 事件推送）。
func (s *Service) SetEmitter(emit func(string, any)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.emit = emit
}

func (s *Service) Conversations() ([]store.Conversation, error) { return s.store.ListConversations() }

func (s *Service) CreateConversation(title string) (store.Conversation, error) {
	if strings.TrimSpace(title) == "" {
		title = "新会话"
	}
	return s.store.CreateConversation(title, s.defaultModel())
}

func (s *Service) DeleteConversation(id string) error {
	s.stop(id)
	return s.store.DeleteConversation(id)
}

func (s *Service) RenameConversation(id, title string) error {
	return s.store.RenameConversation(id, title)
}

// History 从 pi 的会话文件里取回完整消息。
func (s *Service) History(id string) (json.RawMessage, error) {
	client, err := s.client(id)
	if err != nil {
		return nil, err
	}
	return client.Messages()
}

// Send 发一条用户消息，内容通过事件流回来。
func (s *Service) Send(id, text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("消息不能为空")
	}

	client, err := s.client(id)
	if err != nil {
		return err
	}
	if err := client.Prompt(text); err != nil {
		return err
	}

	if conversations, err := s.store.ListConversations(); err == nil {
		for _, conversation := range conversations {
			if conversation.ID == id && (conversation.Title == "" || conversation.Title == "新会话") {
				_ = s.store.RenameConversation(id, truncate(text, 24))
				s.emit("chat:conversations", nil)
				break
			}
		}
	}
	return s.store.TouchConversation(id)
}

// Stop 中断当前这一轮（保留会话）。
func (s *Service) Stop(id string) error {
	s.mu.Lock()
	client := s.clients[id]
	s.mu.Unlock()
	if client == nil {
		return nil
	}
	_, err := client.Send("abort", nil, 10_000_000_000)
	return err
}

func (s *Service) stop(id string) {
	s.mu.Lock()
	client := s.clients[id]
	delete(s.clients, id)
	s.mu.Unlock()
	if client != nil {
		_ = client.Close()
	}
}

// client 懒启动一个会话对应的 pi 子进程。
func (s *Service) client(id string) (*piagent.Client, error) {
	s.mu.Lock()
	if client, ok := s.clients[id]; ok {
		s.mu.Unlock()
		return client, nil
	}
	s.mu.Unlock()

	if err := s.writeModels(); err != nil {
		return nil, err
	}

	bun, entry := piagent.RuntimePaths(s.runtime)
	agentDir := filepath.Join(s.dataDir, "pi-agent")
	if err := piagent.EnsureAgentDir(agentDir); err != nil {
		return nil, err
	}
	sessionDir := filepath.Join(s.workspace, "sessions")
	if err := os.MkdirAll(sessionDir, 0o755); err != nil {
		return nil, err
	}
	// 每个会话一个独立工作目录，agent 只能在这里看到文件
	conversationDir := s.ConversationDir(id)
	if err := os.MkdirAll(conversationDir, 0o755); err != nil {
		return nil, err
	}

	prompt := s.store.Setting("chat.systemPrompt", DefaultChatPrompt)

	client, err := piagent.Start(piagent.Options{
		Bun:        bun,
		Entry:      entry,
		AgentDir:   agentDir,
		SessionDir: sessionDir,
		SessionID:  id,
		Cwd:        conversationDir,
		Provider:   "boss",
		Model:      s.defaultModel(),
		System:     prompt,
		Tools:      "read,grep,find,ls", // 只读白名单；web 类工具要等 MCP 配好再放开
		OnEvent: func(event piagent.Event) {
			s.emit("chat:event", map[string]any{"conversationId": id, "type": event.Type, "raw": json.RawMessage(event.Raw)})
		},
		OnExit: func(err error) {
			s.emit("chat:event", map[string]any{"conversationId": id, "type": "process_exit", "error": errString(err)})
			s.mu.Lock()
			delete(s.clients, id)
			s.mu.Unlock()
		},
	})
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	s.clients[id] = client
	s.mu.Unlock()
	return client, nil
}

// writeModels 把 app 里配置的平台写成 pi 的 models.json（隔离在 app 数据目录）。
func (s *Service) writeModels() error {
	providers, err := s.store.ListProviders()
	if err != nil {
		return err
	}
	var provider *store.Provider
	for i := range providers {
		if providers[i].DefaultModel != "" {
			provider = &providers[i]
			break
		}
	}
	if provider == nil {
		return errors.New("还没有可用的模型：先在「模型」页添加平台并选择默认模型")
	}

	models := provider.Models
	if len(models) == 0 {
		models = []string{provider.DefaultModel}
	}
	entries := make([]map[string]any, 0, len(models))
	for _, id := range models {
		entry := map[string]any{"id": id}
		// pi 只认得它内置目录里的模型能力；自定义 provider 要显式声明推理支持，
		// 否则推理档位只会有 off
		if looksReasoning(id) {
			entry["reasoning"] = true
		}
		entries = append(entries, entry)
	}

	config := map[string]any{
		"$schema": "https://pi.dev/schemas/models.schema.json",
		"providers": map[string]any{
			"boss": map[string]any{
				"baseUrl": provider.BaseURL,
				"api":     "openai-completions",
				// pi 的 models.json schema 要求 apiKey 非空；本地网关用占位符即可
				"apiKey": apiKeyOrPlaceholder(provider.APIKey),
				"models": entries,
			},
		},
	}

	dir := filepath.Join(s.dataDir, "pi-agent")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	encoded, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "models.json"), encoded, 0o600)
}

func (s *Service) defaultModel() string {
	providers, err := s.store.ListProviders()
	if err != nil {
		return ""
	}
	for i := range providers {
		if providers[i].DefaultModel != "" {
			return providers[i].DefaultModel
		}
	}
	return ""
}

func truncate(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return fmt.Sprint(err)
}

// ---- Agent 页：隔离目录 / skills / MCP 配置 ----
// AgentInfo 是「Agent」页要展示的东西：隔离目录、已装 skills、MCP 配置。
type AgentInfo struct {
	AgentDir   string   `json:"agentDir"`
	SkillsDir  string   `json:"skillsDir"`
	MCPPath    string   `json:"mcpPath"`
	Skills     []string `json:"skills"`
	MCPText    string   `json:"mcpText"`
	RuntimeDir string   `json:"runtimeDir"`
}

func (s *Service) agentDir() string  { return filepath.Join(s.dataDir, "pi-agent") }
func (s *Service) skillsDir() string { return filepath.Join(s.agentDir(), "skills") }
func (s *Service) mcpPath() string   { return filepath.Join(s.agentDir(), "mcp.json") }

// Info 汇总 Agent 相关状态。
func (s *Service) Info() (AgentInfo, error) {
	info := AgentInfo{
		AgentDir:   s.agentDir(),
		SkillsDir:  s.skillsDir(),
		MCPPath:    s.mcpPath(),
		Skills:     []string{},
		RuntimeDir: s.runtime,
	}

	if err := os.MkdirAll(info.SkillsDir, 0o755); err != nil {
		return info, err
	}

	entries, err := os.ReadDir(info.SkillsDir)
	if err == nil {
		for _, entry := range entries {
			name := entry.Name()
			if strings.HasPrefix(name, ".") {
				continue
			}
			info.Skills = append(info.Skills, name)
		}
		sort.Strings(info.Skills)
	}

	if data, err := os.ReadFile(info.MCPPath); err == nil {
		info.MCPText = string(data)
	} else {
		info.MCPText = "{\n  \"$schema\": \"https://pi.dev/schemas/mcp.schema.json\",\n  \"mcpServers\": {}\n}\n"
	}

	return info, nil
}

// SaveMCP 校验并写入 mcp.json；服务名只允许字母数字 _ -。
func (s *Service) SaveMCP(text string) error {
	if strings.TrimSpace(text) == "" {
		text = "{\"mcpServers\":{}}"
	}

	var config struct {
		MCPServers map[string]json.RawMessage `json:"mcpServers"`
	}
	if err := json.Unmarshal([]byte(text), &config); err != nil {
		return fmt.Errorf("JSON 格式不对: %w", err)
	}

	for name := range config.MCPServers {
		for _, r := range name {
			valid := r == '_' || r == '-' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
			if !valid {
				return fmt.Errorf("MCP 服务名 %q 含非法字符（只允许字母、数字、_、-）", name)
			}
		}
	}

	if err := os.MkdirAll(s.agentDir(), 0o755); err != nil {
		return err
	}
	return os.WriteFile(s.mcpPath(), []byte(text), 0o600)
}

// OpenDir 在 Finder 里打开目录（macOS）。
func (s *Service) OpenDir(path string) error {
	if path == "" {
		return errors.New("路径为空")
	}
	return exec.Command("open", path).Start()
}

// Restart 杀掉所有会话的 pi 进程，下次发消息按新配置重启。
func (s *Service) Restart() error {
	s.mu.Lock()
	clients := make([]interface{ Close() error }, 0, len(s.clients))
	for id, client := range s.clients {
		clients = append(clients, client)
		delete(s.clients, id)
	}
	s.mu.Unlock()

	for _, client := range clients {
		_ = client.Close()
	}
	return nil
}

// ModelOption 是 pi 返回的一个可选模型。
type ModelOption struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Name     string `json:"name"`
}

// Models 列出当前配置里可用的模型。
func (s *Service) Models(id string) ([]ModelOption, error) {
	client, err := s.client(id)
	if err != nil {
		return nil, err
	}
	resp, err := client.Send("get_available_models", nil, 20*time.Second)
	if err != nil {
		return nil, err
	}

	var direct []ModelOption
	if err := json.Unmarshal(resp.Data, &direct); err == nil && len(direct) > 0 {
		return direct, nil
	}
	var wrapped struct {
		Models []ModelOption `json:"models"`
	}
	if err := json.Unmarshal(resp.Data, &wrapped); err != nil {
		return nil, err
	}
	return wrapped.Models, nil
}

// SetModel 切换会话使用的模型。
func (s *Service) SetModel(id, provider, modelID string) error {
	client, err := s.client(id)
	if err != nil {
		return err
	}
	_, err = client.Send("set_model", map[string]any{"provider": provider, "modelId": modelID}, 30*time.Second)
	return err
}

// Thinking 返回当前模型支持的推理档位与当前档位，以及当前模型。
func (s *Service) Thinking(id string) (levels []string, current string, model string, err error) {
	client, err := s.client(id)
	if err != nil {
		return nil, "", "", err
	}

	resp, err := client.Send("get_available_thinking_levels", nil, 20*time.Second)
	if err != nil {
		return nil, "", "", err
	}
	var direct []string
	if json.Unmarshal(resp.Data, &direct) == nil {
		levels = direct
	} else {
		var wrapped struct {
			Levels []string `json:"levels"`
		}
		if json.Unmarshal(resp.Data, &wrapped) == nil {
			levels = wrapped.Levels
		}
	}

	stateResp, err := client.Send("get_state", nil, 20*time.Second)
	if err == nil {
		var state struct {
			ThinkingLevel string `json:"thinkingLevel"`
			Model         struct {
				Provider string `json:"provider"`
				ID       string `json:"id"`
			} `json:"model"`
		}
		if json.Unmarshal(stateResp.Data, &state) == nil {
			current = state.ThinkingLevel
			if state.Model.ID != "" {
				model = state.Model.Provider + "/" + state.Model.ID
			}
		}
	}
	return levels, current, model, nil
}

// SetThinking 设置推理强度。
func (s *Service) SetThinking(id, level string) error {
	client, err := s.client(id)
	if err != nil {
		return err
	}
	_, err = client.Send("set_thinking_level", map[string]any{"level": level}, 20*time.Second)
	return err
}

// apiKeyOrPlaceholder 给空 key 补占位符，满足 pi 的 schema 校验。
func apiKeyOrPlaceholder(key string) string {
	if strings.TrimSpace(key) == "" {
		return "local"
	}
	return key
}

// looksReasoning 按模型名猜是否支持推理档位（自定义 provider 没有能力元数据）
func looksReasoning(id string) bool {
	lower := strings.ToLower(id)
	for _, marker := range []string{"reason", "thinking", "-r1", "qwq", "o1", "o3", "o4", "deepseek-v4", "gpt-5"} {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	return false
}

// ChatPrompt 读当前聊天系统提示词（未自定义时是默认求职助手）。
func (s *Service) ChatPrompt() string {
	return s.store.Setting("chat.systemPrompt", DefaultChatPrompt)
}

// SaveChatPrompt 保存自定义提示词；下次启动 pi 进程生效（Restart 后）。
func (s *Service) SaveChatPrompt(text string) error {
	if strings.TrimSpace(text) == "" {
		return s.store.SetSetting("chat.systemPrompt", "")
	}
	return s.store.SetSetting("chat.systemPrompt", text)
}
