/**
 * Read-only SQLite diagnostic snapshot collector for playtest debugging & optimization.
 *
 * Strictly NEVER reads `xl_settings` or `SecretStore`, and runs defensive secret
 * redaction over all exported text so API keys/tokens can never leave the device.
 */

const SECRET_PATTERNS = [
  /\b(sk-[A-Za-z0-9_-]{16,})\b/g,
  /\b(AIza[0-9A-Za-z_-]{20,})\b/g,
  /(Bearer\s+)[A-Za-z0-9._-]{16,}/gi,
  /((?:api[_-]?key|authorization|x-api-key|x-goog-api-key)\s*[:=]\s*["']?)[A-Za-z0-9._-]{12,}/gi
];

export function redactSecrets(input) {
  if (typeof input !== 'string') return input;
  let out = input;
  for (const pat of SECRET_PATTERNS) {
    out = out.replace(pat, (match, prefix) => {
      if (typeof prefix === 'string' && prefix.length < match.length) {
        return `${prefix}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return out;
}

export function sanitizeValue(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/api[_-]?key|secret|passphrase|password|token|authorization/i.test(k)) {
        out[k] = '[REDACTED]';
        continue;
      }
      out[k] = sanitizeValue(v);
    }
    return out;
  }
  return value;
}

const ALLOWED_ATTEMPT_STAGES = new Set([
  'context',
  'writing',
  'extracting',
  'validating',
  'repairing',
  'commit',
  'done'
]);

const ALLOWED_ATTEMPT_FAILURES = new Set([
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

const ALLOWED_ATTEMPT_MODELS = new Set(['astra', 'glm', 'flash', 'other']);
const MAX_ATTEMPT_STEPS = 24;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidIsoTimestamp(value) {
  return (
    typeof value === 'string' &&
    value.length <= 40 &&
    ISO_TIMESTAMP_RE.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function isNonNegativeInt(value) {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    Number.isSafeInteger(value)
  );
}

function isValidHttpStatus(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;
}

/**
 * Strictly whitelists optional `xl_attempts.diagnostics` fields.
 * Never passes through unknown fields, error text, internal reasons, prompts, or notes.
 */
export function sanitizeAttemptDiagnostics(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};

  if (isValidIsoTimestamp(raw.started_at)) {
    out.started_at = raw.started_at;
  }
  if (isValidIsoTimestamp(raw.finished_at)) {
    out.finished_at = raw.finished_at;
  }
  if (isNonNegativeInt(raw.elapsed_ms)) {
    out.elapsed_ms = raw.elapsed_ms;
  }
  if (isNonNegativeInt(raw.writer_requests)) {
    out.writer_requests = raw.writer_requests;
  }
  if (isNonNegativeInt(raw.extractor_requests)) {
    out.extractor_requests = raw.extractor_requests;
  }
  if (typeof raw.used_fallback === 'boolean') {
    out.used_fallback = raw.used_fallback;
  }
  if (isValidHttpStatus(raw.http_status)) {
    out.http_status = raw.http_status;
  }
  if (typeof raw.stage === 'string' && ALLOWED_ATTEMPT_STAGES.has(raw.stage)) {
    out.stage = raw.stage;
  }
  if (typeof raw.failure === 'string' && ALLOWED_ATTEMPT_FAILURES.has(raw.failure)) {
    out.failure = raw.failure;
  }
  if (Array.isArray(raw.steps)) {
    const steps = [];
    for (const item of raw.steps) {
      if (steps.length >= MAX_ATTEMPT_STEPS) break;
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (typeof item.stage !== 'string' || !ALLOWED_ATTEMPT_STAGES.has(item.stage)) continue;
      if (!isNonNegativeInt(item.at_ms)) continue;
      const cleanStep = {
        stage: item.stage,
        at_ms: item.at_ms
      };
      if (isValidHttpStatus(item.http_status)) {
        cleanStep.http_status = item.http_status;
      }
      if (typeof item.model === 'string' && ALLOWED_ATTEMPT_MODELS.has(item.model)) {
        cleanStep.model = item.model;
      }
      steps.push(cleanStep);
    }
    out.steps = steps;
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

function safeJsonParse(raw) {
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Strict public-only whitelist for player-facing diagnostic events.
 * Strips internal GM notes, unpublicized NPC knowledge, reflection text,
 * mansion private talk summaries, and gate/message payloads.
 */
function sanitizeDiagnosticEvent(ev) {
  if (!ev || typeof ev !== 'object') return { type: 'unknown' };
  const type = String(ev.type ?? 'unknown');
  switch (type) {
    case 'time_elapsed':
      return { type, minutes: typeof ev.minutes === 'number' ? ev.minutes : null };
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
}

function summarizePublicWall(wall) {
  if (!wall || typeof wall !== 'object') return null;
  if (!wall.discovered_at) {
    return { discovered: false, discovered_at: null, opened_at: null };
  }
  return {
    discovered: true,
    discovered_at: wall.discovered_at ?? null,
    opened_at: wall.opened_at ?? null
  };
}

function summarizeWorldState(state) {
  if (!state || typeof state !== 'object') return null;
  const cal = state.calendar && typeof state.calendar === 'object' ? state.calendar : null;
  return sanitizeValue({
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
    facts_count: Array.isArray(state.facts) ? state.facts.length : 0,
    recent_facts: Array.isArray(state.facts) ? state.facts.slice(-30) : [],
    shared_knowledge_count: Array.isArray(state.shared_knowledge) ? state.shared_knowledge.length : 0,
    character_notes_count: Array.isArray(state.reflection) ? state.reflection.length : 0,
    inventory: Array.isArray(state.inventory) ? state.inventory : [],
    calendar: cal
      ? {
          clock: cal.clock ?? null,
          first_entry: cal.first_entry ?? null,
          recognized_pianpian: Boolean(cal.recognized_pianpian),
          disguised_residence_visit: Boolean(cal.disguised_residence_visit),
          wall: summarizePublicWall(cal.wall),
          milestones_count:
            cal.milestones && typeof cal.milestones === 'object'
              ? Object.keys(cal.milestones).length
              : 0
        }
      : null,
    ending: state.ending ?? null
  });
}

/**
 * Queries read-only campaign diagnostics from a SqliteDriver instance.
 * Never reads `xl_settings` or any credentials table.
 */
export async function collectSqliteCampaignDiagnostics(sqlite, campaignId, hostLogs = []) {
  const safeId = String(campaignId || '').trim();
  if (!safeId) {
    return {
      ok: false,
      error: 'campaignId is required'
    };
  }

  const campaignRows = await sqlite.query('SELECT payload FROM xl_campaigns WHERE id = ?', [
    safeId
  ]);
  const campaign = campaignRows[0] ? safeJsonParse(campaignRows[0].payload) : null;
  if (!campaign) {
    return {
      ok: false,
      error: `Campaign not found: ${safeId}`
    };
  }

  const [branchRows, turnRows, attemptRows, decisionRows, candidateRows, eventRows, exposureRows] =
    await Promise.all([
      sqlite.query('SELECT rowid, payload FROM xl_branches WHERE campaign_id = ? ORDER BY rowid ASC', [
        safeId
      ]),
      sqlite.query('SELECT rowid, payload FROM xl_turns WHERE campaign_id = ? ORDER BY rowid ASC', [
        safeId
      ]),
      sqlite.query(
        'SELECT rowid, payload FROM xl_attempts WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite.query(
        'SELECT rowid, payload FROM xl_decisions WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite.query(
        'SELECT rowid, payload FROM xl_candidates WHERE campaign_id = ? ORDER BY rowid ASC',
        [safeId]
      ),
      sqlite.query('SELECT rowid, payload FROM xl_events WHERE campaign_id = ? ORDER BY rowid ASC', [
        safeId
      ]),
      sqlite
        .query('SELECT asset_id FROM xl_exposures WHERE campaign_id = ?', [safeId])
        .catch(() => [])
    ]);

  const branches = branchRows
    .map((r) => safeJsonParse(r.payload))
    .filter(Boolean)
    .map((b) => ({
      branch_id: b.branch_id,
      label: b.label,
      parent_branch_id: b.parent_branch_id,
      fork_turn_id: b.fork_turn_id,
      head_turn_id: b.head_turn_id,
      pending_turn_id: b.pending_turn_id,
      state_version: b.state_version,
      history_length: Array.isArray(b.history) ? b.history.length : 0,
      history_candidate_ids: Array.isArray(b.history) ? b.history : [],
      state_summary: summarizeWorldState(b.state)
    }));

  const activeBranch =
    branches.find((b) => b.branch_id === campaign.active_branch_id) ?? branches[0] ?? null;

  const attemptsByTurn = new Map();
  const allAttempts = attemptRows
    .map((r) => safeJsonParse(r.payload))
    .filter(Boolean)
    .map((a) => {
      const diagnostics = sanitizeAttemptDiagnostics(a.diagnostics);
      return sanitizeValue({
        generation_attempt_id: a.generation_attempt_id,
        turn_id: a.turn_id,
        status: a.status,
        has_internal_reason: Boolean(a.internal_reason),
        ...(diagnostics ? { diagnostics } : {})
      });
    });
  for (const a of allAttempts) {
    const list = attemptsByTurn.get(a.turn_id) ?? [];
    list.push(a);
    attemptsByTurn.set(a.turn_id, list);
  }

  const decisionsById = new Map();
  for (const row of decisionRows) {
    const d = safeJsonParse(row.payload);
    if (!d) continue;
    decisionsById.set(
      d.decision_id,
      sanitizeValue({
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

  const adoptedIdsByTurn = new Map();
  for (const row of turnRows) {
    const t = safeJsonParse(row.payload);
    if (t?.turn_id && t?.adopted_id) {
      adoptedIdsByTurn.set(t.turn_id, t.adopted_id);
    }
  }

  const candidatesByTurn = new Map();
  for (const row of candidateRows) {
    const c = safeJsonParse(row.payload);
    if (!c) continue;
    // Only include officially adopted candidates in player-facing diagnostics (never un-adopted drafts)
    const adoptedId = adoptedIdsByTurn.get(c.turn_id);
    if (!adoptedId || c.candidate_id !== adoptedId || !c.ever_adopted) continue;
    const item = sanitizeValue({
      candidate_id: c.candidate_id,
      turn_id: c.turn_id,
      branch_id: c.branch_id,
      kind: c.kind,
      ever_adopted: Boolean(c.ever_adopted),
      events: Array.isArray(c.events) ? c.events.map(sanitizeDiagnosticEvent) : [],
      cues: Array.isArray(c.cues)
        ? c.cues.map((cue) => ({
            channel: cue.channel,
            action: cue.action,
            asset_id: cue.asset_id,
            visibility_mode: cue.visibility_mode,
            timing: cue.timing
          }))
        : [],
      blocks: Array.isArray(c.blocks)
        ? c.blocks.map((blk) => ({
            block_id: blk.block_id,
            kind: blk.kind,
            speaker: blk.speaker ?? null,
            text: blk.text
          }))
        : [],
      result_state_brief: c.result_state
        ? {
            scene: c.result_state.scene ?? null,
            location: c.result_state.location ?? null,
            visibility: c.result_state.visibility ?? null,
            identity_known: Boolean(c.result_state.identity_known),
            relationships: c.result_state.relationships ?? null,
            response_point: c.result_state.response_point ?? null,
            clock: c.result_state.calendar?.clock ?? null
          }
        : null
    });
    const list = candidatesByTurn.get(c.turn_id) ?? [];
    list.push(item);
    candidatesByTurn.set(c.turn_id, list);
  }

  const eventsByTurn = new Map();
  for (const row of eventRows) {
    const e = safeJsonParse(row.payload);
    if (!e) continue;
    const list = eventsByTurn.get(e.turn_id) ?? [];
    list.push(
      sanitizeValue({
        seq: e.seq,
        state_version: e.state_version,
        candidate_id: e.candidate_id,
        event: sanitizeDiagnosticEvent(e.event)
      })
    );
    eventsByTurn.set(e.turn_id, list);
  }

  const turns = turnRows
    .map((r, idx) => ({ order: idx + 1, row: safeJsonParse(r.payload) }))
    .filter((x) => Boolean(x.row))
    .map(({ order, row: t }) =>
      sanitizeValue({
        seq: order,
        turn_id: t.turn_id,
        branch_id: t.branch_id,
        phase: t.phase,
        command_type: t.command?.command_type ?? null,
        command_payload: t.command?.payload ?? null,
        adopted_id: t.adopted_id ?? null,
        response_point: t.response_point ?? null,
        error: t.error ?? null,
        fate: t.fate ?? null,
        parent_state_brief: t.parent_state
          ? {
              scene: t.parent_state.scene ?? null,
              location: t.parent_state.location ?? null,
              visibility: t.parent_state.visibility ?? null,
              identity_known: Boolean(t.parent_state.identity_known),
              relationships: t.parent_state.relationships ?? null,
              clock: t.parent_state.calendar?.clock ?? null
            }
          : null,
        decision: t.decision_id ? (decisionsById.get(t.decision_id) ?? null) : null,
        attempts: attemptsByTurn.get(t.turn_id) ?? [],
        committed_events: eventsByTurn.get(t.turn_id) ?? [],
        candidates: candidatesByTurn.get(t.turn_id) ?? []
      })
    );

  return {
    ok: true,
    data: {
      source: 'sqlite_readonly',
      collected_at: new Date().toISOString(),
      campaign: sanitizeValue({
        campaign_id: campaign.campaign_id,
        title: campaign.title,
        story_version: campaign.story_version,
        active_branch_id: campaign.active_branch_id,
        session_revision: campaign.session_revision,
        updated_at: campaign.updated_at ?? null
      }),
      seen_cg_asset_ids: exposureRows.map((r) => String(r.asset_id)).filter(Boolean),
      branches,
      active_branch_state: activeBranch?.state_summary ?? null,
      turns,
      attempts_with_reasons: allAttempts.filter((a) => Boolean(a.has_internal_reason) || a.status === 'failed'),
      host_console_logs: sanitizeValue(hostLogs.slice(-200))
    }
  };
}
