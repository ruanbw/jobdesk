// Package updatehealth 处理"更新之后新版本起不来"这件事。
//
// updater 只在换包当下验证新版本能不能启动（launch 成功即删掉 .bak），
// 所以"能启动但随后崩溃/启动即崩"没有任何兜底。这里补两件事：
//
//  1. 启动计数：每个版本第一次启动时记一笔，正常运行十几秒后标记为健康；
//     同一个版本连续几次都没跑到健康，就认为它在这台机器上跑不起来。
//  2. 回滚：看到上面那个结论时，用一个独立脚本在进程退出后把上一版的副本
//     换回去并启动它——运行中的程序替换不了自己的文件，脚本是唯一干净的办法。
//
// 副本在更新前就有了（KeepPrevious 由调用方在 Install 之前调用，此时磁盘上
// 还是旧版本）。副本放在配置目录，不动用户的安装位置，也不依赖 updater 的
// .bak（它换包成功后就会删掉）。
package updatehealth

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"jobdesk/internal/atomicfile"
	"jobdesk/internal/config"
)

// 什么时候判定"这个版本起不来"：
//
//	开机后 healthyAfter 内没被标记为健康，就算一次失败启动；
//	同一个版本累计失败 maxAttempts 次（也就是第 maxAttempts+1 次启动时），回滚。
//
// 阈值取小是为了不让用户一直卡在一个打不开的版本里；代价是"连续快速退出三次"
// 会被误判——但那本身也不是正常使用。
const (
	healthyAfter = 15 * time.Second
	maxAttempts  = 2
)

// State 是 <配置目录>/update-health.json 的内容。
type State struct {
	Version   string    `json:"version"`
	Attempts  int       `json:"attempts"`
	Healthy   bool      `json:"healthy"`
	UpdatedAt time.Time `json:"updatedAt"`
	// Previous 是上一版的可执行文件/`.app` 副本路径，空表示没留。
	Previous string `json:"previous,omitempty"`
	// PreviousAt 是这份副本备好的时间（毫秒）：健康定时器靠它区分「调度时就有的旧副本」
	// 与「启动后刚为手动更新备好的新副本」（同路径整体替换，光比路径分不出来）。
	PreviousAt int64 `json:"previousAt,omitempty"`
}

var mu sync.Mutex

// dir 是状态与副本所在目录；测试替换。
var dir = config.Dir

func statePath() (string, error) {
	d, err := dir()
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "update-health.json"), nil
}

func previousDir() (string, error) {
	d, err := dir()
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "previous"), nil
}

// Read 读当前状态；读不出来按"没有记录"处理（宁可多记一次启动，也不要永远不标记健康）。
func Read() State {
	mu.Lock()
	defer mu.Unlock()
	return readLocked()
}

func readLocked() State {
	p, err := statePath()
	if err != nil {
		return State{}
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return State{}
	}
	var st State
	if json.Unmarshal(raw, &st) != nil {
		return State{}
	}
	return st
}

func writeLocked(st State) {
	p, err := statePath()
	if err != nil {
		return
	}
	st.UpdatedAt = time.Now().UTC()
	raw, err := json.Marshal(st)
	if err != nil {
		return
	}
	_ = atomicfile.WriteFile(p, raw, 0o600)
}

// Begin 记一次启动，返回（是否应该回滚，要恢复的副本路径）。
//
// 规则：换了版本就从零算；同版本没健康就累加；累计超过阈值且副本还在 → 回滚。
// 副本不存在时只把 attempts 归零重来，避免每次启动都判一次回滚却什么也做不了。
func Begin(current string) (bool, string) {
	mu.Lock()
	defer mu.Unlock()

	st := readLocked()
	switch {
	case st.Version != current:
		st.Version = current
		st.Attempts = 0
		st.Healthy = false
	case !st.Healthy:
		st.Attempts++
	default:
		// 已经健康：保持记录，别的不用做
		writeLocked(st)
		return false, ""
	}

	if st.Healthy || st.Attempts <= maxAttempts {
		writeLocked(st)
		return false, ""
	}

	if st.Previous == "" || !exists(st.Previous) {
		// 没有可回滚的东西：别让它每次启动都触发一次，从零重新计数
		st.Attempts = 0
		writeLocked(st)
		return false, ""
	}
	writeLocked(st)
	return true, st.Previous
}

