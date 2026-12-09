package chat

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"jobdesk/internal/appcfg"
	"jobdesk/internal/piagent"
)

// fakeRuntime 造一个只认协议、不干真活的运行时目录（bun + pi/dist/bundle/cli.js），
// 让 Service 的会话/上下文/模型协商逻辑可以在没有真 pi 的机器上被验证。
func fakeRuntime(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("fake bun 用 sh 脚本，Windows 不支持")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	bun, entry := piagent.RuntimePaths(root)
	if err := os.MkdirAll(filepath.Dir(entry), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(entry, []byte("// fake pi cli\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	script := fmt.Sprintf("#!/bin/sh\nPIAGENT_HOME=%q PIAGENT_FAKE=1 exec %q -test.run=TestFakePiAgentHelper\n", root, exe)
	if err := os.WriteFile(bun, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return root
}

// TestFakePiAgentHelper 只在被 fake bun 调起时运行。
func TestFakePiAgentHelper(t *testing.T) {
	if os.Getenv("PIAGENT_FAKE") != "1" {
		t.Skip("fake bun 入口，只有作为子进程被拉起时才生效")
	}

	enc := json.NewEncoder(os.Stdout)
	respond := func(id string, data any) {
		_ = enc.Encode(map[string]any{"type": "response", "id": id, "success": true, "data": data})
	}

	// 第一次问模型列表给扁平数组，第二次给 {models:[...]}：两个分支都得能解析
	modelCalls := 0

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 0, 64*1024), 4<<20)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var req struct {
			ID      string `json:"id"`
			Type    string `json:"type"`
			Message string `json:"message"`
		}
		if err := json.Unmarshal(line, &req); err != nil {
			continue
		}

		switch req.Type {
		case "prompt":
			_ = enc.Encode(map[string]any{"type": "message_delta", "text": req.Message})
			respond(req.ID, map[string]any{"accepted": true})
		case "get_messages":
			respond(req.ID, map[string]any{"messages": []any{
				map[string]any{"role": "user", "text": req.Message},
			}})
		case "get_available_models":
			modelCalls++
			if modelCalls == 1 {
				respond(req.ID, []map[string]any{{"provider": "jobdesk", "id": "m1", "name": "模型一"}})
				continue
			}
			respond(req.ID, map[string]any{"models": []map[string]any{{"provider": "jobdesk", "id": "m2", "name": "模型二"}}})
		case "get_available_thinking_levels":
			respond(req.ID, []string{"off", "high"})
		case "get_state":
			respond(req.ID, map[string]any{"thinkingLevel": "high", "model": map[string]any{"provider": "jobdesk", "id": "m1"}})
		default:
			respond(req.ID, map[string]any{"ok": true, "type": req.Type})
		}
	}
}

type eventLog struct {
	mu     sync.Mutex
	events []struct {
		Name    string
		Payload any
	}
}

func (l *eventLog) emit(name string, payload any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.events = append(l.events, struct {
		Name    string
		Payload any
	}{name, payload})
}

func (l *eventLog) names() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]string, 0, len(l.events))
	for _, e := range l.events {
		out = append(out, e.Name)
	}
	return out
}

func (l *eventLog) count(name string) int {
	n := 0
	for _, got := range l.names() {
		if got == name {
			n++
		}
	}
	return n
}

type testFixture struct {
	service *Service
	log     *eventLog
	paths   appcfg.Paths
}

func newFakeService(t *testing.T) *testFixture {
	t.Helper()
	root := t.TempDir()
	piDir := filepath.Join(root, ".pi")
	paths := appcfg.Paths{
		Root:          root,
		Providers:     filepath.Join(root, "providers.json"),
		Settings:      filepath.Join(root, "settings.json"),
		PiDir:         piDir,
		ModelsJSON:    filepath.Join(piDir, "models.json"),
		MCPJSON:       filepath.Join(piDir, "mcp.json"),
		SkillsDir:     filepath.Join(piDir, "skills"),
		SessionsDir:   filepath.Join(piDir, "sessions"),
		Conversations: filepath.Join(root, "conversations"),
	}
	for _, dir := range []string{piDir, paths.SkillsDir, paths.SessionsDir, paths.Conversations} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	log := &eventLog{}
	service := New(appcfg.NewProviderStore(paths), fakeRuntime(t), log.emit)
	t.Cleanup(func() { _ = service.Close() })
	return &testFixture{service: service, log: log, paths: paths}
}

