/**
 * Public-only frontend contracts aligned with Codex's frozen @xueluo/contracts (v0.2.0).
 *
 * STRICT BOUNDARY: Never add GM private notes, Reflection internal state, future events,
 * private CG triggers, API keys, or full source script text to any type here.
 */

export type TurnPhase =
  | 'accepted'
  | 'generating'
  | 'needs_character_setup'
  | 'awaiting_decision_confirmation'
  | 'decision_locked_pending_narration'
  | 'committed'
  | 'failed'
  | 'stopped';

export type JobStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'needs_recovery';

export type DecisionStatus =
  | 'proposed'
  | 'confirmed'
  | 'awaiting_player_roll'
  | 'rolled_locked'
  | 'resolved'
  | 'cancelled_before_confirm';

export type ResponsePointType =
  | 'free_action'
  | 'npc_question_pending'
  | 'decision_confirmation'
  | 'continue_allowed'
  | 'ended_or_epilogue';

export type SpecialtyKey = 'writing' | 'social' | 'physique' | 'cunning';

export type RollSource =
  | 'standard_random'
  | 'player_self_report'
  | 'tutorial_scripted';

export type VisibilityMode =
  | 'face_to_face'
  | 'behind_wall'
  | 'offstage'
  | 'unknown_voice';

export type CommandType =
  | 'confirm_intro'
  | 'skip_intro'
  | 'select_specialty'
  | 'player_action'
  | 'ooc_question'
  | 'confirm_decision_gm_roll'
  | 'choose_player_self_roll'
  | 'submit_player_roll'
  | 'cancel_decision'
  | 'stop_generation'
  | 'continue_narration'
  | 'regenerate_latest'
  | 'adopt_candidate'
  | 'backtrack_to_turn'
  | 'activate_branch'
  | 'fast_forward'
  | 'edit_fact'
  | 'revise_expression';

export type RuntimeErrorCode =
  | 'STATE_CONFLICT'
  | 'TURN_IN_PROGRESS'
  | 'DECISION_ALREADY_RESOLVED'
  | 'INVALID_PROPOSAL'
  | 'GENERATION_FAILED'
  | 'FORBIDDEN'
  | 'UNSUPPORTED_OPERATION'
  | 'IDEMPOTENCY_PAYLOAD_MISMATCH'
  | 'MODEL_NOT_CONFIGURED'
  | 'MODEL_NETWORK_ERROR'
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'INVALID_ARCHIVE'
  | 'STORAGE_ERROR';

export interface PublicSpeaker {
  display_name: string;
  speaker_id?: string;
  identity_confirmed: boolean;
}

export interface SceneMeta {
  lunar_date: string;
  time_of_day: string;
  location_label: string;
}

export type StoryBlockKind =
  | 'intro_fixed'
  | 'scene_break'
  | 'narration'
  | 'dialogue'
  | 'player_action'
  | 'ooc_question'
  | 'ooc_answer'
  | 'decision_proposal'
  | 'decision_result'
  | 'system_notice'
  | 'ending';

export interface StoryBlock {
  block_id: string;
  turn_id: string;
  candidate_id: string;
  seq: number;
  kind: StoryBlockKind;
  text: string;
  speaker?: PublicSpeaker;
  scene_meta?: SceneMeta;
  decision_snapshot?: PendingDecision;
}

export interface PendingDecision {
  decision_id: string;
  turn_id: string;
  status: DecisionStatus;
  action_summary: string;
  difficulty_dc: number;
  specialty_key: SpecialtyKey | null;
  specialty_label: string | null;
  bonus: 0 | 2;
  success_stakes: string;
  failure_stakes: string;
  allow_gm_roll: boolean;
  allow_player_self_roll: boolean;
  rule_ref: string;
  roll_source: RollSource | null;
  raw_roll: number | null;
  total: number | null;
  succeeded: boolean | null;
  source_disclosure?: string;
}

export interface MediaMeta {
  width: number;
  height: number;
  orientation: 'landscape' | 'portrait';
  focal_x?: number;
  focal_y?: number;
  label_hidden?: boolean;
}

export interface PresentationCue {
  cue_id: string;
  campaign_id: string;
  branch_id: string;
  turn_id: string;
  state_version: number;
  anchor_block_id: string;
  channel: 'background' | 'character_stage' | 'cg' | 'bgm' | 'ambience' | 'sfx';
  action: 'show' | 'update' | 'hide' | 'play' | 'stop';
  asset_id: string;
  visibility_mode: VisibilityMode;
  timing: 'on_block_visible' | 'on_turn_end';
  once_per_campaign: boolean;
  media_meta?: MediaMeta;
  audio_title?: string;
  acoustic_hint?: string;
}

