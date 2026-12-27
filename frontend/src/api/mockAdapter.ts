import { STORY_VERSION } from '@xueluo/contracts';
import type {
  ActiveStageState,
  BranchSummary,
  BuiltinModelStatus,
  CampaignSummary,
  CandidateSummary,
  CgExposureReceipt,
  CommandResult,
  ConnectionTestResult,
  CreateCampaignRequest,
  GameRuntimePort,
  HistoryPage,
  ImportReport,
  ListModelsInput,
  ListModelsResult,
  PendingDecision,
  PlayerCommand,
  PlayerSnapshot,
  PresentationCue,
  PublicModelConfig,
  ReadingCursor,
  SaveArchiveBundle,
  SaveModelConfigInput,
  SpecialtyKey,
  StoryBlock,
  StreamEvent,
  TurnDetail
} from '../contracts/public';
import {
  FIXED_INTRO_PARAGRAPHS,
  FIXED_INTRO_TITLE,
  S01_EAVESDROP_FAIL_TEXT,
  S01_EAVESDROP_SUCCESS_TEXT,
  S01_OPENING_PARAGRAPHS,
  S01_PAIR_MURMUR_TEXT,
  S02_OPENING_DIALOGUE,
  S02_OPENING_NARRATION,
  S03_KNOWN_VOICE_DIALOGUE,
  S03_KNOWN_VOICE_OPENING,
  S03_UNKNOWN_VOICE_DIALOGUE,
  S03_UNKNOWN_VOICE_OPENING,
  SPECIALTY_LABEL_MAP
} from './mockFixtures';

const MODEL_CONFIG_STORAGE_KEY = 'xueluo_local_model_config_v1';
const SECRET_KEY_STORAGE_KEY = 'xueluo_local_secret_key_v1';

interface BranchRecord {
  meta: BranchSummary;
  blocks: StoryBlock[];
  cues: PresentationCue[];
  snapshot: PlayerSnapshot;
  s01Stage: 'intro' | 'queue' | 'murmur' | 'resolved';
  s02TurnCount: number;
  lockedDecisions: Record<string, PendingDecision>;
  candidatesByTurn: Record<
    string,
    Array<{
      summary: CandidateSummary;
      blocks: StoryBlock[];
      cues: PresentationCue[];
      stagePatch: Partial<ActiveStageState>;
    }>
  >;
}

interface CampaignRecord {
  campaignId: string;
  title: string;
  activeBranchId: string;
  sessionRevision: number;
  seenCgAssetIds: Set<string>;
  branches: Record<string, BranchRecord>;
  operations: Map<string, { fingerprint: string; result: CommandResult }>;
  cursors: Record<string, ReadingCursor>;
  eventCursor: number;
  listeners: Set<(ev: StreamEvent) => void>;
}

export interface FaultInjectionState {
  disconnectNextCommand: boolean;
  lateCancelAfterCommit: boolean;
}

function nowIso(): string {
  return new Date().toISOString();
}

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

function clone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

/**
 * Strictly scripted PUBLIC-ONLY fixture replay adapter implementing GameRuntimePort.
 * Contains ZERO random RNG, ZERO private GM state, and enforces dual-version CAS,
 * operation_id idempotency, locked decision persistence, campaign-level CG exposure,
 * and S04 fault injection hooks.
 */
export class FixtureReplayRuntime implements GameRuntimePort {
  public readonly adapterName = 'demo_fixture_replay_v0.2';
  public readonly isRealEngine = false;

  private campaigns = new Map<string, CampaignRecord>();
  private faults: FaultInjectionState = {
    disconnectNextCommand: false,
    lateCancelAfterCommit: false
  };

  constructor() {
    // Seed S01 default campaign so returning users can either continue or start fresh checkpoints
    void this.createCampaign({ opening_mode: 'skip_intro', dev_checkpoint_id: 'S01_GATE' });
  }

  public getFaultState(): FaultInjectionState {
    return { ...this.faults };
  }

  public setFaultState(patch: Partial<FaultInjectionState>): FaultInjectionState {
    this.faults = { ...this.faults, ...patch };
    return { ...this.faults };
  }

  /**
   * S04 fault test: simulates another tab/device switching branches & bumping session_revision
   * while the current client still holds an older session_revision.
   */
  public simulateExternalBranchSwitch(campaignId: string): { sessionRevision: number; branchId: string } | null {
    const camp = this.campaigns.get(campaignId);
    if (!camp) return null;
    const current = camp.branches[camp.activeBranchId];
    const altBranchId = uid('br_ext');
    camp.sessionRevision += 1;
    const altSnap = clone(current.snapshot);
    altSnap.branch_id = altBranchId;
    altSnap.branch_label = '另一端切入的新支线';
    altSnap.session_revision = camp.sessionRevision;
    altSnap.state_version = current.snapshot.state_version;
    const altMeta: BranchSummary = {
      branch_id: altBranchId,
      parent_branch_id: camp.activeBranchId,
      fork_turn_id: current.snapshot.current_turn_id,
      label: altSnap.branch_label,
      state_version: altSnap.state_version,
      scene: clone(altSnap.scene),
      is_active: true,
      updated_at: nowIso()
    };
    current.meta.is_active = false;
    camp.branches[altBranchId] = {
      meta: altMeta,
      blocks: clone(current.blocks),
      cues: clone(current.cues),
      snapshot: altSnap,
      s01Stage: current.s01Stage,
      s02TurnCount: current.s02TurnCount,
      lockedDecisions: clone(current.lockedDecisions),
      candidatesByTurn: clone(current.candidatesByTurn)
    };
    camp.activeBranchId = altBranchId;
    return { sessionRevision: camp.sessionRevision, branchId: altBranchId };
  }

  async listCampaigns(): Promise<CampaignSummary[]> {
    const list: CampaignSummary[] = [];
    for (const c of this.campaigns.values()) {
      const br = c.branches[c.activeBranchId];
      list.push({
        campaign_id: c.campaignId,
        title: c.title,
        branch_label: br.meta.label,
        scene: clone(br.snapshot.scene),
        updated_at: br.meta.updated_at,
        checkpoint_tag: br.snapshot.checkpoint_tag ?? null
      });
    }
    return list.reverse();
  }

