//go:build windows

package updatehealth

import (
	"fmt"
	"os/exec"
	"strings"
	"syscall"
)

// spawnRestore 起一个 PowerShell：等本进程退出 → 把当前 exe 挪开 → 副本换回 → 启动。
//
// Windows 不能删除正在运行的 exe，但可以改名；所以顺序是"挪开 → 拷回 → 启动"。
func spawnRestore(pid int, previous, target string) error {
	ps := fmt.Sprintf(
		`Wait-Process -Id %d -Timeout 90 -ErrorAction SilentlyContinue; `+
			`Start-Sleep -Milliseconds 500; `+
			`$t = %s; $p = %s; `+
			`if (Test-Path -LiteralPath $t) { Move-Item -LiteralPath $t -Destination ($t + ".replaced") -Force -ErrorAction SilentlyContinue }; `+
			`Copy-Item -LiteralPath $p -Destination $t -Force; `+
			`Start-Process -FilePath $t`,
		pid, psQuote(target), psQuote(previous),
	)
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps)
	// DETACHED_PROCESS：脚本活过本进程，且不弹窗口
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008}
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, nil, nil
	return cmd.Start()
}

// psQuote 把字符串包成 PowerShell 的单引号字面量（内部的 ' 用 ” 转义）。
func psQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}
