package piagent

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Options 描述一次 pi 子进程的启动参数。
type Options struct {
	Bun        string // 随 app 打包的 bun
	Entry      string // pi 的 dist/bundle/cli.js
	AgentDir   string // 隔离的 pi 配置目录（models.json / auth / skills）
	SessionDir string // 会话 JSONL 存放目录
	Cwd        string // 工作目录（决定项目资源发现）
	Provider   string
	Model      string
	System     string // 自定义系统提示词（空则用 pi 默认）
	SessionID  string // 固定会话 id：重启进程也能接上同一份历史
	Tools      string // 只读白名单，例如 "read,grep,find,ls"
	OnEvent    func(Event)
	OnExit     func(error)
}

// Event 是 pi 推来的一条事件（message_start / message_update / message_end / agent_settled…）。
type Event struct {
	Type string
	Raw  json.RawMessage
}

// Response 是一条命令应答。
type Response struct {
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   string          `json:"error"`
}

type Client struct {
	opts Options
	cmd  *exec.Cmd
	in   io.WriteCloser

	mu      sync.Mutex
	seq     int
	waiters map[string]chan Response
	closed  bool

	stderr *ringBuffer
	done   chan struct{}
}

type ringBuffer struct {
	mu    sync.Mutex
	lines []string
}

const stderrTailLimit = 40

func (r *ringBuffer) add(line string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = append(r.lines, line)
	if len(r.lines) > stderrTailLimit*2 {
		// 拷贝到新切片，避免底层数组无限增长
		kept := make([]string, stderrTailLimit)
		copy(kept, r.lines[len(r.lines)-stderrTailLimit:])
		r.lines = kept
	}
}

// Tail 返回最近的 stderr 行，出错时给用户看。
func (r *ringBuffer) Tail() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.lines) == 0 {
		return ""
	}
	start := 0
	if len(r.lines) > stderrTailLimit {
		start = len(r.lines) - stderrTailLimit
	}
	return strings.Join(r.lines[start:], "\n") + "\n"
}

// Start 拉起 pi 的 RPC 子进程。
func Start(opts Options) (*Client, error) {
	if opts.Bun == "" || opts.Entry == "" {
		return nil, errors.New("缺少打包的运行时（bun / pi）")
	}

	args := []string{
		opts.Entry, "--mode", "rpc",
		"--agent-dir", opts.AgentDir,
		"--session-dir", opts.SessionDir,
		"--provider", opts.Provider,
		"--model", opts.Model,
	}
	if opts.SessionID != "" {
		args = append(args, "--session-id", opts.SessionID)
	}
	if opts.System != "" {
		args = append(args, "--system-prompt", opts.System)
	}
	if opts.Tools != "" {
		args = append(args, "--tools", opts.Tools)
	} else {
		args = append(args, "--no-tools")
	}

	cmd := exec.Command(opts.Bun, args...)
	if opts.Cwd != "" {
		cmd.Dir = opts.Cwd
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("启动 pi 失败: %w", err)
	}

	client := &Client{
		opts:    opts,
		cmd:     cmd,
		in:      stdin,
		waiters: map[string]chan Response{},
		stderr:  &ringBuffer{},
		done:    make(chan struct{}),
	}

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		client.readEvents(stdout)
	}()
	go func() {
		defer wg.Done()
		client.readStderr(stderr)
	}()
	go func() {
		// os/exec 约定：先读完 stdout/stderr 管道再 Wait，避免提前关闭管道丢尾包
		wg.Wait()
		err := cmd.Wait()
		client.mu.Lock()
		closed := client.closed
		client.closed = true
		client.mu.Unlock()
		close(client.done)
		if !closed && opts.OnExit != nil {
			opts.OnExit(err)
		}
	}()

	return client, nil
}

func (c *Client) readEvents(r io.Reader) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 16<<20)

	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}

		var head struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		}
		if err := json.Unmarshal(line, &head); err != nil {
			continue
		}

		if head.Type == "response" {
			var resp Response
			_ = json.Unmarshal(line, &resp)
			c.mu.Lock()
			waiter := c.waiters[head.ID]
			delete(c.waiters, head.ID)
			c.mu.Unlock()
			if waiter != nil {
				waiter <- resp
			}
			continue
		}

		if c.opts.OnEvent != nil {
			c.opts.OnEvent(Event{Type: head.Type, Raw: append(json.RawMessage(nil), line...)})
		}
	}
}

func (c *Client) readStderr(r io.Reader) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for scanner.Scan() {
		c.stderr.add(scanner.Text())
	}
}

// Send 发一条命令并等它的应答。
func (c *Client) Send(command string, payload map[string]any, timeout time.Duration) (Response, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return Response{}, errors.New("pi 子进程已退出")
	}
	c.seq++
	id := fmt.Sprintf("req-%d", c.seq)
	waiter := make(chan Response, 1)
	c.waiters[id] = waiter
	c.mu.Unlock()

	cleanup := func() {
		c.mu.Lock()
		delete(c.waiters, id)
		c.mu.Unlock()
	}

	record := map[string]any{"id": id, "type": command}
	for key, value := range payload {
		record[key] = value
	}
	encoded, err := json.Marshal(record)
	if err != nil {
		cleanup()
		return Response{}, err
	}

	c.mu.Lock()
	if c.closed {
		delete(c.waiters, id)
		c.mu.Unlock()
		return Response{}, errors.New("pi 子进程已退出")
	}
	_, err = c.in.Write(append(encoded, '\n'))
	c.mu.Unlock()
	if err != nil {
		cleanup()
		return Response{}, err
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case resp := <-waiter:
		if !resp.Success {
			if resp.Error != "" {
				return resp, errors.New(resp.Error)
			}
			return resp, errors.New("命令执行失败")
		}
		return resp, nil
	case <-timer.C:
		cleanup()
		return Response{}, errors.New("等待 pi 应答超时")
	case <-c.done:
		cleanup()
		tail := c.stderr.Tail()
		if tail != "" {
			return Response{}, fmt.Errorf("pi 子进程退出: %s", tail)
		}
		return Response{}, errors.New("pi 子进程退出")
	}
}

// Prompt 发一条用户消息；应答只代表「已受理」，内容从事件流里取。
func (c *Client) Prompt(text string) error {
	_, err := c.Send("prompt", map[string]any{"message": text}, 60*time.Second)
	return err
}

// Messages 取回当前会话的完整消息（用于渲染历史）。
func (c *Client) Messages() (json.RawMessage, error) {
	resp, err := c.Send("get_messages", nil, 30*time.Second)
	if err != nil {
		return nil, err
	}
	return resp.Data, nil
}

// Close 结束子进程。
func (c *Client) Close() error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil
	}
	c.closed = true
	_ = c.in.Close()
	c.mu.Unlock()

	timer := time.NewTimer(3 * time.Second)
	defer timer.Stop()

	select {
	case <-c.done:
		return nil
	case <-timer.C:
		if c.cmd.Process != nil {
			_ = c.cmd.Process.Kill()
		}
		return nil
	}
}

// RuntimePaths 返回随 app 打包的运行时路径（开发时是 app/runtime）。
func RuntimePaths(base string) (bun string, entry string) {
	return filepath.Join(base, "bun"), filepath.Join(base, "pi", "dist", "bundle", "cli.js")
}

// EnsureAgentDir 确保隔离的 pi 配置目录存在。
func EnsureAgentDir(dir string) error {
	return os.MkdirAll(dir, 0o755)
}