  async createCampaign(req: CreateCampaignRequest): Promise<PlayerSnapshot> {
    const campaignId = uid('cmp');
    const branchId = 'br_main';
    const turnId = 'turn_001';
    const candId = 'cand_001';

    let blocks: StoryBlock[] = [];
    let cues: PresentationCue[] = [];
    let stage: ActiveStageState;
    let scene = {
      lunar_date: '顺治六年二月初十',
      time_of_day: '傍晚',
      location_label: '城南 · 永定门外'
    };
    let title = '顺治六年 · 永定门外';
    let s01Stage: BranchRecord['s01Stage'] = 'queue';
    let checkpointTag: PlayerSnapshot['checkpoint_tag'] = 'S01';
    let pendingQuestion: PlayerSnapshot['pending_question'] = null;
    let responsePoint: PlayerSnapshot['response_point'] = 'free_action';
    let isSynthetic = false;

    if (req.dev_checkpoint_id === 'S02_PIANPIAN') {
      checkpointTag = 'S02';
      title = 'S02 检查点 · 当面与翩翩交谈';
      scene = {
        lunar_date: '顺治六年二月十四',
        time_of_day: '午后',
        location_label: '王府偏院 · 门边小间'
      };
      stage = {
        background_asset_id: 'bg_courtyard_interior_quiet',
        character_asset_id: 'char_pianpian_exp_01',
        character_display_name: '林翩翩',
        visibility_mode: 'face_to_face',
        acoustic_hint: null,
        bgm_asset_id: 'bgm_courtyard_still',
        bgm_title: '雪落无声 · 静院'
      };
      blocks = [
        {
          block_id: 'blk_s02_scene',
          turn_id: turnId,
          candidate_id: candId,
          seq: 1,
          kind: 'scene_break',
          text: '开发检查点 S02 · 当面接触',
          scene_meta: scene
        },
        {
          block_id: 'blk_s02_1',
          turn_id: turnId,
          candidate_id: candId,
          seq: 2,
          kind: 'narration',
          text: S02_OPENING_NARRATION
        },
        {
          block_id: 'blk_s02_2',
          turn_id: turnId,
          candidate_id: candId,
          seq: 3,
          kind: 'dialogue',
          text: S02_OPENING_DIALOGUE,
          speaker: {
            display_name: '林翩翩',
            speaker_id: 'npc_lin_pianpian',
            identity_confirmed: true
          }
        }
      ];
      cues = [
        {
          cue_id: 'cue_s02_bg',
          campaign_id: campaignId,
          branch_id: branchId,
          turn_id: turnId,
          state_version: 1,
          anchor_block_id: 'blk_s02_1',
          channel: 'background',
          action: 'show',
          asset_id: 'bg_courtyard_interior_quiet',
          visibility_mode: 'face_to_face',
          timing: 'on_block_visible',
          once_per_campaign: false
        },
        {
          cue_id: 'cue_s02_char_init',
          campaign_id: campaignId,
          branch_id: branchId,
          turn_id: turnId,
          state_version: 1,
          anchor_block_id: 'blk_s02_2',
          channel: 'character_stage',
          action: 'show',
          asset_id: 'char_pianpian_exp_01',
          visibility_mode: 'face_to_face',
          timing: 'on_block_visible',
          once_per_campaign: false
        }
      ];
      pendingQuestion = {
        question_id: 'q_s02_init',
        turn_id: turnId,
        asker_display_name: '林翩翩',
        identity_confirmed: true,
        summary: '她在等你回答：你寻进来究竟想问什么，又打算拿什么接住离开后的日子？'
      };
      responsePoint = 'npc_question_pending';
    } else if (
      req.dev_checkpoint_id === 'S03_WALL' ||
      req.dev_checkpoint_id === 'S03_UNKNOWN_VOICE'
    ) {
      const unknown = req.dev_checkpoint_id === 'S03_UNKNOWN_VOICE';
      isSynthetic = unknown;
      checkpointTag = 'S03';
      title = unknown ? 'S03 合成对照 · 未知声源边界' : 'S03 检查点 · 隔墙只闻其声';
      scene = {
        lunar_date: '顺治六年二月十四',
        time_of_day: '黄昏',
        location_label: '偏院外廊 · 紧闭的门外'
      };
      stage = {
        background_asset_id: 'bg_courtyard_outer_wall',
        character_asset_id: null,
        character_display_name: null,
        visibility_mode: unknown ? 'unknown_voice' : 'behind_wall',
        acoustic_hint: unknown ? '门内传出未辨身份的女声' : '隔门闻声 · 林翩翩在屋内',
        bgm_asset_id: 'bgm_courtyard_wind',
        bgm_title: '早春微风'
      };
      blocks = [
        {
          block_id: 'blk_s03_scene',
          turn_id: turnId,
          candidate_id: candId,
          seq: 1,
          kind: 'scene_break',
          text: unknown ? 'S03 合成协议对照 · 未知声源' : '开发检查点 S03 · 隔门相谈',
          scene_meta: scene
        },
        {
          block_id: 'blk_s03_1',
          turn_id: turnId,
          candidate_id: candId,
          seq: 2,
          kind: 'narration',
          text: unknown ? S03_UNKNOWN_VOICE_OPENING : S03_KNOWN_VOICE_OPENING
        },
        {
          block_id: 'blk_s03_2',
          turn_id: turnId,
          candidate_id: candId,
          seq: 3,
          kind: 'dialogue',
          text: unknown ? S03_UNKNOWN_VOICE_DIALOGUE : S03_KNOWN_VOICE_DIALOGUE,
          speaker: unknown
            ? { display_name: '门内女子', identity_confirmed: false }
            : {
                display_name: '林翩翩（门内）',
                speaker_id: 'npc_lin_pianpian',
                identity_confirmed: true
              }
        }
      ];
      cues = [
        {
          cue_id: 'cue_s03_bg',
          campaign_id: campaignId,
          branch_id: branchId,
          turn_id: turnId,
          state_version: 1,
          anchor_block_id: 'blk_s03_1',
          channel: 'background',
          action: 'show',
          asset_id: 'bg_courtyard_outer_wall',
          visibility_mode: unknown ? 'unknown_voice' : 'behind_wall',
          timing: 'on_block_visible',
          once_per_campaign: false,
          acoustic_hint: stage.acoustic_hint ?? undefined
        }
      ];
    } else if (req.opening_mode === 'read_intro') {
      s01Stage = 'intro';
      title = '新局 · 开团导语';
      stage = {
        background_asset_id: 'bg_yongding_gate_dusk',
        character_asset_id: null,
        character_display_name: null,
        visibility_mode: 'offstage',
        acoustic_hint: null,
        bgm_asset_id: 'bgm_gate_snow',
        bgm_title: '早春微寒'
      };
      blocks = [
        {
          block_id: 'blk_intro_title',
          turn_id: turnId,
          candidate_id: candId,
          seq: 1,
          kind: 'intro_fixed',
          text: FIXED_INTRO_TITLE
        },
        ...FIXED_INTRO_PARAGRAPHS.map((p, idx) => ({
          block_id: `blk_intro_${idx + 1}`,
          turn_id: turnId,
          candidate_id: candId,
          seq: idx + 2,
          kind: 'intro_fixed' as const,
          text: p
        }))
      ];
      responsePoint = 'continue_allowed';
    } else {
      s01Stage = 'queue';
      stage = {
        background_asset_id: 'bg_yongding_gate_dusk',
        character_asset_id: null,
        character_display_name: null,
        visibility_mode: 'offstage',
        acoustic_hint: null,
        bgm_asset_id: 'bgm_gate_snow',
        bgm_title: '永定门外 · 寒风'
      };
      blocks = [
        {
          block_id: 'blk_s01_scene',
          turn_id: turnId,
          candidate_id: candId,
          seq: 1,
          kind: 'scene_break',
          text: '序幕 · 城南永定门',
          scene_meta: scene
        },
        ...S01_OPENING_PARAGRAPHS.map((p, idx) => ({
          block_id: `blk_s01_open_${idx + 1}`,
          turn_id: turnId,
          candidate_id: candId,
          seq: idx + 2,
          kind: 'narration' as const,
          text: p
        }))
      ];
      cues = [
        {
          cue_id: 'cue_s01_bg',
          campaign_id: campaignId,
          branch_id: branchId,
          turn_id: turnId,
          state_version: 1,
          anchor_block_id: 'blk_s01_open_1',
          channel: 'background',
          action: 'show',
          asset_id: 'bg_yongding_gate_dusk',
          visibility_mode: 'offstage',
          timing: 'on_block_visible',
          once_per_campaign: false
        }
      ];
    }

    const snapshot: PlayerSnapshot = {
      contract_version: '0.2.0',
      story_version: STORY_VERSION,
      campaign_id: campaignId,
      branch_id: branchId,
      branch_label: '主线',
      state_version: 1,
      session_revision: 1,
      current_turn_id: turnId,
      turn_phase: 'committed',
      job_status: 'succeeded',
      response_point: responsePoint,
      scene,
      protagonist_specialty: null,
      needs_specialty_setup: false,
      pending_decision: null,
      pending_question: pendingQuestion,
      active_stage: stage,
      seen_cg_asset_ids: [],
      unlocked_map_asset_ids: [],
      allowed_commands: this.computeAllowedCommands(s01Stage, responsePoint, null, false),
      latest_candidates: [],
      checkpoint_tag: checkpointTag,
      is_synthetic_protocol_fixture: isSynthetic
    };

    const branchRecord: BranchRecord = {
      meta: {
        branch_id: branchId,
        parent_branch_id: null,
        fork_turn_id: null,
        label: '主线',
        state_version: 1,
        scene: clone(scene),
        is_active: true,
        updated_at: nowIso()
      },
      blocks,
      cues,
      snapshot,
      s01Stage,
      s02TurnCount: 0,
      lockedDecisions: {},
      candidatesByTurn: {}
    };

    this.campaigns.set(campaignId, {
      campaignId,
      title,
      activeBranchId: branchId,
      sessionRevision: 1,
      seenCgAssetIds: new Set<string>(),
      branches: { [branchId]: branchRecord },
      operations: new Map(),
      cursors: {},
      eventCursor: 0,
      listeners: new Set()
    });

    return clone(snapshot);
  }

  async renameCampaign(campaignId: string, title: string): Promise<CampaignSummary> {
    const camp = this.requireCampaign(campaignId);
    const clean = title.trim();
    if (!clean) throw new Error('存档名称不能为空');
    camp.title = clean;
    const br = camp.branches[camp.activeBranchId];
    br.meta.updated_at = nowIso();
    return {
      campaign_id: camp.campaignId,
      title: camp.title,
      branch_label: br.meta.label,
      scene: clone(br.snapshot.scene),
      updated_at: br.meta.updated_at,
      checkpoint_tag: br.snapshot.checkpoint_tag ?? null
    };
  }

