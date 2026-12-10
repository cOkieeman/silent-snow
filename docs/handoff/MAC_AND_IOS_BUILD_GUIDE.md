# 《哀鸿 · 雪落无声》macOS 与 iOS 客户端构建与适配指南

> 适用基线：`v0.9.0`（Local-First v0.2 架构，默认故事基线 `v24.1`）  
> 目标平台：**macOS (`arm64` Apple Silicon + `x64` Intel `.dmg` / `.zip`)** 与 **iOS (`iphoneos arm64` Xcode 工程 + 未签名 `.ipa` + Simulator)**

---

## 一、已完成的多端底层适配摘要

### 1. macOS Electron 桌面端
- **原生红黄绿灯标题栏与菜单栏**（`frontend/electron/main.mjs`、`frontend/src/shell/DesktopShell.tsx`、`frontend/src/shell/shell.css`）：
  - `process.platform === 'darwin'` 自动启用 `titleBarStyle: 'hiddenInset'`（`trafficLightPosition: { x: 14, y: 14 }`），隐藏右侧 Windows 自绘最小化/最大化/关闭按钮，并在顶栏左侧与卷首封面自动让出 `82px` 安全区（进入 macOS 原生全屏时自动回收空位）。
  - 注册标准中文 macOS 菜单栏（`关于 / 编辑 / 窗口`），保证 **`Cmd+C / Cmd+V / Cmd+X / Cmd+A / Cmd+Z / Cmd+Q`** 在密钥输入框、正文摘录与编剧工作台中完整可用。
  - 修复 macOS Dock 关闭重开周期：仅在 `before-quit` 关闭 SQLite 连接，并在 `app.on('activate')` 恢复主窗口。
  - `safeStorage` 加密存储封装 `try/catch` 兜底，兼容未签名环境下钥匙串权限受限场景；设置页快捷键提示自动显示 `⌘ + B / I / T`。
- **Apple HIG 图标与双架构打包**（`frontend/scripts/build-icon-from-logo.py`、`frontend/electron-builder.json`、`frontend/scripts/mac-after-pack.cjs`）：
  - 生成带安全边距与阴影的 macOS `.icns`（`frontend/electron/icon.icns`）。
  - `electron-builder.json` 配置 `mac` 目标同时构建 `arm64`（M1–M4）与 `x64`（Intel）的 `.dmg` 与 `.zip`。
  - 未配置 `CSC_LINK` 商业签名证书时，`mac-after-pack.cjs` 自动对 `.app` 执行 `codesign --force --deep --sign -` 临时签名，防止 Apple Silicon 报错「已损坏」。

### 2. iOS Capacitor 6 独立客户端
- **全本地 4 端口宿主通用化**（`frontend/src/platform/capacitorNativeHost.ts`、`frontend/src/platform/bridge.ts`、`frontend/src/api/localEngineAdapter.ts`、`frontend/src/platform/diagnosticLog.ts`、`frontend/src/platform/writerWorkbench.ts`）：
  - 移除原先 `Capacitor.getPlatform() !== 'android'` 的平台写死限制，`android` 与 `ios` 共用同一套 SQLite（`@capacitor-community/sqlite`）、免 CORS 原生 HTTP（`CapacitorHttp`）、本地密钥存储（`@capacitor/preferences`）与本地只读/编剧覆盖文稿加载器。
  - 移动端引擎构建目标扩充至 `['es2022', 'chrome100', 'safari16']`（`frontend/scripts/build-android-engine-bundle.mjs`），iOS 工程最低系统要求锁定 `16.4`（原生支持引擎全部正则后行断言）。
  - 修复 `CapacitorHttp` 超时回退（默认 `90s`）与软键盘贴边上推（`bridge.ts` 在 iOS `KeyboardResize.None` 下直接响应 `keyboardWillShow` 零延迟同步升起输入框）。
