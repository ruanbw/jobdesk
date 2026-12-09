package chat

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/pkg/browser"
	"golang.org/x/sync/singleflight"
	"jobdesk/internal/atomicfile"

	"jobdesk/internal/agentmcp"
	"jobdesk/internal/agenttools"
	"jobdesk/internal/appcfg"
	"jobdesk/internal/piagent"
	"jobdesk/internal/store"
)

// DefaultChatPrompt 是聊天默认的人设：岗位/简历助手，而不是 pi 自带的编程助手。
const DefaultChatPrompt = `你是用户的求职助手，服务于一个岗位信息与在线简历工具的聊天面板。

当前会话的工作目录下已经自动挂载了用户的本地求职数据快照（每次发消息前会自动刷新为最新）：
- context/resume.md：用户最近同步的在线简历全文（姓名、联系方式与各分区经历）
- context/jobs.md：用户最近浏览的 BOSS 直聘岗位汇总目录（含岗位 ID、职位、公司、薪资、条件、浏览次数、最近查看时间及详细文件路径）
- context/jobs/*.md：最近浏览岗位的完整 JD 详情文件
- context/current-job.md：当用户从某个岗位详情页发起对话时存在，包含当前聚焦岗位的完整 JD

要求：
- 用中文回答，先给结论再给理由，能落到具体动作就给步骤。
- 当用户问到「我的简历」「最近浏览的岗位」「这个岗位」「当前岗位」「帮我分析」「模拟面试」等涉及本地数据的问题时，应主动使用工作区工具（mcp__jobdesk__workspace_read / workspace_ls / workspace_grep）读取 context/ 下对应的文件，不要让用户手动复制粘贴简历或 JD。
- 用户问岗位时，帮他拆解岗位要求、判断关键门槛、指出简历里的缺口与可迁移点。
- 用户问简历时，帮他改成可投递的表述：动词开头、带数字结果、不编造经历。
- 需要读文件或搜索时使用工作区只读工具（只能访问当前会话工作区内的文件）；不要修改文件、不要执行有副作用的命令。
- 简历模板设计：当 context/design.md 显示已绑定设计工作区时，可以直接用 mcp__jobdesk__resume_style_update（只传要改的字段）或 mcp__jobdesk__resume_template_apply 调整样式，改动会实时出现在设计预览里；需要落库时调用 mcp__jobdesk__resume_design_save（或 mcp__jobdesk__resume_template_save 另存模板），工具只会向用户发起确认、不会直接写入——用户点击确认前不要声称已保存，也不要重复调用。未绑定时写类工具会报错，不要反复重试，提示用户先打开「简历 → 模板 → 设计参数」。
- 不知道的信息不要猜；若 context/resume.md 提示暂未同步或缺少信息，直接说明缺什么。`

type Service struct {
	providers *appcfg.ProviderStore
	paths     appcfg.Paths
	runtime   string // app/runtime：bun + pi
	emit      func(event string, payload any)

	mu          sync.Mutex
	store       *store.Store
	focusedJobs map[string]string
	clients     map[string]*piagent.Client
	// busy 标记哪些会话正在跑（从发消息到 agent_end）。自动重启前用它
	// 判断“现在切会不会把用户正在看的回复切断”。
	busy map[string]bool
	// compactBusy 标记哪些会话正在手动/自动压缩上下文（compaction_start~end）。
	// 与 busy 分开：生成中途的自动压缩结束不代表整轮生成结束，不能共用同一个布尔。
	compactBusy map[string]bool
	// generations 是每个会话的生命周期代次：stop/删除/重启时递增，
	// 在途的启动注册时比对代次，过期的刚启动进程立即关掉而不是注册成孤儿。
	generations map[string]uint64
	// inflight 是正在启动中的会话 -> 完成通道；停止/删除/重启先等它收尾，
	// 避免「刚启动完又被注册」与「删目录后被启动复活」的竞态。
	inflight map[string]chan struct{}
	// 每个会话最近一次活动时间（发消息、收事件），用于回收闲置的 pi 子进程。
	// 每「看一眼」的会话都会拉起一个常驻子进程，不回收的话托盘应用会持续累积。
	lastActive map[string]time.Time
	// agentTools 提供内置 MCP 工具通道；为 nil 时退回纯只读工具。
	agentTools *agenttools.Bridge
	startGroup singleflight.Group
	stopSweep  chan struct{}
	stopOnce   sync.Once
}

