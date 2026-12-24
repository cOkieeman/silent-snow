<div align="center">

# 哀鸿 · 雪落无声（Silent Snow）

**顺治六年早春北京 · 本地优先（Local-First）单故事 AI 互动叙事与轻跑团客户端**

![应用版本](https://img.shields.io/badge/App-v0.9.9.1-8c2d19?style=flat-square)
![故事基线](https://img.shields.io/badge/Story-v28.2-2f4858?style=flat-square)
![平台支持](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Android%20%7C%20iOS-4a6b53?style=flat-square)
![离线测试](https://img.shields.io/badge/Tests-2175%20passed-3a5a40?style=flat-square)

<p>
  <a href="#下载与游玩须知"><strong>下载与上手</strong></a> ·
  <a href="./docs/使用教程.md">玩家图文教程</a> ·
  <a href="./docs/编剧使用教程.md">编剧工作台教程</a> ·
  <a href="./docs/story-releases/INDEX.md">剧本版本档案</a> ·
  <a href="#从源码运行与构建">源码构建</a>
</p>

<img src="./docs/screenshots/01-cover-desktop.png" alt="哀鸿·雪落无声 卷首封面" width="100%" />

</div>

---

## 下载与游玩须知

> **纯净开源发行（BYOK · 零内置密钥）**  
> 本仓库 [GitHub Releases](../../releases) 提供的全部安装包均为**不含任何内置 API Key 的纯净公开版**。  
> 完整导语与永定门开篇可离线阅读；进入互动对局后，在客户端右上角/菜单的 **「设置 → AI 线路」** 中填入你自己的 **OpenAI 兼容 / Anthropic / Gemini** 接口与 API Key，即可由本机直连模型游玩。

- **Windows 桌面版**：前往 [Releases](../../releases) 下载 `Xueluo-0.9.9.1-Windows-x64.exe`（单文件便携版，首次解压后复用程序缓存）。
- **Android 手机版**：前往 [Releases](../../releases) 下载 `Xueluo-0.9.9.1-Android.apk` 直接安装。
- **macOS 桌面版**：前往 [Releases](../../releases) 下载 `Xueluo-0.9.9.1-macOS-arm64.zip`（Apple 芯片）或 `Xueluo-0.9.9.1-macOS-x64.zip`（Intel）。本版使用临时签名，未经 Apple 公证。
- **iOS**：支持通过本仓库源码与构建脚本自编译打包（见 [MAC_AND_IOS_BUILD_GUIDE.md](./docs/handoff/MAC_AND_IOS_BUILD_GUIDE.md)）。
- **模型配置建议**：支持 OpenAI 兼容协议、Anthropic Messages 协议及 Google Gemini 原生协议；可选填独立的轻量辅助模型（`extractor`）负责行动建议与外文串词修正，降低成本并加快响应。
- **新手上手**：详细图文说明见 [《哀鸿·雪落无声》玩家图文使用教程](./docs/使用教程.md)。

---

## 界面一览

> 以下界面均截取自本地公开夹具构建，不含任何真实密钥、私密存档或剧透内容。

<table>
  <tr>
    <td width="50%" align="center">
      <strong>宣纸日卷 · 戏台差分与书卷阅读流</strong><br/>
      <sub>冬装立绘差分、表情联动、行动建议与检定纸签</sub><br/><br/>
      <img src="./docs/screenshots/02-play-day-desktop.png" alt="宣纸日卷桌面端戏台" width="100%" />
    </td>
    <td width="50%" align="center">
      <strong>寒夜墨卷 · 夜间沉浸阅读</strong><br/>
      <sub>低对比护眼墨卷配色，聚焦叙事与角色对话</sub><br/><br/>
      <img src="./docs/screenshots/03-play-dark-desktop.png" alt="寒夜墨卷纯玩家视图" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="64%" align="center">
      <strong>编剧实时视窗 · 原文世界书热注入</strong><br/>
      <sub>支持边玩边热改分册原稿、查看分段上下文与 17 条世界书词条</sub><br/><br/>
      <img src="./docs/screenshots/04-writer-worldbook.png" alt="编剧实时视窗与原文世界书" width="100%" />
    </td>
    <td width="36%" align="center">
      <strong>移动端（Android / iOS）书卷布局</strong><br/>
      <sub>全屏立绘戏台 / 羽化文字阅读流 / 展卷长文回看</sub><br/><br/>
      <img src="./docs/screenshots/05-play-mobile.png" alt="移动端书卷界面" width="240" />
    </td>
  </tr>
</table>

---

## 核心特性（v0.9.9.1 · 故事基线 v28.2）

本次更新减少了因模型漏写格式或数字偏差造成的重试，改进了长局与跨日回忆的连贯性，并保留检定、剧情分支和角色视角的关键约束。

所有剧情状态、时间推进、掷骰判定与 SQLite 存档完全运行于**玩家本机**；游玩时由客户端直连用户自配的大模型 API，无中心业务服务器。

### 1. 本地叙事与规则引擎（`packages/engine/`、`packages/contracts/`）
- **模块化分册动态装载（`v28.2`）**：基于 `索引/装载.json` 的 28 组 `stage/closed` 组合按农历日数与睡眠收束状态动态装卸分册，把上下文预算留给玩家真实经历；配套 17 条 `04_原文世界书.json` 关键词考据召回与历史摘要压实。
- **结构化主持协议与严格因果护栏**：
  - 顺治六年农历日历 DAG、结构化过夜协议 `ruling.sleep`、自由快进（支持指定目标时点）与物品流转/约见台账；
  - 教学骰 / 普通 d20 检定（难度上限 DC 20，原骰 1 与 20 均按总点数结算）/ 命运骰锁定，以及分支回溯与多候选稿切换；
  - 隔墙与未知声源零身份泄漏、OOC 场外提问独立通道（不推时间、不泄内部字段）。
- **15 卷场景插图（CG）精准门控**：支持 `CG/01`–`CG/15` 全套场景插图与单局曝光去重，按场景阶段、视野（如隔墙讲述、隔窗听棋、隔湖观舞曲终下台）与结局条件严格校验。
- **跨平台四端口抽象 & 无损存档升级**：通过 `SqliteDriver`、`HttpTransport`、`SecretStore`、`StorySourceLoader` 四个平台端口统一运行于 Node/Vitest、Electron 与 Capacitor；内置 SQLite 迁移链 `001–016`，可将 `v19.0`–`v28.1` 历史存档与口令加密存档包无损升级至 `v28.2`。

### 2. 书卷美学客户端（`frontend/`）
- **沉浸阅读体验**：宣纸日卷 / 寒夜墨卷双主题，内置离线中文字体与字号/行距调节；新局统一先读完整导语，永定门开场支持点击/轻触逐段展开；配备 33 张立绘差分、11 张场景背景、15 卷无剧透诗意画廊、王府堪舆图与 10 轨古风配乐/拟音。
- **编剧工作台（Writer Workbench）**：开启编剧模式后可挂接本地原稿目录热重载、在 Prompt 视窗查看各分段构成与修复轨迹、快速空降检查点或自定义沙盒。

---

## 仓库目录结构

```text
silent-snow/
├── packages/contracts/          # 公共 / 内部 TypeScript 契约、Zod Schema 与 S01–S04 夹具
├── packages/engine/             # Local-First 领域规则、叙事管线、模型直连适配器、检索与 SQLite 迁移 (001–016)
├── frontend/                    # React 19 + Vite 6 + Electron 35 + Capacitor 6 客户端与打包脚本
├── tests/                       # 契约隔离、真实 SQLite 确定性联调、迁移与故障注入测试（2,175 项离线回归）
├── 哀鸿·雪落无声_v28.2/         # 当前默认只读故事基线原稿（历史版本 v19.0–v28.1 归档于 Git 历史与 script 分支）
├── scripts/                     # 媒体同步、世界书校验、剧本比对与本地发布脚本
├── docs/                        # 玩家教程、编剧教程、剧本版本档案（story-releases）、构建指南与截图
└── .github/workflows/           # Apple (macOS / iOS) 构建工作流
```

---

## 从源码运行与构建

### 环境要求
- **Node.js `22+`** 与 `npm`
- **本地开发与自动化测试无需大模型 API Key**（公开夹具与全部 2,175 项离线测试可直接运行）。

### 1. 安装依赖与运行测试（仓库根目录）
```bash
npm install
npm run typecheck
npm run test:contracts
npm run check:fixtures
npm test
```

### 2. 启动前端浏览器调试
```bash
cd frontend
npm install
npm run dev
```

### 3. 各平台纯净版打包（在 `frontend/` 目录执行）
默认构建均以 **0 内置密钥纯净模式** 执行，不会包含任何本地密钥文件：

| 目标平台 | 构建命令 | 说明 |
|---|---|---|
| **Windows 便携 `.exe`** | `npm run release:win` | 生成绿色单文件 `.exe`，需 Windows x64、Node 22+、Windows PowerShell 和 .NET Framework 4.8 |
| **Android `.apk`** | `npm run release:android` | 需 JDK 17 + Android SDK（签名说明见构建指南） |
| **macOS `.dmg` / `.zip`** | `bash ./scripts/build-mac-release.sh` | 需 macOS 环境，或使用 `.github/workflows/build-apple-platforms.yml` |
| **iOS `.ipa`** | `bash ./scripts/build-ios-release.sh` | 需 macOS + Xcode 环境 |

> 详细构建、签名与排错步骤见 [BUILD_AND_RELEASE_GUIDE.md](./docs/handoff/BUILD_AND_RELEASE_GUIDE.md) 与 [ANDROID_APK_BUILD_GUIDE.md](./docs/handoff/ANDROID_APK_BUILD_GUIDE.md)。

---

## 安全与隐私说明

- **零内置密钥**：本公开仓库及 GitHub Releases 均**不包含**任何 API Key、签名密钥库（`.jks` / `.keystore`）或个人本地存档（`.sqlite`）。
- **本地密钥隔离**：玩家在客户端填写的 API Key 仅加密保存在本机（Windows DPAPI / macOS & iOS 原生存储 / Android 应用私有目录），请求由设备直连用户配置的模型接口，无第三方中转与遥测收集。
- **反剧透公开边界**：前端接口与玩家诊断导出严格通过 `check:public-boundary` 与公开投影校验，不暴露主持私记、未揭示身份或幕后事件条件。

---

## 文档与版本记录

- 玩家图文教程：[docs/使用教程.md](./docs/使用教程.md)
- 编剧工作台教程：[docs/编剧使用教程.md](./docs/编剧使用教程.md)
- 剧本版本档案与 `v28.2` 改动说明：[docs/story-releases/INDEX.md](./docs/story-releases/INDEX.md) · [v28.2 changelog](./docs/story-releases/v28.2/changelog.md)
- 历史版本变更记录：[CHANGELOG.md](./CHANGELOG.md)

---

> 本项目为《哀鸿：城破十日记》主题互动叙事实验与客户端工程实现，仅供学习、研究与非商业同好交流；游玩时所产生的模型接口费用由使用者自行向对应模型服务商结算。
