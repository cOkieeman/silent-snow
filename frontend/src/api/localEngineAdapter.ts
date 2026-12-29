import { Capacitor } from '@capacitor/core';
import type {
  ActiveStageState,
  ArchiveOptions,
  BranchSummary,
  BuiltinModelStatus,
  CampaignSummary,
  CandidateSummary,
  CgExposureReceipt,
  ClearPreservedBuiltinResult,
  CommandResult,
  ConnectionTestResult,
  CreateCampaignRequest,
  GameRuntimePort,
  HistoryPage,
  ImportReport,
  ListModelsInput,
  ListModelsResult,
  PendingDecision,
  PendingFate,
  EndingState,
  PlayerCommand,
  PlayerMapAssetId,
  PlayerSnapshot,
  PresentationCue,
  PublicModelConfig,
  ReadingCursor,
  RuntimeErrorPayload,
  SaveArchiveBundle,
  SaveModelConfigInput,
  SpecialtyKey,
  StoryBlock,
  StreamEvent,
  TurnDetail,
  VisibilityMode
} from '../contracts/public';
import {
  activateMobileBuiltinModel,
  clearMobilePreservedBuiltinModel,
  getMobileBuiltinModelStatus,
  getOrCreateMobileEngineRuntime,
  isCapacitorNativeHostReady,
  listAvailableModelsOnMobile
} from '../platform/capacitorNativeHost';
import { getDesktopBridge } from '../platform/desktopWindow';
import { SPECIALTY_LABEL_MAP } from './mockFixtures';

// --- Wire DTO shapes matching Codex's frozen @xueluo/contracts v0.2.0 ---
interface CodexRuntimeError {
  code: RuntimeErrorPayload['error_code'];
  retryable: boolean;
  message: string;
  recovery: 'get_player_state' | 'get_turn' | 'model_config' | 'none';
  state_version?: number;
  session_revision?: number;
}

interface CodexPendingDecision {
  decision_id: string;
  turn_id: string;
  status: PendingDecision['status'];
  action_summary: string;
  difficulty_dc: number;
  specialty_key: SpecialtyKey | null;
  bonus: 0 | 2;
  success_stakes: string;
  failure_stakes: string;
  allow_gm_roll: boolean;
  allow_player_self_roll: boolean;
  rule_ref: string;
  roll_source: PendingDecision['roll_source'];
  raw_roll: number | null;
  total: number | null;
  succeeded: boolean | null;
  source_disclosure?: string;
}

type CodexResponsePoint =
  | { type: 'free_action' }
  | { type: 'npc_question_pending'; question: string; asker_display_name?: string }
  | { type: 'decision_confirmation'; decision_id: string }
  | { type: 'continue_allowed' }
  | { type: 'ended_or_epilogue' };

interface CodexPlayerSnapshot {
  campaign_id: string;
  title: string;
  story_version: string;
  active_branch_id: string;
  session_revision: number;
  branch_id: string;
  state_version: number;
  turn_id: string | null;
  turn_phase: PlayerSnapshot['turn_phase'] | null;
  response_point: CodexResponsePoint;
  scene_meta: PlayerSnapshot['scene'];
  intro_pending: boolean;
  specialty: SpecialtyKey | null;
  pending_decision: CodexPendingDecision | null;
  pending_fate?: PendingFate;
  suggested_actions?: string[];
  ending?: EndingState;
  allowed_commands: PlayerSnapshot['allowed_commands'];
  latest_blocks: StoryBlock[];
  cues: PresentationCue[];
  stage: {
    background_asset_id: string | null;
    character_asset_id: string | null;
    visibility_mode: VisibilityMode;
  };
  seen_cg_asset_ids: string[];
  unlocked_map_asset_ids?: PlayerMapAssetId[];
  event_cursor: number;
  reading_cursor?: { branch_id: string; block_id: string; block_offset?: number };
}

interface CodexCampaignSummary {
  campaign_id: string;
  title: string;
  story_version: string;
  active_branch_id: string;
  session_revision: number;
  updated_at?: string;
}

interface CodexBranchSummary {
  branch_id: string;
  label: string;
  parent_branch_id: string | null;
  fork_turn_id: string | null;
  head_turn_id: string | null;
  state_version: number;
  active: boolean;
}

interface CodexTurnDetail {
  campaign_id: string;
  branch_id: string;
  turn_id: string;
  phase: PlayerSnapshot['turn_phase'];
  job_status: PlayerSnapshot['job_status'] | null;
  decision: CodexPendingDecision | null;
  candidates: Array<{
    candidate_id: string;
    adopted: boolean;
    blocks: StoryBlock[];
  }>;
  response_point: CodexResponsePoint;
  error: CodexRuntimeError | null;
}

interface CodexStreamEvent {
  cursor: number;
  campaign_id: string;
  branch_id: string;
  turn_id: string | null;
  state_version: number;
  session_revision: number;
  type: 'turn_status' | 'turn_committed' | 'branch_changed' | 'cg_exposed';
  phase: PlayerSnapshot['turn_phase'] | null;
  stage?: 'writing' | 'extracting' | 'repairing';
}

interface RpcResponse<T> {
  ok: boolean;
  data?: T;
  error?: CodexRuntimeError;
}

