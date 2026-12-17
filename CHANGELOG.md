# 《哀鸿·雪落无声》项目改动与验收记录（CHANGELOG）

> 本仓库已初始化 Git 并托管于 `https://github.com/cOkieeman/silent-snow`（原名 `xueluo-wusheng`，分支 `main`；仓库可见性以发布时实际查询结果为准，私人内置配置严禁发布至公开目标），本文档持续作为**主改动台账与验收记录**。  
> 引擎故事基线为 `哀鸿·雪落无声_v26.5`，兼容保留 `v19.0` 至 `v25.1` 只读历史基线。架构沿用 Local-First v0.2、契约 v0.3.0 与 SQLite 迁移 013。

## 2026-12-16　v0.9.4 · 剧本 v26.5 与旧档续玩

- 登记新稿 00、01、03，沿用七条世界书校订。新增旧档迁移与开场辨认。[版本差异与来源](docs/story-releases/v26.5/diff-from-v25.1.md)
- 正戏上限提高至 96 段，冰窟不触发掷骰。快马、起病日和已完成救援随分支保存。长对话优先保留未结约定。
- HE 收尾附一次邀请。PE 马车问答保留玩家回应，桂林尾声区分书稿进度。席间相望不误发庙中插图。
- 桌面、移动端和编剧预览统一加载 v26.5。工作台按当前编辑稿导出 00、01，预览不会再下载首页。回到当前段落后保存阅读位置，冰面改用现有远岸背景。
- 主持报分、判定和场外答复与正文分用不同字体。相邻报分和回忆按行分开显示，不改存档原文。
- GLM-5.3 实跑后补充接触对象、快马进度和尾声格式提示。拦截内部地点编号、冰窟漏记及漏项，原稿尾声同步地点。用 0.9.3 建档后在 0.9.4 续玩，核对 Windows 便携版和正式签名 APK，未上传。[更新说明](docs/0.9.4更新说明.md) · [前端接入](docs/handoff/FRONTEND_STORY_V26_5.md) · [验收记录](tests/VERIFICATION.md)

---

## [2026-12-13] `v0.9.3` 共同见闻、改约与永定门开场

- 卷首可直接进入永定门，也可先读完整导语。偷听教学在选本事、掷骰后揭晓结果。场外提问失败后可改问。
- 主持按采用的回合核对日期、时辰和各人最后听到的消息。改回原约时保留末次确认，回溯不带回已放弃的经历。按物件区分展示、交付和保管。
- 电脑和手机可离线检索共同见闻。含糊提到旧事时，最多补两条有出处的原文，模型不可用时沿用文字回查。保留日常小动作和人物情感表达，明确露骨的请求另行处理。
- Android 版本码 `903`。沿用故事 `v25.1`、公开契约 `0.3.0`、SQLite 迁移 `012`。[面向玩家的例子](docs/0.9.3更新说明.md) · [回查实测](docs/Beta旧事语义回查.md)

## [2026-12-12] `v0.9.2` 自由行动、约定记忆与长局存档

- AI 主持依据原稿和本局经历决定行动后果、人物反应、检定时机与结局。引擎保留玩家授权、骰果锁定、时间换算、可见性保护和存档回放。
- 同一接触状态重复填写时合并记录，未辨明的隔墙声源继续匿名。主持逐项记录物件收付、已知事实、人物记忆与支线进展，约定不再只依赖近期对白。
- 修复换候选时丢失已选专长、长局备份超限和部分旧存档回溯失败。支持读取原有存档，建议在升级前保留一份备份，新版续写的存档请用新版打开。
- Android 版本码为 `902`。故事基线 `v25.1`、公开契约 `v0.3.0` 和 SQLite 迁移 `012` 保持不变。[离线回归与四条自由行动实跑](tests/VERIFICATION.md)

## [2026-12-12] `v0.9.1` 故事基线升级至 `v25.1`、前海夜宴与宴酒分支及离城照护重构

- 从编剧交付包归档 16 个文件。主持手册、人物与编剧补充规则共 3 个文件有变化，其余 13 个与 v24.5 字节一致。十个核心文件的发布指纹和逐文件补丁已登记。[版本总账](docs/story-releases/INDEX.md)
- SQLite 迁移 012 升级旧局和成功命令回执的故事版本。公开契约沿用 v0.3.0。
- 十三日法事照面按实际散场接续。十五日前海夜宴分别结算入场、动手与撤离，宴酒路线单独记录见闻、败露与结局。离城后仍有病危风险时，先给玩家一次照护机会。[编剧改动清单](docs/story-releases/v25.1/changelog.md)
- 安全收紧：`edit_fact` 仅允许改写历史 `player_action`，`revise_expression` 仅允许语义等价修订且不再升级为 `edit_fact`。
- 发行版本升至 `0.9.1`（Android `versionCode = 901`）；离线验收根目录 `check:fixtures`、`typecheck`、`npm test`（**46 个测试文件 / 875 项全绿**），前端 `typecheck`、`check:public-boundary`（0 泄漏）通过。

## [2026-12-11] `v0.9.0` 故事基线升级至 `v24.5`、自主剧本追溯体系与图文使用教程

- **默认故事基线 `v24.1 → v24.5`（SQLite 迁移 `011`）**：
  - 完整归档 `哀鸿·雪落无声_v24.5/`（16 个文件原字节保留），同步开场逐字正文与按需确认随身物品、后殿十一日出疹 / 十二日晨检转送、十二日下午旧场院遇见顾福、`R2` 翩翩先问情意分场收束、`R4` 同行与春杏细节及世界书清洗。
  - 新增 `docs/story-releases/` 自主剧本追溯总账（`INDEX.md`、`registry.json`、编剧改动清单、结构化差异报告与逐文件 `.patch`），`scripts/sync-from-script.mjs` 新增全量素材归档与跨版本 `diff` 子命令。
- **图文使用教程上线**：新增 [玩家图文使用教程](./docs/使用教程.md) 与 [编剧工作台教程](./docs/编剧使用教程.md)（附全套公开演示截图）并挂载至 `README.md` 与 Release 说明。
- **离线验收**：根目录 `check:fixtures`、`typecheck`、`npm test`（**44 个测试文件 / 843 项全绿**）；前端 `typecheck`、`check:public-boundary`（0 泄漏）通过。

---

## [2026-12-10] `v0.9.0` 故事基线 `v24.1` 王府地图打通、证据规则与本地安全发行链加固

> 承接 `v0.8.8 / v23.3` → `v0.8.9 / v24.1`（SQLite 迁移 `009 → 010`）。本版客户端统一升至 `0.9.0`（Android `versionCode = 900`），完成王府规则与证据校验全面加固、玩家地图前端打通、玩家诊断公开白名单脱敏以及四端安全发行链收口。

### 核心变更
- **默认故事基线 `v23.3 → v23.4 → v24.1`**：
  - `v23.4` 同步编剧分支，更新原稿登记、世界书生成、前端版本引用、桌面及移动端原稿装载，并接入 SQLite 迁移 `009`。
  - `v24.1` 新增王府院落、日访与夜访、门房通报、春杏捎信、追逐及角色前史检索；W02 检查点停在二月十一日睁眼，起身后再接衣架旁响动。运行时十文件指纹与补充规则、世界书、四份王府地图分开核验。
  - SQLite 迁移 `010` 衔接 `v19.0 / v20.0 / v22.0 / v22.8 / v23.3 / v23.4` 旧库与指纹匹配的加密存档包；覆盖导入、重开、中断回滚、旧墙缝事件及历史分支回执。公开契约维持 `v0.3.0`。
- **王府规则与玩家地图**：
  - 府内外兽视取决于观察者本人站位（含中性门边承接上一侧别）；区分前院实到与门外遥望、主府西墙与另址偏院、静物棋盘与真实日访、十五夜空府与实际归岗、门房当面留址与双口信不串号、普通私会追逐与府内行刺三关。
  - 真实引擎按当前分支快照返回 `unlocked_map_asset_ids`；桌面与窄屏共用「画廊与回顾 → 王府堪舆图」，独立翻阅、标题展示、纯净看图与本地保存，不触发 CG 曝光回执。玩家地图与主持地图严格分离分发。
- **宿主、诊断隐私与前端**：
  - 桌面与移动端玩家诊断改为严格公开白名单：移除 `state.reflection`、`knowledge`、未发现前 `calendar.wall.site`、未采纳候选草稿、内部拒审原文与私密事件载荷。
  - 桌面宿主引入加密凭据库；开发宿主 `LocalFileSecretStore` 改为实例内串行、同目录临时写入后原子替换，遇损坏拒绝覆盖且不外泄原始解析文本片段。
  - 资源清单首次失败后支持随切页自动重试且防旧 `null` 回写；桌面快捷设置补齐主题与显文节奏单选组 ARIA 及方向键切换；开发服与预览服默认回环监听，本地引擎 RPC 默认仅允许回环访问。
- **编剧协作与四端安全发行链**：
  - 新增 `script` 分支巡检、版本适配脚手架与零依赖 HTML 交稿台。
  - Windows / Android 改走本机出包与可选 Release 上传；保留 Apple 构建工作流。四端本地 staging 默认不封装私人体验配置（仅显式 `--with-builtin` / `-WithBuiltin` 才启用，`XUELUO_SKIP_BUILTIN=1` 最高优先）。
  - Win / Android PowerShell 构建脚本逐条校验原生命令退出码，正式 Release 拒绝将未签名 APK 冒充正式包，并落盘 `.release-provenance.json`（含 SHA-256 与 clean/with-builtin 模式）；`local-release-upload.mjs` 在上传前强制校验来源记录与 APK 洁净性。
  - 整合发布包与纯源码 ZIP 扩充 `.env*`/密钥过滤（保留 `.env.builtin.example` 模板并补齐 `v19.0` 原稿），两包校验全部通过后再替换正式文件。

### 离线检验与本地发行产物
- 离线验收：根目录 `check:fixtures`、`typecheck`、`npm test`（**44 个测试文件 / 839 项全绿**）；前端 `typecheck`、`check:public-boundary`（0 泄漏）、`vite build`、桌面与移动端引擎打包及 8 项诊断哨兵测试全部通过；纯 `MiniMax-M4` 真模型主干实跑验证 L1–L7a（含西墙开墙迁档、前院地图回溯、白日棋局、门房留址与春杏捎信）。详见 [tests/VERIFICATION.md](./tests/VERIFICATION.md)。
- 发行配置：`versionName = 0.9.0`，Android `versionCode = 900`。

