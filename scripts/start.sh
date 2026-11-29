#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

LOCAL_NODE="$ROOT/node/bin/node"
if [ -x "$LOCAL_NODE" ]; then
  export PATH="$ROOT/node/bin:$PATH"
  NODE_CMD="$LOCAL_NODE"
  echo "使用项目自带 Node 运行时：$("$NODE_CMD" -v)"
else
  NODE_CMD="node"
fi

NODE_MAJOR="$("$NODE_CMD" -v | sed 's/^v//' | cut -d. -f1)"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "需要 Node.js 22+（推荐 24 LTS），当前版本：$("$NODE_CMD" -v)" >&2
  exit 1
fi

SKIP_INSTALL=0
FORCE_SETUP=0
for arg in "$@"; do
  case "$arg" in
    --skip-install) SKIP_INSTALL=1 ;;
    --force-setup) FORCE_SETUP=1 ;;
  esac
done

"$NODE_CMD" scripts/onnx-model.mjs --ensure || { echo "ONNX 模型检查失败。" >&2; exit 1; }

echo "检查模型文件（Model 目录）…"
"$NODE_CMD" scripts/model-check.mjs || {
  echo "模型文件缺失或不完整，请按 README 下载 V1 权重并解压到 Model 目录。" >&2
  exit 1
}

if [ "$SKIP_INSTALL" -eq 0 ] && [ ! -d node_modules ]; then
  echo "安装依赖…"
  npm install
fi

if [ "$FORCE_SETUP" -eq 1 ] || [ ! -f .env ]; then
  "$NODE_CMD" scripts/setup-check.mjs --force
fi

echo "编译 TypeScript…"
npm run build

echo "启动 OpenVoice Node…"
npm start