function mapError(err?: CodexRuntimeError | null): RuntimeErrorPayload {
  if (!err) {
    return {
      error_code: 'STORAGE_ERROR',
      message: '本地引擎返回了未知错误。',
      retryable: true,
      recovery_action: 'sync_player_state'
    };
  }
  const recoveryMap: Record<CodexRuntimeError['recovery'], RuntimeErrorPayload['recovery_action']> =
    {
      get_player_state: 'sync_player_state',
      get_turn: 'retry_same_operation',
      model_config: 'configure_model',
      none: 'none'
    };
  return {
    error_code: err.code,
    message: err.message,
    retryable: err.retryable,
    recovery_action: recoveryMap[err.recovery],
    current_state_version: err.state_version,
    current_session_revision: err.session_revision
  };
}

function mapDecision(d: CodexPendingDecision | null): PendingDecision | null {
  if (!d) return null;
  return {
    ...d,
    specialty_label: d.specialty_key ? SPECIALTY_LABEL_MAP[d.specialty_key] : null
  };
}

function mapStoryBlock(block: StoryBlock): StoryBlock {
  if (!block.decision_snapshot) return block;
  const raw = block.decision_snapshot as unknown as CodexPendingDecision;
  return {
    ...block,
    decision_snapshot: mapDecision(raw) ?? undefined
  };
}

function deriveAcousticHint(vis: VisibilityMode): string | null {
  if (vis === 'behind_wall') return '隔门闻声 · 门扉紧闭';
  if (vis === 'unknown_voice') return '门内传出未辨身份之声';
  return null;
}

function deriveCheckpointTag(snap: CodexPlayerSnapshot): 'S01' | 'S02' | 'S03' | null {
  if (snap.stage.visibility_mode === 'face_to_face') return 'S02';
  if (snap.stage.visibility_mode === 'behind_wall' || snap.stage.visibility_mode === 'unknown_voice') {
    return 'S03';
  }
  return 'S01';
}

function resolvePendingQuestionAsker(snap: CodexPlayerSnapshot): {
  displayName: string;
  identityConfirmed: boolean;
} {
  if (snap.response_point.type === 'npc_question_pending') {
    const explicit = snap.response_point.asker_display_name?.trim();
    if (explicit) {
      return {
        displayName: explicit,
        identityConfirmed: explicit !== '未知声源'
      };
    }
  }

  // Prefer the actual speaker of the latest dialogue block so guards/innkeepers/unconfirmed
  // voices never get mislabelled or prematurely spoiled as 「林翩翩」.
  for (let i = snap.latest_blocks.length - 1; i >= 0; i -= 1) {
    const block = snap.latest_blocks[i];
    if (block.kind !== 'dialogue') continue;
    if (block.speaker) {
      if (!block.speaker.identity_confirmed) {
        return {
          displayName: block.speaker.display_name || '未知声源',
          identityConfirmed: false
        };
      }
      return {
        displayName: block.speaker.display_name || '在场之人',
        identityConfirmed: true
      };
    }
    // Engine omits speaker on non-enumerated NPCs (caretaker, innkeeper, driver, steward, etc.)
    return { displayName: '在场之人', identityConfirmed: true };
  }

  if (snap.stage.visibility_mode === 'unknown_voice') {
    return { displayName: '未知声源', identityConfirmed: false };
  }
  if (
    (snap.stage.visibility_mode === 'face_to_face' && snap.stage.character_asset_id) ||
    snap.stage.visibility_mode === 'behind_wall'
  ) {
    return { displayName: '林翩翩', identityConfirmed: true };
  }
  return { displayName: '在场之人', identityConfirmed: true };
}

function mapSnapshot(
  snap: CodexPlayerSnapshot,
  branchLabel = '主线',
  candidates: CandidateSummary[] = []
): PlayerSnapshot {
  const stage: ActiveStageState = {
    background_asset_id: snap.stage.background_asset_id,
    character_asset_id:
      snap.stage.visibility_mode === 'face_to_face' ? snap.stage.character_asset_id : null,
    character_display_name:
      snap.stage.visibility_mode === 'face_to_face' && snap.stage.character_asset_id
        ? '林翩翩'
        : null,
    visibility_mode: snap.stage.visibility_mode,
    acoustic_hint: deriveAcousticHint(snap.stage.visibility_mode),
    bgm_asset_id: 'bgm_default',
    bgm_title: null
  };

  const pendingAsker =
    snap.response_point.type === 'npc_question_pending'
      ? resolvePendingQuestionAsker(snap)
      : null;

  const pendingQuestion =
    snap.response_point.type === 'npc_question_pending' && pendingAsker
      ? {
          question_id: `q_${snap.turn_id ?? 'cur'}`,
          turn_id: snap.turn_id ?? 'turn_0',
          asker_display_name: pendingAsker.displayName,
          identity_confirmed: pendingAsker.identityConfirmed,
          summary: snap.response_point.question
        }
      : null;

  return {
    contract_version: '0.2.0',
    story_version: snap.story_version,
    campaign_id: snap.campaign_id,
    branch_id: snap.branch_id,
    branch_label: branchLabel,
    state_version: snap.state_version,
    session_revision: snap.session_revision,
    current_turn_id: snap.turn_id ?? 'turn_init',
    turn_phase: snap.turn_phase ?? 'committed',
    job_status:
      snap.turn_phase === 'generating' || snap.turn_phase === 'accepted'
        ? 'running'
        : snap.turn_phase === 'failed'
          ? 'failed'
          : snap.turn_phase === 'stopped'
            ? 'cancelled'
            : 'succeeded',
    response_point: snap.response_point.type,
    intro_pending: snap.intro_pending,
    event_cursor: snap.event_cursor,
    scene: snap.scene_meta,
    protagonist_specialty: snap.specialty,
    needs_specialty_setup: snap.turn_phase === 'needs_character_setup',
    pending_decision: mapDecision(snap.pending_decision),
    pending_fate: snap.pending_fate ?? null,
    ending: snap.ending ?? null,
    pending_question: pendingQuestion,
    active_stage: stage,
    seen_cg_asset_ids: snap.seen_cg_asset_ids,
    unlocked_map_asset_ids: Array.isArray(snap.unlocked_map_asset_ids)
      ? [...snap.unlocked_map_asset_ids]
      : [],
    allowed_commands: snap.allowed_commands,
    latest_candidates: candidates,
    ...(Array.isArray(snap.suggested_actions) ? { suggested_actions: snap.suggested_actions } : {}),
    approved_cues: snap.cues,
    ...(snap.reading_cursor
      ? {
          reading_cursor: {
            branch_id: snap.reading_cursor.branch_id,
            block_id: snap.reading_cursor.block_id,
            offset_ratio: 0,
            block_offset: snap.reading_cursor.block_offset ?? 0,
            updated_at: ''
          }
        }
      : {}),
    checkpoint_tag: deriveCheckpointTag(snap),
    is_synthetic_protocol_fixture: snap.stage.visibility_mode === 'unknown_voice'
  };
}

