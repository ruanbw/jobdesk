#!/bin/sh
# 组装 JobDesk.app：Go 二进制 + 内嵌前端 + 打包的 bun/pi 运行时
#   ./scripts/build-app.sh                 # 本机架构
#   ARCH=arm64 ./scripts/build-app.sh      # 指定架构（bun 也按该架构下载）
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

ARCH="${ARCH:-$(uname -m)}"
case "$ARCH" in
  x86_64|amd64) GOARCH=amd64 ;;
  arm64|aarch64) GOARCH=arm64 ;;
  *) echo "unsupported arch: $ARCH"; exit 1 ;;
esac

APP_NAME="JobDesk"
VERSION="${VERSION:-0.1.0}"
UPDATE_PUBKEY="${UPDATE_PUBKEY:-}"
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
  CGO_ENABLED=1 go build -tags production -trimpath -ldflags="$LDFLAGS" -o /tmp/jobdesk-bin .
else
  CGO_ENABLED=1 GOARCH="${GOARCH}" CC="clang -arch ${ARCH}" \
    go build -tags production -trimpath -ldflags="$LDFLAGS" -o /tmp/jobdesk-bin .
fi

echo "==> 4/4 组装 .app"
rm -rf "$OUT"
mkdir -p "$OUT/Contents/MacOS" "$OUT/Contents/Resources"
cp /tmp/jobdesk-bin "$OUT/Contents/MacOS/$APP_NAME"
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
