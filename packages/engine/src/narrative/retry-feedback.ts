import type { StoryContext } from "@xueluo/contracts/internal";
import { InvalidProposal } from "../domain/narrative.js";
import { ModelError } from "../providers/index.js";
import { syntaxCorrection } from "./model-output.js";
import { ProposalRejection } from "./proposal-validator.js";
import { isOrdinaryPlayerAction, WriterOutputError } from "./writer.js";

// The only repair hints are protocol, authority and privacy constraints. No story beats.
const fallback = "核对字段、玩家授权、可见性及已锁定的结果，保留原意。";
const metadata = "删去回应点、记忆和判定描述中本轮玩家尚未获悉的身份、私记或后台资料。正文保持原样。";
const writerCorrections = new Map([
  ["Internal identifier used as a location label", "location_label 是玩家看见的中文地名，不能填内部编号或字段名。若未移动就省略地点。"],
  ["Narrator spoke for the player", "只描写玩家当场所见所闻和他人对白，不能替知宥开口、点头、选择或做动作。"],
  ["Waiting did not authorize a decision on the player's behalf", "只写等候期间当场可感知的变化，不替玩家做决定。"],
  ["Waiting did not authorize moving or sleeping", "从当前地点接续等待，不能替玩家转场或入睡。"],
  ["Face is out of sight", "隔墙只写能听见的话、声响和知宥这一侧的可见物。"],
  ["Private narrative material", "删除未可见、未获悉的事实、未辨真名和任何后台内容。仅用当场视听。"],
  ["Private reflection in player prose", "私下想法不能写成知宥可直接读到的事实，只写当面可见的外在表现。"],
  ["Absent character speech", "林翩翩此刻没有可见可闻的接触。不要替她说话，也不要假定已经相见。"],
  ["Ambiguous contact order", "保留正文。visibility 只写结尾的接触状态；仅本轮新接触又分别时才在 offstage 之外填 earlier_contact。"],
  ["Conflicting identity and visibility", "核对接触字段。未辨声源用 unknown_voice，已辨的隔墙接触用 behind_wall。未辨或已离场时不填 identified:true。"],
  ["Ice rescue performance missing ruling", "冰窟演出须同步记入 ruling.ice_rescue:true。若此前已演完，从上次停处接续，不得重复演出。"],
  ["Ice rescue needs narration bonuses ending in +10 and the correct 加值合计", "保留 ruling.ice_rescue:true。按表检查旁白，逐笔 +3、+2、+2、+3、+3、+10，合计 23。仅第五笔允许据实略去，略去后合计 20。末笔之后才报「你的加值合计 数字。」"],
]);

function privateMetadata(error: InvalidProposal) {
  return error.message === "Private narrative material" && error.internalReason !== error.message;
}

function writerSchemaCorrection(summary: string): string {
  // Only summarizeZodIssues output reaches this path. Never interpolate unknown
  // keys or the value that failed validation into the next request.
  const hints = ["请修正 " + summary + "。"];
  if (summary.includes("=unrecognized_keys")) {
    hints.push("标出的对象含多余字段。只用本轮模板允许的键，不要把裁定内容放进正文块。");
  }
  if (summary.includes("$.ruling.response_point=")) {
    hints.push("response_point 仅填 type。只有 npc_question_pending 才须加 question，另可加已公开的 asker_display_name。");
  }
  if (/\$\.ruling\.memories\[\d+\]\.fact=/u.test(summary)) {
    hints.push("每条 memories 的 fact 必须是当事人实际获悉的非空文字。没有新记忆则填空数组。");
  }
  if (summary.includes("$.ruling.location=")) {
    hints.push("location 只接受列出的背景编号。已经抵达且无对应背景时，只填公开地名 location_label，省略 location。");
  }
  if (summary.includes("$.ruling.visibility=")) {
    hints.push('ruling.visibility 只记林翩翩，只能是字符串。她已相认且当面时写 "visibility":"face_to_face","identified":true。其他人如守卫不填这两项，不能填数组或对象。');
  }
  if (summary.includes("$.ruling.gate_wine=")) {
    hints.push('gate_wine 仅填单个进度字符串 "asked_aside"、"stood_aside" 或 "arrived"，无新进度省略。');
  }
  if (/\$\.ruling\.(?:notes|facts)(?:\[|=)/u.test(summary)) {
    hints.push("facts 和 notes 分别填字符串数组，逐条写明，不嵌入对象。");
  }
  return hints.join("");
}

const actionSpeaker = "只写此刻可见或可闻的 NPC 对白，禁止替玩家作答或擅作决定。撤销代玩家作主引起的后果，不得只删 speaker。符合玩家本意的日常小事可用旁白带过。";
const strictSpeaker = "只写此刻可见或可闻的 NPC 对白，禁止替玩家作答、决定或行动。撤销代玩家作主引起的后果，不得只删 speaker。";

function writerFormatCorrection(ctx: StoryContext, summary: string): string {
  const { command } = ctx;
  if (command.command_type === "ooc_question") return '只返回 {"blocks":[{"kind":"ooc_answer","text":"答复"}]}。';
  const speaker = /\$\.blocks\[\d+\]\.speaker=invalid_enum_value\b/u.test(summary)
    ? (isOrdinaryPlayerAction(ctx) ? actionSpeaker : strictSpeaker) : "";
  if (command.command_type === "fast_forward") {
    return "只输出 blocks 和 ruling。用 ruling.minutes 记录获准上限内的整数分钟，不写进正文。各块只用 kind、text 与对白的可选 speaker。" + speaker;
  }
  return speaker || '保留本轮裁定，核对 ruling。旁白只写 {"kind":"narration","text":"正文"}；对白只写 kind、text 与可选 speaker。';
}

export function retryableRejection(error: unknown, ctx: StoryContext): { reason: string; correction: string } | undefined {
  if (error instanceof WriterOutputError) {
    const correction = writerFormatCorrection(ctx, error.message);
    const syntax = error.syntaxKind ? syntaxCorrection(error.syntaxKind) : "";
    const fields = error.message.startsWith("writer schema:") ? writerSchemaCorrection(error.message) : "";
    return { reason: error.message, correction: correction + syntax + fields };
  }
  if (error instanceof ProposalRejection) return { reason: error.internalReason!, correction: error.correction };
  if (error instanceof ModelError && error.code === "INVALID_PROPOSAL") {
    return { reason: error.internalReason ?? "Invalid narrative proposal", correction: fallback };
  }
  if (!(error instanceof InvalidProposal)) return;
  const correction = privateMetadata(error) ? metadata :
    error.message === "Time elapsed outside the authorized interval" ? "核对时间字段，不得超过本轮授权时长。" :
    error.message === "Unexpected decision" ? "已锁定的检定不能重开。若本轮提出新检定，ruling 只保留 decision，删去 minutes、location、gate_queue、notes 等全部其他字段，不提前结算。" : fallback;
  return { reason: error.internalReason, correction };
}

export function writerCorrection(error: unknown, ctx: StoryContext): string | undefined {
  if (error instanceof InvalidProposal && error.message === "Narrator spoke for the player" && isOrdinaryPlayerAction(ctx)) {
    return actionSpeaker;
  }
  if (error instanceof InvalidProposal && !privateMetadata(error)) return writerCorrections.get(error.message);
  if (error instanceof ProposalRejection && /^(?:proposal blocks\[|proposal block reveals unknown speaker identity)/u.test(error.internalReason ?? "")) {
    return "检查全篇正文，删除标记、越界说话人和未辨身份；只输出当前实际可感知的纯文本。";
  }
}