func TestNewSessionStartsClientAndSendNotifies(t *testing.T) {
	fx := newFakeService(t)

	session, err := fx.service.NewSession()
	if err != nil {
		t.Fatalf("NewSession: %v", err)
	}
	if !validSessionID(session.ID) {
		t.Fatalf("会话 ID 不合法: %q", session.ID)
	}

	fx.service.mu.Lock()
	_, tracked := fx.service.clients[session.ID]
	fx.service.mu.Unlock()
	if !tracked {
		t.Fatal("新会话应当拉起并登记一个 pi 子进程")
	}

	if err := fx.service.Send(session.ID, "  你好  "); err != nil {
		t.Fatalf("Send: %v", err)
	}
	if fx.log.count("chat:sessions") == 0 {
		t.Fatalf("Send 后应通知前端刷新会话列表，事件 = %v", fx.log.names())
	}

	history, err := fx.service.History(session.ID)
	if err != nil {
		t.Fatalf("History: %v", err)
	}
	if !bytes.Contains(history, []byte("messages")) {
		t.Fatalf("history = %s", history)
	}
}

func TestSendRejectsEmptyText(t *testing.T) {
	fx := newFakeService(t)
	session, err := fx.service.NewSession()
	if err != nil {
		t.Fatal(err)
	}
	if err := fx.service.Send(session.ID, " \n\t "); err == nil || !strings.Contains(err.Error(), "消息不能为空") {
		t.Fatalf("空消息应当被拒，得到 %v", err)
	}
}

func TestInvalidSessionIDRejected(t *testing.T) {
	fx := newFakeService(t)
	for _, id := range []string{"", "bad id", "../escape", strings.Repeat("x", 129)} {
		if _, err := fx.service.History(id); err == nil {
			t.Errorf("History(%q) 应当报错", id)
		}
		if err := fx.service.DeleteSession(id); err == nil {
			t.Errorf("DeleteSession(%q) 应当报错", id)
		}
		if err := fx.service.Send(id, "hi"); err == nil {
			t.Errorf("Send(%q) 应当报错", id)
		}
	}
}

