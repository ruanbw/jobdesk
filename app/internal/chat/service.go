package chat

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"bossapp/internal/appcfg"
	"bossapp/internal/piagent"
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
	providers *appcfg.ProviderStore
	paths     appcfg.Paths
	runtime   string // app/runtime：bun + pi
	emit      func(event string, payload any)

	mu       sync.Mutex
	clients  map[string]*piagent.Client
	starting map[string]*startCall
}

type startCall struct {
	done   chan struct{}
	client *piagent.Client
	err    error
}

func New(providers *appcfg.ProviderStore, runtimeDir string, emit func(string, any)) *Service {
	return &Service{
		providers: providers,
		paths:     providers.Paths(),
		runtime:   runtimeDir,
		emit:      emit,
		clients:   map[string]*piagent.Client{},
		starting:  map[string]*startCall{},
	}
}

func validSessionID(id string) bool {
	if id == "" || len(id) > 128 {
		return false
	}
	for _, r := range id {
		ok := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_'
		if !ok {
			return false
		}
	}
	return true
}

// ConversationDir 是某个会话的工作目录：~/.boss/conversations/<id>
func (s *Service) ConversationDir(id string) string {
	return filepath.Join(s.paths.Conversations, id)
}

// SetEmitter 由宿主在 app 创建后注入（Wails 事件推送）。
func (s *Service) SetEmitter(emit func(string, any)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.emit = emit
}

func (s *Service) notify(event string, payload any) {
	s.mu.Lock()
	emit := s.emit
	s.mu.Unlock()
	if emit != nil {
		emit(event, payload)
	}
}

// Session 是 pi 自己的一份会话记录（我们不再另存一份）。
type Session struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	UpdatedAt int64  `json:"updatedAt"`
	Messages  int    `json:"messages"`
}

// Sessions 扫 ~/.boss/.pi/sessions 下的 JSONL，标题取第一条用户消息。
func (s *Service) Sessions() ([]Session, error) {
	root := s.paths.SessionsDir
	sessions := make([]Session, 0, 16)

	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return nil
		}
		if info.IsDir() || !strings.HasSuffix(path, ".jsonl") {
			return nil
		}
		session := Session{ID: sessionIDFromFile(path), UpdatedAt: info.ModTime().UnixMilli()}
		session.Title, session.Messages = readSessionSummary(path)
		if session.ID == "" {
			return nil
		}
		sessions = append(sessions, session)
		return nil
	})
	if err != nil {
		return nil, err
	}

	sort.Slice(sessions, func(i, j int) bool { return sessions[i].UpdatedAt > sessions[j].UpdatedAt })
	return sessions, nil
}

// NewSession 建一个新会话：目录定下来后交给 pi 自己写会话文件。
func (s *Service) NewSession() (Session, error) {
	id := randomID()
	if _, err := s.client(id); err != nil {
		return Session{}, err
	}
	return Session{ID: id, Title: "新会话", UpdatedAt: time.Now().UnixMilli()}, nil
}

// DeleteSession 删掉 pi 的会话文件与它的工作目录。
func (s *Service) DeleteSession(id string) error {
	if !validSessionID(id) {
		return errors.New("无效的会话 ID")
	}
	s.stop(id)

	_ = filepath.Walk(s.paths.SessionsDir, func(path string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		if sessionIDFromFile(path) == id {
			_ = os.Remove(path)
		}
		return nil
	})
	return os.RemoveAll(s.ConversationDir(id))
}

// RenameSession 目前只用于把标题写进 UI；标题本身来自会话文件内容。
func (s *Service) RenameSession(string, string) error { return nil }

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

	s.notify("chat:sessions", nil)
	return nil
}