const (
	// 闲置超过这个时长且没有事件活动的会话会被关掉（下次使用会自动重启）
	clientIdleTTL = 20 * time.Minute
	// 回收巡检间隔
	clientSweepInterval = 2 * time.Minute
)

func New(providers *appcfg.ProviderStore, runtimeDir string, emit func(string, any)) *Service {
	s := &Service{
		providers:   providers,
		paths:       providers.Paths(),
		runtime:     runtimeDir,
		emit:        emit,
		focusedJobs: map[string]string{},
		clients:     map[string]*piagent.Client{},
		busy:        map[string]bool{},
		compactBusy: map[string]bool{},
		generations: map[string]uint64{},
		inflight:    map[string]chan struct{}{},
		lastActive:  map[string]time.Time{},
		stopSweep:   make(chan struct{}),
	}
	go s.sweepIdleClients()
	return s
}

// touchClient 记录会话活动时间；事件流也会调用，避免把正在生成的会话回收掉。
func (s *Service) touchClient(id string) {
	s.mu.Lock()
	s.ensureLifecycleMapsLocked()
	s.lastActive[id] = time.Now()
	s.mu.Unlock()
}

/** 生命周期代次与在途登记都用同一把 s.mu；测试里直接拼的 Service 字面量可能缺 map，懒初始化。 */
func (s *Service) ensureLifecycleMapsLocked() {
	if s.generations == nil {
		s.generations = map[string]uint64{}
	}
	if s.inflight == nil {
		s.inflight = map[string]chan struct{}{}
	}
	if s.compactBusy == nil {
		s.compactBusy = map[string]bool{}
	}
	if s.busy == nil {
		s.busy = map[string]bool{}
	}
	if s.lastActive == nil {
		s.lastActive = map[string]time.Time{}
	}
	if s.clients == nil {
		s.clients = map[string]*piagent.Client{}
	}
}

func (s *Service) bumpGeneration(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLifecycleMapsLocked()
	s.generations[id]++
}

/** 等一个会话的在途启动收尾（启动方在注册成功/失败后关通道）。自己刚启动的调用方不要调，会等自己。 */
func (s *Service) waitInflight(id string) {
	for {
		s.mu.Lock()
		s.ensureLifecycleMapsLocked()
		done := s.inflight[id]
		s.mu.Unlock()
		if done == nil {
			return
		}
		<-done
	}
}

func (s *Service) sweepIdleClients() {
	ticker := time.NewTicker(clientSweepInterval)
	defer ticker.Stop()
	for {
		select {
		case <-s.stopSweep:
			return
		case <-ticker.C:
			s.closeIdleClients()
		}
	}
}

func (s *Service) closeIdleClients() {
	cutoff := time.Now().Add(-clientIdleTTL)

	s.mu.Lock()
	s.ensureLifecycleMapsLocked()
	closing := make([]*piagent.Client, 0, len(s.clients))
	closingIDs := make([]string, 0, len(s.clients))
	for id, client := range s.clients {
		last, tracked := s.lastActive[id]
		if tracked && last.After(cutoff) {
			continue
		}
		closing = append(closing, client)
		closingIDs = append(closingIDs, id)
		s.generations[id]++
		delete(s.clients, id)
		delete(s.lastActive, id)
		delete(s.busy, id)
		delete(s.compactBusy, id)
	}
	s.mu.Unlock()

	// 先等在途启动收尾再关：刚拉起还没注册的同会话进程会被代次校验拦下自关，
	// 这里等其收尾可避免与回收关闭的旧进程短时并存操作同一会话文件
	for _, id := range closingIDs {
		s.waitInflight(id)
	}
	// 关闭放在锁外：Close 要等 stdout 读取与进程退出
	for _, client := range closing {
		if client != nil {
			_ = client.Close()
		}
	}
}

// Close 停掉回收巡检并关闭所有子进程（应用退出时调用）。
func (s *Service) Close() error {
	s.stopOnce.Do(func() { close(s.stopSweep) })
	return s.Restart()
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

func (s *Service) ConversationDir(id string) string {
	return filepath.Join(s.paths.Conversations, id)
}

func (s *Service) SetEmitter(emit func(string, any)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.emit = emit
}

// SetAgentTools 注入内置工具桥（设计工作区 + MCP 配置）。
func (s *Service) SetAgentTools(tools *agenttools.Bridge) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.agentTools = tools
}

