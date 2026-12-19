import type { StoryContext } from "@xueluo/contracts/internal";
import { isStoryBlock, reviewPrefix } from "./adopted-history.js";
import { witnessLabels } from "./witness-scope.js";
export { recentTurnLimit, isStoryBlock, reviewPrefix } from "./adopted-history.js";
import { historyMarkers } from "./continuity.js";

export const protectedTurns = 4;
export const recentCharacterLimit = 20_000;

export interface RecentHistoryPlan {
  fits: boolean;
  characters: number;
  requiredCharacters: number;
  turnIds: string[];
  candidateIds: string[];
  history: { 内容: string; 来源?: "玩家原输入"; 说话者?: string; 轮末?: string; 范围?: string }[];
}

// Count whole exchanges in the old writer. Its first block can be in
// the middle of a turn. Non-story blocks do not consume a protected slot.
export function completeTurns(ctx: StoryContext, retained: number) {
  const blocks = ctx.history.filter(b => b.kind !== "ooc_question" && b.kind !== "ooc_answer");
  const start = blocks.length - retained;
  const ids = new Set(blocks.slice(start).filter(b =>
    !["intro_fixed", "system_notice", "decision_proposal"].includes(b.kind)).map(b => b.candidate_id));
  if (start > 0) ids.delete(blocks[start - 1]!.candidate_id);
  return ids.size;
}

// Intercut annotations take precedence. Keep witness scope for speech,
// actions and a character's own work while the other was away.
export function conversationScopes(ctx: StoryContext) {
  return witnessLabels(ctx, true);
}

// The caller budgets the serialized 近期经过 array including []. A failed
// plan retains the protected suffix for measuring the shortfall only.
export function planRecentHistory(ctx: StoryContext, availableCharacters: number,
  throughTurns = Infinity, protect = protectedTurns, labels?: ReadonlyMap<string, string>): RecentHistoryPlan {
  const scoped = labels ?? conversationScopes(ctx);
  const history: RecentHistoryPlan["history"] = [];
  const turnIds: string[] = [];
  const candidateIds: string[] = [];
  const blocks = reviewPrefix(ctx).filter(isStoryBlock);
  const marks = historyMarkers({ ...ctx, history: blocks });
  let characters = 2; // Empty array.
  let requiredCharacters = characters;
  let end = blocks.length;
  while (end && turnIds.length < Math.max(protect, throughTurns)) {
    const last = blocks[end - 1]!;
    let start = end - 1;
    while (start > 0 && blocks[start - 1]!.candidate_id === last.candidate_id) start--;
    const marker = marks.get(last.candidate_id);
    const exchange = blocks.slice(start, end).map(({ text, kind, speaker, block_id }, index) => ({
      内容: text,
      ...(scoped.has(block_id) && { 范围: scoped.get(block_id) }),
      ...(kind === "player_action" && { 来源: "玩家原输入" as const }),
      ...(speaker && { 说话者: speaker.display_name }),
      ...(marker && start + index === end - 1 && { 轮末: marker }),
    }));
    // Replace the exchange's outer brackets with a comma if appending to a nonempty array.
    const total = characters + JSON.stringify(exchange).length - 2 + (history.length ? 1 : 0);
    if (turnIds.length < protect) requiredCharacters = total;
    else if (total > availableCharacters) break;
    characters = total;
    history.unshift(...exchange);
    turnIds.unshift(last.turn_id);
    candidateIds.unshift(last.candidate_id);
    end = start;
  }
  return { fits: characters <= availableCharacters, characters, requiredCharacters, turnIds, candidateIds, history };
}
