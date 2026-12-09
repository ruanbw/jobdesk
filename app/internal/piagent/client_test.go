package piagent

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// fakeBun 造一个「假的 bun」：它是当前测试二进制自己，靠环境变量认出身份，
// 这样不用依赖真 bun/pi 也能验证 RPC 协议、超时、退出与 stderr 尾巴。
func fakeBun(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("fake bun 用 sh 脚本，Windows 不支持")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	script := fmt.Sprintf("#!/bin/sh\nPIAGENT_FAKE=1 exec %q -test.run=TestFakeBunHelper\n", exe)
	path := filepath.Join(t.TempDir(), "bun")
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

// TestFakeBunHelper 只在被 fake bun 调起时运行；正常跑测试时直接跳过。
func TestFakeBunHelper(t *testing.T) {
	if os.Getenv("PIAGENT_FAKE") != "1" {
		t.Skip("fake bun 入口，只有作为子进程被拉起时才生效")
	}

	enc := json.NewEncoder(os.Stdout)
	respond := func(id string, data any) {
		_ = enc.Encode(map[string]any{"type": "response", "id": id, "success": true, "data": data})
	}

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
			if req.Message == "__silent__" {
				continue // 故意不回执：测有副作用命令的阶段二超时
			}
			// 先发事件再回执：验证事件与应答走的是两条不同的处理路径
			_ = enc.Encode(map[string]any{"type": "message_delta", "text": req.Message})
			respond(req.ID, map[string]any{"accepted": true})
		case "get_messages":
			respond(req.ID, map[string]any{"messages": []any{map[string]any{"role": "user", "text": req.ID}}})
		case "fail":
			_ = enc.Encode(map[string]any{"type": "response", "id": req.ID, "success": false, "error": "boom"})
		case "fail_silent":
			_ = enc.Encode(map[string]any{"type": "response", "id": req.ID, "success": false})
		case "stderr":
			fmt.Fprintln(os.Stderr, "fake stderr line")
			respond(req.ID, map[string]any{"ok": true})
		case "exit":
			// 不回执直接退出：模拟 pi 崩溃
			return
		case "silent":
			// 故意不回包，用来测超时
		default:
			respond(req.ID, map[string]any{"type": req.Type})
		}
	}
}

func startTestClient(t *testing.T, mutate func(*Options)) (*Client, func()) {
	t.Helper()
	opts := Options{
		Bun:        fakeBun(t),
		Entry:      "cli.js",
		AgentDir:   t.TempDir(),
		SessionDir: t.TempDir(),
		Provider:   "jobdesk",
		Model:      "test-model",
	}
	if mutate != nil {
		mutate(&opts)
	}
	client, err := Start(opts)
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	cleanup := func() { _ = client.Close() }
	t.Cleanup(cleanup)
	return client, cleanup
}

// EOF 时未以换行结尾的最后一行不能被丢弃（此前会静默吞掉最后一行事件/应答）。
func TestReadLineLimitedReturnsFinalLineAtEOF(t *testing.T) {
	br := bufio.NewReader(bytes.NewReader([]byte("first\nsecond-no-newline")))
	line, err := readLineLimited(br, 1<<20)
	if err != nil || string(line) != "first" {
		t.Fatalf("第一行 = %q, %v", line, err)
	}
	line, err = readLineLimited(br, 1<<20)
	if err != io.EOF || string(line) != "second-no-newline" {
		t.Fatalf("末行 = %q, %v", line, err)
	}
}

// stderr 超长行只截断入库、管道必须排空到 EOF（此前 Scanner 停扫后子进程写满管道楔死整会话）。
func TestReadStderrDrainsBeyondLongLine(t *testing.T) {
	longLine := strings.Repeat("x", 2<<20)
	payload := longLine + "\nafter-long-line\n"
	c := &Client{stderr: newRingBuffer(stderrTailLimit)}
	done := make(chan struct{})
	go func() {
		c.readStderr(strings.NewReader(payload))
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("readStderr 未排空到 EOF")
	}
	tail := c.stderr.Tail()
	if !strings.Contains(tail, "after-long-line") {
		t.Fatalf("长行之后的行应入库，tail 末尾: %q", tail[max(0, len(tail)-80):])
	}
}

func TestRingBufferKeepsLastLines(t *testing.T) {
	rb := newRingBuffer(stderrTailLimit)
	for i := 1; i <= stderrTailLimit+5; i++ {
		rb.add(fmt.Sprintf("line-%d", i))
	}
	tail := rb.Tail()
	if !strings.HasSuffix(tail, "\n") {
		t.Fatalf("尾巴应以换行结尾: %q", tail)
	}
	lines := strings.Split(strings.TrimSuffix(tail, "\n"), "\n")
	if len(lines) != stderrTailLimit {
		t.Fatalf("保留 %d 行，想要 %d", len(lines), stderrTailLimit)
	}
	if lines[0] != "line-6" || lines[len(lines)-1] != fmt.Sprintf("line-%d", stderrTailLimit+5) {
		t.Fatalf("首尾行不对: %q ... %q", lines[0], lines[len(lines)-1])
	}
	if strings.Contains(tail, "line-1\n") {
		t.Fatalf("最早的 5 行应被挤出: %q", tail)
	}

	if got := newRingBuffer(4).Tail(); got != "" {
		t.Fatalf("空缓冲 Tail 应为空串，得到 %q", got)
	}
}

func TestStartRequiresRuntime(t *testing.T) {
	if _, err := Start(Options{}); err == nil || !strings.Contains(err.Error(), "缺少打包的运行时") {
		t.Fatalf("空运行时应当报错，得到 %v", err)
	}
	if _, err := Start(Options{Bun: "bun"}); err == nil {
		t.Fatal("缺 entry 也应当报错")
	}
}

