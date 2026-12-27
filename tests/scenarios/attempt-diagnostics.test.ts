import { format } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createGameRuntime } from "@xueluo/engine";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const input = "我强装镇定，支撑自己没有发热的迹象，往官差那里走";
const apiKey = "attempt-diagnostics-test-credential";
const rawMarker = "UNSAFE_RAW_MODEL_OUTPUT";
let sandbox: Awaited<ReturnType<typeof createSqliteSandbox>>;
let logs: string[];
beforeEach(async () => {
  sandbox = await createSqliteSandbox();
  logs = [];
  for (const method of ["debug","log","info","warn","error"] as const) {
    vi.spyOn(console,method).mockImplementation((...args: unknown[]) => { logs.push(format(...args)); });
  }
});
afterEach(async () => {
  vi.restoreAllMocks();
  await sandbox.dispose();
});

type Reply = { content: string; finish_reason?: string; status?: number };
async function run(replies: Reply[]) {
  const sqlite = sandbox.open();
  const request = vi.fn(async (_request: HttpRequest) => {
    const reply = replies.shift();
    if (!reply) throw new Error("Unexpected additional HTTP call");
    if (reply.status) return {status:reply.status,headers:{},text:reply.content};
    return {status:200,headers:{},text:JSON.stringify({choices:[
      {finish_reason:reply.finish_reason ?? "stop",message:{content:reply.content}},
    ]})};
  });
  const game = await createGameRuntime({sqlite,http:{request},secrets:memorySecrets(),storySource});
  await game.saveModelConfig({provider:"openai_compatible",base_url:"https://example.test",model:"diagnostics-test",api_key:apiKey});
  const initial = await game.createCampaign({});
  const opened = await submit(game,initial,{command_type:"confirm_intro",payload:{}});
  const cid = initial.campaign_id;
  const accepted = await submit(game,opened.snapshot,{command_type:"player_action",payload:{text:input}});
  const turn = await waitTurn(game,cid,accepted.turn_id!,t => t.phase === "failed" || t.phase === "committed");
  expect(turn.phase).toBe("failed");
  const snapshot = await game.getPlayerState(cid);
  const rows = await sqlite.query<{ id: string; status: string; reason: string | null }>(
    "SELECT id, json_extract(payload,'$.status') status, json_extract(payload,'$.internal_reason') reason " +
    "FROM xl_attempts WHERE campaign_id=? AND json_extract(payload,'$.turn_id')=?", [cid,turn.turn_id]);
  expect(rows).toHaveLength(1);
  const attempt = rows[0]!;
  expect(attempt.status).toBe("failed");
  expect(typeof attempt.reason).toBe("string");
  const diagnostic = attempt.reason!;
  // The terminal log follows the SQLite commit and may run just after its reader.
  await vi.waitFor(() => {
    for (const reason of diagnostic.split("\n")) {
      expect(logs.some(line => line.includes(attempt.id) && line.includes(reason))).toBe(true);
    }
  });
  const visible = JSON.stringify({snapshot,turn});
  expect(visible).not.toContain("internal_reason");
  for (const line of diagnostic.split("\n").filter(Boolean)) expect(visible).not.toContain(line);
  for (const transcript of [diagnostic,logs.join("\n")]) {
    for (const privateText of [apiKey,rawMarker,input,"门洞里支着一张桌子"]) {
      expect(transcript.includes(privateText)).toBe(false);
    }
  }
  return {sqlite,game,cid,turn,snapshot,opened,diagnostic,attemptId:attempt.id,request};
}

