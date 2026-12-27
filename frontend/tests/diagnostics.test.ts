import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearCampaignDiagnosticTrace,
  getDiagnosticTrace,
  recordDiagnosticEvent,
  reloadPersistedDiagnosticTraceForTest,
  sanitizeAttemptDiagnostics,
  setDiagnosticActiveCampaign
} from '../src/platform/diagnosticCore';
import {
  collectSqliteCampaignDiagnostics,
  sanitizeAttemptDiagnostics as serverSanitizeAttemptDiagnostics
} from '../server/diagnosticsCollector.mjs';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

describe('xl_attempts.diagnostics strict whitelist (client & server parity)', () => {
  const validRawWithSecrets = {
    started_at: '2026-12-27T10:00:00.000Z',
    finished_at: '2026-12-27T10:00:12.345Z',
    elapsed_ms: 12345,
    writer_requests: 2,
    extractor_requests: 1,
    used_fallback: true,
    http_status: 504,
    stage: 'done',
    failure: 'timeout',
    steps: Array.from({ length: 30 }, (_, idx) => ({
      stage: idx % 2 === 0 ? 'writing' : 'extracting',
      at_ms: idx * 100,
      http_status: idx === 0 ? 200 : 504,
      model: idx % 4 === 0 ? 'astra' : idx % 4 === 1 ? 'glm' : idx % 4 === 2 ? 'flash' : 'other',
      error_text: 'LEAKED_STEP_ERROR',
      raw_prompt: 'PRIVATE_GM_PROMPT'
    })),
    // Forbidden fields that MUST NEVER pass through
    error_text: 'Upstream 504 secret error text',
    internal_reason: 'GM private reflection mismatch',
    private_prompt: '内部私密提示词',
    gm_notes: '秘密私记',
    api_key: ['sk', '1234567890abcdef1234567890'].join('-')
  };

  it('whitelists valid fields, caps steps to 24, and drops all non-whitelisted fields on BOTH ends', () => {
    const clientOut = sanitizeAttemptDiagnostics(validRawWithSecrets);
    const serverOut = serverSanitizeAttemptDiagnostics(validRawWithSecrets);

    expect(clientOut).toEqual(serverOut);
    expect(clientOut).toBeDefined();
    expect(clientOut?.started_at).toBe('2026-12-27T10:00:00.000Z');
    expect(clientOut?.finished_at).toBe('2026-12-27T10:00:12.345Z');
    expect(clientOut?.elapsed_ms).toBe(12345);
    expect(clientOut?.writer_requests).toBe(2);
    expect(clientOut?.extractor_requests).toBe(1);
    expect(clientOut?.used_fallback).toBe(true);
    expect(clientOut?.http_status).toBe(504);
    expect(clientOut?.stage).toBe('done');
    expect(clientOut?.failure).toBe('timeout');
    expect(clientOut?.steps).toHaveLength(24);

    const serialized = JSON.stringify(clientOut);
    expect(serialized).not.toContain('LEAKED_STEP_ERROR');
    expect(serialized).not.toContain('PRIVATE_GM_PROMPT');
    expect(serialized).not.toContain('Upstream 504');
    expect(serialized).not.toContain('GM private');
    expect(serialized).not.toContain('秘密私记');
    expect(serialized).not.toContain('sk-123456');
  });

  it('rejects invalid enums, non-ISO timestamps, negative numbers, and disallowed model names', () => {
    const bad = {
      started_at: 'not-an-iso-string error leak',
      finished_at: '2026-12-27 10:00:00',
      elapsed_ms: -5,
      writer_requests: 1.5,
      extractor_requests: -1,
      used_fallback: 'yes',
      http_status: 9999,
      stage: 'secret_stage',
      failure: 'secret_failure',
      steps: [
        { stage: 'writing', at_ms: 100, model: 'claude-secret-model', http_status: 99 },
        { stage: 'invalid', at_ms: 200, model: 'astra' }
      ]
    };

    const clientOut = sanitizeAttemptDiagnostics(bad);
    const serverOut = serverSanitizeAttemptDiagnostics(bad);
    expect(clientOut).toEqual(serverOut);
    expect(clientOut).toEqual({
      steps: [{ stage: 'writing', at_ms: 100 }]
    });
  });

  it('collectSqliteCampaignDiagnostics exports whitelisted diagnostics for successful turns without internal_reason text', async () => {
    const mockSqlite = {
      async query(sql: string) {
        if (sql.includes('FROM xl_campaigns')) {
          return [
            {
              payload: JSON.stringify({
                campaign_id: 'game_ok',
                title: '成功局',
                story_version: 'v28.2',
                active_branch_id: 'branch_main',
                session_revision: 1,
                updated_at: '2026-12-27T10:00:12.000Z'
              })
            }
          ];
        }
        if (sql.includes('FROM xl_branches')) {
          return [
            {
              rowid: 1,
              payload: JSON.stringify({
                branch_id: 'branch_main',
                label: '主线',
                parent_branch_id: null,
                fork_turn_id: null,
                head_turn_id: 'turn_1',
                pending_turn_id: null,
                state_version: 2,
                history: [],
                state: null
              })
            }
          ];
        }
        if (sql.includes('FROM xl_turns')) {
          return [
            {
              rowid: 1,
              payload: JSON.stringify({
                turn_id: 'turn_1',
                branch_id: 'branch_main',
                phase: 'committed',
                command: { command_type: 'player_action', payload: {} },
                adopted_id: null
              })
            }
          ];
        }
        if (sql.includes('FROM xl_attempts')) {
          return [
            {
              rowid: 1,
              payload: JSON.stringify({
                generation_attempt_id: 'att_1',
                turn_id: 'turn_1',
                status: 'succeeded',
                internal_reason: 'SECRET_INTERNAL_REASON',
                diagnostics: {
                  started_at: '2026-12-27T10:00:00.000Z',
                  finished_at: '2026-12-27T10:00:03.200Z',
                  elapsed_ms: 3200,
                  writer_requests: 1,
                  extractor_requests: 1,
                  used_fallback: false,
                  stage: 'done',
                  steps: [
                    { stage: 'writing', at_ms: 1800, http_status: 200, model: 'glm' },
                    { stage: 'done', at_ms: 3200 }
                  ],
                  error_text: 'SHOULD_NOT_EXPORT'
                }
              })
            }
          ];
        }
        return [];
      }
    };

    const res = await collectSqliteCampaignDiagnostics(mockSqlite, 'game_ok');
    expect(res.ok).toBe(true);
    const attempt = res.data?.turns[0]?.attempts[0];
    expect(attempt?.status).toBe('succeeded');
    expect(attempt?.has_internal_reason).toBe(true);
    expect(attempt?.diagnostics).toEqual({
      started_at: '2026-12-27T10:00:00.000Z',
      finished_at: '2026-12-27T10:00:03.200Z',
      elapsed_ms: 3200,
      writer_requests: 1,
      extractor_requests: 1,
      used_fallback: false,
      stage: 'done',
      steps: [
        { stage: 'writing', at_ms: 1800, http_status: 200, model: 'glm' },
        { stage: 'done', at_ms: 3200 }
      ]
    });
    const dump = JSON.stringify(res.data);
    expect(dump).not.toContain('SECRET_INTERNAL_REASON');
    expect(dump).not.toContain('SHOULD_NOT_EXPORT');
  });
});

