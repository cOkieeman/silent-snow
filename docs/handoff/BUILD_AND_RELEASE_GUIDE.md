# 《哀鸿 · 雪落无声》双端一键构建与维护速查

无论是后续 Codex 更新了引擎、替换了美术/配乐，还是换了应用图标，按本页 1 步操作即可产出新版 PC `.exe` 与 Android `.apk`，无需手动记忆命令。

---

从 0.9.3 起，新机器首次构建带语义回查的版本前，在仓库根目录执行 `node scripts/prepare-recall-model.mjs`。之后可用 `node scripts/prepare-recall-model.mjs --check` 离线核对。打包时检查日志是否显示 `BGE enabled`，缺少模型时只启用文字回查。此模型与内置体验线路分开，纯净包也能使用。

### 补丁版本号

四段版本如 `0.9.9.1` 在 `frontend/package.json` 和锁文件里写成 `0.9.9+1`。客户端、产物名和发布标签使用四段数字。桌面构建从 `electron-builder.cjs` 加载配置，保留第四段。普通三段版本仍按原格式填写。

Android 从 `0.9.9.1` 开始预留末两位给补丁号。例如 `0.9.9` 的版本码是 909，`0.9.9.1` 为 90901，`0.9.10` 为 91000。正式发布前核对签名证书与上一版一致，并确认版本码递增。

## 1. Windows PC 独立 `.exe` 构建

- **最简单方式**：直接双击 [frontend/一键打包PC版.cmd](../../frontend/一键打包PC版.cmd)
- **命令行方式**（在 `frontend/` 下）：
  ```powershell
  npm.cmd run release:win
  ```
- **产物位置**（统一落在 `frontend/release/`）：
  - `frontend/release/win-unpacked/雪落无声.exe`（免解压秒开版，可直接右键「发送到 → 桌面快捷方式」）
  - `frontend/release/雪落无声_<客户端版本>_绿色便携版.exe`（单文件独立便携版，默认 0 密钥纯净包）

### 启动与缓存复验

本版源码的单文件启动器由 Windows PowerShell 和 .NET Framework 4.8 自带的 x64 C# 编译器生成。构建时先生成 `win-unpacked`，再嵌入程序文件和 SHA-256 清单。执行 `node --test scripts/windows/smoke-launcher.mjs` 可以在临时目录复验启动器，无需使用玩家数据。

- 首次启动显示解压进度。程序缓存在 `%LOCALAPPDATA%\Xueluo\Portable`，按版本和文件清单区分。同一版本的不同内容也会分开。重启时校验清单，完整则直接复用。
- 新启动器在本地引擎就绪、存档读取成功且界面挂载后，才在后台清理同一缓存根目录中的旧副本。当前运行的副本、其他仍被占用的副本和独立试玩环境互不影响。启动失败或超时则暂缓，下一次成功启动时再检查。
- 新副本在解压前写入 `.xueluo-files`，因此可识别解压中断或文件损坏的残留。0.9.9 和 0.9.9.1 已发出的包没有这份清单，只有重算文件指纹与目录标识一致时才清理。含目录链接、额外文件、存档或无法确认来源的目录会保留。正常情况下只留当前一份，约 325 MiB。
- 启动器不会删除下载的 EXE。保留旧版 EXE 即可重新解压该版本的程序。切勿删除玩家存档目录。已发布的旧版启动器本身不会自动清理。
- Windows 和 macOS 的客户端窗口、Android 的 WebView 使用同一启动页。引擎探测失败会自动再试一次，仍失败时可手动重新启动。测试时应核对原存档的局次、回合和修订号，避免把演示数据误判为恢复成功。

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