function mapCandidates(
  turnId: string,
  rows: CodexTurnDetail['candidates'],
  hasResolvedDecision = false
): CandidateSummary[] {
  const isDiceTurn =
    hasResolvedDecision || rows.some((r) => r.blocks.some((b) => b.kind === 'decision_result'));
  // Exclude un-adoptable pre-roll `decision_preview` rows (engine forbids adopting non-result candidates)
  const adoptable = rows.filter((row) => {
    if (row.adopted) return true;
    const hasResult = row.blocks.some((b) => b.kind === 'decision_result');
    const hasProposal = row.blocks.some((b) => b.kind === 'decision_proposal');
    if (isDiceTurn) return hasResult;
    if (hasProposal && !hasResult) return false;
    return true;
  });

  return adoptable.map((row, idx) => ({
    candidate_id: row.candidate_id,
    turn_id: turnId,
    label: row.adopted ? `候选 ${idx + 1}（当前采用）` : `候选 ${idx + 1}`,
    preview_excerpt: (row.blocks.at(-1)?.text ?? '').slice(0, 44) + '…',
    is_adopted: row.adopted,
    created_at: ''
  }));
}

function translateToCodexCommand(cmd: PlayerCommand): Record<string, unknown> {
  const base = {
    operation_id: cmd.operation_id,
    campaign_id: cmd.campaign_id,
    branch_id: cmd.branch_id,
    ...(cmd.turn_id && cmd.turn_id !== 'turn_init' ? { turn_id: cmd.turn_id } : {}),
    expected_state_version: cmd.expected_state_version,
    expected_session_revision: cmd.expected_session_revision,
    command_type: cmd.command_type
  };

  switch (cmd.command_type) {
    case 'confirm_intro':
    case 'skip_intro':
    case 'continue_narration':
      return { ...base, payload: {} };
    case 'select_specialty':
      return {
        ...base,
        payload: {
          specialty_key: cmd.payload.specialty_key ?? cmd.payload.specialty
        }
      };
    case 'player_action':
    case 'ooc_question':
      return { ...base, payload: { text: String(cmd.payload.text ?? '') } };
    case 'confirm_decision_gm_roll':
    case 'choose_player_self_roll':
    case 'cancel_decision':
      return { ...base, payload: { decision_id: String(cmd.payload.decision_id ?? '') } };
    case 'submit_player_roll':
      return {
        ...base,
        payload: {
          decision_id: String(cmd.payload.decision_id ?? ''),
          raw_roll: Number(cmd.payload.raw_roll)
        }
      };
    case 'stop_generation':
    case 'regenerate_latest':
      return {
        ...base,
        payload: { turn_id: String(cmd.payload.turn_id ?? cmd.turn_id ?? '') }
      };
    case 'adopt_candidate':
      return { ...base, payload: { candidate_id: String(cmd.payload.candidate_id ?? '') } };
    case 'backtrack_to_turn':
      return {
        ...base,
        payload: {
          turn_id: String(cmd.payload.turn_id ?? ''),
          ...(cmd.payload.label ? { label: String(cmd.payload.label) } : {})
        }
      };
    case 'activate_branch':
      return { ...base, payload: { branch_id: String(cmd.payload.branch_id ?? '') } };
    case 'fast_forward': {
      const until = typeof cmd.payload.until === 'string' ? cmd.payload.until.trim() : '';
      return {
        ...base,
        payload: {
          minutes: Number(cmd.payload.minutes ?? 60),
          ...(until ? { until } : {})
        }
      };
    }
    case 'edit_fact':
    case 'revise_expression':
      return {
        ...base,
        payload: {
          turn_id: String(cmd.payload.turn_id ?? cmd.turn_id ?? ''),
          ...(cmd.payload.block_id ? { block_id: String(cmd.payload.block_id) } : {}),
          text: String(cmd.payload.text ?? '')
        }
      };
    default:
      return { ...base, payload: cmd.payload };
  }
}

/**
 * Production Local-First Engine Bridge connecting directly to Codex's @xueluo/engine
 * (real disk SQLite + CORS-free native HTTP + read-only story index).
 */
export class LocalEngineBridgeRuntime implements GameRuntimePort {
  public readonly adapterName = 'codex_local_engine_v0.2';
  public readonly isRealEngine = true;
  private readonly branchLabelCache = new Map<string, Map<string, string>>();

