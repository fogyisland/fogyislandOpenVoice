#!/usr/bin/env bash
# Bundle a minimal Node.js LTS runtime into ./node (runtime only by default).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_DIR="$ROOT/node"
MAJOR="$(tr -d 'v\r\n ' < "$ROOT/.nvmrc" 2>/dev/null || echo 24)"
WITH_NPM=0
for arg in "$@"; do
  case "$arg" in
    --with-npm) WITH_NPM=1 ;;
    v*) VERSION_ARG="$arg" ;;
  esac
done

if [ -z "${VERSION_ARG:-}" ]; then
  echo "查询 Node v$MAJOR 最新 LTS 版本…"
  VERSION="$(curl -fsSL https://nodejs.org/dist/index.json \
    | grep -o "\"version\":\"v$MAJOR[^\"]*\",\"lts\":\"[^\"]*\"" \
    | head -n 1 | grep -o "v$MAJOR[^\"]*" || true)"
else
  VERSION="$VERSION_ARG"
fi

if [ -z "${VERSION:-}" ]; then
  echo "找不到 Node v$MAJOR 的 LTS 版本，请用 --with-npm 之外的显式版本号重试。" >&2
  exit 1
fi

case "$(uname -s)" in
  Darwin) PLATFORM=darwin ;;
  Linux) PLATFORM=linux ;;
  *) echo "仅支持 macOS / Linux；Windows 请使用 scripts/bundle-node.ps1" >&2; exit 1 ;;
esac

case "$(uname -m)" in
  x86_64|amd64) ARCH=x64 ;;
  arm64|aarch64) ARCH=arm64 ;;
  *) echo "不支持的架构：$(uname -m)" >&2; exit 1 ;;
esac

ARCHIVE="node-$VERSION-$PLATFORM-$ARCH.tar.xz"
WORK="$(mktemp -d)"
echo "下载 $VERSION（$PLATFORM-$ARCH）…"
curl -fsSL "https://nodejs.org/dist/$VERSION/$ARCHIVE" -o "$WORK/$ARCHIVE"
tar -xJf "$WORK/$ARCHIVE" -C "$WORK"
SOURCE="$WORK/node-$VERSION-$PLATFORM-$ARCH"

rm -rf "$NODE_DIR"
mkdir -p "$NODE_DIR"
mkdir -p "$NODE_DIR/bin"
cp "$SOURCE/bin/node" "$NODE_DIR/bin/node"
cp "$SOURCE/LICENSE" "$NODE_DIR/LICENSE"

if [ "$WITH_NPM" -eq 1 ]; then
  cp "$SOURCE/bin/npm" "$SOURCE/bin/npx" "$SOURCE/bin/corepack" "$NODE_DIR/bin/" 2>/dev/null || true
  cp -R "$SOURCE/lib/node_modules" "$NODE_DIR/lib/"
fi

printf '%s (LTS, %s-%s, %s)\n' "$VERSION" "$PLATFORM" "$ARCH" \
  "$([ "$WITH_NPM" -eq 1 ] && echo 'with npm' || echo 'runtime only')" > "$NODE_DIR/VERSION"

ACTUAL="$("$NODE_DIR/bin/node" --version)"
if [ "$ACTUAL" != "$VERSION" ]; then
  echo "版本校验失败：期望 $VERSION，实际 $ACTUAL" >&2
  exit 1
fi

SIZE="$(du -sh "$NODE_DIR" | cut -f1)"
echo "已生成自带运行时：$NODE_DIR"
echo "版本：$ACTUAL  体积：$SIZE"
rm -rf "$WORK"
