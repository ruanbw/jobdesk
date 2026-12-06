#!/bin/sh
# 生成一次 GitHub Release 的全部资产：
#   full 包（首次安装，含 runtime）、thin 包（增量更新）、latest.json（含签名）、checksums.txt
#
#   VERSION=0.2.0 SIGNING_KEY=dist/keys/signing.key ./scripts/release.sh
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

VERSION="${VERSION:?用法: VERSION=0.2.0 SIGNING_KEY=<pem> [NOTES=...] ./scripts/release.sh}"
SIGNING_KEY="${SIGNING_KEY:?需要 ed25519 私钥路径（go run ./cmd/sign-release -genkey dist/keys）}"
NOTES="${NOTES:-}"
UPDATE_PUBKEY="${UPDATE_PUBKEY:-$(cat dist/keys/signing.pub 2>/dev/null || true)}"
# 公钥为空时 main.go 会把 updatePublicKey 留成空串，安装端只校 sha256、不验
# ed25519 签名——签名清单形同虚设。发布构建必须显式带上公钥。
if [ -z "$UPDATE_PUBKEY" ]; then
  echo "错误：没有 updatePublicKey。"
  echo "缺少 dist/keys/signing.pub 时 build-app.sh 会把公钥留空，安装端就不验签名。"
  echo "请用 UPDATE_PUBKEY=<base64 公钥> 显式指定，或先跑 sign-release -genkey。"
  exit 1
fi
OUT="dist/release"

rm -rf "$OUT"
mkdir -p "$OUT"

ARCHS="${ARCHS:-x86_64 arm64}"
for ARCH in $ARCHS; do
  echo "==> 构建 darwin/$ARCH"
  # 不要把构建输出栗掉：codesign / 图标 / 运行时校验的失败与警告都在这里
  ARCH="$ARCH" VERSION="$VERSION" UPDATE_PUBKEY="$UPDATE_PUBKEY" ./scripts/build-app.sh

  # --norsrc：不加这个，zip 里会有 ._* AppleDouble 条目，解压后破坏 codesign 封印，
  # updater 会判定 "bundle failed signature verification" 并回滚
  # 首次安装包（含 runtime）
  (cd dist && ditto -c -k --norsrc --keepParent JobDesk.app "$ROOT/$OUT/jobdesk_${VERSION}_darwin_${ARCH}_full.zip")

  # 增量包（不含 runtime）：单独构建，签名覆盖最终内容
  THIN=1 ARCH="$ARCH" VERSION="$VERSION" UPDATE_PUBKEY="$UPDATE_PUBKEY" ./scripts/build-app.sh
  (cd dist && ditto -c -k --norsrc --keepParent JobDesk.app "$ROOT/$OUT/jobdesk_${VERSION}_darwin_${ARCH}.zip")
done

echo "==> 生成更新清单"
ARGS=""
for ARCH in $ARCHS; do
  case "$ARCH" in
    x86_64) GOARCH=amd64 ;;
    arm64) GOARCH=arm64 ;;
  esac
  ARGS="$ARGS darwin/$GOARCH/$OUT/jobdesk_${VERSION}_darwin_${ARCH}.zip"
done

# shellcheck disable=SC2086
go run ./cmd/sign-release -key "$SIGNING_KEY" -version "$VERSION" -notes "$NOTES" \
  -base-url "https://github.com/ruanbw/jobdesk/releases/download/v${VERSION}" \
  -out "$OUT/latest.json" $ARGS

(cd "$OUT" && shasum -a 256 ./*.zip > checksums.txt)

echo "==> 资产"
ls -lh "$OUT"

# 自动同步更新源：靠手工 cp 时，忘了这一步就会出现「新版本已上传、feed 还是旧的」
# （检查更新毫无反应），而手工把 version 改了又忘了填 artifacts 时客户端会直接报错。
cp "$OUT/latest.json" "$ROOT/../updates/latest.json"
echo "已同步更新源：updates/latest.json（记住一起提交）"

echo
echo "发布：gh release create v${VERSION} $OUT/*.zip $OUT/latest.json $OUT/checksums.txt --notes \"$NOTES\""
echo "然后提交 updates/latest.json（GitHub Pages / raw.githubusercontent 指向它）"
