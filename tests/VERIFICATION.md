# Local-First v0.2 验收记录

## 2026-12-09　v23.3 故事基线与迁移 008

| 根目录离线验收 | 实际结果 |
| --- | --- |
| `npm.cmd run check:fixtures` | 退出 0，S01–S04 公开夹具与生成结果一致 |
| `npm.cmd run typecheck` | 退出 0，`tsc --noEmit` |
| `npm.cmd test` | 退出 0，39 个测试文件、740 项全部通过 |

- **原稿**　从 v23.3 目录实读 00、01、02 与七张 CG，十文件清单 SHA-256 为 `30d5a64e1b89dbc5bab88bd7f1d98417af8b86955a508e9f91fa121a1060f28b`。验证了新版晨检、取扇、NPC 见闻和 R0.5 锚点。官方 03 的全局段与 04 的 `wb_1645_final_farewell`、`r2_07_exact_example` 均进入了相应回合的 Writer 提示。03、04 仍可由工作台覆盖。[来源回归](narrative/sources.test.ts)
- **旧档**　真实磁盘 SQLite 与加密包覆盖 v19.0、v20.0、v22.0、v22.8。中断 008 后，局记录、操作回执、发布指纹和迁移号同时回滚，再次打开可正常升级。旧地名按当前厅殿显示，旧候选正文、事件与 CG 曝光照原记录恢复。旧晨检缺少结果的事件也能通过导入时的逐项重演核对。[迁移与导入](storage/story-v20-migration.test.ts)
- **后殿留观**　初十病铺留观，十一、十二两晨仍发热无疹，十二日晨检后才明显出疹。实测十三晨当日在后殿见疹再转送、退热无疹放行、离庙或隔日的检查不能沿用。旧档同日已查且缺少结果的记录可补录一次，保留原时刻。初遇 CG 可在同殿衣架旁相望时触发。[日历与地点](scenarios/calendar.test.ts) · [晨检重演](rules/calendar.test.ts) · [CG](narrative/g2-illustrations.test.ts)
- **工作台与提取器**　W01–W03 分别从初夜病铺、梦醒听见衣架旁响动、十二日取扇接入。普通回合收到非法 `question_from` 时只重试提取器，原稿及有效的无问号对白均能正常提交。[工作台](scenarios/writer-workbench.test.ts) · [提取修复](scenarios/model-proposal-repair.test.ts)

本轮验证覆盖契约和引擎。客户端宿主的原稿路径及发布包由前端组接续。

## v0.8.7 引擎复查 · R01–R28 当轮状态

故事基线 v22.8，SQLite 迁移 007。以下结果来自本轮离线复跑。模型请求使用注入的 HTTP 替身，持久化场景使用临时磁盘 SQLite。已有客户端与真模型记录见 [v0.8.7 交接单](../docs/handoff/SESSION_PROGRESS_v0.8.7_HANDOFF.md) 及下方历次验收。

| 本轮命令 | 实际结果 |
| --- | --- |
| `npm.cmd run check:fixtures` | 退出 0，公开夹具与生成结果一致 |
| `npm.cmd run typecheck` | 退出 0，`tsc --noEmit` |
| `npm.cmd test -- --reporter=dot` | 退出 0，39 个测试文件、712 项通过 |
| `npm.cmd run check:public-boundary`（frontend） | 退出 0，`Public boundary check PASSED: 0 private GM/source/key leaks found.` |

