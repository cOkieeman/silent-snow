import { WorldEventSchema, type NarrativeProposal, type StoryContext } from "@xueluo/contracts/internal";
import { InvalidProposal } from "../domain/narrative.js";
import { ModelError } from "../providers/index.js";
import { departureEvidenceInstructions } from "./prompt-instructions.js";
import { forwardQuestionCorrection, ProposalRejection, WriterReviewRejection } from "./proposal-validator.js";
import { WriterOutputError } from "./writer.js";

const contactCorrection = "scene_contact 只记录知宥与林翩翩实际相见、隔墙听见或离场。与守卫或路人交谈时删除 scene_contact，在 blocks 中保留 NPC 当场说出的原话。";

const fallbackCorrection = "请核对本轮玩家输入、场景、可见人物与已锁事实，只保留这些事实支持的正文、事件和回应点。";

const reconciliationRejection = "Unestablished story outcome (reconciliation_spoken): ";

const reconciliationSpeakerCorrection = '和解的话须由当场开口的林翩翩说。原稿若由她开口，保留实际话语并标注为 {"kind":"dialogue","speaker":"pianpian","text":"她实际说的话"}。如她尚未开口，保留原场景。';

// Feedback sent back to a provider is authored here. Never echo rejected model output or an exception's text.
const domainCorrections: [string[], string][] = [
  [["Scene change lacks an authorized action and result", "Leaving queue not authorized"],
    "请核对本轮命令、已定判定和当前地点。删去命令种类或判定结果不允许的移动。"],
  [["Absent character speech", "Absent character reflection"], "林翩翩此时不在场。删去由她说出的对白、场内得知的消息或现场反思；其他 NPC 的发言用其实际身份。"],
  [["Narrator spoke for the player", "Waiting did not authorize a decision on the player's behalf"], "移除替玩家发言、选择或答应的内容；只写当场可观察的变化，并停下来等玩家回应。"],
  [["Face is out of sight"], "当前隔墙或只闻其声，请删除对脸、眼神和嘴角动作的描写，只写知宥能听见的声响和对白。"],
  [["Private narrative material", "Private reflection in player prose"], "从正文和问句移除主持私记、后台状态、未公开身份和角色未获悉的事实，保留当场可感知的信息。"],
  [["Historical correction changed the speaker", "The historical correction was not applied"], "按 fact_edit 使用完整 replacement，保留原先的块类型与说话人身份，并沿用已锁判定。"],
  [["The blocked courtyard crack cannot pass the sachet"], "墙缝已经封住，从这处缝无法递物。删除这次隔缝交接，只写实际可发生的声音或等候。"],
  [["Shelter transfer is before the scheduled morning"], "二月十三晨起，看院人当晨在后殿实际见疹才记 observation_inspected 与 inspection_result=rash；只有当日已抵达城外收容场院才接记 shelter_transfer。"],
  [["Knowledge lacks a source"], "删除不满足当前在场、地点或信息来源的 npc_learned 事件，正文保持原样。只在本轮已经公开重要线索时另用 player_observed。"],
  [["Observation not earned"], "只记录本轮实际听见或看见的事实；判定失败时不得自行补发线索。"],
  [["Fast forward has no authorization", "Waiting does not authorize another action", "Time elapsed outside the authorized interval",
    "No elapsed time or actual interruption was established"], "核对玩家授权的时间和行动。等待只计算实际等候的分钟数，遇到问题或相遇就停下，不替玩家赶路、入睡或选择；continue_narration 不额外推进时间。"],
  [["Epilogue cannot rewrite the established outcome", "Unestablished story outcome", "Fate is still unresolved"], "沿用已成立的结局和骰值；命运仍未裁定时，不写生死结果，只写当场能确认的事实。"],
  [["Unexpected decision", "Regeneration cannot reopen a committed decision"], "如本轮玩家行动需要提议 decision，events 必须为空数组 []。已锁定的判定不得提议新的 decision，请按既定成败和后果接写。"],
  [["Narrated time advance needs a matching event", "Elapsed time overshoots the narrated period"], "按 calendar.clock 计算正文实际抵达的日期和时段。获准夜宿且写到次日清晨，补齐 story_time_advanced，未说明精确时刻时用 minutes_until_next_dawn（清晨 06:00）。按正文实际入睡时点记录首睡里程碑，发生在清晨的后续事件放在耗时之后；仅写安排住宿不记入睡。"],
  [["Temple recognition needs contact"], '正文已在痘神庙当面认出翩翩。补 {"type":"scene_contact","mode":"face_to_face","identified":true}；若本轮确已转场，先记抵达。'],
  [["Targeted wait time does not match the narration", "Wait time does not match writer evidence"], "时间事件按 waited_minutes 的原值记，等候为零时省略。如果未提供此字段，则按正文明确写出的实际分钟数记。目标出现时就停，不能用授权上限代替实际耗时。"],
  [["Roll cannot affect the outcome"], "当前骰值范围无法改变结果。省略无实际成败差异的 decision，按已成立事实叙述。"],
  [["Teaching preconditions not met"], "检查是否仍在永定门队伍、玩家是否主动细听且教学尚未发生；条件未齐时省略教学判定。"],
  [["An alternative investigation needs prior corroboration"],
    "改线调查只可引用已经记录的独立见证；没有这项证据时删除调查事件。"],
  [["Out-of-character answer changes story"], "场外问答只用 ooc_answer 和空 events，省略 decision 与 presentation。"],
  [["Engine-owned block kind", "Event is engine-owned or outside the current story scope"],
    "删除引擎负责的正文块或事件；只提议本轮实际发生的故事事件，玩家输入、骰值和结束控制由引擎处理。"],
  [["Invalid calendar or scene transition"], "本局的时日、地点或前置事件尚未支持这项变化，请删去未成立的事件，核对当前 calendar.established。"],
  [["Malformed narrative"], "请逐项核对 blocks、events 与 response_point 的类型、必填字段和枚举值，提交一个完整的提案。"],
];

