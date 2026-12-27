/**
 * Client-side Diagnostic Log Ring Buffer, Redactor, and Playtest Report Formatter.
 *
 * Captures command latencies, engine stage transitions (writing/extracting/repairing),
 * `[xueluo]` engine warnings, and uncaught runtime errors, and merges them with the
 * host's read-only SQLite diagnostics into a clean Markdown or JSON report.
 *
 * SECURITY: Never collects or outputs API keys, credentials, or secrets.
 */

import { STORY_VERSION } from '@xueluo/contracts';
import { Capacitor } from '@capacitor/core';
import type {
  PlayerSnapshot,
  PublicModelConfig,
  StoryBlock
} from '../contracts/public';
import {
  getMobileSqliteDriver,
  getOrCreateMobileEngineRuntime,
  isCapacitorNativeHostReady,
  type MobileSqliteDriver
} from './capacitorNativeHost';
import { getDesktopBridge } from './desktopWindow';
import {
  getDiagnosticTrace,
  recordDiagnosticEvent,
  sanitizeAttemptDiagnostics,
  sanitizeDiagnosticObject,
  type AttemptDiagnostics,
  type DiagnosticTraceEntry
} from './diagnosticCore';

export {
  clearCampaignDiagnosticTrace,
  getDiagnosticActiveCampaign,
  getDiagnosticTrace,
  recordDiagnosticEvent,
  redactSensitiveText,
  sanitizeAttemptDiagnostics,
  sanitizeDiagnosticObject,
  setDiagnosticActiveCampaign,
  type AttemptDiagnosticFailure,
  type AttemptDiagnosticModel,
  type AttemptDiagnostics,
  type AttemptDiagnosticStage,
  type AttemptDiagnosticStep,
  type DiagnosticTraceCategory,
  type DiagnosticTraceEntry
} from './diagnosticCore';

export interface SqliteAttemptDiagnosticRecord {
  generation_attempt_id: string;
  turn_id: string;
  status: string;
  has_internal_reason?: boolean;
  diagnostics?: AttemptDiagnostics;
}

export interface SqliteDiagnosticBundle {
  source: string;
  collected_at: string;
  campaign: {
    campaign_id: string;
    title: string;
    story_version: string;
    active_branch_id: string;
    session_revision: number;
    updated_at: string | null;
  };
  seen_cg_asset_ids: string[];
  branches: Array<{
    branch_id: string;
    label: string;
    parent_branch_id: string | null;
    fork_turn_id: string | null;
    head_turn_id: string | null;
    pending_turn_id: string | null;
    state_version: number;
    history_length: number;
    history_candidate_ids: string[];
    state_summary: Record<string, unknown> | null;
  }>;
  active_branch_state: Record<string, unknown> | null;
  turns: Array<{
    seq: number;
    turn_id: string;
    branch_id: string;
    phase: string;
    command_type: string | null;
    command_payload: Record<string, unknown> | null;
    adopted_id: string | null;
    response_point: Record<string, unknown> | null;
    error: Record<string, unknown> | null;
    fate: Record<string, unknown> | null;
    parent_state_brief: Record<string, unknown> | null;
    decision: Record<string, unknown> | null;
    attempts: SqliteAttemptDiagnosticRecord[];
    committed_events: Array<{
      seq: number;
      state_version: number;
      candidate_id: string | null;
      event: Record<string, unknown>;
    }>;
    candidates: Array<{
      candidate_id: string;
      turn_id: string;
      branch_id: string;
      kind: string;
      ever_adopted: boolean;
      events: Array<Record<string, unknown>>;
      cues: Array<{
        channel: string;
        action: string;
        asset_id: string;
        visibility_mode: string;
        timing: string;
      }>;
      blocks: Array<{
        block_id: string;
        kind: string;
        speaker: { display_name: string; identity_confirmed: boolean } | null;
        text: string;
      }>;
      result_state_brief: Record<string, unknown> | null;
    }>;
  }>;
  attempts_with_reasons: SqliteAttemptDiagnosticRecord[];
  host_console_logs: Array<{ at: string; level: string; message: string }>;
}

export interface FullDiagnosticReport {
  format: 'xueluo_playtest_diagnostics_v1';
  exported_at: string;
  environment: {
    app_version: string;
    story_version: string;
    platform: string;
    engine_kind: string;
    user_agent: string;
    viewport: string;
  };
  model_config: {
    provider: string;
    base_url: string;
    model_id: string;
    extractor_model_id: string | null;
    timeout_seconds: number | null;
    has_api_key: boolean;
    using_builtin: boolean;
  } | null;
  active_snapshot_summary: Record<string, unknown> | null;
  sqlite_diagnostics: SqliteDiagnosticBundle | null;
  fallback_blocks: StoryBlock[] | null;
  session_trace: DiagnosticTraceEntry[];
}

