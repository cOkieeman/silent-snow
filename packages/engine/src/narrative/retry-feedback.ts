import { HostRulingSchema, type StoryContext } from "@xueluo/contracts/internal";
import { InvalidProposal } from "../domain/narrative.js";
import { sleepCorrection } from "../domain/sleep-closure.js";
import { ModelError } from "../providers/index.js";
import { syntaxCorrection } from "./model-output.js";
import { ProposalRejection } from "./proposal-validator.js";
import { isOrdinaryPlayerAction, WriterOutputError } from "./writer.js";

// The only repair hints are protocol, authority and privacy constraints. No story beats.
const fallback = "核对字段、玩家授权、可见性及已锁定的结果，保留原意。";
const metadata = "删去回应点、记忆和判定描述中本轮玩家尚未获悉的身份、私记或后台资料。正文保持原样。";
const writerCorrections = new Map([
  ["Fate narration must omit the roll", "本轮只提供命运骰生死结果。删去自拟的点数或骰面，只写已锁定结果。"],
  ["Pending sachet cannot be received", "转交未成时只记暂存和经手人。知宥实际接到才写入 items_received。"],
  ["Onset cannot be confirmed in the future", "尚未起病只能预排 onset_day，不提前写入 doduo_onset。"],
  ["The selected onset day is already recorded", "本分支已有起病日期，沿用记录。实际起病另按发生时间记。"],
  ["Conflicting confirmed onset", "实际起病时间已经记入本局，不能改写。传播与得讯分开记。"],
  ["Conflicting exchange history", "同一交接编号不能更换物名、方向或改写已收、已拒的结果。归还是新一笔 return，请换新编号，沿用借出时的物名。旁人的物品不记入两人交接。"],
  ["Joint deaths exclude onset", "联手线两王已死，不再登记起病日或实际起病。"],
  ["Internal identifier used as a location label", "location_label 是玩家看见的中文地名，不能填内部编号或字段名。若未移动就省略地点。"],
  ["Pending question missing from prose", "新问题须在本轮正文中实际提出，停下等玩家答复。没有问题时用 free_action，不填 question 或 asker_display_name。"],
  ["Narrator spoke for the player", "只描写玩家当场所见所闻和他人对白，不能替知宥开口、点头、选择或做动作。"],
  ["Waiting did not authorize a decision on the player's behalf", "只写等候期间当场可感知的变化，不替玩家做决定。"],
  ["Waiting did not authorize moving or sleeping", "从当前地点接续等待，不能替玩家转场或入睡。"],
  ["Face is out of sight", "隔墙只写能听见的话、声响和知宥这一侧的可见物。"],
  ["Private narrative material", "删除未可见、未获悉的事实、未辨真名和任何后台内容。仅用当场视听。"],
  ["Private reflection in player prose", "私下想法不能写成知宥可直接读到的事实，只写当面可见的外在表现。"],
  ["Absent character speech", "林翩翩此刻没有可见可闻的接触。不要替她说话，也不要假定已经相见。若是别人代传，speaker 写实际传话人的公开称谓，不能写 pianpian。"],
  ["Ambiguous contact order", "保留正文。visibility 只写结尾的接触状态；仅本轮新接触又分别时才在 offstage 之外填 earlier_contact。"],
  ["Conflicting identity and visibility", "核对接触字段。未辨声源用 unknown_voice，已辨的隔墙接触用 behind_wall。未辨或已离场时不填 identified:true。"],
  ["Joint ice crossing requires no roll", "联手过湖全程免掷。崴脚和冰缝处分别停给知宥回应，不要发起判定或命运骰。"],
  ["Ice rescue must finish the difficulty twenty performance and embrace", "同轮依次写难度二十、逐笔加值、加值合计、把骰子收起来吧、你已经成功了，最后停在冰上相拥。"],
  ["Ice rescue skipped before landing", "联手双人过湖第三险未完，不得直接上岸。继续过湖须一气演完落水相救，停在冰面相拥，记 ruling.ice_rescue:true。"],
  ["Ice rescue performance missing ruling", "冰窟演出须同步记入 ruling.ice_rescue:true。若此前已演完，从上次停处接续，不得重复演出。"],
  ["Ice rescue needs narration bonuses ending in +10 and the correct 加值合计", "保留 ruling.ice_rescue:true。按表检查旁白，逐笔 +3、+2、+2、+3、+3、+10，合计 23。仅第五笔允许据实略去，略去后合计 20。末笔之后才报「你的加值合计 数字。」"],
]);

