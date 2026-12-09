//go:build !windows

package updatehealth

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
)

// spawnRestore 起一个脱离会话的脚本：等本进程退出 → 把上一版副本换回目标 → 启动它。
//
// 为什么必须是脚本：正在运行的 .app 不能替换自己（macOS 上连目录都不行），
// 而 updater 换包成功后就删掉了 .bak，所以只能由外部进程在退出后动手。
//
// 换回过程是原子的：先把副本拷到同卷临时名并校验，全部成功才把当前目标挪开、
// 把临时名换到位；任何一步失败都保留/恢复原目标并把日志写到 restore.log，
// 不留「目标已删、程序不存在」的半成品状态。
func spawnRestore(pid int, previous, target string) error {
	q := func(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
	open := "open -n "
	if runtime.GOOS == "linux" {
		open = "xdg-open "
	}
	configDir := filepath.Dir(filepath.Dir(previous))
	logPath := filepath.Join(configDir, "restore.log")
	script := "set -e; " +
		"exec >>" + q(logPath) + " 2>&1; " +
		"echo \"[restore] start $(date) pid=" + fmt.Sprint(pid) + "\"; " +
		"n=0; while kill -0 " + fmt.Sprint(pid) + " 2>/dev/null; do sleep 0.2; n=$((n+1)); if [ $n -gt 450 ]; then echo '[restore] wait timeout, proceeding'; break; fi; done; " +
		"tmp=" + q(target) + ".restore-tmp-$$; " +
		"old=" + q(target) + ".restore-old-$$; " +
		"rm -rf \"$tmp\" \"$old\"; " +
		"cp -R " + q(previous) + " \"$tmp\"; " +
		"if [ -d \"$tmp\" ]; then ls \"$tmp/Contents/MacOS\" >/dev/null 2>&1 || { echo '[restore] backup app has no Contents/MacOS, abort'; exit 1; }; else test -s \"$tmp\" || { echo '[restore] backup file empty, abort'; exit 1; }; fi; " +
		"had=0; if [ -e " + q(target) + " ]; then mv " + q(target) + " \"$old\"; had=1; fi; " +
		"if ! mv \"$tmp\" " + q(target) + "; then echo '[restore] swap failed, restoring old'; if [ \"$had\" = 1 ]; then mv \"$old\" " + q(target) + "; fi; exit 1; fi; " +
		"rm -rf \"$old\" || true; " +
		"xattr -dr com.apple.quarantine " + q(target) + " 2>/dev/null || true; " +
		"echo '[restore] swapped, launching'; " +
		open + q(target)
	// 所有路径都经过 shellQuote 处理（单引号包裹，内部的 ' 已转义），
	// 不拼接任何外部输入；这是 updater 的 .bak 之外唯一能在进程退出后
	// 替换文件的办法。
	cmd := exec.Command("/bin/sh", "-c", script)
	// 独立会话：否则进程退出时这一串会被一起收掉
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, nil, nil
	_ = os.MkdirAll(configDir, 0o700)
	return cmd.Start()
}
