import type { StoryContext } from "@xueluo/contracts/internal";
import { InvalidProposal } from "../domain/narrative.js";
import { ModelError } from "../providers/index.js";
import { ProposalRejection } from "./proposal-validator.js";
import { WriterOutputError } from "./writer.js";

// The only repair hints are protocol, authority and privacy constraints. No story beats.
const fallback = "核对字段、玩家授权、可见性及已锁定的结果，保留原意。";
const metadata = "删去回应点、记忆和判定描述中本轮玩家尚未获悉的身份、私记或后台资料。正文保持原样。";
const writerCorrections = new Map([
  ["Narrator spoke for the player", "只描写玩家当场所见所闻和他人对白，不能替知宥开口、点头、选择或做动作。"],
  ["Waiting did not authorize a decision on the player's behalf", "只写等候期间当场可感知的变化，不替玩家做决定。"],
  ["Waiting did not authorize moving or sleeping", "从当前地点接续等待，不能替玩家转场或入睡。"],
  ["Face is out of sight", "隔墙只写能听见的话、声响和知宥这一侧的可见物。"],
  ["Private narrative material", "删除未可见、未获悉的事实、未辨真名和任何后台内容。仅用当场视听。"],
  ["Private reflection in player prose", "私下想法不能写成知宥可直接读到的事实，只写当面可见的外在表现。"],
  ["Absent character speech", "林翩翩此刻没有可见可闻的接触。不要替她说话，也不要假定已经相见。"],
  ["Ambiguous contact order", "保留正文。visibility 只写结尾的接触状态；仅本轮新接触又分别时才在 offstage 之外填 earlier_contact。"],
  ["Conflicting identity and visibility", "核对接触字段。未辨声源用 unknown_voice，已辨的隔墙接触用 behind_wall。未辨或已离场时不填 identified:true。"],
]);

function privateMetadata(error: InvalidProposal) {
  return error.message === "Private narrative material" && error.internalReason !== error.message;
}

export function retryableRejection(error: unknown, ctx: StoryContext): { reason: string; correction: string } | undefined {
  if (error instanceof WriterOutputError) {
    const correction = ctx.command.command_type === "ooc_question"
      ? '只返回 {"blocks":[{"kind":"ooc_answer","text":"答复"}]}。'
      : ctx.command.command_type === "fast_forward"
        ? "只输出 blocks 和 ruling。用 ruling.minutes 记录获准上限内的整数分钟，不写进正文。各块只用 kind、text 与对白的可选 speaker。"
        : '保留本轮裁定，核对 ruling。旁白只写 {"kind":"narration","text":"正文"}；对白只写 kind、text 与可选 speaker。';
    const syntax = error.syntaxKind ? "只返回一个完整闭合的 JSON 对象。正文引语请用「……」，检查括号和末尾逗号，去掉代码围栏、前言和尾注。" : "";
    const fields = error.message.startsWith("writer schema:") ? " 请修正 " + error.message : "";
    return { reason: error.message, correction: correction + syntax + fields };
  }
  if (error instanceof ProposalRejection) return { reason: error.internalReason!, correction: error.correction };
  if (error instanceof ModelError && error.code === "INVALID_PROPOSAL") {
    return { reason: error.internalReason ?? "Invalid narrative proposal", correction: fallback };
  }
  if (!(error instanceof InvalidProposal)) return;
  const correction = privateMetadata(error) ? metadata :
    error.message === "Time elapsed outside the authorized interval" ? "核对时间字段，不得超过本轮授权时长。" :
    error.message === "Unexpected decision" ? "不能重开锁定的检定，待检定时不能同时结算事实。" : fallback;
  return { reason: error.internalReason, correction };
}

export function writerCorrection(error: unknown, _ctx: StoryContext): string | undefined {
  if (error instanceof InvalidProposal && !privateMetadata(error)) return writerCorrections.get(error.message);
  if (error instanceof ProposalRejection && /^(?:proposal blocks\[|proposal block reveals unknown speaker identity)/u.test(error.internalReason ?? "")) {
    return "检查全篇正文，删除标记、越界说话人和未辨身份；只输出当前实际可感知的纯文本。";
  }
}