it("records invalid contact data privately while preserving the original guard scene and the public error", async () => {
  const writer = { content: JSON.stringify({ blocks: [{ kind: "narration", text: "官差打量你，等着你回话。" + rawMarker }] }) };
  const output = {
    events:[{type:"scene_contact",mode:"unknown_voice",identified:true}],
    response_point:{type:"free_action"},sources:[]};
  const content = JSON.stringify(output);
  const {sqlite,game,cid,turn,snapshot,opened,diagnostic,attemptId,request} = await run([writer, {content}, {content}, {content}]);
  expect(turn.error?.code).toBe("INVALID_PROPOSAL");
  expect(turn.candidates).toHaveLength(0);
  expect(request).toHaveBeenCalledTimes(4);
  const rule = "Conflicting identity and visibility";
  expect(diagnostic).toContain(rule);
  expect(logs.some(line => line.includes(attemptId) && line.includes(rule))).toBe(true);
  expect(snapshot.scene_meta).toEqual(opened.snapshot.scene_meta);
  expect(snapshot.state_version).toBe(opened.snapshot.state_version);
  expect(snapshot.latest_blocks).toEqual(opened.snapshot.latest_blocks);
  const repo = new SqliteRepository(sqlite);
  const rawSave = await repo.exportData(cid);
  const exported = rawSave.tables.attempts.find(row => row.id === attemptId);
  expect(exported?.value).toMatchObject({generation_attempt_id:attemptId,status:"failed"});
  expect(JSON.stringify(rawSave)).not.toContain("internal_reason");
  expect(exported?.value).not.toHaveProperty("diagnostics");
  expect(JSON.stringify(rawSave)).not.toContain(rule);
  const archive = await game.exportSaveArchive(cid);
  const copied = await game.importSaveArchive(archive);
  if (!copied.ok) throw new Error(copied.error.code);
  const imported = await sqlite.query<{ reason: string | null; status: string }>(
    "SELECT json_extract(payload,'$.internal_reason') reason, json_extract(payload,'$.status') status " +
    "FROM xl_attempts WHERE campaign_id=? AND id=?", [copied.campaign_id,attemptId]);
  expect(imported).toEqual([{reason:null,status:"failed"}]);
  expect((await game.getTurn(copied.campaign_id,turn.turn_id)).error?.code).toBe("INVALID_PROPOSAL");
});

it("retains all three format diagnoses in occurrence order on the same attempt", async () => {
  const syntax = rawMarker + " incomplete JSON";
  const writer = { content: JSON.stringify({ blocks: [{ kind: "narration", text: "官差打量你。" }] }) };
  const schema = JSON.stringify({events:[{type:"scene_moved",location:{marker:rawMarker},method:"city_admitted"}],
    response_point:{type:"free_action"},sources:[]});
  const {turn,diagnostic,attemptId,request} = await run([writer,{content:syntax},{content:schema},{content:"{"}]);
  expect(turn.error?.code).toBe("INVALID_PROPOSAL");
  expect(request).toHaveBeenCalledTimes(4);
  const lines = diagnostic.split("\n");
  expect(lines).toHaveLength(3);
  expect(lines[0]).toMatch(/syntax|pars|语法/i);
  expect(lines[1]).toMatch(/schema|结构|类型/i);
  expect(lines[1]).toMatch(/events.*?location/i);
  expect(lines[2]).toMatch(/syntax|pars|语法/i);
  for (const line of lines) expect(logs.some(record => record.includes(attemptId) && record.includes(line))).toBe(true);
});

it("records the provider's length stop after one retry with a larger budget, without exposing the incomplete response", async () => {
  const truncated = {content:rawMarker,finish_reason:"length"};
  const {turn,diagnostic,attemptId,request} = await run([truncated, truncated]);
  expect(turn.error?.code).toBe("GENERATION_FAILED");
  expect(request.mock.calls.map(([req]) => JSON.parse(req.body!).max_tokens)).toEqual([8192, 16_384]);
  expect(diagnostic).toMatch(/finish[_ ]?reason|stop reason|截断/i);
  expect(diagnostic).toContain("length");
  expect(logs.some(record => record.includes(attemptId) && record.includes("length"))).toBe(true);
});

it("records an HTTP failure by status even when the upstream error body echoes private request data", async () => {
  const body = JSON.stringify({error:{message:rawMarker + " " + input + " " + apiKey}});
  const failure = {status:503,content:body};
  const {turn,diagnostic,request,cid,attemptId} = await run([failure, failure, failure]);
  expect(turn.error?.code).toBe("GENERATION_FAILED");
  expect(request).toHaveBeenCalledTimes(3);
  expect(diagnostic).toMatch(/HTTP.*503/i);
  expect(logs.some(line => /HTTP.*503/i.test(line))).toBe(true);
  const [reopened] = await sandbox.open().query<{ data: string }>(
    "SELECT json_extract(payload,'$.diagnostics') data FROM xl_attempts WHERE campaign_id=? AND id=?", [cid,attemptId]);
  const data = JSON.parse(reopened!.data);
  expect(data).toMatchObject({ writer_requests: 3, extractor_requests: 0, http_status: 503,
    failure: "http", stage: "writing", used_fallback: false });
  expect(data.steps.filter((s: {http_status?: number}) => s.http_status === 503)).toHaveLength(3);
  expect(data.elapsed_ms).toBeGreaterThanOrEqual(700);
  expect(Date.parse(data.finished_at)).toBeGreaterThanOrEqual(Date.parse(data.started_at));
  for (const marker of [apiKey, rawMarker, input, "diagnostics-test", "example.test"]) {
    expect(reopened!.data).not.toContain(marker);
  }
  expect(turn).not.toHaveProperty("diagnostics");
});
