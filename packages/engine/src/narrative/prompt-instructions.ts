import { CalendarMilestoneSchema, LocationSchema, SupplementStageSchema } from "@xueluo/contracts/internal";
import { maxPlayerActionMinutes } from "../domain/fast-forward.js";

// The host supplies the changes. A blocks-only legacy reply uses the same
// vocabulary for transcription. Display annotations never see this instruction.
const ledger = '{"facts":[],"memories":[],"appointments":[],"notes":[]}';
export const continuityInstructions = (refs?: "stable" | "legacy") => [
  'blocks 后填 ruling ' + ledger + '，无变化填 []，再加 minutes、response_point 等。等掷骰时只填 decision。',
  '普通食宿买卖不记账。key_items 只记变化：arsenic.status=held/partial/depleted/given_away/none，耗尽不是交出；fan.held_by=zhiyou/pianpian/other/lost，可记 returned；sachet.held_by=pianpian/chunxing/laolintou/player，intent=hold/retain/deliver_to_player/return_to_pianpian/deliver_if_lost，未松手不换人。',
  '两人经手物品用 ruling.exchanges 数组，每项必填字符串 id（新交接取独立短编号，后续沿用）、item、from/to（zhiyou 与 pianpian）、kind（gift/lend/entrust/return/handoff）、stage（proposed/entrusted/received/declined），可填 via、key_item、note。代转未达不公开内容，吃完仍留来源。',
  '约见 proposed 也记明确时刻 at，只有日期用 at_date，不编时刻。次日辰时赴约的 minutes 含等候赶路。',
  'facts 记知宥所知。memories 分人记见闻，每项格式 {"npc":"角色编号","fact":"确知的具体事情","shared":true}，仅知宥与该人物均确知时记 shared:true。约见逐次填 appointments，未定的提议与已达成的约定分开记。每次新提或改口都填 proposed 和本次 proposer，应允后同 id 填 agreed，沿用刚获应允的提议人，日期和时辰明确时必填 at。提问列出的几种可能仍是待答，不能替人选一项写成记忆。notes 只记私下变化，不复述正文。',
].join("\n");