export interface PendingQuestion {
  question_id: string;
  turn_id: string;
  asker_display_name: string;
  identity_confirmed: boolean;
  summary: string;
}

export interface CandidateSummary {
  candidate_id: string;
  turn_id: string;
  label: string;
  preview_excerpt: string;
  is_adopted: boolean;
  created_at: string;
}

export interface ActiveStageState {
  background_asset_id: string | null;
  character_asset_id: string | null;
  character_display_name: string | null;
  visibility_mode: VisibilityMode;
  acoustic_hint: string | null;
  bgm_asset_id: string | null;
  bgm_title: string | null;
}

export interface PendingFate {
  decision_id: string;
  turn_id: string;
  prompt: '这一下，看运气。';
  status: 'awaiting_choice' | 'awaiting_player_roll' | 'locked';
}

export interface EndingState {
  outcome: 'BE' | 'NE' | 'HE' | 'PE' | 'UNNAMED' | 'OTHER';
  phase: 'announced' | 'reconciliation' | 'afterword' | 'finished';
}

export type PlayerMapAssetId = 'map_mansion_courtyard' | 'map_mansion_perimeter';

export interface PlayerSnapshot {
  contract_version: string;
  story_version: string;
  campaign_id: string;
  branch_id: string;
  branch_label: string;
  state_version: number;
  session_revision: number;
  current_turn_id: string;
  turn_phase: TurnPhase;
  job_status: JobStatus;
  response_point: ResponsePointType;
  intro_pending?: boolean;
  event_cursor?: number;
  scene: SceneMeta;
  protagonist_specialty: SpecialtyKey | null;
  needs_specialty_setup: boolean;
  pending_decision: PendingDecision | null;
  pending_fate?: PendingFate | null;
  ending?: EndingState | null;
  pending_question: PendingQuestion | null;
  active_stage: ActiveStageState;
  seen_cg_asset_ids: string[];
  unlocked_map_asset_ids?: PlayerMapAssetId[];
  allowed_commands: CommandType[];
  latest_candidates: CandidateSummary[];
  /** Per-turn AI-generated contextual player action suggestions (0–3 items, public & spoiler-free). */
  suggested_actions?: string[];
  approved_cues?: PresentationCue[];
  reading_cursor?: ReadingCursor;
  checkpoint_tag?: 'S01' | 'S02' | 'S03' | null;
  is_synthetic_protocol_fixture?: boolean;
}

export interface PlayerCommand {
  operation_id: string;
  command_type: CommandType;
  campaign_id: string;
  branch_id: string;
  turn_id?: string;
  expected_state_version: number;
  expected_session_revision: number;
  payload: Record<string, unknown>;
}

export interface RuntimeErrorPayload {
  error_code: RuntimeErrorCode;
  message: string;
  retryable: boolean;
  recovery_action: 'sync_player_state' | 'retry_same_operation' | 'configure_model' | 'none';
  current_branch_id?: string;
  current_state_version?: number;
  current_session_revision?: number;
}

export interface CommandResult {
  ok: boolean;
  idempotent_replay?: boolean;
  async_accepted?: boolean;
  turn_id?: string | null;
  snapshot?: PlayerSnapshot;
  appended_blocks?: StoryBlock[];
  approved_cues?: PresentationCue[];
  error?: RuntimeErrorPayload;
}

export type GenerationStage = 'writing' | 'extracting' | 'repairing';

export interface StreamEvent {
  cursor: number;
  campaign_id: string;
  branch_id: string;
  turn_id: string | null;
  event_type:
    | 'turn_phase_changed'
    | 'turn_committed'
    | 'decision_locked'
    | 'branch_activated'
    | 'generation_stopped'
    | 'cg_exposed';
  phase?: TurnPhase | null;
  stage?: GenerationStage;
  snapshot?: PlayerSnapshot;
  blocks?: StoryBlock[];
  cues?: PresentationCue[];
}

export interface CampaignSummary {
  campaign_id: string;
  title: string;
  branch_label: string;
  scene: SceneMeta;
  updated_at: string;
  checkpoint_tag?: 'S01' | 'S02' | 'S03' | null;
}