// Stop 中断当前这一轮（保留会话）。
func (s *Service) Stop(id string) error {
	s.mu.Lock()
	client := s.clients[id]
	s.mu.Unlock()
	if client == nil {
		return nil
	}
	_, err := client.Send("abort", nil, 10*time.Second)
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

// client 懒启动一个会话对应的 pi 子进程；同一会话并发调用合并为一次启动，避免泄露孤儿进程。
func (s *Service) client(id string) (*piagent.Client, error) {
	if !validSessionID(id) {
		return nil, errors.New("无效的会话 ID")
	}

	s.mu.Lock()
	if client, ok := s.clients[id]; ok {
		s.mu.Unlock()
		return client, nil
	}
	if call, ok := s.starting[id]; ok {
		s.mu.Unlock()
		<-call.done
		return call.client, call.err
	}
	call := &startCall{done: make(chan struct{})}
	s.starting[id] = call
	s.mu.Unlock()

	var (
		started *piagent.Client
		exited  bool
	)
	client, err := s.startClient(id, &started, &exited)

	s.mu.Lock()
	delete(s.starting, id)
	if err == nil && !exited {
		started = client
		s.clients[id] = client
	}
	call.client = client
	call.err = err
	close(call.done)
	s.mu.Unlock()
	return client, err
}

func (s *Service) startClient(id string, started **piagent.Client, exited *bool) (*piagent.Client, error) {
	if list, err := s.providers.ListProviders(); err == nil {
		if err := s.providers.WriteModels(list); err != nil {
			return nil, err
		}
	}

	bun, entry := piagent.RuntimePaths(s.runtime)
	agentDir := s.paths.PiDir
	if err := piagent.EnsureAgentDir(agentDir); err != nil {
		return nil, err
	}
	// 每个会话一个独立工作目录，agent 只能在这里看到文件
	conversationDir := s.ConversationDir(id)
	if err := os.MkdirAll(conversationDir, 0o755); err != nil {
		return nil, err
	}
	// 会话记录统一放 ~/.boss/.pi/sessions（Sessions() 从这里扫），
	// 工作目录只放工具产生的文件
	sessionDir := s.paths.SessionsDir
	if err := os.MkdirAll(sessionDir, 0o755); err != nil {
		return nil, err
	}

	prompt := s.ChatPrompt()

	return piagent.Start(piagent.Options{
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
			s.notify("chat:event", map[string]any{"conversationId": id, "type": event.Type, "raw": json.RawMessage(event.Raw)})
		},
		OnExit: func(err error) {
			s.notify("chat:event", map[string]any{"conversationId": id, "type": "process_exit", "error": errString(err)})
			s.mu.Lock()
			*exited = true
			if *started != nil && s.clients[id] == *started {
				delete(s.clients, id)
			}
			s.mu.Unlock()
		},
	})
}

func (s *Service) defaultModel() string {
	if provider, ok := s.providers.DefaultModel(); ok {
		return provider.DefaultModel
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

func (s *Service) agentDir() string  { return s.paths.PiDir }
func (s *Service) skillsDir() string { return s.paths.SkillsDir }
func (s *Service) mcpPath() string   { return s.paths.MCPJSON }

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

// OpenDir 在 Finder 里打开目录（macOS）；仅允许打开 ~/.boss 下已存在的目录。
func (s *Service) OpenDir(path string) error {
	if strings.TrimSpace(path) == "" {
		return errors.New("路径为空")
	}
	rootAbs, err := filepath.Abs(s.paths.Root)
	if err != nil {
		return err
	}
	targetAbs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(rootAbs, targetAbs)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return errors.New("只允许打开应用配置目录内的路径")
	}
	info, err := os.Stat(targetAbs)
	if err != nil || !info.IsDir() {
		return errors.New("目标目录不存在")
	}
	cmd := exec.Command("open", targetAbs)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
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

// ChatPrompt 读当前聊天系统提示词（未自定义时是默认求职助手）。
func (s *Service) ChatPrompt() string {
	if prompt := s.providers.LoadSettings().ChatPrompt; strings.TrimSpace(prompt) != "" {
		return prompt
	}
	return DefaultChatPrompt
}

// SaveChatPrompt 保存自定义提示词；下次启动 pi 进程生效（Restart 后）。
func (s *Service) SaveChatPrompt(text string) error {
	settings := s.providers.LoadSettings()
	settings.ChatPrompt = strings.TrimSpace(text)
	return s.providers.SaveSettings(settings)
}

func randomID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(buf)
}

// sessionIDFromFile：pi 的文件名是 <timestamp>_<session-id>.jsonl
func sessionIDFromFile(path string) string {
	base := strings.TrimSuffix(filepath.Base(path), ".jsonl")
	if idx := strings.LastIndex(base, "_"); idx >= 0 {
		return base[idx+1:]
	}
	return base
}

// readSessionSummary 从 JSONL 里取第一条用户消息当标题，并统计消息条数。
func readSessionSummary(path string) (string, int) {
	file, err := os.Open(path)
	if err != nil {
		return "新会话", 0
	}
	defer file.Close()

	title := ""
	count := 0
	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 0, 64*1024), 4<<20)

	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var entry struct {
			Type    string `json:"type"`
			Message struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal(line, &entry) != nil || entry.Type != "message" {
			continue
		}
		if entry.Message.Role == "" {
			continue
		}
		count++
		if title == "" && entry.Message.Role == "user" {
			title = notifyText(entry.Message.Content)
		}
	}
	if title == "" {
		title = "新会话"
	}
	return truncate(title, 32), count
}

// notifyText 把 content（字符串或 parts 数组）压成一行文本。
func notifyText(raw json.RawMessage) string {
	var text string
	if json.Unmarshal(raw, &text) == nil {
		return strings.TrimSpace(text)
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		var builder strings.Builder
		for _, part := range parts {
			if part.Type == "text" {
				builder.WriteString(part.Text)
			}
		}
		return strings.TrimSpace(builder.String())
	}
	return ""
}
