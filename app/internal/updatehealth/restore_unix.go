//go:build !windows

package updatehealth

import (
	"fmt"
	"os/exec"
	"runtime"
	"strings"
	"syscall"
)

// spawnRestore 起一个脱离会话的脚本：等本进程退出 → 用副本换回目标 → 启动它。
//
// 为什么必须是脚本：正在运行的 .app 不能替换自己（macOS 上连目录都不行），
// 而 updater 换包成功后就删掉了 .bak，所以只能由外部进程在退出后动手。
func spawnRestore(pid int, previous, target string) error {
	q := func(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
	open := "open -n "
	if runtime.GOOS == "linux" {
		open = "xdg-open "
	}
	script := fmt.Sprintf(
		"while kill -0 %d 2>/dev/null; do sleep 0.2; done; "+
			"rm -rf %s && cp -R %s %s && xattr -dr com.apple.quarantine %s 2>/dev/null; %s%s",
		pid, q(target), q(previous), q(target), q(target), open, q(target),
	)
	// 所有路径都经过 shellQuote 处理（单引号包裹，内部的 ' 已转义），
	// 不拼接任何外部输入；这是 upater 的 .bak 之外唯一能在进程退出后
	// 替换文件的办法。
	cmd := exec.Command("/bin/sh", "-c", script)
	// 独立会话：否则进程退出时这一串会被一起收掉
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, nil, nil
	return cmd.Start()
}
