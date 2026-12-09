package agentmcp

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// 工作区只读工具：替代 pi 内置的 read/grep/find/ls。
//
// 为什么不用 pi 内置工具：它们只按会话 cwd 解析相对路径，绝对路径与 `../`
// 一律放行、没有包含性检查，JD 里埋一句提示注入就能读到 ~/.ssh 或本应用的
// models.json（含明文 API key）。这里强制解析后必须位于会话工作区内
// （EvalSymlinks 后做前缀校验），并对输出量设上限。

const (
	workspaceReadCap  = 256 << 10
	workspaceLsCap    = 200
	workspaceGrepCap  = 50
	workspaceScanCap  = 500
	workspaceFileCap  = 1 << 20
	workspaceMatchLen = 200
)

func workspaceRoot(opts Options) (string, error) {
	root := opts.Root
	if root == "" {
		wd, err := os.Getwd()
		if err != nil {
			return "", fmt.Errorf("无法确定工作区目录: %w", err)
		}
		root = wd
	}
	abs, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", fmt.Errorf("工作区目录不可用: %w", err)
	}
	return resolved, nil
}

// resolveInWorkspace 把用户给的路径解析为工作区内的绝对路径；越界（绝对路径逃逸、
// `..`、符号链接指向外部）一律拒绝。
func resolveInWorkspace(root, path string) (string, error) {
	target := strings.TrimSpace(path)
	if target == "" {
		target = root
	} else if !filepath.IsAbs(target) {
		target = filepath.Join(root, target)
	}
	target = filepath.Clean(target)
	resolved, err := filepath.EvalSymlinks(target)
	if err != nil {
		return "", fmt.Errorf("路径不存在: %s", path)
	}
	rel, err := filepath.Rel(root, resolved)
	if err != nil {
		return "", fmt.Errorf("路径非法: %s", path)
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("拒绝访问工作区之外的路径: %s", path)
	}
	return resolved, nil
}

func callWorkspace(opts Options, name string, args json.RawMessage) (string, bool) {
	root, err := workspaceRoot(opts)
	if err != nil {
		return err.Error(), true
	}
	switch name {
	case "workspace_read":
		var body struct {
			Path string `json:"path"`
		}
		_ = json.Unmarshal(args, &body)
		return workspaceRead(root, body.Path)
	case "workspace_ls":
		var body struct {
			Path string `json:"path"`
		}
		_ = json.Unmarshal(args, &body)
		return workspaceLs(root, body.Path)
	case "workspace_grep":
		var body struct {
			Pattern string `json:"pattern"`
			Path    string `json:"path"`
		}
		_ = json.Unmarshal(args, &body)
		return workspaceGrep(root, body.Pattern, body.Path)
	default:
		return "未知的工作区工具：" + name, true
	}
}

func workspaceRead(root, path string) (string, bool) {
	target, err := resolveInWorkspace(root, path)
	if err != nil {
		return err.Error(), true
	}
	info, err := os.Stat(target)
	if err != nil {
		return err.Error(), true
	}
	if info.IsDir() {
		return fmt.Sprintf("%s 是目录，请用 workspace_ls 列出内容", path), true
	}
	f, err := os.Open(target)
	if err != nil {
		return err.Error(), true
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, workspaceReadCap+1))
	if err != nil {
		return err.Error(), true
	}
	if strings.IndexByte(string(raw), 0) >= 0 {
		return "该文件是二进制内容，不适合直接读取", true
	}
	text := string(raw)
	if len(raw) > workspaceReadCap {
		text = string(raw[:workspaceReadCap]) + "\n…（文件过长，已截断；可用 workspace_grep 定位关键词）"
	}
	return text, false
}

func workspaceLs(root, path string) (string, bool) {
	target, err := resolveInWorkspace(root, path)
	if err != nil {
		return err.Error(), true
	}
	entries, err := os.ReadDir(target)
	if err != nil {
		return err.Error(), true
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
	var b strings.Builder
	for i, e := range entries {
		if i >= workspaceLsCap {
			fmt.Fprintf(&b, "…（已截断，只显示前 %d 项）\n", workspaceLsCap)
			break
		}
		suffix := ""
		if e.IsDir() {
			suffix = "/"
		}
		fmt.Fprintf(&b, "%s%s\n", e.Name(), suffix)
	}
	if b.Len() == 0 {
		return "（空目录）", false
	}
	return b.String(), false
}

func workspaceGrep(root, pattern, path string) (string, bool) {
	pattern = strings.TrimSpace(pattern)
	if pattern == "" {
		return "缺少 pattern（要搜索的关键词或正则）", true
	}
	if len(pattern) > 200 {
		return "pattern 过长", true
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return fmt.Sprintf("pattern 不是合法正则：%v（可用普通子串代替特殊字符）", err), true
	}
	base, err := resolveInWorkspace(root, path)
	if err != nil {
		return err.Error(), true
	}
	var matches []string
	scanned := 0
	visit := func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || len(matches) >= workspaceGrepCap || scanned >= workspaceScanCap {
			return nil
		}
		if d.IsDir() {
			if d.Name() == ".git" && p != base {
				return filepath.SkipDir
			}
			return nil
		}
		// 符号链接条目一律跳过：基路径的包含性校验拦不住「文件是链接、目标在工作区外」，
		// WalkDir 的 d.Info()/os.Open 会跟随链接读到外部文件（此前可搜出 models.json 的密钥行）
		if d.Type()&fs.ModeSymlink != 0 {
			return nil
		}
		info, err := d.Info()
		if err != nil || info.Size() > workspaceFileCap {
			return nil
		}
		// 纵深复核：解析后仍须在工作区内（防遍历途中条目被替换等竞态）
		resolved, err := filepath.EvalSymlinks(p)
		if err != nil {
			return nil
		}
		if relCheck, relErr := filepath.Rel(root, resolved); relErr != nil || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
			return nil
		}
		scanned++
		f, err := os.Open(resolved)
		if err != nil {
			return nil
		}
		defer f.Close()
		rel, _ := filepath.Rel(root, resolved)
		scanner := bufio.NewScanner(f)
		scanner.Buffer(make([]byte, 0, 64*1024), 256*1024)
		lineNo := 0
		binary := false
		var fileMatches []string
		for scanner.Scan() {
			lineNo++
			line := scanner.Text()
			if strings.IndexByte(line, 0) >= 0 {
				binary = true
				break
			}
			if !re.MatchString(line) {
				continue
			}
			if len(line) > workspaceMatchLen {
				line = line[:workspaceMatchLen] + "…"
			}
			fileMatches = append(fileMatches, fmt.Sprintf("%s:%d: %s", rel, lineNo, line))
			if len(fileMatches)+len(matches) >= workspaceGrepCap {
				break
			}
		}
		// 二进制文件整份丢弃：此前检出后被直接忽略，前两行之后出现 NUL 时已收集的匹配仍会泄漏
		if !binary {
			matches = append(matches, fileMatches...)
		}
		return nil
	}
	if info, err := os.Stat(base); err == nil && !info.IsDir() {
		_ = visit(base, fs.FileInfoToDirEntry(info), nil)
	} else {
		_ = filepath.WalkDir(base, visit)
	}
	if len(matches) == 0 {
		return "（没有匹配）", false
	}
	return strings.Join(matches, "\n"), false
}
