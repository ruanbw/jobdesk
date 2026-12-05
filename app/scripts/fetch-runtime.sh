#!/bin/sh
# 把 bun + pi 下载到 app/runtime（打进 .app 的 Resources，用户无需安装任何东西）
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIR="$ROOT/runtime"
PI_VERSION="${PI_VERSION:-1.8.0}"
mkdir -p "$DIR"

ARCH="${ARCH:-$(uname -m)}"
case "$ARCH" in
  x86_64) BUN_ASSET="bun-darwin-x64" ;;
  arm64)  BUN_ASSET="bun-darwin-aarch64" ;;
  *) echo "unsupported arch: $ARCH"; exit 1 ;;
esac

BUN_TARGET="$DIR/bun-$ARCH"
if [ ! -x "$BUN_TARGET" ]; then
  echo "downloading $BUN_ASSET"
  curl -sL -o /tmp/bun-runtime.zip "https://github.com/oven-sh/bun/releases/latest/download/$BUN_ASSET.zip"
  rm -rf /tmp/bun-runtime && mkdir -p /tmp/bun-runtime
  unzip -o -q /tmp/bun-runtime.zip -d /tmp/bun-runtime
  cp "/tmp/bun-runtime/$BUN_ASSET/bun" "$BUN_TARGET"
  chmod +x "$BUN_TARGET"
fi

# 本机开发用：runtime/bun 指向当前架构
ln -sf "bun-$ARCH" "$DIR/bun"

if [ ! -f "$DIR/pi/dist/bundle/cli.js" ]; then
  echo "packing pi $PI_VERSION"
  rm -rf "$DIR/pi" && mkdir -p "$DIR/pi"
  (cd "$DIR/pi" && npm pack "@earendil-works/pi-coding-agent@$PI_VERSION" --silent >/dev/null && tar xzf ./*.tgz --strip-components=1 && rm -f ./*.tgz)
fi

echo "runtime ready: $DIR ($(du -sh "$DIR" | cut -f1))"