| 条目 | 本轮结果与证据 |
| --- | --- |
| R01 资料可追溯 | 通过。核对 3 份原稿与 7 张 CG 的字节指纹。正文和章节引用随原稿热更新同步改变，未变更的原稿及世界书复用解析结果。[来源测试](narrative/sources.test.ts) |
| R02 契约与隔离 | 通过。公开夹具和前端边界检查通过。场外答复含内部文件名或提示字段会被拒绝，诊断只保留获准的字段名。[公开边界](contracts/public-boundary.test.ts) |
| R03 开场 | 通过。确认、跳过和直接行动均可进入永定门，兼容旧档已交付的开场。[v22.8 场景](scenarios/story-v22-8.test.ts) |
| R04 首次车卡 | 通过。首次实际判定前选专长，取消后保留已有选择。[剧情规则](scenarios/story-rules.test.ts) |
| R05 教学例外 | 通过。DC10、主持示范骰的来源与范围、玩家自掷和失败结果均有覆盖。[剧情规则](scenarios/story-rules.test.ts) |
| R06 普通骰 | 通过。覆盖难度、点数、专长加值与确定结果的处置。[剧情规则](scenarios/story-rules.test.ts) |
| R07 确认与撤回 | 通过。确认前可取消，待报点状态可恢复，重复报点只结算一次。[故障恢复](scenarios/recovery.test.ts) |
| R08 骰值持久性 | 通过。超时、重启、重生成与导入后沿用已锁骰值。[故障恢复](scenarios/recovery.test.ts) |
| R09 原子提交 | 通过。注入提交故障后，正文、事件、版本和 outbox 一起回滚。[故障恢复](scenarios/recovery.test.ts) |
| R10 候选一致性 | 通过。候选采用时同步事实与待答点，预览不产生曝光。历史事实改写及表达修订保留对应版本。[事实改写](scenarios/edit-fact.test.ts) · [表达修订](scenarios/revise-expression.test.ts) |
| R11 分支恢复 | 通过。回溯保留原路线，恢复对应节点的事实、人物视野和阅读状态。[工作台](scenarios/writer-workbench.test.ts) · [事实改写](scenarios/edit-fact.test.ts) |
| R12 知识与承诺 | 通过。跨夜记得已说定的约见，告别后各自经历按知情范围记录。愿意、获准和实际离开分别落账。[长程记忆](scenarios/playtest-r20.test.ts) · [离城证据](scenarios/ending-evidence.test.ts) |
| R13 人物与回应点 | 引擎通过。涵盖授权简答、问句提取和同轮相认。人物台词的作者语义评审沿用历次记录。[回应点](rules/pending-question.test.ts) |
| R14 现场可见性 | 引擎通过。隔墙没有现场脸部与视觉 CG，当面可依画面批准演出。[演出测试](narrative/g2-illustrations.test.ts) |
| R15 身份保护 | 通过。未知声源保持匿名，已认声线及当面相认采用对应公开称呼。[检查点显示](scenarios/display-checkpoints.test.ts) |
| R16 场景与音频 | 引擎转场通过。提及异地保持原场景；两端音频播放沿用历史客户端记录。[移动规则](rules/semantic-movement.test.ts) |
| R17 CG 条件 | 引擎通过。七张 CG 均覆盖候选阶段、视觉许可与曝光排除，支持自然改写和无对白画面。[CG 测试](narrative/g2-illustrations.test.ts) |
| R18 CG 曝光 | 回执协议通过。实际确认前保持未曝光，重复确认幂等，回溯后保留已看状态。屏幕显示时机见历史客户端记录。[CG 测试](narrative/g2-illustrations.test.ts) |
| R19 幂等受理 | 通过。重复操作返回原结果，同一操作 ID 更换负载会拒绝。[故障恢复](scenarios/recovery.test.ts) |
| R20 双版本竞争 | 通过。过期事实版本或会话版本拒绝写入，旧生成任务不能提交到新分支。[故障恢复](scenarios/recovery.test.ts) |
| R21 停止与恢复 | 通过。覆盖停止先到、提交先到、重启接管及迟到的旧执行令牌。[故障恢复](scenarios/recovery.test.ts) |
| R22 断流补取 | 通过。重开后按游标从本地 outbox 补取，已提交回合无需再次生成。[故障恢复](scenarios/recovery.test.ts) |
| R23 手机与 PC | 本轮仅复查前端公开边界。v0.8.7 双端发布与既有浏览器抽测见交接单，本次改动未做设备复测。 |
| R24 时间与授权 | 通过。覆盖普通行动耗时、快进授权和自定义停点，以及将近子时、跨夜丑时与写回旧时段的区分。[时钟](rules/calendar.test.ts) · [快进](scenarios/fast-forward.test.ts) |
| R25 动态日历 | 通过。D0 随实际起病落账，最晚二月廿五。覆盖跨月、回令、调查取证与墙缝封堵。[v22.8 场景](scenarios/story-v22-8.test.ts) · [调查链](scenarios/calendar-inquiry.test.ts) |
| R26 命运骰 | 通过。在实际离城或启航时检查病险与照护，验证 10/11 分界、锁骰、重开及分叉。[命运骰](scenarios/ending-fate.test.ts) |
| R27 终局与尾声 | 通过。覆盖六类结局的分类、和解待答、后日谈与终章权限。[结局规则](rules/fate-roll.test.ts) · [结局场景](scenarios/ending-fate.test.ts) |
| R28 备份与发布边界 | 引擎与边界检查通过。旧档迁移与加密导入保留历史、回执和锁骰；跨站解析的主密钥和解析密钥分别保护。发布包验收沿用交接单。[迁移](storage/story-v20-migration.test.ts) · [供应商](narrative/providers.test.ts) |

## 2026-12-05 R20 复查整改

| 实际命令 | 结果 |
| --- | --- |
| `npm run check:fixtures` | 退出 0 |
| `npm run typecheck` | 退出 0 |
| `npm test` | 退出 0，37 个文件、488 项通过 |

`tests/scenarios/playtest-r20.test.ts` 共 31 项。最近一轮补充了下列真实磁盘 SQLite 和受控 HTTP 回归。

- 当面相认与带姓名的正文、问句、公开事实同轮提交。事件前仍拦截历史私记。匿名声源退场仍保持匿名。
- 夜里接「到了清晨」「到了天亮」或「到了凌晨」按跨日检查。缺少耗时时只重跑提取，补记后提交次日。显式写回旧日期的正文仍须重写。
- 概括问句时保留有正文依据的九类称谓。缺省时可从带说话者的对白补齐，未知声源只返回匿名称呼。同步校验分支回退、候选采用、表达修订和快进停点中的公开称呼。
- 永定门只从完整的 4.1 带入一次 4.1f。离开城门后，病相话题可单独检索 4.1f。

本轮没有调用付费模型供应商，也没有执行客户端打包或真机验收。

## 2026-12-05 第 20 轮实跑整改

Windows、Node 22.14.0、npm 10.9.2、Vitest 3.2.6。故事基线 v20.0，SQLite 迁移 005，公开契约 0.3.0。回归使用临时磁盘 SQLite、受控的 OpenAI 兼容 HTTP 响应和只读原稿加载器。

| 实际命令 | 结果 |
| --- | --- |
| `npm run check:fixtures` | 退出 0，公开夹具与边界校验通过 |
| `npm run typecheck` | 退出 0 |
| `npm test` | 退出 0，37 个文件、473 项全部通过 |

