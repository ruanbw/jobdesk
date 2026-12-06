//go:build production

package main

import "embed"

// 生产构建（wails3 build / task build）内嵌前端产物。Taskfile 的 build 任务会先跑
// build:frontend，所以 -tags production 时 dist 必然存在（见 app/frontend/dist）。
//
//go:embed all:frontend/dist
var assets embed.FS
