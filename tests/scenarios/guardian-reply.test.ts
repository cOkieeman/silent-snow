import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createGameRuntime } from "@xueluo/engine";
import type { PlayerSnapshot } from "@xueluo/contracts";
import type { HttpRequest } from "@xueluo/contracts/ports";
import type { NarrativeProposal } from "@xueluo/contracts/internal";
import { command, memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

const approach = "我强装镇定，支撑自己没有发热的迹象，往官差那里走";
const guardQuestion = "姓名？哪里来的？脸上这么红——路上发热没有？";
const playerReply = "方，方知宥。秀才。路上冻的";
const nextQuestion = "从哪一县来的？";
let sandbox: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => {
  sandbox = await createSqliteSandbox();
  vi.spyOn(console,"warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await sandbox.dispose();
});

function ask(question: string, minutes = 0): NarrativeProposal {
  return {
    blocks:[{kind:"dialogue",speaker:"guard",text:question}],
    events:[], ruling: { minutes },
    response_point:{type:"npc_question_pending",question},sources:[],
  };
}

async function openGate(firstQuestion: string | NarrativeProposal, followUp: NarrativeProposal | NarrativeProposal[]) {
  const sqlite = sandbox.open();
  const requests: string[] = [];
  const request = async (req: HttpRequest) => {
    const {messages} = JSON.parse(req.body!) as {messages:Array<{role:string;content:string}>};
    const user = JSON.parse(messages.find(m => m.role === "user")!.content);
    const action = user.本轮输入;
    let draft: NarrativeProposal | undefined;
    if (action === approach) draft = typeof firstQuestion === "string" ? ask(firstQuestion) : firstQuestion;
    if (action === playerReply) draft = Array.isArray(followUp) ? followUp.shift() : followUp;
    if (!draft) throw new Error("Unexpected model request");
    const content = JSON.stringify({ blocks: draft.blocks, ruling: {
      ...draft.ruling, response_point: draft.response_point, suggested_actions: [],
    } });
    requests.push(action);
    return {status:200,headers:{},text:JSON.stringify({choices:[{finish_reason:"stop",message:{content}}]})};
  };
  const options = {sqlite,http:{request},secrets:memorySecrets(),storySource};
  const game = await createGameRuntime(options);
  await game.saveModelConfig({provider:"openai_compatible",base_url:"https://example.test",model:"gate-test",api_key:"test-only-gate"});
  const initial = await game.createCampaign({});
  const before = (await submit(game,initial,{command_type:"confirm_intro",payload:{}})).snapshot;
  const cid = before.campaign_id;
  async function act(state: PlayerSnapshot, text: string) {
    const sent = await submit(game,state,{command_type:"player_action",payload:{text}});
    const detail = await waitTurn(game,cid,sent.turn_id!,turn => turn.phase === "committed" || turn.phase === "failed");
    return {detail,state:await game.getPlayerState(cid)};
  }
  const elapsed = async () => (await sqlite.query<{minutes:number}>(
    "SELECT json_extract(payload,'$.state.elapsed_minutes') minutes FROM xl_branches WHERE campaign_id=? AND id=?",[cid,before.branch_id]))[0]!.minutes;
  const reopen = () => createGameRuntime({...options,sqlite:sandbox.open()});
  return {game,cid,before,elapsed,act,requests,reopen};
}

it.each([guardQuestion,"你叫什么名字？"])("accepts the player's stated name and one minute of ordinary questioning after %s", async firstQuestion => {
  const run = await openGate(firstQuestion,ask(nextQuestion,1));
  const initialMinutes = await run.elapsed();
  const waiting = await run.act(run.before,approach);
  expect(waiting.detail).toMatchObject({phase:"committed",error:null});
  expect(waiting.state.response_point).toEqual({type:"npc_question_pending",question:firstQuestion,asker_display_name:"守卫"});
  expect(waiting.state.allowed_commands).toContain("player_action");
  const answered = await run.act(waiting.state,playerReply);
  expect(answered.detail).toMatchObject({phase:"committed",error:null});
  expect(run.requests).toEqual([approach,playerReply]);
  expect(await run.elapsed()).toBe(initialMinutes+1);
  expect(answered.state.latest_blocks.map(b => [b.kind,b.text])).toEqual([
    ["player_action",playerReply],["dialogue",nextQuestion],
  ]);
  expect(answered.state.latest_blocks.at(-1)?.speaker).toMatchObject({speaker_id:"guard"});
  expect(answered.state.response_point).toEqual({type:"npc_question_pending",question:nextQuestion,asker_display_name:"守卫"});
  expect(answered.state.scene_meta.location_label).toBe(run.before.scene_meta.location_label);
  expect(answered.state.stage.visibility_mode).toBe("offstage");
  for (const type of ["fast_forward","continue_narration"] as const) {
    expect(answered.state.allowed_commands).not.toContain(type);
    const request = type === "fast_forward" ? {command_type:type,payload:{minutes:1}} : {command_type:type,payload:{}};
    expect((await run.game.submitCommand(run.cid,command(answered.state,request))).ok).toBe(false);
  }
});

it.each([1441, 10_080])("records a host-authorized interval of %i minutes without the former daily cutoff", async minutes => {
  const run = await openGate(guardQuestion, ask(nextQuestion, minutes));
  const waiting = await run.act(run.before, approach);
  const before = await run.elapsed();
  const reply = await run.act(waiting.state, playerReply);
  expect(reply.detail.phase).toBe("committed");
  expect(await run.elapsed()).toBe(before + minutes);
});

it.each([
  ["advancing past the supported interval",ask(nextQuestion, 10_081)],
  ["speaking as the player after asking",{
    ...ask(nextQuestion,1), blocks:[...ask(nextQuestion).blocks,{kind:"dialogue",speaker:"player",text:"我从南边来。"}],
  }],
] satisfies [string,NarrativeProposal][])("rejects %s without advancing the clock or recording an answer on the player's behalf",async (_label,followUp) => {
  const run = await openGate("你叫什么名字？",followUp);
  const waiting = await run.act(run.before,approach);
  expect(waiting.detail.phase).toBe("committed");
  const beforeMinutes = await run.elapsed();
  const history = await run.game.getHistory(run.cid,waiting.state.branch_id);
  const attempt = await run.act(waiting.state,playerReply);
  expect(attempt.detail).toMatchObject({phase:"failed",error:{code:"INVALID_PROPOSAL"},candidates:[]});
  expect(attempt.state.state_version).toBe(waiting.state.state_version);
  expect(attempt.state.response_point).toEqual(waiting.state.response_point);
  expect(await run.elapsed()).toBe(beforeMinutes);
  expect(await run.game.getHistory(run.cid,waiting.state.branch_id)).toEqual(history);
});

it("rejects a fabricated player action inserted between the guard's questions",async () => {
  const first = { ...ask(guardQuestion), blocks: [
    { kind: "dialogue", speaker: "guard", text: "姓名？" },
    { kind: "player_action", text: "我报上姓名。" },
    { kind: "dialogue", speaker: "guard", text: guardQuestion },
  ] } satisfies NarrativeProposal;
  const run = await openGate(first,ask(nextQuestion,1));
  const history = await run.game.getHistory(run.cid,run.before.branch_id);
  const turn = await run.act(run.before,approach);
  expect(turn.detail).toMatchObject({phase:"failed",error:{code:"INVALID_PROPOSAL"},candidates:[]});
  expect(turn.state.response_point).toEqual(run.before.response_point);
  expect(await run.game.getHistory(run.cid,run.before.branch_id)).toEqual(history);
});

it("reopens a failed answer and regenerates the same turn without resending the player's words or repeating time",async () => {
  const tooLong = ask(nextQuestion, 10_081);
  const run = await openGate(guardQuestion,[tooLong,tooLong,tooLong,ask(nextQuestion,1)]);
  const waiting = await run.act(run.before,approach);
  expect(waiting.detail.phase).toBe("committed");
  const beforeMinutes = await run.elapsed();
  const originalHistory = (await run.game.getHistory(run.cid,waiting.state.branch_id)).blocks;
  const failed = await run.act(waiting.state,playerReply);
  const turnId = failed.detail.turn_id;
  expect(failed.detail).toMatchObject({phase:"failed",error:{code:"INVALID_PROPOSAL"},candidates:[]});
  expect(run.requests).toEqual([approach,playerReply,playerReply,playerReply]);
  expect(await run.elapsed()).toBe(beforeMinutes);

  const reopened = await run.reopen();
  const saved = await reopened.getPlayerState(run.cid);
  expect(saved).toMatchObject({turn_id:turnId,turn_phase:"failed",response_point:{type:"npc_question_pending",question:guardQuestion}});
  expect(saved.allowed_commands).toContain("regenerate_latest");
  expect((await reopened.getHistory(run.cid,saved.branch_id)).blocks).toEqual(originalHistory);
  const retry = await submit(reopened,saved,{command_type:"regenerate_latest",payload:{turn_id:turnId}});
  expect(retry.turn_id).toBe(turnId);
  const committed = await waitTurn(reopened,run.cid,turnId,t => t.phase === "committed" || t.phase === "failed");
  expect(committed).toMatchObject({turn_id:turnId,phase:"committed",error:null});
  expect(committed.candidates.filter(c => c.adopted)).toHaveLength(1);
  expect(run.requests).toEqual([approach,playerReply,playerReply,playerReply,playerReply]);
  const final = await reopened.getPlayerState(run.cid);
  expect(final.response_point).toEqual({type:"npc_question_pending",question:nextQuestion,asker_display_name:"守卫"});
  expect(await run.elapsed()).toBe(beforeMinutes+1);
  const history = (await reopened.getHistory(run.cid,saved.branch_id)).blocks;
  expect(history.slice(0,originalHistory.length)).toEqual(originalHistory);
  expect(history.slice(originalHistory.length).map(b => [b.turn_id,b.kind,b.text])).toEqual([
    [turnId,"player_action",playerReply],[turnId,"dialogue",nextQuestion],
  ]);
});
