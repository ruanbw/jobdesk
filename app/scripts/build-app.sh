#!/bin/sh
# 组装 JobDesk.app：Go 二进制 + 内嵌前端 + 打包的 bun/pi 运行时
#   ./scripts/build-app.sh                 # 本机架构
#   ARCH=arm64 ./scripts/build-app.sh      # 指定架构（bun 也按该架构下载）
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

ARCH="${ARCH:-$(uname -m)}"
# 归一 ARCH 本体：下面 clang -arch 与 runtime/bun-$ARCH 都按归一值取，别名只认输入
case "$ARCH" in
  x86_64|amd64) ARCH=x86_64; GOARCH=amd64 ;;
  arm64|aarch64) ARCH=arm64; GOARCH=arm64 ;;
  *) echo "unsupported arch: $ARCH"; exit 1 ;;
esac
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT INT TERM

APP_NAME="JobDesk"
VERSION="${VERSION:-0.1.0}"
printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$' || {
  echo "错误：VERSION '$VERSION' 不是合法语义化版本（例如 0.2.0）"
  exit 1
}
UPDATE_PUBKEY="${UPDATE_PUBKEY:-}"
# 无公钥构建等于无签名更新（main 已在服务层拒绝，但构建期更早拦住）：
# 本地调试专用口子是 ALLOW_UNSIGNED=1。
if [ -z "$UPDATE_PUBKEY" ] && [ "${ALLOW_UNSIGNED:-0}" != "1" ]; then
  echo "错误：没有 UPDATE_PUBKEY，拒绝打出无签名更新的构建（本地调试可用 ALLOW_UNSIGNED=1）"
  exit 1
fi
if [ -n "$UPDATE_PUBKEY" ] && [ "${#UPDATE_PUBKEY}" -ne 44 ]; then
  echo "错误：UPDATE_PUBKEY 应为 32 字节 ed25519 公钥的 base64（44 字符），实际长度 ${#UPDATE_PUBKEY}"
  exit 1
fi
LDFLAGS="-w -s -X main.version=${VERSION}"
if [ -n "$UPDATE_PUBKEY" ]; then
  LDFLAGS="$LDFLAGS -X main.updatePublicKey=${UPDATE_PUBKEY}"
fi
OUT="dist/${APP_NAME}.app"

echo "==> 1/4 运行时（bun + pi）"
ARCH="$ARCH" ./scripts/fetch-runtime.sh

echo "==> 2/4 前端"
(cd frontend && npm run build >/dev/null)

echo "==> 3/4 Go 二进制 (${GOARCH})"
# wails 的 macOS 后端需要 cgo；跨架构时用 clang 指定目标架构
if [ "${GOARCH}" = "$(go env GOHOSTARCH)" ]; then
  CGO_ENABLED=1 go build -tags production -trimpath -ldflags="$LDFLAGS" -o "$WORK/jobdesk-bin" .
else
  CGO_ENABLED=1 GOARCH="${GOARCH}" CC="clang -arch ${ARCH}" \
    go build -tags production -trimpath -ldflags="$LDFLAGS" -o "$WORK/jobdesk-bin" .
fi

echo "==> 4/4 组装 .app"
rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"
cp "$WORK/jobdesk-bin" "$OUT/Contents/MacOS/$APP_NAME"
# 图标：macOS 只认 .icns（Finder/Dock 不读 png）；appicon.png 更新过就先重新生成
if [ -f build/darwin/icons.icns ] && [ build/appicon.png -nt build/darwin/icons.icns ] && command -v wails3 >/dev/null 2>&1; then
  (cd build && wails3 generate icons -input appicon.png -macfilename darwin/icons.icns) >/dev/null 2>&1 || true
fi
if [ -f build/darwin/icons.icns ]; then
  cp build/darwin/icons.icns "$OUT/Contents/Resources/icons.icns"
  ICON_FILE=icons
else
  cp build/appicon.png "$OUT/Contents/Resources/appicon.png"
  ICON_FILE=appicon
fi
if [ "${THIN:-0}" = "1" ]; then
  echo "    （thin 包：不打包 runtime）"
else
  mkdir -p "$OUT/Contents/Resources/runtime"
  cp -R runtime/pi "$OUT/Contents/Resources/runtime/pi"
  cp "runtime/bun-$ARCH" "$OUT/Contents/Resources/runtime/bun"
fi

cat > "$OUT/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>JobDesk</string>
  <key>CFBundleIdentifier</key><string>com.ruanbw.jobdesk</string>
  <key>CFBundleExecutable</key><string>$APP_NAME</string>
  <key>CFBundleIconFile</key><string>$ICON_FILE</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST

# 内嵌的 bun 必须可执行，且整个包要 ad-hoc 签名才能在本机直接双击运行
chmod +x "$OUT/Contents/MacOS/$APP_NAME"
[ "${THIN:-0}" = "1" ] || chmod +x "$OUT/Contents/Resources/runtime/bun"
# 签名失败不能当 warning：未封签的包下载后会被 Gatekeeper 拦（「已损坏」），
# 而 wails updater 对 linker-signed-only 只记一条 note，问题会一路带到用户侧。
# 包内没有标准位置的嵌套 code bundle，所以不用已弃用的 --deep 签名。
codesign --force --sign - "$OUT"
codesign --verify --deep --strict "$OUT" || {
  echo "错误：codesign --verify 未通过，产物不可发布"
  exit 1
}

echo "done: $OUT ($(du -sh "$OUT" | cut -f1))"
