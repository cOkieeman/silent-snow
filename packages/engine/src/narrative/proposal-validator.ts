import { ResponsePointSchema } from "@xueluo/contracts";
import { NarrativeProposalSchema, type NarrativeProposal, type StoryContext } from "@xueluo/contracts/internal";
import type { ZodIssue } from "zod";
import { pianpianName } from "../domain/narrative.js";
import { sleepClosureError, sleepCorrection } from "../domain/sleep-closure.js";
import { ModelError } from "../providers/index.js";
import { isStoryBlock, reviewPrefix } from "./adopted-history.js";
import { isolateSecondDream } from "./conversation.js";
import { manualPath } from "../retrieval/index.js";
import { sourceFingerprint, summarizeZodIssues } from "./diagnostics.js";

// Reject malformed envelopes and narrative attempts to write engine-owned state. Runtime checks again before commit.
export class ProposalRejection extends ModelError {
  constructor(detail: string, readonly correction: string) { super("INVALID_PROPOSAL", detail); }
}

// When recapping an exchange, an outstanding price inquiry is not a
// receipt. Stay silent for unrelated amounts or evidence of actual payment.
function unconfirmedPayment(ctx: StoryContext, answer: string) {
  const prior = reviewPrefix(ctx).filter(isStoryBlock);
  const id = prior.at(-1)?.candidate_id;
  const exchange = prior.filter(b => b.candidate_id === id);
  if (!exchange.some(b => b.kind === "player_action" && /问价|开价|多少[钱文两银]|怎么卖|怎么收|几文|几个钱/u.test(b.text))) return false;
  const narration = exchange.filter(b => b.kind !== "dialogue").map(b => b.text).join("\n");
  if (/付|掏|给钱|交钱|递钱|结账|结清|收下|收钱|找零/u.test(narration)) return false;
  const amount = /[一二两三四五六七八九十百千万零〇\d]+(?:文|两银子|钱银子)/gu;
  const quotes = new Set(exchange.flatMap(b => b.text.match(amount) ?? []));
  for (const clause of answer.split(/[。？！；\n]/u)) {
    if (/(?:没|未|不|若|要是|假如|需要|再|准备|打算|应当|须|先前|上次|上一家|昨天|昨日)/u.test(clause)) continue;
    if (/(?:你|知宥|是|已经|已)(?:已经|刚刚|刚才|早已|方才|才|刚|已)?(?:支?付|交|给)(?:清|过|了|出|完|妥)/u.test(clause) &&
        clause.match(amount)?.some(n => quotes.has(n))) return true;
  }
  return false;
}

const questionCorrection = "NPC 确实等知宥答复时，用非空 question 概括现场的问题。可用 question_from 引用末条对白。没有待答问题时用 free_action 或 continue_allowed。";

export const forwardQuestionCorrection = 'fast_forward 只在 NPC 确实向知宥提问时停下。用 {"type":"npc_question_pending","question_from_block":最后一块对白的编号}（从 1 开始）引用该问句。旁人互问或自语用 free_action，报告实际等待时间。不能补计停点之后的时间或动作。';

