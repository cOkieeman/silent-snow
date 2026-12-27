import type {
  BranchSummary,
  CampaignSummary,
  CommandType,
  GameRuntimePort,
  PlayerSnapshot,
  PresentationCue,
  RuntimeErrorPayload,
  StoryBlock,
  TurnPhase
} from '../contracts/public';

export type SyncReason = 'poll' | 'sse' | 'command' | 'resume' | 'explicit_sync' | 'load';
export type SyncKind = 'poll' | 'full';
export type SyncHistoryMode = 'light_poll' | 'noop' | 'incremental' | 'full' | 'full_fallback';

export interface SyncRequestOptions {
  kind?: SyncKind;
  reason?: SyncReason;
  surfaceTurnError?: boolean;
  seedExistingCues?: boolean;
  explicitSync?: boolean;
  forceFullHistory?: boolean;
}

export interface SyncApplyPayload {
  snapshot: PlayerSnapshot;
  blocks: StoryBlock[];
  cues: PresentationCue[];
  branches: BranchSummary[] | null;
  campaigns: CampaignSummary[] | null;
  stillRunning: boolean;
  seedExistingCues: boolean;
  explicitSync: boolean;
  surfaceTurnError: boolean;
  turnError: RuntimeErrorPayload | null;
  historyMode: SyncHistoryMode;
  appendedBlocks: number;
  reason: SyncReason;
  elapsedMs: number;
  coalescedCount: number;
  blocksChanged: boolean;
}

export interface SyncTelemetryEvent {
  ok: boolean;
  campaignId: string;
  reason: SyncReason;
  mode: SyncHistoryMode;
  elapsedMs: number;
  coalescedCount: number;
  stateVersion?: number;
  sessionRevision?: number;
  turnPhase?: TurnPhase;
  appendedBlocks?: number;
  totalBlocks?: number;
  errorCode?: string;
}

const RUNNING_PHASES: ReadonlySet<TurnPhase> = new Set([
  'accepted',
  'generating',
  'decision_locked_pending_narration'
]);

const INCREMENTAL_SOURCE_PHASES: ReadonlySet<string> = new Set([
  'pending',
  'accepted',
  'generating'
]);

const OVERWRITE_COMMANDS: ReadonlySet<CommandType> = new Set([
  'confirm_intro',
  'skip_intro',
  'confirm_decision_gm_roll',
  'choose_player_self_roll',
  'submit_player_roll',
  'cancel_decision',
  'stop_generation',
  'regenerate_latest',
  'adopt_candidate',
  'backtrack_to_turn',
  'activate_branch',
  'edit_fact',
  'revise_expression'
]);

const REASON_PRIORITY: Record<SyncReason, number> = {
  poll: 1,
  sse: 2,
  command: 3,
  resume: 4,
  load: 5,
  explicit_sync: 6
};

export function isRunningTurnPhase(phase: TurnPhase | null | undefined): boolean {
  return Boolean(phase && RUNNING_PHASES.has(phase));
}

export function isOverwriteCommand(commandType: CommandType): boolean {
  return OVERWRITE_COMMANDS.has(commandType);
}

export function hasMaterialStateChange(
  prev: PlayerSnapshot | null,
  next: PlayerSnapshot
): boolean {
  if (!prev) return true;
  if (prev.campaign_id !== next.campaign_id) return true;
  if (prev.branch_id !== next.branch_id) return true;
  if (prev.session_revision !== next.session_revision) return true;
  if (prev.state_version !== next.state_version) return true;
  if (prev.current_turn_id !== next.current_turn_id) return true;
  if (prev.turn_phase !== next.turn_phase) return true;
  return false;
}

export function isStaleSnapshot(
  current: PlayerSnapshot | null,
  incoming: PlayerSnapshot
): boolean {
  if (!current) return false;
  if (current.campaign_id !== incoming.campaign_id) return false;
  if (incoming.session_revision < current.session_revision) return true;
  if (incoming.session_revision > current.session_revision) return false;
  if (incoming.branch_id === current.branch_id) {
    if (incoming.state_version < current.state_version) return true;
    if (
      incoming.state_version === current.state_version &&
      isRunningTurnPhase(current.turn_phase) &&
      !isRunningTurnPhase(incoming.turn_phase) &&
      incoming.current_turn_id !== current.current_turn_id
    ) {
      return true;
    }
  }
  return false;
}