| 工作包 | 确定性回归证据 |
| --- | --- |
| T1 | 经过 35 个回合、告别换场与跨夜重逢后，约定与旧话仍可承接。覆盖守卫所知、旧存档从已采用候选恢复公开来源、短心境词免误拦与完整私记防泄漏。 |
| T2 | 永定门、观察院、痘神庙与偏院均加载完整通用指导。二月十一提出同行及继续考虑时保持 R3、R4.1、R6 联动。初十 18:30 可记首次入睡，梦醒后按原稿接续照面相认。 |
| T3 | 简答和睡下的实际授权、逃跑判定与退队、同轮先聊后离场均通过。首稿三次提取后重写，新稿仍可完整使用三次提取，五次拒绝均记入内部诊断。 |
| T4 | 普通回合漏记跨夜耗时可纠正，倒退到早先时段的正文须重写。两张《礼拜》均能按相邻可见语句批准，否定、假设、跨段证据仍拒绝。覆盖未辨当面与隔墙身份，以及真实提问者称呼。 |
| T5 | 场外请求排除幕后章节和人物私记，显式原作条目检索仍通过。快进可选目标到达两阶段，记录实际等候时长，原先仅传分钟数的调用通过原有回归。 |

新增 `tests/scenarios/playtest-r20.test.ts` 共 16 项。补充 `tests/narrative/g2-illustrations.test.ts` 负向断言，并更新 `tests/narrative/sources.test.ts` 的常驻检索和场外隔离预期。本次未调用付费供应商，未执行客户端打包与设备验收。

## 2026-12-04 v0.5.0 P0–P3 升级与真模型实跑验收

2026-12-04 在 Windows、Node 22.x、Vitest 3.2.6 下执行 `npm run check:fixtures`、`npm run typecheck` 和 `npm test`，三条命令均以 0 退出。最终 **36 个文件、456 项全部通过**。故事基线 **v20.0**，SQLite 迁移 **005**，公开契约 **0.3.0**（向后兼容新增可选 `StreamEvent.stage` 与 `ModelSettings.extractor_model`）。

本次新增并实跑通过：
- `tests/narrative/sources.test.ts`：校验 `v20.0` 全部 `ref-r1`–`ref-r6`、`ref-r41`–`ref-r44`、`ref-continuity`、`ref-vitality`、`ref-reconcile`、火德观 `#lin`（老林头运行附件）、`6.3 关键交谈怎样继续` 与 `三、气口：在哪里把这一轮交给玩家` 完整入文且**零截断**。
- `tests/narrative/providers.test.ts`：新增双模型分流（`extractor_model` 独立路由至 Stage 2 填表/纠错）与 `onStage`（`writing` → `extracting` → `repairing`）阶段回调断言。
- **真实供应商（`glm-4.7`）+ 真实磁盘 SQLite `v20.0` 端到端实跑**（三段核心情景）：
  - 永定门外偷听教学：`15.3s` 停于 `needs_character_setup`，实时回调 `writing → extracting → repairing`，自愈一次 `$.events` 格式偏差；
  - S02 偏院重逢（`R1/R2/R4/R6` + 气口）：`18.1s` 零重试提交（`writing → extracting`），零泄漏且自然停笔于 `npc_question_pending`；
  - S03 隔墙未知声源 + 老林头 `#lin`：`10.9s` 捕获并自愈一次 `Knowledge lacks a source` 越权，匿名隔离零泄漏（`leakedName=false`、`leakedFace=false`）。
- **双端与双签名包实测**：`frontend` `typecheck` / `check:public-boundary` / `vite build` 零错误；Windows `雪落无声_0.5.0_绿色便携版.exe` 与 Android 双包（`Android_debug.apk`、`Android_release.apk`，`versionCode=500`，`apksigner` v1+v2 均验证通过）逐字节校验含 3 份 `v20.0` 原稿、11 张 WebP 背景、10 轨 OGG 音效与新引擎特性。

## 2026-12-04 故事基线 v20.0 升级与 SQLite 迁移 005 验收

2026-12-04 在 Windows、Node 22.x、Vitest 3.2.6 下执行 `npm run check:fixtures`、`npm run typecheck` 和 `npm test`，三条命令均以 0 退出。最终 **36 个文件、455 项全部通过**。工作区包 0.2.0，公开契约 0.3.0，故事基线 **v20.0**（默认加载 `哀鸿·雪落无声_v20.0/`），SQLite 迁移 **005**，存档包格式 1（支持导出 `v20.0` 及兼容导入合法 `v19.0` 历史存档包）。

本次新增并实跑通过：
- `tests/narrative/sources.test.ts`：校验 `v20.0` 全部 10 个展开文件字节长度与 SHA-256（含更名后的 `01_人物.md` 与迁回手册的 `00_开团与主持手册.md#cg`），验证 `R4.1–R4.4` 分阶段按需检索、`R6` 自我价值检索与结团 `ref-reconcile` 检索。
- `tests/storage/story-v20-migration.test.ts`（3 项）：基于真实磁盘 SQLite 验证旧版 `v19.0`（schema v4）数据库启动自动执行 `migration005`（外键完好、旧 `operations` 幂等回放与 CG 曝光记录无损继承、触发器继续生效）、拒绝篡改哈希的伪造 `v19.0` 数据库，以及兼容解密升级导入 `v19.0` 加密备份包。
- 前端与打包验证：`frontend` 执行 `typecheck`、`check:public-boundary`、`pack:win` 与 `build-android-release.ps1` 全部通过，实机校验打包产物内 `v20.0` 原稿 SHA-256 与引擎开局冒烟通过。

