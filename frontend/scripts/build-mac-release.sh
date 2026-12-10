#!/usr/bin/env bash
set -euo pipefail

# 《哀鸿 · 雪落无声》macOS 客户端一键构建脚本（支持 Apple Silicon arm64 + Intel x64）
# 用法：
#   bash ./scripts/build-mac-release.sh              # 默认同时输出 arm64 与 x64 的 .dmg 与 .zip（无证书自用 ad-hoc 签名）
#   bash ./scripts/build-mac-release.sh --arch arm64 # 仅输出 Apple Silicon (M1-M4) 版
#   bash ./scripts/build-mac-release.sh --arch x64   # 仅输出 Intel Mac 版
#   bash ./scripts/build-mac-release.sh --signed     # 启用 Developer ID 证书自动签名（需本机钥匙串/CSC_LINK）

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FRONTEND_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ROOT_DIR="$(cd "$FRONTEND_DIR/.." && pwd)"

ARCH_MODE="both"
SIGNED_MODE="0"
WITH_BUILTIN="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch)
      ARCH_MODE="${2:-both}"
      shift 2
      ;;
    --signed)
      SIGNED_MODE="1"
      shift
      ;;
    --with-builtin)
      WITH_BUILTIN="1"
      shift
      ;;
    *)
      echo "未知参数: $1"
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "❌ 本脚本需在 macOS 上运行（或通过 GitHub Actions macos-latest 云端打包）。"
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js，请先安装 Node.js 22+（例如 brew install node@22）。"
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "❌ 当前 Node.js 版本过低（v$(node -v)），需要 Node.js 22+（内置 node:sqlite）。"
  exit 1
fi

echo ""
echo "=== 《哀鸿 · 雪落无声》macOS 客户端构建 ($ARCH_MODE) ==="

if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
  echo "[1/6] 安装根目录引擎依赖..."
  (cd "$ROOT_DIR" && npm install)
fi

if [[ ! -d "$FRONTEND_DIR/node_modules" ]]; then
  echo "[2/6] 安装前端依赖..."
  (cd "$FRONTEND_DIR" && npm install)
fi

cd "$FRONTEND_DIR"

if command -v python3 >/dev/null 2>&1 && python3 -c "import PIL" >/dev/null 2>&1; then
  echo "[3/6] 刷新桌面与 macOS (.icns) 应用图标..."
  python3 ./scripts/build-icon-from-logo.py
else
  echo "[3/6] 跳过图标重建（沿用仓库内预生成的 electron/icon.icns）。"
fi

echo "[4/6] 执行类型检查与公开边界扫描..."
npm run typecheck
npm run check:public-boundary

echo "[5/6] 构建前端界面、本地引擎包与可选内置配置..."
npm run build
npm run build:engine
if [[ "$WITH_BUILTIN" == "1" ]]; then
  node ./scripts/stage-builtin-model.mjs --with-builtin
else
  node ./scripts/stage-builtin-model.mjs
fi

echo "[6/6] 使用 electron-builder 打包 macOS .dmg / .zip..."
if [[ "$SIGNED_MODE" != "1" ]]; then
  export CSC_IDENTITY_AUTO_DISCOVERY=false
fi

BUILDER_ARGS=(--config electron-builder.json --mac)
if [[ "$ARCH_MODE" == "arm64" ]]; then
  BUILDER_ARGS+=(--arm64)
elif [[ "$ARCH_MODE" == "x64" ]]; then
  BUILDER_ARGS+=(--x64)
else
  BUILDER_ARGS+=(--arm64 --x64)
fi

npx electron-builder "${BUILDER_ARGS[@]}"

echo ""
echo "✅ macOS 打包完成！产物目录：$FRONTEND_DIR/release"
ls -lh "$FRONTEND_DIR/release"/*.dmg "$FRONTEND_DIR/release"/*.zip 2>/dev/null || true