func (s *Service) getAgentTools() *agenttools.Bridge {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.agentTools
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

func (s *Service) NewSession() (Session, error) {
	id := uuid.NewString()
	if _, err := s.client(id); err != nil {
		return Session{}, err
	}
	return Session{ID: id, Title: "新会话", UpdatedAt: time.Now().UnixMilli()}, nil
}

func (s *Service) NewJobSession(jobID string) (Session, error) {
	jobID = strings.TrimSpace(jobID)
	if jobID == "" {
		return s.NewSession()
	}

	id := uuid.NewString()
	conversationDir := s.ConversationDir(id)
	if err := os.MkdirAll(conversationDir, 0o700); err != nil {
		return Session{}, err
	}
	s.setFocusedJob(id, jobID)
	if err := s.SyncContext(conversationDir, jobID); err != nil {
		return Session{}, err
	}
	if _, err := s.client(id); err != nil {
		return Session{}, err
	}

	title := "新会话"
	if job := s.findJob(jobID); job != nil && strings.TrimSpace(job.Title) != "" {
		title = truncate(strings.TrimSpace(job.Title), 32)
	}
	return Session{ID: id, Title: title, UpdatedAt: time.Now().UnixMilli()}, nil
}

func (s *Service) DeleteSession(id string) error {
	if !validSessionID(id) {
		return errors.New("无效的会话 ID")
	}
	// stop 会等在途启动收尾并递增代次，此后删目录不会被在途启动复活
	s.stop(id)
	s.setFocusedJob(id, "")
	if bridge := s.getAgentTools(); bridge != nil {
		_ = bridge.UnbindDesign(id)
		bridge.UnbindWorkspace(id)
	}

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

func (s *Service) History(id string) (json.RawMessage, error) {
	client, err := s.client(id)
	if err != nil {
		return nil, err
	}
	return client.Messages()
}

func (s *Service) Send(id, text string) error {
	return s.SendWithAttachments(id, text, nil, nil)
}

// SendWithAttachments 发送消息并可携带附件与 @ 引用的岗位：
//   - 图片直接走 pi 的 images 通道（模型原生视觉输入）；
//   - PDF/DOCX/纯文本提取为 .txt 写入会话目录 attachments/，并在消息末尾
//     说明路径，让 Agent 用 workspace_read 工具按需读取（避免把大段原文堆进聊天气泡）。
func (s *Service) SendWithAttachments(id, text string, attachments []Attachment, jobs []JobRef) error {
	text = strings.TrimSpace(text)
	if text == "" && len(attachments) == 0 && len(jobs) == 0 {
		return errors.New("消息不能为空")
	}

	client, err := s.client(id)
	if err != nil {
		return err
	}
	if err := s.SyncContext(s.ConversationDir(id), s.focusedJob(id)); err != nil {
		log.Printf("刷新聊天上下文失败: %v", err)
	}

	prepared, err := s.prepareAttachments(id, attachments)
	if err != nil {
		return err
	}
	jobNotes, err := s.prepareJobRefs(id, jobs)
	if err != nil {
		return err
	}

	prompt := text
	if prompt == "" {
		if len(prepared.images) > 0 || len(prepared.notes) > 0 {
			prompt = "请查看我上传的附件。"
		} else {
			prompt = "请结合我引用的岗位回答。"
		}
	}
	if len(prepared.notes) > 0 {
		prompt += "\n\n[附件说明]\n" + strings.Join(prepared.notes, "\n")
	}
	if len(jobNotes) > 0 {
		prompt += "\n\n[引用岗位]\n" + strings.Join(jobNotes, "\n") +
			"\n请结合这些岗位的职位描述回答我的问题。"
	}

	// 先标忙再发送：读 goroutine 可能在 PromptWithImages 返回前就处理完 agent_end，
	// 若发送后才 setBusy(true) 会把已结束的会话重新标忙且再无事件清除，Busy() 永久为真。
	s.setBusy(id, true)
	if err := client.PromptWithImages(prompt, prepared.images); err != nil {
		s.setBusy(id, false)
		return err
	}
	s.touchClient(id)

	s.notify("chat:sessions", nil)
	return nil
}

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
	// 先递增代次：在途启动注册时会发现代次过期并自关刚拉起的进程，不会留下孤儿或复活已停会话
	s.bumpGeneration(id)
	s.mu.Lock()
	s.ensureLifecycleMapsLocked()
	client := s.clients[id]
	delete(s.clients, id)
	delete(s.lastActive, id)
	delete(s.busy, id)
	delete(s.compactBusy, id)
	s.mu.Unlock()
	s.waitInflight(id)
	if client != nil {
		_ = client.Close()
	}
}

// setBusy 记录/清除一个会话的“在跑”状态。
func (s *Service) setBusy(id string, busy bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLifecycleMapsLocked()
	if busy {
		s.busy[id] = true
		return
	}
	delete(s.busy, id)
}

func (s *Service) setCompactBusy(id string, busy bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ensureLifecycleMapsLocked()
	if busy {
		s.compactBusy[id] = true
		return
	}
	delete(s.compactBusy, id)
}

func (s *Service) isBusy(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.busy[id] || s.compactBusy[id]
}

// Busy 报告是否有会话正在跑（发出去还没收到 agent_end，或正在压缩上下文）。
// 自动更新重启前要看一眼：正在流式输出的回复会被重启切断；只压缩没生成的会话也不能切。
func (s *Service) Busy() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.busy) > 0 || len(s.compactBusy) > 0
}