## W4 高级剧情操作与最终复跑

2026-12-03 在 Windows、Node 22.14.0、Vitest 3.2.6 下执行 `npm run check:fixtures`、`npm run typecheck` 和 `npm test`，三条命令均以 0 退出。最终 22 个文件、215 项全部通过。工作区包 0.2.0，公开契约 0.3.0，故事 v19.0，SQLite 迁移 004，存档包格式 1。

R24 的 12 项快进测试验证授权分钟、提前截停、遇问停笔和异常提案回滚。事实改写的 9 项及表达修订的 8 项用磁盘 SQLite 验证新分支、原线、说话人、已锁骰、幂等重放、修订版本、读位与加密导入恢复。R25 补跑原线与改线调查链，验证普通病讯、已核附报、收到调查令、成供、问话和实际挡墙的先后及可见范围。

三种模型协议使用注入 HTTP；故事行为测试使用固定提案，生产适配器接入测试使用临时测试凭据。此次未运行付费供应商会话、作者人物语义评审、Electron 安装包或 Android 真机。

## W4 日历、正式 CG 与终局

优先级 2 三项验收命令均以 0 退出，阶段检查为 18 个文件、180 个用例。按 v19.0 原件读取动态章节和七张 PNG 元数据。真实 SQLite 场景覆盖场景切换、近似反例、展示回执、离开时的命运骰、锁骰后故障恢复、六种分类、尾声停问与分支恢复。确定性断言采用固定提案或注入的 HTTP 响应。

## W3 模型纠错与存档管理

优先级 1 实跑 `npm run check:fixtures`、`npm run typecheck`、`npm test` 均以 0 退出。13 个文件、127 项通过。契约 0.3.0、SQLite 003、故事 v19.0、存档格式 1。模型 HTTP 使用受控响应。SQLite 使用临时磁盘文件，覆盖格式错误后的同任务纠错、已锁骰复用、事务删除失败回滚、旧库时间回填、删除时的迟到响应和其他局隔离。

## 2026-12-03 合体联调前回归

故事基线 v19.0，公开快照契约 0.2.1。章节测试通过原稿加载器查询永定门、偏院、R1–R4、CG 索引及原作检索使用的标题。模型响应测试覆盖普通 JSON、首尾空白、带语言和无语言的完整围栏、截断输入、非法结构和嵌套私有字段。

磁盘 SQLite 场景验证了 S02、S03 和已认出隔墙声音的对照局，覆盖立绘获准与撤下、未知身份保护，以及展示回执跨重开恢复。开发检查点和普通开局共用生产主持适配器，供应商 HTTP 响应由测试注入。

旧 0.2.0 操作回执在数据库重开和存档导入后能恢复当时的舞台与已见 CG。成功重放的回执只包含该回执游标之前确有展示记录的 CG。实际执行 `npm run check:fixtures`、`npm run typecheck`、`npm test`，三条命令均以 0 退出。Vitest 共 11 个文件、101 个用例通过。

## 2026-12-02 W0–W2 基线

本轮验证故事基线 `v19.0`、公开契约 `0.2.0`、SQLite 数据库迁移 `002`、存档包格式 `1`。运行环境为 Windows、Node `22.14.0`、Vitest `3.2.6`。SQLite 使用 Node 自带的 `node:sqlite` 和临时磁盘数据库。故障通过提交前后、SQL 写入、主持响应和第二个引擎实例注入。数据库关闭重开在测试中执行。

| 实际命令 | 2026-12-02 本轮结果 |
| --- | --- |
| `npm run typecheck` | 退出码 0 |
| `npm run test:contracts` | 15 个用例通过 |
| `npm test -- tests/storage` | 6 个用例通过 |
| `npm test -- tests/scenarios` | S01–S04 共 36 个用例通过 |
| `npm test` | 9 个测试文件、76 个用例通过，含 S01–S04 共 36 个用例 |

W2 使用固定主持提案、合成检查点和测试用内存 `SecretStore`。三种模型协议的测试使用注入的 HTTP 响应。CG 验证覆盖资源许可与展示回执协议，真机展示、原作者人物评审和实际供应商调用留待 W3。

测试入口见 [契约隔离](contracts/public-boundary.test.ts)、[故事场景](scenarios/story-rules.test.ts)、[故障和恢复](scenarios/recovery.test.ts)、[真实 SQLite 仓储](storage/story-repository.test.ts)、[原稿定位](narrative/sources.test.ts)、[模型协议](narrative/providers.test.ts) 和 [命运骰规则](rules/fate-roll.test.ts)。

## 2026-12-05 v0.6.0 真模型引擎验收

GLM-4.7、真实磁盘 SQLite、原生 `fetch` 和 v20.0 只读原稿。L1/L2 使用新局，L6 使用 S03，L3–L5 使用隔离前置存档。各场景对应修复后的复测共 32 次操作、28 个真模型回合、58 次 HTTP 200、4 次带提示纠错，单次请求 1.0–17.8 秒，无超时或重试耗尽。