func TestSessionsSummarisesJSONL(t *testing.T) {
	fx := newFakeService(t)

	longTitle := strings.Repeat("很长的标题", 10)
	write := func(name string, ageing time.Duration, lines ...string) {
		t.Helper()
		path := filepath.Join(fx.paths.SessionsDir, name)
		if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		stamp := time.Now().Add(ageing)
		if err := os.Chtimes(path, stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}

	write("1700000000000_older.jsonl", -time.Hour,
		`{"type":"message","message":{"role":"user","content":"第一个问题"}}`,
		`{"type":"message","message":{"role":"assistant","content":"回答"}}`,
		`{"type":"tool"}`,
	)
	write("1700000000001_newer.jsonl", -time.Minute,
		fmt.Sprintf(`{"type":"message","message":{"role":"user","content":%q}}`, longTitle),
		`{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"分段"},{"type":"text","text":"回复"}]}}`,
	)
	write("ignore.txt", 0, "not a session")

	sessions, err := fx.service.Sessions()
	if err != nil {
		t.Fatalf("Sessions: %v", err)
	}
	if len(sessions) != 2 {
		t.Fatalf("应只收 .jsonl，得到 %d 条: %+v", len(sessions), sessions)
	}
	if sessions[0].ID != "newer" {
		t.Fatalf("应按更新时间倒序，第一条 ID = %q", sessions[0].ID)
	}
	if sessions[0].Messages != 2 {
		t.Fatalf("newer 的消息数 = %d", sessions[0].Messages)
	}
	if runes := []rune(strings.TrimSuffix(sessions[0].Title, "…")); len(runes) > 32 {
		t.Fatalf("标题应当截断到 32 字，得到 %d 字: %q", len(runes), sessions[0].Title)
	}
	if !strings.HasSuffix(sessions[0].Title, "…") {
		t.Fatalf("超长标题应当以省略号结尾: %q", sessions[0].Title)
	}
	if sessions[1].ID != "older" || sessions[1].Title != "第一个问题" || sessions[1].Messages != 2 {
		t.Fatalf("older = %+v", sessions[1])
	}
}

func TestSessionSummaryFallbacks(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "1_empty.jsonl")
	if err := os.WriteFile(path, []byte(`{"type":"tool"}`+"\n"+`{"type":"message","message":{"role":""}}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if title, count := readSessionSummary(path); title != "新会话" || count != 0 {
		t.Fatalf("无有效消息时 = (%q, %d)", title, count)
	}
	if title, count := readSessionSummary(filepath.Join(dir, "missing.jsonl")); title != "新会话" || count != 0 {
		t.Fatalf("文件不存在时 = (%q, %d)", title, count)
	}

	if got := sessionIDFromFile("/tmp/12345_abc-def.jsonl"); got != "abc-def" {
		t.Fatalf("sessionIDFromFile = %q", got)
	}
	if got := sessionIDFromFile("/tmp/nounderscore.jsonl"); got != "nounderscore" {
		t.Fatalf("sessionIDFromFile = %q", got)
	}

	if got := notifyText(json.RawMessage(`[{"type":"tool","text":"x"},{"type":"text","text":"正文"}]`)); got != "正文" {
		t.Fatalf("notifyText 分段 = %q", got)
	}
	if got := notifyText(json.RawMessage(`42`)); got != "" {
		t.Fatalf("notifyText 非法结构 = %q", got)
	}
}

func TestDeleteSessionRemovesFileAndDirectory(t *testing.T) {
	fx := newFakeService(t)
	session, err := fx.service.NewSession()
	if err != nil {
		t.Fatal(err)
	}

	sessionFile := filepath.Join(fx.paths.SessionsDir, "1700000000000_"+session.ID+".jsonl")
	if err := os.WriteFile(sessionFile, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	conversationDir := fx.service.ConversationDir(session.ID)
	if err := os.MkdirAll(conversationDir, 0o755); err != nil {
		t.Fatal(err)
	}

	if err := fx.service.DeleteSession(session.ID); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	if _, err := os.Stat(sessionFile); !os.IsNotExist(err) {
		t.Fatalf("会话文件应当被删掉: %v", err)
	}
	if _, err := os.Stat(conversationDir); !os.IsNotExist(err) {
		t.Fatalf("会话目录应当被删掉: %v", err)
	}
	fx.service.mu.Lock()
	_, tracked := fx.service.clients[session.ID]
	fx.service.mu.Unlock()
	if tracked {
		t.Fatal("删除会话后子进程应当被回收")
	}
}

func TestRenameSessionAndStop(t *testing.T) {
	fx := newFakeService(t)
	if err := fx.service.RenameSession("any", "title"); err != nil {
		t.Fatalf("RenameSession 应当是无副作用的空实现，得到 %v", err)
	}
	if err := fx.service.Stop("no-such-session"); err != nil {
		t.Fatalf("没有子进程时 Stop 应当返回 nil，得到 %v", err)
	}

	session, err := fx.service.NewSession()
	if err != nil {
		t.Fatal(err)
	}
	if err := fx.service.Stop(session.ID); err != nil {
		t.Fatalf("Stop: %v", err)
	}
}

func TestModelsThinkingAndModelSwitching(t *testing.T) {
	fx := newFakeService(t)
	session, err := fx.service.NewSession()
	if err != nil {
		t.Fatal(err)
	}

	// 第一次是扁平数组，第二次是 {models:[...]}，两个分支都要能解析
	for i, wantID := range []string{"m1", "m2"} {
		models, err := fx.service.Models(session.ID)
		if err != nil {
			t.Fatalf("Models 第 %d 次: %v", i+1, err)
		}
		if len(models) != 1 || models[0].ID != wantID {
			t.Fatalf("Models 第 %d 次 = %+v", i+1, models)
		}
	}

	if err := fx.service.SetModel(session.ID, "jobdesk", "m2"); err != nil {
		t.Fatalf("SetModel: %v", err)
	}

	levels, current, model, err := fx.service.Thinking(session.ID)
	if err != nil {
		t.Fatalf("Thinking: %v", err)
	}
	if len(levels) != 2 || levels[1] != "high" {
		t.Fatalf("levels = %v", levels)
	}
	if current != "high" || model != "jobdesk/m1" {
		t.Fatalf("current = %q, model = %q", current, model)
	}

	if err := fx.service.SetThinking(session.ID, "off"); err != nil {
		t.Fatalf("SetThinking: %v", err)
	}
}

func TestChatPromptDefaultAndCustom(t *testing.T) {
	fx := newFakeService(t)
	if got := fx.service.ChatPrompt(); got != DefaultChatPrompt {
		t.Fatalf("默认提示词不对: %q", got)
	}

	if err := fx.service.SaveChatPrompt("  自定义人设  "); err != nil {
		t.Fatalf("SaveChatPrompt: %v", err)
	}
	if got := fx.service.ChatPrompt(); got != "自定义人设" {
		t.Fatalf("自定义提示词应当去掉首尾空白，得到 %q", got)
	}

	if err := fx.service.SaveChatPrompt("   "); err != nil {
		t.Fatalf("SaveChatPrompt: %v", err)
	}
	if got := fx.service.ChatPrompt(); got != DefaultChatPrompt {
		t.Fatalf("清空后应回落到默认提示词，得到 %q", got)
	}
}

func TestInfoAndSaveMCP(t *testing.T) {
	fx := newFakeService(t)
	if err := os.MkdirAll(filepath.Join(fx.paths.SkillsDir, "review"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(fx.paths.SkillsDir, ".hidden"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	info, err := fx.service.Info()
	if err != nil {
		t.Fatalf("Info: %v", err)
	}
	if len(info.Skills) != 1 || info.Skills[0].Name != "review" || !info.Skills[0].Enabled {
		t.Fatalf("Skills = %v（点开头的应被跳过）", info.Skills)
	}
	if !strings.Contains(info.MCPText, "mcpServers") {
		t.Fatalf("没有 mcp.json 时应给默认模板，得到 %q", info.MCPText)
	}
	if info.RuntimeDir == "" || info.AgentDir != fx.paths.PiDir {
		t.Fatalf("Info 路径 = %+v", info)
	}

	if err := fx.service.SaveMCP("  "); err != nil {
		t.Fatalf("空文本应落成默认配置: %v", err)
	}
	if err := fx.service.SaveMCP("{not json"); err == nil || !strings.Contains(err.Error(), "JSON") {
		t.Fatalf("非法 JSON 应当被拒，得到 %v", err)
	}
	if err := fx.service.SaveMCP(`{"mcpServers":{"bad name":{}}}`); err == nil || !strings.Contains(err.Error(), "非法字符") {
		t.Fatalf("非法服务名应当被拒，得到 %v", err)
	}

	want := `{"mcpServers":{"good-name_1":{}}}`
	if err := fx.service.SaveMCP(want); err != nil {
		t.Fatalf("SaveMCP: %v", err)
	}
	raw, err := os.ReadFile(fx.paths.MCPJSON)
	if err != nil || string(raw) != want {
		t.Fatalf("mcp.json = %q (err=%v)", raw, err)
	}
}

func TestOpenDirRejectsOutsideRoot(t *testing.T) {
	fx := newFakeService(t)
	if err := fx.service.OpenDir(""); err == nil {
		t.Fatal("空路径应当被拒")
	}
	if err := fx.service.OpenDir("/tmp"); err == nil || !strings.Contains(err.Error(), "配置目录") {
		t.Fatalf("配置目录外的路径应当被拒，得到 %v", err)
	}
	if err := fx.service.OpenDir(filepath.Join(fx.paths.Root, "missing")); err == nil || !strings.Contains(err.Error(), "不存在") {
		t.Fatalf("不存在的目录应当被拒，得到 %v", err)
	}
}

func TestRestartAndIdleSweepCloseClients(t *testing.T) {
	fx := newFakeService(t)
	first, err := fx.service.NewSession()
	if err != nil {
		t.Fatal(err)
	}
	if err := fx.service.Restart(); err != nil {
		t.Fatalf("Restart: %v", err)
	}
	fx.service.mu.Lock()
	left := len(fx.service.clients)
	fx.service.mu.Unlock()
	if left != 0 {
		t.Fatalf("Restart 后不应残留子进程，剩 %d 个", left)
	}

	// Restart 之后仍然可以继续用（懒启动），并验证闲置回收
	if err := fx.service.Send(first.ID, "重启之后再问一句"); err != nil {
		t.Fatalf("Restart 后 Send: %v", err)
	}

	fx.service.mu.Lock()
	fx.service.lastActive[first.ID] = time.Now().Add(-2 * clientIdleTTL)
	fx.service.mu.Unlock()
	fx.service.closeIdleClients()

	fx.service.mu.Lock()
	_, tracked := fx.service.clients[first.ID]
	_, active := fx.service.lastActive[first.ID]
	fx.service.mu.Unlock()
	if tracked || active {
		t.Fatalf("闲置会话应当被回收（tracked=%v active=%v）", tracked, active)
	}
}

// RestartIdle（配置变更路径）只关空闲会话：正在生成的会话不被切断，
// 空闲会话立即重建（下次使用自动拉起）。强制 Restart 仍关全部（退出/手动重启语义）。
func TestRestartIdleSkipsBusySessions(t *testing.T) {
	fx := newFakeService(t)
	busySession, err := fx.service.NewSession()
	if err != nil {
		t.Fatal(err)
	}
	idleSession, err := fx.service.NewSession()
	if err != nil {
		t.Fatal(err)
	}
	fx.service.setBusy(busySession.ID, true)

	if err := fx.service.RestartIdle(); err != nil {
		t.Fatalf("RestartIdle: %v", err)
	}

	fx.service.mu.Lock()
	_, busyAlive := fx.service.clients[busySession.ID]
	_, idleAlive := fx.service.clients[idleSession.ID]
	fx.service.mu.Unlock()
	if !busyAlive {
		t.Fatal("正在生成的会话不应被 RestartIdle 关闭")
	}
	if idleAlive {
		t.Fatal("空闲会话应被 RestartIdle 关闭")
	}
}

func TestNewJobSessionWithoutStore(t *testing.T) {
	fx := newFakeService(t)

	if _, err := fx.service.NewJobSession("   "); err != nil {
		t.Fatalf("空 jobID 应退化成普通会话: %v", err)
	}

	session, err := fx.service.NewJobSession("job-1")
	if err != nil {
		t.Fatalf("NewJobSession: %v", err)
	}
	if session.Title != "新会话" {
		t.Fatalf("没有本地岗位库时标题应为「新会话」，得到 %q", session.Title)
	}
	if got := fx.service.focusedJob(session.ID); got != "job-1" {
		t.Fatalf("聚焦岗位 = %q", got)
	}
	if _, err := os.Stat(fx.service.ConversationDir(session.ID)); err != nil {
		t.Fatalf("会话目录应当建好: %v", err)
	}

	fx.service.SetEmitter(nil)
	fx.service.notify("chat:noop", nil) // 没有 emitter 时不应 panic
	if err := fx.service.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
}