// MarkHealthy 标记当前版本已经跑起来了，计数清零。
// expectedPrevious 非空时只清「调度时那一份」副本：启动 15 秒内就手动点更新时 KeepPrevious
// 刚备好的新副本同路径整体替换了旧的，无条件删会把回滚备份删掉（此前已返回已备好的回调照常替换）。
func MarkHealthy(current string, expectedPrevious ...string) {
	mu.Lock()
	defer mu.Unlock()
	st := readLocked()
	if st.Version != current {
		st.Version = current
	}
	st.Attempts = 0
	st.Healthy = true
	clearPrevious := st.Previous != ""
	if len(expectedPrevious) > 0 {
		clearPrevious = st.Previous != "" && st.Previous == expectedPrevious[0]
	}
	if clearPrevious {
		// 这个版本已经证明自己能在这台机器上跑起来：回滚副本不再需要，
		// 腾出磁盘（macOS 上一份 .app 近 200MB）。下次更新前会再备一份新的。
		if pdir, err := previousDir(); err == nil {
			_ = os.RemoveAll(pdir)
		}
		st.Previous = ""
		st.PreviousAt = 0
	}
	writeLocked(st)
}

// markHealthyIfPreviousUnchanged 定时器回调：调度时的副本若在窗口内被换过（路径相同但备好时间变了），
// 只标健康不删副本；未被换过才走 MarkHealthy 的清理。
func markHealthyIfPreviousUnchanged(current, scheduledPrevious string, scheduledAt int64) {
	mu.Lock()
	st := readLocked()
	changed := scheduledPrevious != "" && (st.Previous != scheduledPrevious || st.PreviousAt != scheduledAt)
	if changed {
		st.Attempts = 0
		st.Healthy = true
		if st.Version != current {
			st.Version = current
		}
		writeLocked(st)
		mu.Unlock()
		return
	}
	mu.Unlock()
	MarkHealthy(current, scheduledPrevious)
}

// MarkHealthySoon 在 healthyAfter 之后标记健康，用于启动后调用一次：
// 这个延迟就是"崩在启动阶段的窗口"，跑过它才算这台机器能跑。
// 调度时刻把 Previous 路径+备好时间一起记下，定时器只清调度时那一份（防误删刚备好的新副本）。
func MarkHealthySoon(current string) {
	snapshot := Read()
	scheduledPrevious := snapshot.Previous
	scheduledAt := snapshot.PreviousAt
	time.AfterFunc(healthyAfter, func() {
		markHealthyIfPreviousUnchanged(current, scheduledPrevious, scheduledAt)
	})
}

// KeepPrevious 把 target（exe 或 .app 包）复制到 <配置目录>/previous/，
// 并把它写进状态的 Previous 字段。更新之前调用，此时磁盘上还是旧版本。
//
// 原子性：先拷到临时目录并校验完整，成功后才整体换入 previous/ 并更新状态；
// 任一步失败都不动旧副本、也不把半成品写进状态（旧实现先 RemoveAll 销毁旧
// 备份再拷贝，拷贝途中失败会留下半截文件恰好落在原路径上，下次回滚判据只看
// 「存在」就会把半成品拷回去启动）。
func KeepPrevious(current, target string) (string, error) {
	if target == "" {
		return "", errors.New("不知道要备份哪个文件")
	}
	info, err := os.Stat(target)
	if err != nil {
		return "", err
	}
	pdir, err := previousDir()
	if err != nil {
		return "", err
	}
	parent := filepath.Dir(pdir)
	tmpSuffix, _ := randomHexSuffix()
	tmpDir := filepath.Join(parent, "previous.tmp-"+tmpSuffix)
	if err := os.RemoveAll(tmpDir); err != nil {
		return "", err
	}
	if err := os.MkdirAll(tmpDir, 0o700); err != nil {
		return "", err
	}
	cleanupTmp := func() { _ = os.RemoveAll(tmpDir) }
	dstTmp := filepath.Join(tmpDir, filepath.Base(target))
	if info.IsDir() {
		err = copyTree(target, dstTmp)
	} else {
		err = copyFile(target, dstTmp)
	}
	if err != nil {
		cleanupTmp()
		return "", fmt.Errorf("保留上一版失败: %w", err)
	}
	// 校验完整性：目标存在且（文件时）大小与源一致
	st, err := os.Stat(dstTmp)
	if err != nil {
		cleanupTmp()
		return "", fmt.Errorf("保留上一版失败（副本校验）: %w", err)
	}
	if !info.IsDir() && st.Size() != info.Size() {
		cleanupTmp()
		return "", fmt.Errorf("保留上一版失败（副本大小 %d != 源 %d）", st.Size(), info.Size())
	}

	// 整体换入：旧目录先挪开，新的就位后删旧；任一步失败尽量恢复旧目录
	oldSuffix, _ := randomHexSuffix()
	oldDir := filepath.Join(parent, "previous.old-"+oldSuffix)
	_ = os.RemoveAll(oldDir)
	hadOld := false
	if exists(pdir) {
		if err := os.Rename(pdir, oldDir); err != nil {
			cleanupTmp()
			return "", fmt.Errorf("保留上一版失败（腾出旧副本目录）: %w", err)
		}
		hadOld = true
	}
	if err := os.Rename(tmpDir, pdir); err != nil {
		if hadOld {
			_ = os.Rename(oldDir, pdir)
		}
		cleanupTmp()
		return "", fmt.Errorf("保留上一版失败（换入新副本）: %w", err)
	}
	if hadOld {
		_ = os.RemoveAll(oldDir)
	}
	dst := filepath.Join(pdir, filepath.Base(target))

	mu.Lock()
	stt := readLocked()
	if stt.Version == "" {
		stt.Version = current
	}
	stt.Previous = dst
	stt.PreviousAt = time.Now().UnixMilli()
	writeLocked(stt)
	mu.Unlock()
	return dst, nil
}

