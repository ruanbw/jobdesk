//go:build !production

package main

import "path/filepath"

// devBundledRuntime 返回开发构建额外要尝试的内置运行时目录。
// wails3 dev 的可执行文件在 bin/JobDesk.dev.app/Contents/MacOS 下，那个包只带图标，
// 不带 runtime；仓库里的 app/runtime 正好在往上四层，所以开发构建直接用它。
func devBundledRuntime(exeDir string) string {
	return filepath.Join(exeDir, "..", "..", "..", "..", "runtime")
}

// devRuntimeInPlace 开发构建就地使用 bundled 运行时：既不把 316 MB 复制到 app data，
// 也不会用上那里的旧副本，改仓库里的 pi 立即生效。
const devRuntimeInPlace = true
