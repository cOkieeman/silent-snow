import { z } from "zod";
import { endingEvents, EndingOutcomeSchema, EndingPhaseSchema, EndingStateSchema } from "./ending.js";
import { BanquetWineEventSchema, BanquetWineStateSchema } from "./banquet-wine.js";
export type { BanquetWineEvent } from "./banquet-wine.js";
export { EndingStateSchema, EndingOutcomeSchema, EndingPhaseSchema, FateRecordSchema } from "./ending.js";
export type { EndingState, EndingOutcome, EndingEvent, FateRecord } from "./ending.js";
import {
  CONTRACT_VERSION, STORY_VERSION, PlayerCommandSchema, PendingDecisionSchema, PlayerSnapshotSchema,
  NpcQuestionResponsePointSchema, PlayerMapAssetIdSchema, ResponsePointSchema, SceneMetaSchema, SpecialtySchema, StoryBlockKindSchema, StoryBlockSchema, VisibilitySchema,
} from "./public.js";

import { StoryDateSchema, HolderSchema, SachetIntentSchema, CalendarEventSchemas, CalendarMilestoneSchema, CalendarStateSchema, LocationSchema, StoryMomentSchema } from "./calendar.js";
import { MansionStateSchema, mansionEvents } from "./mansion.js";
import { BanquetCheckSchema, BanquetSceneSchema, banquetSceneEvents } from "./banquet.js";
export * from "./banquet.js";
export * from "./mansion.js";
export * from "./calendar.js";

const label = z.string().min(1).max(4096);
const identifier = z.string().regex(/^[a-zA-Z0-9_-]+$/).max(128);
const stringList = z.array(label).max(1000);
const branchVersion = z.number().int().nonnegative().safe();

export const RelationStageSchema = z.enum(["none", "offered", "considering", "agreed", "permitted", "completed"]);
const maps = z.array(PlayerMapAssetIdSchema).max(2);
export const SupplementStageSchema = z.enum([
  "W01_FIRST_NIGHT", "W02_POX_TEMPLE_DAY11", "W03_POX_TEMPLE_DAY12_TALK",
  "W04_HUODE_OLD_LIN", "W05_CITY_SHOP_INVESTIGATION", "W06_DAY15_BANQUET",
  "W07_COURTYARD_DAILY", "W08_COURTYARD_WALL_SACHET", "W09_INQUIRY_TIGHTENED",
  "W10_DEPARTURE_FERRY_FATE", "W11_RECONCILIATION",
]);
const notes = z.array(label).max(32);
// Identifiers here belong to errands and appointments, never to engine rows.
const matterId = z.string().regex(/^[\p{Script=Han}a-zA-Z0-9_:-]{1,24}$/u);
export const StoryFlagSchema = z.enum(["gate_settled", "first_dream_done", "theatre_done", "dance_done", "joint_deaths"]);
export const DispatchSchema = z.strictObject({
  id: matterId,
  kind: z.enum(["gate", "theatre"]),
  stage: z.enum(["name_only", "reported", "thinking", "entrusted", "intermediary", "delivered", "missed", "cancelled"]),
  place: z.string().min(1).max(64).optional(),
  summary: z.string().min(1).max(240).optional(),
});
export const StoredDispatchSchema = DispatchSchema.extend({
  since_clock: StoryMomentSchema,
  address_clock: StoryMomentSchema.optional(),
  updated_clock: StoryMomentSchema,
});
const itemNote = z.string().min(1).max(200).optional();
export const KeyItemsSchema = z.strictObject({
  arsenic: z.strictObject({ status: z.enum(["held","partial","depleted","given_away","none"]), note: itemNote }).optional(),
  fan: z.strictObject({ held_by: z.enum(["zhiyou","pianpian","other","lost"]), returned: z.boolean().optional(), note: itemNote }).optional(),
  sachet: z.strictObject({ held_by: HolderSchema, intent: SachetIntentSchema, note: itemNote }).optional(),
});
const party = z.enum(["zhiyou","pianpian"]);
const exchange = z.strictObject({
  id: matterId, item: z.string().min(1).max(120), from: party, to: party,
  kind: z.enum(["gift","lend","entrust","return","handoff"]),
  stage: z.enum(["proposed","entrusted","received","declined"]),
  via: z.string().min(1).max(32).optional(), key_item: z.enum(["arsenic","fan","sachet"]).optional(),
  note: z.string().min(1).max(240).optional(),
});
const distinct = (e: z.infer<typeof exchange>) => e.from !== e.to;
export const PairExchangeSchema = exchange.refine(distinct);
export const StoredPairExchangeSchema = exchange.extend({
  at: StoryMomentSchema, updated_clock: StoryMomentSchema,
}).refine(distinct);

