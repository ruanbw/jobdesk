package agentmcp

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkspaceToolsStayInRoot(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("SECRET"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "context"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "context", "resume.md"), []byte("我的简历\n电话 138"), 0o600); err != nil {
		t.Fatal(err)
	}
	// 符号链接指向外部也应被拒绝
	link := filepath.Join(root, "link.txt")
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), link); err == nil {
		text, isErr := callWorkspace(Options{Root: root}, "workspace_read", json.RawMessage(`{"path":"link.txt"}`))
		if !isErr || strings.Contains(text, "SECRET") {
			t.Fatalf("符号链接越界应被拒绝，得到: %q err=%v", text, isErr)
		}
	}

	opts := Options{Root: root}
	// 正常读
	text, isErr := callWorkspace(opts, "workspace_read", json.RawMessage(`{"path":"context/resume.md"}`))
	if isErr || !strings.Contains(text, "简历") {
		t.Fatalf("工作区内读取应成功: %q err=%v", text, isErr)
	}
	// 绝对路径逃逸
	text, isErr = callWorkspace(opts, "workspace_read", json.RawMessage(`{"path":"`+filepath.Join(outside, "secret.txt")+`"}`))
	if !isErr || strings.Contains(text, "SECRET") {
		t.Fatalf("绝对路径逃逸应被拒绝: %q", text)
	}
	// .. 逃逸
	text, isErr = callWorkspace(opts, "workspace_read", json.RawMessage(`{"path":"../outside.txt"}`))
	if !isErr {
		t.Fatalf(".. 逃逸应被拒绝: %q", text)
	}
	// ls 与 grep 在根内工作
	text, isErr = callWorkspace(opts, "workspace_ls", json.RawMessage(`{}`))
	if isErr || !strings.Contains(text, "context/") {
		t.Fatalf("ls 应列出根目录: %q", text)
	}
	text, isErr = callWorkspace(opts, "workspace_grep", json.RawMessage(`{"pattern":"电话"}`))
	if isErr || !strings.Contains(text, "resume.md:2") {
		t.Fatalf("grep 应在根内命中: %q", text)
	}
}
