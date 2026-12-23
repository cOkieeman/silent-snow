# 本地契约 0.3.0

## v28.1 故事基线

公开故事版本为 `v28.1`。旧包指纹补入 `v27.0`，客户端继续通过原有接口读取旁白、对白、回应点和结局。一次正戏最多接收 96 个模型正文块，程序另附的 HE 原文与玩家输入不占此数，界面按实际返回长度顺序渲染。

迁移 015 同步升级本局版本和成功操作回执。分支内部用可选的 `host.closed_day` 记录已经睡实并收束的旧日。旧存档可缺省，迁移不推断睡眠。该字段、分册清单及装载进度均不进入玩家快照。

只有内部 `HostChange` 和分支私有状态记录 `gate_wine`（留置嘱咐、站定、快马到关）、`onset_day`（二月十八至二十五）和 `ice_rescue`（已完成救援）。`ending.together` 记录共同离京后是否仍在一起。`authored_passage` 可另选 `banquet_afterword_part_one`。这些字段均不增加公开快照或前端操作项。

## Beta 时辰显示

Beta 在 `PlayerSnapshot.scene_meta` 新增两个可选的只读字段。引擎从剧情时钟计算 `traditional_time`（例如「巳正二刻」）与 `minute_of_day`（0 至 1439 的整数）。恢复原版阅读界面后，PC 和手机均沿用 `time_of_day` 显示时段、控制光照和转场，不依赖这两个可选字段。

这两个字段仅扩展即时快照。原有 `SceneMetaSchema`、正文块和世界状态不变。当前库可在命令回执中缓存时辰，导出备份时去除这两个派生值，导入后查当前进度即可重新取得。保持 0.3.0 的备份格式，严格校验即时快照的宿主须随引擎更新。

Beta 的内部 `StoryContext.history_moments` 记录父链上已采用回合的候选标识、轮末时刻和接触状态。可选 `progress` 仅带入原事件明确标为共享的翩翩见闻。原始历史窗口之外的来源由可选 `earlier_witnesses` 携带，每条只含轮末时刻和见闻原文。文字回查取最多两条。触发本地语义检索时，临时来源上限与见闻池一致，为 1,000 条。最多取 15 条做本地比对，交给主持的摘记仍不超过两条。存档、事件、公开快照和模型返回值均未增加这些字段。

客户端可向运行时注入 `RecallEncoder`。它只接收一批最多八条检索用文本和可选中止信号，按输入顺序返回 512 维 `Float32Array`。向量不写入存档。端口缺失或推理失败时使用原文字回查，`progressReminders: false` 可关闭两种回查。

`@xueluo/contracts` 与 `@xueluo/contracts/public` 提供公开类型及其 Zod 校验。界面使用 `@xueluo/contracts/fixtures` 回放公开的 S01–S04。`@xueluo/contracts/ports` 是宿主四个驱动的类型。主持提案、领域事件和私有剧情状态由引擎使用 `@xueluo/contracts/internal`。

主持的 `HostRulingSchema`、记录单次变化的 `HostChangeSchema`、`host_recorded` 事件与可选的 `WorldState.host` 仅在内部使用。旧档可以没有这些字段。骰值、专长、版本号、分支和事件编号由运行时管理。公开契约仍为 `0.3.0`，客户端按快照、待答点、待确认骰和演出指令读取结果。

公共夹具由内部夹具中的已批准投影生成。修改夹具后，在项目根目录运行 `node packages/contracts/scripts/generate-public-fixtures.mjs` 和 `npm run test:contracts`。绝对 ID 和预期快照为回放样例，执行真实场景时使用运行时返回的 ID 与版本。

本版本将操作 ID 限定在局内。分支事实变更递增 `state_version`，当前分支或游玩控制变更递增 `session_revision`。场外问答、阅读游标和 CG 回执各自保持对应的故事时间边界。

0.2.1 的 `PlayerSnapshot` 必含 `stage` 和 `seen_cg_asset_ids`。舞台给出当前实际地点的背景 ID、可见性以及最新正式候选获准的立绘 ID。素材空缺时对应 ID 为 `null`。已见 CG 取自整局实际展示回执，切换分支后仍保留。打开旧本地存档或导入旧备份时，引擎会补齐 0.2.0 缓存回执中的这两项。

0.3.0 增加本地存档管理。调用 `renameCampaign(campaignId, title)` 返回更新后的摘要，重名允许。传入空白标题会得到 `INVALID_INPUT`。调用 `deleteCampaign(campaignId)` 原子清理指定局的分支、回合、生成任务、展示回执和阅读进度，成功返回 `{ deleted: true }`，目标已不存在时返回 `{ deleted: false }`。

`listCampaigns()` 按摘要中的 `updated_at` 倒序返回。该值为 UTC ISO 时间，创建、导入、改名、回合与分支进展、首次 CG 展示和阅读位置变更都会刷新。只读查询、幂等重传、相同标题和相同阅读位置保留原时刻。旧库已有的游玩时间无法还原，迁移 003 以 `1970-01-01T00:00:00.000Z` 标记未知，相同时间按较晚插入者优先。存档列表时间独立于游戏内日期与判定。

`PlayerSnapshot.pending_fate` 和 `TurnDetail.pending_fate` 出现在需要处理命运骰的回合，含 `turn_id`、`decision_id`、引导文字和状态。宿主按 `allowed_commands` 提供代掷、自掷或报点操作。切回先前分支时，如果骰值已经锁定，`locked` 表示沿用该结果。结团当轮起，快照的 `ending` 提供公开结局与目前阶段。和解时从 `response_point.question` 读取等候玩家回答的问题，后日谈结束时阶段为 `finished`。

