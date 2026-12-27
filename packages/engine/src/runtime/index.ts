import {
  BranchSummarySchema, CampaignSummarySchema, CampaignTitleSchema, CgExposureReceiptSchema, CreateCampaignRequestSchema, HistoryPageSchema,
  ReadingCursorSchema,
} from "@xueluo/contracts";
import type { BranchSummary, CreateCampaignRequest, GameRuntimePort, PlayerSnapshot, PublicModelConfig, StoryBlock } from "@xueluo/contracts";
import type { Narrator, WorldState } from "@xueluo/contracts/internal";
import type { HttpTransport, RecallEncoder, SecretStore, SqliteDriver, StorySourceLoader } from "@xueluo/contracts/ports";
import { openingState } from "../domain/reducer.js";
import { createModelNarrator } from "../narrative/index.js";
import { batchedRecallEncoder } from "../narrative/evidence-recall.js";
import { createModelService, defaultModelTimeoutSeconds, ModelError, type BuiltinWriter } from "../providers/index.js";
import { createStoryIndex } from "../retrieval/index.js";
import { displayBlocks } from "../domain/expression.js";
import { SqliteRepository } from "../storage/index.js";
import type { StoryTransaction } from "../storage/index.js";
import { submit } from "./commands.js";
import { retryBusy, runtimeFailure } from "./recovery.js";
import { JobRunner, recordRejectedProposal } from "./jobs.js";
import { failure, GameRuntimeError, loadBranch, loadCampaign, loadTurn, snapshot, turnDetail } from "./projection.js";
import type { AttemptRow, BranchRow, CampaignRow, CandidateRow } from "./records.js";
import { newId } from "./records.js";
import { createModelSettingsStore } from "./model-settings.js";
import { SaveArchives } from "./save-archive.js";
import { ArchiveCapacityError } from "./archive-codec.js";
import { commitDirect, emit, newCampaign, updateBranch } from "./transitions.js";
import { customCheckpoint, developmentCheckpoint, type DevelopmentGameRuntime } from "./development-checkpoints.js";

export interface RuntimeOptions {
  /** Trusted host presets only. Never stored in the campaign or exposed by the runtime port. */
  builtinWriters?: readonly BuiltinWriter[];
  sqlite: SqliteDriver;
  http: HttpTransport;
  secrets: SecretStore;
  storySource: StorySourceLoader;
  recallEncoder?: RecallEncoder;
  /** Independent Beta comparisons. Each defaults to enabled for this runtime only. */
  progressReminders?: boolean;
  recordTimes?: boolean;
  witnessSources?: boolean;
  stableItemRefs?: boolean;
}
export interface InternalRuntimeOptions extends RuntimeOptions { narrator?: Narrator }
const modelConfigView = (settings: PublicModelConfig): PublicModelConfig => ({
  ...settings, timeout_seconds: settings.timeout_seconds ?? defaultModelTimeoutSeconds,
});

export function createGameRuntime(options: RuntimeOptions): Promise<GameRuntimePort> {
  return makeRuntime(options, openingState());
}

export async function makeRuntime(options: InternalRuntimeOptions, initialState: WorldState): Promise<GameRuntimePort> {
  const { game } = await initializeRuntime(options, initialState);
  return game;
}

export async function createDevelopmentGameRuntime(options: RuntimeOptions): Promise<DevelopmentGameRuntime> {
  const { game, createCampaign, transaction } = await initializeRuntime(options, openingState(), true);
  return {
    ...game,
    async createCheckpointCampaign(id) {
      const checkpoint = developmentCheckpoint(id);
      return createCampaign({ title: checkpoint.title }, checkpoint.state, checkpoint.opening);
    },
    async createCustomCheckpointCampaign(spec) {
      const checkpoint = customCheckpoint(spec);
      return createCampaign({ title: checkpoint.title }, checkpoint.state, checkpoint.opening);
    },
    async getLastTurnTrace(campaignId) {
      return transaction(async tx => {
        const attempt = await tx.latestTracedAttempt<AttemptRow>(campaignId);
        const trace = attempt?.prompt_trace;
        if (!trace) return null;
        if (attempt.status === "cancelled" || attempt.status === "superseded") {
          return { ...trace, status: "failed", error_message: attempt.status === "cancelled" ? "生成已取消。" : "生成尝试已失效。" };
        }
        return trace;
      });
    },
  };
}

