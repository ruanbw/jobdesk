package updatehealth

import (
	"os"
	"path/filepath"
	"testing"
)

// withTempDir 把状态/副本目录换到临时目录。
func withTempDir(t *testing.T) string {
	t.Helper()
	d := t.TempDir()
	prev := dir
	dir = func() (string, error) { return d, nil }
	t.Cleanup(func() { dir = prev })
	return d
}

// seedPrevious 造一份"上一版"副本并把状态里的 Previous 指过去。
func seedPrevious(t *testing.T, base, version string) string {
	t.Helper()
	pdir := filepath.Join(base, "previous")
	if err := os.MkdirAll(pdir, 0o755); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(pdir, "JobDesk.exe")
	if err := os.WriteFile(p, []byte("old build"), 0o755); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	st := readLocked()
	st.Version = version
	st.Previous = p
	writeLocked(st)
	mu.Unlock()
	return p
}

func TestBeginCountsFailedBoots(t *testing.T) {
	base := withTempDir(t)
	seedPrevious(t, base, "0.2.0")

	// 新版第一次启动：换版本从零算
	if rb, _ := Begin("0.3.0"); rb {
		t.Fatal("第一次启动不该回滚")
	}
	for i := range maxAttempts {
		if rb, _ := Begin("0.3.0"); rb {
			t.Fatalf("第 %d 次失败启动还不该回滚（阈值 %d）", i+2, maxAttempts)
		}
	}
	if st := Read(); st.Attempts != maxAttempts {
		t.Fatalf("attempts = %d，想要 %d", st.Attempts, maxAttempts)
	}

	// 再失败一次：超过阈值，且上一版副本还在 → 回滚
	rb, previous := Begin("0.3.0")
	if !rb {
		t.Fatal("超过阈值且副本存在时应当回滚")
	}
	if previous == "" {
		t.Fatal("回滚应当带上副本路径")
	}
}

func TestBeginWithoutPreviousDoesNotLoop(t *testing.T) {
	withTempDir(t)

	// 没有副本可回滚：计数会在阈值之上归零再来，不会每轮都触发一次
	for i := range maxAttempts + 3 {
		if rb, _ := Begin("0.3.0"); rb {
			t.Fatalf("第 %d 次启动：没有副本时不该回滚", i+1)
		}
	}
	if st := Read(); st.Attempts > maxAttempts+1 {
		t.Fatalf("没有副本时计数不该一直累加，实际 %d", st.Attempts)
	}
}

func TestMarkHealthyResetsAndDropsPrevious(t *testing.T) {
	base := withTempDir(t)
	seedPrevious(t, base, "0.2.0")
	for range maxAttempts {
		Begin("0.3.0")
	}

	MarkHealthy("0.3.0")
	st := Read()
	if !st.Healthy || st.Attempts != 0 {
		t.Fatalf("标记健康后状态不对: %+v", st)
	}
	if st.Previous != "" {
		t.Errorf("健康之后不该再留着回滚副本: %q", st.Previous)
	}
	if _, err := os.Stat(filepath.Join(base, "previous")); !os.IsNotExist(err) {
		t.Error("previous 目录应当被清掉（macOS 上一份 .app 近 200MB）")
	}
	// 健康之后不会再被判定为需要回滚
	for i := range maxAttempts + 2 {
		if rb, _ := Begin("0.3.0"); rb {
			t.Fatalf("第 %d 次启动：已经健康的版本不该回滚", i+1)
		}
	}
}

