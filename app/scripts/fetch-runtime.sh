#!/bin/sh
# 把 bun + pi 下载到 app/runtime（打进 .app 的 Resources，用户无需安装任何东西）
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIR="$ROOT/runtime"
PI_VERSION="${PI_VERSION:-1.8.0}"
mkdir -p "$DIR"

case "$(uname -m)" in
  x86_64) BUN_ASSET="bun-darwin-x64" ;;
  arm64)  BUN_ASSET="bun-darwin-aarch64" ;;
  *) echo "unsupported arch: $(uname -m)"; exit 1 ;;
esac

if [ ! -x "$DIR/bun" ]; then
  echo "downloading $BUN_ASSET"
  curl -sL -o /tmp/bun-runtime.zip "https://github.com/oven-sh/bun/releases/latest/download/$BUN_ASSET.zip"
  rm -rf /tmp/bun-runtime && mkdir -p /tmp/bun-runtime
  unzip -o -q /tmp/bun-runtime.zip -d /tmp/bun-runtime
  cp "/tmp/bun-runtime/$BUN_ASSET/bun" "$DIR/bun"
  chmod +x "$DIR/bun"
fi

if [ ! -f "$DIR/pi/dist/bundle/cli.js" ]; then
  echo "packing pi $PI_VERSION"
  rm -rf "$DIR/pi" && mkdir -p "$DIR/pi"
  (cd "$DIR/pi" && npm pack "@earendil-works/pi-coding-agent@$PI_VERSION" --silent >/dev/null && tar xzf ./*.tgz --strip-components=1 && rm -f ./*.tgz)
fi

echo "runtime ready: $DIR ($(du -sh "$DIR" | cut -f1))"
