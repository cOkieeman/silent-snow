import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BranchSummary,
  CampaignSummary,
  GameRuntimePort,
  HistoryPage,
  PlayerSnapshot,
  StoryBlock,
  TurnDetail,
  TurnPhase
} from '../src/contracts/public';
import {
  SessionSyncCoordinator,
  canAttemptIncrementalHistory,
  isStaleSnapshot,
  mergeIncrementalBlocks,
  type SyncApplyPayload,
  type SyncTelemetryEvent
} from '../src/session/sessionSync';

function makeSnapshot(overrides: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
  return {
    contract_version: '0.2.0',
    story_version: 'v28.2',
    campaign_id: 'game_1',
    branch_id: 'branch_main',
    branch_label: '主线',
    state_version: 1,
    session_revision: 1,
    current_turn_id: 'turn_1',
    turn_phase: 'committed',
    job_status: 'succeeded',
    response_point: 'free_action',
    scene: {
      lunar_date: '顺治六年二月初十',
      time_of_day: '傍晚',
      location_label: '城南 · 永定门外'
    },
    protagonist_specialty: null,
    needs_specialty_setup: false,
    pending_decision: null,
    pending_fate: null,
    ending: null,
    pending_question: null,
    active_stage: {
      background_asset_id: 'bg_yongding_gate_dusk',
      character_asset_id: null,
      character_display_name: null,
      visibility_mode: 'offstage',
      acoustic_hint: null,
      bgm_asset_id: 'bgm_default',
      bgm_title: null
    },
    seen_cg_asset_ids: [],
    allowed_commands: ['player_action', 'ooc_question', 'regenerate_latest'],
    latest_candidates: [],
    approved_cues: [],
    ...overrides
  };
}

function makeBlock(id: string, turnId: string, text: string): StoryBlock {
  return {
    block_id: id,
    turn_id: turnId,
    candidate_id: `cand_${turnId}`,
    seq: 1,
    kind: 'narration',
    text
  };
}

function makeBranches(): BranchSummary[] {
  return [
    {
      branch_id: 'branch_main',
      parent_branch_id: null,
      fork_turn_id: null,
      label: '主线',
      state_version: 1,
      scene: {
        lunar_date: '顺治六年二月初十',
        time_of_day: '傍晚',
        location_label: '城南 · 永定门外'
      },
      is_active: true,
      updated_at: ''
    }
  ];
}

function makeCampaigns(campaignId = 'game_1'): CampaignSummary[] {
  return [
    {
      campaign_id: campaignId,
      title: '测试存档',
      branch_label: '主线',
      scene: {
        lunar_date: '顺治六年二月初十',
        time_of_day: '傍晚',
        location_label: '城南 · 永定门外'
      },
      updated_at: ''
    }
  ];
}

function createMockRuntime(overrides: Partial<GameRuntimePort> = {}): GameRuntimePort {
  return {
    adapterName: 'mock_test',
    isRealEngine: true,
    listCampaigns: vi.fn(async () => makeCampaigns()),
    createCampaign: vi.fn(async () => makeSnapshot()),
    renameCampaign: vi.fn(async () => makeCampaigns()[0]),
    deleteCampaign: vi.fn(async () => ({ deleted: true })),
    getPlayerState: vi.fn(async () => makeSnapshot()),
    getHistory: vi.fn(async () => ({
      campaign_id: 'game_1',
      branch_id: 'branch_main',
      blocks: [],
      cues: [],
      next_cursor: null
    })),
    getTurn: vi.fn(async () => ({
      campaign_id: 'game_1',
      branch_id: 'branch_main',
      turn_id: 'turn_1',
      turn_phase: 'committed',
      job_status: 'succeeded',
      blocks: [],
      cues: [],
      error: null
    })),
    listBranches: vi.fn(async () => makeBranches()),
    submitCommand: vi.fn(async () => ({ ok: true })),
    subscribeEvents: vi.fn(() => () => undefined),
    recordCgExposure: vi.fn(async () => ({ recorded: true })),
    saveReadingCursor: vi.fn(async () => undefined),
    exportSaveArchive: vi.fn(async () => {
      throw new Error('unused');
    }),
    importSaveArchive: vi.fn(async () => {
      throw new Error('unused');
    }),
    exportNovelMarkdown: vi.fn(async () => ''),
    getModelConfig: vi.fn(async () => {
      throw new Error('unused');
    }),
    saveModelConfig: vi.fn(async () => {
      throw new Error('unused');
    }),
    testModelConnection: vi.fn(async () => ({ ok: true, message: 'ok' })),
    listAvailableModels: vi.fn(async () => ({ ok: true, models: [], message: 'ok' })),
    getBuiltinModelStatus: vi.fn(async () => ({
      available: false,
      label: '',
      provider: null,
      model: null,
      active: false,
      active_id: null,
      profiles: []
    })),
    activateBuiltinModel: vi.fn(async () => {
      throw new Error('unused');
    }),
    ...overrides
  };
}

