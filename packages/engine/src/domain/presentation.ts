import { pursuerFallsThroughIce } from "./banquet-wine.js";
import { PresentationCueSchema } from "@xueluo/contracts";
import type { PresentationCue, StoryBlock } from "@xueluo/contracts";
import type { NarrativeProposal, StoryContext, WorldState } from "@xueluo/contracts/internal";
import { illustrationAssetId, illustrationBlockReason, illustrations, type IllustrationApproval } from "./scene-illustrations.js";

export function approveCues(proposal: NarrativeProposal, context: StoryContext, blocks: StoryBlock[], version: number, state: WorldState,
  exposed: ReadonlySet<string> = new Set(), report?: (approval: IllustrationApproval) => void): PresentationCue[] {
  const { campaign_id, branch_id, turn_id } = context;
  const anchor = blocks.at(-1);
  const selected = [...new Set((proposal.presentation ?? []).flatMap(({ kind }) => kind === "pianpian_expression" ? [] : [kind]))];
  // A validated rescue ends with the embrace even if the model omitted presentation.
  if (proposal.ruling?.ice_rescue) selected.splice(0, selected.length, "cg14");
  const narration = blocks.filter(block => block.kind === "narration").map(block => block.text).join("\n");
  const descended = /走下|步下|退下|下了(?:木|高|戏)?台|下台|离台|下场/u.test(narration) ||
    /(?:曲终|曲子.{0,5}奏完|舞毕|舞曲.{0,4}终|最后一声|一曲终了|笛声(?:落定|收住))[\s\S]{0,140}(?:台阶|木台|台沿|木阶).{0,16}(?:走了下[来去]|拾级而下|缓步而下|沿阶而下)/u.test(narration);
  const approval: IllustrationApproval = { selected, approved: null, blocked: [] };
  const ooc = context.command.command_type === "ooc_question";
  for (const id of selected) {
    const suggestion = proposal.presentation?.find(item => item.kind === id);
    const conflict = (id === "cg11" && (!descended ||
      /(?:没见|未见|没看见|未看见|尚未|还没|不曾|并未|没有)[^，。；！？\n]{0,18}(?:下台|走下|步下|下了(?:木|高|戏)?台|走了下[来去]|拾级而下|缓步而下|沿阶而下)/u.test(narration))) ||
      (id === "cg14" && (!proposal.ruling?.ice_rescue || pursuerFallsThroughIce(narration) || !/抱|相拥|拥住/u.test(narration))) ||
      (id === "cg15" && /只听说|托人问候|未见到她|没见到她/u.test(narration)) ||
      // A reunion can set together=true even when the two escaped separately.
      id === "cg12" && (context.state.ending?.outcome === "HE" ||
      (suggestion?.observed !== undefined && suggestion.observed !== illustrations.cg12.observed) ||
      /(?:分头|分開|分开|各自|先后)(?:乘车|坐车|骑马)?(?:出城|出京|离京|逃出)|并未同乘|各乘一辆/u.test(
        [...blocks.map(block => block.text), suggestion?.evidence].join("\n")));
    const reason = ooc ? "ooc_question" : context.state.intro_pending ? "intro_pending"
      : conflict ? "story_phase"
      : illustrationBlockReason(id, state, exposed);
    if (reason) approval.blocked.push({ id, reason });
    // Older replies may include several views. The butterfly takes priority over the last eligible view.
    else if (anchor && approval.approved !== "cg08") approval.approved = id;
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