export type WriterCheckpointId =
  | 'W01_FIRST_NIGHT'
  | 'W02_POX_TEMPLE_DAY11'
  | 'W03_POX_TEMPLE_DAY12_TALK'
  | 'W04_HUODE_OLD_LIN'
  | 'W05_CITY_SHOP_INVESTIGATION'
  | 'W06_DAY15_BANQUET'
  | 'W07_COURTYARD_DAILY'
  | 'W08_COURTYARD_WALL_SACHET'
  | 'W09_INQUIRY_TIGHTENED'
  | 'W10_DEPARTURE_FERRY_FATE'
  | 'W11_RECONCILIATION';

export type WriterRelationshipStage =
  | 'none'
  | 'offered'
  | 'considering'
  | 'agreed'
  | 'permitted'
  | 'completed';

export interface WriterSandboxSpec {
  title?: string;
  month: number;
  day: number;
  time_of_day: string;
  location: string;
  location_label: string;
  visibility: VisibilityMode;
  identity_known: boolean;
  relationships: WriterRelationshipStage;
  milestones: {
    player_first_sleep?: boolean;
    recognized_pianpian?: boolean;
    wall_discovered?: boolean;
    doduo_onset?: boolean;
    courtyard_tightened?: boolean;
    left_estate?: boolean;
  };
  opening_premise: string;
}

export type PromptSegmentKind =
  | 'system_rules'
  | 'manual'
  | 'characters'
  | 'supplement'
  | 'lore_excerpt'
  | 'scene_state'
  | 'history'
  | 'player_input';

export interface PromptSegment {
  id: string;
  kind: PromptSegmentKind;
  label: string;
  role: 'system' | 'user';
  characters: number;
  est_tokens: number;
  text: string;
  truncated: boolean;
}

export interface TurnPromptUsage {
  input_tokens?: number;
  cached_input_tokens?: number;
  output_tokens?: number;
}

export interface TurnRepairAttempt {
  attempt: number;
  stage: 'writing' | 'extracting' | 'validating';
  reason: string;
  correction?: string;
  raw_output?: string;
}

export interface TurnSourceTrace {
  turn_id: string | null;
  branch_id?: string;
  status?: 'generating' | 'completed' | 'failed';
  context_mode?: 'full_document' | 'segmented';
  active_packs?: string[];
  recalled_packs?: string[];
  omitted_packs?: string[];
  static_core_characters?: number;
  created_at?: string;
  model_label?: string;
  sources: Array<{ ref: string; characters: number; truncated: boolean }>;
  history_omitted: number;
  total_characters?: number;
  est_total_tokens?: number;
  usage?: TurnPromptUsage | null;
  segments?: PromptSegment[];
  raw_system?: string;
  raw_user?: string;
  writer_raw_output?: string | null;
  extractor_raw_output?: string | null;
  assistant_blocks?: Array<{ kind: string; text: string; speaker?: string }>;
  repair_attempts?: TurnRepairAttempt[];
  error_message?: string | null;
}

export interface CreateCampaignRequest {
  opening_mode: 'read_intro' | 'skip_intro';
  title?: string;
  dev_checkpoint_id?: 'S01_GATE' | 'S02_PIANPIAN' | 'S03_WALL' | 'S03_UNKNOWN_VOICE';
  writer_checkpoint_id?: WriterCheckpointId;
  custom_sandbox?: WriterSandboxSpec;
}

export interface HistoryPage {
  campaign_id: string;
  branch_id: string;
  blocks: StoryBlock[];
  cues: PresentationCue[];
  next_cursor: string | null;
}

export interface TurnDetail {
  campaign_id: string;
  branch_id: string;
  turn_id: string;
  turn_phase: TurnPhase;
  job_status: JobStatus;
  snapshot?: PlayerSnapshot;
  blocks: StoryBlock[];
  cues: PresentationCue[];
  candidates?: CandidateSummary[];
  error?: RuntimeErrorPayload | null;
}

export interface BranchSummary {
  branch_id: string;
  parent_branch_id: string | null;
  fork_turn_id: string | null;
  label: string;
  state_version: number;
  scene: SceneMeta;
  is_active: boolean;
  updated_at: string;
}

export interface CgExposureReceipt {
  cue_id: string;
  asset_id: string;
  displayed_at: string;
}

export interface ReadingCursor {
  branch_id: string;
  block_id: string;
  offset_ratio: number;
  block_offset?: number;
  updated_at: string;
}

export type ModelProviderKind = 'openai_compatible' | 'gemini' | 'anthropic';

export interface PublicModelConfig {
  provider: ModelProviderKind;
  base_url: string;
  model_id: string;
  extractor_model_id?: string;
  extractor_provider?: ModelProviderKind;
  extractor_base_url?: string;
  has_extractor_api_key?: boolean;
  has_api_key: boolean;
  masked_key_hint: string;
  timeout_seconds: number;
  runtime_mode: 'demo_fixture' | 'local_direct_api';
}