  private rememberBranches(campaignId: string, rows: CodexBranchSummary[]): void {
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.branch_id, row.label);
    }
    this.branchLabelCache.set(campaignId, map);
  }

  private getCachedBranchLabel(campaignId: string, branchId: string): string | null {
    return this.branchLabelCache.get(campaignId)?.get(branchId) ?? null;
  }

  private async rpc<T>(method: string, args: unknown[] = []): Promise<T> {
    if (isCapacitorNativeHostReady()) {
      try {
        const rt = await getOrCreateMobileEngineRuntime();
        const fn = rt[method];
        if (typeof fn !== 'function') {
          throw Object.assign(new Error(`当前引擎尚未支持方法：${method}`), {
            runtimeError: {
              error_code: 'UNSUPPORTED_OPERATION',
              message: `当前引擎尚未支持方法：${method}`,
              retryable: false,
              recovery_action: 'none'
            } satisfies RuntimeErrorPayload
          });
        }
        return (await fn(...args)) as T;
      } catch (err) {
        if (err && typeof err === 'object' && 'runtimeError' in err) throw err;
        const detail =
          err && typeof err === 'object' && 'detail' in err
            ? mapError((err as { detail: CodexRuntimeError }).detail)
            : {
                error_code: 'STORAGE_ERROR' as const,
                message: err instanceof Error ? err.message : '移动端本地引擎调用失败',
                retryable: true,
                recovery_action: 'sync_player_state' as const
              };
        const wrapped = new Error(detail.message) as Error & { runtimeError?: RuntimeErrorPayload };
        wrapped.runtimeError = detail;
        throw wrapped;
      }
    }

    const desktop = getDesktopBridge();
    let json: RpcResponse<T>;
    if (desktop) {
      json = (await desktop.rpc(method, args)) as RpcResponse<T>;
    } else {
      const res = await fetch('/_local-engine/rpc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method, args })
      });
      json = (await res.json()) as RpcResponse<T>;
    }
    if (!json.ok) {
      const err = new Error(json.error?.message || '本地引擎请求失败') as Error & {
        runtimeError?: RuntimeErrorPayload;
      };
      err.runtimeError = mapError(json.error);
      throw err;
    }
    return json.data as T;
  }

  private async hydrateSnapshot(
    raw: CodexPlayerSnapshot,
    lightweight = false
  ): Promise<PlayerSnapshot> {
    const cachedLabel = this.getCachedBranchLabel(raw.campaign_id, raw.branch_id);
    let branchLabel = cachedLabel ?? (raw.branch_id === 'branch_main' ? '主线' : raw.branch_id);
    let candidates: CandidateSummary[] = [];

    if (lightweight) {
      return mapSnapshot(raw, branchLabel, candidates);
    }

    const isRunning =
      raw.turn_phase === 'accepted' ||
      raw.turn_phase === 'generating' ||
      raw.turn_phase === 'decision_locked_pending_narration';

    if (!isRunning || !cachedLabel) {
      try {
        const branches = await this.rpc<CodexBranchSummary[]>('listBranches', [raw.campaign_id]);
        this.rememberBranches(raw.campaign_id, branches);
        const match = branches.find((b) => b.branch_id === raw.branch_id);
        if (match) branchLabel = match.label;
      } catch {
        // fallback label
      }
    }

    if (raw.turn_id && !isRunning) {
      try {
        const turn = await this.rpc<CodexTurnDetail>('getTurn', [raw.campaign_id, raw.turn_id]);
        candidates = mapCandidates(
          raw.turn_id,
          turn.candidates,
          Boolean(turn.decision && turn.decision.raw_roll !== null)
        );
      } catch {
        // ignore if turn has no candidates yet
      }
    }
    return mapSnapshot(raw, branchLabel, candidates);
  }

  async listCampaigns(): Promise<CampaignSummary[]> {
    const rows = await this.rpc<CodexCampaignSummary[]>('listCampaigns');
    const results: CampaignSummary[] = [];
    for (const row of rows) {
      try {
        const state = await this.rpc<CodexPlayerSnapshot>('getPlayerState', [row.campaign_id]);
        results.push({
          campaign_id: row.campaign_id,
          title: row.title,
          branch_label: row.active_branch_id === 'branch_main' ? '主线' : row.active_branch_id,
          scene: state.scene_meta,
          updated_at: row.updated_at ?? '',
          checkpoint_tag: deriveCheckpointTag(state)
        });
      } catch {
        results.push({
          campaign_id: row.campaign_id,
          title: row.title,
          branch_label: '主线',
          scene: { lunar_date: '顺治六年', time_of_day: '早春', location_label: '北京' },
          updated_at: row.updated_at ?? '',
          checkpoint_tag: null
        });
      }
    }
    return results;
  }

  async createCampaign(req: CreateCampaignRequest): Promise<PlayerSnapshot> {
    if (req.dev_checkpoint_id === 'S02_PIANPIAN') {
      const snap = await this.rpc<CodexPlayerSnapshot>('createCheckpointCampaign', ['S02']);
      return this.hydrateSnapshot(snap);
    }
    if (req.dev_checkpoint_id === 'S03_WALL') {
      const snap = await this.rpc<CodexPlayerSnapshot>('createCheckpointCampaign', [
        'S03_known_voice'
      ]);
      return this.hydrateSnapshot(snap);
    }
    if (req.dev_checkpoint_id === 'S03_UNKNOWN_VOICE') {
      const snap = await this.rpc<CodexPlayerSnapshot>('createCheckpointCampaign', ['S03']);
      return this.hydrateSnapshot(snap);
    }
    if (req.writer_checkpoint_id) {
      const snap = await this.rpc<CodexPlayerSnapshot>('createCheckpointCampaign', [
        req.writer_checkpoint_id
      ]);
      return this.hydrateSnapshot(snap);
    }
    if (req.custom_sandbox) {
      const snap = await this.rpc<CodexPlayerSnapshot>('createCustomCheckpointCampaign', [
        req.custom_sandbox
      ]);
      return this.hydrateSnapshot(snap);
    }

    let snap = await this.rpc<CodexPlayerSnapshot>('createCampaign', [
      req.title ? { title: req.title } : {}
    ]);

    if (req.opening_mode === 'skip_intro' && snap.intro_pending) {
      const skipRes = await this.rpc<{ ok: boolean; snapshot?: CodexPlayerSnapshot }>(
        'submitCommand',
        [
          snap.campaign_id,
          {
            operation_id: `op_skip_${Date.now().toString(36)}`,
            campaign_id: snap.campaign_id,
            branch_id: snap.branch_id,
            expected_state_version: snap.state_version,
            expected_session_revision: snap.session_revision,
            command_type: 'skip_intro',
            payload: {}
          }
        ]
      );
      if (skipRes.ok && skipRes.snapshot) {
        snap = skipRes.snapshot;
      }
    }
    return this.hydrateSnapshot(snap);
  }

  async renameCampaign(campaignId: string, title: string): Promise<CampaignSummary> {
    const row = await this.rpc<CodexCampaignSummary & { updated_at?: string }>('renameCampaign', [
      campaignId,
      title
    ]);
    return {
      campaign_id: row.campaign_id,
      title: row.title,
      branch_label: row.active_branch_id === 'branch_main' ? '主线' : row.active_branch_id,
      scene: { lunar_date: '顺治六年', time_of_day: '早春', location_label: '北京' },
      updated_at: row.updated_at ?? ''
    };
  }

  async deleteCampaign(campaignId: string): Promise<{ deleted: boolean }> {
    const res = await this.rpc<{ deleted: boolean }>('deleteCampaign', [campaignId]);
    if (res.deleted) {
      this.branchLabelCache.delete(campaignId);
    }
    return res;
  }

  async getPlayerState(campaignId: string, deviceId?: string): Promise<PlayerSnapshot> {
    const raw = await this.rpc<CodexPlayerSnapshot>(
      'getPlayerState',
      deviceId ? [campaignId, deviceId] : [campaignId]
    );
    return this.hydrateSnapshot(raw, !deviceId);
  }

  async getHistory(
    campaignId: string,
    branchId: string,
    startCursor?: string,
    limit = 100
  ): Promise<HistoryPage> {
    const allBlocks: StoryBlock[] = [];
    const seenCursors = new Set<string>();
    const pageSize = Math.max(1, Math.min(200, Math.round(limit) || 100));
    let cursor: string | undefined = startCursor;
    if (cursor) {
      seenCursors.add(cursor);
    }
    for (;;) {
      const page: { blocks: StoryBlock[]; next_cursor: string | null } = await this.rpc(
        'getHistory',
        cursor ? [campaignId, branchId, cursor, pageSize] : [campaignId, branchId]
      );
      allBlocks.push(...page.blocks.map(mapStoryBlock));
      if (!page.next_cursor || seenCursors.has(page.next_cursor)) break;
      seenCursors.add(page.next_cursor);
      cursor = page.next_cursor;
    }
    return {
      campaign_id: campaignId,
      branch_id: branchId,
      blocks: allBlocks,
      cues: [],
      next_cursor: null
    };
  }

  async getTurn(campaignId: string, turnId: string): Promise<TurnDetail> {
    const detail = await this.rpc<CodexTurnDetail>('getTurn', [campaignId, turnId]);
    const adopted = detail.candidates.find((c) => c.adopted) ?? detail.candidates[0];
    return {
      campaign_id: detail.campaign_id,
      branch_id: detail.branch_id,
      turn_id: detail.turn_id,
      turn_phase: detail.phase,
      job_status: detail.job_status ?? 'succeeded',
      blocks: (adopted?.blocks ?? []).map(mapStoryBlock),
      cues: [],
      candidates: mapCandidates(
        detail.turn_id,
        detail.candidates,
        Boolean(detail.decision && detail.decision.raw_roll !== null)
      ),
      error: detail.error ? mapError(detail.error) : null
    };
  }

  async listBranches(campaignId: string): Promise<BranchSummary[]> {
    const rows = await this.rpc<CodexBranchSummary[]>('listBranches', [campaignId]);
    this.rememberBranches(campaignId, rows);
    return rows.map((row) => ({
      branch_id: row.branch_id,
      parent_branch_id: row.parent_branch_id,
      fork_turn_id: row.fork_turn_id,
      label: row.label,
      state_version: row.state_version,
      scene: { lunar_date: '顺治六年', time_of_day: '早春', location_label: row.label },
      is_active: row.active,
      updated_at: ''
    }));
  }

  async submitCommand(campaignId: string, cmd: PlayerCommand): Promise<CommandResult> {
    try {
      const wireCmd = translateToCodexCommand(cmd);
      const res = await this.rpc<
        | {
            ok: true;
            operation_id: string;
            turn_id: string | null;
            status: 'accepted' | 'completed';
            snapshot: CodexPlayerSnapshot;
          }
        | { ok: false; error: CodexRuntimeError }
      >('submitCommand', [campaignId, wireCmd]);

      if (!res.ok) {
        // Forward-compatibility fallback: if user provided a custom fast_forward `until` target
        // against an engine build that hasn't yet added `until` to FastForwardSchema, fall back
        // gracefully to an explicit waiting player_action instead of failing with INVALID_INPUT.
        const customUntil =
          cmd.command_type === 'fast_forward' && typeof cmd.payload.until === 'string'
            ? cmd.payload.until.trim()
            : '';
        if (customUntil && res.error.code === 'INVALID_INPUT') {
          const fallbackWire = translateToCodexCommand({
            ...cmd,
            operation_id: `${cmd.operation_id}_ff`,
            command_type: 'player_action',
            payload: {
              text: `我先按捺等候，一直等到${customUntil}（途中如遇旁人问话或变故便即刻停下）。`
            }
          });
          const fallbackRes = await this.rpc<
            | {
                ok: true;
                operation_id: string;
                turn_id: string | null;
                status: 'accepted' | 'completed';
                snapshot: CodexPlayerSnapshot;
              }
            | { ok: false; error: CodexRuntimeError }
          >('submitCommand', [campaignId, fallbackWire]);
          if (!fallbackRes.ok) {
            return { ok: false, error: mapError(fallbackRes.error) };
          }
          const mappedFallback = await this.hydrateSnapshot(fallbackRes.snapshot);
          return {
            ok: true,
            async_accepted: fallbackRes.status === 'accepted',
            turn_id: fallbackRes.turn_id,
            snapshot: mappedFallback,
            approved_cues: mappedFallback.approved_cues ?? []
          };
        }
        return { ok: false, error: mapError(res.error) };
      }

      const mapped = await this.hydrateSnapshot(res.snapshot);
      return {
        ok: true,
        async_accepted: res.status === 'accepted',
        turn_id: res.turn_id,
        snapshot: mapped,
        approved_cues: mapped.approved_cues ?? []
      };
    } catch (err) {
      const rtErr = (err as { runtimeError?: RuntimeErrorPayload }).runtimeError;
      return {
        ok: false,
        error: rtErr ?? {
          error_code: 'STORAGE_ERROR',
          message: err instanceof Error ? err.message : '指令提交失败',
          retryable: true,
          recovery_action: 'sync_player_state'
        }
      };
    }
  }

  subscribeEvents(
    campaignId: string,
    afterCursor: number,
    onEvent: (ev: StreamEvent) => void
  ): () => void {
    const typeMap: Record<CodexStreamEvent['type'], StreamEvent['event_type']> = {
      turn_status: 'turn_phase_changed',
      turn_committed: 'turn_committed',
      branch_changed: 'branch_activated',
      cg_exposed: 'cg_exposed'
    };
    const emitRaw = (raw: CodexStreamEvent) => {
      onEvent({
        cursor: raw.cursor,
        campaign_id: raw.campaign_id,
        branch_id: raw.branch_id,
        turn_id: raw.turn_id,
        event_type: typeMap[raw.type],
        phase: raw.phase,
        ...(raw.stage ? { stage: raw.stage } : {})
      });
    };

    if (isCapacitorNativeHostReady()) {
      let unsub: (() => void) | null = null;
      let disposed = false;
      void getOrCreateMobileEngineRuntime()
        .then((rt) => {
          if (disposed || typeof rt.subscribeEvents !== 'function') return;
          unsub = (
            rt.subscribeEvents as (
              cid: string,
              cursor: number,
              cb: (ev: CodexStreamEvent) => void
            ) => () => void
          )(campaignId, afterCursor, emitRaw);
        })
        .catch(() => undefined);
      return () => {
        disposed = true;
        unsub?.();
      };
    }

    const desktop = getDesktopBridge();
    if (desktop) {
      return desktop.subscribeEvents(campaignId, afterCursor, (ev) => {
        emitRaw(ev as CodexStreamEvent);
      });
    }

    const url = `/_local-engine/events?campaignId=${encodeURIComponent(campaignId)}&afterCursor=${afterCursor}`;
    const es = new EventSource(url);
    es.onmessage = (msg) => {
      try {
        emitRaw(JSON.parse(msg.data) as CodexStreamEvent);
      } catch {
        // ignore malformed keepalive
      }
    };
    return () => {
      es.close();
    };
  }

  async recordCgExposure(
    campaignId: string,
    req: CgExposureReceipt
  ): Promise<{ recorded: boolean }> {
    return this.rpc<{ recorded: boolean }>('recordCgExposure', [
      campaignId,
      { cue_id: req.cue_id }
    ]);
  }

  async saveReadingCursor(
    campaignId: string,
    deviceId: string,
    cursor: ReadingCursor
  ): Promise<void> {
    try {
      await this.rpc<void>('saveReadingCursor', [
        campaignId,
        deviceId,
        {
          branch_id: cursor.branch_id,
          block_id: cursor.block_id,
          block_offset: cursor.block_offset ?? 0
        }
      ]);
    } catch {
      // Non-blocking UI reading position save
    }
  }

  async exportSaveArchive(
    campaignId: string,
    options?: ArchiveOptions
  ): Promise<SaveArchiveBundle> {
    const args = options?.passphrase
      ? [campaignId, { passphrase: options.passphrase }]
      : [campaignId];
    return this.rpc<SaveArchiveBundle>('exportSaveArchive', args);
  }

  async importSaveArchive(
    bundle: SaveArchiveBundle,
    options?: ArchiveOptions
  ): Promise<ImportReport> {
    const args = options?.passphrase
      ? [bundle, { passphrase: options.passphrase }]
      : [bundle];
    const res = await this.rpc<
      { ok: true; campaign_id: string } | { ok: false; error: CodexRuntimeError }
    >('importSaveArchive', args);
    if (!res.ok) {
      return {
        ok: false,
        message: res.error.message,
        warnings: [res.error.code]
      };
    }
    return {
      ok: true,
      imported_campaign_id: res.campaign_id,
      message: '存档已导入',
      warnings: []
    };
  }

  async exportNovelMarkdown(campaignId: string, branchId: string): Promise<string> {
    return this.rpc<string>('exportNovelMarkdown', [campaignId, branchId]);
  }

  async getModelConfig(): Promise<PublicModelConfig> {
    const cfg = await this.rpc<{
      provider: PublicModelConfig['provider'];
      base_url: string;
      model: string;
      extractor_model?: string;
      extractor_provider?: PublicModelConfig['provider'];
      extractor_base_url?: string;
      has_extractor_api_key?: boolean;
      has_api_key: boolean;
      timeout_seconds?: number;
    }>('getModelConfig');
    return {
      provider: cfg.provider,
      base_url: cfg.base_url,
      model_id: cfg.model,
      extractor_model_id: cfg.extractor_model,
      extractor_provider: cfg.extractor_provider,
      extractor_base_url: cfg.extractor_base_url,
      has_extractor_api_key: cfg.has_extractor_api_key,
      has_api_key: cfg.has_api_key,
      masked_key_hint: cfg.has_api_key ? '已加密存放在本地安全存储' : '未配置密钥',
      timeout_seconds: cfg.timeout_seconds ?? 90,
      runtime_mode: 'local_direct_api'
    };
  }

  async saveModelConfig(input: SaveModelConfigInput): Promise<PublicModelConfig> {
    const safeTimeout = Math.max(15, Math.min(180, Math.round(Number(input.timeout_seconds) || 90)));
    const rawExtractor =
      input.extractor_model_id === undefined
        ? undefined
        : input.extractor_model_id === null || !input.extractor_model_id.trim()
          ? null
          : input.extractor_model_id.trim();
    const rawExtBaseUrl =
      input.extractor_base_url === undefined
        ? undefined
        : input.extractor_base_url === null || !input.extractor_base_url.trim()
          ? null
          : input.extractor_base_url.trim();
    const rawExtProvider =
      rawExtBaseUrl === null
        ? null
        : input.extractor_provider === undefined
          ? undefined
          : input.extractor_provider;
    const wire = {
      provider: input.provider,
      base_url: input.base_url.trim(),
      model: input.model_id.trim(),
      ...(rawExtractor !== undefined ? { extractor_model: rawExtractor } : {}),
      ...(rawExtBaseUrl !== undefined ? { extractor_base_url: rawExtBaseUrl } : {}),
      ...(rawExtProvider !== undefined ? { extractor_provider: rawExtProvider } : {}),
      timeout_seconds: safeTimeout,
      ...(input.clear_api_key
        ? { api_key: null }
        : input.api_key && input.api_key.trim().length > 0
          ? { api_key: input.api_key.trim() }
          : {}),
      ...(input.clear_extractor_api_key || rawExtBaseUrl === null
        ? { extractor_api_key: null }
        : input.extractor_api_key && input.extractor_api_key.trim().length > 0
          ? { extractor_api_key: input.extractor_api_key.trim() }
          : {})
    };
    const saved = await this.rpc<{
      provider: PublicModelConfig['provider'];
      base_url: string;
      model: string;
      extractor_model?: string;
      extractor_provider?: PublicModelConfig['provider'];
      extractor_base_url?: string;
      has_extractor_api_key?: boolean;
      has_api_key: boolean;
      timeout_seconds?: number;
    }>('saveModelConfig', [wire]);
    return {
      provider: saved.provider,
      base_url: saved.base_url,
      model_id: saved.model,
      extractor_model_id: saved.extractor_model,
      extractor_provider: saved.extractor_provider,
      extractor_base_url: saved.extractor_base_url,
      has_extractor_api_key: saved.has_extractor_api_key,
      has_api_key: saved.has_api_key,
      masked_key_hint: saved.has_api_key ? '已加密存放在本地安全存储' : '未配置密钥',
      timeout_seconds: saved.timeout_seconds ?? safeTimeout,
      runtime_mode: 'local_direct_api'
    };
  }

  async testModelConnection(override?: SaveModelConfigInput): Promise<ConnectionTestResult> {
    const started = performance.now();
    const wire = override
      ? {
          provider: override.provider,
          base_url: override.base_url.trim(),
          model: override.model_id.trim(),
          ...(override.extractor_model_id && override.extractor_model_id.trim()
            ? { extractor_model: override.extractor_model_id.trim() }
            : {}),
          ...(override.extractor_base_url && override.extractor_base_url.trim()
            ? {
                extractor_base_url: override.extractor_base_url.trim(),
                ...(override.extractor_provider ? { extractor_provider: override.extractor_provider } : {})
              }
            : {}),
          timeout_seconds: Math.max(
            15,
            Math.min(180, Math.round(Number(override.timeout_seconds) || 90))
          ),
          ...(override.api_key && override.api_key.trim().length > 0
            ? { api_key: override.api_key.trim() }
            : {}),
          ...(override.extractor_api_key && override.extractor_api_key.trim().length > 0
            ? { extractor_api_key: override.extractor_api_key.trim() }
            : {})
        }
      : undefined;
    const res = await this.rpc<{ ok: true } | { ok: false; error: CodexRuntimeError }>(
      'testModelConnection',
      wire ? [wire] : []
    );
    const latency = Math.round(performance.now() - started);
    if (res.ok) {
      return {
        ok: true,
        latency_ms: latency,
        message: `连接成功（${latency}ms）`
      };
    }
    return {
      ok: false,
      latency_ms: latency,
      message: res.error.message
    };
  }

  async listAvailableModels(input: ListModelsInput): Promise<ListModelsResult> {
    const payload = {
      provider: input.provider,
      base_url: input.base_url.trim(),
      ...(input.api_key && input.api_key.trim() ? { api_key: input.api_key.trim() } : {})
    };
    if (isCapacitorNativeHostReady()) {
      return listAvailableModelsOnMobile(payload);
    }
    const desktop = getDesktopBridge();
    if (desktop) {
      return desktop.listModels(payload);
    }
    try {
      const res = await fetch('/_local-engine/list-models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      return (await res.json()) as ListModelsResult;
    } catch {
      return {
        ok: false,
        models: [],
        message: '无法联系本地引擎拉取模型列表。'
      };
    }
  }

  async getBuiltinModelStatus(): Promise<BuiltinModelStatus> {
    const empty: BuiltinModelStatus = {
      available: false,
      label: '',
      provider: null,
      model: null,
      active: false,
      active_id: null,
      profiles: []
    };
    try {
      if (isCapacitorNativeHostReady()) {
        return getMobileBuiltinModelStatus();
      }
      const desktop = getDesktopBridge();
      if (desktop?.getBuiltinModelStatus) {
        const res = await desktop.getBuiltinModelStatus();
        return { ...empty, ...res, profiles: Array.isArray(res?.profiles) ? res.profiles : [] };
      }
      const res = await fetch('/_local-engine/builtin-status', { method: 'GET' });
      if (!res.ok) {
        return empty;
      }
      const parsed = (await res.json()) as Partial<BuiltinModelStatus>;
      return { ...empty, ...parsed, profiles: Array.isArray(parsed?.profiles) ? parsed.profiles : [] };
    } catch {
      return empty;
    }
  }

  async activateBuiltinModel(profileId?: string): Promise<PublicModelConfig> {
    if (isCapacitorNativeHostReady()) {
      const saved = await activateMobileBuiltinModel(profileId);
      return {
        provider: saved.provider,
        base_url: saved.base_url,
        model_id: saved.model,
        extractor_model_id: saved.extractor_model || undefined,
        has_api_key: saved.has_api_key,
        masked_key_hint: '内置体验模型',
        timeout_seconds: saved.timeout_seconds ?? 90,
        runtime_mode: 'local_direct_api'
      };
    }

    const desktop = getDesktopBridge();
    let json: RpcResponse<{
      provider: PublicModelConfig['provider'];
      base_url: string;
      model: string;
      extractor_model?: string;
      has_api_key: boolean;
      timeout_seconds?: number;
    }>;
    if (desktop?.activateBuiltinModel) {
      json = (await desktop.activateBuiltinModel(profileId)) as typeof json;
    } else {
      const res = await fetch('/_local-engine/activate-builtin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(profileId ? { profileId } : {})
      });
      json = (await res.json()) as typeof json;
    }
    if (!json.ok || !json.data) {
      throw new Error(json.error?.message || '启用内置模型失败');
    }
    return {
      provider: json.data.provider,
      base_url: json.data.base_url,
      model_id: json.data.model,
      extractor_model_id: json.data.extractor_model || undefined,
      has_api_key: json.data.has_api_key,
      masked_key_hint: '内置体验模型',
      timeout_seconds: json.data.timeout_seconds ?? 90,
      runtime_mode: 'local_direct_api'
    };
  }

  async clearPreservedBuiltinModel(): Promise<ClearPreservedBuiltinResult> {
    if (isCapacitorNativeHostReady()) {
      return clearMobilePreservedBuiltinModel();
    }
    const desktop = getDesktopBridge();
    if (desktop?.clearPreservedBuiltinModel) {
      const json = (await desktop.clearPreservedBuiltinModel()) as RpcResponse<ClearPreservedBuiltinResult>;
      if (!json.ok || !json.data) {
        throw new Error(json.error?.message || '清除本机保留的内测线路失败');
      }
      return {
        ...json.data,
        status: {
          ...json.data.status,
          profiles: Array.isArray(json.data.status?.profiles) ? json.data.status.profiles : []
        }
      };
    }
    const status = await this.getBuiltinModelStatus();
    return {
      status,
      clearedWriterKey: false,
      clearedExtractorKey: false,
      keptCurrentConfig: false,
      unverifiable: false,
      message: '已清除本机保留的内测线路。'
    };
  }
}

export async function probeLocalEngineHost(): Promise<{
  available: boolean;
  engine?: string;
  sqliteFile?: string;
}> {
  try {
    if (isCapacitorNativeHostReady()) {
      await getOrCreateMobileEngineRuntime();
      const isIos = Capacitor.getPlatform() === 'ios';
      return {
        available: true,
        engine: isIos ? '@xueluo/engine@0.2.0 (iOS WKWebView)' : '@xueluo/engine@0.2.0 (Android WebView)',
        sqliteFile: isIos ? 'iOS 本地 SQLite (xueluo_local)' : 'Android 本地 SQLite (xueluo_local)'
      };
    }
    const desktop = getDesktopBridge();
    if (desktop) {
      const data = await desktop.health();
      return {
        available: Boolean(data.ok),
        engine: data.engine,
        sqliteFile: data.sqlite_file
      };
    }
    const res = await fetch('/_local-engine/health', { method: 'GET' });
    if (!res.ok) return { available: false };
    const data = (await res.json()) as { ok?: boolean; engine?: string; sqlite_file?: string };
    return {
      available: Boolean(data.ok),
      engine: data.engine,
      sqliteFile: data.sqlite_file
    };
  } catch {
    return { available: false };
  }
}