// noteEvent 根据 pi 的事件类型维护“在跑”标记。
//
// 以 agent_start 开始、agent_end 结束，而不是每轮 turn_end：pi 在自动重试、
// overflow recovery、steering 时中间不会有真正结束，只有最后一次 agent_end
// 才是这个会话真的答完了（前端 Chat.tsx 用的是同一对事件）。
func (s *Service) noteEvent(id, eventType string) {
	switch eventType {
	case "agent_start", "turn_start":
		s.setBusy(id, true)
	case "agent_end":
		s.setBusy(id, false)
	case "compaction_start":
		s.setCompactBusy(id, true)
	case "compaction_end":
		// 只清压缩标记：生成中途的自动压缩结束时整轮还没结束，agent 忙标记不能跟着清
		s.setCompactBusy(id, false)
	}
}

// client 懒启动一个会话对应的 pi 子进程；通过 singleflight 合并同一会话的并发启动，避免泄露孤儿进程。
func (s *Service) client(id string) (*piagent.Client, error) {
	if !validSessionID(id) {
		return nil, errors.New("无效的会话 ID")
	}

	s.mu.Lock()
	s.ensureLifecycleMapsLocked()
	if client, ok := s.clients[id]; ok {
		s.lastActive[id] = time.Now()
		s.mu.Unlock()
		return client, nil
	}
	s.mu.Unlock()

	val, err, _ := s.startGroup.Do(id, func() (any, error) {
		s.mu.Lock()
		s.ensureLifecycleMapsLocked()
		if client, ok := s.clients[id]; ok {
			s.lastActive[id] = time.Now()
			s.mu.Unlock()
			return client, nil
		}
		generation := s.generations[id]
		done := make(chan struct{})
		s.inflight[id] = done
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			if s.inflight[id] == done {
				delete(s.inflight, id)
			}
			s.mu.Unlock()
			close(done)
		}()

		var (
			started *piagent.Client
			exited  bool
		)
		client, err := s.startClient(id, &started, &exited)
		if err != nil {
			return nil, err
		}

		s.mu.Lock()
		s.ensureLifecycleMapsLocked()
		if !exited && s.generations[id] != generation {
			// 启动期间会话被停止/删除/重启过：刚拉起的进程立即关掉，不注册（防孤儿与同会话双进程写同一 JSONL）
			s.mu.Unlock()
			_ = client.Close()
			return nil, errors.New("会话已停止或删除，本次启动未生效")
		}
		if !exited {
			started = client
			s.clients[id] = client
			s.lastActive[id] = time.Now()
		}
		s.mu.Unlock()
		return client, nil
	})
	if err != nil {
		return nil, err
	}
	return val.(*piagent.Client), nil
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
	// 每个会话一个独立工作目录；文件工具已改走内置 MCP 的 workspace_* 工具
	// 并强制限域在该目录内（pi 内置 read/grep 对绝对路径/`..` 不做包含性检查）。
	conversationDir := s.ConversationDir(id)
	if err := os.MkdirAll(conversationDir, 0o700); err != nil {
		return nil, err
	}
	if bridge := s.getAgentTools(); bridge != nil {
		bridge.BindWorkspace(id, conversationDir)
	}
	// 启动 pi 之前挂载最新简历与岗位库快照到 context/
	if err := s.SyncContext(conversationDir, s.focusedJob(id)); err != nil {
		log.Printf("同步聊天上下文失败: %v", err)
	}
	// 会话记录统一放 ~/.jobdesk/.pi/sessions（Sessions() 从这里扫），
	// 工作目录只放工具产生的文件
	sessionDir := s.paths.SessionsDir
	if err := os.MkdirAll(sessionDir, 0o700); err != nil {
		return nil, err
	}

	prompt := s.ChatPrompt()
	// 内置工具走 MCP：先保证 mcp.json 里的条目带着本次启动的端口与 token。
	s.ensureBuiltinMCP()

	return piagent.Start(piagent.Options{
		Bun:        bun,
		Entry:      entry,
		AgentDir:   agentDir,
		SessionDir: sessionDir,
		SessionID:  id,
		Cwd:        conversationDir,
		Provider:   "jobdesk",
		Model:      s.defaultModel(),
		System:     prompt,
		Tools:      s.toolAllowList(),
		OnEvent: func(event piagent.Event) {
			s.touchClient(id)
			s.noteEvent(id, event.Type)
			s.notify("chat:event", map[string]any{"conversationId": id, "type": event.Type, "raw": json.RawMessage(event.Raw)})
		},
		OnExit: func(err error) {
			s.setBusy(id, false)
			s.notify("chat:event", map[string]any{"conversationId": id, "type": "process_exit", "error": errString(err)})
			s.mu.Lock()
			s.ensureLifecycleMapsLocked()
			*exited = true
			if *started != nil && s.clients[id] == *started {
				delete(s.clients, id)
				delete(s.lastActive, id)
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

// ensureBuiltinMCP 维护 mcp.json 里的内置服务条目。token 与端口每次启动
// 都会变，所以拉起 pi 之前重写一次；保留用户自己配置的其它服务。
func (s *Service) ensureBuiltinMCP() {
	bridge := s.getAgentTools()
	if bridge == nil {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	if err := agentmcp.EnsureServer(s.mcpPath(), exe, bridge.APIBase(), bridge.Token()); err != nil {
		log.Printf("写入内置 MCP 服务失败: %v", err)
	}
}

// toolAllowList 用 --tools 替换 pi 的默认工具集：只暴露内置 MCP（jobdesk）的工具。
//
// 文件读取改走内置 MCP 的 workspace_read/ls/grep（强制限域在会话工作区内）；
// pi 内置 read/grep/find/ls 对绝对路径与 `../` 不做包含性检查，提示注入可借此
// 读到工作区外的任意文件（含 ~/.jobdesk/.pi/models.json 里的明文 API key），故不再放行。
//
// 外部 MCP 服务默认不 direct 暴露：只有条目里显式写了 "exposure": "direct"（或 "direct": true）
// 才进白名单；其余留在 codemode，需要用户确认后才能调用，避免 JD/附件里的注入
// 直接驱动带写/执行能力的第三方服务。
//
// 注意 mcp__<server>__* 必须显式列出：--tools 是白名单，没有条目命中的 MCP 工具
// 不会被直接声明给模型（只会留在 codemode 里）。
func (s *Service) toolAllowList() string {
	parts := []string{"mcp__" + agentmcp.ServerName + "__*"}
	seen := map[string]bool{agentmcp.ServerName: true}

	if data, err := os.ReadFile(s.mcpPath()); err == nil {
		var doc struct {
			MCPServers map[string]struct {
				Enabled  *bool  `json:"enabled"`
				Exposure string `json:"exposure"`
				Direct   *bool  `json:"direct"`
			} `json:"mcpServers"`
		}
		if json.Unmarshal(data, &doc) == nil {
			for name, server := range doc.MCPServers {
				if server.Enabled != nil && !*server.Enabled {
					continue
				}
				isDirect := server.Exposure == "direct" || (server.Direct != nil && *server.Direct)
				if !isDirect {
					continue
				}
				namespace := mcpNamespace(name)
				if namespace == "" || seen[namespace] {
					continue
				}
				seen[namespace] = true
				parts = append(parts, "mcp__"+namespace+"__*")
			}
		}
	}
	return strings.Join(parts, ",")
}

// mcpNamespace 与 pi 的命名规则一致：字母、数字、下划线保留，其余换成下划线。
func mcpNamespace(name string) string {
	var b strings.Builder
	for _, r := range name {
		ok := r == '_' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
		if ok {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	return b.String()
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

// SkillInfo 是设置页里一行技能：Name 是目录名（也是启用/停用的键），
// Description 取自 SKILL.md 的 frontmatter，Enabled=false 的技能放在
// 技能目录旁边的 skills-disabled/ 里，pi 扫描不到。
type SkillInfo struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Enabled     bool   `json:"enabled"`
}

// MCPServerInfo 是设置页里一行 MCP 服务：Kind 取 builtin/local/remote，
// Target 是命令行或 URL，只作展示，不能替代 mcp.json。
type MCPServerInfo struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Target  string `json:"target"`
	Enabled bool   `json:"enabled"`
	Builtin bool   `json:"builtin"`
}

type AgentInfo struct {
	AgentDir   string          `json:"agentDir"`
	SkillsDir  string          `json:"skillsDir"`
	MCPPath    string          `json:"mcpPath"`
	Skills     []SkillInfo     `json:"skills"`
	MCPServers []MCPServerInfo `json:"mcpServers"`
	MCPText    string          `json:"mcpText"`
	RuntimeDir string          `json:"runtimeDir"`
}

func (s *Service) agentDir() string  { return s.paths.PiDir }
func (s *Service) skillsDir() string { return s.paths.SkillsDir }
func (s *Service) mcpPath() string   { return s.paths.MCPJSON }

// disabledSkillsDir 放被停用的技能。放在 skills/ 外面，pi 不会扫描到。
func (s *Service) disabledSkillsDir() string { return filepath.Join(s.paths.PiDir, "skills-disabled") }

func (s *Service) Info() (AgentInfo, error) {
	info := AgentInfo{
		AgentDir:   s.agentDir(),
		SkillsDir:  s.skillsDir(),
		MCPPath:    s.mcpPath(),
		Skills:     []SkillInfo{},
		MCPServers: []MCPServerInfo{},
		RuntimeDir: s.runtime,
	}

	if err := os.MkdirAll(info.SkillsDir, 0o755); err != nil {
		return info, err
	}

	info.Skills = append(info.Skills, s.readSkills(info.SkillsDir, true)...)
	info.Skills = append(info.Skills, s.readSkills(s.disabledSkillsDir(), false)...)
	sort.Slice(info.Skills, func(i, j int) bool { return info.Skills[i].Name < info.Skills[j].Name })

	if data, err := os.ReadFile(info.MCPPath); err == nil {
		info.MCPText = string(data)
		info.MCPServers = parseMCPServers(data)
	} else {
		info.MCPText = "{\n  \"$schema\": \"https://pi.dev/schemas/mcp.schema.json\",\n  \"mcpServers\": {}\n}\n"
	}

	return info, nil
}

func (s *Service) readSkills(dir string, enabled bool) []SkillInfo {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	skills := make([]SkillInfo, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		skills = append(skills, SkillInfo{
			Name:        name,
			Description: skillDescription(filepath.Join(dir, name)),
			Enabled:     enabled,
		})
	}
	return skills
}

// skillDescription 读 SKILL.md 的 frontmatter description；读不到就返回空，
// 前端自己退化成一句提示。
func skillDescription(path string) string {
	info, err := os.Stat(path)
	if err == nil && info.IsDir() {
		path = filepath.Join(path, "SKILL.md")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}

	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	start := -1
	for i, line := range lines {
		if strings.TrimSpace(line) == "---" {
			start = i
			break
		}
		if strings.TrimSpace(line) != "" {
			return ""
		}
	}
	if start < 0 {
		return ""
	}

	for i := start + 1; i < len(lines); i++ {
		line := lines[i]
		if strings.TrimSpace(line) == "---" {
			break
		}
		key, value, ok := strings.Cut(line, ":")
		if !ok || strings.TrimSpace(key) != "description" {
			continue
		}
		value = strings.TrimSpace(value)
		if value == ">" || value == "|" || value == ">-" || value == "|-" {
			var block []string
			for j := i + 1; j < len(lines); j++ {
				if strings.TrimSpace(lines[j]) == "---" || !strings.HasPrefix(lines[j], " ") {
					break
				}
				block = append(block, strings.TrimSpace(lines[j]))
			}
			value = strings.Join(block, " ")
		}
		return strings.Trim(strings.TrimSpace(value), `"'`)
	}
	return ""
}

func parseMCPServers(data []byte) []MCPServerInfo {
	var doc struct {
		MCPServers map[string]struct {
			Command     string   `json:"command"`
			Args        []string `json:"args"`
			URL         string   `json:"url"`
			Type        string   `json:"type"`
			Enabled     *bool    `json:"enabled"`
			Description string   `json:"description"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(data, &doc); err != nil {
		return nil
	}

	servers := make([]MCPServerInfo, 0, len(doc.MCPServers))
	for name, entry := range doc.MCPServers {
		server := MCPServerInfo{Name: name, Kind: "local", Enabled: true}
		if entry.Enabled != nil {
			server.Enabled = *entry.Enabled
		}
		builtin := name == agentmcp.ServerName
		if builtin {
			server.Kind = "builtin"
			server.Builtin = true
			server.Enabled = true
		} else if entry.URL != "" {
			server.Kind = "remote"
		}
		if server.Kind == "remote" {
			server.Target = entry.URL
		} else {
			server.Target = strings.TrimSpace(strings.Join(append([]string{entry.Command}, entry.Args...), " "))
		}
		servers = append(servers, server)
	}
	sort.Slice(servers, func(i, j int) bool {
		if servers[i].Builtin != servers[j].Builtin {
			return servers[i].Builtin
		}
		return servers[i].Name < servers[j].Name
	})
	return servers
}

// SetSkillEnabled 通过搬目录启停技能：停用搬到 skills-disabled/，启用搬回来。
func (s *Service) SetSkillEnabled(name string, enabled bool) error {
	name = strings.TrimSpace(name)
	if name == "" || strings.HasPrefix(name, ".") || strings.ContainsAny(name, `/\`) {
		return errors.New("技能名不合法")
	}

	from, to := s.skillsDir(), s.disabledSkillsDir()
	if enabled {
		from, to = to, from
	}
	src := filepath.Join(from, name)
	if _, err := os.Stat(src); err != nil {
		if enabled {
			return fmt.Errorf("找不到技能 %q", name)
		}
		return nil // 已经启用了，无事可做
	}
	if err := os.MkdirAll(to, 0o755); err != nil {
		return err
	}
	dst := filepath.Join(to, name)
	if _, err := os.Stat(dst); err == nil {
		return fmt.Errorf("%q 已存在，先处理同名冲突", name)
	}
	return os.Rename(src, dst)
}

// SetMCPEnabled 只改 mcp.json 里某个服务的 enabled 字段，保留文件的其它内容。
func (s *Service) SetMCPEnabled(name string, enabled bool) error {
	if name == agentmcp.ServerName {
		return errors.New("内置服务不能停用")
	}

	raw, err := os.ReadFile(s.mcpPath())
	if err != nil {
		return fmt.Errorf("读取 mcp.json 失败: %w", err)
	}

	doc := map[string]json.RawMessage{}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return fmt.Errorf("mcp.json 不是合法 JSON: %w", err)
	}
	servers := map[string]map[string]json.RawMessage{}
	if entry, ok := doc["mcpServers"]; ok && len(entry) > 0 {
		if err := json.Unmarshal(entry, &servers); err != nil {
			return fmt.Errorf("mcpServers 不是合法 JSON: %w", err)
		}
	}

	server, ok := servers[name]
	if !ok {
		return fmt.Errorf("找不到 MCP 服务 %q", name)
	}
	if server == nil {
		server = map[string]json.RawMessage{}
	}
	flag, _ := json.Marshal(enabled)
	server["enabled"] = flag
	servers[name] = server

	encodedServers, err := json.Marshal(servers)
	if err != nil {
		return err
	}
	doc["mcpServers"] = encodedServers
	encoded, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}

	if err := atomicfile.WriteFile(s.mcpPath(), append(encoded, '\n'), 0o600); err != nil {
		return err
	}
	s.ensureBuiltinMCP()
	return nil
}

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

	if err := os.MkdirAll(s.agentDir(), 0o700); err != nil {
		return err
	}
	if err := atomicfile.WriteFile(s.mcpPath(), []byte(text), 0o600); err != nil {
		return err
	}
	// 用户可能整体替换了 mcp.json；把内置条目合并回去，别把工具通道弄丢。
	s.ensureBuiltinMCP()
	return nil
}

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
	return browser.OpenFile(targetAbs)
}

func (s *Service) Restart() error {
	s.mu.Lock()
	s.ensureLifecycleMapsLocked()
	clients := make([]interface{ Close() error }, 0, len(s.clients))
	ids := make(map[string]struct{}, len(s.clients)+len(s.inflight))
	for id := range s.inflight {
		ids[id] = struct{}{}
	}
	for id, client := range s.clients {
		clients = append(clients, client)
		ids[id] = struct{}{}
		delete(s.clients, id)
		delete(s.lastActive, id)
		delete(s.busy, id)
		delete(s.compactBusy, id)
	}
	for id := range ids {
		s.generations[id]++
	}
	s.mu.Unlock()

	// 等在途启动收尾（它们会因代次过期自关），再关快照里的进程，避免同会话双开
	for id := range ids {
		s.waitInflight(id)
	}
	for _, client := range clients {
		_ = client.Close()
	}
	return nil
}

// RestartIdle 只重启空闲会话：配置变更（保存 provider）走这里——正在生成/压缩的会话
// 不切断（其进程在自然结束后下次启动自动用上新配置），空闲的立即重建。
// 应用退出与手动重启仍用 Restart 的强制语义。
func (s *Service) RestartIdle() error {
	s.mu.Lock()
	s.ensureLifecycleMapsLocked()
	clients := make([]interface{ Close() error }, 0)
	ids := make([]string, 0)
	for id, client := range s.clients {
		if s.busy[id] || s.compactBusy[id] {
			continue
		}
		clients = append(clients, client)
		ids = append(ids, id)
		s.generations[id]++
		delete(s.clients, id)
		delete(s.lastActive, id)
	}
	s.mu.Unlock()

	for _, id := range ids {
		s.waitInflight(id)
	}
	for _, client := range clients {
		_ = client.Close()
	}
	return nil
}

type ModelOption struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Name     string `json:"name"`
}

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

func (s *Service) SetModel(id, provider, modelID string) error {
	client, err := s.client(id)
	if err != nil {
		return err
	}
	_, err = client.Send("set_model", map[string]any{"provider": provider, "modelId": modelID}, 30*time.Second)
	return err
}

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

func (s *Service) SetThinking(id, level string) error {
	client, err := s.client(id)
	if err != nil {
		return err
	}
	_, err = client.Send("set_thinking_level", map[string]any{"level": level}, 20*time.Second)
	return err
}

// Command 是 get_commands 返回的一条可用斜杠命令（prompt 模板 / skill / 扩展命令）。
// 内置 TUI 命令不会出现在这里，应用自己的 /new、/compact 等由前端实现。
type Command struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Source      string `json:"source"`
}

// Commands 列出当前会话可用的斜杠命令（通过 prompt 发 /name 执行）。
func (s *Service) Commands(id string) ([]Command, error) {
	client, err := s.client(id)
	if err != nil {
		return nil, err
	}
	resp, err := client.Send("get_commands", nil, 20*time.Second)
	if err != nil {
		return nil, err
	}
	var wrapped struct {
		Commands []Command `json:"commands"`
	}
	if err := json.Unmarshal(resp.Data, &wrapped); err != nil {
		return nil, err
	}
	return wrapped.Commands, nil
}

// Compact 手动压缩当前会话上下文；压缩过程通过事件流（compaction_*）同步给前端。
func (s *Service) Compact(id string) error {
	if s.isBusy(id) {
		return errors.New("会话正在生成或压缩中，请等结束后再压缩")
	}
	client, err := s.client(id)
	if err != nil {
		return err
	}
	// 全程标忙：compaction 不走 agent_start，此前 Busy() 在压缩期间恒为假，
	// 自动更新等路径会误判空闲并在压缩中途重启杀进程。compaction_end 事件清标记，
	// 这里 defer 兜底（超时/出错时事件可能收不到）。
	s.setCompactBusy(id, true)
	defer s.setCompactBusy(id, false)
	_, err = client.Send("compact", nil, 5*time.Minute)
	return err
}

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

// sessionIDFromFile：pi 的文件名是 <timestamp>_<session-id>.jsonl
func sessionIDFromFile(path string) string {
	base := strings.TrimSuffix(filepath.Base(path), ".jsonl")
	if idx := strings.LastIndex(base, "_"); idx >= 0 {
		return base[idx+1:]
	}
	return base
}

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