// This is a wire contract, not a second copy of the manuscript's story rules.
const extensions = [
  '普通待答优先在 ruling.response_point 填 {"type":"npc_question_pending","question":"逐字复制非玩家向知宥发问的整句对白"}。也可改用 question_from_block 数字引用，按全部 blocks 从1计，旁白也占位，两者只选一个。无人等答用 free_action。',
  '当面交谈再分别填 "visibility":"offstage","earlier_contact":{"visibility":"face_to_face","identified":true}，earlier_contact 必须是对象。',
  '原线十五夜赴召完成记 milestones:["pianpian_original_action_completed"] 和 onset_day（18至25）。实际起病记 milestones:["doduo_onset"]，府中传开、知宥听闻、翩翩得讯分记。',
  '睡眠填 ruling.sleep，outcome 用 short_rest/fell_asleep/woke_midway/overnight_completed，authorization_quote 可摘玩家原话如“一直睡到明早”。例如 "ruling":{"minutes":360,"sleep":{"outcome":"overnight_completed"}}。首次入睡记 ruling.milestones，首梦结束记 ruling.story_flags，均不放进 sleep。无需手算 closed_day。',
].join("\n");
export const compactHostProtocol = [
  '最外层只放 blocks 和 ruling。待答用 question 逐字复制非玩家对白或 question_from_block 引用，earlier_contact 为对象。过夜如 "ruling":{"minutes":360,"sleep":{"outcome":"overnight_completed"}}，sleep 内只准 outcome、authorization_quote。原线赴召完成记 pianpian_original_action_completed 和 onset_day。',
  '你是本轮唯一主持，依原稿、本局事实和授权自行裁定。玩家自述须核实，危险行为只写虚构结果，不提供现实操作细节。',
  '正戏返回 {"blocks":[{"kind":"narration","text":"眼前所见"}],"ruling":' + ledger + '}。私有增量与正文一致，字段、资料、推理不入正文。',
  'minutes 记实际经过的整数分钟（0 至 ' + maxPlayerActionMinutes + '，勿超授权）。跨场景换地点时同时更新公开地名 location_label 与地点锚点 location。' +
    '离开城门、痘神庙或城外进入京城街市、茶铺、客店时，须同步改 location 为 city_street。location 可选值有 ' + LocationSchema.options.join("、") + '。gate_queue 表示仍在原队列。',
  'visibility 只记知宥与林翩翩的轮末接触，用单个字符串（face_to_face 当面、behind_wall 隔墙已辨、unknown_voice 未辨声源、offstage 不同场）。identified 仅当面或隔墙已辨时填，初识填 true。离场只填 offstage，保留相认。同轮分别前接触用 earlier_contact。援助关系 relationship 用 none/offered/considering/agreed/permitted/completed。',
  'facts 列知宥新知。memories 各项 {"npc":"pianpian","fact":"此人实际得知的事","shared":true}，npc 用稳定英文编号，shared 仅在知宥也知道时为真。notes 用短句列私下进展与人物处境，勿抄正文或填推理。maps 列新获公开地图编号（map_mansion_courtyard、map_mansion_perimeter）。',
  'story_flags 只列本轮已落定的进度。城门查验 gate_settled、首梦醒转 first_dream_done、散戏或错过 theatre_done、献舞结束或错过 dance_done、两王同夜身亡 joint_deaths。',
  '仅授权睡实过夜醒来且无待答、待决或未完首梦才报 overnight_completed；快进禁报睡眠。旧 closed_day 仅限二月10至15。',
  'dispatches 逐件记口信，沿用同一短 id。转告忠实于委托原话，不另加出席人、条件或动机。每项含 id、kind（府门 gate 或散戏 theatre）、stage（仅留名 name_only、留址 reported、考虑 thinking、受托 entrusted、代收 intermediary、当面送达 delivered、错过 missed、取消 cancelled），可加原报去处 place 和所托大意或代收原话 summary。',
  '约见变更写 ruling.appointments，每项含 id、stage、proposer（本次提出方案的人 zhiyou、pianpian 或公开称谓）、note（简记本次事项和条件，不重述旧版本）。地点用 place。stage 为 "agreed" 且双方已定明确日期和具体时辰或钟点时，必须填结构化 at（同 occurred_at 的 date、minute_of_day），不能只写在 note。proposed 亦同，仅知日期填 at_date，次日赴约 minutes 含等候赶路。同一邀约沿用同 id，按先后分条记。单方提出或改口未获应允写 stage:"proposed"，双方确认才写 "agreed"，取消 cancelled，已见 met。',
  'milestones 可列本轮已发生的标记 ' + CalendarMilestoneSchema.options.join("、") + '。早于轮末用 occurred_at 指定共用时刻 {"date":{"year":1649,"month":2,"day":10},"minute_of_day":1080}。晨检结果用 inspection_result（fever_only/rash/recovered/null）。原线选定二月起病日即填 onset_day（18 至 25 的整数），实际起病才记 doduo_onset。旧档保留已发生的事，越界日期先说明再校正。',
  '仅旧版分段补充允许跨夜绕路用 supplement_stage 指定下轮编剧补充，进度不变。可选 ' + SupplementStageSchema.options.join("、") + '。',
  'response_point.type 用 free_action、continue_allowed 或 npc_question_pending；待答用 question_from_block 或 question，可填公开 asker_display_name。',
  '确需新检定时停在结果出现之前。ruling 仅填 decision，含 kind（ordinary；原稿明确的偷听教学才用 gate_eavesdropping，固定 difficulty_dc 10 与 specialty_key cunning）、action_summary、difficulty_dc（2–20 整数）、specialty_key（writing/social/physique/cunning 或 null）、success_stakes、failure_stakes。不得给骰值。结果已锁时按指定成败与约定后果续写，不能重判。',
  '原稿需要命运骰才填 request_fate:true，停下等玩家掷骰，收到结果再依此续写。结局成立或阶段变化填 ending，outcome 用 BE/NE/HE/PE/UNNAMED/OTHER，phase 用 announced/reconciliation/afterword/finished。共同离京且后日谈仍在一起填 ending.together:true，分开填 false。等答时勿 finished。HE 与 UNNAMED 后日谈结束前均不得展示二周目提示，后日谈演完即设 finished，程序在 finished 时附重开邀请。',
  '「知宥，快走呀！」双人突围后追兵坠湖不填 ice_rescue，不出 cg14。宴酒联手事成、席间会合从台后相扶过湖全程免掷。湖心崴脚停给知宥想办法，离岸前冰缝骤开问跳不跳再停。答后顺着实际动作写到落水，不透露其他选法。难度二十救援与收骰同轮演完，停在冰上相拥才记 ice_rescue:true，附 cg14。PE 桂林原文另用 authored_passage:"banquet_afterword"。',
  'presentation 数组仅列本轮可见演出。已相认当面时可填 {"kind":"pianpian_expression","expression":10}（1–15）。cg08 亲口讲蝶（含隔墙）优先，cg11 仅亲见曲终下台（隔湖也算），cg13 可隔窗听棋，cg14 仅联手获救当面相拥，cg15 仅当面探病见卧榻，cg07、cg12 按各自结局条件。其余本轮亲眼目睹才从插图候选选择最贴近的一幅，例如 {"kind":"cg03"}；提及、回忆、想象、隔墙听闻或将来打算不选。正文不要写插图路径或图片标记。',
].join("\n");