async function initializeRuntime(options: InternalRuntimeOptions, initialState: WorldState, development = false) {
  const repo = new SqliteRepository(options.sqlite);
  try { await repo.initialize(); }
  catch (error) { throw new GameRuntimeError(runtimeFailure(error, "open")); }
  const index = createStoryIndex(options.storySource);
  const models = createModelService(options.http, options.secrets, undefined, options.builtinWriters);
  const archives = new SaveArchives(repo, options.secrets);
  const safe = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); }
    catch (error) {
      if (error instanceof GameRuntimeError) throw error;
      if (error instanceof ModelError) throw new GameRuntimeError(error.publicDetail());
      if (error instanceof ArchiveCapacityError) {
        throw new GameRuntimeError({
          ...failure("STORAGE_ERROR"), retryable: false, recovery: "none",
          message: "这局的完整备份超出了当前设备能处理的大小。本机存档仍可继续游玩。",
        });
      }
      throw new GameRuntimeError(runtimeFailure(error, "runtime"));
    }
  };
  const transaction = <T>(work: (tx: StoryTransaction) => Promise<T>) => safe(() => repo.transaction(work));
  const read = <T>(work: (tx: StoryTransaction) => Promise<T>) => safe(() => retryBusy(() => repo.transaction(work)));
  const modelSettings = createModelSettingsStore(repo, options.secrets, options.http);
  // Local play/history can still open when the device credential store is unavailable.
  // Model operations retry recovery before using any keys.
  await modelSettings.recover().catch(() => undefined);
  const getSettings = () => safe(() => modelSettings.read(models.captureCredentials));
  const narrator = options.narrator ?? createModelNarrator(models, index, getSettings, undefined,
    (context, reason) => recordRejectedProposal(repo, context, reason),
    development ? (context, trace) => transaction(async tx => {
      const attempt = await tx.get<AttemptRow>("attempts", context.campaign_id, context.generation_attempt_id);
      if (attempt?.status !== "running" || attempt.turn_id !== context.turn_id) return;
      attempt.prompt_trace = { ...attempt.prompt_trace, ...trace };
      await tx.put("attempts", context.campaign_id, context.generation_attempt_id, attempt);
    }) : undefined,
    campaignId => transaction(tx => tx.listExposures(campaignId)), options.progressReminders,
    options.recallEncoder && batchedRecallEncoder(options.recallEncoder));
  const jobs = new JobRunner(repo, narrator, options.sqlite, index, development, options.progressReminders, {
    ...(options.recordTimes === false && { record_times: false }),
    ...(options.witnessSources === false && { witness_sources: false }),
    ...(options.stableItemRefs === false && { stable_item_refs: false }),
  }, !!options.narrator);
  await safe(() => jobs.recover());

  async function createCampaign(request: CreateCampaignRequest, state: WorldState, checkpointOpening?: string): Promise<PlayerSnapshot> {
    const parsed = CreateCampaignRequestSchema.safeParse(request);
    if (!parsed.success) throw new GameRuntimeError(failure("INVALID_INPUT"));
    const { campaign, branch } = newCampaign(parsed.data.title ?? "哀鸿·雪落无声", structuredClone(state));
    const opening = state.intro_pending ? await safe(() => index.fixedIntro()) : checkpointOpening;
    return transaction(async (tx) => {
      await updateBranch(tx, campaign, branch);
      if (opening) {
        await commitDirect(tx, campaign, branch, {
          operation_id: newId("opening_"), campaign_id: campaign.campaign_id, branch_id: branch.branch_id,
          expected_state_version: 0, expected_session_revision: 0,
          command_type: state.intro_pending ? "confirm_intro" : "skip_intro", payload: {},
        }, state.intro_pending ? "intro_fixed" : "narration", opening, []);
      }
      return snapshot(tx, campaign, branch);
    });
  }

  const game: GameRuntimePort = {
    listCampaigns() {
      return read(async (tx) => (await tx.listCampaigns<CampaignRow>()).map((row) => CampaignSummarySchema.parse(row)));
    },
    renameCampaign(campaignId, title) {
      return transaction(async tx => {
        const parsed = CampaignTitleSchema.safeParse(title);
        if (!parsed.success) throw new GameRuntimeError(failure("INVALID_INPUT"));
        const campaign = await loadCampaign(tx, campaignId);
        if (campaign.title !== parsed.data) {
          campaign.title = parsed.data;
          campaign.updated_at = await tx.activityTime();
          await tx.putCampaign(campaignId, campaign);
        }
        return CampaignSummarySchema.parse(campaign);
      });
    },
    async deleteCampaign(campaignId) {
      const removed = await transaction(async tx => {
        if (!await tx.getCampaign(campaignId)) return null;
        const running = (await tx.list<{status: string; turn_id: string}>("jobs", campaignId))
          .filter(job => job.status === "running").map(job => job.turn_id);
        await tx.deleteCampaign(campaignId);
        return running;
      });
      if (removed === null) return { deleted: false };
      for (const turnId of removed) jobs.cancellationFor(campaignId, turnId)?.();
      return { deleted: true };
    },
    createCampaign: (request) => createCampaign(request, initialState),
    getPlayerState(campaignId, deviceId) {
      return read(async (tx) => {
        const campaign = await loadCampaign(tx, campaignId);
        const branch = await loadBranch(tx, campaignId, campaign.active_branch_id);
        const state = await snapshot(tx, campaign, branch);
        if (!deviceId) return state;
        const reading = await tx.get<Record<string, unknown>>("reading_cursors", campaignId, JSON.stringify([deviceId, branch.branch_id]));
        if (!reading || typeof reading.block_id !== "string" || !(await readingBlock(tx, branch, reading.block_id))) return state;
        return {
          ...state, reading_cursor: ReadingCursorSchema.parse({
            branch_id: reading.branch_id, block_id: reading.block_id, block_offset: reading.block_offset,
          }),
        };
      });
    },
    getHistory(campaignId, branchId, cursor, limit = 40) {
      return read(async (tx) => {
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new GameRuntimeError(failure("INVALID_INPUT"));
        const branch = await loadBranch(tx, campaignId, branchId);
        const blocks = await publicHistory(tx, branch, cursor, limit);
        const position = cursor === undefined ? -1 : blocks.findIndex((block) => block.block_id === cursor);
        if (cursor !== undefined && position < 0) throw new GameRuntimeError(failure("STATE_CONFLICT"));
        const page = blocks.slice(position + 1, position + 1 + limit);
        const next_cursor = position + 1 + limit < blocks.length ? page.at(-1)?.block_id ?? null : null;
        return HistoryPageSchema.parse({ blocks: page, next_cursor });
      });
    },
    getTurn(campaignId, turnId) {
      return read(async (tx) => turnDetail(tx, await loadCampaign(tx, campaignId), await loadTurn(tx, campaignId, turnId)));
    },
    listBranches(campaignId) {
      return read(async (tx) => {
        const campaign = await loadCampaign(tx, campaignId);
        return (await tx.list<BranchRow>("branches", campaignId)).map((row): BranchSummary => BranchSummarySchema.parse({
          branch_id: row.branch_id, label: row.label, parent_branch_id: row.parent_branch_id,
          fork_turn_id: row.fork_turn_id, head_turn_id: row.head_turn_id, state_version: row.state_version,
          active: row.branch_id === campaign.active_branch_id,
        }));
      });
    },
    submitCommand: (campaignId, command) => submit(repo, jobs, campaignId, command, index.gateNarration),
    subscribeEvents: jobs.subscribe,
    async recordCgExposure(campaignId, request) {
      const parsed = CgExposureReceiptSchema.safeParse(request);
      if (!parsed.success) throw new GameRuntimeError(failure("INVALID_INPUT"));
      const { cue_id } = parsed.data;
      const recorded = await transaction(async (tx) => {
        const campaign = await loadCampaign(tx, campaignId);
        const candidates = await tx.list<CandidateRow>("candidates", campaignId);
        const candidate = candidates.find((row) => row.ever_adopted && row.cues.some((cue) => cue.cue_id === cue_id && cue.channel === "cg"));
        const cue = candidate?.cues.find((item) => item.cue_id === cue_id);
        if (!cue) return false;
        const saved = await tx.recordExposure(campaignId, cue.asset_id, cue_id);
        if (saved) {
          campaign.updated_at = await tx.activityTime();
          await tx.putCampaign(campaignId, campaign);
          await emit(tx, campaign, await loadBranch(tx, campaignId, campaign.active_branch_id), "cg_exposed");
        }
        return saved;
      });
      jobs.wake(campaignId);
      return { recorded };
    },
    saveReadingCursor(campaignId, deviceId, readAt) {
      return transaction(async (tx) => {
        const parsed = ReadingCursorSchema.safeParse(readAt);
        if (!parsed.success || !/^[a-zA-Z0-9_-]{1,128}$/.test(deviceId)) throw new GameRuntimeError(failure("INVALID_INPUT"));
        const block = await readingBlock(tx, await loadBranch(tx, campaignId, parsed.data.branch_id), parsed.data.block_id);
        if (!block || (parsed.data.block_offset ?? 0) > block.text.length) throw new GameRuntimeError(failure("FORBIDDEN"));
        const key = JSON.stringify([deviceId, parsed.data.branch_id]);
        const prior = await tx.get<{ block_id: string; block_offset?: number }>("reading_cursors", campaignId, key);
        if (prior?.block_id === block.block_id && (prior.block_offset ?? 0) === (parsed.data.block_offset ?? 0)) return;
        await tx.put("reading_cursors", campaignId, key, {
          ...parsed.data, campaign_id: campaignId, device_id: deviceId,
        });
        const campaign = await loadCampaign(tx, campaignId);
        campaign.updated_at = await tx.activityTime();
        await tx.putCampaign(campaignId, campaign);
      });
    },
    exportSaveArchive(campaignId, config) {
      return safe(() => archives.export(campaignId, config));
    },
    async importSaveArchive(bundle, config) {
      const campaign_id = newId("game_");
      try { await archives.import(bundle, campaign_id, config); }
      catch { return { ok: false, error: failure("INVALID_ARCHIVE") }; }
      // Archive insertion has committed. A task can be restarted independently if recovery stalls.
      void jobs.recover(campaign_id).catch(() => jobs.wake(campaign_id));
      return { ok: true, campaign_id };
    },
    exportNovelMarkdown(campaignId, branchId) {
      return transaction(async (tx) => {
        const campaign = await loadCampaign(tx, campaignId);
        const blocks = await publicHistory(tx, await loadBranch(tx, campaignId, branchId));
        const body = blocks.filter((block) => ["narration", "dialogue", "scene_break", "ending"].includes(block.kind))
          .map((block) => (block.speaker ? escapeMarkdown(block.speaker.display_name) + "　" : "") + escapeMarkdown(block.text));
        return ["# " + escapeMarkdown(campaign.title), ...body, ""].join("\n\n");
      });
    },
    getModelConfig: () => safe(async () => modelConfigView(await modelSettings.read(models.getPublic))),
    saveModelConfig: config => safe(async () => modelConfigView(await modelSettings.save(config))),
    testModelConnection: (override) => safe(async () => models.test(await getSettings(), override)),
  };
  return { game, createCampaign, transaction };
}