| 产物 | 说明 |
| --- | --- |
| `frontend/release/雪落无声_0.9.0_绿色便携版.exe` | Windows x64 Electron 单文件便携版（附 `.release-provenance.json` SHA-256 与模式校验） |
| `frontend/release/雪落无声_0.9.0_Android_release.apk` | Android 正式签名版（`versionCode 900`，拒绝未签名回退） |
| macOS `.dmg` / `.zip`、iOS `.ipa` | 由 `feat/mac-ios` 同步触发 `.github/workflows/build-apple-platforms.yml` |

---

## [2026-12-09] `v0.8.8` 故事基线升级至 `v23.3`、文档截图与四端再打包

> 承接 `v0.6.0 → v0.8.7`（期间演进记录见 [docs/handoff/SESSION_PROGRESS_v0.8.7_HANDOFF.md](./docs/handoff/SESSION_PROGRESS_v0.8.7_HANDOFF.md) 及各专项交接单），本版完成 `v23.3` 故事升级、仓库规范整理与客户端版本号统一发版。

### 核心变更
- **默认故事基线升级至 `v23.3`（SQLite 迁移 `008`）**：
  - 全量接入 `哀鸿·雪落无声_v23.3/`（含 `00_开团与主持手册.md`、`01_人物.md`、`02_原作文本.md`、`03_编剧补充规则.md`、`04_原文世界书.json` 与 `CG/01`–`07.png`）。
  - 领域层统一「痘神庙前殿 / 后殿」地名与室内落雪判定，落地每日留观晨检（初十一/十二发热无疹不转走、十二日晨检显疹、`5.3b 二月十二 她亲自来取扇`）与 `R0.5 你为什么来北京？` 独立引用；支持从 `v19.0 / v20.0 / v22.0 / v22.8` 旧库及加密存档包无损迁移并回放旧地名与旧晨检记录。
  - 新增 `03_编剧补充规则.md` 按 `[global]` + `[stage:W01..W11]` 自动切片注入尾部规则；清洗整理 17 条干净版 `04_原文世界书.json`（移除错别字与繁简混排残留），同步写入前端默认词条库 `frontend/public/default-worldbook.json` 与编剧工作台。
  - 提取器拆分并强化非法 `question_from` 单独重试逻辑，`W01–W03` 检查点及 `TitleView.tsx` 封面印章（「卷二十三」）全面对齐 `v23.3`。
