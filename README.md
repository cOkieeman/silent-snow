<div align="center">

# 哀鸿 · 雪落无声（Silent Snow）

**顺治六年早春北京 · 完全本地优先（Local-First）单故事 AI 互动叙事与轻跑团客户端**

![应用版本](https://img.shields.io/badge/App-v0.9.0-8c2d19?style=flat-square)
![故事基线](https://img.shields.io/badge/Story-v24.5-2f4858?style=flat-square)
![平台支持](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Android%20%7C%20iOS-4a6b53?style=flat-square)
![自动化测试](https://img.shields.io/badge/Tests-See%20VERIFICATION.md-3a5a40?style=flat-square)

<p>
  <a href="./docs/使用教程.md"><strong>玩家图文使用教程</strong></a> ·
  <a href="./docs/编剧使用教程.md">编剧工作台教程</a> ·
  <a href="./docs/story-releases/INDEX.md">剧本版本档案</a> ·
  <a href="https://github.com/cOkieeman/silent-snow/tree/script">最新纯剧本分支 (script)</a> ·
  <a href="#界面一览">界面一览</a> ·
  <a href="#快速开始与四端构建">四端构建</a>
</p>

<img src="./docs/screenshots/01-cover-desktop.png" alt="哀鸿·雪落无声 卷首封面" width="100%" />

</div>

---

## 界面一览

> 以下界面均截取自本地静态构建 UI（使用公开 S02 夹具数据，不含任何真实密钥、私密存档或剧透事件）。

<table>
  <tr>
    <td width="50%" align="center">
      <strong>宣纸日卷 · 戏台差分与编剧工具条</strong><br/>
      <sub>S02 当面相会、冬装立绘差分、表情快捷栏与建议行动</sub><br/><br/>
      <img src="./docs/screenshots/02-play-day-desktop.png" alt="宣纸日卷桌面端戏台" width="100%" />
    </td>
    <td width="50%" align="center">
      <strong>寒夜墨卷 · 纯净玩家阅读模式</strong><br/>
      <sub>夜间低对比护眼配色，零调试元素干扰的沉浸式双栏书卷</sub><br/><br/>
      <img src="./docs/screenshots/03-play-dark-desktop.png" alt="寒夜墨卷纯玩家视图" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="64%" align="center">
      <strong>编剧实时视窗 · 17 条原文世界书热注入</strong><br/>
      <sub>桌面/手机双端同步热编辑常驻手册、关键词词条与尾部强提醒（`03_编剧补充规则.md`）</sub><br/><br/>
      <img src="./docs/screenshots/04-writer-worldbook.png" alt="编剧实时视窗与原文世界书" width="100%" />
    </td>
    <td width="36%" align="center">
      <strong>移动端（390dp）三态书卷</strong><br/>
      <sub>全屏立绘赏画 / 羽化文字遮罩 / 展卷长文回看</sub><br/><br/>
      <img src="./docs/screenshots/05-play-mobile.png" alt="移动端 390dp 书卷界面" width="240" />
    </td>
  </tr>
</table>

---

## 核心架构与功能

《哀鸿·雪落无声（Silent Snow）》不依赖任何中心游戏服务器，全部剧情推演、状态机校验、SQLite 持久化与大模型通信都在用户自己的设备本地完成（**Local-First**）：

### 1. 确定性本地叙事引擎（`packages/engine/`、`packages/contracts/`）
- **Writer + Extractor 双步流水线**：将文学正文生成（Stage 1）与结构化事件/回应点提取及纠错（Stage 2）解耦；支持配置独立 `extractor_model` 甚至跨站解析模型分流，以及 OpenAI 兼容 / Gemini / Anthropic（含 MiniMax 适配与 Anthropic 缓存控制）本地直连与可调超时（15–180s）。
- **180,000 字符全本常驻上下文 + 按阶段注入**：每轮正戏常驻 `00_开团与主持手册.md` 与 `01_人物.md`，按 W01–W11 场景自动切片加载 `03_编剧补充规则.md`，按关键词触发 `04_原文世界书.json` 考据摘录；对话历史超限时优先按二分策略裁剪较早文本，完整保留核心规则与当前回合。
- **严格因果与反剧透护栏**：
  - 顺治六年农历日历 DAG（支持 `v23.3` 痘神庙前殿/后殿合并、每日晨检出疹时程、动态 `D0` 窗口 `二月十六–二月廿五`、自由快进目标与精确子时/丑时跨夜校时）；
  - 教学骰 / 普通 d20 骰 / 命运骰锁定、隔墙与未知声源零身份/神态泄漏、OOC 场外快通道严格拦截内部字段与私有文档名。
- **跨平台四端口抽象 & 存档升级**：通过 `SqliteDriver`、`HttpTransport`、`SecretStore`、`StorySourceLoader` 四个纯接口端口运行于 Node/Vitest、Electron 桌面端与 Capacitor Android/iOS 客户端；SQLite 迁移链已演进至 `migration 011`，无损自动升级 `v19.0` / `v20.0` / `v22.0` / `v22.8` / `v23.3` / `v23.4` / `v24.1` 旧库与口令加密存档包至 `v24.5`。

### 2. 四端书卷美学客户端（`frontend/`）
- **书卷美学与视听舞台**：宣纸日卷 / 寒夜墨卷双主题，内置离线 `Noto Serif SC` 子集与宋体/楷体/黑体字号行距调节；33 张高分 WebP 立绘差分（`winter-sumptuous`）、11 张全场景背景、7 席正式 CG 曝光回执、时辰光氛、飘雪画布，以及 OGG / AAC `.m4a` 双格式 10 轨古风配乐与拟音。
- **编剧工作台（Writer Workbench）**：支持连接本地原稿目录自动监听热重载、`Prompt 实时视窗` 查看各分段 Token 预估与修复轨迹、17 条原文世界书实时开关与检索、W01–W11 一键检查点与自定义日期/地点沙盒空降。
- **多端原生集成**：Windows Electron 桌面端（DPAPI 密钥保护 + 便携 `.exe`）、macOS Electron（原生标题栏/菜单栏 + arm64/x64 `.dmg`）、Android Capacitor 6（原生 SQLite + SAF 导入导出）、iOS Capacitor 6（WKWebView + `.m4a` 音轨 + Swift 文件分享桥）。

---

## 使用教程与文档导航

- **普通玩家上手**：[《哀鸿·雪落无声》图文使用教程](./docs/使用教程.md)（含四端安装、AI 线路配置、自由跑团、掷骰、快进/回溯、画廊/王府堪舆图与存档备份）
- **编剧与调优人员**：[编剧工作台教程](./docs/编剧使用教程.md)（边玩边热改、Prompt 实时视窗、章节空降与导出）
- **剧本版本追溯**：[剧本版本档案总表](./docs/story-releases/INDEX.md)（每次剧本交付均归档原稿、改动清单、结构化对比报告与逐文件 `.patch`）

---

## 分支职责与剧本维护

| 分支 | 定位 | 说明与维护规则 |
|---|---|---|
| **`main`** | **主开发与唯一代码基准分支** | **所有源码、引擎、前端、只读原稿与版本档案均由 `main` 统一维护与下发。** |
| **`feat/mac-ios`** | **打包触发分支** | 仅用于按 `main` 状态触发 Apple 平台（macOS / iOS）CI 打包（由 `main` 向下同步，不独立积累功能分化；Windows 与 Android 改走本机出包并可选上传 Release）。 |
| [`script`](https://github.com/cOkieeman/silent-snow/tree/script) | **纯剧本最新镜像分支** | **孤立分支（无代码文件）**：由开发侧随每次新稿同步更新至最新版本（当前 `v24.5`，含 `00`–`04`、`CG/`、`王府图/` 与 `最新改动清单.md`），方便随时直接浏览或拉取纯剧本，并通过 `.github/workflows/validate-script.yml` 自动校验。 |
| `docs/story-releases/` | **本地交付剧本追溯档案** | 编剧只需交付本地 `.zip` 与改动清单 `.md`，开发侧通过 `scripts/sync-from-script.mjs` 完成只读原稿归档、补丁保存、版本对比、引擎迁移与 `script` 分支同步。 |

---

## 仓库目录结构

```text
silent-snow/
├── packages/contracts/          # 公共 / 内部严格 TypeScript 契约、Zod Schema 与 S01–S04 夹具
├── packages/engine/             # Local-First 领域规则、叙事管线、模型适配器、检索与 SQLite 迁移 (001–011)
├── frontend/                    # React 19 + Vite 6 + Electron 35 + Capacitor 6 四端客户端与打包脚本
├── tests/                       # 契约隔离、真实 SQLite 确定性联调与故障注入验收（最近实测见 tests/VERIFICATION.md）
├── 哀鸿·雪落无声_v24.5/         # 当前默认只读故事基线原稿（另保留 v19.0–v24.1 只读历史基线）
├── docs/                        # 玩家/编剧使用教程、剧本版本档案（story-releases）、构建指南与 UI 截图
└── .github/workflows/           # Apple (macOS/iOS) 平台构建工作流（Win/Android 改走本机出包）
```

---

## 快速开始与四端构建

### 环境要求
- **Node.js `22+`** 与 `npm`
- **本地预览 / 测试无需大模型 API Key**（公开 S01–S04 夹具可直接运行；真模型对局可在客户端「小笺」填写自有 API Key）。

### 1. 安装依赖与运行核心校验（根目录）
```bash
npm install
npm run check:fixtures
npm run typecheck
npm test
```

### 2. 启动前端开发调试（浏览器）
```bash
cd frontend
npm install
npm run dev
```

### 3. 各平台打包命令（在 `frontend/` 目录执行）

| 目标平台 | 本地构建命令 | 对应 GitHub Actions 工作流 |
|---|---|---|
| **Windows 便携 `.exe`** | `npm run pack:win` 或 `npm run release:win`（默认 0 密钥纯净包） | 本机构建，可选 `node ./scripts/local-release-upload.mjs` 上传 Release |
| **Android `.apk`** | `npm run release:android`（或双击 `frontend/一键打包安卓APK.cmd`，默认 0 密钥纯净包） | 本机构建，可选 `node ./scripts/local-release-upload.mjs` 上传 Release |
| **macOS `.dmg` / `.zip`** | `bash ./scripts/build-mac-release.sh`（macOS 环境） | `build-apple-platforms.yml` |
| **iOS `.ipa`** | `bash ./scripts/build-ios-release.sh`（macOS + Xcode 环境） | `build-apple-platforms.yml` |

> 各平台详细前置环境、签名与证书说明见 [BUILD_AND_RELEASE_GUIDE.md](./docs/handoff/BUILD_AND_RELEASE_GUIDE.md) 与 [MAC_AND_IOS_BUILD_GUIDE.md](./docs/handoff/MAC_AND_IOS_BUILD_GUIDE.md)。

---

## 安全与隐私边界

- 本仓库**不包含**任何 API Key、个人本地存档（`.sqlite`）、签名密钥库（`.jks` / `.keystore`）或二进制安装包；
- 玩家在客户端「小笺」填写的模型密钥仅存储于本机安全区（Windows DPAPI / macOS & iOS 原生存储 / Android 应用私有存储），全部对话请求由客户端直连所配模型端点，不经过第三方中转收集；
- 游玩界面与玩家诊断导出受 `check:public-boundary`、公开投影与白名单约束，不输出主持私记、未公开身份或后台事件触发条件（详细边界核验见 `tests/VERIFICATION.md`）。

## 改动与验收台账

- 完整历史发版说明见 [CHANGELOG.md](./CHANGELOG.md)；
- 各条需求（R01–R28）的离线复核记录见 [tests/VERIFICATION.md](./tests/VERIFICATION.md)。
