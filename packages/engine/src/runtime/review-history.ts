import { StoryContextSchema, type StoryContext } from "@xueluo/contracts/internal";
import { displayBlocks, displayResponsePoint } from "../domain/expression.js";
import { resolveFateRoll } from "../domain/rules.js";
import { compareStoryMoments, getStoryMoment } from "../domain/story-clock.js";
import { orderedMemory } from "../narrative/memory-order.js";
import { isStoryBlock } from "../narrative/recent-history.js";
import { earlierContact, recordedProgress } from "../narrative/progress.js";
import type { StoryTransaction } from "../storage/index.js";
import { decisionView, loadBranch, loadCampaign, loadCandidate, loadDecision, loadTurn } from "./projection.js";
import type { CandidateRow } from "./records.js";

async function adoptedResult(tx: StoryTransaction, campaignId: string, id: string) {
  const row = await loadCandidate(tx, campaignId, id);
  if (row.campaign_id !== campaignId || row.candidate_id !== id || row.kind !== "result" ||
      !row.ever_adopted || !row.result_state || !row.blocks.length ||
      row.blocks.some(b => b.candidate_id !== id || b.turn_id !== row.turn_id)) {
    throw new Error("Invalid adopted candidate in review history");
  }
  return { ...row, result_state: row.result_state };
}

/** Internal offline replay before a committed story turn. Read the complete
 * prefix so distant evidence is available independently of the writer budget.
 * Use the saved parent checkpoint and command versions, never a later job,
 * the target's outcome, or the branch's current world state. */
export async function readReviewTurn(tx: StoryTransaction, campaignId: string, branchId: string,
  turnId: string): Promise<StoryContext> {
  const campaign = await loadCampaign(tx, campaignId);
  const branch = await loadBranch(tx, campaignId, branchId);
  const turn = await loadTurn(tx, campaignId, turnId);
  const { command, parent_history: prefix, parent_state: state } = turn;
  const session = command.expected_session_revision;
  const targetId = branch.history[prefix.length];
  if (turn.phase !== "committed" || !turn.adopted_id || !targetId ||
      prefix.some((id, index) => branch.history[index] !== id) ||
      command.campaign_id !== campaignId || command.branch_id !== turn.branch_id ||
      session > campaign.session_revision) {
    throw new Error("Turn is outside the adopted review history");
  }
  // A fork may adopt a different result for an inherited turn. Its own
  // history determines which candidate won, even if the origin later changed.
  const target = await adoptedResult(tx, campaignId, targetId);
  if (target.turn_id !== turnId || target.branch_id !== turn.branch_id ||
      (branchId === turn.branch_id && targetId !== turn.adopted_id)) {
    throw new Error("Turn is outside the adopted review history");
  }
  if (turn.fact_edit || !["player_action", "continue_narration", "fast_forward"].includes(command.command_type) ||
      (command.command_type === "player_action" && !target.blocks.some(b => b.kind === "player_action"))) {
    throw new Error("Review requires an in-story turn");
  }

  const asOf = { ...branch, expression_revisions: branch.expression_revisions?.filter(r => r.session_revision <= session) };
  const history: StoryContext["history"] = [];
  const moments: NonNullable<StoryContext["history_moments"]> = [];
  const storyIds: string[] = [];
  const seen = new Set([turnId]);
  const now = getStoryMoment(state);
  let previous: CandidateRow | null = null;
  let turnIndex = 0;
  for (const id of prefix) {
    const candidate = await adoptedResult(tx, campaignId, id);
    if (seen.has(candidate.turn_id)) throw new Error("Repeated turn in review history");
    seen.add(candidate.turn_id);
    const blocks = displayBlocks(asOf, candidate);
    if (blocks.some(b => b.kind === "ooc_question" || b.kind === "ooc_answer")) continue;
    const { calendar, visibility } = candidate.result_state;
    const played = blocks.some(isStoryBlock);
    if (played) turnIndex++;
    if (calendar && played) {
      if (compareStoryMoments(calendar.clock, now) > 0) throw new Error("Future evidence in review history");
      const point = displayResponsePoint(asOf, candidate, candidate.result_state.response_point);
      moments.push({ candidate_id: id, turn_index: turnIndex, clock: calendar.clock, visibility, ...recordedProgress(candidate.events),
        location_label: candidate.result_state.scene?.location_label ?? undefined,
        ...earlierContact(candidate.events, previous?.result_state?.visibility ?? branch.base_state.visibility, visibility),
        ...(point.type === "npc_question_pending" && { question: point.question }) });
    }
    storyIds.push(id);
    history.push(...blocks);
    previous = candidate;
  }

  const shared = new Set([...state.facts, ...(state.shared_knowledge ?? [])]);
  const unattributed = [...new Set(Object.values(state.knowledge).flat())].filter(fact => !shared.has(fact));
  const disclosed = await tx.disclosedLegacyKnowledge(campaignId, storyIds, unattributed);
  const ordered = orderedMemory(state, moments.flatMap(m => m.records ?? []));
  // Reproduce the narration after a locked roll, without reading the prose
  // or the ruling that followed it.
  const decision = await loadDecision(tx, campaignId, turn);
  if (decision && (decision.turn_id !== turnId || decision.branch_id !== turn.branch_id ||
      decision.campaign_id !== campaignId || decision.decision_id !== turn.decision_id ||
      decision.status !== "resolved" || decision.raw_roll == null)) {
    throw new Error("Invalid locked decision in review history");
  }
  return StoryContextSchema.parse({
    story_version: campaign.story_version, campaign_id: campaignId, branch_id: branchId, turn_id: turnId,
    generation_attempt_id: "offline_review", state_version: command.expected_state_version, session_revision: session,
    command, state: { ...ordered, response_point: displayResponsePoint(asOf, previous, state.response_point) },
    history, ...(moments.length && { history_moments: moments }),
    ...(decision ? { decision: decisionView({ ...decision, status: "rolled_locked" }),
      ...(decision.proposal.banquet_check && { banquet_check: decision.proposal.banquet_check }) } : {}),
    ...(turn.fate?.raw_roll != null && { fate: { survived: resolveFateRoll(turn.fate.raw_roll) === "survives" } }),
    ...(disclosed.length && { previously_disclosed: disclosed.slice(-1000) }),
  });
}
