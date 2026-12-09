//go:build windows

package updatehealth

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// spawnRestore 起一个 PowerShell：等本进程退出 → 把上一版副本换回目标 → 启动它。
//
// Windows 不能删除正在运行的 exe，但可以改名；所以顺序是"挪开 → 换回 → 启动"。
// 每一步都检查结果并写日志：拷贝先落临时名并校验存在，换位失败就把旧的挪回来，
// 不再静默继续到「启动回坏版本」的死循环。
func spawnRestore(pid int, previous, target string) error {
	configDir := filepath.Dir(filepath.Dir(previous))
	logPath := filepath.Join(configDir, "restore.log")
	_ = os.MkdirAll(configDir, 0o700)
	psLog := psQuote(logPath)
	ps := fmt.Sprintf(
		`$ErrorActionPreference = 'Stop'; `+
			`function Log($m) { Add-Content -LiteralPath %s -Value ("[restore] " + $m) }; `+
			`try { `+
			`Log ("start pid=%d"); `+
			`$deadline = (Get-Date).AddSeconds(90); `+
			`while ((Get-Process -Id %d -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Milliseconds 200 }; `+
			`Start-Sleep -Milliseconds 500; `+
			`$t = %s; $p = %s; `+
			`$tmp = $t + ".restore-tmp-" + $PID; $old = $t + ".restore-old-" + $PID; `+
			`if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }; `+
			`Copy-Item -LiteralPath $p -Destination $tmp -Recurse -Force; `+
			`if (-not (Test-Path -LiteralPath $tmp)) { throw "copy failed" }; `+
			`$had = $false; `+
			`if (Test-Path -LiteralPath $t) { Move-Item -LiteralPath $t -Destination $old -Force; $had = $true }; `+
			`try { Move-Item -LiteralPath $tmp -Destination $t -Force } catch { if ($had) { Move-Item -LiteralPath $old -Destination $t -Force }; throw }; `+
			`if (Test-Path -LiteralPath $old) { try { Remove-Item -LiteralPath $old -Recurse -Force } catch { Log ("cleanup old failed (ignored): " + $_.Exception.Message) } }; `+
			`Log "swapped, launching"; `+
			`Start-Process -FilePath $t `+
			`} catch { Log ("FAILED: " + $_.Exception.Message) }`,
		psLog, pid, pid, psQuote(target), psQuote(previous),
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
