#!/bin/sh
# 把 bun + pi 下载到 app/runtime（打进 .app 的 Resources，用户无需安装任何东西）
#
# bun 会被 main.go 直接执行（用来跑 pi agent），是发布产物的一部分，也是供应链入口。
# 因此版本必须固定、内容必须校验：用 `latest` 会导致同一个 VERSION 隔周重跑打出
# 不同字节的包，上游资产被替换就等于在所有用户机上执行任意代码。
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIR="$ROOT/runtime"
PI_VERSION="${PI_VERSION:-1.8.0}"
BUN_VERSION="${BUN_VERSION:-1.4.5}"
CHECKSUMS="$ROOT/scripts/runtime-checksums.txt"
mkdir -p "$DIR"

ARCH="${ARCH:-$(uname -m)}"
case "$ARCH" in
  x86_64) BUN_ASSET="bun-darwin-x64" ;;
  arm64)  BUN_ASSET="bun-darwin-aarch64" ;;
  *) echo "unsupported arch: $ARCH"; exit 1 ;;
esac

BUN_TARGET="$DIR/bun-$ARCH"
if [ ! -x "$BUN_TARGET" ]; then
  echo "downloading $BUN_ASSET (bun $BUN_VERSION)"
  curl -fsSL --retry 3 --retry-delay 2 -o /tmp/bun-runtime.zip \
    "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${BUN_ASSET}.zip"
  rm -rf /tmp/bun-runtime && mkdir -p /tmp/bun-runtime
  unzip -o -q /tmp/bun-runtime.zip -d /tmp/bun-runtime
  cp "/tmp/bun-runtime/$BUN_ASSET/bun" "$BUN_TARGET"
  chmod +x "$BUN_TARGET"
fi

# 解压后的二进制与 runtime-checksums.txt 不一致就中止：宁可构建失败，
# 也不要打包一个来路不明的可执行文件。
if [ -f "$CHECKSUMS" ]; then
  expected=$(awk -v name="bun-$ARCH" '$2 == name { print $1 }' "$CHECKSUMS")
  if [ -z "$expected" ]; then
    echo "缺少 bun-$ARCH 的校验值：请更新 $CHECKSUMS"
    exit 1
  fi
  actual=$(shasum -a 256 "$BUN_TARGET" | cut -d' ' -f1)
  if [ "$actual" != "$expected" ]; then
    echo "bun 校验失败：bun-$ARCH 实际 $actual，期望 $expected（版本不符或上游资产被替换）"
    exit 1
  fi
fi

# 本机开发用：runtime/bun 指向当前架构
ln -sf "bun-$ARCH" "$DIR/bun"

if [ ! -f "$DIR/pi/dist/bundle/cli.js" ]; then
  echo "packing pi $PI_VERSION"
  rm -rf "$DIR/pi" && mkdir -p "$DIR/pi"
  (cd "$DIR/pi" && npm pack "@earendil-works/pi-coding-agent@$PI_VERSION" --silent >/dev/null && tar xzf ./*.tgz --strip-components=1 && rm -f ./*.tgz)
fi

echo "runtime ready: $DIR ($(du -sh "$DIR" | cut -f1))"
