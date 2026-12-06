package update

// 更新节流与失败记忆。
//
// 一次更新包是 70MB 级（macOS thin 已经不含 runtime），发版一密集，自动检查
// 每轮都下一遍就变成持续吃流量；而某些失败（签名不符、目录不可写、被系统策略
// 拒绝）在同一台机器上重试一百次也一样，只会让用户每 6 小时被打扰一次。
//
// 所以两件事：
//   - 自动下载 24 小时最多一次（FetchEvery），手动点更新绕过；
//   - 某个版本在本机装不上，记下原因，自动流程跳过它，直到用户手动重试。

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"jobdesk/internal/atomicfile"
	"jobdesk/internal/config"

	"golang.org/x/mod/semver"
)

// FetchEvery 是两次"没人点击的自动下载"之间的最短间隔。
const FetchEvery = 24 * time.Hour

// appDir 是这些状态文件的目录；测试替换。
var appDir = config.Dir

var stateMu sync.Mutex

func statePath(name string) (string, error) {
	dir, err := appDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, name), nil
}

func fetchedPath() (string, error) { return statePath("update-fetched.json") }
func blockedPath() (string, error) { return statePath("update-blocked.json") }

type fetchedNote struct {
	At time.Time `json:"at"`
}

// FetchedAt 是上一次自动下载的时间，零值表示从没下过（或记录读不出来，
// 那时按"没下过"处理：宁可多下一次，也不要永远不下）。
func FetchedAt() time.Time {
	stateMu.Lock()
	defer stateMu.Unlock()
	p, err := fetchedPath()
	if err != nil {
		return time.Time{}
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return time.Time{}
	}
	var n fetchedNote
	if json.Unmarshal(raw, &n) != nil {
		return time.Time{}
	}
	return n.At
}

// NoteFetched 记下这次自动下载的时间。
func NoteFetched(at time.Time) {
	stateMu.Lock()
	defer stateMu.Unlock()
	p, err := fetchedPath()
	if err != nil {
		return
	}
	raw, err := json.Marshal(fetchedNote{At: at.UTC()})
	if err != nil {
		return
	}
	_ = atomicfile.WriteFile(p, raw, 0o600)
}

// FetchOpen 报告现在能不能自动下载：距上次已有 FetchEvery，或者时钟被往回调过
// （记录里的时间在"未来"会让下载永远被挡住，所以这种也算开口）。
func FetchOpen(last, now time.Time) bool {
	return last.IsZero() || now.Sub(last) >= FetchEvery || now.Before(last)
}

// Blocked 是一个在这台机器上装不上的版本，以及原因。
type Blocked struct {
	Version string    `json:"version"`
	Reason  string    `json:"reason"`
	At      time.Time `json:"at"`
}

// NoteBlocked 记下 version 在本机装不上，返回写入的记录。
func NoteBlocked(version, reason string) Blocked {
	b := Blocked{Version: version, Reason: reason, At: time.Now().UTC()}
	stateMu.Lock()
	defer stateMu.Unlock()
	if p, err := blockedPath(); err == nil {
		if raw, err := json.Marshal(b); err == nil {
			_ = atomicfile.WriteFile(p, raw, 0o600)
		}
	}
	return b
}

// ReadBlocked 是记录里那个装不上的版本；current 已经追平（用户手动装了新版）
// 时记录作废并清掉。
func ReadBlocked(current string) *Blocked {
	stateMu.Lock()
	defer stateMu.Unlock()
	p, err := blockedPath()
	if err != nil {
		return nil
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return nil
	}
	var b Blocked
	if json.Unmarshal(raw, &b) != nil || b.Version == "" || !newerVersion(b.Version, current) {
		_ = os.Remove(p)
		return nil
	}
	return &b
}

// newerVersion 报告 a 是否比 b 新。任一侧不是合法的 semver（例如本机是从源码
// 编出来的怪版本）时按"不更新"处理，不去瞎猜。
//
// golang.org/x/mod/semver 只认带 v 前缀的写法（v1.2.3），而 manifest 里的
// version 是不带 v 的（0.2.0），所以比较前先补上。
func newerVersion(a, b string) bool {
	a, b = withV(a), withV(b)
	if !semver.IsValid(a) || !semver.IsValid(b) {
		return false
	}
	return semver.Compare(a, b) > 0
}

func withV(v string) string {
	if strings.HasPrefix(v, "v") {
		return v
	}
	return "v" + v
}

// ClearBlocked 忘掉记录：用户要求再试一次，或者已经装上了。
func ClearBlocked() {
	stateMu.Lock()
	defer stateMu.Unlock()
	if p, err := blockedPath(); err == nil {
		_ = os.Remove(p)
	}
}
