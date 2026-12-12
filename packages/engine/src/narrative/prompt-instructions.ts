import { CalendarMilestoneSchema, LocationSchema, SupplementStageSchema } from "@xueluo/contracts/internal";
import { maxPlayerActionMinutes } from "../domain/fast-forward.js";

// The host supplies the changes. A blocks-only legacy reply uses the same
// vocabulary for transcription. Display annotations never see this instruction.
const ledger = '{"items_given":[],"items_received":[],"facts":[],"memories":[],"notes":[]}';
export const continuityInstructions = (useRefs = false) => [
  '写完 blocks 后先填 ruling 的五个数组 ' + ledger + '，无变化的填 []，再加 minutes、response_point 等字段。停下等掷骰时例外，只填 decision。',
  '核对知宥实际保管的物件。' + (useRefs
    ? '已交出、归还或耗用的在册物件，items_given 只抄「本轮交出对照」的左侧短名，含编号和物名。右侧原名用来辨别同名物件。短名只填在这一栏。'
    : '离手、耗用的原名放 items_given，') +
    '到手放 items_received。暂替人收起也算到手，已在随身清单的不重收。看过、打算交付不算交接。不同用途分条记。用掉组合中的一部分，交出整条' +
    (useRefs ? '短名' : '原名') + '，再收回余物和成品。寄取、归还、前史持物也算，凭物单列。只有这两栏增减物品，日常用具不必逐件登记。',
  'facts 记知宥得知的事实。memories 只记各人实际获悉的事（知宥也知道用 shared:true）。notes 用字符串数组简记物件和凭物由谁保管、是否已结清等后续所需进展，不照抄正文或 facts。',
  '约定和改约要有对方明确应允或按提议回应的依据。仅凭沉默、反问或没有回敲，不能认定应允。逐栏核对 facts、memories 和 notes，提议未定时连私记也只记谁提出、对方实际反应和未确认之处，追问时仍按此接续。确已说定才记双方约定的时间、地点、记号和保留条件，实际听到的人各记一条，履行或取消另记。',
].join("\n");

