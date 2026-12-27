import type { NarrativeProposal, StoryContext } from "@xueluo/contracts/internal";
import { firstDreamRecord } from "../domain/story-stage.js";
import { reviewPrefix } from "./adopted-history.js";

// Use confirmed response points, not punctuation. A rhetorical question,
// a sibling draft or an OOC aside must not create an interview streak.
export function conversationPace(ctx: StoryContext): string | undefined {
  const { command, state } = ctx;
  if (command.command_type !== "player_action" || ctx.decision || ctx.fate ||
      state.response_point.type !== "npc_question_pending") return;
  if (/[？?]|(?:还|再|继续|尽管|接着|只管|想|随便)问|有[什甚]么想问|问吧/u.test(command.payload.text)) return;
  const moments = ctx.history_moments?.slice(-6);
  if (!moments?.at(-2)?.question || moments.at(-1)?.question !== state.response_point.question) return;
  const recent = new Set(moments.map(m => m.candidate_id));
  const questions = new Map(moments.map(m => [m.candidate_id, m.question]));
  const speakers = new Map<string, string>();
  for (const block of reviewPrefix(ctx)) {
    if (!recent.has(block.candidate_id) || block.kind !== "dialogue" || !block.speaker?.identity_confirmed) continue;
    const question = questions.get(block.candidate_id);
    if (question && (block.text.includes(question) || question.includes(block.text))) {
      speakers.set(block.candidate_id, block.speaker.speaker_id ?? block.speaker.display_name);
    }
  }
  const speaker = speakers.get(moments.at(-1)!.candidate_id);
  if (!speaker) return;
  const pianpian = speaker === "pianpian" || speaker === "林翩翩" || speaker === "翩翩";
  // The reunion deliberately works through the illness and recovered memories.
  // Even a soft instruction to end the conversation can suppress its next line.
  if (pianpian && /想起|记得|待我|病.{0,15}(?:好|愈)|疹子|发热/u.test(state.response_point.question)) return;
  let count = 0;
  for (const moment of moments.reverse()) {
    if (!moment.question || speakers.get(moment.candidate_id) !== speaker) break;
    count++;
  }
  if (count < 2) return;
  const cue = speaker === "老王" ? "老王可接着谈自己的见闻、打趣或做手里的事。"
    : pianpian ? "让她先接住刚听见的话，给知宥留出主动开口的机会。"
      : "可让对方说自己的看法，或让眼前的事往前走一步。";
  return `同一人已连续等知宥答了${count}轮。${cue}闲谈说到意思完整处即可停下，勿为交还回合另起一问。原稿指定问句、当下病情与安危、重要选择和确需确认之事照常问，问后停住，不替知宥回答。`;
}

const enter = /^[（(\s]*(?:(?:林?翩翩|知宥|我|你)[，,。…\s]*)?(?:又|再|再次|重新|随后|随即|继续|接着|想|试着|让自己|缓缓|渐渐)*(?:入梦(?:境)?|进入梦境|回到梦里|回到梦中|沉入梦乡|睡回梦里)(?:[，,。…\s）)]|$)/u;
const dreamScene = /梦[中里境]|梦见|梦到|在梦[的内]|入了?梦|又做了?个?梦/u;
const denied = /(?:没能|未能|没有|不曾|无法|没再|未再|没法|并未)(?:再|重新)?(?:入梦|做梦|回到梦|进入梦)|一夜无梦|辗转难眠/u;
const wake = /(?:你|知宥)(?:忽然|猛地|终于|从梦中|从梦里|一下子|又|慢慢|这才|被[^，。]{1,12}){0,3}(?:醒(?:过)?来|醒了|醒转|惊醒|唤醒|叫醒|睁开了?眼)|梦(?:境|里的一切)?(?:散了|醒了|破碎|消散)|从梦[里中]醒/u;
const leave = /^(?:我|知宥|想|要|试着|现在|让自己|从梦中|从梦里|赶紧|主动|[（(\s])*(?:醒(?:过)?来|醒了|醒转|睁开了?眼|离开梦境|结束梦境|回到现实|不再做梦|一夜无梦)/u;

// Voluntary re-entry after the authored first dream. Derive this from the
// adopted prefix so an old save or a rewind needs no new flags or migration.
export function inSecondDream(ctx: StoryContext, reply?: NarrativeProposal["blocks"]): boolean {
  const { state, command } = ctx;
  if (ctx.decision || ctx.fate || state.ending || state.location !== "observation_ward" ||
      state.visibility !== "offstage" || state.identity_known ||
      (command.command_type !== "player_action" && command.command_type !== "continue_narration")) return false;
  const record = firstDreamRecord(state.host?.notes);
  if (record === "pending" || !(record === "done" || state.host?.story_flags?.includes("first_dream_done"))) return false;
  if (command.command_type === "player_action") {
    if (leave.test(command.payload.text)) return false;
    // Give the writer guidance on a request. Only isolate the result when
    // the narration actually enters the dream, not when sleep was refused.
    if (enter.test(command.payload.text)) {
      if (!reply) return true;
      const prose = reply.filter(b => b.kind === "narration").map(b => b.text).join("\n");
      return dreamScene.test(prose) && !denied.test(prose);
    }
  }
  const prefix = reviewPrefix(ctx);
  let scene: string | undefined;
  for (let i = prefix.length - 1; i >= 0; i--) {
    const block = prefix[i]!;
    if (block.kind === "narration") {
      if (wake.test(block.text) || denied.test(block.text)) return false;
      if (dreamScene.test(block.text)) scene = block.candidate_id;
    }
    if (block.kind !== "player_action") continue;
    if (leave.test(block.text)) return false;
    if (enter.test(block.text)) return scene === block.candidate_id;
  }
  return false;
}

export function isolateSecondDream(ctx: StoryContext, proposal: NarrativeProposal): void {
  if (!inSecondDream(ctx, proposal.blocks) || proposal.decision || proposal.ruling?.request_fate ||
      proposal.ruling?.ending || proposal.ruling?.authored_passage) return;
  // The dream is still displayed and its question stays answerable. Do not
  // make it a physical meeting, a delivery, a promise, a CG or new knowledge.
  for (const block of proposal.blocks) {
    if (block.kind === "dialogue" && block.speaker === "pianpian") delete block.speaker;
  }
  proposal.events = [];
  const recap = proposal.ruling?.episode_recap;
  proposal.ruling = recap ? { episode_recap: recap, ...(proposal.ruling?.reflection_notes &&
    { reflection_notes: proposal.ruling.reflection_notes }) } : {};
  delete proposal.presentation;
}