describe('Persistent sanitized client trace (restart survival, redaction, cross-campaign isolation)', () => {
  const originalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true
    });
    reloadPersistedDiagnosticTraceForTest();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalStorage,
      configurable: true,
      writable: true
    });
  });

  it('persists sync/lifecycle/display events across restart, strips raw user text & secrets, and isolates campaigns', () => {
    recordDiagnosticEvent('lifecycle', '游戏启动完成', { event: 'app_startup', duration_ms: 120 }, 'info', null);

    setDiagnosticActiveCampaign('game_A');
    recordDiagnosticEvent('sync', '同步完成（sse/incremental）', {
      event: 'sync_completed',
      elapsed_ms: 45,
      text_preview: '玩家敏感输入原文',
      user_input: '绝对不可落盘',
      api_key: ['sk', 'secretkey123456789012345'].join('-')
    });
    recordDiagnosticEvent('display', '回合正文已显示', {
      event: 'turn_displayed',
      wait_ms: 2100,
      paint_ms: 16
    });
    // runtime_error should NOT persist arbitrary strings across restart
    recordDiagnosticEvent(
      'runtime_error',
      `Sensitive crash ${['sk', 'abcdef123456789012345'].join('-')}`,
      undefined,
      'error'
    );

    setDiagnosticActiveCampaign('game_B');
    recordDiagnosticEvent('sync', '同步完成（poll/full）', {
      event: 'sync_completed',
      elapsed_ms: 88
    });

    // Simulate app restart
    reloadPersistedDiagnosticTraceForTest();

    const traceA = getDiagnosticTrace('game_A');
    const traceB = getDiagnosticTrace('game_B');
    const traceGlobalOnly = getDiagnosticTrace(null);

    // Campaign A sees global + A's persisted sync & display events, NEVER B's or runtime_error
    expect(traceA.some((e) => e.category === 'lifecycle' && e.campaign_id === null)).toBe(true);
    expect(traceA.some((e) => e.category === 'sync' && e.campaign_id === 'game_A')).toBe(true);
    expect(traceA.some((e) => e.category === 'display' && e.campaign_id === 'game_A')).toBe(true);
    expect(traceA.some((e) => e.campaign_id === 'game_B')).toBe(false);
    expect(traceA.some((e) => e.category === 'runtime_error')).toBe(false);

    // Campaign B sees global + B's events, NEVER A's
    expect(traceB.some((e) => e.campaign_id === 'game_B')).toBe(true);
    expect(traceB.some((e) => e.campaign_id === 'game_A')).toBe(false);

    // Global-only view never leaks any campaign
    expect(traceGlobalOnly.every((e) => e.campaign_id === null)).toBe(true);

    // Raw user text & secrets were stripped before persistence
    const persistedRaw = globalThis.localStorage.getItem('xueluo_diag_trace_v2') ?? '';
    expect(persistedRaw).not.toContain('玩家敏感输入原文');
    expect(persistedRaw).not.toContain('绝对不可落盘');
    expect(persistedRaw).not.toContain('sk-secretkey');
    expect(persistedRaw).not.toContain('Sensitive crash');

    // Deleting campaign A purges its persisted trace
    clearCampaignDiagnosticTrace('game_A');
    reloadPersistedDiagnosticTraceForTest();
    expect(getDiagnosticTrace('game_A').some((e) => e.campaign_id === 'game_A')).toBe(false);
    expect(getDiagnosticTrace('game_B').some((e) => e.campaign_id === 'game_B')).toBe(true);
  });
});
