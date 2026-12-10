# 《哀鸿 · 雪落无声》Android 独立 APK 打包指引（Local-First v0.2）

本项目移动端采用 **Capacitor Android 独立客户端** 架构：无需自建服务器，玩家安装 APK 后在「小笺」页填入自己的大模型 API 即可在本机离线读写 SQLite 存档并直连推理。

当前开发机尚未安装 JDK 17 与 Android SDK，前端侧已经提前完成全部原生适配代码：

- 移动三态书卷壳层：`frontend/src/shell/MobileShell.tsx`（全屏戏台 + `赏画 / 图文 / 纯读` 三态抽屉 + 软键盘避让 + Android 返回键处理）
- Android 平台原生引擎宿主 4 端口：`frontend/src/platform/androidNativeHost.ts`
  - `createCapacitorSqliteDriver`（基于 `@capacitor-community/sqlite` 的串行 `BEGIN IMMEDIATE` 事务驱动）
  - `createCapacitorHttpTransport`（基于 `CapacitorHttp` 的免 CORS 直连推理传输）
  - `createAndroidSecretStore`（Android Keystore / App-Private Preferences 密钥隔离）
  - `createAndroidStorySourceLoader`（读取 APK 私有只读故事资源）
- 只读原稿资产拷贝脚本：`frontend/scripts/stage-android-story.mjs`（默认来源为当前基线 `哀鸿·雪落无声_v24.1/`，只拷贝 00–03 运行时文本，跳过 `CG/` 与 `王府图/`）
- Capacitor 配置文件：`frontend/capacitor.config.ts`

---

## 方式 A：在本机安装 JDK 17 + Android Studio 后打包

### 1. 准备编译环境
1. 安装 **JDK 17**（例如 Eclipse Temurin 17）并配置 `JAVA_HOME`。
2. 安装 **Android Studio**（勾选 Android SDK Platform 34/35 与 Command-line Tools），配置 `ANDROID_HOME`。

### 2. 安装 Capacitor Android 原生插件并初始化工程
在 `frontend/` 目录下执行：

```powershell
npm.cmd install @capacitor/cli @capacitor/android @capacitor/app @capacitor/keyboard @capacitor/status-bar @capacitor/preferences @capacitor-community/sqlite
npx cap add android
```

### 3. 构建 Web 资源、同步原稿并生成 APK
首选直接从 `frontend/` 目录执行一键脚本：
```powershell
npm.cmd run release:android
# 或正式签名版（须已配置 keystore.properties，脚本拒绝将 unsigned 冒充正式包）：
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-android-release.ps1 -BuildType release
```

如需手工分步执行（顺序与 `build-android-release.ps1` 一致）：
```powershell
npm.cmd run typecheck
npm.cmd run check:public-boundary
npm.cmd run build
npm.cmd run build:engine:android
Copy-Item .\dist-android\android-engine.mjs .\dist\android-engine.mjs -Force
node .\scripts\stage-builtin-model.mjs --android
npx cap sync android
node .\scripts\sync-android-version.mjs
node .\scripts\stage-android-story.mjs
cd android
.\gradlew.bat assembleDebug --no-daemon
```

调试包输出位置：
`frontend/android/app/build/outputs/apk/debug/app-debug.apk`

如需正式签名版，在 `android/app/build.gradle` 配置 `signingConfigs.release` 后运行：
```powershell
.\gradlew.bat assembleRelease
```

---

## 产物位置与 Release 上传

- 本机一键脚本输出的 APK 统一落在 `frontend/release/雪落无声_<版本>_Android_<debug|release>.apk`，同时写入 `.release-provenance.json` 记录 SHA-256 与构建模式（`clean` / `with-builtin`）。
- 正式签名版须验证 `CN=XueLuoWuSheng` 签名通过；如需分发，可在仓库根目录运行 `node ./scripts/local-release-upload.mjs --targets android-release`（脚本会先核验来源记录与 APK 内无私密 preset）。