function formatCorrection(issues: readonly ZodIssue[], details: string): string {
  const hints = new Set<string>(["按协议修正字段，保留原先已成立的事实。校验路径与类型为 " + details + "。"]);
  for (const issue of issues) {
    if (issue.code === "unrecognized_keys") hints.add("删除协议外字段；正文、事件和回应点按 JSON 示例的字段写。");
    if (issue.path[0] === "sources") hints.add("sources 只接受逐字复制本轮章节 ref 的字符串数组。不要复制资料对象；无正式引用可以直接省略 sources。");
    if (issue.path[0] === "events" && issue.code === "invalid_union_discriminator") {
      hints.add('npc_question_pending、free_action、continue_allowed 只能放在顶层 response_point。删掉 events 中误放的回应点。events 只记录本轮实际发生的变化，使用协议事件（如实际移动的 scene_moved）。没有变化就填 events: []。');
    }
    switch (issue.path.at(-1)) {
      case "location":
      case "method":
        hints.add("实际抵达才写 scene_moved。自由地点用 travel、最近的背景编号 location 和实际地点名 location_label。");
        break;
      case "mode":
        hints.add("若与翩翩的感知方式确实发生变化，按本轮实际视野填写 scene_contact.mode；其他人物交谈只写 blocks。");
        break;
      case "presentation":
        hints.add("presentation 必须是数组；没有符合条件的演出就省略它。");
        break;
      case "decision":
        hints.add("确需新判定才写 decision 对象，并令 events 为空；否则省略它，不写 null。");
        break;
      case "fact":
      case "npc":
      case "source":
        hints.add('修正事实对象。已公开的线索用 {"type":"player_observed","fact":"已见闻的事实"}。人物记忆用 npc_learned，实际听到或目睹才记录。');
        break;
      case "minutes":
        hints.add('时钟对象只可写 {"type":"story_time_advanced","minutes":60}，按实际已过去的分钟填整数，不附其他键。');
        break;
      case "speaker":
        hints.add("speaker 可填 pianpian、guard、真正未辨的 unknown，或老林头、看院人等已公开称谓。不确定时在旁白交代，对白省略 speaker。");
        break;
      case "response_point":
      case "question":
        hints.add(questionCorrection);
        break;
    }
  }
  return [...hints].join("\n");
}

export function validateProposal(input: unknown, ctx: StoryContext): NarrativeProposal {
  const parsed = NarrativeProposalSchema.safeParse(input);
  if (!parsed.success) {
    const { issues } = parsed.error;
    const details = summarizeZodIssues(issues);
    const label = issues.some(issue => issue.code === "unrecognized_keys") ? "proposal unexpected fields: " : "proposal schema: ";
    throw new ProposalRejection(label + details, formatCorrection(issues, details));
  }
  const p = parsed.data;
  const reject = (reason: string, correction: string): never => { throw new ProposalRejection(reason, correction); };
  if (p.response_point.type === "npc_question_pending" && !p.response_point.question.trim()) {
    reject("proposal response_point.question is blank", questionCorrection);
  }
  if (!ResponsePointSchema.safeParse(p.response_point).success) {
    reject("proposal response_point.question is not plain text", "回应点使用非空纯文本，删除标签或空字符。");
  }
  for (const [i, block] of p.blocks.entries()) {
    if (/<\/?[a-z][^>]*>|\u0000/i.test(block.text)) reject("proposal blocks[" + i + "].text contains markup or NUL", "正文只能使用纯文本，请删除标签和空字符。");
    if (block.speaker === "player") reject("proposal blocks[" + i + "].speaker speaks for player", "只写 NPC 的发言，删除代玩家说的话。");
    if (block.kind === "player_action") reject("proposal blocks[" + i + "].kind is engine-owned player input", "玩家输入由引擎显示，请删除 player_action 块。");
  }
  for (const [i, event] of p.events.entries()) {
    if (["intro_entered", "specialty_selected", "tutorial_used", "response_point_set", "stage_expression_set", "departure_care_window", "banquet_check_resolved", "host_recorded", "fate_resolved"].includes(event.type)) {
      reject("proposal events[" + i + "].type is engine-owned: " + event.type, "从 events 中删除引擎专属事件 " + event.type + "，回应点通过 response_point 表达。");
    }
    if (event.type === "npc_learned" && event.publicly_known) {
      reject("proposal npc_learned.publicly_known is engine-owned", "从 npc_learned 删除公开来源标记，引擎会核对已公开的原话。");
    }
  }
  if (ctx.command.command_type === "ooc_question") {
    const hint = "这轮是场外问答，blocks 只放 ooc_answer，events 为空，并省略 decision 和 presentation。";
    if (p.events.length || p.ruling) reject("proposal out-of-character answer includes events",hint);
    if (p.presentation?.length) reject("proposal out-of-character answer includes presentation",hint);
    if (p.decision) reject("proposal out-of-character answer proposes a decision",hint);
    if (p.blocks.some(b => b.kind !== "ooc_answer")) reject("proposal out-of-character answer has non-OOC blocks",hint);
    if (unconfirmedPayment(ctx, p.blocks.map(b => b.text).join("\n")))
      reject("proposal unconfirmed payment", "最新的报价只有询价经过。未见玩家付过这笔款，不写成已交付，只回答能查到的事实。");
  }
  if (p.ruling && p.events.length) reject("proposal mixes host ruling with legacy events", "ruling 与旧格式 events 不可混用。");
  isolateSecondDream(ctx, p);
  const sleepError = sleepClosureError(ctx, p);
  if (sleepError) reject(sleepError, sleepCorrection(sleepError));
  if (p.decision && (ctx.decision?.raw_roll != null || ctx.fate)) reject("proposal decision attempts to reopen locked roll", "骰值已经锁定，请删去 decision，按原成败后果写正文。");
  if (p.decision?.kind === "gate_eavesdropping") {
    if (!ctx.state.gate_queue) reject("proposal gate tutorial outside gate queue", "已经离开城门队伍，请删去偷听教学判定。");
    if (ctx.state.gate_tutorial_used) reject("proposal gate tutorial already used", "本局已使用偷听教学，请删去重复教学。");
    if (p.decision.difficulty_dc !== 10) reject("proposal gate tutorial difficulty differs from fixed DC", "偷听教学的 difficulty_dc 固定为 10。");
    if (p.decision.specialty_key !== "cunning") reject("proposal gate tutorial specialty differs from fixed specialty", "偷听教学的 specialty_key 固定为 cunning。");
  }
  if (!p.ruling && p.events.length === 0 && !ctx.state.identity_known && ctx.state.visibility === "unknown_voice") {
    if (p.blocks.some(b => pianpianName.test(b.text))) reject("proposal block reveals unknown speaker identity", "此时只听见未知声源，正文按可听见的内容描写，省去对方姓名与身份。");
    if (p.response_point.type === "npc_question_pending" && pianpianName.test(p.response_point.question)) {
      reject("proposal response_point.question reveals unknown speaker identity", "回应点的问句泄露了未辨认的身份。改用玩家实际能听见的内容，省去姓名。");
    }
  }
  return p;
}

