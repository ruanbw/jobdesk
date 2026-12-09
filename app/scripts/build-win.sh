#!/bin/sh
# 组装 Windows 产物：dist/win/JobDesk.exe（+ runtime/，除非 THIN=1）
#
#   VERSION=0.2.0 UPDATE_PUBKEY=<base64> ./scripts/build-win.sh
#   THIN=1 ... ./scripts/build-win.sh        # 只出 exe（更新包用）
#
# 与 build-app.sh 的分工：macOS 把前端、runtime 都塞进 .app；Windows 是一个 exe
# 加同目录的 runtime/。更新时 Wails 只替换这一个 exe（zip 里只能有一个顶层条目），
# runtime/ 原地不动——所以 Windows 的正式更新包是 THIN。
#
# 在 macOS/Linux 上交叉编译即可（Wails v3 的 Windows 后端不需要 cgo）：
#   GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

VERSION="${VERSION:-0.1.0}"
printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$' || {
  echo "错误：VERSION '$VERSION' 不是合法语义化版本（例如 0.2.0）"
  exit 1
}
UPDATE_PUBKEY="${UPDATE_PUBKEY:-}"
if [ -z "$UPDATE_PUBKEY" ] && [ "${ALLOW_UNSIGNED:-0}" != "1" ]; then
  echo "错误：没有 UPDATE_PUBKEY，拒绝打出无签名更新的构建（本地调试可用 ALLOW_UNSIGNED=1）"
  exit 1
fi
if [ -n "$UPDATE_PUBKEY" ] && [ "${#UPDATE_PUBKEY}" -ne 44 ]; then
  echo "错误：UPDATE_PUBKEY 应为 32 字节 ed25519 公钥的 base64（44 字符），实际长度 ${#UPDATE_PUBKEY}"
  exit 1
fi
OUT="dist/win"
GOARCH_TARGET=amd64

LDFLAGS="-w -s -H windowsgui -X main.version=${VERSION}"
# -H windowsgui：不加就会在双击时先弹一个控制台窗口。
# 代价是没有 os.Stdout/Stderr 可见输出，日志要看 app.log。
if [ -n "$UPDATE_PUBKEY" ]; then
  LDFLAGS="$LDFLAGS -X main.updatePublicKey=${UPDATE_PUBKEY}"
fi

echo "==> 1/4 运行时（bun + pi，windows/amd64）"
if [ "${THIN:-0}" = "1" ]; then
  echo "    （thin 包：不打包 runtime）"
else
  OS=windows ARCH=x86_64 ./scripts/fetch-runtime.sh
fi

echo "==> 2/4 前端"
(cd frontend && npm run build >/dev/null)

echo "==> 3/4 Windows 资源（图标 + 版本信息）"
# .syso 必须放在 main 包目录里才会被 go build 收进去；用 trap 保证不残留
# （残留的旧 .syso 会把上一次的图标/版本号悄悄编进后面的构建）。
SYSO="$ROOT/rsrc_windows_${GOARCH_TARGET}.syso"
trap 'rm -f "'"$SYSO"'"' EXIT INT TERM
INFO_TMP=$(mktemp)
trap 'rm -f "'"$SYSO"'" "'"$INFO_TMP"'"' EXIT INT TERM
# wails 模板里的 info.json 固定写 0.1.0，这里按实际 VERSION 生成一份临时副本
sed -e "s/\"file_version\": *\"[^\"]*\"/\"file_version\": \"${VERSION}\"/" \
    -e "s/\"product_version\": *\"[^\"]*\"/\"product_version\": \"${VERSION}\"/" \
    -e "s/\"FileVersion\": *\"[^\"]*\"/\"FileVersion\": \"${VERSION}\"/" \
    -e "s/\"ProductVersion\": *\"[^\"]*\"/\"ProductVersion\": \"${VERSION}\"/" \
    build/windows/info.json > "$INFO_TMP"
if command -v wails3 >/dev/null 2>&1; then
  wails3 generate syso -arch "$GOARCH_TARGET" \
    -icon build/windows/icon.ico \
    -manifest build/windows/wails.exe.manifest \
    -info "$INFO_TMP" \
    -out "$SYSO" >/dev/null
else
  echo "警告：没有 wails3，exe 不会带图标和版本信息（不影响运行）"
fi

echo "==> 4/4 Go 二进制（windows/${GOARCH_TARGET}）"
mkdir -p "$OUT"
CGO_ENABLED=0 GOOS=windows GOARCH="$GOARCH_TARGET" \
  go build -tags production -trimpath -ldflags="$LDFLAGS" -o "$OUT/JobDesk.exe" .

if [ "${THIN:-0}" = "1" ]; then
  rm -rf "$OUT/runtime"
else
  mkdir -p "$OUT/runtime"
  cp "runtime/bun-windows-x64.exe" "$OUT/runtime/bun.exe"
  rm -rf "$OUT/runtime/pi"
  cp -R runtime/pi "$OUT/runtime/pi"
fi

echo "done: $OUT ($(du -sh "$OUT" | cut -f1))"