  async deleteCampaign(campaignId: string): Promise<{ deleted: boolean }> {
    return { deleted: this.campaigns.delete(campaignId) };
  }

  async getPlayerState(campaignId: string): Promise<PlayerSnapshot> {
    const camp = this.requireCampaign(campaignId);
    const br = camp.branches[camp.activeBranchId];
    br.snapshot.seen_cg_asset_ids = Array.from(camp.seenCgAssetIds);
    br.snapshot.session_revision = camp.sessionRevision;
    return clone(br.snapshot);
  }

  async getHistory(
    campaignId: string,
    branchId: string,
    cursor?: string,
    limit?: number
  ): Promise<HistoryPage> {
    const camp = this.requireCampaign(campaignId);
    const br = camp.branches[branchId] ?? camp.branches[camp.activeBranchId];
    let slice = br.blocks;
    let nextCursor: string | null = null;
    if (cursor !== undefined) {
      const idx = br.blocks.findIndex((b) => b.block_id === cursor);
      if (idx < 0) {
        const err = new Error('History cursor not found') as Error & {
          runtimeError?: {
            error_code: 'STATE_CONFLICT';
            message: string;
            retryable: boolean;
            recovery_action: 'sync_player_state';
          };
        };
        err.runtimeError = {
          error_code: 'STATE_CONFLICT',
          message: '历史段落已变更，请重新同步。',
          retryable: false,
          recovery_action: 'sync_player_state'
        };
        throw err;
      }
      const after = br.blocks.slice(idx + 1);
      if (typeof limit === 'number' && limit > 0 && after.length > limit) {
        slice = after.slice(0, limit);
        nextCursor = slice[slice.length - 1]?.block_id ?? null;
      } else {
        slice = after;
      }
    } else if (typeof limit === 'number' && limit > 0 && br.blocks.length > limit) {
      slice = br.blocks.slice(0, limit);
      nextCursor = slice[slice.length - 1]?.block_id ?? null;
    }
    return {
      campaign_id: campaignId,
      branch_id: br.meta.branch_id,
      blocks: clone(slice),
      cues: clone(br.cues),
      next_cursor: nextCursor
    };
  }

  async getTurn(campaignId: string, turnId: string): Promise<TurnDetail> {
    const camp = this.requireCampaign(campaignId);
    const br = camp.branches[camp.activeBranchId];
    br.snapshot.seen_cg_asset_ids = Array.from(camp.seenCgAssetIds);
    return {
      campaign_id: campaignId,
      branch_id: br.meta.branch_id,
      turn_id: turnId,
      turn_phase: br.snapshot.turn_phase,
      job_status: br.snapshot.job_status,
      snapshot: clone(br.snapshot),
      blocks: clone(br.blocks.filter((b) => b.turn_id === turnId)),
      cues: clone(br.cues.filter((c) => c.turn_id === turnId))
    };
  }

  async listBranches(campaignId: string): Promise<BranchSummary[]> {
    const camp = this.requireCampaign(campaignId);
    return Object.values(camp.branches).map((b) => clone(b.meta));
  }