func TestSendPromptAndEvents(t *testing.T) {
	events := make(chan Event, 4)
	client, _ := startTestClient(t, func(o *Options) {
		o.OnEvent = func(e Event) { events <- e }
	})

	if err := client.Prompt("你好"); err != nil {
		t.Fatalf("Prompt: %v", err)
	}

	select {
	case event := <-events:
		if event.Type != "message_delta" {
			t.Fatalf("事件类型 = %q", event.Type)
		}
		var payload struct{ Text string }
		if err := json.Unmarshal(event.Raw, &payload); err != nil || payload.Text != "你好" {
			t.Fatalf("事件内容 = %s (err=%v)", event.Raw, err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("没收到事件")
	}
}

func TestSendReportsErrorResponses(t *testing.T) {
	client, _ := startTestClient(t, nil)

	if _, err := client.Send("fail", nil, 5*time.Second); err == nil || err.Error() != "boom" {
		t.Fatalf("success=false 且带 error 时应返回该错误，得到 %v", err)
	}
	if _, err := client.Send("fail_silent", nil, 5*time.Second); err == nil || !strings.Contains(err.Error(), "命令执行失败") {
		t.Fatalf("success=false 无 error 时用兜底文案，得到 %v", err)
	}
}

func TestSendTimesOutWithoutLeakingWaiter(t *testing.T) {
	client, _ := startTestClient(t, nil)

	start := time.Now()
	if _, err := client.Send("silent", nil, 200*time.Millisecond); err == nil || !strings.Contains(err.Error(), "超时") {
		t.Fatalf("应当超时，得到 %v", err)
	}
	if elapsed := time.Since(start); elapsed > 3*time.Second {
		t.Fatalf("超时控制失效，耗时 %s", elapsed)
	}

	client.mu.Lock()
	waiters := len(client.waiters)
	client.mu.Unlock()
	if waiters != 0 {
		t.Fatalf("超时后应当清掉 waiter，残留 %d 个", waiters)
	}

	// 超时不能把连接搞坏：后续命令照常可用
	if _, err := client.Send("ping", nil, 5*time.Second); err != nil {
		t.Fatalf("超时后连接应仍可用: %v", err)
	}
}

// prompt 阶段二超时（已写入未应答）：进程可能还在执行原命令，必须杀掉而非只清 waiter，
// 否则调用方清忙标记后重试会把同一 prompt 投递第二遍。
func TestPromptTimeoutKillsProcess(t *testing.T) {
	client, _ := startTestClient(t, nil)

	_, err := client.Send("prompt", map[string]any{"message": "__silent__"}, 300*time.Millisecond)
	if err == nil || !strings.Contains(err.Error(), "超时") {
		t.Fatalf("应当超时，得到 %v", err)
	}

	select {
	case <-client.done:
	case <-time.After(5 * time.Second):
		t.Fatal("prompt 超时后进程应被终止")
	}
}

func TestCloseIsIdempotentAndBlocksSend(t *testing.T) {
	client, _ := startTestClient(t, nil)

	if err := client.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := client.Close(); err != nil {
		t.Fatalf("重复 Close 应返回 nil，得到 %v", err)
	}
	if _, err := client.Send("ping", nil, time.Second); err == nil || !strings.Contains(err.Error(), "已退出") {
		t.Fatalf("关闭后 Send 应报错，得到 %v", err)
	}
}

func TestProcessExitInvokesOnExitAndKeepsStderr(t *testing.T) {
	exited := make(chan error, 1)
	client, _ := startTestClient(t, func(o *Options) {
		o.OnExit = func(err error) { exited <- err }
	})

	if _, err := client.Send("stderr", nil, 5*time.Second); err != nil {
		t.Fatalf("stderr 命令: %v", err)
	}
	if _, err := client.Send("exit", nil, time.Second); err == nil {
		t.Fatal("子进程退出时 Send 应当报错")
	}

	select {
	case <-exited:
	case <-time.After(5 * time.Second):
		t.Fatal("OnExit 没被调用")
	}

	tail := client.stderr.Tail()
	if !strings.Contains(tail, "fake stderr line") {
		t.Fatalf("stderr 尾巴丢了: %q", tail)
	}
	if err := client.Close(); err != nil {
		t.Fatalf("进程已退出时 Close 应返回 nil，得到 %v", err)
	}
}

func TestMessagesReturnsData(t *testing.T) {
	client, _ := startTestClient(t, nil)
	data, err := client.Messages()
	if err != nil {
		t.Fatalf("Messages: %v", err)
	}
	var payload struct {
		Messages []struct {
			Role string `json:"role"`
			Text string `json:"text"`
		} `json:"messages"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		t.Fatalf("data = %s (err=%v)", data, err)
	}
	if len(payload.Messages) != 1 || payload.Messages[0].Role != "user" {
		t.Fatalf("data = %s", data)
	}
}

func TestRuntimePathsAndEnsureAgentDir(t *testing.T) {
	bun, entry := RuntimePaths("/opt/jobdesk")
	if bun != filepath.Join("/opt/jobdesk", "bun") {
		t.Fatalf("bun = %q", bun)
	}
	if entry != filepath.Join("/opt/jobdesk", "pi", "dist", "bundle", "cli.js") {
		t.Fatalf("entry = %q", entry)
	}

	dir := filepath.Join(t.TempDir(), "nested", ".pi")
	if err := EnsureAgentDir(dir); err != nil {
		t.Fatalf("EnsureAgentDir: %v", err)
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() {
		t.Fatalf("目录没建出来: %v", err)
	}
}