- **iOS 音频与原生文件导出桥接**：
  - `frontend/public/media/v0.1/audio/` 已为全部 11 轨古风 BGM / 环境音 / SFX 补齐 AAC `.m4a` 伴生音轨，`audioEngine.ts` 自动检测 `canPlayType('audio/ogg; codecs="vorbis"')`，在 iOS WKWebView 与 macOS Safari 上无缝切至 `.m4a` 并于用户首击同步唤醒 `AudioContext`。
  - `frontend/scripts/ios/AppDelegate.template.swift` 内置 `XueluoBridgeViewController`（禁止 WKWebView 橡皮筋回弹、Ink-Pine `#132018` 底色防白闪、浅色状态栏）与 `XueluoIosNativePlugin`（`UIDocumentPickerViewController` 导出存档/日志到「文件」App、`UIActivityViewController` 保存画卷 CG 到相册或隔空投送分享）。
- **版本/图标/启动屏/原稿同步工具链**：
  - `frontend/scripts/sync-ios-version.mjs`：同步版本号、`16.4` 最低系统、中文应用名 `雪落无声`、iPhone 竖屏锁定、相册写入说明与本地网络 ATS 许可。
  - `frontend/scripts/stage-ios-story.mjs`：只读拷贝 `哀鸿·雪落无声_v24.1` 的 00–03 运行时文本（跳过 `CG/` 与 `王府图/`）至 `ios/App/App/public/xueluo-story/` 并清理 `.map`。
  - `frontend/scripts/stage-ios-assets.py`：生成 `1024x1024` 无透明通道 iOS AppIcon 与 `2732x2732` Ink-Pine 竖排标题启动图。

---

## 二、在你的 Mac 电脑上直接打包

### 0. Mac 环境前置依赖（一次性）
1. **Node.js 22+**：`brew install node@22`（或官网安装 v22 LTS；必须 22+ 才自带 `node:sqlite`）。
2. **Xcode + 命令行工具**（仅打包 iOS 需要）：从 Mac App Store 安装 Xcode，打开同意协议后执行：
   ```bash
   sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
   sudo xcodebuild -license accept
   ```
3. **CocoaPods**（仅打包 iOS 需要）：
   ```bash
   brew install cocoapods
   ```
4. **Python 3 + Pillow**（可选，用于重算图标与 iOS 启动屏）：
   ```bash
   python3 -m pip install pillow
   ```

### 1. 打出 macOS `.dmg` 与 `.zip`
```bash
cd frontend
bash ./scripts/build-mac-release.sh
# 若只想打 Apple Silicon (M1-M4) 单架构以节省时间：
# bash ./scripts/build-mac-release.sh --arch arm64
```
- 产物位置：`frontend/release/雪落无声_<版本>_macOS_arm64.dmg`、`雪落无声_<版本>_macOS_x64.dmg` 及对应 `.zip`。
- **无付费开发者证书首次打开**：因未做 Apple 公证，首次从网盘/微信下载打开时如提示「无法验证开发者」，在「访达 → 应用程序」中 **按住 Control 点击图标 → 打开** 即可；或终端执行：
  ```bash
  xattr -cr /Applications/雪落无声.app
  ```

### 2. 打出 iOS 未签名 `.ipa`（供自签工具 / 巨魔）或用免费 Apple ID 真机运行
- **方式 A：生成未签名 `.ipa`**（供 AltStore / SideStore / Sideloadly / 爱思助手 / TrollStore 安装）：
  ```bash
  cd frontend
  bash ./scripts/build-ios-release.sh --target ipa
  ```
  产物位置：`frontend/release/雪落无声_<版本>_iOS_unsigned.ipa`
- **方式 B：用 Xcode 免费个人 Apple ID（7 天签）USB 连 iPhone 直接安装**：
  ```bash
  cd frontend
  bash ./scripts/build-ios-release.sh --target open
  ```
  Xcode 自动打开后：
  1. 左侧点击 `App` 工程 → `TARGETS` 选 `App` → `Signing & Capabilities`；
  2. 勾选 `Automatically manage signing`，`Team` 选择你自己的个人 Apple ID；
  3. 顶部设备栏选插好数据线的 iPhone（或模拟器），点击 `▶`（Run）即可真机安装运行（首次需在 iPhone「设置 → 通用 → VPN 与设备管理」信任个人证书）。
