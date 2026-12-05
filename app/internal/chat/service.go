package chat

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"bossapp/internal/piagent"
	"bossapp/internal/store"
)

// Service 管聊天会话与它们背后的 pi 子进程。
// emit 由宿主注入（Wails 里推到前端事件；测试里收集）。
type Service struct {
	store   *store.Store
	runtime string // app/runtime：bun + pi
	dataDir string // app 数据目录
	emit    func(event string, payload any)

	mu      sync.Mutex
	clients map[string]*piagent.Client
}

func New(st *store.Store, runtimeDir, dataDir string, emit func(string, any)) *Service {
	return &Service{store: st, runtime: runtimeDir, dataDir: dataDir, emit: emit, clients: map[string]*piagent.Client{}}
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
	sessionDir := filepath.Join(s.dataDir, "pi-sessions")
	if err := os.MkdirAll(sessionDir, 0o755); err != nil {
		return nil, err
	}

	client, err := piagent.Start(piagent.Options{
		Bun:        bun,
		Entry:      entry,
		AgentDir:   agentDir,
		SessionDir: sessionDir,
		Cwd:        s.dataDir,
		Provider:   "boss",
		Model:      s.defaultModel(),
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
	entries := make([]map[string]string, 0, len(models))
	for _, id := range models {
		entries = append(entries, map[string]string{"id": id})
	}

	config := map[string]any{
		"$schema": "https://pi.dev/schemas/models.schema.json",
		"providers": map[string]any{
			"boss": map[string]any{
				"baseUrl": provider.BaseURL,
				"api":     "openai-completions",
				"apiKey":  provider.APIKey,
				"models":  entries,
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