| 场景 | 复测结果 |
| --- | --- |
| L1 | 高矮两人留出偷听钩子。初十无可见红痕或疹子。背景交代独自北上，抹雪和受拦脱身均停在普通判定。 |
| L2 | 掌柜登记后入睡，首次入睡落账。二月十一清晨存档正确，`until` 自定义等候 40 分钟停在目标处。 |
| L3 | `cg_02` 与 `cg_03` 分别真实触发。未睡线先匿名、后同轮相认。环境观察由旁白回答。 |
| L4 | 三轮都加载人物一至六节和 R3、R4.1、R6。未提前说服，个别动作和语气仍可收敛。 |
| L5 | 约见、告别、六轮过渡、次日 08:30 赴约和重逢全部提交。对话记得约见内容和迟到时怎么等候。 |
| L6 | 声源和待答身份保持匿名。场外无状态变化、剧透或私有条件，仍见一句超出所问的行动建议。 |

| 实际命令 | 结果 |
| --- | --- |
| `npm run check:fixtures` | 退出 0 |
| `npm run typecheck` | 退出 0 |
| `npm test` | 退出 0，37 个文件、499 项通过 |

新增确定性回归共 11 项，覆盖风险判定漏提与非风险对照、入睡落账时段、赴约补时、礼拜相认与 CG 证据、去留检索连续性。受控 HTTP 和真模型两个层级的结果分别记录。临时脚本与测试数据库已清理。PC/Android 未打包，未进行设备验收。

逐轮阶段耗时、重试、脱敏内部诊断、事件、演出及待答点见[真模型验收交接单](../docs/handoff/CODEX_LIVE_LLM_E2E_VERIFICATION_HANDOFF.md)。

## 2026-12-05 MiniMax-M4 协议与真模型验收

第二条内置线路首次连接 HTTP 200。默认思考深度的 70,429 字符压测耗尽 4096 token，未返回正文。限定官方 Anthropic M4 请求使用低思考深度后，同一压测首次 Writer 调用在 9.6 秒内返回完整 JSON。调优批次 24 次成功 Extractor 响应均为直接 JSON。OpenAI 兼容思考包裹用受控 HTTP 与真实磁盘 SQLite 验证。

M2 通过。M1 两个普通判定、M3 的 `cg_02` 与两线相认、M6 隔墙匿名均取得实跑证据。M1 的提前交付偷听结果和 M3 漏 `cg_03` 已有确定性修复，仍待真模型确认。M4 连续三轮、M5 赴约重逢、M6 两条场外问答未验完。上游 HTTP 429 `rate_limit_error` 在独立连通复查中持续，无可用 `Retry-After` 秒数。第二线路暂不签发完整真模型验收。

配对的 16 个可比回合总耗时中位数，GLM-4.7 为 10.5 秒，MiniMax-M4 为 12.8 秒。建议默认保持 GLM-4.7，待额度窗口恢复后补验第二线路。

| 实际命令 | 结果 |
| --- | --- |
| `npm run check:fixtures` | 退出 0 |
| `npm run typecheck` | 退出 0 |
| `npm test` | 退出 0，37 个文件、513 项通过 |

临时脚本和测试数据库已清理。逐轮耗时、重试与脱敏原因、事件、演出、待答点和正文见 [MiniMax 真模型验收交接单](../docs/handoff/CODEX_MINIMAX_LIVE_LLM_VERIFICATION_HANDOFF.md)。

## 2026-12-05 文风微调与双线路复核

Writer 去掉逐轮时间戳要求，保持第二人称，减少连轮复用动作，收敛翩翩谈同行的口吻。初夜梦醒留具体余味，通用主持人尾句只从尾部旁白清理。快进使用私有 `waited_minutes` 对账，正文可以写「一盏茶工夫」，旧 R24 数字分钟仍可校验。

GLM-4.7 实测 L2 梦醒及快进、L4 三轮同行对话、L5 三轮日常过渡。最新代表段 9 轮均提交，21 次 HTTP 200、3 次带提示纠错，回合中位数 10.9 秒。快进精确记 40 分钟，当前样本未确认城门开启。L4 少了两难逼答，仍见攥衣复写与连续提问。

MiniMax-M4 的 M0 再测返回 HTTP 429 `rate_limit_error`。M1–M6 依交接单停机条件未发请求，本轮不签第二线路的真模型验收。默认推荐 GLM-4.7。

| 实际命令 | 结果 |
| --- | --- |
| `npm run check:fixtures` | 退出 0 |
| `npm run typecheck` | 退出 0 |
| `npm test` | 退出 0，37 个文件、521 项通过 |

逐轮证据和双模型口径见[真模型复核交接单](../docs/handoff/CODEX_MINIMAX_LIVE_LLM_VERIFICATION_HANDOFF.md)。临时脚本与 SQLite 已清理。

## 2026-12-05 v0.6.0 文风收口与 Prompt 前缀缓存

稳定 Writer 规则与 9 段常驻原稿进入 `system`。`user` 的时刻、待答、回合指导和输入后置，场外问答沿用短上下文。受控 HTTP 验证 Anthropic 长系统块携带 `cache_control`，明确拒收时在同一超时预算内回退字符串并记忆。回归覆盖同场景逐字节前缀、古典快进写法与独立记账、原 R24 兼容以及限定主持尾句清理。