let interceptorsInstalled = false;

function formatConsoleArgs(args: unknown[]): string {
  return args
    .map((arg) => {
      if (typeof arg === 'string') return arg;
      if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ');
}

/**
 * Installs lightweight console.warn / console.error / global error listeners so
 * Android WebView engine warnings (`[xueluo] attempt_... INVALID_PROPOSAL ...`)
 * and frontend errors are always preserved for one-click export.
 */
export function installDiagnosticInterceptors(): void {
  if (interceptorsInstalled || typeof window === 'undefined') return;
  interceptorsInstalled = true;

  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);

  console.warn = (...args: unknown[]) => {
    origWarn(...args);
    const text = formatConsoleArgs(args);
    if (text.includes('[xueluo]') || text.includes('INVALID_PROPOSAL') || text.includes('GENERATION_FAILED')) {
      recordDiagnosticEvent('engine_warn', text, undefined, 'warn');
    }
  };

  console.error = (...args: unknown[]) => {
    origError(...args);
    const text = formatConsoleArgs(args);
    recordDiagnosticEvent('runtime_error', text, undefined, 'error');
  };

  window.addEventListener('error', (evt) => {
    recordDiagnosticEvent(
      'runtime_error',
      evt.message || 'Uncaught window error',
      { filename: evt.filename, lineno: evt.lineno, colno: evt.colno },
      'error'
    );
  });

  window.addEventListener('unhandledrejection', (evt) => {
    const reason = evt.reason;
    const msg =
      reason instanceof Error
        ? `${reason.name}: ${reason.message}`
        : typeof reason === 'string'
          ? reason
          : 'Unhandled promise rejection';
    recordDiagnosticEvent('runtime_error', msg, undefined, 'error');
  });
}

export function buildFullDiagnosticReport(opts: {
  appVersion: string;
  platformLabel: string;
  engineKind: string;
  modelConfig: PublicModelConfig | null;
  usingBuiltin: boolean;
  campaignTitle?: string;
  snapshot: PlayerSnapshot | null;
  blocks: StoryBlock[];
  sqliteDiagnostics: SqliteDiagnosticBundle | null;
}): FullDiagnosticReport {
  const {
    appVersion,
    platformLabel,
    engineKind,
    modelConfig,
    usingBuiltin,
    campaignTitle,
    snapshot,
    blocks,
    sqliteDiagnostics
  } = opts;

  const targetCampaignId =
    snapshot?.campaign_id ?? sqliteDiagnostics?.campaign.campaign_id ?? null;

  return {
    format: 'xueluo_playtest_diagnostics_v1',
    exported_at: new Date().toISOString(),
    environment: {
      app_version: appVersion,
      story_version: snapshot?.story_version ?? sqliteDiagnostics?.campaign.story_version ?? STORY_VERSION,
      platform: platformLabel,
      engine_kind: engineKind,
      user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      viewport:
        typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown'
    },
    model_config: modelConfig
      ? {
          provider: modelConfig.provider,
          base_url: modelConfig.base_url,
          model_id: modelConfig.model_id,
          extractor_model_id: modelConfig.extractor_model_id ?? null,
          timeout_seconds: modelConfig.timeout_seconds ?? null,
          has_api_key: modelConfig.has_api_key,
          using_builtin: usingBuiltin
        }
      : null,
    active_snapshot_summary: snapshot
      ? sanitizeDiagnosticObject({
          campaign_id: snapshot.campaign_id,
          title: campaignTitle ?? sqliteDiagnostics?.campaign.title ?? '雪落无声',
          branch_id: snapshot.branch_id,
          branch_label: snapshot.branch_label,
          state_version: snapshot.state_version,
          session_revision: snapshot.session_revision,
          current_turn_id: snapshot.current_turn_id,
          turn_phase: snapshot.turn_phase,
          response_point: snapshot.response_point,
          pending_question: snapshot.pending_question,
          scene: snapshot.scene,
          protagonist_specialty: snapshot.protagonist_specialty,
          active_stage: snapshot.active_stage,
          seen_cg_asset_ids: snapshot.seen_cg_asset_ids,
          ending: snapshot.ending
        })
      : null,
    sqlite_diagnostics: sqliteDiagnostics,
    fallback_blocks: sqliteDiagnostics ? null : sanitizeDiagnosticObject(blocks),
    session_trace: getDiagnosticTrace(targetCampaignId)
  };
}

function fmtBriefState(brief: Record<string, unknown> | null): string {
  if (!brief) return '—';
  const scene = brief.scene as { lunar_date?: string; time_of_day?: string; location_label?: string } | null;
  const clock = brief.clock as { date?: { month?: number; day?: number }; minute_of_day?: number } | null;
  const hhmm =
    clock && typeof clock.minute_of_day === 'number'
      ? ` ${Math.floor(clock.minute_of_day / 60)}:${String(clock.minute_of_day % 60).padStart(2, '0')}`
      : '';
  const datePart = scene ? `${scene.lunar_date ?? ''} ${scene.time_of_day ?? ''}${hhmm}` : '';
  const loc = scene?.location_label ?? String(brief.location ?? '');
  const vis = String(brief.visibility ?? '');
  const idKnown = brief.identity_known ? '已认出' : '未认出';
  const rel = brief.relationships ? `关系:${String(brief.relationships)}` : '';
  return [datePart.trim(), loc, `${vis}(${idKnown})`, rel].filter(Boolean).join(' · ');
}

function fmtAttemptCompact(a: SqliteAttemptDiagnosticRecord): string {
  const diag = sanitizeAttemptDiagnostics(a.diagnostics);
  if (!diag) return `\`${a.status}\``;
  const parts: string[] = [];
  if (diag.stage) parts.push(`stage=${diag.stage}`);
  if (typeof diag.elapsed_ms === 'number') parts.push(`${diag.elapsed_ms}ms`);
  if (typeof diag.writer_requests === 'number' || typeof diag.extractor_requests === 'number') {
    parts.push(`req=${diag.writer_requests ?? 0}/${diag.extractor_requests ?? 0}`);
  }
  if (diag.used_fallback) parts.push('fallback');
  if (typeof diag.http_status === 'number') parts.push(`http=${diag.http_status}`);
  if (diag.failure) parts.push(`failure=${diag.failure}`);
  if (Array.isArray(diag.steps) && diag.steps.length > 0) parts.push(`steps=${diag.steps.length}`);
  return parts.length > 0 ? `\`${a.status}\`(${parts.join(', ')})` : `\`${a.status}\``;
}

function fmtEventCompact(ev: Record<string, unknown>): string {
  const type = String(ev.type ?? 'unknown');
  const rest = { ...ev };
  delete rest.type;
  const keys = Object.keys(rest);
  if (keys.length === 0) return `\`${type}\``;
  return `\`${type}\` ${JSON.stringify(rest)}`;
}

/**
 * Formats the diagnostic bundle into a human + AI readable Markdown report
 * tailored for fast playtest optimization (issues, retries, clock, events, prose).
 */
export function formatDiagnosticMarkdown(report: FullDiagnosticReport): string {
  const lines: string[] = [];
  const sql = report.sqlite_diagnostics;
  const title =
    sql?.campaign.title ??
    (report.active_snapshot_summary?.title as string | undefined) ??
    '未命名手卷';

  lines.push(`# 《哀鸿 · 雪落无声》运行与优化诊断日志`);
  lines.push('');
  lines.push(`- **导出时间**：${report.exported_at}`);
  lines.push(`- **应用版本**：v${report.environment.app_version}｜**故事基线**：${report.environment.story_version}`);
  lines.push(`- **运行环境**：${report.environment.platform}（${report.environment.engine_kind}）｜视口 \`${report.environment.viewport}\``);
  if (report.model_config) {
    const ext = report.model_config.extractor_model_id
      ? `｜填表模型：\`${report.model_config.extractor_model_id}\``
      : '｜填表模型：复用主模型';
    lines.push(
      `- **模型配置（不含密钥）**：\`${report.model_config.provider}\`｜主模型 \`${report.model_config.model_id}\`${ext}｜${report.model_config.using_builtin ? '内置体验线路' : '自定义 API'}`
    );
  }
  lines.push(`- **存档标题**：${title}（\`${sql?.campaign.campaign_id ?? report.active_snapshot_summary?.campaign_id ?? '—'}\`）`);
  lines.push('');

  // 1. State Overview
  lines.push('## 一、当前局状态总览');
  if (sql?.active_branch_state) {
    const st = sql.active_branch_state;
    const cal = st.calendar as Record<string, unknown> | null;
    lines.push(`- **当前局面**：${fmtBriefState({ scene: st.scene, location: st.location, visibility: st.visibility, identity_known: st.identity_known, relationships: st.relationships, clock: cal?.clock })}`);
    lines.push(`- **方知宥本事**：\`${String(st.player_specialty ?? '未择定')}\`｜**已解锁 CG**：${sql.seen_cg_asset_ids.length ? sql.seen_cg_asset_ids.join(', ') : '无'}`);
    if (cal?.first_entry) {
      lines.push(`- **入城记录**：\`${JSON.stringify(cal.first_entry)}\``);
    }
    if (typeof cal?.milestones_count === 'number') {
      lines.push(`- **已达成剧情节点数**：${cal.milestones_count}`);
    }
    const recentFacts = Array.isArray(st.recent_facts) ? (st.recent_facts as string[]) : [];
    if (recentFacts.length) {
      lines.push(`- **知宥已知事实（共 ${String(st.facts_count ?? recentFacts.length)} 条，近 ${recentFacts.length} 条）**：`);
      for (const f of recentFacts) lines.push(`  - ${f}`);
    }
    const notesCount = typeof st.character_notes_count === 'number' ? st.character_notes_count : 0;
    if (notesCount > 0) {
      lines.push(`- **角色心境记录数**：${notesCount} 条（玩家诊断仅输出公开投影）`);
    }
  } else if (report.active_snapshot_summary) {
    lines.push('```json');
    lines.push(JSON.stringify(report.active_snapshot_summary, null, 2));
    lines.push('```');
  }
  lines.push('');

  // 2. Anomalies, Retries & Crashes Summary
  lines.push('## 二、异常、重试与引擎拒审汇总');
  const failedTurns = sql?.turns.filter((t) => t.phase === 'failed' || t.phase === 'stopped' || Boolean(t.error)) ?? [];
  const rejectedAttempts = sql?.attempts_with_reasons ?? [];
  const hostWarns = sql?.host_console_logs ?? [];
  const clientWarns = report.session_trace.filter((e) => e.level !== 'info');

  if (
    failedTurns.length === 0 &&
    rejectedAttempts.length === 0 &&
    hostWarns.length === 0 &&
    clientWarns.length === 0
  ) {
    lines.push('_本局未记录到失败回合、重试拒审或运行报错。_');
  } else {
    if (failedTurns.length > 0) {
      lines.push(`### 失败 / 中止回合（${failedTurns.length}）`);
      for (const t of failedTurns) {
        const inputText =
          typeof t.command_payload?.text === 'string'
            ? t.command_payload.text
            : JSON.stringify(t.command_payload ?? {});
        lines.push(
          `- **第 ${t.seq} 轮**（\`${t.turn_id}\`｜\`${t.command_type}\`｜状态 \`${t.phase}\`）：输入「${inputText}」｜错误：\`${JSON.stringify(t.error)}\``
        );
      }
    }
    if (rejectedAttempts.length > 0) {
      lines.push(`### 引擎拒审 / 重试计数（${rejectedAttempts.length}）`);
      for (const a of rejectedAttempts) {
        lines.push(
          `- \`${a.turn_id}\` / \`${a.generation_attempt_id}\` [${fmtAttemptCompact(a)}]${a.has_internal_reason ? '（内部规则校验触发重试，明细已脱敏）' : ''}`
        );
      }
    }
    if (hostWarns.length > 0) {
      lines.push(`### 宿主控制台日志（${hostWarns.length}）`);
      for (const w of hostWarns.slice(-60)) {
        lines.push(`- \`${w.at}\` [\`${w.level}\`] ${w.message}`);
      }
    }
    if (clientWarns.length > 0) {
      lines.push(`### 前端捕获警告/异常（${clientWarns.length}）`);
      for (const w of clientWarns.slice(-60)) {
        lines.push(
          `- \`${w.at}\` [\`${w.category}\`] ${w.message}${w.meta ? ` \`${JSON.stringify(w.meta)}\`` : ''}`
        );
      }
    }
  }
  lines.push('');

  // 3. Turn-by-turn Playtest Timeline
  lines.push('## 三、逐回合完整复盘');
  if (sql && sql.turns.length > 0) {
    for (const t of sql.turns) {
      const adopted = t.adopted_id
        ? (t.candidates.find((c) => c.candidate_id === t.adopted_id && c.ever_adopted) ?? null)
        : null;
      const inputSummary =
        typeof t.command_payload?.text === 'string'
          ? t.command_payload.text
          : t.command_type === 'fast_forward'
            ? `minutes=${String(t.command_payload?.minutes ?? '')}${t.command_payload?.until ? `, until=${String(t.command_payload.until)}` : ''}`
            : JSON.stringify(t.command_payload ?? {});

      lines.push(`### 第 ${t.seq} 轮｜\`${t.command_type}\`｜\`${t.phase}\`（\`${t.turn_id}\`）`);
      lines.push(`- **玩家输入/指令**：${inputSummary || '（无载荷）'}`);
      lines.push(`- **回合前状态**：${fmtBriefState(t.parent_state_brief)}`);
      if (adopted?.result_state_brief) {
        lines.push(`- **回合后状态**：${fmtBriefState(adopted.result_state_brief)}`);
      }
      if (t.response_point) {
        lines.push(`- **待答点**：\`${JSON.stringify(t.response_point)}\``);
      }
      if (t.decision) {
        const d = t.decision;
        lines.push(
          `- **检定判定**：${String(d.action_summary ?? '')}｜DC ${String(d.difficulty_dc ?? '')}｜本事 \`${String(d.specialty_key ?? '无')}\` (+${String(d.bonus ?? 0)})｜骰点 ${String(d.raw_roll ?? '未掷')} → 总计 ${String(d.total ?? '—')}｜结果：${d.succeeded === true ? '成功' : d.succeeded === false ? '失败' : String(d.status ?? '')}`
        );
      }
      if (t.attempts.length > 0) {
        const summary = t.attempts.map((a) => fmtAttemptCompact(a)).join(' → ');
        lines.push(`- **生成尝试（${t.attempts.length}）**：${summary}`);
      }
      if (t.committed_events.length > 0) {
        lines.push(
          `- **落账事件（${t.committed_events.length}）**：${t.committed_events.map((e) => fmtEventCompact(e.event)).join('；')}`
        );
      }
      if (adopted && adopted.cues.length > 0) {
        lines.push(
          `- **画面演出**：${adopted.cues.map((c) => `\`${c.channel}:${c.asset_id}\`(${c.visibility_mode})`).join('、')}`
        );
      }
      if (t.error) {
        lines.push(`- **回合错误**：\`${JSON.stringify(t.error)}\``);
      }
      if (adopted && adopted.blocks.length > 0) {
        lines.push('- **输出正文**：');
        for (const b of adopted.blocks) {
          if (b.kind === 'player_action') continue;
          const prefix = b.speaker
            ? `[${b.speaker.display_name}${b.speaker.identity_confirmed ? '' : '·未辨'}]`
            : `[${b.kind}]`;
          lines.push(`  > ${prefix} ${b.text.replace(/\r?\n+/g, ' / ')}`);
        }
      }
      lines.push('');
    }
  } else if (report.fallback_blocks && report.fallback_blocks.length > 0) {
    lines.push('_（当前为演示/非本地 SQLite 模式，仅附前端正文流）_');
    for (const b of report.fallback_blocks) {
      const prefix = b.speaker ? `[${b.speaker.display_name}]` : `[${b.kind}]`;
      lines.push(`- ${prefix} ${b.text.replace(/\r?\n+/g, ' / ')}`);
    }
    lines.push('');
  }

  // 4. Session Timing & Client Telemetry
  lines.push(`## 四、本次会话实时耗时与前端事件（最近 ${report.session_trace.length} 条）`);
  if (report.session_trace.length === 0) {
    lines.push('_本次启动后暂无实时命令遥测。_');
  } else {
    for (const ev of report.session_trace.slice(-120)) {
      const meta = ev.meta ? ` \`${JSON.stringify(ev.meta)}\`` : '';
      lines.push(`- \`${ev.at}\` [\`${ev.category}/${ev.level}\`] ${ev.message}${meta}`);
    }
  }
  lines.push('');

  return lines.join('\n');
}