- **方式 C：纯 Xcode iOS 模拟器验收（无需连接真机、无需账号）**：
  ```bash
  cd frontend
  bash ./scripts/build-ios-release.sh --target simulator
  ```

> 注：打包脚本默认产出 **0 密钥纯净公开包**（即使本地存在 `.env.builtin.local` 也不会自动封装）。仅在本地构建含私人体验线路的亲友私测包时，请显式传入 `--with-builtin`（或设 `XUELUO_INCLUDE_BUILTIN=1`）；公开构建可强制 `XUELUO_SKIP_BUILTIN=1`。

---

## 三、GitHub Actions 云端构建（备用）

仓库已预置 `.github/workflows/build-apple-platforms.yml`（`macos-latest`，**0 密钥公开构建**）。推送至 GitHub 后在网页端进入 **Actions → `Build Apple Platforms (macOS DMG & iOS IPA)` → `Run workflow`**，即可直接下载 `xueluo-macos-dmg` 与 `xueluo-ios-unsigned-ipa`。

> 注意：仓库可见性以发布时实时查询结果为准，严禁将任何 `.env.builtin.local` 或私人 API Key 提交进 Git 或打进公开产物中。

---

## 四、直接复制给 Mac 电脑 AI 助手的接手提示词

把本项目同步到 Mac 电脑后，在 Mac 上的终端或 AI 编程窗口直接粘贴下面整段即可：

```text
请先阅读仓库根目录的 AGENTS.md、docs/handoff/SESSION_PROGRESS_v0.8.6_HANDOFF.md 和 docs/handoff/MAC_AND_IOS_BUILD_GUIDE.md。
当前项目已在 Windows 端完成了 macOS Electron（原生红黄绿灯标题栏、macOS 菜单栏、arm64/x64 DMG 配置、icon.icns、ad-hoc 签名钩子）与 iOS Capacitor 6（通用化 4 端口本地引擎、M4A AAC 音频伴生与自动切换、Swift 文件导出/分享桥接、iOS 16.4+ WKWebView 适配与构建脚本）的全部源码与脚手架准备。

我现在就在 Mac 本机上，请你按以下步骤依次执行并帮我排查修复任何本机环境/Xcode/Electron 构建问题：
1. 检查当前 Mac 环境（node -v 需 >= 22、python3、xcodebuild -version、pod --version），缺失则给出具体安装命令或协助修复。
2. 在仓库根目录与 frontend/ 安装依赖，并运行检查：
   - 根目录：npm run check:fixtures && npm run typecheck && npm test
   - frontend/：npm run typecheck && npm run check:public-boundary
3. 执行 macOS 客户端构建：cd frontend && bash ./scripts/build-mac-release.sh
   验证 frontend/release/ 下是否成功生成 macOS arm64/x64 的 .dmg 与 .zip，并实际启动测试窗口、菜单栏复制粘贴、SQLite 存档读写与音频播放。
4. 执行 iOS 客户端构建：cd frontend && bash ./scripts/build-ios-release.sh --target ipa
   若报 CocoaPods / Xcode / Swift 编译问题（如 AppDelegate.swift 或 CapacitorCommunitySqlite pod 编译问题），请直接定位修复 frontend/scripts/ios/ 或构建脚本并重新编过，确保最终生成可用的 frontend/release/雪落无声_*_iOS_unsigned.ipa（以及可执行 --target simulator 在本机 iOS 模拟器冒烟启动验证）。
5. 注意严守 AGENTS.md 红线：不修改 packages/ 与 tests/、不改动 哀鸿·雪落无声_* 只读原稿、不向输出或 Git 泄露任何密钥或本地存档。
```