describe('SessionSyncCoordinator (P0 slow-read, single-flight, lightweight poll, incremental history)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves P0 bug: 1.6s slow read + 1.5s interval + SSE reentry does not invalidate and shows committed prose', async () => {
    // Realistic engine versions: queueJob bumped session_revision 1 -> 2, state_version stays 1
    let currentSnap: PlayerSnapshot | null = makeSnapshot({
      state_version: 1,
      session_revision: 2,
      current_turn_id: 'turn_2',
      turn_phase: 'generating',
      job_status: 'running'
    });
    let currentBlocks: StoryBlock[] = [makeBlock('blk_1', 'turn_1', '旧段落')];
    const applied: SyncApplyPayload[] = [];
    const telemetry: SyncTelemetryEvent[] = [];

    // JobRunner.finish commits turn_2: state_version 1 -> 2, session_revision 2 -> 3
    const committedSnap = makeSnapshot({
      state_version: 2,
      session_revision: 3,
      current_turn_id: 'turn_2',
      turn_phase: 'committed',
      job_status: 'succeeded'
    });
    const newBlock = makeBlock('blk_2', 'turn_2', '最新已完成正文');

    let playerStateCalls = 0;
    const rt = createMockRuntime({
      getPlayerState: vi.fn(
        (_cid: string, _deviceId?: string) =>
          new Promise<PlayerSnapshot>((resolve) => {
            playerStateCalls += 1;
            const callNum = playerStateCalls;
            // First poll takes 1600ms (> 1500ms interval!) and observes committed turn
            const delay = callNum === 1 ? 1600 : 50;
            setTimeout(() => resolve(committedSnap), delay);
          })
      ),
      getHistory: vi.fn(
        async (_cid: string, _bid: string, cursor?: string): Promise<HistoryPage> => ({
          campaign_id: 'game_1',
          branch_id: 'branch_main',
          blocks: cursor === 'blk_1' ? [newBlock] : [...currentBlocks, newBlock],
          cues: [],
          next_cursor: null
        })
      )
    });

    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () => currentSnap,
      getCurrentBlocks: () => currentBlocks,
      getCurrentBranches: () => makeBranches(),
      getCurrentCampaigns: () => makeCampaigns(),
      shouldFetchTurnError: () => true,
      onApply: (payload) => {
        currentSnap = payload.snapshot;
        currentBlocks = payload.blocks;
        applied.push(payload);
      },
      onSyncTelemetry: (ev) => telemetry.push(ev),
      now: () => Date.now()
    });

    // t=0: first poll starts (takes 1600ms)
    const p1 = coordinator.sync('game_1', { kind: 'poll', reason: 'poll', surfaceTurnError: true });
    // t=1500ms: second poll fires while first is STILL in flight, plus two SSE notifications
    await vi.advanceTimersByTimeAsync(1500);
    const p2 = coordinator.sync('game_1', { kind: 'poll', reason: 'poll', surfaceTurnError: true });
    const p3 = coordinator.sync('game_1', { kind: 'full', reason: 'sse', surfaceTurnError: true });
    const p4 = coordinator.sync('game_1', { kind: 'full', reason: 'sse', surfaceTurnError: true });

    // Only 1 in-flight request so far (single-flight!)
    expect(rt.getPlayerState).toHaveBeenCalledTimes(1);

    // Finish first 1.6s read + upgraded fetch + single coalesced follow-up pass
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([p1, p2, p3, p4]);

    // First read was NOT discarded — latest committed prose is displayed!
    expect(currentSnap?.turn_phase).toBe('committed');
    expect(currentBlocks.map((b) => b.block_id)).toEqual(['blk_1', 'blk_2']);
    expect(applied.length).toBeGreaterThanOrEqual(1);
    expect(applied[0].historyMode).toBe('incremental');
    expect(applied[0].appendedBlocks).toBe(1);
    // Coalesced follow-up ran once (p2 + p3 + p4 collapsed into 1 follow-up with coalescedCount=3)
    const followUp = telemetry.find((t) => t.coalescedCount === 3);
    expect(followUp).toBeDefined();
    expect(followUp?.reason).toBe('sse');
  });

  it('waiting poll calls ONLY lightweight getPlayerState(campaignId) without deviceId/getHistory/listBranches/listCampaigns', async () => {
    const runningSnap = makeSnapshot({
      state_version: 3,
      session_revision: 6,
      current_turn_id: 'turn_4',
      turn_phase: 'generating',
      job_status: 'running'
    });
    const currentBlocks = [makeBlock('blk_1', 'turn_1', '第一段')];

    const rt = createMockRuntime({
      getPlayerState: vi.fn(async () => runningSnap)
    });

    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () => runningSnap,
      getCurrentBlocks: () => currentBlocks,
      getCurrentBranches: () => makeBranches(),
      getCurrentCampaigns: () => makeCampaigns(),
      shouldFetchTurnError: () => true,
      onApply: vi.fn(),
      now: () => Date.now()
    });

    await coordinator.sync('game_1', { kind: 'poll', reason: 'poll', surfaceTurnError: true });

    expect(rt.getPlayerState).toHaveBeenCalledTimes(1);
    expect(rt.getPlayerState).toHaveBeenCalledWith('game_1');
    expect(rt.getHistory).not.toHaveBeenCalled();
    expect(rt.listBranches).not.toHaveBeenCalled();
    expect(rt.listCampaigns).not.toHaveBeenCalled();
  });

  it('falls back to full getHistory when incremental cursor conflicts on same-turn commit', async () => {
    let currentSnap = makeSnapshot({
      state_version: 2,
      session_revision: 4,
      current_turn_id: 'turn_2',
      turn_phase: 'generating'
    });
    let currentBlocks = [makeBlock('blk_1', 'turn_1', '旧段落')];
    const modes: string[] = [];

    const fullRewritten = [
      makeBlock('blk_1_rev', 'turn_1', '修订段落'),
      makeBlock('blk_2', 'turn_2', '新段落')
    ];

    const rt = createMockRuntime({
      getPlayerState: vi.fn(async () =>
        makeSnapshot({
          state_version: 3,
          session_revision: 5,
          current_turn_id: 'turn_2',
          turn_phase: 'committed'
        })
      ),
      getHistory: vi.fn(async (_cid: string, _bid: string, cursor?: string) => {
        if (cursor) {
          throw Object.assign(new Error('STATE_CONFLICT'), {
            runtimeError: {
              error_code: 'STATE_CONFLICT',
              message: 'cursor missing',
              retryable: false,
              recovery_action: 'sync_player_state'
            }
          });
        }
        return {
          campaign_id: 'game_1',
          branch_id: 'branch_main',
          blocks: fullRewritten,
          cues: [],
          next_cursor: null
        };
      })
    });

    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () => currentSnap,
      getCurrentBlocks: () => currentBlocks,
      getCurrentBranches: () => makeBranches(),
      getCurrentCampaigns: () => makeCampaigns(),
      shouldFetchTurnError: () => true,
      onApply: (p) => {
        currentSnap = p.snapshot;
        currentBlocks = p.blocks;
        modes.push(p.historyMode);
      }
    });

    await coordinator.sync('game_1', { kind: 'full', reason: 'sse' });

    expect(rt.getHistory).toHaveBeenNthCalledWith(1, 'game_1', 'branch_main', 'blk_1');
    expect(rt.getHistory).toHaveBeenNthCalledWith(2, 'game_1', 'branch_main');
    expect(modes).toEqual(['full_fallback']);
    expect(currentBlocks.map((b) => b.block_id)).toEqual(['blk_1_rev', 'blk_2']);
  });

  it('prevents stale responses from overwriting state after campaign switch or unmount', async () => {
    let resolveSlowA!: (snap: PlayerSnapshot) => void;
    const rt = createMockRuntime({
      getPlayerState: vi.fn((cid: string) => {
        if (cid === 'game_A') {
          return new Promise<PlayerSnapshot>((resolve) => {
            resolveSlowA = resolve;
          });
        }
        return Promise.resolve(makeSnapshot({ campaign_id: 'game_B', state_version: 9 }));
      }),
      getHistory: vi.fn(async (cid: string, bid: string) => ({
        campaign_id: cid,
        branch_id: bid,
        blocks: [makeBlock(`blk_${cid}`, 'turn_1', `内容_${cid}`)],
        cues: [],
        next_cursor: null
      }))
    });

    const appliedCampaigns: string[] = [];
    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () => null,
      getCurrentBlocks: () => [],
      getCurrentBranches: () => [],
      getCurrentCampaigns: () => [],
      shouldFetchTurnError: () => true,
      onApply: (p) => appliedCampaigns.push(p.snapshot.campaign_id)
    });

    const slowA = coordinator.sync('game_A', { kind: 'full', reason: 'load' });
    // Switch to game_B while game_A is still in flight
    await coordinator.sync('game_B', { kind: 'full', reason: 'load' });
    expect(appliedCampaigns).toEqual(['game_B']);

    // Now game_A's old response arrives — must be ignored!
    resolveSlowA(makeSnapshot({ campaign_id: 'game_A', state_version: 2 }));
    const resA = await slowA;
    expect(resA).toBeNull();
    expect(appliedCampaigns).toEqual(['game_B']);

    // Unmount discards any subsequent trigger cleanly
    coordinator.dispose();
    const afterDispose = await coordinator.sync('game_B', { kind: 'full', reason: 'resume' });
    expect(afterDispose).toBeNull();
  });

  it('catches background polling errors safely and surfaces failed turn recovery when turn fails', async () => {
    const telemetry: SyncTelemetryEvent[] = [];
    let attempt = 0;
    const failedSnap = makeSnapshot({
      state_version: 1,
      session_revision: 3,
      current_turn_id: 'turn_2',
      turn_phase: 'failed',
      job_status: 'failed'
    });
    const rt = createMockRuntime({
      getPlayerState: vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('temporary sqlite busy');
        return failedSnap;
      }),
      getHistory: vi.fn(async () => ({
        campaign_id: 'game_1',
        branch_id: 'branch_main',
        blocks: [makeBlock('blk_1', 'turn_1', '正文')],
        cues: [],
        next_cursor: null
      })),
      getTurn: vi.fn(async (): Promise<TurnDetail> => ({
        campaign_id: 'game_1',
        branch_id: 'branch_main',
        turn_id: 'turn_2',
        turn_phase: 'failed',
        job_status: 'failed',
        blocks: [],
        cues: [],
        error: {
          error_code: 'MODEL_NETWORK_ERROR',
          message: '连接超时，可重试本轮。',
          retryable: true,
          recovery_action: 'retry_same_operation'
        }
      }))
    });

    const applied: SyncApplyPayload[] = [];
    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () =>
        makeSnapshot({
          state_version: 1,
          session_revision: 2,
          current_turn_id: 'turn_2',
          turn_phase: 'generating'
        }),
      getCurrentBlocks: () => [makeBlock('blk_1', 'turn_1', '正文')],
      getCurrentBranches: () => makeBranches(),
      getCurrentCampaigns: () => makeCampaigns(),
      shouldFetchTurnError: () => true,
      onApply: (p) => applied.push(p),
      onSyncTelemetry: (ev) => telemetry.push(ev)
    });

    // Background poll failure must not throw unhandled rejection
    coordinator.triggerBackground('game_1', { kind: 'poll', reason: 'poll', surfaceTurnError: true });
    await vi.runAllTimersAsync();
    expect(telemetry.some((t) => !t.ok)).toBe(true);

    // Next poll succeeds and surfaces turn failure recovery
    await coordinator.sync('game_1', { kind: 'poll', reason: 'poll', surfaceTurnError: true });
    expect(applied.length).toBe(1);
    expect(applied[0].stillRunning).toBe(false);
    expect(applied[0].turnError?.error_code).toBe('MODEL_NETWORK_ERROR');
  });

  it('StrictMode double-setup: dispose() -> activate() keeps pre-dispose runs stale, restores syncing for 5s job + 1.6s slow read, and real unmount blocks stale results', async () => {
    let resolvePreDispose!: (snap: PlayerSnapshot) => void;
    let resolveBeforeRealUnmount!: (snap: PlayerSnapshot) => void;

    let currentSnap: PlayerSnapshot | null = makeSnapshot({
      state_version: 1,
      session_revision: 2,
      current_turn_id: 'turn_2',
      turn_phase: 'accepted',
      job_status: 'queued'
    });
    let currentBlocks: StoryBlock[] = [makeBlock('blk_1', 'turn_1', '开篇正文')];
    const applied: SyncApplyPayload[] = [];

    const jobCommittedAt = 5000;
    const startTime = Date.now();
    let mode: 'pre_dispose' | 'active' | 'pre_unmount' = 'pre_dispose';

    const rt = createMockRuntime({
      getPlayerState: vi.fn((_cid: string, _deviceId?: string) => {
        if (mode === 'pre_dispose') {
          return new Promise<PlayerSnapshot>((resolve) => {
            resolvePreDispose = resolve;
          });
        }
        if (mode === 'pre_unmount') {
          return new Promise<PlayerSnapshot>((resolve) => {
            resolveBeforeRealUnmount = resolve;
          });
        }
        return new Promise<PlayerSnapshot>((resolve) => {
          setTimeout(() => {
            const elapsed = Date.now() - startTime;
            if (elapsed >= jobCommittedAt) {
              resolve(
                makeSnapshot({
                  state_version: 2,
                  session_revision: 3,
                  current_turn_id: 'turn_2',
                  turn_phase: 'committed',
                  job_status: 'succeeded'
                })
              );
            } else {
              resolve(
                makeSnapshot({
                  state_version: 1,
                  session_revision: 2,
                  current_turn_id: 'turn_2',
                  turn_phase: 'generating',
                  job_status: 'running'
                })
              );
            }
          }, 1600);
        });
      }),
      getHistory: vi.fn(
        async (_cid: string, _bid: string, cursor?: string): Promise<HistoryPage> => ({
          campaign_id: 'game_1',
          branch_id: 'branch_main',
          blocks:
            cursor === 'blk_1'
              ? [makeBlock('blk_2', 'turn_2', '严格模式恢复后显示的新正文')]
              : [
                  makeBlock('blk_1', 'turn_1', '开篇正文'),
                  makeBlock('blk_2', 'turn_2', '严格模式恢复后显示的新正文')
                ],
          cues: [],
          next_cursor: null
        })
      )
    });

    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () => currentSnap,
      getCurrentBlocks: () => currentBlocks,
      getCurrentBranches: () => makeBranches(),
      getCurrentCampaigns: () => makeCampaigns(),
      shouldFetchTurnError: () => true,
      onApply: (p) => {
        currentSnap = p.snapshot;
        currentBlocks = p.blocks;
        applied.push(p);
      },
      now: () => Date.now()
    });

    // StrictMode setup #1 starts a request, then StrictMode cleanup disposes coordinator
    const preDisposePromise = coordinator.sync('game_1', { kind: 'full', reason: 'command' });
    coordinator.dispose();
    expect(coordinator.isDisposed()).toBe(true);

    // StrictMode setup #2 re-activates coordinator
    coordinator.activate('game_1');
    expect(coordinator.isDisposed()).toBe(false);

    // Pre-dispose response arrives after re-activation -> must be ignored as stale
    resolvePreDispose(
      makeSnapshot({
        state_version: 1,
        session_revision: 1,
        current_turn_id: 'turn_1',
        turn_phase: 'committed'
      })
    );
    expect(await preDisposePromise).toBeNull();
    expect(applied).toHaveLength(0);

    // Active polling after StrictMode re-setup with 5s backend completion and 1.6s slow read
    mode = 'active';
    const pollTimer = setInterval(() => {
      coordinator.triggerBackground('game_1', {
        kind: 'poll',
        reason: 'poll',
        surfaceTurnError: true
      });
    }, 1500);

    await vi.advanceTimersByTimeAsync(10000);
    clearInterval(pollTimer);
    // Drain any in-flight slow poll and coalesced follow-up poll before starting pre_unmount sync
    await vi.runAllTimersAsync();

    expect(currentSnap?.turn_phase).toBe('committed');
    expect(currentBlocks.map((b) => b.block_id)).toEqual(['blk_1', 'blk_2']);
    expect(rt.getHistory).toHaveBeenCalledWith('game_1', 'branch_main', 'blk_1');
    expect(applied.some((a) => a.historyMode === 'incremental')).toBe(true);

    // Real unmount: dispose() must prevent in-flight & subsequent runs from applying
    const appliedCountBeforeUnmount = applied.length;
    mode = 'pre_unmount';
    const inflightBeforeUnmount = coordinator.sync('game_1', { kind: 'full', reason: 'sse' });
    coordinator.dispose();
    expect(coordinator.isDisposed()).toBe(true);

    resolveBeforeRealUnmount(
      makeSnapshot({
        state_version: 3,
        session_revision: 5,
        current_turn_id: 'turn_3',
        turn_phase: 'committed'
      })
    );
    expect(await inflightBeforeUnmount).toBeNull();
    expect(applied.length).toBe(appliedCountBeforeUnmount);
    expect(await coordinator.sync('game_1', { kind: 'full', reason: 'resume' })).toBeNull();
  });

  it('finishRun ownership check: stale run completing after resetScope never steals new scope pending or starts concurrent run', async () => {
    let resolveSlowA!: (snap: PlayerSnapshot) => void;
    let resolveFlightB1!: (snap: PlayerSnapshot) => void;
    let resolveFlightB2!: (snap: PlayerSnapshot) => void;
    let callsForB = 0;

    const rt = createMockRuntime({
      getPlayerState: vi.fn((cid: string) => {
        if (cid === 'game_A') {
          return new Promise<PlayerSnapshot>((resolve) => {
            resolveSlowA = resolve;
          });
        }
        callsForB += 1;
        const callIndex = callsForB;
        return new Promise<PlayerSnapshot>((resolve) => {
          if (callIndex === 1) resolveFlightB1 = resolve;
          else resolveFlightB2 = resolve;
        });
      }),
      getHistory: vi.fn(async (cid: string, bid: string) => ({
        campaign_id: cid,
        branch_id: bid,
        blocks: [makeBlock(`blk_${cid}`, 'turn_1', `正文_${cid}`)],
        cues: [],
        next_cursor: null
      }))
    });

    const appliedCampaigns: string[] = [];
    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () => null,
      getCurrentBlocks: () => [],
      getCurrentBranches: () => makeBranches(),
      getCurrentCampaigns: () => makeCampaigns(),
      shouldFetchTurnError: () => true,
      onApply: (p) => appliedCampaigns.push(p.snapshot.campaign_id)
    });

    // Scope A starts slowA
    const pA = coordinator.sync('game_A', { kind: 'full', reason: 'load' });
    // Switch scope to game_B and start flightB1, plus queue pendingB while flightB1 is still in flight
    coordinator.resetScope('game_B');
    const pB1 = coordinator.sync('game_B', { kind: 'full', reason: 'command' });
    const pB2 = coordinator.sync('game_B', { kind: 'full', reason: 'sse' });

    expect(callsForB).toBe(1);

    // Old slowA completes while flightB1 is STILL in flight
    resolveSlowA(makeSnapshot({ campaign_id: 'game_A', state_version: 2, session_revision: 3 }));
    expect(await pA).toBeNull();

    // Critical assertion: slowA's finishRun must NOT have stolen pendingB or started a concurrent call for game_B
    expect(callsForB).toBe(1);

    // Now finish flightB1 -> pendingB should dequeue and run sequentially
    resolveFlightB1(makeSnapshot({ campaign_id: 'game_B', state_version: 1, session_revision: 2 }));
    await pB1;
    expect(callsForB).toBe(2);

    resolveFlightB2(makeSnapshot({ campaign_id: 'game_B', state_version: 2, session_revision: 3 }));
    await pB2;
    expect(appliedCampaigns).toEqual(['game_B', 'game_B']);
  });

  it('supports incremental append from pending/accepted/generating to same-turn committed with exact sv+1 and sr+1', async () => {
    const sourcePhases: TurnPhase[] = ['pending' as TurnPhase, 'accepted', 'generating'];

    for (const sourcePhase of sourcePhases) {
      let currentSnap = makeSnapshot({
        state_version: 4,
        session_revision: 8,
        current_turn_id: 'turn_5',
        turn_phase: sourcePhase
      });
      let currentBlocks = [makeBlock('blk_4', 'turn_4', '上轮正文')];
      const committedSnap = makeSnapshot({
        state_version: 5,
        session_revision: 9,
        current_turn_id: 'turn_5',
        turn_phase: 'committed'
      });

      expect(
        canAttemptIncrementalHistory({
          prevSnapshot: currentSnap,
          prevBlocks: currentBlocks,
          nextSnapshot: committedSnap,
          forceFullHistory: false,
          explicitSync: false,
          reason: 'sse'
        })
      ).toBe(true);

      const deltaBlocks = [
        makeBlock('blk_5a', 'turn_5', '本轮玩家行动'),
        makeBlock('blk_5b', 'turn_5', '本轮旁白正文')
      ];
      const modes: string[] = [];

      const rt = createMockRuntime({
        getPlayerState: vi.fn(async () => committedSnap),
        getHistory: vi.fn(async (_cid: string, _bid: string, cursor?: string) => ({
          campaign_id: 'game_1',
          branch_id: 'branch_main',
          blocks: cursor === 'blk_4' ? deltaBlocks : [...currentBlocks, ...deltaBlocks],
          cues: [],
          next_cursor: null
        }))
      });

      const coordinator = new SessionSyncCoordinator({
        getRuntime: () => rt,
        getDeviceId: () => 'dev_test',
        getCurrentSnapshot: () => currentSnap,
        getCurrentBlocks: () => currentBlocks,
        getCurrentBranches: () => makeBranches(),
        getCurrentCampaigns: () => makeCampaigns(),
        shouldFetchTurnError: () => true,
        onApply: (p) => {
          currentSnap = p.snapshot;
          currentBlocks = p.blocks;
          modes.push(p.historyMode);
        }
      });

      await coordinator.sync('game_1', { kind: 'full', reason: 'sse' });
      expect(rt.getHistory).toHaveBeenCalledTimes(1);
      expect(rt.getHistory).toHaveBeenCalledWith('game_1', 'branch_main', 'blk_4');
      expect(modes).toEqual(['incremental']);
      expect(currentBlocks.map((b) => b.block_id)).toEqual(['blk_4', 'blk_5a', 'blk_5b']);
    }
  });

  it('forces full history for version/revision mismatch, branch switch, different turn_id, overwrite/rewrite, invalid cursor, and preserves non-generation flows', async () => {
    const basePrev = makeSnapshot({
      state_version: 2,
      session_revision: 4,
      current_turn_id: 'turn_2',
      turn_phase: 'generating'
    });
    const baseBlocks = [makeBlock('blk_1', 'turn_1', '第一段')];
    const baseNext = makeSnapshot({
      state_version: 3,
      session_revision: 5,
      current_turn_id: 'turn_2',
      turn_phase: 'committed'
    });

    // Same session_revision (old inaccurate assumption) -> must NOT incremental
    expect(
      canAttemptIncrementalHistory({
        prevSnapshot: basePrev,
        prevBlocks: baseBlocks,
        nextSnapshot: { ...baseNext, session_revision: 4 },
        forceFullHistory: false,
        explicitSync: false,
        reason: 'sse'
      })
    ).toBe(false);

    // Skipped state_version (+2) -> full
    expect(
      canAttemptIncrementalHistory({
        prevSnapshot: basePrev,
        prevBlocks: baseBlocks,
        nextSnapshot: { ...baseNext, state_version: 4 },
        forceFullHistory: false,
        explicitSync: false,
        reason: 'sse'
      })
    ).toBe(false);

    // Skipped session_revision (+2) -> full
    expect(
      canAttemptIncrementalHistory({
        prevSnapshot: basePrev,
        prevBlocks: baseBlocks,
        nextSnapshot: { ...baseNext, session_revision: 6 },
        forceFullHistory: false,
        explicitSync: false,
        reason: 'sse'
      })
    ).toBe(false);

    // Branch switch -> full
    expect(
      canAttemptIncrementalHistory({
        prevSnapshot: basePrev,
        prevBlocks: baseBlocks,
        nextSnapshot: { ...baseNext, branch_id: 'branch_fork' },
        forceFullHistory: false,
        explicitSync: false,
        reason: 'sse'
      })
    ).toBe(false);

    // Different turn_id -> full
    expect(
      canAttemptIncrementalHistory({
        prevSnapshot: basePrev,
        prevBlocks: baseBlocks,
        nextSnapshot: { ...baseNext, current_turn_id: 'turn_3' },
        forceFullHistory: false,
        explicitSync: false,
        reason: 'sse'
      })
    ).toBe(false);

    // Existing blocks already contain turn_2 (rewrite / decision proposal) -> full
    expect(
      canAttemptIncrementalHistory({
        prevSnapshot: basePrev,
        prevBlocks: [...baseBlocks, makeBlock('blk_2_old', 'turn_2', '旧判定')],
        nextSnapshot: baseNext,
        forceFullHistory: false,
        explicitSync: false,
        reason: 'sse'
      })
    ).toBe(false);

    // Overwrite command flag -> full
    expect(
      canAttemptIncrementalHistory({
        prevSnapshot: basePrev,
        prevBlocks: baseBlocks,
        nextSnapshot: baseNext,
        forceFullHistory: false,
        explicitSync: false,
        reason: 'sse',
        isOverwrite: true
      })
    ).toBe(false);

    // Invalid tail cursor -> full
    expect(
      canAttemptIncrementalHistory({
        prevSnapshot: basePrev,
        prevBlocks: [makeBlock('   ', 'turn_1', '无效游标')],
        nextSnapshot: baseNext,
        forceFullHistory: false,
        explicitSync: false,
        reason: 'sse'
      })
    ).toBe(false);

    // Non-generation flow (committed -> committed via synchronous command) stays full read
    let syncPrev = makeSnapshot({
      state_version: 2,
      session_revision: 4,
      current_turn_id: 'turn_2',
      turn_phase: 'committed'
    });
    let syncBlocks = [makeBlock('blk_1', 'turn_1', '第一段')];
    const syncNext = makeSnapshot({
      state_version: 3,
      session_revision: 5,
      current_turn_id: 'turn_2',
      turn_phase: 'committed'
    });
    const modes: string[] = [];
    const rt = createMockRuntime({
      getPlayerState: vi.fn(async () => syncNext),
      getHistory: vi.fn(async () => ({
        campaign_id: 'game_1',
        branch_id: 'branch_main',
        blocks: [makeBlock('blk_1', 'turn_1', '第一段'), makeBlock('blk_2', 'turn_2', '同步修订')],
        cues: [],
        next_cursor: null
      }))
    });
    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () => syncPrev,
      getCurrentBlocks: () => syncBlocks,
      getCurrentBranches: () => makeBranches(),
      getCurrentCampaigns: () => makeCampaigns(),
      shouldFetchTurnError: () => true,
      onApply: (p) => {
        syncPrev = p.snapshot;
        syncBlocks = p.blocks;
        modes.push(p.historyMode);
      }
    });
    await coordinator.sync('game_1', { kind: 'full', reason: 'command' });
    expect(rt.getHistory).toHaveBeenCalledWith('game_1', 'branch_main');
    expect(modes).toEqual(['full']);
    expect(syncBlocks.map((b) => b.block_id)).toEqual(['blk_1', 'blk_2']);
  });

  it('falls back to full history whenever incremental delta has wrong turn_id, duplicate block_id, empty blocks, next_cursor, or branch mismatch', async () => {
    const prevSnap = makeSnapshot({
      state_version: 1,
      session_revision: 2,
      current_turn_id: 'turn_2',
      turn_phase: 'generating'
    });
    const prevBlocks = [makeBlock('blk_1', 'turn_1', '旧段落')];
    const nextSnap = makeSnapshot({
      state_version: 2,
      session_revision: 3,
      current_turn_id: 'turn_2',
      turn_phase: 'committed'
    });
    const fullBlocks = [
      makeBlock('blk_1', 'turn_1', '旧段落'),
      makeBlock('blk_2', 'turn_2', '权威全量正文')
    ];

    // Unit check on mergeIncrementalBlocks for wrong turn & internal duplicate
    expect(
      mergeIncrementalBlocks(prevBlocks, [makeBlock('blk_2', 'turn_1', '串轮段')], 'turn_2')
    ).toBeNull();
    expect(
      mergeIncrementalBlocks(
        prevBlocks,
        [makeBlock('blk_2', 'turn_2', '段A'), makeBlock('blk_2', 'turn_2', '重复段')],
        'turn_2'
      )
    ).toBeNull();

    const badDeltas: HistoryPage[] = [
      // Wrong turn_id
      {
        campaign_id: 'game_1',
        branch_id: 'branch_main',
        blocks: [makeBlock('blk_x', 'turn_1', '旧轮段')],
        cues: [],
        next_cursor: null
      },
      // Duplicate block_id against prevBlocks
      {
        campaign_id: 'game_1',
        branch_id: 'branch_main',
        blocks: [makeBlock('blk_1', 'turn_2', '重复ID')],
        cues: [],
        next_cursor: null
      },
      // Empty delta (missing blocks)
      {
        campaign_id: 'game_1',
        branch_id: 'branch_main',
        blocks: [],
        cues: [],
        next_cursor: null
      },
      // Truncated delta (next_cursor present)
      {
        campaign_id: 'game_1',
        branch_id: 'branch_main',
        blocks: [makeBlock('blk_2a', 'turn_2', '不完整段')],
        cues: [],
        next_cursor: 'blk_2a'
      },
      // Branch mismatch in delta payload
      {
        campaign_id: 'game_1',
        branch_id: 'branch_other',
        blocks: [makeBlock('blk_2', 'turn_2', '错分支')],
        cues: [],
        next_cursor: null
      }
    ];

    for (const badDelta of badDeltas) {
      let blocks = [...prevBlocks];
      const modes: string[] = [];
      const rt = createMockRuntime({
        getPlayerState: vi.fn(async () => nextSnap),
        getHistory: vi.fn(async (_cid: string, _bid: string, cursor?: string) =>
          cursor
            ? badDelta
            : {
                campaign_id: 'game_1',
                branch_id: 'branch_main',
                blocks: fullBlocks,
                cues: [],
                next_cursor: null
              }
        )
      });

      const coordinator = new SessionSyncCoordinator({
        getRuntime: () => rt,
        getDeviceId: () => 'dev_test',
        getCurrentSnapshot: () => prevSnap,
        getCurrentBlocks: () => blocks,
        getCurrentBranches: () => makeBranches(),
        getCurrentCampaigns: () => makeCampaigns(),
        shouldFetchTurnError: () => true,
        onApply: (p) => {
          blocks = p.blocks;
          modes.push(p.historyMode);
        }
      });

      await coordinator.sync('game_1', { kind: 'full', reason: 'sse' });
      expect(modes).toEqual(['full_fallback']);
      expect(blocks.map((b) => b.block_id)).toEqual(['blk_1', 'blk_2']);
    }
  });

  it('protects newly accepted res.snapshot and pending input from older in-flight completed refresh & normal polls, displaying committed prose both with and without terminal SSE', async () => {
    // 1. Verify isStaleSnapshot guards both older completed refresh and superseded res.snapshot
    const turn1Committed = makeSnapshot({
      state_version: 1,
      session_revision: 1,
      current_turn_id: 'turn_1',
      turn_phase: 'committed'
    });
    const turn2Accepted = makeSnapshot({
      state_version: 1,
      session_revision: 2,
      current_turn_id: 'turn_2',
      turn_phase: 'accepted',
      job_status: 'queued'
    });
    const turn2Generating = makeSnapshot({
      state_version: 1,
      session_revision: 2,
      current_turn_id: 'turn_2',
      turn_phase: 'generating',
      job_status: 'running'
    });
    const turn2Committed = makeSnapshot({
      state_version: 2,
      session_revision: 3,
      current_turn_id: 'turn_2',
      turn_phase: 'committed',
      job_status: 'succeeded'
    });

    expect(isStaleSnapshot(turn2Accepted, turn1Committed)).toBe(true);
    expect(isStaleSnapshot(turn2Committed, turn2Accepted)).toBe(true);
    expect(isStaleSnapshot(turn2Accepted, turn2Generating)).toBe(false);
    expect(isStaleSnapshot(turn2Accepted, turn2Committed)).toBe(false);

    // 2. Old in-flight refresh completes with turn_1 committed AFTER res.snapshot (turn_2 accepted) was applied
    let resolveOldHistory!: (page: HistoryPage) => void;
    let currentSnap: PlayerSnapshot = turn1Committed;
    let currentBlocks: StoryBlock[] = [makeBlock('blk_1', 'turn_1', '第一轮正文')];
    let pendingUserInput: string | null = '推开柴门';
    let generatingTurnId: string | null = null;
    let serverSnap: PlayerSnapshot = turn1Committed;

    const rt = createMockRuntime({
      getPlayerState: vi.fn(async () => serverSnap),
      getHistory: vi.fn((_cid: string, _bid: string, cursor?: string) => {
        if (!cursor && serverSnap.current_turn_id === 'turn_1') {
          return new Promise<HistoryPage>((resolve) => {
            resolveOldHistory = resolve;
          });
        }
        return Promise.resolve({
          campaign_id: 'game_1',
          branch_id: 'branch_main',
          blocks:
            cursor === 'blk_1'
              ? [makeBlock('blk_2', 'turn_2', '第二轮已完成正文')]
              : [
                  makeBlock('blk_1', 'turn_1', '第一轮正文'),
                  makeBlock('blk_2', 'turn_2', '第二轮已完成正文')
                ],
          cues: [],
          next_cursor: null
        });
      })
    });

    const applied: SyncApplyPayload[] = [];
    const coordinator = new SessionSyncCoordinator({
      getRuntime: () => rt,
      getDeviceId: () => 'dev_test',
      getCurrentSnapshot: () => currentSnap,
      getCurrentBlocks: () => currentBlocks,
      getCurrentBranches: () => makeBranches(),
      getCurrentCampaigns: () => makeCampaigns(),
      shouldFetchTurnError: () => true,
      onApply: (p) => {
        currentSnap = p.snapshot;
        currentBlocks = p.blocks;
        if (p.stillRunning) {
          generatingTurnId = p.snapshot.current_turn_id;
        } else {
          generatingTurnId = null;
          pendingUserInput = null;
        }
        applied.push(p);
      }
    });

    // Old full refresh starts while still at turn_1 committed and pauses in getHistory
    const oldRefresh = coordinator.sync('game_1', {
      kind: 'full',
      reason: 'command',
      forceFullHistory: true
    });
    await vi.advanceTimersByTimeAsync(0);

    // Command is accepted: UI immediately adopts res.snapshot (turn_2 accepted, sr=2)
    currentSnap = turn2Accepted;
    generatingTurnId = 'turn_2';

    // Old refresh finishes even without resetScope -> must be ignored by isStaleSnapshot!
    resolveOldHistory({
      campaign_id: 'game_1',
      branch_id: 'branch_main',
      blocks: [makeBlock('blk_1', 'turn_1', '第一轮正文')],
      cues: [],
      next_cursor: null
    });
    expect(await oldRefresh).toBeNull();
    expect(currentSnap.current_turn_id).toBe('turn_2');
    expect(currentSnap.turn_phase).toBe('accepted');
    expect(generatingTurnId).toBe('turn_2');
    expect(pendingUserInput).toBe('推开柴门');
    expect(applied).toHaveLength(0);

    // Normal poll seeing stale turn_1 committed must NOT clear pendingUserInput or overwrite res.snapshot
    serverSnap = turn1Committed;
    expect(await coordinator.sync('game_1', { kind: 'poll', reason: 'poll' })).toBeNull();
    expect(currentSnap.turn_phase).toBe('accepted');
    expect(pendingUserInput).toBe('推开柴门');

    // Normal poll seeing turn_2 generating keeps pendingUserInput intact
    serverSnap = turn2Generating;
    await coordinator.sync('game_1', { kind: 'poll', reason: 'poll' });
    expect(currentSnap.turn_phase).toBe('generating');
    expect(generatingTurnId).toBe('turn_2');
    expect(pendingUserInput).toBe('推开柴门');

    // Path A (no terminal SSE): fallback poll observes turn_2 committed -> displays prose & clears pending input
    serverSnap = turn2Committed;
    await coordinator.sync('game_1', { kind: 'poll', reason: 'poll', surfaceTurnError: true });
    expect(currentSnap.turn_phase).toBe('committed');
    expect(generatingTurnId).toBeNull();
    expect(pendingUserInput).toBeNull();
    expect(currentBlocks.map((b) => b.block_id)).toEqual(['blk_1', 'blk_2']);
    expect(applied[applied.length - 1].historyMode).toBe('incremental');

    // Path B (with terminal SSE): turn_3 accepted -> SSE full sync displays turn_3 committed via incremental
    const turn3Accepted = makeSnapshot({
      state_version: 2,
      session_revision: 4,
      current_turn_id: 'turn_3',
      turn_phase: 'accepted',
      job_status: 'queued'
    });
    const turn3Committed = makeSnapshot({
      state_version: 3,
      session_revision: 5,
      current_turn_id: 'turn_3',
      turn_phase: 'committed',
      job_status: 'succeeded'
    });
    currentSnap = turn3Accepted;
    generatingTurnId = 'turn_3';
    pendingUserInput = '回身望去';
    serverSnap = turn3Committed;
    (rt.getHistory as ReturnType<typeof vi.fn>).mockImplementationOnce(
      async (_cid: string, _bid: string, cursor?: string) => ({
        campaign_id: 'game_1',
        branch_id: 'branch_main',
        blocks: cursor === 'blk_2' ? [makeBlock('blk_3', 'turn_3', '第三轮正文')] : [],
        cues: [],
        next_cursor: null
      })
    );

    await coordinator.sync('game_1', { kind: 'full', reason: 'sse', surfaceTurnError: true });
    expect(currentSnap.current_turn_id).toBe('turn_3');
    expect(currentSnap.turn_phase).toBe('committed');
    expect(generatingTurnId).toBeNull();
    expect(pendingUserInput).toBeNull();
    expect(currentBlocks.map((b) => b.block_id)).toEqual(['blk_1', 'blk_2', 'blk_3']);
    expect(applied[applied.length - 1].historyMode).toBe('incremental');
  });
});
