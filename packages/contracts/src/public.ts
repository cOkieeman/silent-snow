import { z } from "zod";

export const CONTRACT_VERSION = "0.3.0";
export const STORY_VERSION = "v28.2";
export const LEGACY_STORY_VERSIONS = ["v19.0", "v20.0", "v22.0", "v22.8", "v23.3", "v23.4", "v24.1", "v24.5", "v25.1", "v26.5", "v27.0", "v28.1"] as const;
const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const revision = z.number().int().nonnegative().safe();
const positive = revision.min(1);
const text = z.string().min(1).max(64_000).refine((value) => !/<(?:\/?[A-Za-z][^>]*|!--[\s\S]*?)>|\x00/u.test(value), "Expected plain text");
const shortText = text.refine((value) => value.length <= 4096, "Text too long");

export const TurnPhaseSchema = z.enum(["accepted", "generating", "needs_character_setup", "awaiting_decision_confirmation", "decision_locked_pending_narration", "committed", "failed", "stopped"]);
export const JobStatusSchema = z.enum(["queued", "running", "succeeded", "failed", "cancelled", "needs_recovery"]);
export const DecisionStatusSchema = z.enum(["proposed", "confirmed", "awaiting_player_roll", "rolled_locked", "resolved", "cancelled_before_confirm"]);
export const ResponsePointTypeSchema = z.enum(["free_action", "npc_question_pending", "decision_confirmation", "continue_allowed", "ended_or_epilogue"]);
export const SpecialtySchema = z.enum(["writing", "social", "physique", "cunning"]);
export const VisibilitySchema = z.enum(["face_to_face", "behind_wall", "offstage", "unknown_voice"]);
export const CgAssetIdSchema = z.string().regex(/^cg_(?:0[1-9]|1[0-5])$/);
const characterAssetId = z.string().regex(/^char_pianpian_exp_(?:0[1-9]|1[0-5])$/);
const backgroundAssetId = z.enum(["bg_yongding_gate_dusk", "bg_courtyard_interior_quiet", "bg_courtyard_outer_wall"]);
export const PlayerStageSchema = z.strictObject({
  background_asset_id: backgroundAssetId.nullable(),
  character_asset_id: characterAssetId.nullable(),
  visibility_mode: VisibilitySchema,
}).refine(stage => stage.character_asset_id === null || stage.visibility_mode === "face_to_face", "A face must be visible on stage");
export const SceneMetaSchema = z.strictObject({ lunar_date: shortText, time_of_day: shortText, location_label: shortText });
export const NpcQuestionResponsePointSchema = z.strictObject({
  type: z.literal("npc_question_pending"), question: shortText, asker_display_name: shortText.optional(),
});
export const ResponsePointSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("free_action") }),
  NpcQuestionResponsePointSchema,
  z.strictObject({ type: z.literal("decision_confirmation"), decision_id: id }),
  z.strictObject({ type: z.literal("continue_allowed") }),
  z.strictObject({ type: z.literal("ended_or_epilogue") }),
]);