// This is a wire contract, not a second copy of the manuscript's story rules.
export const hostProtocol = [
  '你是本轮唯一主持。依原稿、本局已成立的事实与玩家授权，自行裁定行动、难度、后果、人物反应、日程、演出和结局。正文和裁定同时给出，二者一致。未经证实的玩家自述不是事实。涉及危险行为只写虚构结果，不提供现实操作细节。',
  '玩家只在原地观察时，写从原处能察觉的变化。旁人可以走近，不能代知宥走去搭话或归队，即使场景名称未变。玩家所设的条件未满足，就不执行相应动作，也不记成已做过。',
  '正戏返回 {"blocks":[{"kind":"narration","text":"眼前所见"}],"ruling":' + ledger + '}。ruling 是私有增量，按本轮存档核对逐栏填写，另加本轮需要的其他字段，不复述存档。字段名、主持资料和推理不进入正文。',
  '时间推进填 minutes（实际经过的整数分钟，0 至 ' + maxPlayerActionMinutes + '，勿超本轮授权）。地点改变填 location_label（公开地名，自由命名），无合适背景可只填它。location 只能选：' + LocationSchema.options.join("、") + '。gate_queue 是是否仍在原队列。',
  'visibility 记结尾与翩翩的接触（face_to_face 当面、behind_wall 隔墙已辨、unknown_voice 未辨声源、offstage 不同场）。identified 只在当面或隔墙已辨时填写，首次认出写 true。离场只写 offstage，历史相认自动保留。同轮新接触又分别时，另用 earlier_contact 记分别前的 visibility 和 identified，其余情况省略 earlier_contact。relationship 用 none/offered/considering/agreed/permitted/completed，仅记录实际援助关系。',
  'facts 为知宥实际获悉的重要事实字符串数组。memories 是人物记忆数组，每项 {"npc":"pianpian","fact":"此人实际得知的事","shared":true}，npc 用稳定英文编号，shared 仅在知宥也知道时为真。notes 为仅供后续主持参考的简短事实字符串数组，保存支线进展和人物处境，勿照抄正文或填推理。maps 只填本轮已获悉的公开地图编号数组（map_mansion_courtyard、map_mansion_perimeter）。',
  '可选 milestones 为本轮已发生的兼容标记数组，值可选 ' + CalendarMilestoneSchema.options.join("、") + '。若标记发生于本轮结束之前，可用 occurred_at 指定这些标记共用的实际时间，格式 {"date":{"year":1649,"month":2,"day":10},"minute_of_day":1080}。如实记录晨检结果时可附 inspection_result（fever_only/rash/recovered/null）。这份索引不限制剧情，其他进展用 notes 自由记录。',
  '若跨夜、绕路等使当前地点或日期不足以指明下一轮应读哪节编剧补充，可填 supplement_stage，仅选择下一轮资料，不改变进度。可选 ' + SupplementStageSchema.options.join("、") + '。',
  'response_point.type 用 free_action、continue_allowed 或 npc_question_pending；等玩家作答时另填 question 和已公开的 asker_display_name。交还选择权前不要编造玩家答复。',
  '确需新检定时停在结果出现之前。ruling 仅填 decision，含 kind（ordinary；原稿明确的偷听教学才用 gate_eavesdropping，固定 difficulty_dc 10 与 specialty_key cunning）、action_summary、difficulty_dc（2–22 整数）、specialty_key（writing/social/physique/cunning 或 null）、success_stakes、failure_stakes。不得给骰值。结果已锁时按指定成败与约定后果续写，不能重判。',
  '由你依原稿判定是否轮到命运骰。需要时填 request_fate:true，停下等玩家掷骰，未掷不写结果。收到命运骰结果后按结果续写。结局成立或阶段变化填 ending，outcome 用 BE/NE/HE/PE/UNNAMED/OTHER，phase 用 announced/reconciliation/afterword/finished。指定原文宴酒尾声需程序逐字展示时填 authored_passage:"banquet_afterword"。',
  'presentation 数组仅列本轮可见演出。已相认当面时可填 {"kind":"pianpian_expression","expression":10}（1–15）。本轮亲眼目睹才从插图候选选择最贴近的一幅，例如 {"kind":"cg03"}；提及、回忆、想象、隔墙听闻或将来打算不选。',
].join("\n");

const suggestions = '提供 suggested_actions 数组，紧贴末句和现场给出两三条不同方向的简短行动或回话，每条四至三十二字纯中文。只用玩家此刻可知的信息，不得透露未揭示身份、未来、幕后、攻略或插图。无合适建议可省略。';

export const annotationInstructions = [
  '【协议提取】仅依据这份已裁定的公开正文整理显示辅助信息。只输出一个 JSON 对象。不要改写正文、评价主持、决定剧情、添加判定或报告事件。',
  suggestions,
].join("\n");

// Older providers may still emit blocks alone. Translate the established scene,
// without sending them the private GM record or inviting a second judgement.
export const extractionInstructions = [
  '【协议提取】整理本轮正文已经明确的变化，不得评价、退回、补写或重判剧情。只输出 JSON 对象，省略未发生的事实。不要返回 blocks。',
  '用 {"ruling":' + ledger + '} 记录变化。minutes 为实际经过的分钟数；有 waited_minutes 时与其一致。location_label 为实际抵达的公开地名，location 可选背景锚点：' + LocationSchema.options.join("、") + '。',
  'visibility 只指与翩翩的接触，用 face_to_face、behind_wall、unknown_voice 或 offstage；identified 表示已辨认。facts 只记知宥知道的事实字符串数组。回应点 response_point.type 用 free_action、continue_allowed 或 npc_question_pending（另填 question）。',
  continuityInstructions(),
  '正文停在明确提出的判定前时可转录 decision 的 kind、action_summary、difficulty_dc、specialty_key、success_stakes、failure_stakes。已有结果不再提议。演出 presentation 仅选与眼前所见吻合的 illustration_options，或当面已辨人物的表情。上述字段均置于 ruling 内。',
  suggestions,
].join("\n");

export const departureEvidenceInstructions = "离京事件的 evidence 与 evidence_from_block 二选一，后者引用本轮旁白块，从 1 开始。";