// projectBlocks names blocks <candidate>_<seq>. The ID is only a seek hint:
// still require membership and an exact block match. Direct/legacy IDs use
// the same ordered read from the beginning, including OOC and intro text.
function cursorIndex(branch: BranchRow, cursor: string): number {
  const match = /^(result_[a-f0-9]{32})_\d+$/.exec(cursor);
  return match ? branch.history.indexOf(match[1]!) : -1;
}

async function readingBlock(tx: StoryTransaction, branch: BranchRow, id: string) {
  const at = cursorIndex(branch, id);
  const ids = at < 0 ? branch.history : [branch.history[at]!];
  const rows = await tx.displayedCandidates(branch.campaign_id, ids);
  const row = rows.find(r => r.blocks.some(b => b.block_id === id));
  return row && displayBlocks(branch, row).find(b => b.block_id === id);
}

async function publicHistory(tx: StoryTransaction, branch: BranchRow, cursor?: string, limit?: number): Promise<StoryBlock[]> {
  const start = cursor === undefined ? 0 : Math.max(0, cursorIndex(branch, cursor));
  const blocks: StoryBlock[] = [];
  let position = cursor === undefined ? -1 : undefined;
  // Bound bridge payloads even when the save spans hundreds of turns. Read
  // one extra block to tell a complete last page from a page with a successor.
  const batch = limit ? Math.min(32, Math.ceil(limit / 5) + 2) : 64;
  for (let i = start; i < branch.history.length; i += batch) {
    const rows = await tx.displayedCandidates(branch.campaign_id, branch.history.slice(i, i + batch));
    for (const row of rows) {
      for (const block of displayBlocks(branch, row)) {
        if (position === undefined && block.block_id === cursor) position = blocks.length;
        blocks.push(block);
        if (limit && position !== undefined && blocks.length > position + 1 + limit) return blocks;
      }
    }
  }
  return blocks;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}\[\]()<>#+.!|~]/g, "\\$&");
}