export const AppointmentSchema = z.strictObject({
  id: matterId,
  stage: z.enum(["proposed", "agreed", "cancelled", "met"]),
  at_date: StoryDateSchema.optional(),
  proposer: z.string().min(1).max(32).optional(),
  place: z.string().min(1).max(64).optional(),
  at: StoryMomentSchema.optional(),
  note: z.string().min(1).max(240),
});
export const StoredAppointmentSchema = AppointmentSchema.extend({ updated_clock: StoryMomentSchema });
export const EpisodeRecapSchema = z.strictObject({
  from_turn: z.number().int().positive(),
  to_turn: z.number().int().positive(),
  lunar_date: z.string().min(1).max(32),
  shared: z.string().min(1).max(260),
  zhiyou_only: z.string().min(1).max(160).optional(),
  anchors: z.array(z.string().min(1).max(60)).max(2).optional(),
}).refine(row => row.from_turn <= row.to_turn, "Reversed recap interval");
export type EpisodeRecap = z.infer<typeof EpisodeRecapSchema>;
// Private append-only story changes. The model cannot patch arbitrary state,
// write control events or supply die results, identifiers, clocks or revisions.
const storyProgress = {
  // Last completed overnight log on this branch. Omitted on older saves.
  closed_day: z.number().int().min(9).max(15).optional(),
  // The host's planned date is distinct from a milestone that actually occurred.
  onset_day: z.number().int().min(18).max(25).optional(),
  gate_wine: z.enum(["asked_aside", "stood_aside", "arrived"]).optional(),
  ice_rescue: z.literal(true).optional(),
};
export const HostChangeSchema = z.strictObject({
  minutes: z.number().int().min(0).max(10_080).optional(),
  location: LocationSchema.optional(), location_label: SceneMetaSchema.shape.location_label.optional(),
  visibility: VisibilitySchema.optional(), identified: z.boolean().optional(), gate_queue: z.boolean().optional(),
  relationship: RelationStageSchema.optional(), maps: maps.optional(), supplement_stage: SupplementStageSchema.optional(),
  milestones: z.array(CalendarMilestoneSchema).max(32).optional(), occurred_at: StoryMomentSchema.optional(),
  inspection_result: CalendarStateSchema.shape.inspection_result,
  facts: notes.optional(), notes: notes.optional(), items_received: notes.optional(), items_given: notes.optional(),
  memories: z.array(z.strictObject({ npc: z.string().regex(/^[\p{Script=Han}a-zA-Z0-9_-]+$/u).max(128), fact: label, shared: z.boolean().optional() })).max(32).optional(),
  story_flags: z.array(StoryFlagSchema).max(8).optional(),
  dispatches: z.array(DispatchSchema).max(8).optional(),
  key_items: KeyItemsSchema.optional(), exchanges: z.array(PairExchangeSchema).max(64).optional(),
  appointments: z.array(AppointmentSchema).max(8).optional(),
  episode_recap: EpisodeRecapSchema.optional(),
  reflection_notes: z.array(z.string().min(10).max(240)).max(4).optional(),
  ...storyProgress,
  request_fate: z.literal(true).optional(),
  ending: z.strictObject({
    outcome: EndingOutcomeSchema.optional(), phase: EndingPhaseSchema.exclude(["playing"]).optional(),
    together: z.boolean().optional(),
  }).optional(),
  authored_passage: z.enum(["banquet_afterword", "banquet_afterword_part_one"]).optional(),
});
export type HostChange = z.infer<typeof HostChangeSchema>;
export const WorldStateSchema = z.strictObject({
  scene: SceneMetaSchema, location: LocationSchema, visibility: VisibilitySchema, identity_known: z.boolean(),
  player_specialty: SpecialtySchema.nullable(), intro_pending: z.boolean(), gate_queue: z.boolean(),
  gate_tutorial_used: z.boolean(), elapsed_minutes: branchVersion, response_point: ResponsePointSchema,
  relationships: RelationStageSchema, facts: stringList, knowledge: z.record(stringList),
  shared_knowledge: stringList.optional(),
  reflection: stringList, inventory: stringList,
  cg06_doorway: z.boolean(), calendar: CalendarStateSchema.optional(),
  mansion: MansionStateSchema.optional(),
  banquet_scene: BanquetSceneSchema.optional(),
  banquet_wine: BanquetWineStateSchema.optional(),
  ending: EndingStateSchema.optional(),
  active_stage: z.string().regex(/^char_pianpian_exp_(?:0[1-9]|1[0-5])$/u).optional(),
  host: z.strictObject({
    notes: stringList, maps, supplement_stage: SupplementStageSchema.optional(),
    story_flags: z.array(StoryFlagSchema).max(16).optional(),
    dispatches: z.array(StoredDispatchSchema).max(32).optional(),
    key_items: KeyItemsSchema.optional(), exchanges: z.array(StoredPairExchangeSchema).max(64).optional(),
    appointments: z.array(StoredAppointmentSchema).max(32).optional(),
    episode_recaps: z.array(EpisodeRecapSchema).max(32).optional(),
    ...storyProgress,
    fate_requested: z.boolean().optional(), fate_survived: z.boolean().optional(),
  }).optional(),
});
export const WorldEventSchema = z.discriminatedUnion("type", [
  ...CalendarEventSchemas,
  ...mansionEvents,
  ...banquetSceneEvents,
  BanquetWineEventSchema,
  ...endingEvents,
  z.strictObject({ type: z.literal("host_recorded"), change: HostChangeSchema,
    // Engine-only receipt. Earlier archives recorded inventory without updating the calendar.
    sachet_received: z.literal(true).optional() }),
  z.strictObject({ type: z.literal("intro_entered") }),
  z.strictObject({ type: z.literal("specialty_selected"), specialty: SpecialtySchema }),
  z.strictObject({ type: z.literal("left_gate_queue") }),
  z.strictObject({ type: z.literal("time_elapsed"), minutes: z.number().int().min(1).max(1440) }),
  z.strictObject({ type: z.literal("player_observed"), fact: label }),
  z.strictObject({ type: z.literal("npc_learned"), npc: identifier, fact: label,
    source: z.enum(["heard_from_player", "observed_in_scene"]), publicly_known: z.literal(true).optional() }),
  z.strictObject({ type: z.literal("npc_reflected"), npc: z.literal("pianpian"), observation: label }),
  z.strictObject({ type: z.literal("help_offered") }),
  z.strictObject({ type: z.literal("help_considered") }),
  z.strictObject({ type: z.literal("plan_agreed") }),
  z.strictObject({ type: z.literal("permission_obtained") }),
  z.strictObject({ type: z.literal("departure_completed") }),
  z.strictObject({ type: z.literal("item_transferred"), item: label, action: z.enum(["received", "given"]) }),
  z.strictObject({ type: z.literal("tutorial_used") }),
  z.strictObject({ type: z.literal("stage_expression_set"), asset_id: WorldStateSchema.shape.active_stage.unwrap() }),
  z.strictObject({ type: z.literal("response_point_set"), response_point: ResponsePointSchema }),
]);
export const DecisionProposalSchema = z.strictObject({
  banquet_check: BanquetCheckSchema.optional(),
  kind: z.enum(["ordinary", "gate_eavesdropping"]),
  action_summary: label, difficulty_dc: z.number().int().min(2).max(20), specialty_key: SpecialtySchema.nullable(),
  success_stakes: label, failure_stakes: label,
});
export const PublicNpcRoleSchema = z.enum([
  "老林头", "掌柜", "门房", "看院人", "管院人", "守院人", "偏院看守", "小二", "店小二", "店家", "管事", "婆子",
  "春杏", "顾福", "老王", "郎中", "大夫", "车夫", "官差", "路人", "高个", "矮个", "在场之人",
]);
const ProposalBlockSchema = z.strictObject({
  kind: StoryBlockKindSchema, text: z.string().min(1).max(16_000),
  speaker: z.enum(["pianpian", "player", "guard", "unknown", ...PublicNpcRoleSchema.options]).optional(),
});
export const PresentationSuggestionSchema = z.strictObject({
  kind: z.enum(["pianpian_expression", "cg01", "cg02", "cg03", "cg04", "cg05", "cg06", "cg07", "cg08", "cg09", "cg10", "cg11", "cg12", "cg13", "cg14", "cg15"]),
  expression: z.number().int().min(1).max(15).optional(),
  observed: z.enum(["laundry_mutual_glance", "temple_prayer_distant_back", "temple_prayer_near_profile",
    "disguised_crowd_sighting", "grooming_before_dance", "low_and_thoughtful", "shared_life_outside",
    "butterfly_confided", "snow_dance", "veil_greeting", "banquet_debut", "shared_carriage_escape",
    "secret_chess_game", "embrace_on_ice", "sickbed_visit", "other"]).optional(),
  // Quote the supporting public narration in this turn. Never render the suggestion itself.
  evidence: z.string().trim().min(1).max(480).optional(),
});
const NarrativeResponsePointSchema = z.union([
  z.strictObject({ type: z.literal("free_action") }),
  NpcQuestionResponsePointSchema,
  z.strictObject({ type: z.literal("continue_allowed") }),
]);
// Contact earlier in a turn can differ from the final, offstage view.
// Normalize it to successive recorded changes before persisting the turn.
const HostTurnSchema = HostChangeSchema.extend({
  sleep: z.strictObject({
    outcome: z.enum(["short_rest","fell_asleep","woke_midway","overnight_completed"]),
    authorization_quote: z.string().trim().min(1).max(200).optional(),
  }).optional(),
  earlier_contact: z.strictObject({
    visibility: VisibilitySchema.exclude(["offstage"]), identified: z.boolean().optional(),
  }).optional(),
});
export const HostRulingSchema = HostTurnSchema.extend({
  response_point: NarrativeResponsePointSchema.optional(), decision: DecisionProposalSchema.optional(),
  presentation: z.array(PresentationSuggestionSchema).max(16).optional(), suggested_actions: z.unknown().optional(),
});
export type HostRuling = z.infer<typeof HostRulingSchema>;
// The continuous ice scene alone has 68 paragraphs in the manuscript.
export const maxStoryBlocks = 96;
export const NarrativeProposalSchema = z.strictObject({
  blocks: z.array(ProposalBlockSchema).min(1).max(maxStoryBlocks),
  events: z.array(WorldEventSchema).max(32), response_point: NarrativeResponsePointSchema,
  decision: DecisionProposalSchema.optional(), presentation: z.array(PresentationSuggestionSchema).max(16).optional(),
  sources: z.array(label).max(64),
  ruling: HostTurnSchema.optional(),
  // Optional display metadata is filtered after approval. Its validity cannot reject the prose.
  suggested_actions: z.unknown().optional(),
});
export const FactEditSchema = z.strictObject({
  candidate_id: identifier, block_id: identifier, kind: z.enum(["narration", "dialogue"]),
  original: z.string().min(1).max(16_000), replacement: label, speaker: StoryBlockSchema.shape.speaker,
});
export const StoryContextSchema = z.strictObject({
  banquet_check: BanquetCheckSchema.optional(),
  fact_edit: FactEditSchema.optional(),
  story_version: z.literal(STORY_VERSION), campaign_id: identifier, branch_id: identifier, turn_id: identifier,
  generation_attempt_id: identifier, state_version: branchVersion, session_revision: branchVersion,
  command: PlayerCommandSchema, state: WorldStateSchema, history: z.array(StoryBlockSchema), decision: PendingDecisionSchema.optional(),
  record_times: z.boolean().optional(),
  witness_sources: z.boolean().optional(),
  stable_item_refs: z.boolean().optional(),
  // Request-local metadata from adopted candidates, never a model or archive field.
  history_moments: z.array(z.strictObject({
    candidate_id: identifier, turn_index: branchVersion.optional(), clock: StoryMomentSchema, visibility: VisibilitySchema,
    location_label: SceneMetaSchema.shape.location_label.optional(),
    // Contact in this adopted turn before the final view (e.g. showing a
    // drawing before parting). It never grants knowledge on its own.
    earlier_visibility: z.array(VisibilitySchema.exclude(["offstage"])).max(3).optional(),
    question: NpcQuestionResponsePointSchema.shape.question.optional(),
    // Ordered evidence from the adopted event. No decisions or future state.
    progress: z.array(z.strictObject({ witnessed: notes })).optional(),
    records: z.array(HostChangeSchema.pick({ facts: true, memories: true, notes: true,
      items_given: true, items_received: true, appointments: true, milestones: true, relationship: true })).optional(),
  })).optional(),
  // Eligible evidence before the raw window, never sent directly to the host.
  // One occurrence per shared fact, capped by the existing knowledge pool.
  earlier_witnesses: z.array(z.strictObject({ clock: StoryMomentSchema, fact: label })).max(1000).optional(),
  previously_disclosed: stringList.optional(),
  fate: z.strictObject({survived:z.boolean()}).optional(),
});
export type WorldState = z.infer<typeof WorldStateSchema>;
export type WorldEvent = z.infer<typeof WorldEventSchema>;
export type NarrativeProposal = z.infer<typeof NarrativeProposalSchema>;
export type DecisionProposal = z.infer<typeof DecisionProposalSchema>;
export type StoryContext = z.infer<typeof StoryContextSchema>;
export type PresentationSuggestion = z.infer<typeof PresentationSuggestionSchema>;
export type GenerationStage = "writing" | "extracting" | "repairing";
export interface Narrator {
  propose(
    context: StoryContext,
    signal?: AbortSignal,
    validate?: (proposal: NarrativeProposal, warn?: (reason: string) => void) => void,
    onStage?: (stage: GenerationStage) => void,
  ): Promise<NarrativeProposal>;
}

export const InternalFixtureSchema = z.strictObject({
  fixture_id: identifier, contract_version: z.literal(CONTRACT_VERSION),
  source_kind: z.enum(["original_rule", "synthetic", "client_mechanism"]),
  source_refs: z.array(label).min(1), acceptance: z.array(identifier).min(1),
  initial_state: WorldStateSchema, commands: z.array(PlayerCommandSchema).min(1),
  proposals: z.array(NarrativeProposalSchema).min(1), expected_events: z.array(WorldEventSchema),
  initial_public: PlayerSnapshotSchema, expected_public: PlayerSnapshotSchema, checks: stringList,
});
export type InternalFixture = z.infer<typeof InternalFixtureSchema>;
