import { CgAssetIdSchema, ResponsePointSchema, SceneMetaSchema, StoryBlockSchema, type StoryBlock, StreamEventSchema,
  VisibilitySchema, type StreamEvent } from "@xueluo/contracts/public";
import { FateRecordSchema, StoryMomentSchema, WorldEventSchema, type FateRecord } from "@xueluo/contracts/internal";
import type { SqliteTx } from "@xueluo/contracts/ports";
import { storageTables, type StorageTable } from "../../migrations/001-story-storage";
import { storyVersion } from "../retrieval/manifest";
import { encode, identifier, object, requireTable, validateCampaign, validateRow } from "./records";
import { isLegacyOperation, updateOperationDisplays } from "./legacy-display.js";

export interface Entry { id: string; value: unknown }
export interface Exposure { asset_id: string; cue_id: string }

export class StoryTransaction {
  private activity: string | undefined;
  constructor(private readonly db: SqliteTx) {}

  private async one<T>(sql: string, params: unknown[]): Promise<T | null> {
    const rows = await this.db.query<{payload: string}>(sql, params);
    return rows.length ? JSON.parse(rows[0]!.payload) as T : null;
  }

  getCampaign<T>(cid: string): Promise<T | null> {
    return this.one<T>("SELECT payload FROM xl_campaigns WHERE id=?", [cid]);
  }

