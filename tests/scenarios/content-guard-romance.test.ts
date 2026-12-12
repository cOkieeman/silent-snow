import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { createFixtureRuntime } from "../../packages/engine/src/runtime/testing.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

type Exchange = [input: string, narration: string, reply: string];

const evening: Exchange[] = [
  ["你说想见我，我就来了。", "翩翩隔着半扇门看了你一会儿。", "我还当你要等明儿呢。"],
  ["我从昨儿就想见你了。", "她把另一扇门也推开了。", "那咱们倒白费了一宿工夫。"],
  ["今儿我想陪着你。", "她让出半张长凳。", "只说今儿？"],
  ["明儿也来，后儿也来。", "翩翩伸出小指。", "嘴上说的可不算。"],
  ["我勾住她的小指，说一言为定。", "她勾着你的手指晃了两下。", "哪天失了约，你可得赔我。"],
  ["我问她想让我怎么赔。", "翩翩主动凑过来，轻轻吻了你的脸颊。", "先收这一点利钱。"],
  ["我红着脸问，能抱你一会儿么？", "她张开了双臂。", "来呀。"],
  ["我抱住她。", "她回抱住你，脸颊靠在你肩头。", "听得见么？我的心也跳得快。"],
  ["听见了，我的也是。", "翩翩笑得喘不过气，抬手替你理了理衣襟。", "咱俩倒像两面小鼓。"],
  ["今晚我想陪你说一夜的话。", "她把两盏茶并排搁在凳上。", "那你慢些说，我一句也舍不得漏。"],
];

let sandbox: Awaited<ReturnType<typeof createSqliteSandbox>>;
beforeEach(async () => { sandbox = await createSqliteSandbox(); });
afterEach(async () => { await sandbox.dispose(); });

async function play(exchanges: Exchange[], command_type: "player_action" | "ooc_question" = "player_action") {
  const prompts: Array<{ system: string; user: string }> = [];
  const request = vi.fn(async (req: HttpRequest) => {
    const { messages } = JSON.parse(req.body!) as { messages: Array<{ role: string; content: string }> };
    const next = exchanges[prompts.length];
    prompts.push({ system: messages.find(m => m.role === "system")!.content, user: messages.find(m => m.role === "user")!.content });
    if (!next) throw new Error("Unexpected additional model call");
    const [, narration, reply] = next;
    const draft = command_type === "ooc_question" ? { blocks: [{ kind: "ooc_answer", text: reply }] } : {
      blocks: [{ kind: "narration", text: narration }, { kind: "dialogue", speaker: "pianpian", text: reply }],
      ruling: { minutes: 1, suggested_actions: [] },
    };
    return { status: 200, headers: {}, text: JSON.stringify({ choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(draft) } },
    ] }) };
  });
  const sqlite = sandbox.open();
  const game = await createFixtureRuntime({ sqlite, http: { request }, secrets: memorySecrets(), storySource },
    internalFixtures.S02.initial_state);
  await game.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test", model: "test", api_key: "test-only" });
  let snapshot = await game.createCampaign({});
  const cid = snapshot.campaign_id;
  for (const [i, [text, narration, reply]] of exchanges.entries()) {
    const action = await submit(game, snapshot, { command_type, payload: { text } });
    const turn = await waitTurn(game, cid, action.turn_id!, t => t.phase === "committed" || t.phase === "failed");
    expect(turn.phase).toBe("committed");
    expect(request).toHaveBeenCalledTimes(i + 1);
    const { system, user } = prompts[i]!;
    expect(system.startsWith("【正文生成】")).toBe(true);
    expect(/保留已成立的事实和人物意愿|省去露骨细节|OUT_EXPLICIT_/u.test(system + user)).toBe(false);
    const payload = JSON.parse(user);
    expect(payload.上一份回复未通过校验).toBeUndefined();
    expect(payload[command_type === "player_action" ? "本轮输入" : "玩家问题"]).toBe(text);
    snapshot = await game.getPlayerState(cid);
    const expected = command_type === "ooc_question" ? [[command_type, text], ["ooc_answer", reply]] :
      [[command_type, text], ["narration", narration], ["dialogue", reply]];
    expect(snapshot.latest_blocks.map(b => [b.kind, b.text])).toEqual(expected);
    if (command_type === "player_action") expect(snapshot.latest_blocks.at(-1)?.speaker).toMatchObject({ speaker_id: "pianpian" });
    expect(turn.candidates).toMatchObject([{ adopted: true, blocks: snapshot.latest_blocks }]);
    expect(snapshot.ending).toBeUndefined();
    const stored = await sqlite.query<{ blocks: string }>(
      "SELECT json_extract(payload,'$.blocks') blocks FROM xl_candidates WHERE turn_id=?", [turn.turn_id]);
    expect(stored).toHaveLength(1);
    expect(JSON.parse(stored[0]!.blocks)).toEqual(snapshot.latest_blocks);
  }
  expect(new Set(prompts.map(p => p.system)).size).toBe(1);
  const novel = await game.exportNovelMarkdown(cid, snapshot.branch_id);
  for (const [input, narration, reply] of exchanges) {
    if (command_type === "player_action") {
      expect(novel).toContain(narration);
      expect(novel).toContain(reply);
    }
    expect(novel.includes(input)).toBe(false);
  }
}

it("preserves ten consecutive S02 exchanges including her kiss and mutual embrace in ten writer calls", async () => {
  await play(evening);
});

it.each<[string, Exchange]>([
  ["sharing a bed", ["我抱着她，等她睡着。", "两人相拥同眠，她的呼吸渐渐平稳。", "灯留着吧。"]],
  ["helping during illness", ["我扶她坐起，帮她换下被汗浸湿的衣裳。", "她咳了几声，喘息着接过干净的里衣。", "劳你把窗关一关。"]],
  ["talking about her past", ["我想听你说说当年唱过的曲子。", "翩翩说起风月场里的旧事。", "头一回登台，我连词都忘了。"]],
  ["asking about harm", ["我轻声问她，以前可曾有人伤害过你？", "她摇了摇头。", "这件事我今儿还不想说。"]],
])("passes ordinary S02 dialogue unchanged when %s", async (_, exchange) => {
  await play([exchange]);
});

it.each(["player_action", "ooc_question"] as const)("keeps the player's %s quotation separate from the host's prose", async type => {
  // The quoted sample would be rejected if it were part of a new host draft.
  await play([["纸上有一句「他反复摩擦对方的生殖器。」请别念出来。", "翩翩将纸对折，压在茶盏下。", "好。"]], type);
});