export const StoryBlockKindSchema = z.enum(["intro_fixed", "scene_break", "narration", "dialogue", "player_action", "ooc_question", "ooc_answer", "decision_proposal", "decision_result", "system_notice", "ending"]);
const SpeakerSchema = z.discriminatedUnion("identity_confirmed", [
  z.strictObject({ identity_confirmed: z.literal(true), display_name: shortText, speaker_id: id.optional() }),
  z.strictObject({ identity_confirmed: z.literal(false), display_name: z.literal("未知声源") }),
]);
export const PendingDecisionSchema = z.strictObject({
  decision_id: id, turn_id: id, status: DecisionStatusSchema, action_summary: shortText,
  difficulty_dc: z.number().int().min(2).max(22), specialty_key: SpecialtySchema.nullable(), bonus: z.union([z.literal(0), z.literal(2)]),
  success_stakes: shortText, failure_stakes: shortText, allow_gm_roll: z.boolean(), allow_player_self_roll: z.boolean(),
  rule_ref: shortText, roll_source: z.enum(["standard_random", "player_self_report", "tutorial_scripted"]).nullable(),
  raw_roll: z.number().int().min(1).max(20).nullable(), total: z.number().int().min(1).max(22).nullable(),
  succeeded: z.boolean().nullable(), source_disclosure: shortText.optional(),
}).superRefine((d, ctx) => {
  const hasRoll = d.status === "rolled_locked" || d.status === "resolved";
  if (!hasRoll) {
    if (d.roll_source !== null || d.raw_roll !== null || d.total !== null || d.succeeded !== null || d.source_disclosure !== undefined) {
      ctx.addIssue({ code: "custom", message: "Unrolled decisions cannot contain results" });
    }
    return;
  }
  if (d.raw_roll === null || d.roll_source === null || d.total !== d.raw_roll + d.bonus || d.succeeded !== (d.total >= d.difficulty_dc)) {
    ctx.addIssue({ code: "custom", message: "Inconsistent locked result" });
  }
  if (d.roll_source === "tutorial_scripted" && (d.rule_ref !== "00§5.1" || d.difficulty_dc !== 10 || d.raw_roll === null || d.raw_roll < 14 || d.raw_roll > 18 || !d.source_disclosure ||
      /均匀随机|公平随机/u.test(d.source_disclosure))) {
    ctx.addIssue({ code: "custom", message: "Teaching roll requires a truthful disclosure" });
  }
});
export const StoryBlockSchema = z.strictObject({
  block_id: id, turn_id: id, candidate_id: id, seq: revision, kind: StoryBlockKindSchema,
  text, speaker: SpeakerSchema.optional(), scene_meta: SceneMetaSchema.optional(),
  decision_snapshot: PendingDecisionSchema.refine(decision => decision.status === "rolled_locked" || decision.status === "resolved",
    "Expected a locked decision").optional(),
});
export const MediaMetaSchema = z.strictObject({
  width: positive, height: positive, orientation: z.enum(["landscape", "portrait"]),
  focal_x: z.number().min(0).max(1).optional(), focal_y: z.number().min(0).max(1).optional(), label_hidden: z.boolean().optional(),
});
export const ChannelSchema = z.enum(["background", "character_stage", "cg", "bgm", "ambience", "sfx"]);
export const CueActionSchema = z.enum(["show", "update", "hide", "play", "stop"]);
export const PresentationCueSchema = z.strictObject({
  cue_id: id, campaign_id: id, branch_id: id, turn_id: id, state_version: revision, anchor_block_id: id,
  channel: ChannelSchema, action: CueActionSchema, asset_id: id, visibility_mode: VisibilitySchema,
  timing: z.enum(["on_block_visible", "on_turn_end"]), once_per_campaign: z.boolean(), media_meta: MediaMetaSchema,
}).superRefine((cue, ctx) => {
  const prefix = { background: "bg_", character_stage: "char_", cg: "cg_", bgm: "bgm_", ambience: "amb_", sfx: "sfx_" }[cue.channel];
  if (!cue.asset_id.startsWith(prefix) ||
      (cue.channel === "cg" && !CgAssetIdSchema.safeParse(cue.asset_id).success) ||
      (cue.channel === "character_stage" && !characterAssetId.safeParse(cue.asset_id).success) ||
      (cue.channel === "background" && !backgroundAssetId.safeParse(cue.asset_id).success) ||
      (cue.channel === "character_stage" && cue.visibility_mode !== "face_to_face") ||
      (["cg_06", "cg_09", "cg_10", "cg_14", "cg_15"].includes(cue.asset_id) && cue.visibility_mode !== "face_to_face") ||
      (["cg_08", "cg_13"].includes(cue.asset_id) && cue.visibility_mode === "offstage") ||
      (["cg_11", "cg_12"].includes(cue.asset_id) && !["face_to_face", "offstage"].includes(cue.visibility_mode)) ||
      (cue.channel === "cg" && (cue.timing !== "on_turn_end" || !cue.once_per_campaign || cue.media_meta.label_hidden !== true))) {
    ctx.addIssue({ code: "custom", message: "Cue violates visibility or timing rules" });
  }
});