  async submitCommand(campaignId: string, cmd: PlayerCommand): Promise<CommandResult> {
    const camp = this.requireCampaign(campaignId);
    const fingerprint = JSON.stringify({
      command_type: cmd.command_type,
      branch_id: cmd.branch_id,
      payload: cmd.payload
    });

    // 1. Idempotency check (R19)
    const prior = camp.operations.get(cmd.operation_id);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return {
          ok: false,
          error: {
            error_code: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
            message: '检测到相同操作编号携带了不同指令内容，已拒绝写入。',
            retryable: false,
            recovery_action: 'sync_player_state',
            current_branch_id: camp.activeBranchId,
            current_state_version: camp.branches[camp.activeBranchId].snapshot.state_version,
            current_session_revision: camp.sessionRevision
          }
        };
      }
      return { ...clone(prior.result), idempotent_replay: true };
    }

    // 2. Dual-version CAS check (R20)
    const activeBr = camp.branches[camp.activeBranchId];
    if (
      cmd.expected_session_revision !== camp.sessionRevision ||
      (cmd.command_type !== 'activate_branch' &&
        cmd.command_type !== 'backtrack_to_turn' &&
        (cmd.branch_id !== camp.activeBranchId ||
          cmd.expected_state_version !== activeBr.snapshot.state_version))
    ) {
      return {
        ok: false,
        error: {
          error_code: 'STATE_CONFLICT',
          message: '当前局状态已变更（或已在另一窗口切换分支），草稿已为你保留，请先同步最新局面。',
          retryable: false,
          recovery_action: 'sync_player_state',
          current_branch_id: camp.activeBranchId,
          current_state_version: activeBr.snapshot.state_version,
          current_session_revision: camp.sessionRevision
        }
      };
    }

    // 3. Explicit unsupported G2 commands
    if (
      cmd.command_type === 'fast_forward' ||
      cmd.command_type === 'edit_fact' ||
      cmd.command_type === 'revise_expression'
    ) {
      return {
        ok: false,
        error: {
          error_code: 'UNSUPPORTED_OPERATION',
          message: '该操作属于后续阶段（G2）能力，当前 G1 样片暂未开放，未对本局做任何修改。',
          retryable: false,
          recovery_action: 'none'
        }
      };
    }

    // 4. Optional S04 simulated disconnect BEFORE returning response (yet command is processed cleanly on server/engine!)
    const simulateDisconnect = this.faults.disconnectNextCommand;
    if (simulateDisconnect) {
      this.faults.disconnectNextCommand = false;
    }

    const result = this.executeCommand(camp, activeBr, cmd);
    camp.operations.set(cmd.operation_id, { fingerprint, result: clone(result) });

    if (simulateDisconnect) {
      return {
        ok: false,
        error: {
          error_code: 'MODEL_NETWORK_ERROR',
          message: '【S04 模拟断线】请求已提交但回传中断。点击「恢复同步」将沿用同一操作或权威查询，不重复掷骰或重发。',
          retryable: true,
          recovery_action: 'retry_same_operation',
          current_branch_id: camp.activeBranchId,
          current_state_version: camp.branches[camp.activeBranchId].snapshot.state_version,
          current_session_revision: camp.sessionRevision
        }
      };
    }

    return clone(result);
  }

  subscribeEvents(
    campaignId: string,
    _afterCursor: number,
    onEvent: (ev: StreamEvent) => void
  ): () => void {
    const camp = this.campaigns.get(campaignId);
    if (!camp) return () => undefined;
    camp.listeners.add(onEvent);
    return () => {
      camp.listeners.delete(onEvent);
    };
  }

  async recordCgExposure(
    campaignId: string,
    req: CgExposureReceipt
  ): Promise<{ recorded: boolean }> {
    const camp = this.requireCampaign(campaignId);
    const already = camp.seenCgAssetIds.has(req.asset_id);
    camp.seenCgAssetIds.add(req.asset_id);
    for (const br of Object.values(camp.branches)) {
      br.snapshot.seen_cg_asset_ids = Array.from(camp.seenCgAssetIds);
    }
    return { recorded: !already };
  }

  async saveReadingCursor(
    campaignId: string,
    deviceId: string,
    cursor: ReadingCursor
  ): Promise<void> {
    const camp = this.campaigns.get(campaignId);
    if (!camp) return;
    camp.cursors[`${deviceId}:${cursor.branch_id}`] = clone(cursor);
  }

  async exportSaveArchive(campaignId: string): Promise<SaveArchiveBundle> {
    const camp = this.requireCampaign(campaignId);
    return {
      format_version: '0.2.0',
      story_version: STORY_VERSION,
      exported_at: nowIso(),
      campaign_id: camp.campaignId,
      checksum_hint: `demo-${camp.sessionRevision}-${Object.keys(camp.branches).length}`,
      includes_api_keys: false,
      payload: {
        title: camp.title,
        active_branch_id: camp.activeBranchId,
        session_revision: camp.sessionRevision,
        seen_cg_asset_ids: Array.from(camp.seenCgAssetIds),
        branches: clone(camp.branches)
      }
    };
  }

  async importSaveArchive(bundle: SaveArchiveBundle): Promise<ImportReport> {
    if (
      !bundle ||
      bundle.format_version !== '0.2.0' ||
      !bundle.payload ||
      typeof bundle.payload !== 'object' ||
      !('branches' in bundle.payload)
    ) {
      return {
        ok: false,
        message: '存档包格式不兼容或已损坏，原存档未受任何影响。',
        warnings: ['需要 format_version === 0.2.0 的演示存档包（加密包请切至真实本地引擎导入）']
      };
    }
    const payloadObj = bundle.payload;
    const newId = uid('cmp_imp');
    const branches = clone(payloadObj.branches as Record<string, BranchRecord>);
    for (const br of Object.values(branches)) {
      br.snapshot.campaign_id = newId;
    }
    this.campaigns.set(newId, {
      campaignId: newId,
      title: `${String(payloadObj.title || '导入存档')}（已导入）`,
      activeBranchId: String(payloadObj.active_branch_id || 'br_main'),
      sessionRevision: Number(payloadObj.session_revision || 1),
      seenCgAssetIds: new Set((payloadObj.seen_cg_asset_ids as string[]) || []),
      branches,
      operations: new Map(),
      cursors: {},
      eventCursor: 0,
      listeners: new Set()
    });
    return {
      ok: true,
      imported_campaign_id: newId,
      message: '已以隔离新局方式导入存档，未覆盖原有进度。',
      warnings: []
    };
  }

  async exportNovelMarkdown(campaignId: string, branchId: string): Promise<string> {
    const camp = this.requireCampaign(campaignId);
    const br = camp.branches[branchId] ?? camp.branches[camp.activeBranchId];
    const lines: string[] = [
      `# 哀鸿·雪落无声`,
      '',
      `> 分支：${br.meta.label}｜故事版本：${STORY_VERSION}`,
      ''
    ];
    for (const b of br.blocks) {
      if (b.kind === 'ooc_question' || b.kind === 'ooc_answer' || b.kind === 'system_notice') {
        continue;
      }
      if (b.kind === 'scene_break' && b.scene_meta) {
        lines.push(
          `---`,
          `### ${b.scene_meta.lunar_date} · ${b.scene_meta.time_of_day} · ${b.scene_meta.location_label}`,
          ''
        );
      } else if (b.kind === 'player_action') {
        lines.push(`> **方知宥**：${b.text}`, '');
      } else if (b.kind === 'dialogue' && b.speaker) {
        lines.push(`**${b.speaker.display_name}**：${b.text}`, '');
      } else {
        lines.push(b.text, '');
      }
    }
    return lines.join('\n');
  }

  async getModelConfig(): Promise<PublicModelConfig> {
    const defaults: PublicModelConfig = {
      provider: 'openai_compatible',
      base_url: 'https://api.openai.com/v1',
      model_id: 'gpt-4.1-mini',
      has_api_key: false,
      masked_key_hint: '未配置密钥',
      timeout_seconds: 45,
      runtime_mode: 'demo_fixture'
    };
    try {
      const raw = localStorage.getItem(MODEL_CONFIG_STORAGE_KEY);
      const secret = localStorage.getItem(SECRET_KEY_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<PublicModelConfig>) : {};
      const hasKey = Boolean(secret && secret.trim().length > 0);
      const hint = hasKey && secret ? `${secret.slice(0, 4)}••••${secret.slice(-4)}` : '未配置密钥';
      return {
        ...defaults,
        ...parsed,
        has_api_key: hasKey,
        masked_key_hint: hint
      };
    } catch {
      return defaults;
    }
  }

  async saveModelConfig(input: SaveModelConfigInput): Promise<PublicModelConfig> {
    try {
      if (input.clear_api_key) {
        localStorage.removeItem(SECRET_KEY_STORAGE_KEY);
      } else if (input.api_key && input.api_key.trim().length > 0) {
        localStorage.setItem(SECRET_KEY_STORAGE_KEY, input.api_key.trim());
      }
      const publicOnly = {
        provider: input.provider,
        base_url: input.base_url.trim(),
        model_id: input.model_id.trim(),
        timeout_seconds: input.timeout_seconds,
        runtime_mode: input.runtime_mode
      };
      localStorage.setItem(MODEL_CONFIG_STORAGE_KEY, JSON.stringify(publicOnly));
    } catch {
      // Ignore private browsing quota errors gracefully
    }
    return this.getModelConfig();
  }

  async testModelConnection(override?: SaveModelConfigInput): Promise<ConnectionTestResult> {
    const current = await this.getModelConfig();
    const baseUrl = (override?.base_url ?? current.base_url).trim();
    const modelId = (override?.model_id ?? current.model_id).trim();
    const key = override?.api_key?.trim() || localStorage.getItem(SECRET_KEY_STORAGE_KEY) || '';

    if (!baseUrl || !modelId) {
      return {
        ok: false,
        message: '请先填写完整的接口地址（Base URL）与模型名称。'
      };
    }
    if (!key) {
      return {
        ok: false,
        message: '尚未填写 API Key。当前仍可继续使用「公开夹具回放」体验全部前端交互。'
      };
    }
    if (!/^https?:\/\//i.test(baseUrl)) {
      return {
        ok: false,
        message: '接口地址须以 https:// 或 http:// 开头。'
      };
    }

    // Attempt a lightweight non-destructive models ping when online; explain CORS cleanly if browser blocks it
    const started = performance.now();
    try {
      const target = `${baseUrl.replace(/\/$/, '')}/models`;
      const res = await fetch(target, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` }
      });
      const latency = Math.round(performance.now() - started);
      if (res.ok) {
        return {
          ok: true,
          latency_ms: latency,
          detected_model: modelId,
          message: `连接成功（HTTP ${res.status}，${latency}ms）。接入 Codex 本地引擎后即可直接以此配置驱动主持。`
        };
      }
      return {
        ok: false,
        latency_ms: latency,
        message: `目标接口返回 HTTP ${res.status}，请核对 API Key 或 Base URL。`
      };
    } catch {
      return {
        ok: false,
        message: '浏览器跨域拦截了探测请求，请在桌面客户端或安卓版中测试。'
      };
    }
  }

  async listAvailableModels(input: ListModelsInput): Promise<ListModelsResult> {
    const fallbackByProvider: Record<ListModelsInput['provider'], Array<{ id: string; label?: string }>> = {
      openai_compatible: [
        { id: 'deepseek-chat', label: 'DeepSeek Chat' },
        { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
        { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
        { id: 'gpt-4.1', label: 'GPT-4.1' }
      ],
      gemini: [
        { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
        { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }
      ],
      anthropic: [
        { id: 'claude-sonnet-4-20250514', label: 'Claude Sonnet 4' },
        { id: 'claude-3-7-sonnet-20250219', label: 'Claude 3.7 Sonnet' }
      ]
    };

    const key = input.api_key?.trim() || localStorage.getItem(SECRET_KEY_STORAGE_KEY) || '';
    if (!key) {
      return {
        ok: true,
        models: fallbackByProvider[input.provider],
        message: `离线演示预设（${fallbackByProvider[input.provider].length} 个常用模型）`
      };
    }

    try {
      const target = `${input.base_url.trim().replace(/\/+$/, '')}/models`;
      const res = await fetch(target, {
        headers: { Authorization: `Bearer ${key}` }
      });
      if (!res.ok) {
        return { ok: false, models: [], message: `拉取失败（HTTP ${res.status}）` };
      }
      const data = (await res.json()) as { data?: Array<{ id?: string }> };
      const models = (data.data ?? [])
        .map((m) => ({ id: String(m.id || '').trim() }))
        .filter((m) => Boolean(m.id))
        .sort((a, b) => a.id.localeCompare(b.id));
      return { ok: true, models, message: `已拉取 ${models.length} 个模型` };
    } catch {
      return {
        ok: true,
        models: fallbackByProvider[input.provider],
        message: '浏览器跨域拦截了在线拉取，已列出常用模型供选择。'
      };
    }
  }

  // --- Internal deterministic script execution ---

  private executeCommand(
    camp: CampaignRecord,
    br: BranchRecord,
    cmd: PlayerCommand
  ): CommandResult {
    const turnId = uid('turn');
    const candId = uid('cand');
    const nextSeq = () => br.blocks.length + 1;

    // OOC channel: never advances story time or state_version (R24, R12)
    if (cmd.command_type === 'ooc_question') {
      const qText = String(cmd.payload.text || '').trim();
      const qBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: nextSeq(),
        kind: 'ooc_question',
        text: qText
      };
      const aBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: nextSeq() + 1,
        kind: 'ooc_answer',
        text: '【场外说明】场外问答走独立通道，不推进顺治六年北京的故事时间，也不会把你在这里得到的解释灌入任何在场人物的认知。你可以随时回到正戏继续行动。'
      };
      br.blocks.push(qBlk, aBlk);
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: [qBlk, aBlk],
        approved_cues: []
      };
    }

    // Stop generation race check (R21)
    if (cmd.command_type === 'stop_generation') {
      if (this.faults.lateCancelAfterCommit) {
        this.faults.lateCancelAfterCommit = false;
        const notice: StoryBlock = {
          block_id: uid('blk'),
          turn_id: br.snapshot.current_turn_id,
          candidate_id: candId,
          seq: nextSeq(),
          kind: 'system_notice',
          text: '【取消竞态裁定】上一轮在停止指令到达前已完成正式提交，故保留权威事实，不伪装撤销。如需重选请使用「旧卷 · 回溯」。'
        };
        br.blocks.push(notice);
      }
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      br.snapshot.turn_phase = 'committed';
      br.snapshot.job_status = 'succeeded';
      return { ok: true, snapshot: clone(br.snapshot), appended_blocks: [], approved_cues: [] };
    }

    // Confirm / Skip Intro -> enters 5.1 Yongding Gate
    if (cmd.command_type === 'confirm_intro' || cmd.command_type === 'skip_intro') {
      br.s01Stage = 'queue';
      br.snapshot.state_version += 1;
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      br.snapshot.current_turn_id = turnId;
      br.snapshot.response_point = 'free_action';
      const newBlocks: StoryBlock[] = [
        {
          block_id: uid('blk'),
          turn_id: turnId,
          candidate_id: candId,
          seq: nextSeq(),
          kind: 'scene_break',
          text: '序幕 · 城南永定门',
          scene_meta: clone(br.snapshot.scene)
        },
        ...S01_OPENING_PARAGRAPHS.map((text, idx) => ({
          block_id: uid('blk'),
          turn_id: turnId,
          candidate_id: candId,
          seq: nextSeq() + idx + 1,
          kind: 'narration' as const,
          text
        }))
      ];
      br.blocks.push(...newBlocks);
      br.meta.state_version = br.snapshot.state_version;
      br.meta.updated_at = nowIso();
      br.snapshot.allowed_commands = this.computeAllowedCommands(
        br.s01Stage,
        br.snapshot.response_point,
        br.snapshot.pending_decision,
        false
      );
      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: newBlocks,
        approved_cues: []
      };
    }

    // First-check character specialty setup (§0.3)
    if (cmd.command_type === 'select_specialty') {
      const key = (cmd.payload.specialty_key ?? cmd.payload.specialty) as SpecialtyKey;
      br.snapshot.protagonist_specialty = key;
      br.snapshot.needs_specialty_setup = false;
      br.snapshot.state_version += 1;
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;

      const label = SPECIALTY_LABEL_MAP[key];
      const noticeBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: nextSeq(),
        kind: 'system_notice',
        text: `已记下这四年的本事：${label}（后续凡靠「${label}」行事，判定 +2）。`
      };
      br.blocks.push(noticeBlk);

      // If a pending eavesdrop decision was waiting on specialty, now propose it cleanly
      if (br.snapshot.pending_decision && br.snapshot.pending_decision.status === 'proposed') {
        const isCunning = key === 'cunning';
        br.snapshot.pending_decision.specialty_key = isCunning ? 'cunning' : null;
        br.snapshot.pending_decision.specialty_label = isCunning ? '奸诈' : null;
        br.snapshot.pending_decision.bonus = isCunning ? 2 : 0;
        br.snapshot.turn_phase = 'awaiting_decision_confirmation';
        br.snapshot.response_point = 'decision_confirmation';
      }
      br.meta.state_version = br.snapshot.state_version;
      br.snapshot.allowed_commands = this.computeAllowedCommands(
        br.s01Stage,
        br.snapshot.response_point,
        br.snapshot.pending_decision,
        false
      );
      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: [noticeBlk],
        approved_cues: []
      };
    }

    // Cancel pending decision BEFORE confirm (R07: zero roll recorded)
    if (cmd.command_type === 'cancel_decision') {
      if (br.snapshot.pending_decision && br.snapshot.pending_decision.raw_roll !== null) {
        return {
          ok: false,
          error: {
            error_code: 'DECISION_ALREADY_RESOLVED',
            message: '该次判定骰值已锁定，不能撤回重掷。',
            retryable: false,
            recovery_action: 'sync_player_state'
          }
        };
      }
      br.snapshot.pending_decision = null;
      br.snapshot.needs_specialty_setup = false;
      br.snapshot.turn_phase = 'committed';
      br.snapshot.response_point = 'free_action';
      br.snapshot.state_version += 1;
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      const cancelBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: nextSeq(),
        kind: 'system_notice',
        text: '你收回了刚才的打算，未掷骰，也没有推进时间。可以换个办法继续。'
      };
      br.blocks.push(cancelBlk);
      br.snapshot.allowed_commands = this.computeAllowedCommands(
        br.s01Stage,
        'free_action',
        null,
        false
      );
      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: [cancelBlk],
        approved_cues: []
      };
    }

    // Persist self-roll choice before player reports d20 (R07 / S04)
    if (cmd.command_type === 'choose_player_self_roll') {
      const dec = br.snapshot.pending_decision;
      if (!dec) {
        return {
          ok: false,
          error: {
            error_code: 'DECISION_ALREADY_RESOLVED',
            message: '当前没有待确认的判定。',
            retryable: false,
            recovery_action: 'sync_player_state'
          }
        };
      }
      dec.status = 'awaiting_player_roll';
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: [],
        approved_cues: []
      };
    }

    // Confirm GM roll OR Player self-roll (R05, R06, R07, R08)
    if (
      cmd.command_type === 'confirm_decision_gm_roll' ||
      cmd.command_type === 'submit_player_roll'
    ) {
      const dec = br.snapshot.pending_decision;
      if (!dec) {
        return {
          ok: false,
          error: {
            error_code: 'DECISION_ALREADY_RESOLVED',
            message: '当前没有待确认的判定。',
            retryable: false,
            recovery_action: 'sync_player_state'
          }
        };
      }

      // Reuse already-locked dice if somehow re-triggered (R08)
      let locked = br.lockedDecisions[dec.decision_id];
      if (!locked) {
        const isTutorial = dec.rule_ref === '00§5.1-eavesdrop-tutorial';
        let rawRoll: number;
        let rollSource: PendingDecision['roll_source'];
        let disclosure: string | undefined;

        if (cmd.command_type === 'submit_player_roll') {
          const reported = Number(cmd.payload.raw_roll);
          if (!Number.isInteger(reported) || reported < 1 || reported > 20) {
            return {
              ok: false,
              error: {
                error_code: 'INVALID_PROPOSAL',
                message: '自掷点数必须是 1 至 20 之间的整数。',
                retryable: false,
                recovery_action: 'none'
              }
            };
          }
          rawRoll = reported;
          rollSource = 'player_self_report';
          disclosure = '玩家自报 d20 点数（按原规则纯算术结算，1 与 20 无特殊效果）';
        } else if (isTutorial) {
          // Strict §5.1 tutorial scripted preset (14–18), deterministic in fixture
          rawRoll = 16;
          rollSource = 'tutorial_scripted';
          disclosure = '开场偷听教学代掷示范（依原稿 00§5.1 预设成功，读数 14–18，非普通均匀随机）';
        } else {
          // Synthetic standard check fixture (DC13): deterministic scripted value 11 (11+2=13 pass, 11+0=11 fail)
          rawRoll = 11;
          rollSource = 'standard_random';
          disclosure = '普通判定合成对照夹具（固定演示读数 11，无大成功/大失败，成功不附加失败代价）';
        }

        const total = rawRoll + dec.bonus;
        const succeeded = total >= dec.difficulty_dc;
        locked = {
          ...dec,
          status: 'resolved',
          roll_source: rollSource,
          raw_roll: rawRoll,
          total,
          succeeded,
          source_disclosure: disclosure
        };
        br.lockedDecisions[dec.decision_id] = locked;
      }

      const resultSlip: StoryBlock = {
        block_id: uid('blk'),
        turn_id: dec.turn_id,
        candidate_id: candId,
        seq: nextSeq(),
        kind: 'decision_result',
        text: locked.succeeded
          ? `${locked.action_summary}：掷得 ${locked.raw_roll}${locked.bonus ? ` + ${locked.bonus}` : ''} = ${locked.total}（难度 ${locked.difficulty_dc}），成功。`
          : `${locked.action_summary}：掷得 ${locked.raw_roll}${locked.bonus ? ` + ${locked.bonus}` : ''} = ${locked.total}（难度 ${locked.difficulty_dc}），未过。`,
        decision_snapshot: clone(locked)
      };

      let outcomeText: string;
      if (locked.rule_ref === '00§5.1-eavesdrop-tutorial') {
        outcomeText = locked.succeeded ? S01_EAVESDROP_SUCCESS_TEXT : S01_EAVESDROP_FAIL_TEXT;
        br.s01Stage = 'resolved';
      } else {
        outcomeText = locked.succeeded
          ? '你稳住身形，借着人群掩护把木桌上的名册瞟了个大概，守卫并没留意到你的目光。此次判定已干脆成立，没有任何额外代价。'
          : '刚往前凑了半步，那当差便抬眼扫了过来，你只得不动声色退回队里。前头查验仍在继续。';
      }

      const outcomeBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: dec.turn_id,
        candidate_id: candId,
        seq: nextSeq() + 1,
        kind: 'narration',
        text: outcomeText
      };

      br.blocks.push(resultSlip, outcomeBlk);
      br.snapshot.pending_decision = null;
      br.snapshot.turn_phase = 'committed';
      br.snapshot.response_point = 'free_action';
      br.snapshot.state_version += 1;
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      br.meta.state_version = br.snapshot.state_version;
      br.meta.updated_at = nowIso();
      br.snapshot.allowed_commands = this.computeAllowedCommands(
        br.s01Stage,
        'free_action',
        null,
        false
      );

      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: [resultSlip, outcomeBlk],
        approved_cues: []
      };
    }

    // Continue narration (respects npc_question_pending — never answers for player! R13, R24)
    if (cmd.command_type === 'continue_narration') {
      if (br.snapshot.response_point === 'npc_question_pending') {
        return {
          ok: false,
          error: {
            error_code: 'INVALID_PROPOSAL',
            message: '对方正在等你亲口作答，「继续」不会替方知宥回答或表态。请直接输入你的回应。',
            retryable: false,
            recovery_action: 'none'
          }
        };
      }
      const nextBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: nextSeq(),
        kind: 'narration',
        text:
          br.snapshot.checkpoint_tag === 'S01' && br.s01Stage === 'queue'
            ? S01_PAIR_MURMUR_TEXT
            : '风声略歇，眼前人仍在原处候着你的决定。'
      };
      if (br.snapshot.checkpoint_tag === 'S01' && br.s01Stage === 'queue') {
        br.s01Stage = 'murmur';
      }
      br.blocks.push(nextBlk);
      br.snapshot.state_version += 1;
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      br.meta.state_version = br.snapshot.state_version;
      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: [nextBlk],
        approved_cues: []
      };
    }

    // Regenerate latest turn -> creates a clean alternate candidate without changing locked dice (R10)
    if (cmd.command_type === 'regenerate_latest') {
      const latestTurnId = br.snapshot.current_turn_id;
      const list = br.candidatesByTurn[latestTurnId] ?? [];
      if (list.length === 0) {
        return {
          ok: false,
          error: {
            error_code: 'UNSUPPORTED_OPERATION',
            message: '当前最新轮暂无可重生成的对话候选，请先发出一条互动行动后再试。',
            retryable: false,
            recovery_action: 'none'
          }
        };
      }
      const altCandId = uid('cand');
      const altIndex = list.length + 1;
      const base = list[0];
      const altBlocks = base.blocks.map((b, i) => ({
        ...clone(b),
        block_id: uid('blk'),
        candidate_id: altCandId,
        text:
          b.kind === 'dialogue'
            ? '“……你这话听着倒实在。只是我如今身在王府，一步走错连累的不止我自己。你若当真有安排，便先说清楚今夜之后你在哪儿落脚。”'
            : i === 0
              ? b.text
              : '她垂下眼睫，将团扇往袖口收了半分，话里的防备轻了一丝，却依旧没有松口应承。'
      }));
      const summary: CandidateSummary = {
        candidate_id: altCandId,
        turn_id: latestTurnId,
        label: `候选 ${altIndex}（重生成 · 未采用）`,
        preview_excerpt: altBlocks[altBlocks.length - 1]?.text.slice(0, 42) + '…',
        is_adopted: false,
        created_at: nowIso()
      };
      list.push({
        summary,
        blocks: altBlocks,
        cues: [], // Unadopted candidate never fires critical CG cues! (R10)
        stagePatch: { character_asset_id: 'char_pianpian_exp_11' }
      });
      br.candidatesByTurn[latestTurnId] = list;
      br.snapshot.latest_candidates = list.map((c) => clone(c.summary));
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: [],
        approved_cues: []
      };
    }

    // Adopt candidate (atomic swap of blocks + stage + state!) (R10)
    if (cmd.command_type === 'adopt_candidate') {
      const targetCandId = String(cmd.payload.candidate_id || '');
      const latestTurnId = br.snapshot.current_turn_id;
      const list = br.candidatesByTurn[latestTurnId] ?? [];
      const picked = list.find((c) => c.summary.candidate_id === targetCandId);
      if (!picked) {
        return {
          ok: false,
          error: {
            error_code: 'INVALID_PROPOSAL',
            message: '未找到目标候选版本。',
            retryable: false,
            recovery_action: 'sync_player_state'
          }
        };
      }
      br.blocks = br.blocks.filter((b) => b.turn_id !== latestTurnId);
      br.blocks.push(...clone(picked.blocks));
      for (const item of list) {
        item.summary.is_adopted = item.summary.candidate_id === targetCandId;
        item.summary.label = item.summary.label.replace('（重生成 · 未采用）', '（已采用）');
      }
      br.snapshot.active_stage = { ...br.snapshot.active_stage, ...picked.stagePatch };
      br.snapshot.latest_candidates = list.map((c) => clone(c.summary));
      br.snapshot.state_version += 1;
      camp.sessionRevision += 1;
      br.snapshot.session_revision = camp.sessionRevision;
      br.meta.state_version = br.snapshot.state_version;
      return {
        ok: true,
        snapshot: clone(br.snapshot),
        appended_blocks: [],
        approved_cues: []
      };
    }

    // Backtrack to historical turn -> forks new branch, preserves original branch & campaign-level seen CGs (R11, R18)
    if (cmd.command_type === 'backtrack_to_turn') {
      const targetTurnId = String(cmd.payload.turn_id || '');
      let cutIdx = -1;
      for (let i = br.blocks.length - 1; i >= 0; i -= 1) {
        if (br.blocks[i].turn_id === targetTurnId) {
          cutIdx = i;
          break;
        }
      }
      if (cutIdx < 0) {
        return {
          ok: false,
          error: {
            error_code: 'INVALID_PROPOSAL',
            message: '未在当前分支中找到该历史回合。',
            retryable: false,
            recovery_action: 'sync_player_state'
          }
        };
      }
      const newBranchId = uid('br');
      const count = Object.keys(camp.branches).length + 1;
      camp.sessionRevision += 1;
      br.meta.is_active = false;
      const slicedBlocks = clone(br.blocks.slice(0, cutIdx + 1));
      const newSnap = clone(br.snapshot);
      newSnap.branch_id = newBranchId;
      newSnap.branch_label = `回溯支线 ${count}`;
      newSnap.state_version = br.snapshot.state_version + 1;
      newSnap.session_revision = camp.sessionRevision;
      newSnap.current_turn_id = targetTurnId;
      newSnap.pending_decision = null;
      newSnap.latest_candidates = [];
      // Campaign-scoped CG exposure is intentionally preserved across backtrack!
      newSnap.seen_cg_asset_ids = Array.from(camp.seenCgAssetIds);

      const notice: StoryBlock = {
        block_id: uid('blk'),
        turn_id: uid('turn'),
        candidate_id: uid('cand'),
        seq: slicedBlocks.length + 1,
        kind: 'system_notice',
        text: `已从该节点另开「${newSnap.branch_label}」，原分支完整保留；本局已见画卷记录不因回溯清空。`
      };
      slicedBlocks.push(notice);

      camp.branches[newBranchId] = {
        meta: {
          branch_id: newBranchId,
          parent_branch_id: br.meta.branch_id,
          fork_turn_id: targetTurnId,
          label: newSnap.branch_label,
          state_version: newSnap.state_version,
          scene: clone(newSnap.scene),
          is_active: true,
          updated_at: nowIso()
        },
        blocks: slicedBlocks,
        cues: clone(br.cues),
        snapshot: newSnap,
        s01Stage: 'queue',
        s02TurnCount: 0,
        lockedDecisions: clone(br.lockedDecisions),
        candidatesByTurn: {}
      };
      camp.activeBranchId = newBranchId;
      return {
        ok: true,
        snapshot: clone(newSnap),
        appended_blocks: [notice],
        approved_cues: []
      };
    }

    // Activate existing branch (increments session_revision)
    if (cmd.command_type === 'activate_branch') {
      const targetBranchId = String(cmd.payload.branch_id || '');
      const target = camp.branches[targetBranchId];
      if (!target) {
        return {
          ok: false,
          error: {
            error_code: 'INVALID_PROPOSAL',
            message: '目标分支不存在。',
            retryable: false,
            recovery_action: 'sync_player_state'
          }
        };
      }
      for (const b of Object.values(camp.branches)) {
        b.meta.is_active = b.meta.branch_id === targetBranchId;
      }
      camp.activeBranchId = targetBranchId;
      camp.sessionRevision += 1;
      target.snapshot.session_revision = camp.sessionRevision;
      target.snapshot.seen_cg_asset_ids = Array.from(camp.seenCgAssetIds);
      return {
        ok: true,
        snapshot: clone(target.snapshot),
        appended_blocks: [],
        approved_cues: []
      };
    }

    // Player free action across S01 / S02 / S03
    if (cmd.command_type === 'player_action') {
      return this.handlePlayerAction(camp, br, String(cmd.payload.text || '').trim(), turnId, candId);
    }

    return {
      ok: false,
      error: {
        error_code: 'UNSUPPORTED_OPERATION',
        message: `暂不支持的指令类型：${cmd.command_type}`,
        retryable: false,
        recovery_action: 'none'
      }
    };
  }

  private handlePlayerAction(
    camp: CampaignRecord,
    br: BranchRecord,
    text: string,
    turnId: string,
    candId: string
  ): CommandResult {
    const seqBase = br.blocks.length + 1;
    const playerBlk: StoryBlock = {
      block_id: uid('blk'),
      turn_id: turnId,
      candidate_id: candId,
      seq: seqBase,
      kind: 'player_action',
      text
    };

    const newBlocks: StoryBlock[] = [playerBlk];
    const newCues: PresentationCue[] = [];

    // --- S01: Yongding Gate ---
    if (br.snapshot.checkpoint_tag === 'S01') {
      if (br.s01Stage === 'intro') {
        if (/开始|准备好了|进城|跳过/.test(text)) {
          return this.executeCommand(camp, br, {
            operation_id: uid('op_auto'),
            command_type: 'confirm_intro',
            campaign_id: camp.campaignId,
            branch_id: br.meta.branch_id,
            expected_state_version: br.snapshot.state_version,
            expected_session_revision: camp.sessionRevision,
            payload: {}
          });
        }
        const reply: StoryBlock = {
          block_id: uid('blk'),
          turn_id: turnId,
          candidate_id: candId,
          seq: seqBase + 1,
          kind: 'narration',
          text: '好，有疑问尽可先问。等你准备妥当，回复「开始」或点下方「进入正戏」，我们便步入顺治六年二月初十傍晚的永定门外。'
        };
        newBlocks.push(reply);
      } else if (/对照|普通骰|DC13|13/i.test(text)) {
        const bonus: 0 | 2 = br.snapshot.protagonist_specialty === 'cunning' ? 2 : 0;
        const dec: PendingDecision = {
          decision_id: uid('dec'),
          turn_id: turnId,
          status: 'proposed',
          action_summary: '【合成对照】借人群掩护瞟一眼桌上的查验名册',
          difficulty_dc: 13,
          specialty_key: bonus ? 'cunning' : null,
          specialty_label: bonus ? '奸诈' : null,
          bonus,
          success_stakes: '看清名册上登记的去向，无附加失败代价。',
          failure_stakes: '守卫抬眼察觉，你退回原位，查验继续。',
          allow_gm_roll: true,
          allow_player_self_roll: true,
          rule_ref: 'synthetic-standard-dc13',
          roll_source: null,
          raw_roll: null,
          total: null,
          succeeded: null
        };
        const propBlk: StoryBlock = {
          block_id: uid('blk'),
          turn_id: turnId,
          candidate_id: candId,
          seq: seqBase + 1,
          kind: 'decision_proposal',
          text: '这是一次普通判定对照（难度 13，不走开场教学特例）。确认后再掷骰。',
          decision_snapshot: clone(dec)
        };
        newBlocks.push(propBlk);
        br.snapshot.pending_decision = dec;
        br.snapshot.needs_specialty_setup = br.snapshot.protagonist_specialty === null;
        br.snapshot.turn_phase = br.snapshot.needs_specialty_setup
          ? 'needs_character_setup'
          : 'awaiting_decision_confirmation';
        br.snapshot.response_point = 'decision_confirmation';
      } else if (/偷听|细听|听清|凑近听|前面两人/.test(text)) {
        const isCunning = br.snapshot.protagonist_specialty === 'cunning';
        const dec: PendingDecision = {
          decision_id: uid('dec'),
          turn_id: turnId,
          status: 'proposed',
          action_summary: '借着风声与队伍挪步细听前面二人说话',
          difficulty_dc: 10,
          specialty_key: isCunning ? 'cunning' : null,
          specialty_label: isCunning ? '奸诈' : null,
          bonus: isCunning ? 2 : 0,
          success_stakes: '听清二人压低声音谈论的缘由与旗汉传闻。',
          failure_stakes: '风声盖过后半句，两人收声，你仍在队伍原处继续观望。',
          allow_gm_roll: true,
          allow_player_self_roll: true,
          rule_ref: '00§5.1-eavesdrop-tutorial',
          roll_source: null,
          raw_roll: null,
          total: null,
          succeeded: null
        };
        const propBlk: StoryBlock = {
          block_id: uid('blk'),
          turn_id: turnId,
          candidate_id: candId,
          seq: seqBase + 1,
          kind: 'decision_proposal',
          text: '风声夹着人声容易打断，要真听清这两人究竟在怕什么，需过一次难度 10 的判定（本事选「奸诈」可加 2，其余不加）。这是开场第一次判定示范，你可以请主持代掷示范，也可以自行掷 d20 报点，或直接收回打算换个办法。',
          decision_snapshot: clone(dec)
        };
        newBlocks.push(propBlk);
        br.snapshot.pending_decision = dec;
        br.snapshot.needs_specialty_setup = br.snapshot.protagonist_specialty === null;
        br.snapshot.turn_phase = br.snapshot.needs_specialty_setup
          ? 'needs_character_setup'
          : 'awaiting_decision_confirmation';
        br.snapshot.response_point = 'decision_confirmation';
      } else if (/退队|离开|转身|不排/.test(text)) {
        br.s01Stage = 'resolved';
        newBlocks.push({
          block_id: uid('blk'),
          turn_id: turnId,
          candidate_id: candId,
          seq: seqBase + 1,
          kind: 'narration',
          text: '你没有再往门洞凑，趁着尚未受查，顺着队伍外侧悄悄退了出来。官道西头风寒暮沉，几家城外小客店刚挂出灯笼，远处草棚里隐约有烧水声。你已主动离开长队，前面那两人的私语也彻底落在了身后。眼下打算先寻落脚处，还是另找门路？'
        });
      } else {
        br.s01Stage = 'murmur';
        newBlocks.push({
          block_id: uid('blk'),
          turn_id: turnId,
          candidate_id: candId,
          seq: seqBase + 1,
          kind: 'narration',
          text: S01_PAIR_MURMUR_TEXT
        });
      }
    }

    // --- S02: Face-to-face with Lin Pianpian ---
    else if (br.snapshot.checkpoint_tag === 'S02') {
      br.s02TurnCount += 1;
      let spriteId = 'char_pianpian_exp_08'; // 苦笑
      let narration = '';
      let dialogue = '';
      let triggerCg06 = false;

      if (/帮|出城|马车|接应|安排|带.*走|计划/.test(text)) {
        spriteId = 'char_pianpian_exp_10'; // 担忧
        narration =
          '她听着你把话说得具体了些，握着扇柄的手指松开半寸，却又在木门边停住。她没有立刻答应，只抬眼仔细看了看你领口未退的疲色。';
        dialogue =
          '“你肯替我想到这一层，我领你的情。只是愿意听你细说，不等于我此刻就能随你跨出这道门槛——外头盯得紧，我自己还有未了的牵挂。若真要按你说的法子试，你得先告诉我，你有没有给自己留退路？”';
        triggerCg06 = true;
      } else if (/喜欢|想你|惦记|心意|娶|留下来/.test(text)) {
        spriteId = 'char_pianpian_exp_14'; // 委屈
        narration =
          '话音落在寂静的屋子里，她怔了一瞬，眼睫微微颤了一下，转身靠向半掩的木门，指尖抵在冰凉的门框上，一时没有避开你的目光。';
        dialogue =
          '“……四年了，方知宥。如今说这些话，你是真记得从前，还是只觉得眼前的我太可怜？我还没拿定主意要不要跟你走——你先别催我。”';
        triggerCg06 = true;
      } else if (/想做什么|打算|怎么想/.test(text)) {
        spriteId = 'char_pianpian_exp_06'; // 疲惫
        narration =
          '她轻叹了一口气，目光越过屏风落在灰白的窗纸上，语气比方才缓了几分，却带着压不住的疲惫。';
        dialogue =
          '“眼下能做什么呢？先把今明两日稳过去，别让人觉出你来过偏院。至于走不走……我还得再想想。方知宥，你现在身子才刚缓过一点，你实话告诉我，你究竟还能在京城待几天？”';
      } else {
        spriteId = 'char_pianpian_exp_07'; // 莞尔一笑
        narration =
          '她闻言唇角极轻地动了一下，像是苦极了反而浮起一点极淡的笑意，很快又收了回去，目光依旧落回你身上。';
        dialogue =
          '“你这脾气，隔了四年倒一点没改。只是眼下不是叙旧的地方，外头随时会有脚步声。你先说吧，你接下来打算怎么走？”';
      }

      const narrBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: seqBase + 1,
        kind: 'narration',
        text: narration
      };
      const dlgBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: seqBase + 2,
        kind: 'dialogue',
        text: dialogue,
        speaker: {
          display_name: '林翩翩',
          speaker_id: 'npc_lin_pianpian',
          identity_confirmed: true
        }
      };
      newBlocks.push(narrBlk, dlgBlk);

      const stageCue: PresentationCue = {
        cue_id: uid('cue'),
        campaign_id: camp.campaignId,
        branch_id: br.meta.branch_id,
        turn_id: turnId,
        state_version: br.snapshot.state_version + 1,
        anchor_block_id: dlgBlk.block_id,
        channel: 'character_stage',
        action: 'update',
        asset_id: spriteId,
        visibility_mode: 'face_to_face',
        timing: 'on_block_visible',
        once_per_campaign: false
      };
      newCues.push(stageCue);
      br.snapshot.active_stage.character_asset_id = spriteId;
      br.snapshot.active_stage.visibility_mode = 'face_to_face';

      if (triggerCg06 && !camp.seenCgAssetIds.has('cg_06')) {
        newCues.push({
          cue_id: uid('cue_cg'),
          campaign_id: camp.campaignId,
          branch_id: br.meta.branch_id,
          turn_id: turnId,
          state_version: br.snapshot.state_version + 1,
          anchor_block_id: dlgBlk.block_id,
          channel: 'cg',
          action: 'show',
          asset_id: 'cg_06',
          visibility_mode: 'face_to_face',
          timing: 'on_turn_end',
          once_per_campaign: true,
          media_meta: {
            width: 1024,
            height: 1536,
            orientation: 'portrait',
            label_hidden: true
          }
        });
      }

      br.snapshot.pending_question = {
        question_id: uid('q'),
        turn_id: turnId,
        asker_display_name: '林翩翩',
        identity_confirmed: true,
        summary: '林翩翩在等你正面回应，尚未替你作出决定。'
      };
      br.snapshot.response_point = 'npc_question_pending';

      // Save candidate #1 so user can test Regenerate & Candidate Switch (R10)
      br.candidatesByTurn[turnId] = [
        {
          summary: {
            candidate_id: candId,
            turn_id: turnId,
            label: '候选 1（当前采用）',
            preview_excerpt: dialogue.slice(0, 40) + '…',
            is_adopted: true,
            created_at: nowIso()
          },
          blocks: clone(newBlocks),
          cues: clone(newCues),
          stagePatch: { character_asset_id: spriteId }
        }
      ];
      br.snapshot.latest_candidates = [clone(br.candidatesByTurn[turnId][0].summary)];
    }

    // --- S03: Behind wall / unknown voice / mention Jiangnan without scene switch ---
    else {
      const unknown = br.snapshot.active_stage.visibility_mode === 'unknown_voice';
      const mentionsJiangnan = /江南|扬州|出城|离开/.test(text);
      const narrBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: seqBase + 1,
        kind: 'narration',
        text: mentionsJiangnan
          ? '门内静了片刻，依旧只有木门阻隔在你们之间。提及江南的念头只停留在话音里，人仍立在顺治六年早春的北京偏院外廊，周围景致与天色未曾改变。'
          : '隔着紧闭的门扉，屋里脚步轻轻挪了半步，依旧看不见半点面容，只有克制的声音透过木板传来。'
      };
      const dlgBlk: StoryBlock = {
        block_id: uid('blk'),
        turn_id: turnId,
        candidate_id: candId,
        seq: seqBase + 2,
        kind: 'dialogue',
        text: unknown
          ? '“无论你是谁，此刻都不宜在廊下久留。若真有要事，换个稳妥的时辰再说吧。”'
          : mentionsJiangnan
            ? '“江南自然好……只是如今隔着这扇门，说再远也是空话。你先顾好眼前的路，莫让巡夜的人撞见。”'
            : '“你的话我听见了。门外风大，你先退到廊角避避，别久站在灯影底下。”',
        speaker: unknown
          ? { display_name: '门内女子', identity_confirmed: false }
          : {
              display_name: '林翩翩（门内）',
              speaker_id: 'npc_lin_pianpian',
              identity_confirmed: true
            }
      };
      newBlocks.push(narrBlk, dlgBlk);
      // STRICT S03 INVARIANT: NEVER emit character_stage sprite, NEVER switch bg to Jiangnan, NEVER fire CG06/CG07!
      br.snapshot.active_stage.character_asset_id = null;
      br.snapshot.active_stage.background_asset_id = 'bg_courtyard_outer_wall';
      br.snapshot.response_point = 'free_action';
    }

    br.blocks.push(...newBlocks);
    br.cues.push(...newCues);
    br.snapshot.current_turn_id = turnId;
    br.snapshot.state_version += 1;
    camp.sessionRevision += 1;
    br.snapshot.session_revision = camp.sessionRevision;
    br.snapshot.seen_cg_asset_ids = Array.from(camp.seenCgAssetIds);
    br.meta.state_version = br.snapshot.state_version;
    br.meta.updated_at = nowIso();
    br.snapshot.allowed_commands = this.computeAllowedCommands(
      br.s01Stage,
      br.snapshot.response_point,
      br.snapshot.pending_decision,
      br.snapshot.needs_specialty_setup
    );

    return {
      ok: true,
      snapshot: clone(br.snapshot),
      appended_blocks: newBlocks,
      approved_cues: newCues
    };
  }

  async getBuiltinModelStatus(): Promise<BuiltinModelStatus> {
    return {
      available: false,
      label: '',
      provider: null,
      model: null,
      active: false,
      active_id: null,
      profiles: []
    };
  }

  async activateBuiltinModel(_profileId?: string): Promise<PublicModelConfig> {
    return this.getModelConfig();
  }

  private computeAllowedCommands(
    s01Stage: BranchRecord['s01Stage'],
    responsePoint: PlayerSnapshot['response_point'],
    pendingDecision: PendingDecision | null,
    needsSetup: boolean
  ): PlayerSnapshot['allowed_commands'] {
    if (s01Stage === 'intro') {
      return ['confirm_intro', 'skip_intro', 'player_action', 'ooc_question'];
    }
    if (needsSetup) {
      return ['select_specialty', 'cancel_decision', 'ooc_question'];
    }
    if (pendingDecision) {
      return ['confirm_decision_gm_roll', 'submit_player_roll', 'cancel_decision', 'ooc_question'];
    }
    const base: PlayerSnapshot['allowed_commands'] = [
      'player_action',
      'ooc_question',
      'regenerate_latest',
      'adopt_candidate',
      'backtrack_to_turn',
      'activate_branch'
    ];
    if (responsePoint !== 'npc_question_pending') {
      base.push('continue_narration');
    }
    return base;
  }

  private requireCampaign(id: string): CampaignRecord {
    const camp = this.campaigns.get(id);
    if (!camp) throw new Error(`Campaign not found: ${id}`);
    return camp;
  }
}