快照可另外包含 `suggested_actions?: string[]`，最多三条，每条四到三十二字。建议来自已采用的回合，回溯、切换分支及导入存档时随该回合恢复。旧存档、场外问答、待掷骰和终章结束时可能省略该字段或返回空数组。建议仅用于填写行动输入，玩家仍自行提交。

普通判定的 `decision_result` 正文块可含 `decision_snapshot?: PendingDecision`。读取 `decision_id`、`raw_roll`、`bonus`、`total`、`difficulty_dc`、`succeeded`、`roll_source` 和可选的 `source_disclosure` 即可展示已锁定的结果。正文仍提供公开结果文本，旧存档的块可省略该字段。命运骰继续使用独立的 `pending_fate`。`getTurn().candidates` 只列正式结果候选。掷骰前用于确认判定的正文仍可从 `PlayerSnapshot.latest_blocks` 读取。

`PlayerSnapshot.allowed_commands` 按当前状态提供可用入口。有指定目标的指令仍需该回合、候选或分支合法有效。

| 当前状态 | 剧情与判定入口 |
| --- | --- |
| 卷首待确认 | 确认或跳过卷首、直接行动、场外提问 |
| 首次待选专长 | 选择专长，或提交新行动取消原待判定行动 |
| 普通判定待确认 | 主持代掷、自掷或直接报点、取消、改用新行动。进入自掷后仅可报点或取消 |
| 待掷命运骰 | 代掷、自掷或直接报点。选择自掷后只可报点。跨分支复用锁定点数时可继续结算 |
| 生成失败或停止 | 可重写当前回合。没有锁骰且原待办可放弃时，可提交合乎当前剧情的新行动 |
| 和解、后日谈、终章已结束 | 和解允许行动，后日谈允许继续叙述，三者均可场外提问。历史操作以实际目标为准 |

## v24.1 玩家地图

`PlayerSnapshot.unlocked_map_asset_ids?: PlayerMapAssetId[]` 给出当前分支可查看的地图。新引擎每次投影均返回该数组，尚未取得地图时为 `[]`。旧操作回执和夹具可省略它，宿主可使用 `snapshot.unlocked_map_asset_ids ?? []`。公开类型 `PlayerMapAssetId` 和校验器 `PlayerMapAssetIdSchema` 仅接受 `map_mansion_courtyard` 与 `map_mansion_perimeter`。

宿主收到新快照时，以整个数组替换当前列表，再按中性 ID 查询自己的媒体清单。进入前院可取得前院图，亲自绕主府发现线索可取得绕府图。两项独立，回溯或换分支时可减少。查看地图无需命令或曝光回执。

## 历史操作与快进

| 命令 | payload | 前端接入 |
| --- | --- | --- |
| `fast_forward` | `{minutes}` | 正整数分钟是本次等待的上限。用接收回执的回合 ID 查询，按实际提交的时地、正文和回应点显示。 |
| `edit_fact` | `{turn_id, text, block_id?}` | 省略块 ID 时优先重写这轮玩家行动。指定叙事或对白块时，引擎保留原行动和说话人，重新生成符合改写的候选。成功受理后切换至回执快照指定的新分支。 |
| `revise_expression` | `{turn_id, text, block_id?}` | 标点字形、空格和排版等可验证的同义修订保留块 ID，并递增会话版本。事实或语义可能改变时进入新分支。多段正文优先提供选中块的 ID。 |

每次命令均附最新快照的 `expected_state_version`、`expected_session_revision`、当前活动 `branch_id` 和幂等 `operation_id`。历史编辑的目标回合放在 **payload** 中。读 `CommandResult.snapshot.branch_id` 可辨别修订落在原分支还是已开新线。

## v0.2 交接补充

- 新增 `choose_player_self_roll`，让玩家选择自掷后在报点前退出或恢复。也可通过 `submit_player_roll` 直接回报点数。
- `getPlayerState` 支持可选的设备 ID 并返回该设备在当前路线的 `reading_cursor`。
- `exportSaveArchive` 和 `importSaveArchive` 接受可选的 `ArchiveOptions`。跨设备使用同一口令，包内只有密文业务数据。新档使用 v28.1，导入时也接受指纹匹配的过往各版（含 v27.0）存档包。
- `SaveModelConfigInput` 支持用 `extractor_model` 指定后台解析模型，默认沿用主模型的地址、协议与密钥。跨站时传 `extractor_base_url` 和 `extractor_api_key`，可用 `extractor_provider` 指定不同协议。将 `extractor_base_url` 设为 `null` 或空字符串可切回主线路。
- 主密钥 `api_key` 与解析密钥 `extractor_api_key` 只用于输入。`PublicModelConfig` 通过 `has_api_key` 和可选的 `has_extractor_api_key` 表示相应线路是否已有可用密钥。
- `SaveModelConfigInput` 和 `PublicModelConfig` 的 `timeout_seconds` 是可选的 15–180 秒整数。引擎缺省为 90 秒，保存时省略该字段会保留已设值。宿主可在保存与连接测试时传入该字段，显示时以引擎返回的实际生效值为准。
- 生成失败和状态冲突返回固定的公开错误码。历史采用块 ID 作为翻页游标。附带版本和游标的本地通知提示界面查询当前正式状态。

### 0.9.7 内部约定记录

单方邀约与尚未获同意的改约使用 `proposed`。可选的 `proposer` 记录提议人，`place` 记录地点。双方确认后同一 `id` 更新到 `agreed`，只有此阶段安排赴约提醒。沿用原有 JSON 存储，旧约定可省略两字段。公开协议没有变化。