export const CommandTypeSchema = z.enum([
  "confirm_intro", "skip_intro", "select_specialty", "player_action", "ooc_question",
  "confirm_decision_gm_roll", "choose_player_self_roll", "submit_player_roll", "cancel_decision", "stop_generation",
  "continue_narration", "regenerate_latest", "adopt_candidate", "backtrack_to_turn", "activate_branch",
  "fast_forward", "edit_fact", "revise_expression",
]);
const envelope = {
  operation_id: id, campaign_id: id, branch_id: id, turn_id: id.optional(),
  expected_state_version: revision, expected_session_revision: revision,
};
const decisionTarget = { decision_id: id };
const empty = z.strictObject({});
export const PlayerCommandSchema = z.discriminatedUnion("command_type", [
  z.strictObject({ ...envelope, command_type: z.literal("confirm_intro"), payload: empty }),
  z.strictObject({ ...envelope, command_type: z.literal("skip_intro"), payload: empty }),
  z.strictObject({ ...envelope, command_type: z.literal("select_specialty"), payload: z.strictObject({ specialty_key: SpecialtySchema }) }),
  z.strictObject({ ...envelope, command_type: z.literal("player_action"), payload: z.strictObject({ text: shortText }) }),
  z.strictObject({ ...envelope, command_type: z.literal("ooc_question"), payload: z.strictObject({ text: shortText }) }),
  z.strictObject({ ...envelope, command_type: z.literal("confirm_decision_gm_roll"), payload: z.strictObject(decisionTarget) }),
  z.strictObject({ ...envelope, command_type: z.literal("choose_player_self_roll"), payload: z.strictObject(decisionTarget) }),
  z.strictObject({ ...envelope, command_type: z.literal("submit_player_roll"), payload: z.strictObject({ ...decisionTarget, raw_roll: z.number().int().min(1).max(20) }) }),
  z.strictObject({ ...envelope, command_type: z.literal("cancel_decision"), payload: z.strictObject(decisionTarget) }),
  z.strictObject({ ...envelope, command_type: z.literal("stop_generation"), payload: z.strictObject({ turn_id: id }) }),
  z.strictObject({ ...envelope, command_type: z.literal("continue_narration"), payload: empty }),
  z.strictObject({ ...envelope, command_type: z.literal("regenerate_latest"), payload: z.strictObject({ turn_id: id }) }),
  z.strictObject({ ...envelope, command_type: z.literal("adopt_candidate"), payload: z.strictObject({ candidate_id: id }) }),
  z.strictObject({ ...envelope, command_type: z.literal("backtrack_to_turn"), payload: z.strictObject({ turn_id: id, label: shortText.optional() }) }),
  z.strictObject({ ...envelope, command_type: z.literal("activate_branch"), payload: z.strictObject({ branch_id: id }) }),
  z.strictObject({ ...envelope, command_type: z.literal("fast_forward"), payload: z.strictObject({ minutes: positive, until: shortText.optional() }) }),
  z.strictObject({ ...envelope, command_type: z.literal("edit_fact"), payload: z.strictObject({ turn_id: id, block_id: id.optional(), text: shortText }) }),
  z.strictObject({ ...envelope, command_type: z.literal("revise_expression"), payload: z.strictObject({ turn_id: id, block_id: id.optional(), text: shortText }) }),
]);
export const ErrorCodeSchema = z.enum([
  "STATE_CONFLICT", "TURN_IN_PROGRESS", "DECISION_ALREADY_RESOLVED", "INVALID_PROPOSAL", "GENERATION_FAILED", "FORBIDDEN",
  "UNSUPPORTED_OPERATION", "IDEMPOTENCY_PAYLOAD_MISMATCH", "MODEL_NOT_CONFIGURED", "MODEL_NETWORK_ERROR",
  "INVALID_INPUT", "NOT_FOUND", "INVALID_ARCHIVE", "STORAGE_ERROR",
]);
export const RuntimeErrorSchema = z.strictObject({
  code: ErrorCodeSchema, retryable: z.boolean(), message: shortText,
  recovery: z.enum(["get_player_state", "get_turn", "model_config", "none"]),
  state_version: revision.optional(), session_revision: revision.optional(),
});
export const CampaignTitleSchema = z.string().trim().pipe(shortText);
export const CampaignSummarySchema = z.strictObject({
  campaign_id: id, title: shortText, story_version: z.literal(STORY_VERSION), active_branch_id: id, session_revision: revision,
  updated_at: z.string().datetime({ precision: 3 }),
});
export const CreateCampaignRequestSchema = z.strictObject({ title: shortText.optional() });
export const BranchSummarySchema = z.strictObject({
  branch_id: id, label: shortText, parent_branch_id: id.nullable(), fork_turn_id: id.nullable(),
  head_turn_id: id.nullable(), state_version: revision, active: z.boolean(),
});
export const ReadingCursorSchema = z.strictObject({ branch_id: id, block_id: id, block_offset: revision.optional() });
export const PendingFateSchema = z.strictObject({
  decision_id: id, turn_id: id, prompt: z.literal("这一下，看运气。"),
  status: z.enum(["awaiting_choice", "awaiting_player_roll", "locked"]),
});
export const SuggestedActionSchema = z.string().min(4).max(32)
  .regex(/^[\p{Script=Han}，。？！、；：「」『』“”‘’…—（）]+$/u).refine(text => (text.match(/\p{Script=Han}/gu)?.length ?? 0) >= 4);
