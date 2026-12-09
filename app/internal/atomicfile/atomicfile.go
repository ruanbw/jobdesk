// Package atomicfile 原子写文件：先写同目录临时文件并落盘，再 rename 覆盖目标。
//
// 为什么不直接用 google/renameio：它的 writefile.go / tempfile.go 带
// `//go:build !windows`，Windows 目标会直接编译失败（JobDesk 要发 Windows，
// 见 app/scripts/build-win.sh）。这里只保留我们实际用到的语义：
// 崩溃或并发读写不会留下半截文件，失败时目标文件保持原样。
//
// 与 renameio 的差别：
//   - 不支持 TempFile/Chmod 组合那种"先拿句柄后命名"的两阶段用法；
//   - 权限在 rename 之前显式设置（Windows 上 Chmod 只影响只读位，无副作用）。
package atomicfile

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
)

// WriteFile 把 data 原子写入 name：同目录临时文件 → fsync → rename。
// 目录不存在时返回错误（调用方通常已 MkdirAll）。
func WriteFile(name string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(name)
	f, err := os.CreateTemp(dir, "."+filepath.Base(name)+".tmp-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	cleanup := func() {
		f.Close()
		os.Remove(tmp)
	}

	if _, err := f.Write(data); err != nil {
		cleanup()
		return err
	}
	// 内容先落盘：rename 之后目标名就指向这份数据，断电不能再补。
	if err := f.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Chmod(tmp, perm); err != nil {
		os.Remove(tmp)
		return err
	}
	// os.Rename 在 Windows 上也会替换已存在的目标文件（MOVEFILE_REPLACE_EXISTING）。
	if err := os.Rename(tmp, name); err != nil {
		os.Remove(tmp)
		return errors.Join(err, nil)
	}
	// 目录项落盘：仅文件 Sync 不够，断电后 rename 结果可能消失、回退到旧文件。
	// Windows 不支持目录 fsync，跳过。
	if runtime.GOOS != "windows" {
		if d, err := os.Open(dir); err == nil {
			_ = d.Sync()
			_ = d.Close()
		}
	}
	return nil
}
