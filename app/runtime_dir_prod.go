//go:build production

package main

// devBundledRuntime 生产构建没有额外的运行时候选：只认包内 Resources/runtime
// 与 exe 旁边的 runtime/（见 bundledRuntimeDir）。
func devBundledRuntime(string) string { return "" }

// devRuntimeInPlace 生产构建照旧把 bundled 运行时复制到 app data 再跑。
const devRuntimeInPlace = false