// Target 从运行中的可执行文件推回"更新会替换的那个东西"：
// macOS 上是外层 .app 包，其它平台就是可执行文件本身。
func Target(exe string) string {
	p := filepath.Clean(exe)
	for {
		if strings.HasSuffix(p, ".app") {
			return p
		}
		parent := filepath.Dir(p)
		if parent == p {
			return filepath.Clean(exe)
		}
		p = parent
	}
}

// Restore 用一个独立脚本在进程退出后把 previous 换回 target 并启动它。
// 运行中的程序替换不了自己的文件，所以只能交给脚本。
func Restore(previous, target string) error {
	if previous == "" || target == "" {
		return errors.New("回滚缺少路径")
	}
	if err := validateBackupExecutable(previous); err != nil {
		return err
	}
	if err := spawnRestore(os.Getpid(), previous, target); err != nil {
		return err
	}
	// 消费回滚：恢复版启动后把 Previous 一并清掉，避免它自己也不健康时反复「回滚到自己」的换包循环。
	// 副本文件本身留着（恢复版跑稳后 MarkHealthy 会清）；这里只摘掉状态里的指针与计数。
	mu.Lock()
	st := readLocked()
	if st.Previous == previous {
		st.Previous = ""
		st.PreviousAt = 0
	}
	st.Attempts = 0
	writeLocked(st)
	mu.Unlock()
	return nil
}

// validateBackupExecutable 副本必须真有能启动的东西才许换上去：空壳备份（只有顶层目录）换上去等于把唯一能跑的版本也毁了。
func validateBackupExecutable(previous string) error {
	info, err := os.Stat(previous)
	if err != nil {
		return fmt.Errorf("上一版副本不见了: %w", err)
	}
	if !info.IsDir() {
		if info.Size() == 0 {
			return errors.New("上一版副本是空文件，拒绝回滚")
		}
		return nil
	}
	// .app 副本：Contents/MacOS 下必须有可执行文件
	macOSDir := filepath.Join(previous, "Contents", "MacOS")
	entries, err := os.ReadDir(macOSDir)
	if err != nil {
		return fmt.Errorf("上一版副本不是完整的应用包（缺 Contents/MacOS）: %w", err)
	}
	for _, entry := range entries {
		if info, err := entry.Info(); err == nil && info.Mode().IsRegular() && info.Size() > 0 {
			return nil
		}
	}
	return errors.New("上一版副本的应用包里没有可执行文件，拒绝回滚")
}

func randomHexSuffix() (string, error) {
	var buf [4]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return fmt.Sprintf("%d", os.Getpid()), err
	}
	return hex.EncodeToString(buf[:]), nil
}

// Guard 在 main 的最早期调用（数据库打开之前），因为“新版起不来了”很可能是
// schema 迁移导致的：那时再晚处理，崩的是同一个地方。
// 返回 true 表示已经安排了回滚，调用方应当直接退出。
func Guard(current string) bool {
	rollback, previous := Begin(current)
	if !rollback {
		return false
	}
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	target := Target(exe)
	if err := Restore(previous, target); err != nil {
		// 回滚没安排上：人卡在新版里比悄悄退回去更可诊断，让程序继续跑
		return false
	}
	return true
}

func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// copyTree 递归复制目录（不跟随符号链接：.app 里的链接在副本里保留为链接）。
func copyTree(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		switch {
		case info.IsDir():
			return os.MkdirAll(target, info.Mode().Perm())
		case info.Mode()&os.ModeSymlink != 0:
			link, err := os.Readlink(path)
			if err != nil {
				return err
			}
			return os.Symlink(link, target)
		default:
			return copyFile(path, target)
		}
	})
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}