function privateMetadata(error: InvalidProposal) {
  return error.message === "Private narrative material" && error.internalReason !== error.message;
}

// The wire schema also accepts compactor and annotation data. Do not ask
// the writer to generate those fields or to re-create a complete save.
const writerRulingKeys = HostRulingSchema.omit({
  episode_recap: true, reflection_notes: true, suggested_actions: true,
}).keyof().options.join("、");
const blockShapes = '逐块核对。旁白只有 {"kind":"narration","text":"旁白正文"}，对白用 {"kind":"dialogue","text":"台词正文"}。仅对白可另加 speaker。用本轮实际文字替换占位，不照抄示例。';
const invalidBlockShape = /\$\.blocks\[\d+\](?:=unrecognized_keys|\.kind=invalid_union_discriminator)/u;

function writerSchemaCorrection(summary: string, ctx: StoryContext): string {
  // Only summarizeZodIssues output reaches this path. Never interpolate unknown
  // keys or the value that failed validation into the next request.
  if (summary.includes("question_from_block")) return "待答引用有误。请去掉 question_from_block，改用 ruling.response_point.question 逐字复制确实向知宥发问的非玩家对白。无人等答用 free_action。";
  if (summary.includes("$.ruling.exchanges[")) return "物品交接放在 ruling.exchanges 数组。每项必须有字符串 id、item、from、to、kind、stage。新交接给独立短编号，旧交接沿用原编号。保留交接双方与实际阶段，未发生的交接不要补写。";
  if (summary.includes("$.ruling.sleep")) return "sleep 只允许 outcome 和可选的 authorization_quote。实际分钟放 ruling.minutes，首次入睡才加 ruling.milestones 中的 player_first_sleep，首梦完成才加 ruling.story_flags 中的 first_dream_done。";
  if (summary.includes("$.ruling.closed_day")) return "ruling.closed_day 仅用于二月分册收束进度（整数 10 至 15），不是日历日期；已收至十五请省略，实际经过时长仍填 ruling.minutes（或改用 ruling.sleep 报告本轮睡眠结果）。";
  const hints = ["请修正 " + summary + "。"];
  if (ctx.command.command_type === "ooc_question") return hints.join("") + "每个答复块只留 kind、text。";
  if (summary.includes("=unrecognized_keys")) hints.push("删除标出对象的多余字段。");
  if (summary.includes("$=unrecognized_keys") && ctx.command.command_type === "player_action") {
    hints.push("最外层只放 blocks 和 ruling。时间、状态和回应点放在 ruling 内。检查最后一个大括号是否提前闭合，结束后不追加其他对象。");
  }
  if (summary.includes("$.ruling=unrecognized_keys") && ctx.command.command_type !== "fast_forward") {
    hints.push("ruling 只从以下键中选择本轮确需的项，保留真实变化，勿整表照填。" + writerRulingKeys + "。",
      "进度标记放入 story_flags 数组，回应类型放在 response_point.type，均不得单独作为 ruling 的键。新检定只填 decision。");
  }
  if (/\$\.ruling\.dispatches\[/u.test(summary)) hints.push("口信 dispatches 每项只可有 id、kind、stage、place、summary。沿用原 id，kind 只可为 gate 或 theatre。省略私记和内部时间戳。");
  if (/\$\.ruling\.appointments\[/u.test(summary)) hints.push("约定 appointments 每项只可有 id、stage、note、at、proposer、place。沿用原 id，单方未定为 proposed，双方已定 agreed，取消 cancelled，已见 met；不明确的时间省略 at。");
  if (invalidBlockShape.test(summary)) hints.push(blockShapes);
  if (summary.includes("$.ruling.response_point=")) {
    hints.push("response_point 仅填 type。只有 npc_question_pending 才须加 question，另可加已公开的 asker_display_name。");
  }
  if (/\$\.ruling\.memories(?:\[|=)/u.test(summary)) {
    hints.push('memories 是对象数组，每项只含 npc（角色编号）、fact（文字）、shared（布尔值）。');
    hints.push("每条 memories 的 fact 必须是当事人实际获悉的非空文字。没有新记忆则填空数组。");
  }
  if (summary.includes("$.ruling.location=")) {
    hints.push("location 只接受列出的背景编号。已经抵达且无对应背景时，只填公开地名 location_label，省略 location。");
  }
  if (summary.includes("$.ruling.visibility=") || summary.includes("$.ruling.identified=")) {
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

export function retryableRejection(error: unknown, ctx: StoryContext,
  priorWriterHints?: ReadonlySet<string>): { reason: string; correction: string } | undefined {
  if (error instanceof WriterOutputError) {
    const correction = writerFormatCorrection(ctx, error.message);
    const syntax = error.syntaxKind ? syntaxCorrection(error.syntaxKind) : "";
    const fields = error.message.startsWith("writer schema:") ? writerSchemaCorrection(error.message, ctx) : "";
    const hint = correction + syntax + fields;
    // The previous hint remains in the user message. Appending it again would
    // be a no-op in the Set and send an identical request for the final try.
    if (priorWriterHints?.has(hint) && ctx.command.command_type !== "ooc_question" &&
        (error.message.includes("=unrecognized_keys") || invalidBlockShape.test(error.message))) {
      return { reason: error.message, correction: "同一格式仍有误。按上面的字段限制重新构造整个 JSON，逐层核对每个键，保留正文和实际裁定。" +
        (invalidBlockShape.test(error.message) ? "核对所有块，勿将展示信息或存档字段写进 blocks。" : blockShapes) };
    }
    return { reason: error.message, correction: hint };
  }
  if (error instanceof ProposalRejection) return { reason: error.internalReason!, correction: error.correction };
  if (error instanceof ModelError && error.code === "INVALID_PROPOSAL") {
    return { reason: error.internalReason ?? "Invalid narrative proposal", correction: fallback };
  }
  if (!(error instanceof InvalidProposal)) return;
  const correction = privateMetadata(error) ? metadata :
    /closed_day|sleep closure/u.test(error.message) ? sleepCorrection(error.message) :
    error.message === "Time elapsed outside the authorized interval" ? "核对时间字段，不得超过本轮授权时长。" :
    error.message === "Unexpected decision" ? "已锁定的检定不能重开。若本轮提出新检定，ruling 只保留 decision，删去 minutes、location、gate_queue、notes 等全部其他字段，不提前结算。" : fallback;
  return { reason: error.internalReason, correction };
}

export function writerCorrection(error: unknown, ctx: StoryContext): string | undefined {
  if ((error instanceof ProposalRejection || error instanceof InvalidProposal) &&
      /closed_day|sleep closure/u.test(error.internalReason ?? "")) return sleepCorrection(error.internalReason ?? "");
  if (error instanceof ProposalRejection && error.internalReason?.startsWith("context boundary:")) return error.correction;
  if (error instanceof InvalidProposal && error.message === "Narrator spoke for the player" && isOrdinaryPlayerAction(ctx)) {
    return actionSpeaker;
  }
  if (error instanceof InvalidProposal && !privateMetadata(error)) return writerCorrections.get(error.message);
  if (error instanceof ProposalRejection && /^(?:proposal blocks\[|proposal block reveals unknown speaker identity)/u.test(error.internalReason ?? "")) {
    return "检查全篇正文，删除标记、越界说话人和未辨身份；只输出当前实际可感知的纯文本。";
  }
}
