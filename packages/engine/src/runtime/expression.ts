import type { PlayerCommand } from "@xueluo/contracts";
import { displayBlocks, editableExpression, preservesAuthoredWords, sameExpression } from "../domain/expression.js";
import type { StoryTransaction } from "../storage/index.js";
import { failure, GameRuntimeError, loadTurn } from "./projection.js";
import type { BranchRow, CampaignRow, CandidateRow, TurnRow } from "./records.js";
import { emit, updateBranch } from "./transitions.js";

export function inheritExpressionRevisions(parent: BranchRow, child: BranchRow): void {
  const history = new Set(child.history);
  const inherited = parent.expression_revisions?.filter(r => history.has(r.candidate_id));
  if (inherited?.length) child.expression_revisions = inherited;
  else delete child.expression_revisions;
}

export async function tryReviseExpression(tx: StoryTransaction, campaign: CampaignRow, branch: BranchRow,
  command: Extract<PlayerCommand, { command_type: "revise_expression" }>,
  candidate: CandidateRow): Promise<{ turn: TurnRow }> {
  const { turn_id, block_id, text } = command.payload;
  const reject = (code: "FORBIDDEN" | "INVALID_INPUT"): never => {
    throw new GameRuntimeError(failure(code, campaign, branch));
  };
  if (!text.trim()) return reject("INVALID_INPUT");
  if (candidate.turn_id !== turn_id || candidate.kind !== "result" || !candidate.ever_adopted) return reject("FORBIDDEN");
  const editable = displayBlocks(branch, candidate).filter(editableExpression);
  if (!editable.length) return reject("FORBIDDEN");
  const matching = block_id ? editable.filter(b => b.block_id === block_id)
    : editable.length === 1 ? editable : editable.filter(b => sameExpression(b.text, text));
  if (matching.length === 0) return reject("FORBIDDEN");
  if (matching.length > 1) return reject("INVALID_INPUT");
  const block = matching[0]!;
  if (!sameExpression(block.text, text) || !preservesAuthoredWords(block.text, text)) return reject("FORBIDDEN");
  const turn = await loadTurn(tx, campaign.campaign_id, turn_id);
  if (text === block.text) return { turn };
  campaign.session_revision++;
  (branch.expression_revisions ??= []).push({
    candidate_id: candidate.candidate_id, block_id: block.block_id, text, session_revision: campaign.session_revision,
  });
  for (const { id, value } of await tx.entries("reading_cursors", campaign.campaign_id)) {
    const cursor = value as { branch_id: string; block_id: string; block_offset?: number };
    if (cursor.branch_id === branch.branch_id && cursor.block_id === block.block_id && cursor.block_offset !== undefined && cursor.block_offset > text.length) {
      await tx.put("reading_cursors", campaign.campaign_id, id, { ...cursor, block_offset: text.length });
    }
  }
  await updateBranch(tx, campaign, branch);
  await emit(tx, campaign, branch, "turn_committed", turn);
  return { turn };
}
