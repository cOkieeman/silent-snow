# 《哀鸿·雪落无声》本地引擎 0.2.0

故事基线为 v28.1。SQLite 迁移 015 支持从 v27.0 升级，完整迁移链支持 v19.0、v20.0、v22.0、v22.8、v23.3、v23.4、v24.1、v24.5、v25.1、v26.5 和 v27.0 的 SQLite 存档与加密存档包，保留已经提交的正文、日期、事件和结算结果。运行时在宿主内直接调用，SQLite 持久化存档，配好模型后由宿主的 HTTP 驱动直连供应商。工作区的入口是 `@xueluo/engine` 和 `@xueluo/contracts`。

## v28.1 接入状态

引擎和契约已接入 v28.1。见[升级验收记录](../../docs/handoff/CODEX_V28_1_STORY_UPGRADE_VERIFICATION.md)。编剧工作台的本地覆盖仍然优先，核对官方稿时使用没有覆盖的独立测试库。

主持人用私有增量记录快马到关、选定的起病日和冰窟救援。程序只核对已明确提交的进度。选定日期不触发日历事件。正戏支持 96 段，冰窟加值只核算演出内的数字，不生成判定。私记窗口外的未结约定最多占 1,200 字符，优先保留最新交流与原稿。

HE 结束时从 `后日谈/二周目.md#he-again` 提取引文，邀请与当局余戏在同一回合提交。PE 在玩家作答后由主持请求 `后日谈/PE.md#banquet-pe-epilogue`，已印上半部的版本只替换留居桂林的缘由。两处固定文字都要通过公开正文校验。

## 宿主接入

```ts
import { createGameRuntime } from "@xueluo/engine";
import type { GameRuntimePort } from "@xueluo/contracts";

const game: GameRuntimePort = await createGameRuntime({
  sqlite,
  http,
  secrets,
  storySource,
});

const state = await game.createCampaign({});
const unsubscribe = game.subscribeEvents(state.campaign_id, state.event_cursor, onGameEvent);
```

- **SQLite** 使用支持 JSON 函数和外键的 SQLite。一个 `transaction` 回调必须占用同一条连接、在读之前取得写保留锁（例如 `BEGIN IMMEDIATE`），并在回调或 `COMMIT` 抛错时回滚。应用启动时每个数据库初始化一次运行时，多窗口共享该实例。初始化会接管存档里中断的生成任务。旧执行令牌会失效，已锁定的骰值保留。接管时可能重新向模型发送请求。
- **HTTP** 由宿主实现超时、取消和响应读取。提供商使用非流式完整响应，回合进度（含可选瞬时阶段事件 `StreamEvent.stage`: `"writing" | "extracting" | "repairing"`）通过本地事件订阅推送。Android 使用原生 HTTP 驱动时，确保供应商响应能映射到 `status`、`headers` 和 `text`。
- **模型配置** 通过 `saveModelConfig` 保存。只填主模型时，执笔与解析都走主模型。只增填 `extractor_model` 时，解析沿用主站地址和密钥。跨站解析可设置 `extractor_base_url`、`extractor_provider` 和 `extractor_api_key`。连接测试 `testModelConnection()` 先测主模型，显式配置了解析地址和模型名时再测解析模型。MiniMax-M4 在官方 Anthropic 接口的连接测试使用低思考力度。
- **安全存储** 由宿主实现 `SecretStore`。主模型与独立解析模型的密钥分槽保存，诊断同时对两者脱敏。只有协议与完整端点一致时，解析模型才可复用主密钥。使用设备绑定备份时，同一端口还保存设备备份密钥。宿主应提供 Web Crypto、`TextEncoder`、`TextDecoder`、`atob` 和 `btoa` 运行能力。
- **原稿** 通过 `StorySourceLoader.readText(relativePath)` 从宿主私有只读内容区提供。宿主应将根目录指向 `哀鸿·雪落无声_v28.1/`。`verifySourceFiles()` 通过 `readBytes` 核对 32 份运行文本和十二张 CG。工作台可覆盖随附的 03 补充规则与 04 世界书，两者独立于发布指纹。界面通过公共夹具和运行时的公开投影获取内容。
- **回合** 用当前快照的分支与双版本发送命令。重试同一操作沿用原 `operation_id` 和原负载。提交成功后从本地事件唤醒查询，断开后用 `getPlayerState`、`getTurn` 和上次游标恢复。离开页面时调用订阅返回的清理函数。玩家选择自掷后，`choose_player_self_roll` 可保存待报点状态。
- **本地文件** 完整存档包是 AES-GCM 密文、格式版本和 SHA-256 校验和。跨设备保存和恢复时，两端分别传入同一个 `{ passphrase }`，口令单独保管。省略口令使用设备安全存储。导入会创建新局。阅读位置通过 `saveReadingCursor` 保存，恢复时把设备 ID 传给 `getPlayerState`。CG 确认入屏后提交 `cue_id`。小说导出只取所选路线的公开正文。