export const SuggestedActionsSchema = z.array(SuggestedActionSchema).max(3);
export const PlayerMapAssetIdSchema = z.enum(["map_mansion_courtyard", "map_mansion_perimeter"]);
export type PlayerMapAssetId = z.infer<typeof PlayerMapAssetIdSchema>;
export const PlayerSnapshotSchema = z.strictObject({
  ...CampaignSummarySchema.omit({ updated_at: true }).shape, branch_id: id, state_version: revision, turn_id: id.nullable(),
  turn_phase: TurnPhaseSchema.nullable(), response_point: ResponsePointSchema,
  // Only the current snapshot exposes the clock. Keep stored scenes and story blocks unchanged.
  scene_meta: SceneMetaSchema.extend({
    traditional_time: shortText.optional(),
    minute_of_day: z.number().int().min(0).max(1439).optional(),
  }),
  intro_pending: z.boolean(), specialty: SpecialtySchema.nullable(), pending_decision: PendingDecisionSchema.nullable(),
  pending_fate: PendingFateSchema.optional(),
  suggested_actions: SuggestedActionsSchema.optional(),
  unlocked_map_asset_ids: z.array(PlayerMapAssetIdSchema).max(2)
    .refine(ids => new Set(ids).size === ids.length, "Duplicate player map").optional(),
  ending: z.strictObject({
    outcome: z.enum(["BE", "NE", "HE", "PE", "UNNAMED", "OTHER"]),
    phase: z.enum(["announced", "reconciliation", "afterword", "finished"]),
  }).optional(),
  allowed_commands: z.array(CommandTypeSchema), latest_blocks: z.array(StoryBlockSchema), cues: z.array(PresentationCueSchema),
  stage: PlayerStageSchema, seen_cg_asset_ids: z.array(CgAssetIdSchema).max(15)
    .refine(ids => new Set(ids).size === ids.length, "Duplicate CG exposure"),
  event_cursor: revision, reading_cursor: ReadingCursorSchema.optional(),
}).superRefine((snapshot, ctx) => {
  if (snapshot.stage.visibility_mode !== "face_to_face" &&
      snapshot.cues.some(cue => cue.channel === "character_stage" || cue.asset_id === "cg_06")) {
    ctx.addIssue({ code: "custom", message: "Snapshot cue conflicts with current visibility" });
  }
});
export const CandidateSummarySchema = z.strictObject({
  candidate_id: id, adopted: z.boolean(), blocks: z.array(StoryBlockSchema),
});
export const TurnDetailSchema = z.strictObject({
  campaign_id: id, branch_id: id, turn_id: id, phase: TurnPhaseSchema, job_status: JobStatusSchema.nullable(),
  decision: PendingDecisionSchema.nullable(), candidates: z.array(CandidateSummarySchema),
  pending_fate: PendingFateSchema.optional(),
  response_point: ResponsePointSchema, error: RuntimeErrorSchema.nullable(),
});
export const HistoryPageSchema = z.strictObject({ blocks: z.array(StoryBlockSchema), next_cursor: z.string().nullable() });
export const CommandResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), operation_id: id, turn_id: id.nullable(), status: z.enum(["accepted", "completed"]), snapshot: PlayerSnapshotSchema }),
  z.strictObject({ ok: z.literal(false), error: RuntimeErrorSchema }),
]);
export const StreamEventSchema = z.strictObject({
  cursor: positive, campaign_id: id, branch_id: id, turn_id: id.nullable(), state_version: revision, session_revision: revision,
  type: z.enum(["turn_status", "turn_committed", "branch_changed", "cg_exposed"]),
  phase: TurnPhaseSchema.nullable(),
  stage: z.enum(["writing", "extracting", "repairing"]).optional(),
});
export const CgExposureReceiptSchema = z.strictObject({ cue_id: id });