function safeParseJson<T = Record<string, unknown>>(raw: unknown): T | null {
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function collectDiagnosticsFromMobileSqlite(
  sqlite: MobileSqliteDriver,
  campaignId: string
): Promise<SqliteDiagnosticBundle | null> {
  const safeId = campaignId.trim();
  if (!safeId) return null;

  const campaignRows = await sqlite.query<{ payload: string }>(
    'SELECT payload FROM xl_campaigns WHERE id = ?',
    [safeId]
  );
  const campaign = campaignRows[0] ? safeParseJson<Record<string, unknown>>(campaignRows[0].payload) : null;
  if (!campaign) return null;

  const [branchRows, turnRows, attemptRows, decisionRows, candidateRows, eventRows, exposureRows] =
    await Promise.all([
      sqlite.query<{ rowid: number; payload: string }>(
        'SELECT rowid, payload FROM xl_branches WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite.query<{ rowid: number; payload: string }>(
        'SELECT rowid, payload FROM xl_turns WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite.query<{ rowid: number; payload: string }>(
        'SELECT rowid, payload FROM xl_attempts WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite.query<{ rowid: number; payload: string }>(
        'SELECT rowid, payload FROM xl_decisions WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite.query<{ rowid: number; payload: string }>(
        'SELECT rowid, payload FROM xl_candidates WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite.query<{ rowid: number; payload: string }>(
        'SELECT rowid, payload FROM xl_events WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite
        .query<{ asset_id: string }>('SELECT asset_id FROM xl_exposures WHERE campaign_id = ?', [
          safeId
        ])
        .catch(() => [] as Array<{ asset_id: string }>)
    ]);

  const sanitizeDiagnosticEvent = (ev: Record<string, unknown>): Record<string, unknown> => {
    const type = String(ev.type ?? 'unknown');
    switch (type) {
      case 'time_elapsed':
      case 'story_time_advanced':
        return { type, minutes: typeof ev.minutes === 'number' ? ev.minutes : null };
      case 'scene_moved':
        return {
          type,
          location: ev.location ?? null,
          location_label: ev.location_label ?? null
        };
      case 'specialty_selected':
        return { type, specialty: ev.specialty ?? null };
      case 'intro_entered':
      case 'left_gate_queue':
      case 'tutorial_used':
      case 'help_offered':
      case 'help_considered':
      case 'plan_agreed':
      case 'permission_obtained':
      case 'departure_completed':
      case 'mansion_front_entered':
      case 'wall_opened':
        return { type };
      default:
        return { type, redacted: true };
    }
  };

  const summarizePublicWall = (wall: unknown): Record<string, unknown> | null => {
    if (!wall || typeof wall !== 'object') return null;
    const w = wall as Record<string, unknown>;
    if (!w.discovered_at) {
      return { discovered: false, discovered_at: null, opened_at: null };
    }
    return {
      discovered: true,
      discovered_at: w.discovered_at ?? null,
      opened_at: w.opened_at ?? null
    };
  };

  const summarizeState = (state: Record<string, unknown> | null): Record<string, unknown> | null => {
    if (!state || typeof state !== 'object') return null;
    const cal = (state.calendar as Record<string, unknown> | undefined) ?? null;
    const facts = Array.isArray(state.facts) ? state.facts : [];
    const shared = Array.isArray(state.shared_knowledge) ? state.shared_knowledge : [];
    const notes = Array.isArray(state.reflection) ? state.reflection : [];
    const milestones =
      cal?.milestones && typeof cal.milestones === 'object'
        ? (cal.milestones as Record<string, unknown>)
        : null;
    return sanitizeDiagnosticObject({
      scene: state.scene ?? null,
      location: state.location ?? null,
      visibility: state.visibility ?? null,
      identity_known: Boolean(state.identity_known),
      player_specialty: state.player_specialty ?? null,
      intro_pending: Boolean(state.intro_pending),
      gate_queue: Boolean(state.gate_queue),
      gate_tutorial_used: Boolean(state.gate_tutorial_used),
      elapsed_minutes: state.elapsed_minutes ?? 0,
      relationships: state.relationships ?? null,
      response_point: state.response_point ?? null,
      facts_count: facts.length,
      recent_facts: facts.slice(-30),
      shared_knowledge_count: shared.length,
      character_notes_count: notes.length,
      inventory: Array.isArray(state.inventory) ? state.inventory : [],
      calendar: cal
        ? {
            clock: cal.clock ?? null,
            first_entry: cal.first_entry ?? null,
            recognized_pianpian: Boolean(cal.recognized_pianpian),
            disguised_residence_visit: Boolean(cal.disguised_residence_visit),
            wall: summarizePublicWall(cal.wall),
            milestones_count: milestones ? Object.keys(milestones).length : 0
          }
        : null,
      ending: state.ending ?? null
    });
  };

  const branches = branchRows
    .map((r) => safeParseJson<Record<string, unknown>>(r.payload))
    .filter((x): x is Record<string, unknown> => Boolean(x))
    .map((b) => ({
      branch_id: String(b.branch_id ?? ''),
      label: String(b.label ?? ''),
      parent_branch_id: (b.parent_branch_id as string | null) ?? null,
      fork_turn_id: (b.fork_turn_id as string | null) ?? null,
      head_turn_id: (b.head_turn_id as string | null) ?? null,
      pending_turn_id: (b.pending_turn_id as string | null) ?? null,
      state_version: Number(b.state_version ?? 0),
      history_length: Array.isArray(b.history) ? b.history.length : 0,
      history_candidate_ids: Array.isArray(b.history) ? b.history.map(String) : [],
      state_summary: summarizeState((b.state as Record<string, unknown>) ?? null)
    }));

  const activeBranch =
    branches.find((b) => b.branch_id === String(campaign.active_branch_id ?? '')) ??
    branches[0] ??
    null;

  const allAttempts: SqliteAttemptDiagnosticRecord[] = attemptRows
    .map((r) => safeParseJson<Record<string, unknown>>(r.payload))
    .filter((x): x is Record<string, unknown> => Boolean(x))
    .map((a) => {
      const diagnostics = sanitizeAttemptDiagnostics(a.diagnostics);
      return sanitizeDiagnosticObject({
        generation_attempt_id: String(a.generation_attempt_id ?? ''),
        turn_id: String(a.turn_id ?? ''),
        status: String(a.status ?? ''),
        has_internal_reason: Boolean(a.internal_reason),
        ...(diagnostics ? { diagnostics } : {})
      });
    });
  const attemptsByTurn = new Map<string, typeof allAttempts>();
  for (const a of allAttempts) {
    const list = attemptsByTurn.get(a.turn_id) ?? [];
    list.push(a);
    attemptsByTurn.set(a.turn_id, list);
  }

  const decisionsById = new Map<string, Record<string, unknown>>();
  for (const row of decisionRows) {
    const d = safeParseJson<Record<string, unknown>>(row.payload);
    if (!d) continue;
    decisionsById.set(
      String(d.decision_id ?? ''),
      sanitizeDiagnosticObject({
        decision_id: d.decision_id,
        turn_id: d.turn_id,
        status: d.status,
        action_summary: d.action_summary,
        difficulty_dc: d.difficulty_dc,
        specialty_key: d.specialty_key,
        bonus: d.bonus,
        success_stakes: d.success_stakes,
        failure_stakes: d.failure_stakes,
        rule_ref: d.rule_ref,
        roll_source: d.roll_source,
        raw_roll: d.raw_roll,
        total: d.total,
        succeeded: d.succeeded,
        source_disclosure: d.source_disclosure ?? null
      })
    );
  }

  const adoptedIdsByTurn = new Map<string, string>();
  for (const row of turnRows) {
    const t = safeParseJson<Record<string, unknown>>(row.payload);
    if (typeof t?.turn_id === 'string' && typeof t?.adopted_id === 'string') {
      adoptedIdsByTurn.set(t.turn_id, t.adopted_id);
    }
  }

  const candidatesByTurn = new Map<string, SqliteDiagnosticBundle['turns'][number]['candidates']>();
  for (const row of candidateRows) {
    const c = safeParseJson<Record<string, unknown>>(row.payload);
    if (!c) continue;
    const tid = String(c.turn_id ?? '');
    const cid = String(c.candidate_id ?? '');
    if (adoptedIdsByTurn.get(tid) !== cid || !c.ever_adopted) continue;
    const resState = (c.result_state as Record<string, unknown> | null) ?? null;
    const resCal = (resState?.calendar as Record<string, unknown> | undefined) ?? null;
    const item = sanitizeDiagnosticObject({
      candidate_id: String(c.candidate_id ?? ''),
      turn_id: String(c.turn_id ?? ''),
      branch_id: String(c.branch_id ?? ''),
      kind: String(c.kind ?? 'result'),
      ever_adopted: Boolean(c.ever_adopted),
      events: Array.isArray(c.events)
        ? (c.events as Array<Record<string, unknown>>).map(sanitizeDiagnosticEvent)
        : [],
      cues: Array.isArray(c.cues)
        ? (c.cues as Array<Record<string, unknown>>).map((cue) => ({
            channel: String(cue.channel ?? ''),
            action: String(cue.action ?? ''),
            asset_id: String(cue.asset_id ?? ''),
            visibility_mode: String(cue.visibility_mode ?? ''),
            timing: String(cue.timing ?? '')
          }))
        : [],
      blocks: Array.isArray(c.blocks)
        ? (c.blocks as Array<Record<string, unknown>>).map((blk) => ({
            block_id: String(blk.block_id ?? ''),
            kind: String(blk.kind ?? ''),
            speaker: (blk.speaker as { display_name: string; identity_confirmed: boolean } | null) ?? null,
            text: String(blk.text ?? '')
          }))
        : [],
      result_state_brief: resState
        ? {
            scene: resState.scene ?? null,
            location: resState.location ?? null,
            visibility: resState.visibility ?? null,
            identity_known: Boolean(resState.identity_known),
            relationships: resState.relationships ?? null,
            response_point: resState.response_point ?? null,
            clock: resCal?.clock ?? null
          }
        : null
    });
    const list = candidatesByTurn.get(item.turn_id) ?? [];
    list.push(item);
    candidatesByTurn.set(item.turn_id, list);
  }

  const eventsByTurn = new Map<string, SqliteDiagnosticBundle['turns'][number]['committed_events']>();
  for (const row of eventRows) {
    const e = safeParseJson<Record<string, unknown>>(row.payload);
    if (!e) continue;
    const tid = String(e.turn_id ?? '');
    const list = eventsByTurn.get(tid) ?? [];
    list.push(
      sanitizeDiagnosticObject({
        seq: Number(e.seq ?? 0),
        state_version: Number(e.state_version ?? 0),
        candidate_id: (e.candidate_id as string | null) ?? null,
        event: sanitizeDiagnosticEvent((e.event as Record<string, unknown>) ?? {})
      })
    );
    eventsByTurn.set(tid, list);
  }

  const turns: SqliteDiagnosticBundle['turns'] = turnRows
    .map((r, idx) => ({ order: idx + 1, row: safeParseJson<Record<string, unknown>>(r.payload) }))
    .filter((x): x is { order: number; row: Record<string, unknown> } => Boolean(x.row))
    .map(({ order, row: t }) => {
      const cmd = (t.command as Record<string, unknown> | undefined) ?? null;
      const pState = (t.parent_state as Record<string, unknown> | null) ?? null;
      const pCal = (pState?.calendar as Record<string, unknown> | undefined) ?? null;
      const turnId = String(t.turn_id ?? '');
      return sanitizeDiagnosticObject({
        seq: order,
        turn_id: turnId,
        branch_id: String(t.branch_id ?? ''),
        phase: String(t.phase ?? ''),
        command_type: typeof cmd?.command_type === 'string' ? cmd.command_type : null,
        command_payload: (cmd?.payload as Record<string, unknown> | null) ?? null,
        adopted_id: (t.adopted_id as string | null) ?? null,
        response_point: (t.response_point as Record<string, unknown> | null) ?? null,
        error: (t.error as Record<string, unknown> | null) ?? null,
        fate: (t.fate as Record<string, unknown> | null) ?? null,
        parent_state_brief: pState
          ? {
              scene: pState.scene ?? null,
              location: pState.location ?? null,
              visibility: pState.visibility ?? null,
              identity_known: Boolean(pState.identity_known),
              relationships: pState.relationships ?? null,
              clock: pCal?.clock ?? null
            }
          : null,
        decision: typeof t.decision_id === 'string' ? (decisionsById.get(t.decision_id) ?? null) : null,
        attempts: attemptsByTurn.get(turnId) ?? [],
        committed_events: eventsByTurn.get(turnId) ?? [],
        candidates: candidatesByTurn.get(turnId) ?? []
      });
    });

  return {
    source: Capacitor.getPlatform() === 'ios' ? 'ios_sqlite_readonly' : 'android_sqlite_readonly',
    collected_at: new Date().toISOString(),
    campaign: sanitizeDiagnosticObject({
      campaign_id: String(campaign.campaign_id ?? safeId),
      title: String(campaign.title ?? ''),
      story_version: String(campaign.story_version ?? STORY_VERSION),
      active_branch_id: String(campaign.active_branch_id ?? ''),
      session_revision: Number(campaign.session_revision ?? 0),
      updated_at: typeof campaign.updated_at === 'string' ? campaign.updated_at : null
    }),
    seen_cg_asset_ids: exposureRows.map((r) => String(r.asset_id)).filter(Boolean),
    branches,
    active_branch_state: activeBranch?.state_summary ?? null,
    turns,
    attempts_with_reasons: allAttempts.filter((a) => Boolean(a.has_internal_reason) || a.status === 'failed'),
    host_console_logs: []
  };
}

function sanitizeBundleAttemptRecord(
  raw: SqliteAttemptDiagnosticRecord
): SqliteAttemptDiagnosticRecord {
  const diagnostics = sanitizeAttemptDiagnostics(raw.diagnostics);
  return {
    generation_attempt_id: String(raw.generation_attempt_id ?? ''),
    turn_id: String(raw.turn_id ?? ''),
    status: String(raw.status ?? ''),
    has_internal_reason: Boolean(raw.has_internal_reason),
    ...(diagnostics ? { diagnostics } : {})
  };
}

function sanitizeHostDiagnosticBundle(bundle: SqliteDiagnosticBundle): SqliteDiagnosticBundle {
  return {
    ...bundle,
    turns: Array.isArray(bundle.turns)
      ? bundle.turns.map((turn) => ({
          ...turn,
          attempts: Array.isArray(turn.attempts)
            ? turn.attempts.map(sanitizeBundleAttemptRecord)
            : []
        }))
      : [],
    attempts_with_reasons: Array.isArray(bundle.attempts_with_reasons)
      ? bundle.attempts_with_reasons.map(sanitizeBundleAttemptRecord)
      : []
  };
}

/**
 * Fetches read-only SQLite diagnostics from the active host (Android / Electron / Vite Dev).
 * Returns null gracefully in offline demo fixture mode.
 */
export async function fetchHostSqliteDiagnostics(
  campaignId: string
): Promise<SqliteDiagnosticBundle | null> {
  if (!campaignId || campaignId.startsWith('cmp_')) return null;

  if (isCapacitorNativeHostReady()) {
    try {
      await getOrCreateMobileEngineRuntime();
      const sqlite = getMobileSqliteDriver();
      if (!sqlite) return null;
      return await collectDiagnosticsFromMobileSqlite(sqlite, campaignId);
    } catch {
      return null;
    }
  }

  const desktop = getDesktopBridge();
  if (desktop?.exportDiagnostics) {
    try {
      const res = await desktop.exportDiagnostics(campaignId);
      if (res?.ok && res.data) {
        return sanitizeHostDiagnosticBundle(res.data as SqliteDiagnosticBundle);
      }
      return null;
    } catch {
      return null;
    }
  }

  try {
    const res = await fetch(`/_local-engine/diagnostics?campaignId=${encodeURIComponent(campaignId)}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { ok?: boolean; data?: SqliteDiagnosticBundle };
    return json.ok && json.data ? sanitizeHostDiagnosticBundle(json.data) : null;
  } catch {
    return null;
  }
}