## 存档列表和模型重试

公开契约版本为 `0.3.0`。`listCampaigns()` 已按最近活动倒序排列，每项的 `updated_at` 是带毫秒的 UTC ISO 时间。重命名调用 `await game.renameCampaign(id, title)`，返回更新后的摘要。删除调用 `await game.deleteCampaign(id)`，首次成功返回 `{ deleted: true }`，目标已不存在时返回 `{ deleted: false }`。删除当前局后，宿主可解除该局订阅并重新读取列表。

同一生成任务最多执笔三次。主持同时提交正文与本轮裁定。需要补推荐行动或修正英文串词时，辅助模型只接收正文及待修词，失败不撤销有效裁定。旧格式仅给正文时，仍可对同一稿做最多三次字段整理。客户端沿用同一回合订阅，并按 `getTurn` 显示最终状态。拒绝原因经脱敏后保存在本地 `xl_attempts.internal_reason`。第三方中转明确拒绝 JSON 输出参数时，引擎会在该端点和模型上回退到纯文本协议。

## 主持裁定与存档回放

- 主持根据原稿、本分支已有事实和玩家授权，在 `ruling` 里说明这一幕发生了什么。是否检定、如何相认、何时离队、追逐与夜宴的后果、日程、照护与命运骰时机、结局、地图和演出均由主持决定。引擎不根据玩家措辞、剧情日期或预设路线重判。
- 引擎执行玩家确认、专长加值、骰值生成与锁定、时间换算、快进授权上限、可见性保护和曝光去重。教学代掷沿用公开披露的固定机制。命运骰在主持请求后等待玩家操作，结果交回主持续写。主持明确指定宴酒 PE 尾声时，引擎在对应阶段按原稿逐字展示。
- `host_recorded` 保存私有增量，已采用候选、事件和快照一并提交。主持可用 `earlier_contact` 记录同轮分别前的接触，用 `supplement_stage` 指定下一轮的编剧补充章节。场外问答不写入剧情，也不消耗该选择。
- 接触未变时，重复且相容的 `earlier_contact` 只记一次。离场后多填的 `identified:true` 不会造成新相认，历史相认仍保留。未辨声源、身份矛盾和真正含混的接触顺序仍按可见性边界校验。
- 物件按知宥的收付方向记入 `items_received` 和 `items_given`，物件与凭据分别沿用原名。主持在 `notes` 追加保管、结清等进展，在 `facts` 与 `memories` 区分已知的约定、条件和各人实际听到的答复。引擎不从玩家用词或正文猜测物权和承诺，辅助请求也不能替主持补记。
- 历史事件仍用原有归约逻辑回放，不批量改写旧库。早期候选缺少衍生的共享记忆时，仅从所在分支已采纳的旧记录恢复公开依据。导入、换候选与回溯均核对存档记录，保留已有锁骰。新记录需要支持 `host_recorded` 的引擎读取。

## 全故事回合

日历随已采纳的事件推进。`scene_meta` 提供玩家当前可见的日期、时段和地点。实际获得 CG 的回合仍由 `cues` 提供图片、尺寸、方向与阅读锚点，展示后调用 `recordCgExposure`。对于没有背景资源的地点，`stage.background_asset_id` 为 `null`。