- **仓库与多分支协作规范**：
  - GitHub 公开仓库更名为 `cOkieeman/silent-snow`；建立独立纯剧本孤立分支 [`script`](https://github.com/cOkieeman/silent-snow/tree/script)（附 `.github/workflows/validate-script.yml` 自动校验）；确定 **`main` 为唯一源码基准并由其统一下发、`feat/mac-ios` 仅同步 `main` 触发苹果端 CI 打包**。
  - 重写 [README.md](./README.md) 并补充 5 张无密钥静态公开夹具 UI 展示截图（[docs/screenshots/](./docs/screenshots/)）。
  - 在 `.gitattributes` 锁定各版本只读原稿文本 `-text` 字节保护，修复 Windows `autocrlf` 导致 `02_原作文本.md` 及历史版本目录 SHA-256 校验偏移的问题。

### 离线检验与本地发行产物
- 根目录：`npm run check:fixtures`、`npm run typecheck`、`npm test` 通过（**39 个测试文件 / 740 项全绿**）；
- 前端目录：`npm run typecheck`、`npm run check:public-boundary`（`0` 泄漏）通过。
- 本地构建产物（`versionName = 0.8.8`，Android `versionCode = 808`）：

| 产物 | 大小 | 说明 |
| --- | ---: | --- |
| `frontend/release/雪落无声_0.8.8_绿色便携版.exe` | 106.93 MiB（112,122,622 字节） | Windows x64 Electron 单文件便携版 |
| `frontend/release/雪落无声_0.8.8_Android_release.apk` | 46.16 MiB（48,398,577 字节） | Android 正式签名版（`versionCode 808`） |
| `frontend/release/雪落无声_0.8.8_Android_debug.apk` | 48.19 MiB（50,527,450 字节） | Android Debug 覆盖升级版 |
| macOS `.dmg` / `.zip` & iOS `.ipa` | 云端产线产出 | 由 `feat/mac-ios` 同步触发 `.github/workflows/build-apple-platforms.yml` |

---

## [2026-12-05] `v0.6.0` 长局修复、叙事文风与双端发布

- 第 20 轮真人长局实跑的 28 项问题已纳入修复。近期叙事上下文扩至 16,000 字，跨夜保留约定、旧事和人物所知。防八股指导全程常驻，R3、R4.1 与 R6 随人物处境联动。
- 修复跨日时钟倒流、《礼拜》CG 漏触发与同轮相认。隔墙与未相认阶段保持视野和身份边界。场外问答独立检索，快进可指定停止目标。改写后可以重发，首次检定补充说明。
- 正文用景物表现时间变化，快进可用古典时长表达，实际分钟由引擎记账。旁白保持第二人称，减少模板动作复写，收敛翩翩谈去留时的追问，去掉梦醒的系统总结与通用主持尾句。
- 稳定提示和常驻原稿前置，回合变量放在末尾。Anthropic 长提示支持 `cache_control`，代理拒收时回退字符串。GLM-4.7 与 MiniMax-M4 抽验均观测到实际缓存命中。
- 林翩翩 15 张华贵冬日盛装差分更新为 `winter-sumptuous-v0.6.0`。素材交接验收记录为身体锚点 0 像素位移。资源位于 `frontend/public/media/v0.1/`，发行包附 11 张背景和 10 轨 OGG 音效。
- 本地体验包内可切换 GLM-4.7、MiniMax-M4、Claude Opus 5 和 Gemini 3.1 Pro。Windows、Android 与浏览器均支持优化后的诊断日志导出。

引擎发布前全量基线为 37 个文件、530 项测试通过。本次发行只运行离线复检。真模型抽样与仍有偏差的对白见[文风及缓存验收记录](docs/handoff/CODEX_PROSE_POLISH_AND_CACHE_HANDOFF.md#五2026-12-05-引擎验收记录)。

### 本地发布产物

| 产物 | 大小 | 构建验证 |
| --- | ---: | --- |
| `雪落无声_0.6.0_绿色便携版.exe` | 112.27 MiB（117,725,179 字节） | 从 EXE 内部核对版本、最新引擎与四条线路 |
| `雪落无声_0.6.0_Android_release.apk` | 26.88 MiB（28,181,448 字节） | `CN=XueLuoWuSheng`，v1 和 v2 验签通过 |
| `雪落无声_0.6.0_Android_debug.apk` | 28.77 MiB（30,169,311 字节） | `CN=Android Debug`，v1 和 v2 验签通过 |

两份 APK 的 `versionName` 为 `0.6.0`，`versionCode` 为 `600`。签名指纹分别与同类型的 0.5.0 对应。包内引擎、四线配置、15 张冬装立绘、三份 v20.0 原稿、11 张背景和 10 轨音效均与构建输入逐字节相符。Windows 便携版与两份 APK 合入 `雪落无声_v0.6.0_完整发布与源码包.zip`。

---

## [2026-12-04 12:25–12:55] `v0.5.0` P0–P3 全面升级（安卓原生文件导出与正式签名 + `v20.0` 全量叙事解放与双模型分流 + 11 全景背景与 10 轨古风音效 + 真模型实跑验收）

> 授权说明：本次升级按用户要求（「都做」）一次性完成 P0（端侧发行与原生文件能力）、P1（`v20.0` 叙事深度与双模型分流）、P2（声画视听与体验打磨）、P3（真模型全链路实跑验收），并同步留档于 [tests/VERIFICATION.md](./tests/VERIFICATION.md) 与 [docs/handoff/CODEX_STORY_V20_UPGRADE_HANDOFF.md](./docs/handoff/CODEX_STORY_V20_UPGRADE_HANDOFF.md)。

### 一、P0：Android 原生文件保存/分享与正式 Release 签名（`MainActivity.template.java`、`fileExport.ts`、`electron/main.mjs`、`sync-android-version.mjs`、`build-android-release.ps1`、`.gitignore`）
- **彻底修通安卓文件导出**：在 `MainActivity.template.java` 新增 `ActivityResultLauncher<Intent>`（`Intent.ACTION_CREATE_DOCUMENT` 系统「另存为」选择器）与 `@JavascriptInterface` `XueluoAndroidNative`（支持文本、Base64 二进制保存与原生 `ACTION_SEND` 分享，独立线程写流并异步回调 JS），彻底替代安卓 WebView 中被静默吞掉的 `<a download>`。
- **双端统一导出层**：新增 `frontend/src/platform/fileExport.ts`，按 **Electron 原生对话框 → Android SAF 另存为 → 浏览器下载** 三级自动分发；同步为 Electron 增设 `xueluo:fs:save-binary` IPC，支持加密存档 `.json`、小说 `.md` 与已解锁画卷 CG 的跨端原生落盘。
- **永久 Release Keystore 与双 APK 发行策略**：
  - 在 `.gitignore` 新增 `.android-release/`、`*.jks`、`*.keystore`、`keystore.properties` 严防密钥入库；本地生成 30 年有效期 4096-bit RSA 正式签名库（`CN=XueLuoWuSheng`）。
  - 同步产出 **`雪落无声_0.5.0_Android_debug.apk`**（支持直接覆盖老版本 `v0.4.0` Debug 安装以无损保留现有 SQLite 存档并立即解锁原生导出）与 **`雪落无声_0.5.0_Android_release.apk`**（正式发布签名，适合新装或导出存档后一次性切换）。

### 二、P1：`v20.0` 全量叙事上下文解放、实时阶段进度与双模型分流（`packages/contracts/`、`packages/engine/`、`tests/`）
- **解除 `v20.0` 原稿核心指引截断**：全面放宽 `packages/engine/src/narrative/index.ts` 中 `ref-r1`–`ref-r6`、`ref-r41`–`ref-r44`、`ref-continuity`、`ref-reconcile` 与 `sceneChapters` 的字数上限（零截断）；新增注入此前遗漏的 **`三、气口：在哪里把这一轮交给玩家`**、**`6.3 关键交谈怎样继续`**、**`ref-vitality`**（人物鲜活度）与 **`01_人物.md#lin`**（老林头运行附件，进入火德观或提及老林头时自动挂载，带去重集防止重复注入）。
- **扩展长程叙事记忆（零剧透）**：滚动原文历史窗口由 `7,000` 扩至 **`10,000`** 字；`writer.ts` 中「知宥已知事实」由 `24` 条扩至 **`40`** 条，并新增零剧透 **`前情纪要`**（自动汇总已入城方式、关键同行节点与已知事实，绝不泄漏任何私密主持信息）。
- **实时生成阶段事件**：`StreamEventSchema` 新增可选 `stage?: "writing" | "extracting" | "repairing"`，`jobs.ts` 新增内存级瞬时进度通知 `notifyStage()`（不写 SQLite `xl_outbox`、不推进游标），前端进度条实时反馈真实引擎阶段（「正在执笔行文」→「正文已成，整理本回记录」→「正在复核场景边界」）。
- **可选双模型分流（`extractor_model`）**：`ModelSettingsSchema` / `SaveModelConfigInputSchema` 与 `providers/index.ts` 支持可选填写轻量提取模型（Writer 负责文学执笔、Extractor 负责 Stage 2 填表与纠错；留空默认复用主模型，无缝兼容旧配置）。

### 三、P2：11 张全场景高清背景、10 轨古风音效与阅读体验打磨（`scripts/stage-v05-media.py`、`frontend/`）
- **全场景 11 张 `1920×1080` WebP 背景**：新增 `scripts/stage-v05-media.py`，从只读原始美术目录裁切转码 8 张新背景（`bg_pox_temple` 痘神庙、`bg_huode_temple` 火德观、`bg_observation_ward` 观察院、`bg_city_street` 京城街巷、`bg_prince_residence` 豫亲王府、`bg_grooming_room` 梳洗间、`bg_outside_beijing` 京城外、`bg_river_ferry` 河边渡口），合计 **11 张高清 WebP 背景**覆盖全部 17 处地点（在 `CharacterStage.tsx` 侧映射，零破坏 `legacy-display.ts` 历史回放校验）。
- **10 轨真实古风 Ogg Vorbis 音画**：新增 10 轨无损合成 OGG 音轨（合计 `1.69 MB`，含 3 首随剧情阶段切换的循环古风配乐「早春静雪 / 偏院低语 / 融冰南归」、2 轨循环环境声「寒风轻雪 / 炭炉静夜」与 5 轨拟音音效：掷骰、检定成功、检定失败、画卷展开、场景切换），严格遵循 R16 场景延续与减弱动效规范，并保留 Web Audio 合成兜底。
- **阅读与上手体验升级**：
  - 新增可随时开关的 **墨韵逐句显文**（`typewriterReveal`，轻点即刻全显，遵循系统 `reducedMotion`，可在「小笺」随时切换「墨韵逐句 / 即刻全显」）；
  - 「画卷赏析」弹窗（`CgCurtain.tsx`）新增 **「保存」** 按钮，支持 PC/Android 一键保存已解锁高清画卷；
  - 未配置模型的新装环境在行记与输入区显示零门槛 **「前往小笺配置」** 引导卡；「小笺」新增 **「提速填表模型（双模型分流）」** 可选配置项。

### 四、P3：实测验收、真模型实跑审计与 `v0.5.0` 产物
- **自动化回归全绿**：
  - 根目录：`npm run check:fixtures`（0）、`npm run typecheck`（0）、`npm test`（**36 个文件 / 456 项测试全部通过**，新增零截断校验、`#lin`/`6.3`/`三、气口` 检索验证与双模型分流 + `onStage` 测试）；
  - 前端：`typecheck` 0 错、`check:public-boundary` 0 泄漏、`vite build` 通过。
- **真实大模型（`glm-4.7`）+ 真实磁盘 SQLite `v20.0` 全链路实跑**：
  - 永定门外偷听教学：`15.3s` 精准停于 `needs_character_setup`，实时阶段回调 `writing → extracting → repairing` 并自愈一次 `$.events` 格式偏差；
  - S02 偏院重逢（`R1/R2/R4/R6` + 气口）：`18.1s` 零重试提交（`writing → extracting`），零信息泄漏、精准呈现「先哭后言」与 `npc_question_pending` 气口停笔；
  - S03 隔墙未知声源 + 老林头 `#lin`：`10.9s` 成功拦截并自愈一次 `Knowledge lacks a source` 越权，严守零剧透隔离（`leakedName=false`、`leakedFace=false`）。
- **三端正式产物**：
  - Windows 便携版：`frontend/release/雪落无声_0.5.0_绿色便携版.exe`（`111.67 MB`）
  - Android Debug 覆盖包：`frontend/release/雪落无声_0.5.0_Android_debug.apk`（`28.35 MB`，`versionCode=500`，v1+v2 验签通过）
  - Android Release 正式签名包：`frontend/release/雪落无声_0.5.0_Android_release.apk`（`26.46 MB`，`versionCode=500`，`CN=XueLuoWuSheng` v1+v2 验签通过；逐字节核对 APK 内 3 份 `v20.0` 原稿、11 张背景 WebP、10 轨 OGG 音效与新引擎全部到位）
  - 完整总包：`雪落无声_v0.5.0_完整发布与源码包.zip`（已清理旧 `0.4.0` 二进制包，并经 `testzip` 与密钥/签名库零泄漏校验）。

---

## [2026-12-04 01:10–01:50] `v0.4.0` 剧本基线全面升级至 `v20.0`（契约 + 引擎 + SQLite 迁移 005 + 双端默认加载 `v20.0`）

> 授权说明：本次升级经用户明确授权（方案 B）一次性完成 `packages/`、`tests/` 与 `frontend/` 全链路改造，并在 [docs/handoff/CODEX_STORY_V20_UPGRADE_HANDOFF.md](./docs/handoff/CODEX_STORY_V20_UPGRADE_HANDOFF.md) 保留完整变更与验收台账，便于 Codex 后续接手无冲突衔接。

### 一、原稿基线核对（`哀鸿·雪落无声_v20.0/`，只读零修改）
- `00_开团与主持手册.md`（`169,117` B）：补全 R4.1–R4.4 时段推进、R6 自我价值、D0 失护与 D＋8 门规收紧等规则，并**迁回 `#cg` 附录**（`L1846`）；`#fixed-intro` 13 行导语、专长/骰子/开场与全部 45 个引擎引用标题保持完整。
- `01_人物.md`（`101,861` B，由原 `01_人物与CG.md` 更名）：大幅扩展林翩翩 Reflection，新增 12 个稳定 HTML 锚点（`#ref-r1`–`#ref-r44`、`#ref-r6`、`#ref-continuity`、`#ref-vitality`、`#ref-reconcile`），合并 R4/R5 为 R4.1–R4.4，新增 R6，原第十节「融化坚冰与和解」顺延为第十一节。
- `02_原作文本.md`（`7,146,449` B）：仅第 1 行标题版本号更新为 `v20.0`，117,621 条原文零改动；7 张正式 `CG/01.png`–`CG/07.png` 字节与 SHA-256 100% 未变。

### 二、契约与引擎升级（`packages/contracts/`、`packages/engine/`）
- **契约与夹具**（`packages/contracts/src/public.ts`、`internal.json`、`public.json`）：
  - `STORY_VERSION` 升至 `"v20.0"`，新增 `LEGACY_STORY_VERSIONS = ["v19.0"]`；`SaveArchiveBundleSchema` 允许导入旧 `"v19.0"` 存档包，导出与公开快照严格锁定 `"v20.0"`；同步刷新 S01–S04 内部与公开夹具（含 `01§CG` → `00§CG`）。
- **原稿清单与叙事检索**（`packages/engine/src/retrieval/manifest.ts`、`scene-chapters.ts`、`packages/engine/src/narrative/index.ts`）：
  - `charactersPath` 切至 `"01_人物.md"`，更新 `v20.0` 全部 10 文件字节数与 SHA-256，保留 `legacyStoryReleases["v19.0"]` 供迁移核验；`ruleSources.cg` 与 `#cg` 读取切回 `00_开团与主持手册.md`。
  - `buildStoryContext()` 改用稳定锚点（`ref-continuity`、`ref-r1`–`ref-r3`、`ref-r4`），按当前日历/里程碑自动分阶段拉取 **`ref-r41` / `ref-r42` / `ref-r43` / `ref-r44`**，新增 **`ref-r6`** 自我价值检索与结团和解阶段 **`ref-reconcile`** 检索；`canonicalSource()` 同步兼容 `R1`–`R6`、`R4.1`–`R4.4` 与全角空格 `\u3000`。
- **SQLite 迁移 005 与旧存档兼容**（`packages/engine/migrations/005-story-v20.ts`、`storage/index.ts`、`storage/records.ts`、`storage/transaction.ts`、`runtime/save-archive.ts`）：
  - 新增 `migration005`：在不重命名旧表、确保全部子表外键完好的前提下重建 `xl_campaigns` 升级 `CHECK` 约束至 `'v20.0'`，按 `§4 旧局接续` 自动迁移既有 `'v19.0'` 存档头与 `xl_operations` 缓存快照，并在事务提交前执行 `PRAGMA foreign_key_check`、结束后强恢复 `PRAGMA foreign_keys = ON`。
  - 扩展 `SaveArchives` 支持动态版本 AAD：新导出严格使用 `"xueluo/full-save/v1/v20.0"`，同时兼容无痛导入 `v0.3.1` 导出的合法 `"v19.0"` 加密存档包（仍严格校验原始 `v19.0` 清单哈希并拒绝篡改包）。

### 三、前端默认加载 `v20.0` 与双端出包（`frontend/`、`scripts/`）
- 更新 `frontend/package.json` 版本至 **`0.4.0`**（Android `versionCode = 400`）。
- 全链路默认原稿路径切至 `哀鸿·雪落无声_v20.0`：`frontend/electron/main.mjs`、`frontend/electron-builder.json`、`frontend/server/localEnginePlugin.ts`、`frontend/scripts/stage-android-story.mjs`、`scripts/sync-demo-assets.mjs`。
- 同步设置页底栏（`v0.4.0 · 故事基线 v20.0`）、Mock 夹具与 `manifest.demo.json`。

### 四、实测验收与 `v0.4.0` 产物
- **引擎与契约全量测试**：
  - `npm run check:fixtures` → 退出码 0
  - `npm run typecheck` → 退出码 0
  - `npm test` → **36 个测试文件、455 项测试全部通过**（新增 `tests/storage/story-v20-migration.test.ts` 覆盖真实 `v19.0` 磁盘库自动升级、篡改哈希拒绝及 `v19.0` 加密备份包兼容导入，并在 `tests/narrative/sources.test.ts` 新增 `R4.1–R4.4 / R6 / ref-reconcile` 分阶段检索验证）。
- **前端边界与双端实包验收**：
  - `frontend`: `typecheck` 0 错、`check:public-boundary` 0 泄漏、`vite build` 通过；
  - Windows 便携版：`frontend/release/雪落无声_0.4.0_绿色便携版.exe`（实测 `win-unpacked/resources/哀鸿·雪落无声_v20.0` 与 `dist-electron/engine.mjs` 冒烟开局返回 `story_version: "v20.0"`）；
  - Android 独立包：`frontend/release/雪落无声_0.4.0_Android_debug.apk`（`aapt2` 确认 `versionCode='400' versionName='0.4.0'`、`portrait` + `adjustResize`；`apksigner verify` v1+v2 通过；逐字节校验 APK 内 `xueluo-story/` 3 份 `v20.0` 原稿 SHA-256 100% 匹配，且 `android-engine.mjs` 已包含 `v20.0` + `migration005` + `ref-r41`）；
  - 完整总包：`雪落无声_v0.4.0_完整发布与源码包.zip`（已清理旧 `0.3.1` 二进制包）。

---

## [2026-12-04 00:34–00:53] `v0.3.1` 移动端 `360dp` 字号与控件密度精校准（彻底消除手机端偏大感）

### 移动端精密排版与控件收紧（`reader.css`、`shell.css`、`play.css`、`global.css`、`presentation.css`、`MobileShell.tsx`、`MobilePlayBar.tsx`、`SettingsView.tsx`、`HistoryArchiveView.tsx`）
- **剧情正文与对白比例校准**：手机端默认正文/对白由 `16px` 收紧至 **`14.5px`**（`calc(var(--reader-font-size) - 3px)`，每行约 21–22 汉字，行距 `1.72`），说话人名 `11.5px`，软键盘弹出态（`360×470`）完整显示 4 行清晰对白。
- **全页 UI 控件去臃肿**：
  - 顶栏收至 `42px`（地点 `13px` / 日期 `10px` / 音频药丸 `26px` 高 `11px` 字）；
  - 卷首竖排题牌收至 `27px`、主钮 `40px / 13.5px`、次钮 `36px / 12px`、底部悬浮导航栏收至 `48px`（图标 `16px` / 字 `9.5px`）；
  - 行记单行输入栏收至圆钮 `30px` / 输入框 `32px` / 字号 `13.5px`；
  - 彻底移除手机端「小笺 / 旧卷」顶栏下方重复的大号 `h1` 标题，表单行标签/输入框/芯片统一收紧至 `12.5px / 11px` 精致层级；
  - 「择卷读档」底抽屉存档项改为上下两层紧凑排布（`flex: 0 0 auto` 消除纵向多余留白），彻底消灭窄屏下标题/日期挤成三行的问题。
- **PC 桌面端零回归**：所有收紧规则严格限定于 `@media (max-width: 899px)` 与 `.mobile-*` 作用域，PC 宽屏体验完整保留。

### 实际验证与 `v0.3.1` 产物
- **静态与设计检查**：`typecheck` 0 错、`check:public-boundary` 0 泄漏、`vite build` 通过、`impeccable detect --json src` 返回 `[]`。
- **严格 `360×780`（及键盘 `360×470`）全 6 页复拍验证**：0 控制台报错、0 网络失败请求、0 横向溢出；实测校验全部 6 张手机图宽度均为精确 `360px`（修复了上一轮 `旧卷` 误拍宽视口的问题），正文 21–22 字/行、底栏 `48px`、顶栏 `42px`、「小笺」首屏同显模型与阅读外观、页底显示 `v0.3.1`。
- **双端 `v0.3.1` 正式出包**：
  - Android 安装包：`frontend/release/雪落无声_0.3.1_Android_debug.apk`（`aapt2` 确认 `versionCode='301' versionName='0.3.1'`，`apksigner verify` v1+v2 通过）
  - Windows 便携版：`frontend/release/雪落无声_0.3.1_绿色便携版.exe`
  - 完整总包：`雪落无声_v0.3.1_完整发布与源码包.zip`（已清理旧 `0.3.0` 产物）
  - GitHub 同步：推送至 `main` 并打标签 `v0.3.1`。

---

## [2026-12-03 23:50–00:32] `v0.3.0` 双端（PC + Android）商业级前端壳全面升级

### 一、电影级全画幅封面与品牌开屏（`TitleView.tsx`、`stage-android-splash.py`、`styles.xml`、`shell.css`）
- **彻底告别白屏蓝标开屏**：新增 `frontend/scripts/stage-android-splash.py`（已接入 `build-android-release.ps1`），批量生成 11 档分辨率的《哀鸿 · 雪落无声》墨松青品牌开屏图（油画氛围雾底 + 古铜四角框 + 朱砂篆印「哀鸿」+ 竖排宋体「雪落无声」），同时将 `AppTheme.NoActionBar` 窗口底色锁定为 `#132018`，冷启动零白屏。
- **重做双端全画幅「卷首」**：
  - **Android 手机端**：100% 满屏 `cg_01.webp` 油画主视觉 + 实时飘雪粒子，左上角悬浮经典竖排题牌（朱砂篆印「哀鸿」+ 竖排「雪落无声」+ 顺治六年小字）完整让出右侧眼神构图；底部鎏金主钮「续写旧卷 / 启卷入京」配「开始新局 / 择卷读档」，彻底取消首页网页表格；「择卷读档」通过 React Portal（`z-index: 95`）做成顶层上滑底抽屉，零底部导航遮挡。
  - **PC 宽屏端**：一屏成画的电影级宽屏封面（左扫墨松青渐变 + `cg_01` 右侧留白眼神 + 飘雪 + 四角回纹细框），左栏下方内置极克制磨砂「近期手卷」快捷栏与「全部手卷 / 调试入口」弹窗。

### 二、戏台生命力、仪式感检定与名帖近况（`presentation.css`、`CheckSlip.tsx`、`FateSlip.tsx`、`reader.css`、`MobilePlayBar.tsx`、`PlayComposer.tsx`、`StatusDrawer.tsx`）
- **人物与正文活起来**：立绘增加 7.2s 极微幅呼吸律动（`spriteBreath`）与表情切换微光过渡（`reducedMotion` 完整遵循）；新回合正文采用柔和的逐段墨韵浮现动效（`inkReveal` 阶梯淡入）；PC 戏台新增古铜细内框。
- **检定 / 命运骰仪式感升级**：结算条新增古铜筹签骰面徽章（`.check-die-medallion`，掷骰跳动旋转）+ 经典方框印章落印动效（「成 / 未过 / 已掷」），并联动 `@capacitor/haptics` 真机轻震动反馈。
- **去除网页味杂讯**：手机端彻底隐藏粗硬灰色原生滚动条；砍掉冗余的棕色「正在等你回答」横幅，改为输入框内柔和呼吸的鎏金微点；PC 端同步精简为极克制鎏金微点行；「方知宥 · 近况」升级为墨松青题头 + 朱砂「名帖」印 + 画卷收录进度条的随身名帖风格。

### 三、手机单手导航、策展式画卷图鉴与原生防护（`MobileShell.tsx`、`HistoryArchiveView.tsx`、`SettingsView.tsx`、`App.tsx`、`AppErrorBoundary.tsx`、`bridge.ts`、`sync-android-version.mjs`）
- **单手大拇指底部导航**：非游玩页（卷首 / 旧卷 / 小笺）底部悬浮 4 键导航栏（卷首贴合墨松青毛玻璃、宣纸页贴合宣纸毛玻璃），进入戏台或弹出键盘自动隐去。
- **策展式「画卷图鉴」**：置顶于「旧卷」首屏的墨松青展柜（已启 `x / 7` 卷古铜进度条 + 回纹封缄「待启之卷」+ 解锁后四角装裱框）；手机端改为单行横向吸附滑动展架，使画卷图鉴、故事分支与回溯节点首屏同显。
- **原生细节封口**：
  - 安装 `@capacitor/haptics@6`，接入掷骰、成败落印、切页、发信与开抽屉震动手感；
  - `AndroidManifest.xml` 与 `sync-android-version.mjs` 永久锁定 `screenOrientation="portrait"` + `windowSoftInputMode="adjustResize"`，`App.tsx` 锁定原生安卓永不误切 PC 壳；
  - 卷首新增「再按一次退出」2 秒防误触保护；移动端全局禁长按蓝柄选中并自动隐藏「桌面快捷键一览」；新增 `AppErrorBoundary.tsx` 全局崩溃自救页。

### 四、双端全页面实拍验证与 `v0.3.0` 产物
- **静态与设计检查**：`typecheck` 0 错、`check:public-boundary` 0 泄漏、`vite build` 通过、`impeccable detect --json src` 返回 `[]`。
- **双端 12 张全态视觉验收（PC `1280×800` + Mobile `360×780 / 360×470` + Android 开屏）**：0 控制台报错、0 网络失败请求、0 横向溢出；实测确认卷首竖牌无角线冲突、择卷底抽屉 Portal 置顶零遮挡、软键盘弹起防压缩且 3 行对白贴底、手机旧卷单行横滑展架与分支同屏显示、手机小笺隐藏 PC 快捷键并显示 `v0.3.0`。
- **双端 `v0.3.0` 正式出包**：
  - Android 安装包：`frontend/release/雪落无声_0.3.0_Android_debug.apk`（`aapt2` 确认 `versionCode='300' versionName='0.3.0'`、`screenOrientation=portrait`、`windowSoftInputMode=adjustResize`，`apksigner verify` v1+v2 通过）
  - Windows 便携版：`frontend/release/雪落无声_0.3.0_绿色便携版.exe`
  - 完整总包：`雪落无声_v0.3.0_完整发布与源码包.zip`（已清理旧 `0.2.3` 产物）
  - GitHub 同步：推送至 `main` 并打标签 `v0.3.0`。

---

## [2026-12-03 23:08–23:25] `v0.2.3` 安卓软键盘全场景原生适配（防双倍顶起 / 防立绘压缩 / 防遮脸 / 全页防遮挡）

### 原生层修复（`MainActivity.template.java`、`AndroidManifest.xml`、`capacitor.config.ts`、`sync-android-version.mjs`、`index.html`）
- **统一原生缩放源、根除双倍顶起**：
  - 将 `capacitor.config.ts` 中 `Keyboard.resizeOnFullScreen` 改为 `false`（关闭 `@capacitor/keyboard` 旧式 `getWindowVisibleDisplayFrame()` 硬改容器高度的竞态逻辑），同时在 `AndroidManifest.xml` 显式声明 `android:windowSoftInputMode="adjustResize"`（并写入 `sync-android-version.mjs` 防重建丢失），在 `index.html` viewport meta 增加 `interactive-widget=resizes-content`。
  - 在 `MainActivity.template.java` 的 `ViewCompat.setOnApplyWindowInsetsListener` 中纳入 `WindowInsetsCompat.Type.ime()`（`Math.max(bars.bottom, ime.bottom)` 并返回 `insets.inset(...)`）：Android 10–14 由 `DecorView` 消费时自动 0 重复留白；Android 15+ / 强制 edge-to-edge 机型自动接管 IME 底部避让，全版本无双倍顶起、无底栏错位。

### 前端键盘状态与稳定戏台引擎（`bridge.ts`、`MobileShell.tsx`、`MobilePlayBar.tsx`、`NovelReader.tsx`、`tokens.css`、`shell.css`、`play.css`）
- **立绘绝不随键盘压缩变形（`--mobile-stable-vh`）**：在 `bridge.ts` 新增 `subscribeKeyboardState()`，锁定非键盘态全屏高度写入 `--mobile-stable-vh`，`.mobile-stage-backdrop` 固定锚定该高度并在 `.mobile-play-root` 裁剪；弹出软键盘时林翩翩保持原比例（`730px`）一像素不缩放、不跳动。
- **零双倍顶起自愈机制**：当系统 `adjustResize` 已缩减 `window.innerHeight` 时，`--keyboard-height` 严格保持 `0px`；仅在极少数未缩放布局视口的移动端浏览器或异常 ROM 上自动回退补偿，彻底杜绝底栏飞到半空。
- **「行记」打字态柔雾自动让位 + 最新对话贴底跟随**：
  - 键盘弹起（`data-keyboard-open="true"`）时自动微缩顶栏、隐藏「展卷」/ 重复问答提示与开发快捷词条，柔雾文字区收紧至 `clamp(162px, 42%, 212px)`，上方完整保留林翩翩头饰、面部、团扇与双肩，输入框上方稳留 3–4 行最新对白。
  - 在 `NovelReader.tsx` 加入 `ResizeObserver` 与 `prevClientHeightRef` 保护：视口被键盘压缩或输入框增高时，只要玩家原本在最新段尾，正文自动贴底跟随，绝不把林翩翩刚说的话挤出屏幕外。
  - 若玩家聚焦阅读区内的手动掷骰或行内改写框（`:has(.mobile-reader-slot :focus-within)`），自动扩大阅读区并暂隐底栏。
- **符合手机直觉的键盘收起手势**：
  - 键盘打开时轻点上方立绘/背景优先收起键盘（含 `420ms` 防抖防误触），不再误切「隐文赏画」；点「发送」或回车提交后同步自动收起键盘（按钮加 `onMouseDown preventDefault` 防首触失焦漂移），立即呈现林翩翩表情差分与落笔反馈；点 `+` 展开工具盘前自动收起键盘。
- **全页输入框防遮挡（「小笺 / 旧卷 / 卷首」）**：键盘开启时自动为滚动页底部增加 120px 缓冲留白，并在 `focusin` 结算后自动调用 `scrollIntoView({ block: 'center', behavior: 'smooth' })`，设置页底部的 API Key 与迁档口令输入框始终居中露在键盘上方。

### 实际验证与 `v0.2.3` 产物
- **静态与设计检查**：`typecheck` 0 错、`check:public-boundary` 0 泄漏、`vite build` 通过、`impeccable detect --json src` 返回 `[]`。
- **`360×780 → 360×470` 模拟安卓软键盘实测**：0 控制台报错、0 网络失败请求、0 横向溢出；实测确认 `--mobile-stable-vh: 780px`、`--keyboard-height: 0px`、立绘高恒定 `730px` 不压缩、林翩翩面容 100% 露出、底栏 `58px` 贴底无双倍顶起、最新 3 行对话（`139.4px` 阅读槽）清晰可读、轻点立绘仅收键盘不触发隐文、设置页「迁档口令」居中于 `y=241..277`、「小笺」页底显示 `v0.2.3`。
- **双端 `v0.2.3` 正式出包**：
  - Android 安装包：`frontend/release/雪落无声_0.2.3_Android_debug.apk`（22.19 MB，`aapt2` 确认 `versionCode='203' versionName='0.2.3'` 及 `windowSoftInputMode=0x10 (adjustResize)`，`apksigner verify` 通过）
  - Windows 便携版：`frontend/release/雪落无声_0.2.3_绿色便携版.exe`（109.20 MB）
  - 完整总包：`雪落无声_v0.2.3_完整发布与源码包.zip`（163.02 MB，255 项 `testzip()` OK，0 泄漏；已清理旧 `0.2.2` 产物）
  - GitHub 同步：推送至 `main` 并打标签 `v0.2.3`。

---

## [2026-12-03 22:53–23:05] `v0.2.2` 安卓端交互彻底重构（方案 A：全屏立绘常驻 + 下半屏柔雾文字流 + 手游单行底栏）

### 移动端原生互动重构（`MobileShell.tsx`、`MobilePlayBar.tsx`、`CharacterStage.tsx`、`StoryBlockRow.tsx`、`shell.css`、`play.css`、`presentation.css`、`reader.css`）
- **彻底废除 PC 移植式「赏画 / 图文 / 纯读」三态抽屉与自动乱跳逻辑**：
  - 全屏戏台底层永久在场（`mode-mobile-immersive`），林翩翩从头饰、面容到衣袖完整站在上方视域；差分表情变化时增加 260ms 极克制微动（`.is-expression-shift`），发话、收键盘或上滑回看**绝不再盖死或顶掉差分立绘**。
  - 下半屏改用柔雾渐隐墨松青文字流（`.mobile-immersive-dock.is-overlay`，约占 `47dvh`，顶边 `mask-image` 自然羽化融入背景），自带高对比度暖白/古金文字体系（含深底下的判定成功绿章适配）。
  - 顶栏改为无硬边透明渐变浮栏，新增一键「隐文赏画（眼睛图标）」与轻点上方空白处切换纯画面浏览（底部浮现极克制「轻触恢复正文」药丸）；右下/文字区顶角提供显式「展卷」按钮，按需打开全屏宣纸/墨卷长文回看，点「返回戏台」或按安卓系统返回键即刻回到戏台。
- **手游级极简单行底栏（新增 `frontend/src/play/MobilePlayBar.tsx`）**：
  - 平时只占单行 `[ + ] [ 输入框 ] [ 发送/停止 ]`，把 PC 一整排重型工具栏收进 `+` 展开面板（`场外发问 / 继续推进 / 推进时间 / 重生成 / 方知宥近况`），「近况」一键直达不再二层抽屉套娃。
- **触屏段落纯净体验（`StoryBlockRow.tsx`、`reader.css`）**：
  - 移动端平时隐藏段尾「复制 / 改写 / 回溯」微操作条，改为轻点段落按需呼出。

### 实际验证与 `v0.2.2` 产物
- **静态与设计检查**：`typecheck` 0 错、`check:public-boundary` 0 泄漏、`vite build` 通过、`impeccable detect --json src` 返回 `[]`。
- **`360×780` 窄屏 Chromium 全流程实测**：0 控制台报错、0 网络失败请求、0 横向溢出；实测确认无旧三按钮、上滑阅读不顶立绘、发送消息切至 `char_pianpian_exp_10` 差分实时可见且永不被白板盖掉、`+` 面板 5 项与场外/近况全通、一键隐文与展卷回看往返顺滑、「小笺」页底显示 `v0.2.2`。
- **双端 `v0.2.2` 正式出包**：
  - Android 安装包：`frontend/release/雪落无声_0.2.2_Android_debug.apk`（22.19 MB，`aapt2` 确认 `versionCode='202' versionName='0.2.2'`，`apksigner verify` 通过）
  - Windows 便携版：`frontend/release/雪落无声_0.2.2_绿色便携版.exe`（109.19 MB）
  - 完整总包：`雪落无声_v0.2.2_完整发布与源码包.zip`（已清理旧 `0.2.1` 产物）
  - GitHub 同步：推送至 `main` 并打标签 `v0.2.2`。

---

## [2026-12-03 22:42–22:46] 版本号正式升至 `v0.2.1`（Android `versionCode 201`）与自动版本同步机制

- **单一版本源收口**：
  - 将 `frontend/package.json` 版本号正式升至 **`0.2.1`**，作为 PC（Electron `${version}`）、Web/应用内展示与 Android APK 的统一版本源。
  - 新增 `frontend/scripts/sync-android-version.mjs` 并接入 `frontend/scripts/build-android-release.ps1`：每次构建自动将 `package.json` 版本写入 `android/app/build.gradle`，并按 `major*10000 + minor*100 + patch` 计算严格递增的 `versionCode`（`0.2.1 → 201`），保证手机每次覆装可准确识别新版本。
  - 更新 `frontend/vite.config.ts`、`frontend/src/vite-env.d.ts`、`frontend/src/settings/SettingsView.tsx`：构建时注入 `__APP_VERSION__`，在「小笺」页底直接显示 `哀鸿 · 雪落无声 v0.2.1 · 故事基线 v19.0`，方便双端一眼核对当前所装版本。
- **双端 `v0.2.1` 正式产物与验证**：
  - Windows 便携版：`frontend/release/雪落无声_0.2.1_绿色便携版.exe`（109.19 MB）
  - Android 安装包：`frontend/release/雪落无声_0.2.1_Android_debug.apk`（22.19 MB，`aapt2` 确认 `versionCode='201' versionName='0.2.1'`，`apksigner verify` 签名通过）
  - 完整总包：`雪落无声_v0.2.1_完整发布与源码包.zip`（已清理旧版 `0.2.0` 打包副本避免误装）
  - GitHub 同步：推送至 `main` 并打标签 `v0.2.1`。

---

## [2026-12-03 18:45–18:56] 安卓真机专项修复：安全区防遮挡、系统字体缩放锁与窄屏比例重构

### 安卓原生壳修复（`frontend/capacitor.config.ts`、`frontend/scripts/MainActivity.template.java`、`build-android-release.ps1`）
- **状态栏 / 刘海 / 底部手势条避让**：将 `StatusBar.overlaysWebView` 改为 `false`（墨松青 `#132018` 底色 + 浅色系统图标），并在 `MainActivity.java` 接入 `WindowCompat.setDecorFitsSystemWindows` 与 `ViewCompat.setOnApplyWindowInsetsListener`（自动适配 Android 15 / OEM 强制 edge-to-edge 下的 `systemBars | displayCutout` 避让，杜绝顶栏撞时钟/挖孔、底栏撞导航条）。
- **锁定安卓系统字体放大（`setTextZoom(100)`）**：防止国产安卓机 115%–130% 系统字号把按钮/顶栏/输入框整体撑爆，同时关闭默认回弹光晕（`OVER_SCROLL_NEVER`）；玩家仍可在应用内「小笺」平滑调节正文字号。

### 移动端比例与字号重构（`global.css`、`AudioBar.tsx`、`MobileShell.tsx`、`presentation.css`、`shell.css`、`reader.css`、`play.css`、`PlayComposer.tsx`）
- **顶栏减压**：`MobileShell` 中 `AudioBar` 切换为 `compact` 精简模式（76px 宽，隐藏冗长曲名），释放 110+px 顶栏空间，使 `360px` 窄屏也能完整展示地点与农历日期；对齐 `纯读` 态微缩顶栏与书卷顶边，消除接缝黑条。
- **立绘比例修正**：`图文` 态立绘顶边下移至 `top: 52px`（彻底避开顶栏防削头），按 `clamp(410px, 62dvh, 540px)` 比例自适应不同长宽比手机屏；`赏画` 态立绘完整居中于顶栏与 `52px` 精简底栏之间，末句浮卡缩为 `14px` / 3 行裁切防遮脸。
- **移动端字号与留白缩放**：手机端正文默认自动微缩 `-1.5px`（默认 `16px`，每行约 19–21 汉字）、行距收紧 `-0.1`、`卷首` 主标题由 `42px` 调至 `32px`（配 16:9 封面首屏直见「我的存档」）、页标题由 `30px` 调至 `23px`、存档「当前」徽章防竖排换行。
- **360px 窄屏全页防挤压**：操笔输入框首行高缩至 `36px` 且工具栏紧凑排布（`行动/场外 + 重生成 + 快进 + 继续 + 发送` 在 `360px` 屏 0 右侧裁切）；解除 `.mac-row-info` 210px 最小宽限制；「旧卷」画卷图鉴在手机端切为 **2 列并排网格**；「小笺」模型输入行自动换行不压窄。

### 实际验证与产物刷新
- **静态与设计检查**：`typecheck` 0 错、`check:public-boundary` 0 泄漏、`vite build` 通过、`impeccable detect --json src` 返回 `[]`。
- **`360×780` 窄屏 Chromium 全四页实测**：`卷首 / 小笺 / 行记（图文·纯读·赏画）/ 旧卷` 全部 0 控制台报错、0 网络失败请求、0 横向溢出；顶栏完整展示地点与农历、立绘头饰低于顶栏（`y=52`）、操笔栏 0 裁切、画卷双列网格正常。
- **重新出包与同步**：通过 `build-android-release.ps1` 重新编译 `frontend/release/雪落无声_0.2.0_Android_debug.apk`（`apksigner verify` 通过），同步刷新总压缩包与 GitHub `main` 分支。

---

## [2026-12-03 18:10–18:14] Git 初始化与公开 GitHub 仓库首推

- **仓库地址**：`https://github.com/cOkieeman/xueluo-wusheng`（Public，`main` 分支）
- **新增与加固文件**：
  - 新增项目根目录 [README.md](./README.md)（简介、架构、目录说明、PC/Android 本地构建指引与隐私说明）。
  - 加固根目录 [.gitignore](./.gitignore)，全面排除 `.env.builtin.local`、`builtin-model.local.json`、`secrets*.json`、`.local-data/`、`*.sqlite*`、`node_modules/`、`dist*/`、`release/`、`android/`、`*.exe`、`*.apk`、`*.zip`。
- **安全与卫生核验**：
  - 全量扫描 241 个候选文件：0 密钥命中（含本机内置 Key 精确比对）、0 超 10 MB 大文件；首次提交 239 个文件（`6ddb004`）推送成功。
- **已知未同步项**：
  - 本地 `.github/workflows/build-android-apk.yml` 与 `release-dual-platform.yml` 因当前 `gh` 登录令牌未包含 `workflow` scope 未随首次提交推送，文件仍完整保留在本地磁盘（后续运行 `gh auth refresh -s workflow` 后即可直接 `git add .github/workflows && git commit && git push`）。

---

## [2026-12-03 16:57–17:10] 本地轻量安卓环境搭建、Capacitor 6 真机桥接修复与独立 `.apk` 正式出包

### 本地轻量安卓编译环境
- 在 `C:\Android\jdk-17`（Eclipse Temurin OpenJDK `17.0.21`）与 `C:\Android\Sdk`（Android Command-Line Tools + `platform-tools` + `platforms;android-34` + `build-tools;34.0.0`）完成零 Android Studio 轻量部署，并持久化用户环境变量 `JAVA_HOME` / `ANDROID_HOME` / `ANDROID_SDK_ROOT`。
- 在 `frontend/` 安装匹配 `@capacitor/core@6.2.4` 的 Capacitor 6 原生插件（`@capacitor/cli@6`、`@capacitor/android@6`、`@capacitor/app@6`、`@capacitor/keyboard@6`、`@capacitor/status-bar@6`、`@capacitor/preferences@6`、`@capacitor-community/sqlite@6`）。

### 3 处安卓真机关键隐患修复
- **Capacitor 6 原生插件注册（`frontend/src/platform/androidNativeHost.ts`、`bridge.ts`）**：由旧式 `Capacitor.Plugins[name]` 改为 `Capacitor.isPluginAvailable(name)` + `registerPlugin(name)`，并接入原生 `Keyboard` 软键盘高度监听，避免真机跳过本地 SQLite 引擎退回离线演示模式。
- **Android SQLite 原生事务与 WAL 兼容（`frontend/src/platform/androidNativeHost.ts`）**：将返回结果行的 `PRAGMA journal_mode = WAL;` 改由 `plugin.query()` 执行（规避 Android `execSQL` 报错），事务改走 `@capacitor-community/sqlite` 原生 `beginTransaction` / `commitTransaction` / `rollbackTransaction`。
- **只读原稿静态目录与自适应图标（`frontend/scripts/stage-android-story.mjs`、`stage-android-icons.py`、`build-android-release.ps1`、`.github/workflows/*.yml`）**：将原稿同步目标修正至 WebView 根目录 `android/app/src/main/assets/public/xueluo-story/` 并排在 `cap sync android` 之后；新增 `stage-android-icons.py` 生成全套 mdpi–xxxhdpi 传统与自适应 Q 版林翩翩桌面图标（墨松青 `#15231B` 底色）；在 `build-android-release.ps1` 中支持中文目录自动挂载临时 ASCII NTFS 联接点并剥离 `.map` 文件；`AndroidManifest.xml` 允许本地局域网 HTTP 模型端点（`usesCleartextTraffic="true"`）。

### 实际验证与产物
- **Gradle 编译**：`assembleDebug` 一次编译通过（`BUILD SUCCESSFUL in 1m 45s`，215 tasks），生成可直装 APK：[frontend/release/雪落无声_0.2.0_Android_debug.apk](file:///e:/个人开发项目/跑团开发/frontend/release/雪落无声_0.2.0_Android_debug.apk)（**22.18 MB**）。
- **APK 签名与结构核验**：
  - `apksigner verify` 通过（Android Debug 有效签名）；
  - `aapt2 dump badging` 确认：`package='cn.xueluowusheng.client'`、`versionCode=2`、`versionName='0.2.0'`、`minSdk=22`、`targetSdk=34`、`label='雪落无声'`、`INTERNET` 权限、全 4 架构（`arm64-v8a / armeabi-v7a / x86 / x86_64`）；
  - ZIP 内部校验确认：`index.html`、`android-engine.mjs`、`builtin-model.local.json`、`xueluo-serif-400/600.woff`、25 张 `.webp` 素材、3 份 `xueluo-story/*.md` 原稿与 `ic_launcher_foreground.png` 全部就位，0 个 `.map` 冗余文件。
- **总包同步**：刷新 [雪落无声_v0.2.0_完整发布与源码包.zip](file:///e:/个人开发项目/跑团开发/雪落无声_v0.2.0_完整发布与源码包.zip)（含 `01_PC桌面版_双击即玩/` + `02_安卓端_直接安装APK/` + `03_完整项目源码与原稿/`），通过 `testzip()` 完整性与零密钥源码检查。
- **未测项说明**：本机未连接物理安卓手机或安卓模拟器，APK 已通过静态签名/资源核验，尚待传至你的安卓手机真机点击安装实测。

---

## [2026-12-03 15:46–16:12] 前端 P0–P3 全套质感、性能与双端交互升级

### P0｜离线书卷字体与素材瘦身（50.63 MB → 5.78 MB）
- **素材 WebP 化与预解码**：
  - 新增 `frontend/scripts/optimize-media-webp.py`，将 `frontend/public/media/v0.1/` 中 25 张技术副本 PNG（15 张林翩翩立绘 RGBA 保真透明 + 3 张背景 + 7 张 CG）全部转为高质量 WebP（`quality=90, method=6`），同步更新 `manifest.demo.json`；素材总体积由 **50.63 MB 降至 5.78 MB（瘦身 88.6%）**。
- **离线书卷字体子集**：
  - 新增 `frontend/scripts/build-serif-subset.py`，基于开源 SIL OFL 1.1 `Noto Serif SC` 生成 `frontend/public/fonts/xueluo-serif-400.woff` 与 `600.woff`（各 1.6 MB，覆盖 4,254 常用简中与古典书卷字/标点），在 `frontend/index.html` 通过相对路径加载，彻底解决 Windows/Android 离线回退到旧版点阵宋体的问题。
  - 更新 `frontend/src/design/tokens.css`、`frontend/src/reader/reader.css`：支持「书卷宋体 / 温润楷体 / 清晰黑体」三档正文字体实时切换。

### P1｜戏台在场感、阅读器性能优化与掷骰细节
- **戏台增强（`frontend/src/presentation/CharacterStage.tsx`、`presentation.css`）**：
  - 新增离屏 `Image.decode()` 预解码与 `face_to_face` 白名单差分空闲预热，消除首次切立绘/背景闪白；
  - 在严格守住 `behind_wall / unknown_voice` 零人脸红线（R14/R15）前提下，`face_to_face` 态若某轮模型漏填表情字段自动保持上一表情或回落至「通常」，杜绝立绘凭空消失；
  - 新增按公开时辰 `time_of_day` 驱动的晨/日/暮/夜微妙光氛层（`.stage-time-tint`），以及同存档跨地移动时的 2.6 秒宣纸过场题签（`.stage-scene-plaque`）；移动端赏画末句补全对白引号与 4 行裁切防遮脸。
- **阅读器重构（`frontend/src/reader/InkThinkingStrip.tsx`、`StoryBlockRow.tsx`、`NovelReader.tsx`、`CheckSlip.tsx`、`FateSlip.tsx`）**：
  - 拆分独立的 `InkThinkingStrip` 计时组件 + `React.memo` 包装 `StoryBlockRow`，隔离每秒计时刷新对历史长流的无效重渲染；
  - 仅为新落笔回合追加 260ms 柔和墨迹浮现；收紧短页回切 `wasAtBottomRef` 阈值至 `24px` 防止中途浏览被拉回底部；
  - 失败/中止恢复条新增「改写重发」（自动将上轮玩家输入填回输入框并聚焦）；
  - 历史回合末尾新增平时隐形、悬停/聚焦显现的「复制 / 改写 / 回溯（二次确认）」轻操作条；
  - 为 `CheckSlip` 与 `FateSlip` 补全 1–20 越界校验提示与回车提交，统一 `FateSlip` 落定滚骰反馈。

### P2｜旧卷分支树检索、7 席画卷图鉴与全局音频联动
- **旧卷重构（`frontend/src/history/HistoryArchiveView.tsx`、`frontend/src/play/play.css`）**：
  - 按后端 `parent_branch_id` 渲染缩进式故事分支树（标注 `分自「…」`）；
  - 回溯节点按 `农历 · 地点` 分组，支持关键词检索与 `最新 / 正序` 排序切换；
  - 「已见画卷」升级为 `已收录 X / 7` 展示，未解锁画卷以零剧透宣纸暗纹占位（严格遵循 R17）。
- **画卷翻阅与音频全局状态（`frontend/src/presentation/CgCurtain.tsx`、`AudioBar.tsx`、`frontend/src/App.tsx`、`useGameSession.ts`）**：
  - `CgCurtain` 支持平滑加载显影，图鉴模式下支持 `← / →` 键盘与左右手势翻阅及 `X / N` 计数；
  - 将 `audioPlaying` 提升至全局 `useGameSession`，修复「小笺」调高音量与顶栏 `AudioBar` 状态脱节及跨 960px 切壳丢状态的问题。

### P3｜设置预览、PC 原生与移动端手势打磨
- **小笺（`frontend/src/settings/SettingsView.tsx`）**：新增正文字体切换、2 行实时书卷排版预览框、跨服务商切换已保存配置时的主密钥提示、以及折叠式「桌面快捷键一览」。
- **PC 桌面端（`frontend/src/shell/DesktopShell.tsx`、`shell.css`、`frontend/electron/main.mjs`）**：新增戏台与书卷间可拖拽调宽分隔线（记忆偏好、双击复原）；新增 `Ctrl+B`（戏台开关）与 `Ctrl+I`（方知宥近况）；Electron 启动改为 `show: false` + `ready-to-show`（配 1800ms 兜底）消除首帧闪屏。
- **Android 移动端（`frontend/src/shell/MobileShell.tsx`、`shell.css`）**：三态书卷升级为跟手阻尼拖拽；放大三态切换键与输入工具栏触控高度；`纯读` 态自动微缩顶栏腾出更多正文行高。

### 实际验证与打包产物
- **静态检查**：`npm run typecheck` 0 错、`check:public-boundary` 0 泄漏、`npm run build` 成功、`impeccable detect --json src` 返回 `[]`。
- **双端 Chromium 实机验收（`1440×900` & `390×844`）**：0 控制台报错、0 网络失败请求；WebP 立绘/CG 与离线 `XueLuoSerif` 字体均 200 加载；字体切换、实时预览、音频滑块与顶栏同步、拖拽分栏与双击复原、段尾微操作、快捷键 `Ctrl+B/I`、检定越界提示、分支树缩进、章节检索与排序、7 席图鉴与 `CgCurtain` 展卷、移动端 `纯读` 微缩顶栏与 `赏画` 构图（0 横向溢出）全部通过。
- **桌面出包与冷启冒烟**：重编 Windows 独立绿色便携版 `frontend/release/雪落无声_0.2.0_绿色便携版.exe`（由 125 MB 瘦身至 **109.20 MB**），隔离 `--user-data-dir` 冷启 6 秒存活、自动激活内置模型、DPAPI 落盘与 `window ready-to-show` 正常；同步刷新总整合包 `雪落无声_v0.2.0_完整发布与源码包.zip` 并通过 `testzip()` 完整性校验。

---

## [2026-12-03 15:25–15:35] 方案 B 去正则瘦身验收全通（12/12）与最终版 Windows `.exe` 出包

### 引擎侧（Codex 方案 B 重构：`packages/engine/`）
- **彻底移除正文中文词组正则复审**：
  - `packages/engine/src/domain/narrative.ts` 由 589 行瘦身至 286 行；移除 `movement-evidence.ts`、`questionEvidence`、中文词组匹配等脆弱语义正则，保留全部结构化硬红线（日期门禁、日历 DAG、墙缝封死禁隔墙递香囊、锁骰/命运骰、未辨身份禁提真名、隔墙面容拦截、`fast_forward` 边界与 OOC 隔离）。
  - Stage 2 填表员支持语义反馈 `writer_issue`（如 `player_agency`、`unauthorized_transition`），仅在真正越界时触发作家重写；清理过时正则单测后保持 **35 个文件 / 451 项自动化测试全绿**。

### 双端同步与打包产物
- 重编 PC 引擎包 `frontend/dist-electron/engine.mjs` 与安卓引擎包 `frontend/dist-android/android-engine.mjs`（瘦身至 296 kB）。
- 重新打包 Windows 独立免解压版 `frontend/release/win-unpacked/雪落无声.exe` 与单文件便携版 `frontend/release/雪落无声_0.2.0_绿色便携版.exe`（合入方案 B 引擎 + 前端 6 项体验优化 + 6 项滚动修复 + `timeout_seconds` 透传 + Q 版林翩翩图标 + 内置智谱 `glm-4.7` 脱敏配置）。
- 打出总整合归档包 `雪落无声_v0.2.0_完整发布与源码包.zip`（约 253 MB，含 `01_PC桌面版_双击即玩/`、`02_安卓端_引擎与构建包/`、`03_完整项目源码与原稿/`，已通过 `testzip()` 完整性与零密钥源码清洗校验）。

### 最终全链路真模型实测（隔离临时 SQLite，内置 `glm-4.7`）
- **自动化与安全**：`check:fixtures`、`typecheck`、`vitest run`（**35 文件 / 451 测试**）全绿；`check:public-boundary` 0 泄漏。
- **全链路 12 / 12 项全部通过（0 玩家重试，31 次 HTTP 请求 100% HTTP 200、0 超时，作家均耗 7.5–8.8s / 填表员 2.4–2.5s）**：
  1. `雪落无声.exe` 隔离零存档冷启：自动激活内置智谱 `glm-4.7`，DPAPI 加密落盘 `secrets.dpapi.json`，主窗口加载就绪无报错。
  2. **永定门偷听教学骰**：`needs_character_setup` → `select_specialty(cunning)` → DC 10 (+2) → `GM 代掷`（`16 + 2 = 18`）→ 0.4s 落盘原稿对白（0 重试）。
  3. **永定门 → 转观察院交接**：走近（6.4s）→ 答话 → 同意转送（13.2s）**1 次直达 `痘神庙东偏院`**。
  4. **观察院看院人落簿**：18.3s 0 重试通过，正确进入看院人待答停点。
  5. **有限快进（`fast_forward` 30 分钟）**：在自由行动态 11.5s 1 次通过；在 `npc_question_pending` 待答态准确拦截返回 `FORBIDDEN`。
  6. **场外问答（OOC 单步快通道）**：单次请求直出（3.9–7.5s），0 改写游戏时钟。
  7. **历史与存档管理（7/7）**：`revise_expression`、`backtrack_to_turn`、`activate_branch`、`renameCampaign`、口令加密 `exportSaveArchive`/`importSaveArchive`、`exportNovelMarkdown`、`deleteCampaign` 全通。
  8. **S03 隔门未辨声红线**：7.2s 1 次通过（0 泄露姓名、`charAsset = null`）。
  9. **S02 偏院当面多轮情感互动**：12.2s / 12.6s 均 0 重试通过。
  10. **D+7（三月十三）回令送达**：11.8s 1 次通过，SQLite 落账 `return_order_received`。
  11. **D+10（三月十六）偏院旧缝被堵**：7.9s 1 次通过，SQLite 落账 `courtyard_crack_blocked`。
  12. **离城触发命运骰 → PE 结局 & HE 和解推进至后日谈**：离城 22.9s 0 重试触发「这一下，看运气。」→ 自掷 `15` 点 0.4s 宣告 `PE`；HE 和解 14.0s 推进至 `HE/afterword`。
- **明确记录未测项**：安卓 `.apk` 真机安装实测、DeepSeek / Gemini 第二家 API 抽测尚未执行。

---

## [2026-12-03 14:47–15:01] 前端 6 项体验优化与顶栏减负

- **改动文件**：
  - `frontend/src/shell/DesktopShell.tsx`：移除桌面顶栏易误触的「窗口置顶（图钉）」按钮，顶栏减负；为 `Ctrl+T` 主题切换增加输入框焦点保护（输入文字时不误切主题）。
  - `frontend/src/session/useGameSession.ts`：修复跨存档/支线切换草稿串档 Bug，切至空白草稿的存档时自动清空输入框（`setDraft(saved ?? '')`）。
  - `frontend/src/play/PlayComposer.tsx`、`frontend/src/play/play.css`：在导语未确认、择定本事、检定/命运骰待掷、本轮失败/中止、全卷终等阻断态下，自动锁定「行动」输入并展示温和引导条（`.action-gate-bar`），同时保持「场外」提问通道可用。
  - `frontend/src/reader/NovelReader.tsx`：新增对白书卷引号归一排版（未带引号自动补 `「…」`，已带不重复套）；等待落笔文案按耗时分三段温和安抚（`正在落笔` → `正在斟酌行文` → `仍在落笔，请稍候`）。
  - `frontend/src/shell/TitleView.tsx`、`frontend/src/shell/shell.css`：存档列表新增当前游玩存档「当前」徽章与相对更新时间（`刚刚 / N 分钟前 / 昨天`）。
  - `frontend/src/play/StatusDrawer.tsx`：「入京随身旧物」文案更正为「入京初始行囊」，避免与动态背包混淆。
- **实际跑过的验证**：
  - `npm run typecheck`、`check:public-boundary`（0 泄漏）、`npm run build` 全部通过；`impeccable detect --json src` 返回 `[]`。
  - 真实浏览器（`1440×900`）6/6 项逐一实测通过：无置顶按钮、导语阻断提示与 `行动/场外` 切换解禁、跨存档草稿完全隔离、`当前` 徽章与 `刚刚` 时间、S02 对白引号不重套、近况抽屉文案、0 控制台/未捕获报错。
- **未测或已知遗留**：已随 `15:25–15:35` 方案 B 出包一并合入最新 Windows `.exe`。

---

## [2026-12-03 上午 ~ 中午] 叙事双步架构解耦、超时治理与契约 v0.3.0 对齐

### 引擎侧（Codex 负责，`packages/engine/`、`packages/contracts/`）
- **超时与思考模式治理**（`packages/engine/src/providers/index.ts`、`packages/contracts/README.md`）：
  - 为 GLM-4.7 系列剧情 JSON 请求增加关闭思考参数，并配合 400/422 能力回退缓存；真实请求超时从 45s 频发降至 **0 超时**（平均 1–12s）。
  - 公开契约新增可选 `timeout_seconds`（15–180 秒整数，旧档缺省 45 秒）。
- **叙事双步解耦**（`packages/engine/src/narrative/writer.ts`、`prompt-instructions.ts`、`event-choices.ts`、`extraction-check.ts`、`model-output.ts`、`departure-evidence.ts`、`turn-preset.ts`、`index.ts`）：
  - 拆分为 **Stage 1 作家（仅产出自然正文 `blocks`）+ Stage 2 填表员（只读正文与本轮白名单，提取 `events` / `response_point` / `decision` / `presentation`）**。
  - 按错误类型分流重试：填表类错误保留作家已写好的正文仅重试填表员，只有真正碰触正文红线才重写正文；`ooc_question` 走单步快速通道。
- **规则与证据校准**（`packages/engine/src/domain/narrative.ts`、`movement-evidence.ts`、`ending-evidence.ts`）：
  - 修复隔墙认声听觉证据、正式转收容需完成检视并到二月十三清晨、封死墙缝禁止递香囊。
  - 放宽同句问号后的自然叮嘱尾句与普通回合无尾问祈使句降级；支持离城跨相邻句证据识别。

### 前端侧（Antigravity 负责，`frontend/`）
- **契约 `timeout_seconds` 对齐**：
  - `frontend/src/api/localEngineAdapter.ts`：`saveModelConfig` 与 `testModelConnection` 透传 15–180 整数 `timeout_seconds`；`getModelConfig` / `activateBuiltinModel` 读取 `cfg.timeout_seconds ?? 45`。
  - `frontend/src/platform/androidNativeHost.ts`：同步 `activateAndroidBuiltinModel` 返回类型与超时透传。
- **引擎包同步重编**：
  - 同步更新 `frontend/dist-electron/engine.mjs` 与 `frontend/dist-android/android-engine.mjs`。

---

## [2026-12-03 04:00–04:15] 前端滚动位置保持与防跳顶专项修复

### 改动文件
- 新增 `frontend/src/platform/usePreserveScroll.ts`：标签页切回可见首帧通过 `useLayoutEffect` 同步还原 `scrollTop`。
- 修改 `frontend/src/shell/shell.css`：新增 `.workspace-pane` 与 `.is-hidden-pane`，替代卸载式条件渲染。
- 修改 `frontend/src/shell/DesktopShell.tsx`、`frontend/src/shell/MobileShell.tsx`：
  - `卷首 / 行记 / 旧卷 / 小笺` 四视图常驻保活，非行记页暂停飘雪画布；移动端 `图文 / 赏画 / 纯读` 切换不再卸载阅读器与输入框；无存档时禁用 `行记` 按钮；顶栏双击最大化排除内部按钮点击。
- 修改 `frontend/src/reader/NovelReader.tsx`、`frontend/src/reader/reader.css`：
  - 移除 `.reader-viewport` 全局 `scroll-behavior: smooth` 与历史正文入场闪烁动画；
  - 切回 `行记` 或切换存档时瞬时定位（在底直达底部、中途精确回到原像素），仅新内容追加时平滑跟滚；
  - 移除挂载即误写第 0 段书签的 `IntersectionObserver`，改为用户真实滚动 450ms 防抖保存 `reading_cursor`。
- 修改 `frontend/src/shell/TitleView.tsx`、`frontend/src/history/HistoryArchiveView.tsx`、`frontend/src/settings/SettingsView.tsx`：全页接入 `usePreserveScroll`；存档行内重命名改用 `focus({ preventScroll: true })`。

### 验证记录
- `npm run typecheck`、`check:public-boundary`、`npm run build` 0 报错；`impeccable detect --json frontend/src` 返回 `[]`。
- 真实浏览器实测（`1440×900` 桌面 + `390×844` 移动，0 控制台报错）：`旧卷 ↔ 行记`、`小笺 ↔ 行记`、切昼夜主题、开合近况抽屉/戏台/快进、移动 `图文 ↔ 赏画` 全部 0px 跳顶、0 从头扫到底部。

---

## [2026-12-03 02:30–04:00] Wave 3 全端体验打磨、内置模型注入与双端一键打包体系

### 改动亮点
- **音频与动效气氛**：
  - `frontend/src/presentation/audioEngine.ts`、`AudioBar.tsx`、`SnowCanvas.tsx`、`CharacterStage.tsx`、`CheckSlip.tsx`、`FateSlip.tsx`、`CgCurtain.tsx`：三通道音频 + 程序化古风拟音、飘雪粒子、双缓冲 480ms 背景淡入（17 地点映射）、d20 滚骰印章与 CG 卷轴展开动效。
- **玩家体验与桌面原生能力**：
  - 新增 `StatusDrawer.tsx`（方知宥公开近况）；`SettingsView.tsx` 支持多配置档切换（仅存非密钥元数据）与可折叠高级参数；`PlayComposer.tsx` 自动增高输入框与窄屏 `@container` 自适应；桌面端快捷键（`Ctrl+1..4`、`Ctrl+\`、`Ctrl+T`）、窗口位置记忆、中文右键菜单与系统原生存档弹窗。
- **自定义图标与 Windows 独立 `.exe`**：
  - 导入 Q 版林翩翩立绘为 `frontend/electron/logo-source.jpg`，新增 `frontend/scripts/build-icon-from-logo.py` 生成宣纸古铜框圆角图标（`icon.ico` / `icon.png` / `public/icon.png`）。
  - 配置 `frontend/electron-builder.json`（`asar: false`），新增 `frontend/scripts/build-win-release.ps1` 与 `frontend/一键打包PC版.cmd`，产出免解压版 `frontend/release/win-unpacked/雪落无声.exe` 与单文件便携版 `frontend/release/雪落无声_0.2.0_绿色便携版.exe`（含旧开发数据一次性自动迁移）。
- **安卓 APK 闭环与 CI 自动化**：
  - 新增 `frontend/scripts/build-android-engine-bundle.mjs`、`frontend/src/platform/androidNativeHost.ts`、`frontend/scripts/build-android-release.ps1`、`frontend/一键打包安卓APK.cmd`、`.github/workflows/build-android-apk.yml`、`.github/workflows/release-dual-platform.yml`。
  - 编写操作手册：`docs/handoff/BUILD_AND_RELEASE_GUIDE.md`、`docs/handoff/ANDROID_APK_BUILD_GUIDE.md`。
- **内置智谱 Coding Plan 私密注入机制（0 明文进源码/公开区）**：
  - 新增 `frontend/.env.builtin.example`、本地忽略文件 `frontend/.env.builtin.local`、`frontend/server/builtinModelLoader.mjs`、`frontend/scripts/stage-builtin-model.mjs`，更新 `frontend/.gitignore`。
  - 前端 `SettingsView.tsx` 新增「内置体验 / 自定义 API」切换与智谱 Coding 预设，Electron/Vite/Android 三端首启自动激活且不向渲染层暴露任何原始密钥。

---

## [2026-12-02 晚 ~ 12-03 凌晨] Wave 1–2 基础架构、双壳客户端与本地引擎首次合体

- 完成 Local-First 架构对齐文档 `docs/handoff/CODEX_LOCAL_ENGINE_ALIGNMENT_v0.2.md` 与协同红线 `AGENTS.md`。
- 搭建 `frontend/` React 19 + TS 5.7 + Vite 6 + Electron 35 客户端与宣纸/寒夜墨卷双主题 Design System，接通 Codex 本地 SQLite 引擎。
- 实现流式/异步回合等待条（`正在落笔` + 计时 + `停止`）、行内失败/中断恢复条（`重试本轮`）、`retryFailedCommand` 异步失败修复、`快进` 浮层、历史行内改写抽屉（润色/改写事实开支线）、卷首存档改名与二次确认删除、`FateSlip` 命运骰与 6 结局印章横幅。

---

## 维护约定（后续更新模板）

每次完成一轮实质改动或重新出包，请按以下格式在顶部追加：

```markdown
## [YYYY-MM-DD HH:mm] 本次更新主题
- **改动文件**：...
- **解决的问题 / 新增能力**：...
- **实际跑过的验证**：（自动化测试数 / 真模型实测项 / `.exe` 或 `.apk` 出包核验）
- **未测或已知遗留**：...
```
