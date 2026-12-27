/**
 * Dependency-free diagnostic sanitization, xl_attempts.diagnostics whitelist filter,
 * and restart-persisting client sync/lifecycle/display-latency trace store.
 *
 * SECURITY:
 * - Strict whitelist for xl_attempts.diagnostics (zero raw passthrough).
 * - Never records or persists raw user input, story prose, API keys, internal reasons,
 *   or GM notes.
 * - Scopes all campaign events by campaign_id so exporting or switching campaigns
 *   never leaks cross-campaign data.
 */

export type AttemptDiagnosticStage =
  | 'context'
  | 'writing'
  | 'extracting'
  | 'validating'
  | 'repairing'
  | 'commit'
  | 'done';

export type AttemptDiagnosticFailure =
  | 'timeout'
  | 'http'
  | 'network'
  | 'empty'
  | 'truncated'
  | 'format'
  | 'context'
  | 'validation'
  | 'storage'
  | 'cancelled'
  | 'unknown';

export type AttemptDiagnosticModel = 'astra' | 'glm' | 'flash' | 'other';

export interface AttemptDiagnosticStep {
  stage: AttemptDiagnosticStage;
  at_ms: number;
  http_status?: number;
  model?: AttemptDiagnosticModel;
}

export interface AttemptDiagnostics {
  started_at?: string;
  finished_at?: string;
  elapsed_ms?: number;
  writer_requests?: number;
  extractor_requests?: number;
  used_fallback?: boolean;
  http_status?: number;
  stage?: AttemptDiagnosticStage;
  failure?: AttemptDiagnosticFailure;
  steps?: AttemptDiagnosticStep[];
}

export type DiagnosticTraceCategory =
  | 'command'
  | 'stage'
  | 'sync'
  | 'display'
  | 'engine_warn'
  | 'runtime_error'
  | 'lifecycle';

export interface DiagnosticTraceEntry {
  at: string;
  level: 'info' | 'warn' | 'error';
  category: DiagnosticTraceCategory;
  campaign_id?: string | null;
  message: string;
  meta?: Record<string, unknown>;
}

const ALLOWED_ATTEMPT_STAGES: ReadonlySet<string> = new Set<AttemptDiagnosticStage>([
  'context',
  'writing',
  'extracting',
  'validating',
  'repairing',
  'commit',
  'done'
]);

const ALLOWED_ATTEMPT_FAILURES: ReadonlySet<string> = new Set<AttemptDiagnosticFailure>([
  'timeout',
  'http',
  'network',
  'empty',
  'truncated',
  'format',
  'context',
  'validation',
  'storage',
  'cancelled',
  'unknown'
]);

const ALLOWED_ATTEMPT_MODELS: ReadonlySet<string> = new Set<AttemptDiagnosticModel>([
  'astra',
  'glm',
  'flash',
  'other'
]);

const MAX_ATTEMPT_STEPS = 24;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 40 &&
    ISO_TIMESTAMP_RE.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function isNonNegativeInt(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    Number.isSafeInteger(value)
  );
}

function isValidHttpStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;
}

/**
 * Strictly whitelists SQLite `xl_attempts.diagnostics` fields.
 * Never passes through raw objects, error text, internal reasons, prompts, or notes.
 */