export const SaveArchiveBundleSchema = z.strictObject({
  format_version: z.literal(1), story_version: z.enum([STORY_VERSION, ...LEGACY_STORY_VERSIONS]),
  checksum: z.string().regex(/^[0-9a-f]{64}$/), payload: z.string().min(1).max(40_000_000).regex(/^[A-Za-z0-9+/=]+$/),
});
export const ImportReportSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), campaign_id: id }),
  z.strictObject({ ok: z.literal(false), error: RuntimeErrorSchema }),
]);
export const ModelProviderSchema = z.enum(["openai_compatible", "gemini", "anthropic"]);
const ModelSettingsSchema = z.strictObject({
  provider: ModelProviderSchema, base_url: z.string().url().max(2048), model: shortText,
  extractor_model: shortText.optional(),
  extractor_provider: ModelProviderSchema.optional(),
  extractor_base_url: z.string().url().max(4096).optional(),
  timeout_seconds: z.number().int().min(15).max(180).optional(),
});
export const PublicModelConfigSchema = z.strictObject({
  ...ModelSettingsSchema.shape, has_api_key: z.boolean(),
  has_extractor_api_key: z.boolean().optional(),
});
const clearField = z.literal("").transform(() => null);
export const SaveModelConfigInputSchema = z.strictObject({
  ...ModelSettingsSchema.shape,
  extractor_model: z.string().max(4096).nullable().optional(),
  extractor_provider: ModelProviderSchema.or(clearField).nullable().optional(),
  extractor_base_url: z.string().max(4096).nullable().optional(),
  extractor_api_key: z.string().min(1).max(8192).or(clearField).nullable().optional(),
  api_key: z.string().min(1).max(8192).nullable().optional(),
});
export const ConnectionTestResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), error: RuntimeErrorSchema }),
]);

