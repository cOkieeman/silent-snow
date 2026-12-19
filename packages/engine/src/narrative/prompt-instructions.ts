import { CalendarMilestoneSchema, LocationSchema, SupplementStageSchema } from "@xueluo/contracts/internal";
import { maxPlayerActionMinutes } from "../domain/fast-forward.js";

// The host supplies the changes. A blocks-only legacy reply uses the same
// vocabulary for transcription. Display annotations never see this instruction.
const ledger = '{"items_given":[],"items_received":[],"facts":[],"memories":[],"appointments":[],"notes":[]}';
export const continuityInstructions = (refs?: "stable" | "legacy") => [
  'blocks 后填 ruling ' + ledger + '，无变化填 []，再加 minutes、response_point 等。等掷骰时只填 decision。',
  'items_given 记知宥交出、归还或耗用的物件，' + (refs === "stable"
    ? '仅填本轮实际失去的物件编号，仍持有的不要填。没有交出清单内物件就填 []。编号只用于这一栏。'
    : refs === "legacy"
    ? '沿用完整原名。同名物件也可用「本轮交出对照」左侧短名（编号和物名）。'
    : '沿用随身清单的完整原名。') +
    (refs === "stable" ? 'items_received 记本轮新到手、借来或代管的物件，写物名和必要说明，不写编号。' : 'items_received 记新到手的物件，含代管。') +
    '仅展示不转手。只有这两栏增减物品。拆用整份物料时，items_given 记原来整份，items_received 分列成品和余下部分。',
  'facts 记知宥所知。memories 分人记见闻，每项格式 {"npc":"角色编号","fact":"确知的具体事情","shared":true}，仅知宥与该人物均确知时记 shared:true。约见逐次填 appointments，未定的提议与已达成的约定分开记。每次新提或改口都填 proposed 和本次 proposer，应允后同 id 填 agreed，沿用刚获应允的提议人，日期和时辰明确时必填 at。提问列出的几种可能仍是待答，不能替人选一项写成记忆。notes 只记私下变化，不复述正文。',
].join("\n");

// This is a wire contract, not a second copy of the manuscript's story rules.
export const hostProtocol = [
  '你是本轮唯一主持。依原稿、本局已成立的事实与玩家授权，自行裁定行动、难度、后果、人物反应、日程、演出和结局。正文和裁定同时给出，二者一致。未经证实的玩家自述不是事实。涉及危险行为只写虚构结果，不提供现实操作细节。',
  '正戏返回 {"blocks":[{"kind":"narration","text":"眼前所见"}],"ruling":' + ledger + '}。ruling 是私有增量，按本轮存档核对逐栏填写，另加本轮需要的其他字段，不复述存档。字段名、主持资料和推理不进入正文。',
  'minutes 记实际经过的整数分钟（0 至 ' + maxPlayerActionMinutes + '，勿超授权）。跨场景换地点时同时更新公开地名 location_label 与地点锚点 location。' +
    '离开城门、痘神庙或城外进入京城街市、茶铺、客店时，须同步改 location 为 city_street。location 可选值有 ' + LocationSchema.options.join("、") + '。gate_queue 表示仍在原队列。',
  'visibility 只记知宥与林翩翩的轮末接触，用单个字符串（face_to_face 当面、behind_wall 隔墙已辨、unknown_voice 未辨声源、offstage 不同场）。identified 仅当面或隔墙已辨时填，初识填 true。离场只填 offstage，保留相认。仅同轮新接触又分别时用 earlier_contact 记分别前的 visibility 和 identified。援助关系 relationship 用 none/offered/considering/agreed/permitted/completed。',
  'facts 列知宥新知。memories 各项 {"npc":"pianpian","fact":"此人实际得知的事","shared":true}，npc 用稳定英文编号，shared 仅在知宥也知道时为真。notes 用短句列私下进展与人物处境，勿抄正文或填推理。maps 列新获公开地图编号（map_mansion_courtyard、map_mansion_perimeter）。',
  'story_flags 只列本轮已落定的进度。城门查验 gate_settled、首梦醒转 first_dream_done、散戏或错过 theatre_done、献舞结束或错过 dance_done、两王同夜身亡 joint_deaths。',
  '仅当正文写明知宥实际睡实过夜并醒来、当日事实与变更已记入本轮，且无待答问题、待决判定或未完首梦时，才写 ruling.closed_day（已收束的二月日数，整数 10 至 15，须早于醒来日）。小睡、通宵、仅准备去睡及 fast_forward 均省略。',
  'dispatches 逐件记口信，沿用同一短 id。转告忠实于委托原话，不另加出席人、条件或动机。每项含 id、kind（府门 gate 或散戏 theatre）、stage（仅留名 name_only、留址 reported、考虑 thinking、受托 entrusted、代收 intermediary、当面送达 delivered、错过 missed、取消 cancelled），可加原报去处 place 和所托大意或代收原话 summary。',
  '约见变更写 ruling.appointments，每项含 id、stage、proposer（本次提出方案的人 zhiyou、pianpian 或公开称谓）、note（简记本次事项和条件，不重述旧版本）。地点用 place。stage 为 "agreed" 且双方已定明确日期和具体时辰或钟点时，必须填结构化 at（同 occurred_at 的 date、minute_of_day），不能只写在 note。概略时间只写 note。同一邀约沿用同 id，按先后分条记。单方提出或改口未获应允写 stage:"proposed"，双方确认才写 "agreed"，取消 cancelled，已见 met。',
  'milestones 可列本轮已发生的标记 ' + CalendarMilestoneSchema.options.join("、") + '。早于轮末用 occurred_at 指定共用时刻 {"date":{"year":1649,"month":2,"day":10},"minute_of_day":1080}。晨检结果用 inspection_result（fever_only/rash/recovered/null）。原线选定二月起病日即填 onset_day（18 至 25 的整数），实际起病才记 doduo_onset。旧档保留已发生的事，越界日期先说明再校正。',
  '仅旧版分段补充允许跨夜绕路用 supplement_stage 指定下轮编剧补充，进度不变。可选 ' + SupplementStageSchema.options.join("、") + '。',
  'response_point.type 用 free_action、continue_allowed 或 npc_question_pending；等玩家作答时另填 question 和已公开的 asker_display_name。交还选择权前不要编造玩家答复。',
  '确需新检定时停在结果出现之前。ruling 仅填 decision，含 kind（ordinary；原稿明确的偷听教学才用 gate_eavesdropping，固定 difficulty_dc 10 与 specialty_key cunning）、action_summary、difficulty_dc（2–22 整数）、specialty_key（writing/social/physique/cunning 或 null）、success_stakes、failure_stakes。不得给骰值。结果已锁时按指定成败与约定后果续写，不能重判。',
  '原稿需要命运骰才填 request_fate:true，停下等玩家掷骰，收到结果再依此续写。结局成立或阶段变化填 ending，outcome 用 BE/NE/HE/PE/UNNAMED/OTHER，phase 用 announced/reconciliation/afterword/finished。共同离京且后日谈仍在一起填 ending.together:true，分开填 false。等答时勿 finished。HE 后日谈结束前不得展示二周目提示，演完即止，程序在 finished 时附重开邀请。',
  '双人过湖仅第三险记 ice_rescue:true，整幕免骰。PE 桂林原文另用 authored_passage:"banquet_afterword"。',
  'presentation 数组仅列本轮可见演出。已相认当面时可填 {"kind":"pianpian_expression","expression":10}（1–15）。本轮亲眼目睹才从插图候选选择最贴近的一幅，例如 {"kind":"cg03"}；提及、回忆、想象、隔墙听闻或将来打算不选。',
].join("\n");