| 真模型 | 实际抽验结果 |
| --- | --- |
| GLM-4.7 | S-A/B/C 首批与复跑各 9 轮，22 / 20 次 HTTP 200，4 / 2 次纠错，无超时或耗尽。复跑梦醒入账，快进写到城门开启处且 SQLite 前进 60 分钟。三轮日常过渡无机械报时和主持人尾句。去留改从人物处境开口，仍有旧衣与景物复写、连续追问。 |
| MiniMax-M4 | M0 单次 HTTP 200。M1 人称两轮、M4 三轮、M6 两个场外问题均提交，14 次生成 HTTP 200、2 次问句引用纠错，无超时、截断或思考链泄漏。M4 仍有一处动机二选一，样本早于最后一版去留提示。 |

GLM 作家第 2/3 轮 `cached_tokens`，S-B 首批 0 / 21,504，复跑 21,504 / 21,504。S-C 两批均为 8,192 / 8,192。MiniMax M4 作家三轮 `cache_read_input_tokens` 为 7,784 / 18,816 / 20,036。复跑可能命中前批热缓存，未测算费用节省。DeepSeek 与 Claude 本轮未真测。

| 实际命令 | 结果 |
| --- | --- |
| `npm run check:fixtures` | 退出 0 |
| `npm run typecheck` | 退出 0 |
| `npm test` | 退出 0，37 个文件、530 项通过 |

