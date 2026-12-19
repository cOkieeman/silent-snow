import { expect, it, vi } from "vitest";
import type { HostChange } from "@xueluo/contracts/internal";
import type { HttpRequest } from "@xueluo/contracts/ports";
import { createGameRuntime } from "@xueluo/engine";
import { loadBranch } from "../../packages/engine/src/runtime/projection.js";
import { SqliteRepository } from "../../packages/engine/src/storage/index.js";
import { memorySecrets, storySource, submit, waitTurn } from "../support/game.js";
import { createSqliteSandbox } from "../support/sqlite-sandbox.js";

it("pages past OOC turns and returns only recent public blocks and ordered player facts from SQLite", async () => {
  const db = await createSqliteSandbox();
  try {
    const sqlite = db.open();
    const prompts: string[] = [];
    let reply: unknown;
    const http = { async request(req: HttpRequest) {
      const { messages } = JSON.parse(req.body!) as { messages: { role: string; content: string }[] };
      prompts.push(messages.find(m => m.role === "user")!.content);
      if (!reply) throw new Error("Unexpected extra model request");
      const content = JSON.stringify(reply);
      reply = undefined;
      return { status: 200, headers: {}, text: JSON.stringify({ choices: [
        { finish_reason: "stop", message: { content } },
      ] }) };
    } };
    const game = await createGameRuntime({ sqlite, secrets: memorySecrets(), storySource, http });
    await game.saveModelConfig({ provider: "openai_compatible", base_url: "https://example.test",
      model: "test", api_key: "synthetic-only" });
    const start = await game.createCampaign({});
    const cid = start.campaign_id;
    let current = (await submit(game, start, { command_type: "confirm_intro", payload: {} })).snapshot;
    const branch = () => new SqliteRepository(sqlite).transaction(tx => loadBranch(tx, cid, current.branch_id));
    async function turn(text: string, answer: string, change?: HostChange) {
      reply = change
        ? { blocks: [{ kind: "narration", text: answer }], ruling: { ...change, suggested_actions: [] } }
        : { blocks: [{ kind: "ooc_answer", text: answer }] };
      const sent = await submit(game, current, { command_type: change ? "player_action" : "ooc_question", payload: { text } });
      const result = await waitTurn(game, cid, sent.turn_id!, t => t.phase === "committed" || t.phase === "failed");
      expect(result.phase).toBe("committed");
      current = await game.getPlayerState(cid);
    }

    const bridge = "碰头处定在石桥东头";
    const tea = "碰头处定在槐花茶铺";
    const note = "送信人已悄悄把暗号换成青燕";
    const privateFact = "春杏将耳坠留在后院";
    const reflection = "她逐渐相信知宥能按时赴约，仍在犹豫是否同行。";
    const pending = "明日辰初到南巷找裱画师傅";
    await turn("我约在石桥。", "小二记下了地点。", { facts: [bridge], notes: [note],
      memories: [{ npc: "chunxing", fact: privateFact }], reflection_notes: [reflection],
      dispatches: [{ id: "口信甲", kind: "gate", stage: "intermediary", place: "客店", summary: pending }] });
    await turn("换到茶铺。", "他改了字条。", { facts: [tea] });
    await turn("仍在老地方吧。", "他重新写了一张。", { facts: [bridge] });
    const forkAt = current.turn_id!;
    // A sibling reconfirms the other fact. Scanning every adopted candidate
    // in the campaign would reverse the order on this fork.
    await turn("还是茶铺。", "小二赶到茶铺。", { facts: [tea, "另一路线才有的茶钱"] });
    current = (await submit(game, current, { command_type: "backtrack_to_turn", payload: { turn_id: forkAt } })).snapshot;

    await turn("我站在屋檐下。", "窗外落雨。".repeat(900), {});
    await turn("我推开窗。", "外头的雨停了。", {});
    await turn("我关上窗。", "窗闩咔哒一声。", {});
    for (let i = 0; i < 13; i++) await turn("假设改约第" + i + "家店呢？", "这只是场外假设。");
    const before = await branch();
    expect(before.history.length).toBeGreaterThan(16);
    expect(before.state.facts).toEqual([bridge, tea]);
    expect(before.state.reflection).toContain(reflection);

    // Observe actual result sets, not just SQL text. SQLite can aggregate over
    // events to restore A → B → A without returning event arrays to the engine.
    type Rows = Record<string, unknown>[];
    const transactions: Rows[][] = [];
    const transact = sqlite.transaction.bind(sqlite);
    const monitor = vi.spyOn(sqlite, "transaction").mockImplementation(work => transact(tx => {
      const reads: Rows[] = [];
      transactions.push(reads);
      return work({ ...tx, async query<T>(sql: string, params?: unknown[]) {
        const rows = await tx.query<Record<string, unknown>>(sql, params);
        if (/\bxl_(?:candidates|events)\b/iu.test(sql)) reads.push(rows);
        return rows as T[];
      } });
    }));
    try {
      await turn("最后一次约在哪里？", "石桥东头。");
    } finally { monitor.mockRestore(); }
    // Only the claim transaction builds history. Public snapshots separately
    // read their latest candidate, which does not belong to this measurement.
    const claims = transactions.filter(reads => reads.some(rows => rows.some(row => "blocks" in row)));
    expect(claims).toHaveLength(1);
    const reads = claims[0]!;
    expect(reads).toHaveLength(3);
    const pages = reads.filter(rows => rows.some(row => "blocks" in row));
    expect(pages.map(rows => rows.map(row => row.id))).toEqual([
      before.history.slice(-8).reverse(), before.history.slice(-16, -8).reverse(),
    ]);
    for (const row of pages.flat()) expect(Object.keys(row).sort()).toEqual(["blocks", "id", "turn_id"]);
    expect(reads.find(rows => rows.some(row => "fact" in row))).toEqual([{ fact: tea }, { fact: bridge }]);
    const question = JSON.parse(prompts.at(-1)!);
    expect(question.知宥已知事实).toEqual([tea, bridge]);
    expect(question.近期经过.map((b: { 内容: string }) => b.内容)).toEqual([
      "我推开窗。", "外头的雨停了。", "我关上窗。", "窗闩咔哒一声。",
    ]);
    expect(prompts.at(-1)).not.toMatch(/场外假设|假设改约|另一路线|主持记录|幕后人物记忆|分日情节纪要/u);
    for (const secret of [note, privateFact, reflection, pending]) {
      expect(JSON.stringify(reads)).not.toContain(secret);
      expect(prompts.at(-1)).not.toContain(secret);
    }
    expect((await branch()).state).toEqual(before.state);
  } finally { await db.dispose(); }
}, 10_000);
