#!/bin/sh
# 把 bun + pi 下载到 app/runtime（macOS 打进 .app 的 Resources，Windows 放在 exe 旁边，用户无需安装任何东西）
#
# bun 会被 main.go 直接执行（用来跑 pi agent），是发布产物的一部分，也是供应链入口。
# 因此版本必须固定、内容必须校验：用 `latest` 会导致同一个 VERSION 隔周重跑打出
# 不同字节的包，上游资产被替换就等于在所有用户机上执行任意代码。
#
# 目标平台由 OS 决定（默认当前系统），跨平台打包时显式传：
#   OS=windows ARCH=x86_64 ./scripts/fetch-runtime.sh
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIR="$ROOT/runtime"
PI_VERSION="${PI_VERSION:-1.8.0}"
BUN_VERSION="${BUN_VERSION:-1.4.5}"
CHECKSUMS="$ROOT/scripts/runtime-checksums.txt"
# 与 internal/update/runtime.go 里的 runtimeVersionFile 一致
runtimeVersionFile="VERSION"
mkdir -p "$DIR"

OS_NAME="${OS:-$(uname -s | tr '[:upper:]' '[:lower:]')}"
case "$OS_NAME" in
  darwin) OS_TAG=darwin ;;
  windows|mingw*|msys*|cygwin*) OS_TAG=windows ;;
  *) echo "unsupported os: $OS_NAME"; exit 1 ;;
esac

ARCH="${ARCH:-$(uname -m)}"
case "$ARCH" in
  x86_64|amd64) ARCH=x86_64 ;;
  arm64|aarch64) ARCH=arm64 ;;
  *) echo "unsupported arch: $ARCH"; exit 1 ;;
esac

# BUN_ASSET: 上游资产名；BUN_INNER: zip 里的可执行文件名；BUN_LOCAL: runtime/ 下的文件名
case "$OS_TAG:$ARCH" in
  darwin:x86_64) BUN_ASSET="bun-darwin-x64"; BUN_INNER="bun"; BUN_LOCAL="bun-x86_64" ;;
  darwin:arm64) BUN_ASSET="bun-darwin-aarch64"; BUN_INNER="bun"; BUN_LOCAL="bun-arm64" ;;
  windows:x86_64) BUN_ASSET="bun-windows-x64"; BUN_INNER="bun.exe"; BUN_LOCAL="bun-windows-x64.exe" ;;
  windows:arm64)
    # bun 1.4.5 没有 Windows arm64 资产（bun-windows-arm64.zip 是 404）。
    # 等上游出了再支持；在那之前 Windows 只发 amd64。
    echo "bun $BUN_VERSION 没有 Windows arm64 构建"
    exit 1
    ;;
  *) echo "unsupported target: $OS_TAG/$ARCH"; exit 1 ;;
esac

BUN_TARGET="$DIR/$BUN_LOCAL"
if [ ! -x "$BUN_TARGET" ]; then
  echo "downloading $BUN_ASSET (bun $BUN_VERSION)"
  curl -fsSL --retry 3 --retry-delay 2 -o /tmp/bun-runtime.zip \
    "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${BUN_ASSET}.zip"
  rm -rf /tmp/bun-runtime && mkdir -p /tmp/bun-runtime
  unzip -o -q /tmp/bun-runtime.zip -d /tmp/bun-runtime
  cp "/tmp/bun-runtime/$BUN_ASSET/$BUN_INNER" "$BUN_TARGET"
  chmod +x "$BUN_TARGET"
fi

# 解压后的二进制与 runtime-checksums.txt 不一致就中止：宁可构建失败，
# 也不要打包一个来路不明的可执行文件。
if [ -f "$CHECKSUMS" ]; then
  expected=$(awk -v name="$BUN_LOCAL" '$2 == name { print $1 }' "$CHECKSUMS")
  if [ -z "$expected" ]; then
    echo "缺少 $BUN_LOCAL 的校验值：请更新 $CHECKSUMS"
    exit 1
  fi
  actual=$(shasum -a 256 "$BUN_TARGET" | cut -d' ' -f1)
  if [ "$actual" != "$expected" ]; then
    echo "bun 校验失败：$BUN_LOCAL 实际 $actual，期望 $expected（版本不符或上游资产被替换）"
    exit 1
  fi
fi

# 本机开发用：runtime/bun 指向当前架构（Windows 上由 build-win.sh 复制成 bun.exe，不用软链）
if [ "$OS_TAG" = darwin ]; then
  ln -sf "$BUN_LOCAL" "$DIR/bun"
fi

if [ ! -f "$DIR/pi/dist/bundle/cli.js" ]; then
  echo "packing pi $PI_VERSION"
  rm -rf "$DIR/pi" && mkdir -p "$DIR/pi"
  (cd "$DIR/pi" && npm pack "@earendil-works/pi-coding-agent@$PI_VERSION" --silent >/dev/null && tar xzf ./*.tgz --strip-components=1 && rm -f ./*.tgz)
fi

# 运行时版本标识：客户端拿它与清单里的 runtime.version 逐字比较，
# 不同就说明该换运行时了（应用更新包里不带 runtime）。
printf 'bun%s+pi%s\n' "$BUN_VERSION" "$PI_VERSION" > "$DIR/$runtimeVersionFile"

echo "runtime ready: $DIR ($(du -sh "$DIR" | cut -f1))"