export interface SaveModelConfigInput {
  provider: ModelProviderKind;
  base_url: string;
  model_id: string;
  extractor_model_id?: string | null;
  extractor_provider?: ModelProviderKind | null;
  extractor_base_url?: string | null;
  extractor_api_key?: string;
  clear_extractor_api_key?: boolean;
  api_key?: string;
  clear_api_key?: boolean;
  timeout_seconds: number;
  runtime_mode: 'demo_fixture' | 'local_direct_api';
}

export interface ConnectionTestResult {
  ok: boolean;
  latency_ms?: number;
  message: string;
  detected_model?: string;
}

export interface ModelOption {
  id: string;
  label?: string;
}

export interface ListModelsInput {
  provider: ModelProviderKind;
  base_url: string;
  api_key?: string;
}

export interface ListModelsResult {
  ok: boolean;
  models: ModelOption[];
  message: string;
}

export interface BuiltinModelProfileSummary {
  id: string;
  label: string;
  provider: ModelProviderKind;
  model: string;
  active: boolean;
}

export interface BuiltinModelStatus {
  available: boolean;
  label: string;
  provider: ModelProviderKind | null;
  model: string | null;
  active: boolean;
  active_id: string | null;
  profiles: BuiltinModelProfileSummary[];
  preserved?: boolean;
  source?: 'bundled' | 'preserved' | 'dev' | 'none';
}

export interface ClearPreservedBuiltinResult {
  status: BuiltinModelStatus;
  clearedWriterKey: boolean;
  clearedExtractorKey: boolean;
  keptCurrentConfig: boolean;
  unverifiable: boolean;
  message: string;
}

export interface SaveArchiveBundle {
  format_version: number | string;
  story_version: string;
  exported_at?: string;
  campaign_id?: string;
  checksum?: string;
  checksum_hint?: string;
  includes_api_keys?: false;
  payload: string | Record<string, unknown>;
}

export interface ArchiveOptions {
  passphrase?: string;
}

export interface ImportReport {
  ok: boolean;
  imported_campaign_id?: string;
  message: string;
  warnings: string[];
}

export interface GameRuntimePort {
  readonly adapterName: string;
  readonly isRealEngine: boolean;
  listCampaigns(): Promise<CampaignSummary[]>;
  createCampaign(req: CreateCampaignRequest): Promise<PlayerSnapshot>;
  renameCampaign(campaignId: string, title: string): Promise<CampaignSummary>;
  deleteCampaign(campaignId: string): Promise<{ deleted: boolean }>;
  getPlayerState(campaignId: string, deviceId?: string): Promise<PlayerSnapshot>;
  getHistory(
    campaignId: string,
    branchId: string,
    cursor?: string,
    limit?: number
  ): Promise<HistoryPage>;
  getTurn(campaignId: string, turnId: string): Promise<TurnDetail>;
  listBranches(campaignId: string): Promise<BranchSummary[]>;
  submitCommand(campaignId: string, cmd: PlayerCommand): Promise<CommandResult>;
  subscribeEvents(
    campaignId: string,
    afterCursor: number,
    onEvent: (ev: StreamEvent) => void
  ): () => void;
  recordCgExposure(
    campaignId: string,
    req: CgExposureReceipt
  ): Promise<{ recorded: boolean }>;
  saveReadingCursor(
    campaignId: string,
    deviceId: string,
    cursor: ReadingCursor
  ): Promise<void>;
  exportSaveArchive(campaignId: string, options?: ArchiveOptions): Promise<SaveArchiveBundle>;
  importSaveArchive(bundle: SaveArchiveBundle, options?: ArchiveOptions): Promise<ImportReport>;
  exportNovelMarkdown(campaignId: string, branchId: string): Promise<string>;
  getModelConfig(): Promise<PublicModelConfig>;
  saveModelConfig(config: SaveModelConfigInput): Promise<PublicModelConfig>;
  testModelConnection(override?: SaveModelConfigInput): Promise<ConnectionTestResult>;
  listAvailableModels(input: ListModelsInput): Promise<ListModelsResult>;
  getBuiltinModelStatus(): Promise<BuiltinModelStatus>;
  activateBuiltinModel(profileId?: string): Promise<PublicModelConfig>;
  clearPreservedBuiltinModel?(): Promise<ClearPreservedBuiltinResult>;
}
