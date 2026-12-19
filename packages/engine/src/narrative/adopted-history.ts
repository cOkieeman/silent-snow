import type { StoryContext } from "@xueluo/contracts/internal";
import { compareStoryMoments, getStoryMoment } from "../domain/story-clock.js";
export const recentTurnLimit = 16;

export function isStoryBlock(block: StoryContext["history"][number]) {
  return !["ooc_question", "ooc_answer", "intro_fixed", "decision_proposal", "system_notice"].includes(block.kind);
}

// The story clock may stand still for several turns. The first block of
// the question cuts off the entire suffix, even at the same clock time.
export function reviewPrefix(ctx: StoryContext) {
  const cutoff = ctx.history.findIndex(block => block.turn_id === ctx.turn_id);
  const now = getStoryMoment(ctx.state);
  const future = new Set(ctx.history_moments?.filter(m => compareStoryMoments(m.clock, now) > 0)
    .map(m => m.candidate_id));
  return ctx.history.filter((b, i) => (cutoff < 0 || i < cutoff) && !future.has(b.candidate_id));
}