- `fast_forward` 仍接受 `{ minutes }`，也可传 `{ minutes, until }`。目标交给主持判断，`minutes` 是玩家授权上限。实际到达停点或遇到新决定时，以回合提交后的 `scene_meta` 与 `response_point` 为准。
- `npc_question_pending` 可附 `asker_display_name`。有值时用于显示该问句的公开称呼。缺省时可用「回复」等通用文案。舞台可见性描述玩家与林翩翩的接触，提问者以待答字段为准。
- 正戏按 `索引/装载.json` 组装系统前缀。人物全文和八册常驻内容固定，阶段分册由日期、分支已收束日和结局决定。午夜只换日期，确认知宥实际过夜睡醒且无待决才收束。缺少清单的旧包沿用单册切分。官方随附、可由工作台覆盖的 `03_编剧补充规则.md` 在 v28.1 逐字放在玩家输入前，仅出现一次。`04_原文世界书.json` 的命中词条进入本轮考据摘录。分册、清单和世界书按读到的原文内容更新索引。场外问答按问题检索所需资料。
- 对话沿当前分支读取已采用的正文。正戏提示总预算为 180,000 字符，超出时先删较早对话，再减按需考据摘录。00、01、当前生效的 03 和本轮玩家输入完整保留。已落账的约定和人物记忆单独承接，私记仅供幕后使用。

离城或登船后，如快照出现 `pending_fate`，用其中的 `turn_id` 与 `decision_id` 及快照双版本发送 `allowed_commands` 中的代掷或报点命令。普通判定继续使用 `pending_decision`。结团宣布后，快照提供可选的 `ending.outcome`（`BE`、`NE`、`HE`、`PE`、`UNNAMED`、`OTHER`）与 `ending.phase`。和解阶段按待答问题接收玩家输入，后日谈按可用命令继续，到 `finished` 收束。结局旁白与问句都在公开正文流中。

## 开发检查点

联调或 W3 人物评审时，用 `createDevelopmentGameRuntime` 初始化宿主的运行时。普通开局和各个检查点共用一个实例、一套宿主驱动和已保存的模型配置。每次创建都会分配独立的存档 ID。

```ts
import { createDevelopmentGameRuntime } from "@xueluo/engine";

const game = await createDevelopmentGameRuntime({ sqlite, http, secrets, storySource });
const meeting = await game.createCheckpointCampaign("S02");
const unknownVoice = await game.createCheckpointCampaign("S03");
const knownVoice = await game.createCheckpointCampaign("S03_known_voice");
const firstNight = await game.createCheckpointCampaign("W01_FIRST_NIGHT");
const gate = await game.createCampaign({});
```

S02 从偏院门边当面还物开始。S03 从门外听见陌生声音开始，`S03_known_voice` 用于对照已经认出声音的情况。检查点创建时会把玩家可知的前史写入本局小说流，提交第一个行动时才请求模型。正式宿主使用上方的 `createGameRuntime`。

编剧工作台另有 W01–W11 共 11 个剧情检查点，依次覆盖初夜、二月十一和十二的痘神庙、火德观、京城访查、十五夜宴、偏院日常、隔墙香囊、调查收紧、离府渡口与和解。需要另设起点时，调用 `game.createCustomCheckpointCampaign(spec)`，指定日期、时刻、地点、可见性、相识状态、关系与开场前提。日期与公开可见性在建档时校验。

`game.getLastTurnTrace(campaignId)` 供编剧查看最近回合的来源、提示分段、模型回复、用量（供应商有返回时）与修复记录，可用于核对热更新是否生效。该局还没有轨迹时返回 `null`。这两个方法仅在 `DevelopmentGameRuntime` 提供。

## 本地验证

在项目根目录，使用 Node 22.14 或以上版本与 npm。

```powershell
npm ci
npm run check:fixtures
npm run typecheck
npm test
```

Node 测试使用真实文件 SQLite。永定门与偏院样例使用固定主持提案。模型协议测试使用注入的 HTTP 测试传输。正式模型人物表现、Android 和 PC 驱动联调，以及全故事覆盖分别验收。
