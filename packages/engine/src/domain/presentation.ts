import { PresentationCueSchema } from "@xueluo/contracts";
import type { PresentationCue, StoryBlock } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { illustrationAssetId, illustrationBlockReason, illustrations, type IllustrationApproval } from "./scene-illustrations.js";

export function approveCues(proposal: NarrativeProposal, context: StoryContext, blocks: StoryBlock[], version: number, state: WorldState,
  exposed: ReadonlySet<string> = new Set(), report?: (approval: IllustrationApproval) => void): PresentationCue[] {
  const { campaign_id, branch_id, turn_id } = context;
  const anchor = blocks.at(-1);
  const selected = [...new Set((proposal.presentation ?? []).flatMap(({ kind }) => kind === "pianpian_expression" ? [] : [kind]))];
  const approval: IllustrationApproval = { selected, approved: null, blocked: [] };
  const ooc = context.command.command_type === "ooc_question";
  for (const id of selected) {
    const reason = ooc ? "ooc_question" : context.state.intro_pending ? "intro_pending"
      : illustrationBlockReason(id, state, exposed);
    if (reason) approval.blocked.push({ id, reason });
    // Older replies may include several views. Keep just the last eligible one.
    else if (anchor) approval.approved = id;
  }
  report?.(approval);
  if (!anchor || ooc || context.state.intro_pending || state.intro_pending) return [];
  const base = {
    campaign_id, branch_id, turn_id, state_version: version, anchor_block_id: anchor.block_id, visibility_mode: state.visibility, action: "show",
  };
  const output: PresentationCue[] = [];
  const expression = proposal.presentation?.find((suggestion) => suggestion.kind === "pianpian_expression" &&
    suggestion.expression !== undefined && Number.isInteger(suggestion.expression) &&
    suggestion.expression >= 1 && suggestion.expression <= 15)?.expression;
  if (state.visibility === "face_to_face" && state.identity_known && expression !== undefined) {
    output.push(PresentationCueSchema.parse({
      ...base, cue_id: `${anchor.block_id}_stage`, channel: "character_stage",
      asset_id: `char_pianpian_exp_${String(expression).padStart(2, "0")}`,
      timing: "on_block_visible", once_per_campaign: false,
      media_meta: { width: 967, height: 2160, orientation: "portrait" },
    }));
  }
  if (approval.approved) {
    const selected = approval.approved;
    const { width, height } = illustrations[selected];
    output.push(PresentationCueSchema.parse({
      ...base, cue_id: `${anchor.block_id}_cg`, channel: "cg", asset_id: illustrationAssetId(selected),
      timing: "on_turn_end", once_per_campaign: true, media_meta: { width, height, orientation: width > height ? "landscape" : "portrait", label_hidden: true },
    }));
  }
  return output;
}
