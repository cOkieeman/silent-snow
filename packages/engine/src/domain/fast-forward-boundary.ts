import type { NarrativeProposal } from "@xueluo/contracts/internal";
import { witnessedSleep } from "./sleep-closure.js";

const terminalQuestionMark = /[^?？\s][?？]$/u;
const playerDecisionDuringWait = /(?:^|[，、,。；！？\n])\s*(?:你|知宥)(?:当即|终于|便|于是|随即)?(?:作出决定|决定了|作主|答应了|点头应允|承诺了|选择了)/u;
const playerReplyDuringWait = /(?:^|[，、,。；！？\n])\s*(?:你|知宥)(?:便|就|当即|随即|接着|随后)?(?:应了一声|答了|答道|回答说|报了姓名|伸出了手|交出了文书)/u;
const playerMovesOrSleepsDuringWait = /(?:^|[。！？\n])\s*你(?:这才|便|就|起身|提着行囊)?(?:上楼|下楼|走出客栈|出了客栈|和衣躺下|吹灯睡下|睡着了)(?![时前后的])/u;

// Writer evidence belongs to this in-process proposal only. It is never a contract field or a saved event.
const waitEvidence = new WeakMap<object, number>();

export function rememberWait(proposal: NarrativeProposal, minutes: number): void {
  waitEvidence.set(proposal, minutes);
}

export function writerWait(raw: unknown): number | undefined {
  return raw !== null && typeof raw === "object" ? waitEvidence.get(raw) : undefined;
}

function dialogueText(text: string): string {
  return text.trim().replace(/^[「『“‘"]+|[\s」』”’"。.]+$/gu, "");
}

export function narratedMinutes(text: string): number[] {
  return Array.from(text.matchAll(/(?<![\d.])([0-9]{1,5})\s*分钟/gu), match => Number(match[1]));
}

export function fastForwardQuestion(blocks: NarrativeProposal["blocks"], blockNumber = blocks.length): string | undefined {
  const block = blocks[blockNumber - 1];
  if (block?.kind !== "dialogue" || block.speaker === "player") return;
  const text = dialogueText(block.text);
  if (terminalQuestionMark.test(text)) return text;
  if (text && block.speaker) return block.text.trim();
}

export function checkFastForwardBoundary(proposal: NarrativeProposal): string | undefined {
  const { blocks } = proposal;
  if (blocks.some(block => (block.kind === "narration" || block.kind === "dialogue") &&
      (playerDecisionDuringWait.test(block.text) || playerReplyDuringWait.test(block.text)))) {
    return "Waiting did not authorize a decision on the player's behalf";
  }
  if (witnessedSleep(proposal, false, "wait") || blocks.some(block => block.kind === "narration" && playerMovesOrSleepsDuringWait.test(block.text))) {
    return "Waiting did not authorize moving or sleeping";
  }
}
