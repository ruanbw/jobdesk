package piagent

import (
	"bufio"
	"container/ring"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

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

type Event struct {
	Type string
	Raw  json.RawMessage
}

type Response struct {
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   string          `json:"error"`
}

type Client struct {
	opts Options
	cmd  *exec.Cmd
	in   io.WriteCloser

	// mu 只保护 waiters/seq/closed；写 stdin 用独立的 writeMu，
	// 否则写阻塞时会占住 mu，Close/Stop 拿不到锁无法杀进程。
	mu      sync.Mutex
	writeMu sync.Mutex
	seq     int
	waiters map[string]chan Response
	closed  bool

	stderr *ringBuffer
	done   chan struct{}
}

type ringBuffer struct {
	mu sync.Mutex
	r  *ring.Ring
}

const stderrTailLimit = 40

func newRingBuffer(size int) *ringBuffer {
	return &ringBuffer{r: ring.New(size)}
}

func (rb *ringBuffer) add(line string) {
	rb.mu.Lock()
	defer rb.mu.Unlock()
	rb.r.Value = line
	rb.r = rb.r.Next()
}

func (rb *ringBuffer) Tail() string {
	rb.mu.Lock()
	defer rb.mu.Unlock()
	lines := make([]string, 0, stderrTailLimit)
	rb.r.Do(func(v any) {
		if s, ok := v.(string); ok {
			lines = append(lines, s)
		}
	})
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(lines, "\n") + "\n"
}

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
		stderr:  newRingBuffer(stderrTailLimit),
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

const maxEventLineBytes = 64 << 20

func (c *Client) readEvents(r io.Reader) {
	br := bufio.NewReader(r)
	for {
		line, err := readLineLimited(br, maxEventLineBytes)
		if len(line) > 0 {
			c.handleEventLine(line)
		}
		if err != nil {
			if err != io.EOF {
				// 终端读错误（超长行等）：杀掉子进程，否则它写满 stdout 管道后
				// 永远阻塞、readStderr 也不 EOF，wg.Wait 永不返回、进程泄漏。
				c.killProcess()
			}
			return
		}
	}
}

// readLineLimited 用 ReadSlice 分片累积一行，超过上限即报错（bufio.Scanner 的
// 单行上限会让超长行直接把读 goroutine 送走，之后再也无人读 stdout）。
func readLineLimited(br *bufio.Reader, limit int) ([]byte, error) {
	var line []byte
	for {
		frag, err := br.ReadSlice('\n')
		// 带字节的任何返回都先累积：含 EOF 时无换行结尾的最后一行（此前被丢弃，
		// 若恰是应答行，Send 会误报错误掩盖真实结果）
		if len(frag) > 0 {
			line = append(line, frag...)
			if len(line) > limit {
				return line, fmt.Errorf("pi 事件行超过 %d 字节上限", limit)
			}
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if err != nil {
			return line, err
		}
		// 完整一行：去掉结尾的 \n（及可能的 \r）
		line = bytesTrimRightNL(line)
		return line, nil
	}
}

func bytesTrimRightNL(b []byte) []byte {
	for len(b) > 0 && (b[len(b)-1] == '\n' || b[len(b)-1] == '\r') {
		b = b[:len(b)-1]
	}
	return b
}

func (c *Client) killProcess() {
	if c.cmd != nil && c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
}

func (c *Client) handleEventLine(line []byte) {
	if len(line) == 0 {
		return
	}
	var head struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	}
	if err := json.Unmarshal(line, &head); err != nil {
		return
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
		return
	}

	if c.opts.OnEvent != nil {
		c.opts.OnEvent(Event{Type: head.Type, Raw: append(json.RawMessage(nil), line...)})
	}
}

/** stderr 必须持续排空到 EOF：bufio.Scanner 遇超长行直接停扫后无人读管道，
 *  pi 写满 64KiB 缓冲即阻塞在写 stderr 上、整会话楔死。与 readEvents 同样用
 *  ReadSlice 分片：超长行只截断入库，管道始终排空。 */
func (c *Client) readStderr(r io.Reader) {
	br := bufio.NewReaderSize(r, 64*1024)
	const maxStoredLineBytes = 1 << 20
	var line []byte
	flush := func() {
		if len(line) == 0 {
			return
		}
		stored := line
		if len(stored) > maxStoredLineBytes {
			stored = stored[:maxStoredLineBytes]
		}
		stored = bytesTrimRightNL(stored)
		c.stderr.add(string(stored))
		line = line[:0]
	}
	for {
		frag, err := br.ReadSlice('\n')
		if len(frag) > 0 && len(line) <= maxStoredLineBytes {
			line = append(line, frag...)
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		if err != nil {
			flush()
			return
		}
		flush()
	}
}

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

	// 计时器在写之前启动，并把写放进独立 goroutine：
	// pi 不读 stdin 时写会无限阻塞，超时就必须能杀进程解堵，
	// 而不能像旧实现那样先写完才开始计时、还占着锁让 Close/Stop 干等。
	timer := time.NewTimer(timeout)
	defer timer.Stop()

	writeDone := make(chan error, 1)
	go func() {
		c.writeMu.Lock()
		defer c.writeMu.Unlock()
		_, werr := c.in.Write(append(encoded, '\n'))
		writeDone <- werr
	}()

	select {
	case werr := <-writeDone:
		if werr != nil {
			cleanup()
			return Response{}, werr
		}
	case <-timer.C:
		c.killProcess()
		<-writeDone
		cleanup()
		return Response{}, errors.New("等待 pi 应答超时")
	case <-c.done:
		c.killProcess()
		<-writeDone
		cleanup()
		return Response{}, errors.New("pi 子进程已退出")
	}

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
		// 有副作用的命令（prompt/compact）超时不能只清 waiter 就当失败返回：
		// pi 可能还在处理原命令，调用方清掉忙标记后重试会把同一命令投递第二遍（重复回复/重复压缩）。
		// 这类命令超时视为会话楔死，杀进程让下次使用自动重启；查询类命令保持只清 waiter 的原行为。
		if command == "prompt" || command == "compact" {
			c.killProcess()
			return Response{}, errors.New("等待 pi 应答超时，已终止会话进程（下次使用将自动重启）")
		}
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

// Image 与 pi 的 ImageContent 对齐：data 为 base64（不带 data: 前缀）。
type Image struct {
	Type     string `json:"type"`
	Data     string `json:"data"`
	MimeType string `json:"mimeType"`
}

// Prompt 发一条用户消息；应答只代表「已受理」，内容从事件流里取。
func (c *Client) Prompt(text string) error { return c.PromptWithImages(text, nil) }

// PromptWithImages 同 Prompt，并附带图片（pi 的 prompt 命令原生支持 images）。
func (c *Client) PromptWithImages(text string, images []Image) error {
	payload := map[string]any{"message": text}
	if len(images) > 0 {
		payload["images"] = images
	}
	_, err := c.Send("prompt", payload, 60*time.Second)
	return err
}

func (c *Client) Messages() (json.RawMessage, error) {
	resp, err := c.Send("get_messages", nil, 30*time.Second)
	if err != nil {
		return nil, err
	}
	return resp.Data, nil
}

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
		c.killProcess()
		// 等进程真正退出再返回，避免 Restart 立刻重建同会话进程出现短时双开
		select {
		case <-c.done:
		case <-time.After(2 * time.Second):
		}
		return nil
	}
}

// bunFileName 是运行时目录里 bun 可执行文件的名字。
// Windows 上必须是 bun.exe：CreateProcess 不会像 shell 那样补扩展名。
// 用运行时判断而不是 build tag：这个包被 main 和 chat 共用到，
// 值只有一个，没必要分成两个文件。
var bunFileName = func() string {
	if runtime.GOOS == "windows" {
		return "bun.exe"
	}
	return "bun"
}()

// RuntimePaths 返回运行时目录里的 bun 可执行文件与 pi 入口。
func RuntimePaths(base string) (bun string, entry string) {
	return filepath.Join(base, bunFileName), filepath.Join(base, "pi", "dist", "bundle", "cli.js")
}

func EnsureAgentDir(dir string) error {
	return os.MkdirAll(dir, 0o755)
}