export function sanitizeAttemptDiagnostics(raw: unknown): AttemptDiagnostics | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: AttemptDiagnostics = {};

  if (isValidIsoTimestamp(src.started_at)) {
    out.started_at = src.started_at;
  }
  if (isValidIsoTimestamp(src.finished_at)) {
    out.finished_at = src.finished_at;
  }
  if (isNonNegativeInt(src.elapsed_ms)) {
    out.elapsed_ms = src.elapsed_ms;
  }
  if (isNonNegativeInt(src.writer_requests)) {
    out.writer_requests = src.writer_requests;
  }
  if (isNonNegativeInt(src.extractor_requests)) {
    out.extractor_requests = src.extractor_requests;
  }
  if (typeof src.used_fallback === 'boolean') {
    out.used_fallback = src.used_fallback;
  }
  if (isValidHttpStatus(src.http_status)) {
    out.http_status = src.http_status;
  }
  if (typeof src.stage === 'string' && ALLOWED_ATTEMPT_STAGES.has(src.stage)) {
    out.stage = src.stage as AttemptDiagnosticStage;
  }
  if (typeof src.failure === 'string' && ALLOWED_ATTEMPT_FAILURES.has(src.failure)) {
    out.failure = src.failure as AttemptDiagnosticFailure;
  }
  if (Array.isArray(src.steps)) {
    const steps: AttemptDiagnosticStep[] = [];
    for (const item of src.steps) {
      if (steps.length >= MAX_ATTEMPT_STEPS) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const stepObj = item as Record<string, unknown>;
      if (typeof stepObj.stage !== 'string' || !ALLOWED_ATTEMPT_STAGES.has(stepObj.stage)) {
        continue;
      }
      if (!isNonNegativeInt(stepObj.at_ms)) continue;
      const cleanStep: AttemptDiagnosticStep = {
        stage: stepObj.stage as AttemptDiagnosticStage,
        at_ms: stepObj.at_ms
      };
      if (isValidHttpStatus(stepObj.http_status)) {
        cleanStep.http_status = stepObj.http_status;
      }
      if (typeof stepObj.model === 'string' && ALLOWED_ATTEMPT_MODELS.has(stepObj.model)) {
        cleanStep.model = stepObj.model as AttemptDiagnosticModel;
      }
      steps.push(cleanStep);
    }
    out.steps = steps;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

const SECRET_REGEXES = [
  /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
  /\b(AIza[0-9A-Za-z_-]{20,})\b/g,
  /(Bearer\s+)[A-Za-z0-9._-]{16,}/gi,
  /((?:api[_-]?key|authorization|x-api-key|x-goog-api-key)\s*[:=]\s*["']?)[A-Za-z0-9._-]{12,}/gi
];

export function redactSensitiveText(input: string): string {
  let out = input;
  for (const pat of SECRET_REGEXES) {
    out = out.replace(pat, (match, prefix) => {
      if (typeof prefix === 'string' && prefix.length < match.length) {
        return `${prefix}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return out;
}

export function sanitizeDiagnosticObject<T>(value: T): T {
  if (typeof value === 'string') return redactSensitiveText(value) as T;
  if (Array.isArray(value)) return value.map((item) => sanitizeDiagnosticObject(item)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/api[_-]?key|secret|passphrase|password|token|authorization/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeDiagnosticObject(v);
      }
    }
    return out as T;
  }
  return value;
}

const TRACE_STORAGE_KEY = 'xueluo_diag_trace_v2';
const MAX_ENTRIES = 400;
const MAX_PERSISTED_ENTRIES = 160;
const MAX_TRACE_MESSAGE_LEN = 120;
const MAX_META_STRING_LEN = 80;

const PERSISTABLE_CATEGORIES: ReadonlySet<DiagnosticTraceCategory> = new Set([
  'command',
  'stage',
  'sync',
  'display',
  'lifecycle'
]);

const FORBIDDEN_TRACE_META_KEY_RE =
  /api[_-]?key|secret|passphrase|password|token|authorization|text_preview|user_input|raw_output|internal_reason|prompt|reflection|notes|draft|until|error_text|(^|_)text$|(^|_)message$|(^|_)body$|(^|_)content$|(^|_)title$/i;

const VALID_LEVELS: ReadonlySet<string> = new Set(['info', 'warn', 'error']);
const VALID_CATEGORIES: ReadonlySet<string> = new Set([
  'command',
  'stage',
  'sync',
  'display',
  'engine_warn',
  'runtime_error',
  'lifecycle'
]);

let traceBuffer: DiagnosticTraceEntry[] = [];
let hydratedFromStorage = false;
let activeCampaignScope: string | null = null;

function sanitizeTraceMeta(meta: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (FORBIDDEN_TRACE_META_KEY_RE.test(k)) continue;
    if (v === null || typeof v === 'boolean') {
      out[k] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    } else if (typeof v === 'string') {
      out[k] = redactSensitiveText(v).slice(0, MAX_META_STRING_LEN);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeCampaignId(id: string | null | undefined): string | null {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (!trimmed || trimmed.length > 128) return null;
  return /^[a-zA-Z0-9_-]+$/.test(trimmed) ? trimmed : null;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // ignore unavailable storage
  }
  return null;
}

function parsePersistedEntries(raw: string | null): DiagnosticTraceEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const list: DiagnosticTraceEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const obj = item as Record<string, unknown>;
      if (!isValidIsoTimestamp(obj.at)) continue;
      if (typeof obj.level !== 'string' || !VALID_LEVELS.has(obj.level)) continue;
      if (typeof obj.category !== 'string' || !VALID_CATEGORIES.has(obj.category)) continue;
      if (!PERSISTABLE_CATEGORIES.has(obj.category as DiagnosticTraceCategory)) continue;
      if (typeof obj.message !== 'string' || !obj.message.trim()) continue;
      const cleanMeta = sanitizeTraceMeta(
        obj.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta)
          ? (obj.meta as Record<string, unknown>)
          : undefined
      );
      list.push({
        at: obj.at,
        level: obj.level as DiagnosticTraceEntry['level'],
        category: obj.category as DiagnosticTraceCategory,
        campaign_id: normalizeCampaignId(obj.campaign_id as string | null | undefined),
        message: redactSensitiveText(obj.message).slice(0, MAX_TRACE_MESSAGE_LEN),
        ...(cleanMeta ? { meta: cleanMeta } : {})
      });
    }
    return list.slice(-MAX_PERSISTED_ENTRIES);
  } catch {
    return [];
  }
}

function ensureHydrated(): void {
  if (hydratedFromStorage) return;
  hydratedFromStorage = true;
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const loaded = parsePersistedEntries(storage.getItem(TRACE_STORAGE_KEY));
    if (loaded.length > 0) {
      traceBuffer = [...loaded, ...traceBuffer].slice(-MAX_ENTRIES);
    }
  } catch {
    // ignore storage read error
  }
}

function persistTraceBuffer(): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const persistable = traceBuffer
      .filter((entry) => PERSISTABLE_CATEGORIES.has(entry.category))
      .slice(-MAX_PERSISTED_ENTRIES);
    storage.setItem(TRACE_STORAGE_KEY, JSON.stringify(persistable));
  } catch {
    // ignore quota/private-mode storage errors
  }
}

export function setDiagnosticActiveCampaign(campaignId: string | null | undefined): void {
  activeCampaignScope = normalizeCampaignId(campaignId);
}

export function getDiagnosticActiveCampaign(): string | null {
  return activeCampaignScope;
}

export function recordDiagnosticEvent(
  category: DiagnosticTraceCategory,
  message: string,
  meta?: Record<string, unknown>,
  level: DiagnosticTraceEntry['level'] = 'info',
  campaignId?: string | null
): void {
  ensureHydrated();
  const resolvedCampaignId =
    campaignId === undefined ? activeCampaignScope : normalizeCampaignId(campaignId);
  const cleanMeta = sanitizeTraceMeta(meta);
  const entry: DiagnosticTraceEntry = {
    at: new Date().toISOString(),
    level,
    category,
    campaign_id: resolvedCampaignId,
    message: redactSensitiveText(message).slice(0, MAX_TRACE_MESSAGE_LEN),
    ...(cleanMeta ? { meta: cleanMeta } : {})
  };
  traceBuffer.push(entry);
  if (traceBuffer.length > MAX_ENTRIES) {
    traceBuffer.splice(0, traceBuffer.length - MAX_ENTRIES);
  }
  if (PERSISTABLE_CATEGORIES.has(category)) {
    persistTraceBuffer();
  }
}

/**
 * Returns sanitized trace entries isolated to the target campaign + app-global events.
 * Never returns entries belonging to a different campaign (prevents cross-campaign leakage).
 */
export function getDiagnosticTrace(campaignId?: string | null): DiagnosticTraceEntry[] {
  ensureHydrated();
  const scope = campaignId === undefined ? activeCampaignScope : normalizeCampaignId(campaignId);
  return traceBuffer
    .filter((entry) => {
      if (entry.campaign_id == null) return true;
      return scope !== null && entry.campaign_id === scope;
    })
    .map((entry) => ({
      ...entry,
      ...(entry.meta ? { meta: { ...entry.meta } } : {})
    }));
}

/**
 * Removes persisted and in-memory trace entries for a deleted campaign.
 */
export function clearCampaignDiagnosticTrace(campaignId: string): void {
  ensureHydrated();
  const target = normalizeCampaignId(campaignId);
  if (!target) return;
  traceBuffer = traceBuffer.filter((entry) => entry.campaign_id !== target);
  if (activeCampaignScope === target) {
    activeCampaignScope = null;
  }
  persistTraceBuffer();
}

/**
 * Resets in-memory state and re-hydrates from persistent storage (used in offline tests
 * to simulate app restart).
 */
export function reloadPersistedDiagnosticTraceForTest(): void {
  traceBuffer = [];
  hydratedFromStorage = false;
  activeCampaignScope = null;
  ensureHydrated();
}