function privateProposalMetadata(error: InvalidProposal): boolean {
  return error.message === "Private narrative material" && [
    "Private narrative material (response_point)", "Private narrative material (fact)", "Private narrative material (decision)",
  ].includes(error.internalReason);
}

export function retryableRejection(error: unknown, ctx: StoryContext): { reason: string; correction: string } | undefined {
  if (error instanceof WriterOutputError) {
    const correction = ctx.command.command_type === "ooc_question"
      ? '只返回 {"blocks":[{"kind":"ooc_answer","text":"答复"}]}。'
      : ctx.command.command_type === "fast_forward"
        ? "只输出 blocks 和顶层 waited_minutes。整数分钟须在获准上限内，不写进正文。各块只用 kind、text 和对白的可选 speaker。"
        : '旁白只写 {"kind":"narration","text":"正文"}；对白只写 kind、text 与可选 speaker。删掉块内外其余属性，不填语气、分析或任何事件数据。';
    const syntax = error.syntaxKind ? "只返回一个完整闭合的 JSON 对象。正文引语请用「……」，检查括号和末尾逗号，去掉代码围栏、前言和尾注。" : "";
    return { reason: error.message, correction: correction + syntax };
  }
  if (error instanceof ProposalRejection) return { reason: error.internalReason!, correction: error.correction };
  if (error instanceof ModelError && error.code === "INVALID_PROPOSAL") {
    return { reason: error.internalReason ?? "Invalid narrative proposal", correction: fallbackCorrection };
  }
  if (!(error instanceof InvalidProposal)) return;
  if (error.internalReason === reconciliationRejection + "missing_speaker") {
    return { reason: error.internalReason, correction: reconciliationSpeakerCorrection };
  }
  if (error.internalReason === reconciliationRejection + "unavailable") {
    return { reason: error.internalReason, correction: "当前状态尚不能记录和解。删除 reconciliation_spoken，保留正文和实际待答问题。" };
  }
  if (error.internalReason === reconciliationRejection + "not_started") {
    return { reason: error.internalReason, correction: "和解还未记过第一段话。只记录她本轮实际说开的内容，令 settled 为 false。" };
  }
  if (error.message === "Fast forward continued past a player choice" ||
      (error.message === "Narration must end at the pending question" && ctx.command.command_type === "fast_forward")) {
    return { reason: error.internalReason, correction: forwardQuestionCorrection };
  }
  if (error.message === "Time elapsed outside the authorized interval" && ctx.command.command_type === "player_action") {
    return { reason: error.internalReason,
      correction: "只记录玩家实际授权且本轮确实发生的时间消耗，累计不超 action_time_limit_minutes。没有明显耗时就省略时间事件。" };
  }
  if (privateProposalMetadata(error)) {
    return { reason: error.internalReason,
      correction: "删去回应点、记忆和判定描述中本轮玩家尚未获悉的身份、私记或后台资料。正文保持原样。" };
  }
  const known = domainCorrections.find(([messages]) => messages.includes(error.message));
  if (!known) return { reason: error.internalReason, correction: fallbackCorrection };
  // Engine-owned private diagnostics retain the exact rule. Only a contract enum can enter the model feedback.
  const event = / \(([a-z_]+)\)/.exec(error.internalReason)?.[1];
  const eventType = event && WorldEventSchema.optionsMap.has(event) ? event : undefined;
  if (error.message === "Unestablished story outcome" && eventType === "pianpian_departed") {
    return { reason: error.internalReason, correction: departureEvidenceInstructions +
      "先核对本局已离府且未离京的状态；前置条件不成立或尚未离开就删去该事件。" };
  }
  if (error.message === "Invalid calendar or scene transition" && eventType === "scene_moved" &&
      ctx.state.ending?.left_estate && !ctx.state.ending.departed_via) {
    return { reason: error.internalReason, correction: "同一次同行离京只提交 pianpian_departed，它会同时更新地点。去掉对同一行动重复写的 scene_moved，正文停在实际离京。如果本轮只做普通移动，按实际目的地写 scene_moved。" };
  }
  const correction = eventType === "scene_contact" ? contactCorrection :
    known[1] + (eventType ? " 请核对事件 " + eventType + "。" : "");
  return { reason: error.internalReason, correction };
}