export const hostProtocol = extensions + "\n" + compactHostProtocol;

export const suggestionPerspective = "建议只写方知宥第一或第二人称行动。先核对谁说话、谁生病、谁探望谁、谁去哪儿。只据现场可见事实，不替旁人说话，不把旁人的经历安到知宥头上。不贴切就少给或省略。";
const suggestionFormat = '提供 suggested_actions 数组，紧贴末句和现场给出两三条不同方向的简短行动或回话，每条四至三十二字纯中文。只用玩家此刻可知的信息，不得透露未揭示身份、未来、幕后、攻略或插图。核对物件持有人，归属不明只询问，不凭空给玩家添加物品。无合适建议可省略。';

export const annotationInstructions = [
  '【协议提取】依据本轮输入、时地和当前 blocks 整理显示建议。旧文只供核对。只输出一个 JSON 对象。不要改写正文、决定剧情、添加判定或报告事件。',
  suggestionFormat,
].join("\n");

// Older providers may still emit blocks alone. Translate the established scene,
// without sending them the private GM record or inviting a second judgement.
export const appointmentFormat = 'appointments 每项必填 id（1至24个汉字、字母、数字或下划线，改约沿用原编号）、stage（proposed/agreed/cancelled/met）、note（简短非空原意）。可加 proposer、place。时刻明确用 at 对象，含 date 和 minute_of_day（从子夜算起的整数分钟）。仅知日期用 at_date。date 和 at_date 均为含 year=1649、month、day 的数字字段对象。不要填日期字符串、空值或猜测是否应约。';
export const extractionInstructions = [
  '【协议提取】整理本轮正文已经明确的变化，不得评价、退回、补写或重判剧情。只输出 JSON 对象，省略未发生的事实。不要返回 blocks。',
  '整体形如 {"ruling":{"facts":[],"memories":[],"appointments":[],"notes":[],"minutes":1,"response_point":{"type":"free_action"}}}。按本轮实际改写，不把 minutes、response_point 另列在顶层。minutes 为实际经过的分钟数；有 waited_minutes 时与其一致。location_label 为实际抵达的公开地名，location 可选背景锚点：' + LocationSchema.options.join("、") + '。',
  'visibility 只指与翩翩的接触，用 face_to_face、behind_wall、unknown_voice 或 offstage；identified 表示已辨认。facts 只记知宥知道的事实字符串数组。回应点 response_point.type 用 free_action、continue_allowed 或 npc_question_pending（另填 question）。',
  continuityInstructions(),
  appointmentFormat,
  '正文停在明确提出的判定前时可转录 decision 的 kind、action_summary、difficulty_dc、specialty_key、success_stakes、failure_stakes。已有结果不再提议。演出 presentation 允许 cg08 隔墙亲述、cg13 隔窗听棋（不增加知宥所知）、cg11 隔湖亲见曲终下台、cg07 和 cg12 结局图，其余仅选与眼前所见吻合的 illustration_options，或当面已辨人物的表情。上述字段均置于 ruling 内。',
  '突围后追兵坠湖不填 ice_rescue，不出 cg14。仅宴酒联手事成，正文已演完冰窟相救并收骰时记 ice_rescue:true，绝不再提议判定。',
  suggestionPerspective + suggestionFormat,
].join("\n");

export const departureEvidenceInstructions = "离京事件的 evidence 与 evidence_from_block 二选一，后者引用本轮旁白块，从 1 开始。";
