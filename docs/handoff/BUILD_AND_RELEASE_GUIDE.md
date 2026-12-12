# 《哀鸿 · 雪落无声》双端一键构建与维护速查

无论是后续 Codex 更新了引擎、替换了美术/配乐，还是换了应用图标，按本页 1 步操作即可产出新版 PC `.exe` 与 Android `.apk`，无需手动记忆命令。

---

从 0.9.3 起，新机器首次构建带语义回查的版本前，在仓库根目录执行 `node scripts/prepare-recall-model.mjs`。之后可用 `node scripts/prepare-recall-model.mjs --check` 离线核对。打包时检查日志是否显示 `BGE enabled`，缺少模型时只启用文字回查。此模型与内置体验线路分开，纯净包也能使用。

## 1. Windows PC 独立 `.exe` 构建

- **最简单方式**：直接双击 [frontend/一键打包PC版.cmd](../../frontend/一键打包PC版.cmd)
- **命令行方式**（在 `frontend/` 下）：
  ```powershell
  npm.cmd run release:win
  ```
- **产物位置**（统一落在 `frontend/release/`）：
  - `frontend/release/win-unpacked/雪落无声.exe`（免解压秒开版，可直接右键「发送到 → 桌面快捷方式」）
  - `frontend/release/雪落无声_<frontend/package.json 版本>_绿色便携版.exe`（单文件独立便携版，默认 0 密钥纯净包）

## 2. Android 独立 `.apk` 构建

- **本机构建（需要 JDK 17 + Android SDK）**：
  - 直接双击 [frontend/一键打包安卓APK.cmd](../../frontend/一键打包安卓APK.cmd)，或运行 `npm.cmd run release:android`（传 `-BuildType release` 打正式签名包）
  - 产物自动复制到 `frontend/release/雪落无声_<版本>_Android_<debug|release>.apk`，并写入构建来源记录 `.release-provenance.json`
- **分发上传（可选）**：
  - Win / Android 现统一走本机出包；验签、验来源后可使用 `node ./scripts/local-release-upload.mjs` 上传至 GitHub Releases（默认 `--clean` 强制校验 0 密钥洁净构建）。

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
| **内置体验模型（自用/亲友私测包）** | 复制 `frontend/.env.builtin.example` 为 `frontend/.env.builtin.local` 并填入 Key（已加入 `.gitignore`，不进 Git）。常规打包**默认不封装**（始终为 0 密钥公开包）；仅私测时显式传 `-WithBuiltin`（PowerShell）或 `--with-builtin`（macOS/iOS），且 `XUELUO_SKIP_BUILTIN=1` 始终具有最高跳过优先级（无需删本地文件） |