// Aliases must identify text in a loaded full book or a selected excerpt.
export async function canonicalSource(value: string, refs: readonly string[], index: number): Promise<string> {
  const name = value.trim();
  if (refs.includes(name)) return name;
  const matches = refs.filter(ref => {
    const [path, title] = ref.split("#");
    if (!path || !title) return false;
    const book = path.includes("/") ? "00" : path.slice(0, 2);
    const aliases = [title, book + "§" + title, book + "#" + title];
    const section = /^(\d+\.\d+[a-z]?)\s/.exec(title)?.[1];
    if (section) aliases.push(section, book + "§" + section);
    const reflection = /^(?:[四五六七八] (R[1-6])|(R0(?:\.5)?|R[78]|R4\.[1-4]))[\s\u3000]/.exec(title);
    const refTag = reflection?.[1] ?? reflection?.[2];
    if (refTag) aliases.push(refTag, book + "§" + refTag);
    if (refTag === "R0" || refTag === "R7" || refTag === "R8") aliases.push("ref-" + refTag.toLowerCase());
    if (refTag === "R0.5") aliases.push("ref-r05");
    if (title.startsWith("七 R4 与 R5 合并")) aliases.push("R5", book + "§R5");
    if (book === "02") aliases.push("[" + title + "]", "条目" + title);
    if (/^第[二三]段 /.test(title) && (path === manualPath || path === "详本/10.md")) aliases.push("00§5.1", "00§5.1 " + title.split(" ")[0]);
    if (/^cg\d\d$/i.test(title)) aliases.push(title.toUpperCase(), book + "§" + title.toUpperCase());
    return aliases.includes(name);
  });
  if (matches.length !== 1) {
    const issue = matches.length ? "ambiguous" : "unknown or unloaded";
    throw new ProposalRejection("proposal sources[" + index + "] " + issue +
      " matches=" + matches.length + " loaded=" + refs.length + " " + await sourceFingerprint(name),
      "sources[" + index + "] " + (matches.length ? "同时匹配多个章节" : "没有匹配本轮提供的资料") +
      "。从本轮 sources 里逐字选取实际用到的完整 ref；未引用资料可省略。");
  }
  return matches[0]!;
}