export function canAttemptIncrementalHistory(params: {
  prevSnapshot: PlayerSnapshot | null;
  prevBlocks: readonly StoryBlock[];
  nextSnapshot: PlayerSnapshot;
  forceFullHistory: boolean;
  explicitSync: boolean;
  reason: SyncReason;
  isOverwrite?: boolean;
}): boolean {
  const {
    prevSnapshot,
    prevBlocks,
    nextSnapshot,
    forceFullHistory,
    explicitSync,
    reason,
    isOverwrite = false
  } = params;
  if (forceFullHistory || isOverwrite || explicitSync || reason === 'load' || reason === 'resume') {
    return false;
  }
  if (!prevSnapshot || prevBlocks.length === 0) return false;
  if (prevSnapshot.campaign_id !== nextSnapshot.campaign_id) return false;
  if (prevSnapshot.branch_id !== nextSnapshot.branch_id) return false;

  // Real engine increments session_revision on queueJob (+1) and again on JobRunner.finish (+1).
  // Incremental append is only valid for a normal additive commit on the same campaign, branch, and turn:
  // pending/accepted/generating -> committed with exact state_version + 1 and session_revision + 1.
  if (!INCREMENTAL_SOURCE_PHASES.has(prevSnapshot.turn_phase)) return false;
  if (nextSnapshot.turn_phase !== 'committed') return false;
  if (!prevSnapshot.current_turn_id || prevSnapshot.current_turn_id !== nextSnapshot.current_turn_id) {
    return false;
  }
  if (nextSnapshot.state_version !== prevSnapshot.state_version + 1) return false;
  if (nextSnapshot.session_revision !== prevSnapshot.session_revision + 1) return false;

  const lastBlock = prevBlocks[prevBlocks.length - 1];
  if (!lastBlock || typeof lastBlock.block_id !== 'string' || lastBlock.block_id.trim().length === 0) {
    return false;
  }

  // If any existing block belongs to the newly committed turn (e.g. decision preview or rewrite),
  // we cannot safely assume pure append -> fall back to full reread.
  if (prevBlocks.some((b) => b.turn_id === nextSnapshot.current_turn_id)) return false;
  return true;
}

export function mergeIncrementalBlocks(
  prevBlocks: readonly StoryBlock[],
  deltaBlocks: readonly StoryBlock[],
  expectedTurnId?: string
): StoryBlock[] | null {
  if (deltaBlocks.length === 0) return null;
  if (expectedTurnId !== undefined && expectedTurnId.trim().length === 0) return null;

  const seenIds = new Set<string>();
  for (const b of prevBlocks) {
    if (typeof b.block_id !== 'string' || b.block_id.trim().length === 0) {
      return null;
    }
    seenIds.add(b.block_id);
  }

  for (const b of deltaBlocks) {
    if (typeof b.block_id !== 'string' || b.block_id.trim().length === 0) {
      return null;
    }
    if (expectedTurnId !== undefined && b.turn_id !== expectedTurnId) {
      return null;
    }
    if (seenIds.has(b.block_id)) {
      return null;
    }
    seenIds.add(b.block_id);
  }
  return [...prevBlocks, ...deltaBlocks];
}

interface NormalizedSyncRequest {
  campaignId: string;
  epoch: number;
  kind: SyncKind;
  reason: SyncReason;
  surfaceTurnError: boolean;
  seedExistingCues: boolean;
  explicitSync: boolean;
  forceFullHistory: boolean;
  coalescedCount: number;
  resolvers: Array<{
    resolve: (snap: PlayerSnapshot | null) => void;
    reject: (err: unknown) => void;
  }>;
}

export interface SessionSyncCoordinatorDeps {
  getRuntime: () => GameRuntimePort;
  getDeviceId: () => string;
  getCurrentSnapshot: () => PlayerSnapshot | null;
  getCurrentBlocks: () => readonly StoryBlock[];
  getCurrentBranches: () => readonly BranchSummary[];
  getCurrentCampaigns: () => readonly CampaignSummary[];
  shouldFetchTurnError: (snap: PlayerSnapshot, explicitSync: boolean) => boolean;
  isOverwriteTurn?: (snap: PlayerSnapshot) => boolean;
  onApply: (payload: SyncApplyPayload) => void;
  onSyncTelemetry?: (event: SyncTelemetryEvent) => void;
  now?: () => number;
}

interface InFlightSyncRun {
  campaignId: string;
  epoch: number;
  request: NormalizedSyncRequest;
  promise: Promise<PlayerSnapshot | null>;
}

function extractErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'runtimeError' in err) {
    const rt = (err as { runtimeError?: RuntimeErrorPayload }).runtimeError;
    if (rt?.error_code) return rt.error_code;
  }
  return 'SYNC_ERROR';
}

/**
 * Single-flight, coalescing session refresh coordinator.
 *
 * Fixes the P0 infinite-wait bug where a 1.5s interval + SSE reentry kept bumping
 * `refreshSeqRef` and discarding every >1.5s read forever:
 * - At most one sync pass is in flight per session scope.
 * - Notifications arriving mid-flight coalesce into ONE follow-up request with merged flags
 *   and always run at least one follow-up pass once the current pass finishes.
 * - Switching campaigns, branches (via resetScope), or unmounting bumps the scope epoch
 *   so stale in-flight responses/errors are silently discarded.
 * - Timed waiting polls call ONLY lightweight `getPlayerState(campaignId)` (no deviceId,
 *   no getHistory / listBranches / listCampaigns) and upgrade to prose fetch only when
 *   the turn finishes or version/phase/branch changes.
 */
export class SessionSyncCoordinator {
  private readonly deps: SessionSyncCoordinatorDeps;
  private readonly now: () => number;
  private disposed = false;
  private scopeEpoch = 0;
  private activeCampaignId: string | null = null;
  private inFlight: InFlightSyncRun | null = null;
  private pending: NormalizedSyncRequest | null = null;

  constructor(deps: SessionSyncCoordinatorDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => Date.now());
  }

  public getEpoch(): number {
    return this.scopeEpoch;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Advances the scope epoch (e.g. campaign switch, branch switch, runtime switch, delete).
   * Discards any stale in-flight response/error and resolves pending callers for the old scope with null.
   */
  public resetScope(nextCampaignId: string | null): void {
    this.scopeEpoch += 1;
    this.activeCampaignId = nextCampaignId;
    if (this.pending) {
      for (const r of this.pending.resolvers) r.resolve(null);
      this.pending = null;
    }
    this.inFlight = null;
  }

  public dispose(): void {
    this.disposed = true;
    this.resetScope(null);
  }

  /**
   * Restores a disposed coordinator when React StrictMode re-runs effect setup after
   * its simulated cleanup. Bumps `scopeEpoch` so pre-dispose runs remain stale.
   * No-op when already active.
   */
  public activate(nextCampaignId?: string | null): void {
    if (!this.disposed) return;
    this.disposed = false;
    this.scopeEpoch += 1;
    this.activeCampaignId = nextCampaignId ?? null;
    if (this.pending) {
      for (const r of this.pending.resolvers) r.resolve(null);
      this.pending = null;
    }
    this.inFlight = null;
  }

  /**
   * Requests a sync for `campaignId`.
   * Callers that want fire-and-forget background polling can pass `swallowErrors: true` (or use `triggerBackground`).
   */
  public sync(
    campaignId: string,
    options: SyncRequestOptions = {}
  ): Promise<PlayerSnapshot | null> {
    if (this.disposed || !campaignId) {
      return Promise.resolve(null);
    }

    // If targeting a different campaign than the current active scope, treat as a scope switch
    // only on explicit load; stale polls for a previously active campaign are ignored.
    if (
      this.activeCampaignId !== null &&
      this.activeCampaignId !== campaignId &&
      options.reason !== 'load'
    ) {
      return Promise.resolve(null);
    }

    if (options.reason === 'load' && this.activeCampaignId !== campaignId) {
      this.resetScope(campaignId);
    } else if (this.activeCampaignId === null) {
      this.activeCampaignId = campaignId;
    }

    const epoch = this.scopeEpoch;
    const incoming: Omit<NormalizedSyncRequest, 'resolvers' | 'coalescedCount'> = {
      campaignId,
      epoch,
      kind: options.kind ?? 'full',
      reason: options.reason ?? (options.kind === 'poll' ? 'poll' : 'command'),
      surfaceTurnError: Boolean(options.surfaceTurnError),
      seedExistingCues: Boolean(options.seedExistingCues),
      explicitSync: Boolean(options.explicitSync),
      forceFullHistory: Boolean(options.forceFullHistory)
    };

    if (this.inFlight && this.inFlight.epoch === epoch && this.inFlight.campaignId === campaignId) {
      return new Promise<PlayerSnapshot | null>((resolve, reject) => {
        if (!this.pending || this.pending.epoch !== epoch || this.pending.campaignId !== campaignId) {
          this.pending = {
            ...incoming,
            coalescedCount: 1,
            resolvers: [{ resolve, reject }]
          };
        } else {
          this.pending.kind =
            this.pending.kind === 'full' || incoming.kind === 'full' ? 'full' : 'poll';
          this.pending.reason =
            REASON_PRIORITY[incoming.reason] >= REASON_PRIORITY[this.pending.reason]
              ? incoming.reason
              : this.pending.reason;
          this.pending.surfaceTurnError =
            this.pending.surfaceTurnError || incoming.surfaceTurnError;
          this.pending.seedExistingCues =
            this.pending.seedExistingCues || incoming.seedExistingCues;
          this.pending.explicitSync = this.pending.explicitSync || incoming.explicitSync;
          this.pending.forceFullHistory =
            this.pending.forceFullHistory || incoming.forceFullHistory;
          this.pending.coalescedCount += 1;
          this.pending.resolvers.push({ resolve, reject });
        }
      });
    }

    const request: NormalizedSyncRequest = {
      ...incoming,
      coalescedCount: 0,
      resolvers: []
    };
    return this.startRun(request);
  }

  /**
   * Safe fire-and-forget trigger for timers, SSE events, and lifecycle callbacks.
   * Never causes unhandled promise rejections.
   */
  public triggerBackground(campaignId: string, options: SyncRequestOptions = {}): void {
    void this.sync(campaignId, options).catch(() => undefined);
  }

  private isStale(epoch: number, campaignId: string): boolean {
    return this.disposed || this.scopeEpoch !== epoch || this.activeCampaignId !== campaignId;
  }

  private startRun(request: NormalizedSyncRequest): Promise<PlayerSnapshot | null> {
    const runPromise = this.executeSinglePass(request);
    const flight: InFlightSyncRun = {
      campaignId: request.campaignId,
      epoch: request.epoch,
      request,
      promise: runPromise
    };
    this.inFlight = flight;

    return runPromise.then(
      (snap) => {
        this.finishRun(flight, snap, null);
        return snap;
      },
      (err) => {
        this.finishRun(flight, null, err);
        throw err;
      }
    );
  }

  private finishRun(
    completed: InFlightSyncRun,
    result: PlayerSnapshot | null,
    error: unknown
  ): void {
    if (error !== null) {
      for (const r of completed.request.resolvers) r.reject(error);
    } else {
      for (const r of completed.request.resolvers) r.resolve(result);
    }

    // Only the run currently owning `this.inFlight` may clear it and dequeue `this.pending`.
    // A stale run completing after `resetScope()` or `dispose()` must never steal the new scope's pending request.
    if (this.inFlight !== completed) {
      return;
    }

    this.inFlight = null;

    if (
      !this.disposed &&
      this.pending &&
      this.pending.epoch === this.scopeEpoch &&
      this.pending.campaignId === this.activeCampaignId
    ) {
      const next = this.pending;
      this.pending = null;
      void this.startRun(next).catch(() => undefined);
    }
  }

  private async executeSinglePass(req: NormalizedSyncRequest): Promise<PlayerSnapshot | null> {
    const startedAt = this.now();
    const rt = this.deps.getRuntime();
    const { campaignId, epoch } = req;

    try {
      // 1. Lightweight poll path: ONLY getPlayerState(campaignId) without deviceId!
      if (req.kind === 'poll' && !req.explicitSync && !req.forceFullHistory && !req.seedExistingCues) {
        const lightSnap = await rt.getPlayerState(campaignId);
        if (this.isStale(epoch, campaignId)) return null;

        const currentSnap = this.deps.getCurrentSnapshot();
        const currentBlocks = this.deps.getCurrentBlocks();
        if (isStaleSnapshot(currentSnap, lightSnap)) return null;

        const stillRunning = isRunningTurnPhase(lightSnap.turn_phase);
        const changed = hasMaterialStateChange(currentSnap, lightSnap);

        if (!changed && (stillRunning || (currentSnap !== null && currentBlocks.length > 0))) {
          const elapsedMs = Math.max(0, this.now() - startedAt);
          this.deps.onSyncTelemetry?.({
            ok: true,
            campaignId,
            reason: req.reason,
            mode: 'light_poll',
            elapsedMs,
            coalescedCount: req.coalescedCount,
            stateVersion: lightSnap.state_version,
            sessionRevision: lightSnap.session_revision,
            turnPhase: lightSnap.turn_phase
          });
          return lightSnap;
        }

        // Still running, but turn_id/phase changed (e.g. accepted -> generating) without version/branch jump:
        if (
          stillRunning &&
          currentSnap &&
          currentSnap.campaign_id === lightSnap.campaign_id &&
          currentSnap.branch_id === lightSnap.branch_id &&
          currentSnap.session_revision === lightSnap.session_revision &&
          currentSnap.state_version === lightSnap.state_version
        ) {
          const mergedRunningSnap: PlayerSnapshot = {
            ...lightSnap,
            branch_label: currentSnap.branch_label || lightSnap.branch_label,
            latest_candidates: currentSnap.latest_candidates,
            ...(currentSnap.reading_cursor ? { reading_cursor: currentSnap.reading_cursor } : {})
          };
          const elapsedMs = Math.max(0, this.now() - startedAt);
          this.deps.onApply({
            snapshot: mergedRunningSnap,
            blocks: [...currentBlocks],
            cues: mergedRunningSnap.approved_cues ?? [],
            branches: null,
            campaigns: null,
            stillRunning: true,
            seedExistingCues: false,
            explicitSync: false,
            surfaceTurnError: false,
            turnError: null,
            historyMode: 'light_poll',
            appendedBlocks: 0,
            reason: req.reason,
            elapsedMs,
            coalescedCount: req.coalescedCount,
            blocksChanged: false
          });
          this.deps.onSyncTelemetry?.({
            ok: true,
            campaignId,
            reason: req.reason,
            mode: 'light_poll',
            elapsedMs,
            coalescedCount: req.coalescedCount,
            stateVersion: mergedRunningSnap.state_version,
            sessionRevision: mergedRunningSnap.session_revision,
            turnPhase: mergedRunningSnap.turn_phase
          });
          return mergedRunningSnap;
        }
        // Otherwise: turn finished or version/branch/session_revision changed -> upgrade to full prose fetch!
      }

      // 2. Authoritative hydrated state fetch
      const snap = await rt.getPlayerState(campaignId, this.deps.getDeviceId());
      if (this.isStale(epoch, campaignId)) return null;

      const latestPrevSnap = this.deps.getCurrentSnapshot();
      if (!req.explicitSync && req.reason !== 'load' && isStaleSnapshot(latestPrevSnap, snap)) {
        return null;
      }
      const latestPrevBlocks = this.deps.getCurrentBlocks();
      const currentBranches = this.deps.getCurrentBranches();
      const currentCampaigns = this.deps.getCurrentCampaigns();

      const needMeta =
        req.explicitSync ||
        req.reason === 'load' ||
        req.reason === 'resume' ||
        !latestPrevSnap ||
        latestPrevSnap.campaign_id !== snap.campaign_id ||
        latestPrevSnap.branch_id !== snap.branch_id ||
        latestPrevSnap.session_revision !== snap.session_revision ||
        currentBranches.length === 0 ||
        currentCampaigns.length === 0;

      let branches: BranchSummary[] | null = null;
      let campaigns: CampaignSummary[] | null = null;
      if (needMeta) {
        const [brList, campList] = await Promise.all([
          rt.listBranches(campaignId),
          rt.listCampaigns()
        ]);
        if (this.isStale(epoch, campaignId)) return null;
        branches = brList;
        campaigns = campList;
      }

      // 3. History fetch: no-op if unchanged, incremental append on safe additive commit, full reread otherwise
      const unchangedForHistory =
        !req.forceFullHistory &&
        !req.explicitSync &&
        req.reason !== 'load' &&
        req.reason !== 'resume' &&
        latestPrevSnap !== null &&
        latestPrevBlocks.length > 0 &&
        !hasMaterialStateChange(latestPrevSnap, snap);

      let nextBlocks: StoryBlock[];
      let histCues: PresentationCue[] = [];
      let historyMode: SyncHistoryMode;
      let appendedBlocks = 0;
      let blocksChanged = false;

      if (unchangedForHistory) {
        nextBlocks = [...latestPrevBlocks];
        historyMode = 'noop';
      } else if (
        canAttemptIncrementalHistory({
          prevSnapshot: latestPrevSnap,
          prevBlocks: latestPrevBlocks,
          nextSnapshot: snap,
          forceFullHistory: req.forceFullHistory,
          explicitSync: req.explicitSync,
          reason: req.reason,
          isOverwrite: this.deps.isOverwriteTurn?.(snap) ?? false
        })
      ) {
        const lastBlockId = latestPrevBlocks[latestPrevBlocks.length - 1].block_id;
        let merged: StoryBlock[] | null = null;
        try {
          const delta = await rt.getHistory(campaignId, snap.branch_id, lastBlockId);
          if (this.isStale(epoch, campaignId)) return null;
          if (
            delta.campaign_id === campaignId &&
            delta.branch_id === snap.branch_id &&
            !delta.next_cursor &&
            Array.isArray(delta.blocks)
          ) {
            merged = mergeIncrementalBlocks(latestPrevBlocks, delta.blocks, snap.current_turn_id);
            if (merged) {
              appendedBlocks = delta.blocks.length;
              histCues = delta.cues;
            }
          }
        } catch {
          merged = null;
        }

        if (merged) {
          nextBlocks = merged;
          historyMode = 'incremental';
          blocksChanged = appendedBlocks > 0;
        } else {
          const full = await rt.getHistory(campaignId, snap.branch_id);
          if (this.isStale(epoch, campaignId)) return null;
          nextBlocks = full.blocks;
          histCues = full.cues;
          historyMode = 'full_fallback';
          blocksChanged = true;
        }
      } else {
        const full = await rt.getHistory(campaignId, snap.branch_id);
        if (this.isStale(epoch, campaignId)) return null;
        nextBlocks = full.blocks;
        histCues = full.cues;
        historyMode = 'full';
        blocksChanged = true;
      }

      // 4. Optional failed/stopped turn error detail fetch
      const failed = snap.turn_phase === 'failed' || snap.turn_phase === 'stopped';
      let turnError: RuntimeErrorPayload | null = null;
      if (
        req.surfaceTurnError &&
        failed &&
        this.deps.shouldFetchTurnError(snap, req.explicitSync)
      ) {
        try {
          const detail = await rt.getTurn(campaignId, snap.current_turn_id);
          if (this.isStale(epoch, campaignId)) return null;
          if (detail.error) {
            const canRetry =
              detail.error.error_code === 'STORAGE_ERROR' &&
              detail.error.retryable &&
              snap.allowed_commands.includes('regenerate_latest');
            turnError = canRetry
              ? {
                  ...detail.error,
                  recovery_action: 'retry_same_operation',
                  message: '本轮未能完成，可重试本轮。已锁定的骰点会保留。'
                }
              : detail.error;
          }
        } catch {
          // ignore secondary getTurn lookup failure
        }
      }

      if (this.isStale(epoch, campaignId)) return null;
      if (
        !req.explicitSync &&
        req.reason !== 'load' &&
        isStaleSnapshot(this.deps.getCurrentSnapshot(), snap)
      ) {
        return null;
      }

      const stillRunning = isRunningTurnPhase(snap.turn_phase);
      const effectiveCues = snap.approved_cues ?? histCues;
      const elapsedMs = Math.max(0, this.now() - startedAt);

      this.deps.onApply({
        snapshot: snap,
        blocks: nextBlocks,
        cues: effectiveCues,
        branches,
        campaigns,
        stillRunning,
        seedExistingCues: req.seedExistingCues,
        explicitSync: req.explicitSync,
        surfaceTurnError: req.surfaceTurnError,
        turnError,
        historyMode,
        appendedBlocks,
        reason: req.reason,
        elapsedMs,
        coalescedCount: req.coalescedCount,
        blocksChanged
      });

      this.deps.onSyncTelemetry?.({
        ok: true,
        campaignId,
        reason: req.reason,
        mode: historyMode,
        elapsedMs,
        coalescedCount: req.coalescedCount,
        stateVersion: snap.state_version,
        sessionRevision: snap.session_revision,
        turnPhase: snap.turn_phase,
        appendedBlocks,
        totalBlocks: nextBlocks.length
      });

      return snap;
    } catch (err) {
      if (this.isStale(epoch, campaignId)) return null;
      const elapsedMs = Math.max(0, this.now() - startedAt);
      this.deps.onSyncTelemetry?.({
        ok: false,
        campaignId,
        reason: req.reason,
        mode: req.kind === 'poll' ? 'light_poll' : 'full',
        elapsedMs,
        coalescedCount: req.coalescedCount,
        errorCode: extractErrorCode(err)
      });
      throw err;
    }
  }
}