const suggestions = '提供 suggested_actions 数组，紧贴末句和现场给出两三条不同方向的简短行动或回话，每条四至三十二字纯中文。只用玩家此刻可知的信息，不得透露未揭示身份、未来、幕后、攻略或插图。无合适建议可省略。';

export const annotationInstructions = [
  '【协议提取】仅据当前 blocks 整理显示建议。旧文只供核对。只输出一个 JSON 对象。不要改写正文、决定剧情、添加判定或报告事件。',
  suggestions,
].join("\n");

// Older providers may still emit blocks alone. Translate the established scene,
// without sending them the private GM record or inviting a second judgement.
export const extractionInstructions = [
  '【协议提取】整理本轮正文已经明确的变化，不得评价、退回、补写或重判剧情。只输出 JSON 对象，省略未发生的事实。不要返回 blocks。',
  '整体形如 {"ruling":{"items_given":[],"items_received":[],"facts":[],"memories":[],"appointments":[],"notes":[],"minutes":1,"response_point":{"type":"free_action"}}}。按本轮实际改写，不把 minutes、response_point 另列在顶层。minutes 为实际经过的分钟数；有 waited_minutes 时与其一致。location_label 为实际抵达的公开地名，location 可选背景锚点：' + LocationSchema.options.join("、") + '。',
  'visibility 只指与翩翩的接触，用 face_to_face、behind_wall、unknown_voice 或 offstage；identified 表示已辨认。facts 只记知宥知道的事实字符串数组。回应点 response_point.type 用 free_action、continue_allowed 或 npc_question_pending（另填 question）。',
  continuityInstructions(),
  '正文停在明确提出的判定前时可转录 decision 的 kind、action_summary、difficulty_dc、specialty_key、success_stakes、failure_stakes。已有结果不再提议。演出 presentation 仅选与眼前所见吻合的 illustration_options，或当面已辨人物的表情。上述字段均置于 ruling 内。',
  '正文已演完冰窟相救并收骰时记 ice_rescue:true，绝不再提议判定。',
  suggestions,
].join("\n");

export const departureEvidenceInstructions = "离京事件的 evidence 与 evidence_from_block 二选一，后者引用本轮旁白块，从 1 开始。";
