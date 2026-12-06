//go:build !production

package main

import "embed"

// 开发 / 测试构建不内嵌前端：wails3 dev 由 FRONTEND_DEVSERVER_URL 指向 vite devserver，
// 而 go build / go test / go vet 不依赖 frontend/dist 是否存在（干净 clone 直接可跑）。
var assets embed.FS