使用开发运行时、Node 原生 `fetch` 与隔离磁盘 SQLite，临时脚本、测试日志及 SQLite 路径已清理。安装包和真机未验收。逐轮时长、缓存、停点和文风前后对照见[文风与缓存交接单](../docs/handoff/CODEX_PROSE_POLISH_AND_CACHE_HANDOFF.md#五2026-12-05-引擎验收记录)。

## 2026-12-05 v0.7.0 编剧工作台离线验收

新增 18 项离线回归。11 个预设均通过真实磁盘 SQLite 建档和后续回合，覆盖偏院调查的不同阶段、驶离渡口后触发命运骰、HE 和解继续对话。自定义沙盒覆盖农历日期与时刻、可见性、存档隔离、回溯与导入导出。原有 S02、S03 和 S03_known_voice 的回归继续通过。

可选补充规则覆盖缺失、空白、4,000 字截断与下一回合读取更新。十份官方文件的字节校验均匹配。场外问答跳过补充规则。开发态轨迹仅返回回合 ID、章节引用、长度和截断状态及省略历史条数。公开快照、历史与普通运行时继续保持原边界。

| 命令 | 结果 |
| --- | --- |
| 根目录 `npm.cmd run check:fixtures`、`npm.cmd run typecheck` | 均退出 0 |
| 根目录 `npm.cmd test` | 退出 0，38 个文件、548 项 |
| 前端 `check:public-boundary`、`typecheck`、`build`、`build:engine`、`build:engine:android` | 均退出 0 |

Windows EXE 核对 v0.7.0 与已验证引擎。Android 正式与 Debug APK 的 v1、v2 签名均通过，签名分别匹配上版对应包，`versionCode=700`。两份 APK 内部引擎、官方文本和媒体资源与构建输入一致。打包采用不嵌入模型凭据的公共配置。本轮使用受控 HTTP 替身，未请求真实模型或执行设备安装。

## v0.7.0 Debug 清单复验

Vite 宿主使用独立磁盘 SQLite、临时挂载目录和受控 HTTP 提案。渲染验证使用 Edge 与缓存的 Playwright，分别运行实际组件和离线演示客户端。外部页面请求被隔离。Electron 检查依据宿主调用链和正式包静态导入，Android 检查依据 APK 内容。本轮没有真实模型调用、设备安装或重新打包。

| 项 | 结论与复现证据 |
| --- | --- |
| A1 热重载与订阅 | **引擎修复后通过。** 改动前，用同一 SQLite 连接重建运行时会把仍在生成的任务标成待恢复。拦住首个作家请求再重载，作家实际被调用两次，最后只有一个候选。改动后，四种挂载操作都在原 SSE 上收到一次后续提交及两次生成阶段。拦住作家时重载继续等待原请求，释放后共一次作家、一次提取、一次提交。另有通过新运行时取消旧请求的回归。 |
| A2 空降器 | **修复后通过。** 工作台默认表单原样提交成功。「子时」「天黑」提示可用时段和时刻格式，匿名局写实名时提示改用匿名描述。按顺治六年历表二月三十有效，三月三十被拒并说明原因。现有 RPC 错误码继续为 `INVALID_INPUT`，宿主返回可供前端提示的具体文案。 |
| A3 补充规则与体检 | **挂载通过，体检失败。** 只放 03 的目录可载入，内部轨迹含 03，删除并重载或恢复官方基线后下一轮即消失。体检清单漏了 17 个手册章节。实删「抵达与值守」后宿主仍返回 `health.ok=true`，W01 随即因找不到章节失败。`ref-r4` 的体检上限是无限，实际检索为 1,600 字。手册「2.2」与「4.1」在场外另有更短的检索上限，现有体检只表示主路径预算。 |
| B4 画卷 | **部分通过。** 已挂载锚点的长回合，上翻时未弹，回到底部后展卷。人为延迟图像，后台未送回执，回前台恰好送一次；加载前关闭记为本机跳过，刷新后未重弹。播种历史 cue 与排队时切路由均未重弹。另复现两处错误：正文与 cue 同批入队时，旧正文列表尚无锚点便弹卷。正常快速加载的图像已触发 `load`，且有自然宽度，但未进入 `is-loaded`，不透明度为 0，也没有回执。 |
| B5 可见性 | **桌面浏览器通过。** 逐一由当面切到隔墙、未知声源与离场，在切换提交的同一轮读 DOM，立绘元素均为 0。两种隔墙提示距舞台水平中心差 0 px。 |
| C6 音频 | **浏览器通过。** 实际本地 OGG 快切三首，稳态为 2 条循环、0 条渐出、0 条音效。静音及模拟退到后台时播放中的媒体为 0。返回后只听到当前曲与当前环境音，旧曲未复活。 |
| C7 显文与阅读锚 | **部分通过。** 三段同回合新文在 140 ms 时已全部显示。新段先以 `immediate` 挂载并报告已完成，父组件随后识别为新回合时直接标成 `done`。单段直接进入实际 RAF 打字时，点击将 5 字补至 240 字，1 秒后仍为 240 字。上翻后有新文提示，滚动位置保持 2510 px，改变字号行距后锚块保持一致。 |
| D8 弹窗与减弱动效 | **部分通过。** 近况、确认框、存档册和移动菜单各连续三次开关，退出后没有残留遮罩或指针锁定，背景按钮可用。Escape 后焦点都未返回打开按钮。应用减弱动效和系统减弱动效均撤掉雪景 Canvas，呼吸动画停止，Motion 的淡入仍可观察到。 |
| E9 正式包 | **静态冒烟通过。** Windows 的宿主相对导入均可解析，宿主、覆盖加载器和引擎通过 Node 语法检查，内置 3 份原稿与官方文件逐字节一致。双 APK 的 ZIP CRC 通过，内嵌引擎均含 11 个跳点和两个开发入口，未发现配置密钥文件。 |

前端接缝缺陷保留复现供前端组处理。体检应与引擎共用章节和预算来源；演出遇到明确但尚未挂载的锚点应继续等待，画卷应处理已完成加载的图片；阅读器应在新段首次挂载前确定显文阶段；受控弹窗应把焦点还给触发按钮，并为减弱偏好显式关闭 Motion 渐变。定位见 [storyOverrideLoader](../frontend/server/storyOverrideLoader.mjs)、[director](../frontend/src/presentation/director.ts)、[CgCurtain](../frontend/src/presentation/CgCurtain.tsx)、[NovelReader](../frontend/src/reader/NovelReader.tsx) 与 [StoryBlockRow](../frontend/src/reader/StoryBlockRow.tsx)。

本轮新增 6 项回归，根目录 `check:fixtures`、`typecheck`、`test` 与前端 `check:public-boundary`、`typecheck` 均通过。全量结果为 38 个文件、554 项。

## 2026-12-06 v0.8.0 全文上下文与编剧轨迹离线验收

- W01–W11 的正戏 Writer 均收到逐字保留的 00、01 全文。03 按轮读取，位于玩家输入之前，单改 03 时 system 逐字节一致。改 01 后下一轮收到新全文。超预算只删较早对话和按需考据，必载材料超额时留告警。OOC 保持单步轻量检索。
- Anthropic 测试请求的缓存块只含 Writer system。受控响应验证 Anthropic、OpenAI 兼容和 Gemini 的用量回传，以及代理拒收缓存块时的兼容回退。实际线上缓存命中率未测。
- 使用受控 HTTP 与真实磁盘 SQLite 验证翻墙进入里屋、同一背景锚点下转入柴房、立绘在离场后清除。官线回令缺前置时记录降级告警，实际地点、视野、时间和记忆照常提交。重开数据库及重新导入存档后，已批准的舞台状态可恢复。失败骰、无授权快进、匿名场景泄漏和不合法日期门禁均有负向回归。
- 首次请求发出前即可读取生成中轨迹。失败后重开数据库仍能读取原始回复和复核记录。轨迹只提供给开发运行时，公开回合、快照和存档归档继续通过隔离检查。

| 实际命令 | 结果 |
| --- | --- |
| `npm.cmd run check:fixtures` | 退出 0 |
| `npm.cmd run typecheck` | 退出 0 |
| `npx.cmd --no-install vitest run --reporter=dot` | 退出 0，38 个文件、557 项通过 |

本轮验证使用离线 HTTP 替身和自动清理的临时 SQLite 库。

## 2026-12-07 v22.0 故事基线与迁移 006

- 校验 v22.0 全部 10 份原件。00 与 01 匹配新指纹，02 与七张 CG 的指纹和 v20.0 一致。使用 v20.0 磁盘原件复算历史发布清单哈希，核验已登记的规则锚点、R0、R7 和逐字的新开场。
- 真实 SQLite 覆盖新建库、v19.0（迁移 004）和 v20.0（迁移 005）接续。升级前后的导出记录逐项一致，保留历史正文、操作回执及 CG 曝光。注入迁移中断后，旧版本与历史仍可读取，再次打开可完成升级。校验不匹配的历史发布指纹会被拒绝。
- 两种旧版本均用加密测试包验证导入，并拒绝篡改的内容指纹。公开夹具已由内部投影重新生成。

| 实际命令 | 结果 |
| --- | --- |
| `npm.cmd run check:fixtures` | 退出 0 |
| `npm.cmd run typecheck` | 退出 0 |
| `npm.cmd test -- --reporter=dot` | 退出 0，38 个文件、572 项通过 |

验证使用离线模型替身和临时 SQLite 文件。当前宿主的原稿路径仍指向 v20.0，打包接入时需要将只读来源切换至 v22.0。

## 2026-12-07 正式 CG 语义触发验收

- 配图候选按已曝光记录与故事粗阶段生成。受控 Extractor 响应覆盖七张图、跨段目击概括、非原时段的王府画面、无需关键词的抵达回合，以及偏院无对白的当面静默。Extractor 省略配图时引擎照常提交正文。
- 真实 SQLite 回归覆盖整局曝光、生成中收到曝光回执、下一轮候选移除，以及场外、遮挡、匿名和尾声阶段边界。公开快照、回合详情与存档导出均通过私密说明和诊断字段隔离检查。

| 实际命令 | 结果 |
| --- | --- |
| `npm.cmd run check:fixtures` | 退出 0 |
| `npm.cmd run typecheck` | 退出 0 |
| `npm.cmd test -- --reporter=dot` | 退出 0，38 个文件、571 项通过 |

## 2026-12-08 v0.8.0 稳定性审计离线回归

- 受控 HTTP 和真实 SQLite 覆盖 Writer 格式修复、配角称谓、隔墙匿名、折返城门及老林头知悉提案、住宿跨夜与首睡记账、玩家未授权时拒绝擅自过夜。语法诊断和供应商错误均验证私有记录及公开隔离。
- 教学骰覆盖自然输入、代掷重传、已锁骰故障恢复、固定结果重写、候选往返采纳与归档。公开 `decision_snapshot` 来源于锁定结果，篡改归档骰点会拒绝导入。掷骰前的预览仍见于快照，候选列表只列结果版本。
- 离线传输替身覆盖瞬态退避上限、取消、`Retry-After`、总超时与截断后单次放宽预算。回归覆盖卷首、待选专长、普通骰确认与报点、命运骰、失败和停止恢复、和解、后日谈和完成后的权限。

| 实际命令 | 结果 |
| --- | --- |
| `npm.cmd run check:fixtures` | 退出 0 |
| `npm.cmd run typecheck` | 退出 0 |
| `npm.cmd test -- --reporter=dot` | 退出 0，38 个文件、607 项通过 |
| `npm.cmd run check:public-boundary`（`frontend/`） | 退出 0 |

使用临时磁盘 SQLite 和受控 HTTP，无在线模型消耗。原实跑的被拒稿及指定教学骰行未在本机可用存档中找到，线上 20 轮仍待验证。详情见 [v0.8.0 稳定性审计交接单](../docs/handoff/CODEX_FULL_DEBUG_AND_STABILITY_AUDIT_v0.8.0.md#4-2026-12-08-离线验收回执)。

## 2026-12-08 v22.8 故事基线与方案 A

- 逐字核对永定门新开场，验证识别已交付的 v22.0 开场。校验新版全部十份原件，包括旧版 `02` 与七张 CG 的一致性及五个新增场景锚点。
- 迁移 007 覆盖 v19.0、v20.0、v22.0 的磁盘 SQLite 和 AES-GCM 存档包。回归验证历史开场、曝光、回执、三月旧 D0 和回溯，以及迁移中断回滚和错指纹拒绝。
- 按引擎算法复算的整表 SHA-256 为 v22.0 `c16b174aa72b33f59a8adeaebc2ded6f91092b5453e6403a402257bb2536c93e` 与 v22.8 `075dd581536f7d669858d469f2818b00253127bd72401a817510ee92800180ba`。整表值与交接单不同，单文件指纹全部吻合，现有 SQLite 的 v22.0 发布记录也与复算值一致。迁移和导入据此校验。
- 新 D0 在二月十六至廿五按实际起病落账。廿五为默认到期日，D+ 节点随实际 D0 推算。W09 取调查里程碑及 D+8。覆盖病愈初入城的 D+7 边界、观察院夜离、十四京剧隔纱和当面、府门当天捎话、十五夜主府裂缝进院。
- Writer 精简场景级镜头和对白指令，保留玩家授权、视听范围、匿名、私密信息、待定判定和时间边界。原稿指定给玩家看的演出与角色知情分别处理。

全量 `npm test` 通过，39 个文件、666 项。`npm run check:fixtures` 与 `npm run typecheck` 均退出 0。验证使用受控提案、离线 HTTP 和临时磁盘 SQLite。

### 改动文件清单

| 范围 | 文件（相对于各行所列目录） |
| --- | --- |
| `packages/contracts/` | `README.md`、`src/public.ts`、`src/fixtures/internal.json`、`src/fixtures/public.json` |
| `packages/engine/` | `README.md`、`migrations/007-story-v22-8.ts`、`src/storage/index.ts`、`src/retrieval/index.ts`、`src/retrieval/manifest.ts`、`src/domain/calendar.ts`、`src/domain/narrative.ts`、`src/narrative/index.ts`、`src/narrative/prompt-instructions.ts`、`src/narrative/turn-preset.ts`、`src/narrative/writer.ts`、`src/runtime/development-checkpoints.ts` |
| `tests/` | `VERIFICATION.md`、`support/game.ts`、`contracts/public-boundary.test.ts`、`narrative/calendar-preset.test.ts`、`narrative/g2-illustrations.test.ts`、`narrative/provider-response-events.test.ts`、`narrative/providers.test.ts`、`narrative/sources.test.ts`、`narrative/writer.test.ts`、`rules/calendar.test.ts`、`rules/fate-roll.test.ts`、`scenarios/playtest-r20.test.ts`、`scenarios/story-rules.test.ts`、`scenarios/story-v22-8.test.ts`、`scenarios/writer-workbench.test.ts`、`storage/story-repository.test.ts`、`storage/story-v20-migration.test.ts` |