export type TurnPhase = z.infer<typeof TurnPhaseSchema>;
export type JobStatus = z.infer<typeof JobStatusSchema>;
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;
export type ResponsePointType = z.infer<typeof ResponsePointTypeSchema>;
export type ResponsePoint = z.infer<typeof ResponsePointSchema>;
export type Specialty = z.infer<typeof SpecialtySchema>;
export type Visibility = z.infer<typeof VisibilitySchema>;
export type PlayerStage = z.infer<typeof PlayerStageSchema>;
export type SceneMeta = z.infer<typeof SceneMetaSchema>;
export type StoryBlock = z.infer<typeof StoryBlockSchema>;
export type PendingDecision = z.infer<typeof PendingDecisionSchema>;
export type PresentationCue = z.infer<typeof PresentationCueSchema>;
export type CommandType = z.infer<typeof CommandTypeSchema>;
export type PlayerCommand = z.infer<typeof PlayerCommandSchema>;
export type RuntimeErrorDto = z.infer<typeof RuntimeErrorSchema>;
export type CampaignSummary = z.infer<typeof CampaignSummarySchema>;
export type CreateCampaignRequest = z.infer<typeof CreateCampaignRequestSchema>;
export type BranchSummary = z.infer<typeof BranchSummarySchema>;
export type PlayerSnapshot = z.infer<typeof PlayerSnapshotSchema>;
export type TurnDetail = z.infer<typeof TurnDetailSchema>;
export type HistoryPage = z.infer<typeof HistoryPageSchema>;
export type CommandResult = z.infer<typeof CommandResultSchema>;
export type StreamEvent = z.infer<typeof StreamEventSchema>;
export type CgExposureReceipt = z.infer<typeof CgExposureReceiptSchema>;
export type ReadingCursor = z.infer<typeof ReadingCursorSchema>;
export type SaveArchiveBundle = z.infer<typeof SaveArchiveBundleSchema>;
export type ImportReport = z.infer<typeof ImportReportSchema>;
export type ModelProvider = z.infer<typeof ModelProviderSchema>;
export type PublicModelConfig = z.infer<typeof PublicModelConfigSchema>;
export type SaveModelConfigInput = z.input<typeof SaveModelConfigInputSchema>;
export type ConnectionTestResult = z.infer<typeof ConnectionTestResultSchema>;

/** The optional passphrase travels independently of the archive for cross-device restore. */
export interface ArchiveOptions { passphrase: string }

export interface GameRuntimePort {
  listCampaigns(): Promise<CampaignSummary[]>;
  renameCampaign(campaignId: string, title: string): Promise<CampaignSummary>;
  deleteCampaign(campaignId: string): Promise<{ deleted: boolean }>;
  createCampaign(req: CreateCampaignRequest): Promise<PlayerSnapshot>;
  getPlayerState(campaignId: string, deviceId?: string): Promise<PlayerSnapshot>;
  getHistory(campaignId: string, branchId: string, cursor?: string, limit?: number): Promise<HistoryPage>;
  getTurn(campaignId: string, turnId: string): Promise<TurnDetail>;
  listBranches(campaignId: string): Promise<BranchSummary[]>;
  submitCommand(campaignId: string, cmd: PlayerCommand): Promise<CommandResult>;
  subscribeEvents(campaignId: string, afterCursor: number, onEvent: (ev: StreamEvent) => void): () => void;
  recordCgExposure(campaignId: string, req: CgExposureReceipt): Promise<{ recorded: boolean }>;
  saveReadingCursor(campaignId: string, deviceId: string, cursor: ReadingCursor): Promise<void>;
  exportSaveArchive(campaignId: string, options?: ArchiveOptions): Promise<SaveArchiveBundle>;
  importSaveArchive(bundle: SaveArchiveBundle, options?: ArchiveOptions): Promise<ImportReport>;
  exportNovelMarkdown(campaignId: string, branchId: string): Promise<string>;
  getModelConfig(): Promise<PublicModelConfig>;
  saveModelConfig(config: SaveModelConfigInput): Promise<PublicModelConfig>;
  testModelConnection(override?: SaveModelConfigInput): Promise<ConnectionTestResult>;
}