func TestKeepPreviousCopiesAndRecords(t *testing.T) {
	base := withTempDir(t)

	target := filepath.Join(t.TempDir(), "JobDesk.exe")
	if err := os.WriteFile(target, []byte("current build"), 0o755); err != nil {
		t.Fatal(err)
	}
	got, err := KeepPrevious("0.2.0", target)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(got) != filepath.Join(base, "previous") {
		t.Errorf("副本位置 = %q", got)
	}
	raw, err := os.ReadFile(got)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != "current build" {
		t.Errorf("副本内容 = %q", raw)
	}
	if st := Read(); st.Previous != got {
		t.Errorf("状态里的 Previous = %q，想要 %q", st.Previous, got)
	}

	// 再来一次（下一次更新）：旧副本被换掉，不会堆积
	if err := os.WriteFile(target, []byte("v2"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := KeepPrevious("0.3.0", target); err != nil {
		t.Fatal(err)
	}
	if raw, err := os.ReadFile(got); err != nil || string(raw) != "v2" {
		t.Errorf("副本应当被新的一份覆盖，实际 %q (%v)", raw, err)
	}
}

func TestKeepPreviousCopiesDirectory(t *testing.T) {
	withTempDir(t)
	app := filepath.Join(t.TempDir(), "JobDesk.app")
	if err := os.MkdirAll(filepath.Join(app, "Contents", "MacOS"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(app, "Contents", "MacOS", "JobDesk"), []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	got, err := KeepPrevious("0.2.0", app)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(got, "Contents", "MacOS", "JobDesk")); err != nil {
		t.Errorf(".app 没有整包复制: %v", err)
	}
}

func TestTarget(t *testing.T) {
	cases := []struct{ in, want string }{
		{"/Applications/JobDesk.app/Contents/MacOS/JobDesk", "/Applications/JobDesk.app"},
		{"/opt/JobDesk.app", "/opt/JobDesk.app"},
		{`C:\Users\me\AppData\Local\Programs\JobDesk\JobDesk.exe`, `C:\Users\me\AppData\Local\Programs\JobDesk\JobDesk.exe`},
		{"/usr/local/bin/jobdesk", "/usr/local/bin/jobdesk"},
	}
	for _, c := range cases {
		if got := Target(c.in); got != c.want {
			t.Errorf("Target(%q) = %q，想要 %q", c.in, got, c.want)
		}
	}
}

func TestRestoreNeedsPrevious(t *testing.T) {
	withTempDir(t)
	if err := Restore("", "/tmp/target"); err == nil {
		t.Error("没有副本路径时应当报错")
	}
	if err := Restore(filepath.Join(t.TempDir(), "missing"), "/tmp/target"); err == nil {
		t.Error("副本不存在时应当报错")
	}
}

// 健康标记只清调度时那一份副本：窗口内 KeepPrevious 整体换了新副本（同路径、时间更新）时不能删新副本。
func TestMarkHealthyKeepsNewerPrevious(t *testing.T) {
	base := withTempDir(t)
	seedPrevious(t, base, "0.2.0")
	Begin("0.3.0")

	// 模拟窗口内刚备好的新副本：同路径但 PreviousAt 已更新（MarkHealthySoon 调度时捕获的是旧值）
	mu.Lock()
	st := readLocked()
	st.PreviousAt = 9999999999999
	writeLocked(st)
	mu.Unlock()

	// 调度快照是旧 PreviousAt=0 —— 定时器回调发现副本被换过应保留新副本
	markHealthyIfPreviousUnchanged("0.3.0", st.Previous, 0)
	after := Read()
	if after.Previous == "" {
		t.Fatal("窗口内新备的副本不该被健康标记删除")
	}
	if _, err := os.Stat(filepath.Join(base, "previous")); err != nil {
		t.Fatalf("新副本目录应保留: %v", err)
	}
}

// 空壳备份（只有顶层目录）必须拒绝回滚，防把目标换成起不来的空包。
func TestValidateBackupExecutableRejectsEmptyShell(t *testing.T) {
	dir := t.TempDir()
	shell := filepath.Join(dir, "JobDesk.app")
	if err := os.MkdirAll(shell, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := validateBackupExecutable(shell); err == nil {
		t.Fatal("空壳 .app 应被拒绝")
	}
	// 补上 Contents/MacOS 可执行文件后应放行
	macOSDir := filepath.Join(shell, "Contents", "MacOS")
	if err := os.MkdirAll(macOSDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(macOSDir, "JobDesk"), []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := validateBackupExecutable(shell); err != nil {
		t.Fatalf("完整 .app 应放行: %v", err)
	}
}
