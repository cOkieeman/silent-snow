#!/usr/bin/env bash
set -euo pipefail

# 《哀鸿 · 雪落无声》iOS 客户端一键构建脚本（Xcode 工程 / 未签名 .ipa / 模拟器）
# 用法：
#   bash ./scripts/build-ios-release.sh                    # 默认：同步工程并打包未签名 .ipa（供巨魔 / AltStore / Sideloadly / 爱思自签）
#   bash ./scripts/build-ios-release.sh --target ipa       # 同上，产出 frontend/release/雪落无声_<version>_iOS_unsigned.ipa
#   bash ./scripts/build-ios-release.sh --target open      # 生成并打开 Xcode App.xcworkspace，接上数据线即可免费个人账号真机运行
#   bash ./scripts/build-ios-release.sh --target simulator # 编译 iOS Simulator 调试包

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FRONTEND_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ROOT_DIR="$(cd "$FRONTEND_DIR/.." && pwd)"

TARGET_MODE="ipa"
WITH_BUILTIN="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      TARGET_MODE="${2:-ipa}"
      shift 2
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
  echo "❌ iOS 编译需要 macOS + Xcode（或使用 GitHub Actions macos-latest 云端打包）。"
  exit 1
fi

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "❌ 未检测到 Xcode 命令行工具，请先从 App Store 安装 Xcode 并执行 sudo xcode-select -s /Applications/Xcode.app。"
  exit 1
fi

if ! command -v pod >/dev/null 2>&1; then
  echo "❌ 未检测到 CocoaPods，请先安装：brew install cocoapods（或 sudo gem install cocoapods）。"
  exit 1
fi

echo ""
echo "=== 《哀鸿 · 雪落无声》iOS 独立客户端构建 ($TARGET_MODE) ==="

if [[ ! -d "$ROOT_DIR/node_modules" ]]; then
  echo "[1/7] 安装根目录引擎依赖..."
  (cd "$ROOT_DIR" && npm install)
fi

cd "$FRONTEND_DIR"

if [[ ! -d "$FRONTEND_DIR/node_modules" ]]; then
  echo "[2/7] 安装前端依赖..."
  npm install
fi

if [[ ! -d "$FRONTEND_DIR/node_modules/@capacitor/ios" ]]; then
  echo "[2/7] 安装 Capacitor 6 iOS 原生插件..."
  npm install @capacitor/cli@6 @capacitor/ios@6 @capacitor/app@6 @capacitor/haptics@6 @capacitor/keyboard@6 @capacitor/status-bar@6 @capacitor/preferences@6 @capacitor-community/sqlite@6
fi

echo "[3/7] 校验 iOS 兼容音频、类型检查与公开边界..."
if command -v python3 >/dev/null 2>&1 && python3 -c "import PIL" >/dev/null 2>&1; then
  python3 ./scripts/build-icon-from-logo.py
fi
npm run typecheck
npm run check:public-boundary
npm run build

echo "[4/7] 打包 iOS WKWebView 内嵌本地引擎..."
npm run build:engine:mobile
cp -f ./dist-android/android-engine.mjs ./dist/android-engine.mjs
if [[ "$WITH_BUILTIN" == "1" ]]; then
  node ./scripts/stage-builtin-model.mjs --mobile --with-builtin
else
  node ./scripts/stage-builtin-model.mjs --mobile
fi

if [[ ! -d "$FRONTEND_DIR/ios" ]]; then
  echo "[5/7] 初始化 Capacitor iOS 工程..."
  npx cap add ios
fi

echo "[6/7] 同步 iOS 版本号、原生导出桥、图标、启动屏、CocoaPods 与只读原稿..."
npx cap sync ios
node ./scripts/sync-ios-version.mjs
node ./scripts/stage-ios-story.mjs
if command -v python3 >/dev/null 2>&1 && python3 -c "import PIL" >/dev/null 2>&1; then
  python3 ./scripts/stage-ios-assets.py
else
  mkdir -p ./ios/App/App/Assets.xcassets/AppIcon.appiconset
  cp -f ./electron/icon-fullbleed.png ./ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png
fi

(cd "$FRONTEND_DIR/ios/App" && pod install)

APP_VERSION="$(node -p "require('./scripts/release-version.cjs').parseReleaseVersion(JSON.parse(require('fs').readFileSync('./package.json','utf8')).version).displayVersion")"
mkdir -p "$FRONTEND_DIR/release"

if [[ "$TARGET_MODE" == "open" ]]; then
  echo "[7/7] 已完成 iOS 工程同步，正在打开 Xcode..."
  open "$FRONTEND_DIR/ios/App/App.xcworkspace"
  exit 0
fi

if [[ "$TARGET_MODE" == "simulator" ]]; then
  echo "[7/7] 编译 iOS Simulator (.app)..."
  xcodebuild \
    -workspace "$FRONTEND_DIR/ios/App/App.xcworkspace" \
    -scheme App \
    -configuration Debug \
    -sdk iphonesimulator \
    -derivedDataPath "$FRONTEND_DIR/ios/build-sim" \
    build
  echo "✅ Simulator 构建完成：$FRONTEND_DIR/ios/build-sim/Build/Products/Debug-iphonesimulator/App.app"
  exit 0
fi

echo "[7/7] 编译未签名 Release Archive 并封装 .ipa..."
ARCHIVE_PATH="$FRONTEND_DIR/ios/build/App.xcarchive"
rm -rf "$ARCHIVE_PATH"
xcodebuild \
  -workspace "$FRONTEND_DIR/ios/App/App.xcworkspace" \
  -scheme App \
  -configuration Release \
  -sdk iphoneos \
  -destination "generic/platform=iOS" \
  -archivePath "$ARCHIVE_PATH" \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  archive

APP_BUNDLE="$ARCHIVE_PATH/Products/Applications/App.app"
if [[ ! -d "$APP_BUNDLE" ]]; then
  echo "❌ 未找到归档产物：$APP_BUNDLE"
  exit 1
fi

PAYLOAD_STAGE="$FRONTEND_DIR/ios/build/ipa-stage"
rm -rf "$PAYLOAD_STAGE"
mkdir -p "$PAYLOAD_STAGE/Payload"
cp -R "$APP_BUNDLE" "$PAYLOAD_STAGE/Payload/App.app"

OUT_IPA="$FRONTEND_DIR/release/雪落无声_${APP_VERSION}_iOS_unsigned.ipa"
rm -f "$OUT_IPA"
(cd "$PAYLOAD_STAGE" && zip -qry "$OUT_IPA" Payload)

echo ""
echo "✅ iOS 未签名 .ipa 打包完成：$OUT_IPA"
ls -lh "$OUT_IPA"