const writerCorrections = new Map([
  ["Narrator spoke for the player", "只描写玩家当场所见所闻和他人对白，不能替知宥开口、点头、选择或做动作。"],
  ["Waiting did not authorize a decision on the player's behalf", "只写等候期间当场可感知的变化，不替玩家做决定。"],
  ["Waiting did not authorize moving or sleeping", "从上一轮已经结束的地方开始，只写原地等候可见可闻的变化。不要补写签字、上楼、出门或睡去。"],
  ["Fast forward continued past a player choice", "NPC 确实向知宥提问时，在那句独立的对白块停下，之后不加任何正文。没有向知宥提问时，写清实际等候耗时。"],
  ["Face is out of sight", "隔墙只写能听见的话、声响和知宥这一侧的可见物。"],
  ["Invalid observer perspective", "依知宥当下站位重新写他亲眼所见。府内满人与族属未定的府人呈兽相，春杏等侍女也照此，海成呈黑熊。明确汉人仍为人形。府外看人是人形。"],
  ["A second ordinary visit must show the other scene", "这次普通白日来访重用了上一趟所见。依本分支已经记下的练舞或下棋，写另一景并把行动交给玩家。"],
  ["Private narrative material", "删除未可见、未获悉的事实、未辨真名和任何后台内容。仅用当场视听。"],
  ["Private reflection in player prose", "私下想法不能写成知宥可直接读到的事实，只写当面可见的外在表现。"],
  ["Absent character speech", "林翩翩此刻没有可见可闻的接触。不要替她说话，也不要假定已经相见。"],
  ["Narration goes backward in story time", "正文写回了早于当前场景的日期或时段。从当前时刻接续，旧事只作为回忆，不把它接成眼下发生。"],
  ["Sleeping was not authorized", "玩家还没有授权入睡或跨过这一夜。停在住宿安排、眼前的行动或下一个需要玩家决定的时点。不要写他睡去或醒在次日。"],
  ["Temple first sight disclosed identity", "未恢复旧日记忆，玩家也尚未认出眼前女子。不要照用原稿的相认示例；请把本轮写成匿名初见。"],
  ["Historical correction changed the speaker", "保留该处原来的说话人。"],
  ["The historical correction was not applied", "把要求替换的文字全文用于同类型正文块，保留原来的人物身份。"],
  ["Fate is still unresolved", "停在实际离开当时。未知的病情结局和人物生死不写进正文。"],
]);

export function writerCorrection(error: unknown, proposal: NarrativeProposal | undefined, ctx: StoryContext): string | undefined {
  if (error instanceof WriterReviewRejection) return error.correction;
  if (error instanceof InvalidProposal) {
    if (ctx.command.command_type === "player_action") {
      const evidence = error.internalReason;
      if (evidence.endsWith("Opening the wall needs the player's choice and fallen bricks")) return "保留玩家是否动砖的选择。若确已抽下，就写砖出来了、墙上留下豁口等眼前的结果；若没动或没打开，写清砖仍在原处，不造出破洞。";
      if (evidence.endsWith("Daytime scene needs this visit's actual sight of Pianpian")) return "写清知宥亲见谁在做什么。如果眼前确是两人对弈，直接写翩翩正在和春杏下棋，再写这一手棋和各自的模样。如果只是静物或听闻，不要虚构来访。";
      if (evidence.endsWith("No actual report taken at the gate")) return "区分玩家请求与门房的实际答复。实际应允请用门房自己的话说清记下什么、替谁通报；若未应允，明确拒绝，不补造接报或地址。";
      if (evidence.endsWith("No approaching guard") || evidence.endsWith("No matching witnessed pursuit incident")) return "分清脚步接近与实际发现。若人已到门前写清是谁走近；若真撞见擅入并追来，明确谁撞见谁、做了什么。若尚未发现，不把它写成败露，更不要提前结算脱身。";
    }
    if (error.internalReason === reconciliationRejection + "missing_speaker") return reconciliationSpeakerCorrection;
    if (error.message === "The historical correction was not applied" && proposal?.decision && ctx.fact_edit &&
        proposal.blocks.some(block => block.kind === ctx.fact_edit!.kind && block.text === ctx.fact_edit!.replacement)) return;
    if (privateProposalMetadata(error)) return;
    return writerCorrections.get(error.message);
  }
  if (error instanceof ProposalRejection && /^(?:proposal blocks\[|proposal block reveals unknown speaker identity)/u.test(error.internalReason ?? "")) {
    return "检查全篇正文，删除标记、越界说话人和未辨身份；只输出当前实际可感知的纯文本。";
  }
}