  async putCampaign<T>(cid: string, value: T): Promise<void> {
    validateCampaign(value, cid);
    const stored = object(value);
    await this.db.run("INSERT INTO xl_campaigns(id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      [cid, encode(stored.updated_at === undefined ? { ...stored, updated_at: await this.activityTime() } : stored)]);
  }

  /** Writers serialize, so commits in the same millisecond still sort in write order. */
  async activityTime(): Promise<string> {
    if (!this.activity) {
      const [last] = await this.db.query<{ latest: string | null }>(
        "SELECT MAX(json_extract(payload,'$.updated_at')) AS latest FROM xl_campaigns");
      const previous = last?.latest ? Date.parse(last.latest) : 0;
      this.activity = new Date(Math.max(Date.now(), previous + 1)).toISOString();
    }
    return this.activity;
  }

  async listCampaigns<T>(): Promise<T[]> {
    const rows = await this.db.query<{payload: string}>(
      "SELECT payload FROM xl_campaigns ORDER BY json_extract(payload,'$.updated_at') DESC, rowid DESC");
    return rows.map(row => JSON.parse(row.payload) as T);
  }

  async deleteCampaign(cid: string): Promise<boolean> {
    // The campaign/branch/turn graph has deferred cyclic FKs. Every scoped table
    // is removed together under the driver's write reservation; settings and
    // the release manifest have no campaign ownership.
    for (const table of [...storageTables, "exposures", "outbox"]) {
      await this.db.run(`DELETE FROM xl_${table} WHERE campaign_id=?`, [cid]);
    }
    return (await this.db.run("DELETE FROM xl_campaigns WHERE id=?", [cid])).changes === 1;
  }

  async contentHash(): Promise<string> {
    const [release] = await this.db.query<{content_hash: string}>(
      "SELECT content_hash FROM xl_story_releases WHERE story_version=?", [storyVersion]);
    if (!release) throw new Error("Missing story release");
    return release.content_hash;
  }

  async get<T>(table: StorageTable, cid: string, id: string): Promise<T | null> {
    requireTable(table);
    const row = await this.one<T>(`SELECT payload FROM xl_${table} WHERE campaign_id=? AND id=?`, [cid, id]);
    if (table !== "operations" || row === null) return row;
    const result = object(object(row).result);
    if (result.ok !== true) return row;
    const snap = object(result.snapshot);
    const branchId = identifier(snap.branch_id);
    const branch = await this.get("branches", cid, branchId);
    const turnId = snap.turn_id === null ? null : identifier(snap.turn_id);
    const turn = turnId ? await this.get<Record<string, unknown>>("turns", cid, turnId) : null;
    const blocks = Array.isArray(snap.latest_blocks) ? snap.latest_blocks : [];
    const visible = blocks.length ? object(blocks[blocks.length - 1]).candidate_id : null;
    const prior = Array.isArray(turn?.parent_history) ? turn.parent_history.at(-1) : null;
    const history = {
      branches: branch ? [{ id: branchId, value: branch }] : [],
      turns: turnId && turn ? [{ id: turnId, value: turn }] : [],
      candidates: [] as Entry[],
    };
    for (const candidateId of new Set([visible, prior])) {
      if (!candidateId) continue;
      const key = identifier(candidateId);
      const candidate = await this.get("candidates", cid, key);
      if (candidate) history.candidates.push({ id: key, value: candidate });
    }
    const notificationRows = await this.db.query<{payload: string}>(
      "SELECT payload FROM xl_outbox WHERE campaign_id=? AND json_extract(payload,'$.type')='cg_exposed' ORDER BY cursor", [cid]);
    const events = notificationRows.map(event => StreamEventSchema.parse(JSON.parse(event.payload)));
    const [updated] = updateOperationDisplays([{ id, value: row }], history, await this.exposures(cid), events);
    if (isLegacyOperation(row)) await this.put("operations", cid, id, updated!.value);
    return updated!.value as T;
  }

  async put<T>(table: StorageTable, cid: string, id: string, value: T): Promise<void> {
    validateRow(table, value, cid, id);
    await this.db.run(`INSERT INTO xl_${table}(campaign_id,id,payload) VALUES (?,?,?)
      ON CONFLICT(campaign_id,id) DO UPDATE SET payload=excluded.payload`, [cid, id, encode(value)]);
  }

  latestTracedAttempt<T>(campaignId: string): Promise<T | null> {
    return this.one<T>(
      // Forked prose belongs to its source branch. Never attach its private
      // request to a new branch, even when the fork shares the same head turn.
      `SELECT a.payload FROM xl_attempts a
       JOIN xl_campaigns c ON c.id=a.campaign_id
       WHERE a.campaign_id=? AND json_extract(a.payload, '$.prompt_trace.branch_id')=c.active_branch_id
       ORDER BY a.rowid DESC LIMIT 1`,
      [campaignId],
    );
  }

  async candidateEventIds(cid: string, branchId: string, turnId: string, candidateId: string): Promise<Map<number, string>> {
    const rows = await this.db.query<{ id: string; seq: number }>(
      `SELECT id, json_extract(payload,'$.seq') AS seq FROM xl_events
       WHERE campaign_id=? AND branch_id=? AND turn_id=? AND candidate_id=?
       ORDER BY json_extract(payload,'$.state_version'), rowid`, [cid, branchId, turnId, candidateId]);
    return new Map(rows.map(row => [row.seq, row.id]));
  }

  async entries(table: StorageTable, cid: string): Promise<Entry[]> {
    requireTable(table);
    const rows = await this.db.query<{id: string; payload: string}>(
      `SELECT id,payload FROM xl_${table} WHERE campaign_id=? ORDER BY rowid`, [cid]);
    return rows.map(row => ({ id: row.id, value: JSON.parse(row.payload) as unknown }));
  }

  // Read the ordered parent chain in one pass, without materializing each
  // historical world snapshot. Keep the candidate and turn binding on every
  // block. A sibling can also have ever_adopted=true, so this join is vital.
  async adoptedStory(cid: string, history: readonly string[]) {
    if (!history.length) return [];
    const rows = await this.db.query<{ id: string; turn_id: string; blocks: string; events: string;
      clock: string | null; location_label: string | null; visibility: string; point: string }>(
      `SELECT c.id, c.turn_id, json_extract(c.payload,'$.blocks') AS blocks,
              json_extract(c.payload,'$.events') AS events,
              json_extract(c.payload,'$.result_state.calendar.clock') AS clock,
              json_extract(c.payload,'$.result_state.scene.location_label') AS location_label,
              json_extract(c.payload,'$.result_state.visibility') AS visibility,
              json_extract(c.payload,'$.result_state.response_point') AS point
       FROM json_each(?) adopted
       JOIN xl_candidates c ON c.campaign_id=? AND c.id=adopted.value
       WHERE json_extract(c.payload,'$.ever_adopted')=1 AND json_extract(c.payload,'$.kind')='result'
       ORDER BY adopted.key`, [JSON.stringify(history), cid]);
    if (rows.length !== history.length) throw new Error("Incomplete adopted parent chain");
    return rows.flatMap((row, i) => {
      const blocks = StoryBlockSchema.array().parse(JSON.parse(row.blocks));
      if (row.id !== history[i] || blocks.some(b => b.candidate_id !== row.id || b.turn_id !== row.turn_id)) {
        throw new Error("Inconsistent adopted story block");
      }
      if (blocks.some(b => b.kind === "ooc_question" || b.kind === "ooc_answer")) return [];
      return [{ candidate_id: row.id, blocks, events: WorldEventSchema.array().parse(JSON.parse(row.events)),
        clock: row.clock ? StoryMomentSchema.parse(JSON.parse(row.clock)) : null,
        location_label: row.location_label == null ? undefined : SceneMetaSchema.shape.location_label.parse(row.location_label),
        visibility: VisibilitySchema.parse(row.visibility), point: ResponsePointSchema.parse(JSON.parse(row.point)) }];
    });
  }

  // Only load public blocks, in this branch's order. A candidate also carries
  // an entire historical world snapshot, which must not cross the mobile bridge.
  async displayedCandidates(cid: string, ids: readonly string[]) {
    if (!ids.length) return [];
    const rows = await this.db.query<{ id: string; turn_id: string; blocks: string }>(
      `SELECT c.id, c.turn_id, json_extract(c.payload,'$.blocks') AS blocks
       FROM json_each(?) a JOIN xl_candidates c ON c.campaign_id=? AND c.id=a.value
       WHERE json_extract(c.payload,'$.ever_adopted')=1 AND json_extract(c.payload,'$.kind')='result'
       ORDER BY a.key`, [JSON.stringify(ids), cid]);
    if (rows.length !== ids.length) throw new Error("Incomplete adopted parent chain");
    return rows.map((row, i) => {
      const blocks = StoryBlockSchema.array().parse(JSON.parse(row.blocks));
      if (row.id !== ids[i] || blocks.some(b => b.candidate_id !== row.id || b.turn_id !== row.turn_id)) {
        throw new Error("Inconsistent adopted story block");
      }
      return { candidate_id: row.id, blocks };
    });
  }

  // OOC can read recent *displayed* prose. Page from the end of the selected
  // branch so a string of OOC questions cannot hide the last story exchange.
  async recentPublicStory(cid: string, history: readonly string[], display: (candidate: {
    candidate_id: string; blocks: StoryBlock[];
  }) => StoryBlock[], budget = 4500) {
    const result = [];
    for (let end = history.length; end > 0 && budget > 0; end -= 8) {
      const ids = history.slice(Math.max(0, end - 8), end).reverse();
      for (const row of await this.displayedCandidates(cid, ids)) {
        const { blocks } = row;
        if (blocks.some(b => b.kind === "ooc_question" || b.kind === "ooc_answer")) continue;
        const shown = display(row);
        for (let j = shown.length - 1; j >= 0; j--) {
          const block = shown[j]!;
          if (["intro_fixed", "system_notice", "decision_proposal"].includes(block.kind)) continue;
          budget -= block.text.length;
          if (budget < 0) return result;
          result.unshift(block);
        }
      }
    }
    return result;
  }

  // The saved set retains first-insertion order. Recover only the last
  // occurrence of each known player fact (A → B → A), never whole events.
  async playerFactOrder(cid: string, history: readonly string[], facts: readonly string[]) {
    if (!history.length || facts.length < 2) return [];
    const rows = await this.db.query<{ fact: string }>(
      `SELECT item.value AS fact FROM json_each(?) a
       JOIN xl_candidates c ON c.campaign_id=? AND c.id=a.value
       JOIN json_each(c.payload,'$.events') e
       JOIN json_each(CASE json_extract(e.value,'$.type')
         WHEN 'player_observed' THEN json_array(json_extract(e.value,'$.fact'))
         WHEN 'host_recorded' THEN json_extract(e.value,'$.change.facts') END) item
       WHERE json_extract(c.payload,'$.ever_adopted')=1 AND json_extract(c.payload,'$.kind')='result'
         AND item.value IN (SELECT value FROM json_each(?))
       GROUP BY item.value ORDER BY MAX(printf('%012d/%06d/%06d',a.key,e.key,item.key))`,
      [JSON.stringify(history), cid, JSON.stringify(facts)]);
    return rows.map(row => row.fact);
  }

  async disclosedLegacyKnowledge(cid: string, history: readonly string[], facts: readonly string[]): Promise<string[]> {
    if (!history.length || !facts.length) return [];
    const rows = await this.db.query<{ fact: string }>(
      `SELECT DISTINCT json_extract(learned.value,'$.fact') AS fact
       FROM json_each(?) adopted
       JOIN xl_candidates candidate ON candidate.campaign_id=? AND candidate.id=adopted.value
       JOIN json_each(candidate.payload,'$.events') learned
       WHERE json_extract(learned.value,'$.type')='npc_learned'
       AND json_extract(learned.value,'$.fact') IN (SELECT value FROM json_each(?))
       AND (json_extract(learned.value,'$.source')='heard_from_player'
         OR EXISTS (SELECT 1 FROM json_each(candidate.payload,'$.blocks') block
           WHERE instr(json_extract(block.value,'$.text'),json_extract(learned.value,'$.fact'))>0))`,
      [JSON.stringify(history), cid, JSON.stringify(facts)]);
    return rows.map(({ fact }) => fact);
  }

  async list<T>(table: StorageTable, cid: string): Promise<T[]> {
    return (await this.entries(table, cid)).map(entry => entry.value as T);
  }

  async appendOutbox(cid: string, event: Omit<StreamEvent,"cursor">): Promise<number> {
    if (event.campaign_id !== cid) throw new Error("Notification campaign mismatch");
    const cursor = (await this.latestCursor(cid)) + 1;
    await this.restoreOutbox(cid, { ...event, cursor });
    return cursor;
  }

  async latestCursor(cid: string): Promise<number> {
    const [row] = await this.db.query<{cursor: number}>(
      "SELECT COALESCE(MAX(cursor),0) AS cursor FROM xl_outbox WHERE campaign_id=?", [cid]);
    if (!row) throw new Error("Missing notification cursor");
    return row.cursor;
  }

  async lockedFate(cid: string): Promise<FateRecord | null> {
    const [row] = await this.db.query<{ fate: string }>(
      "SELECT json_extract(payload,'$.fate') AS fate FROM xl_turns WHERE campaign_id=? AND json_extract(payload,'$.fate.raw_roll') IS NOT NULL LIMIT 1", [cid]);
    return row ? FateRecordSchema.parse(JSON.parse(row.fate)) : null;
  }

  async restoreOutbox(cid: string, value: unknown): Promise<void> {
    const event = StreamEventSchema.parse(value);
    if (event.campaign_id !== cid) throw new Error("Notification campaign mismatch");
    await this.db.run("INSERT INTO xl_outbox(campaign_id,cursor,payload) VALUES (?,?,?)", [cid, event.cursor, encode(event)]);
  }

  async eventsAfter<T = StreamEvent>(cid: string, cursor: number): Promise<T[]> {
    const rows = await this.db.query<{payload: string}>("SELECT payload FROM xl_outbox WHERE campaign_id=? AND cursor>? ORDER BY cursor", [cid,cursor]);
    return rows.map(row => JSON.parse(row.payload) as T);
  }

  async recordExposure(cid: string, assetId: string, cueId: string): Promise<boolean> {
    const result = await this.db.run(`INSERT INTO xl_exposures(campaign_id,asset_id,cue_id) VALUES (?,?,?)
      ON CONFLICT DO NOTHING`, [cid, CgAssetIdSchema.parse(assetId), identifier(cueId)]);
    return result.changes === 1;
  }

  exposures(cid: string): Promise<Exposure[]> {
    return this.db.query<Exposure>("SELECT asset_id,cue_id FROM xl_exposures WHERE campaign_id=? ORDER BY rowid", [cid]);
  }

  async listExposures(cid: string): Promise<string[]> {
    return (await this.exposures(cid)).map(row => row.asset_id);
  }

  getSetting<T>(key: string): Promise<T | null> {
    return this.one<T>("SELECT payload FROM xl_settings WHERE id=?", [key]);
  }

  async putSetting<T>(key: string, value: T): Promise<void> {
    encode({ [identifier(key)]: value }); // Apply the credential guard to the setting name as well.
    await this.db.run("INSERT INTO xl_settings(id,payload) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
      [key, encode(value)]);
  }
}
