# 《哀鸿 · 雪落无声》双端一键构建与维护速查

无论是后续 Codex 更新了引擎、替换了美术/配乐，还是换了应用图标，按本页 1 步操作即可产出新版 PC `.exe` 与 Android `.apk`，无需手动记忆命令。

---

## 1. Windows PC 独立 `.exe` 构建

- **最简单方式**：直接双击 [frontend/一键打包PC版.cmd](../../frontend/一键打包PC版.cmd)
- **命令行方式**（在 `frontend/` 下）：
  ```powershell
  npm.cmd run release:win
  ```
- **产物位置**（统一落在 `frontend/release/`）：
  - `frontend/release/win-unpacked/雪落无声.exe`（免解压秒开版，可直接右键「发送到 → 桌面快捷方式」）
  - `frontend/release/雪落无声_0.2.0_绿色便携版.exe`（单文件独立便携版，发给朋友双击即玩）

## 2. Android 独立 `.apk` 构建

- **方式 A（本机有 JDK 17 + Android SDK）**：
  - 直接双击 [frontend/一键打包安卓APK.cmd](../../frontend/一键打包安卓APK.cmd)，或运行 `npm.cmd run release:android`
  - 产物自动复制到 `frontend/release/雪落无声_0.2.0_Android_debug.apk`
- **方式 B（本机不想装 Android Studio，推荐）**：
  - 将仓库推送到 GitHub，在网页端打开 **Actions → `Build Dual Platform Release` → `Run workflow`**
  - 云端自动并行打出 **Windows 便携 `.exe`** 与 **Android `.apk`**，完成后直接在页面下载安装。

## 3. macOS `.dmg` 与 iOS `.ipa` 构建（在 Mac 或 GitHub Actions `macos-latest`）

详见完整图文步骤与无开发者账号自签说明：[MAC_AND_IOS_BUILD_GUIDE.md](./MAC_AND_IOS_BUILD_GUIDE.md)。

- **macOS 一键出 `.dmg`（Apple Silicon + Intel）**：在 Mac 的 `frontend/` 下运行 `npm run release:mac`（或 `bash ./scripts/build-mac-release.sh`）
- **iOS 一键出未签名 `.ipa` / 打开 Xcode 真机直跑**：
  - 未签名 `.ipa`（供自签工具）：`npm run release:ios`（或 `bash ./scripts/build-ios-release.sh --target ipa`）
  - 打开 Xcode 免费账号 USB 连手机运行：`bash ./scripts/build-ios-release.sh --target open`

## 4. 常见维护操作

| 需求 | 只需要做这一步 |
|---|---|
| **换应用图标（Logo）** | 替换 `frontend/electron/logo-source.jpg`，然后重新运行 `一键打包PC版.cmd`（会自动重生成 `icon.png`、`icon.ico` 和网页图标） |
| **Codex 更新了核心引擎** | 直接重新双击 `一键打包PC版.cmd` / `一键打包安卓APK.cmd`（脚本会自动重编最新引擎并合包） |
| **新增正式 BGM / 环境音 / 背景图** | 放入 `frontend/public/media/v0.1/` 并在 `manifest.demo.json` 登记对应 `asset_id`，重新运行打包脚本即可 |
| **备份或迁移存档** | 在客户端「小笺 → 存档备份」点击「导出存档」，或点「打开目录」直接拷贝 `xueluo.sqlite` |
| **内置体验模型（自用/亲友包）** | 复制 `frontend/.env.builtin.example` 为 `frontend/.env.builtin.local` 并填入智谱 Coding Plan Key（该文件已加入 `.gitignore`，不进 Git），再双击 `一键打包PC版.cmd` 或 `一键打包安卓APK.cmd` 即可开箱即玩；删除该文件重打即恢复 0 密钥公开版 |
