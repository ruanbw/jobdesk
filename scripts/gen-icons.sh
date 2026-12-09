#!/bin/sh
# 从 public/icon.svg 一处源文件生成全部图标产物：
#   public/icon/{16,32,48,96,128}.png  浏览器扩展图标
#   app/build/appicon.png              桌面端 1024 母图（wails3 由此生成 icns/ico/car）
#   app/build/appicon.icon/Assets/*     Icon Composer 资源
# 用法：pnpm icons
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC="$ROOT/public/icon.svg"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 只支持 macOS：缺工具时明说，免得只剩一堆红字找不到根源
for tool in qlmanage sips; do
  command -v "$tool" >/dev/null 2>&1 || { echo "需要 $tool（仅 macOS 可用）"; exit 1; }
done

# qlmanage 用 WebKit 渲染，先按大尺寸出图再缩到目标尺寸，小图标边缘更干净
render() {
  size=$1
  out=$2
  # 不吞 stderr：渲染失败要能看到原因
  qlmanage -t -s "$([ "$size" -lt 512 ] && echo 512 || echo "$size")" -o "$TMP" "$SRC" >/dev/null
  if [ ! -f "$TMP/icon.svg.png" ]; then
    echo "qlmanage 渲染失败：$SRC"
    exit 1
  fi
  sips -Z "$size" "$TMP/icon.svg.png" --out "$out" >/dev/null
}

for size in 16 32 48 96 128; do
  render "$size" "$ROOT/public/icon/$size.png"
done

render 1024 "$ROOT/app/build/appicon.png"
cp "$SRC" "$ROOT/app/build/appicon.icon/Assets/jobdesk_icon_vector.svg"

echo "✓ 图标已生成：public/icon/{16,32,48,96,128}.png + app/build/appicon.png"
