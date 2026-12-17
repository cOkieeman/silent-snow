import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import type { StoryContext } from "@xueluo/contracts/internal";
import { buildStoryContext, createFixedNarrator, validateProposal } from "../../packages/engine/src/narrative/index.js";
import { canonicalSource } from "../../packages/engine/src/narrative/proposal-validator.js";
import { charactersPath, createStoryIndex, legacyStoryReleases, manualPath, originalPath, ruleSources, sourceInventory, storyVersion, supplementRulesPath, worldbookPath } from "../../packages/engine/src/retrieval/index.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { reduceEvent } from "../../packages/engine/src/domain/reducer.js";
import { developmentCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";

const root = resolve(`哀鸿·雪落无声_${storyVersion}`);
const readText = (p: string) => readFile(resolve(root, p), "utf8");
function quotedGateOpening(manual: string): string {
  const part = manual.split(/### 第一段 队伍里\s*\r?\n/)[1]!.split(/\r?\n### 第二段 前面两人说话/)[0]!;
  return part.split(/\r?\n/).filter(row => row.startsWith("> ")).map(row => row.slice(2)).join("\n\n");
}
function context(fixture: keyof typeof internalFixtures): StoryContext {
  const f = internalFixtures[fixture];
  return { story_version: storyVersion, campaign_id: "test", branch_id: "main", turn_id: "t", generation_attempt_id: "g",
    state_version: 0, session_revision: 0, state: f.initial_state, command: f.commands[0]!, history: [] };
}

describe("v26.5 author materials", () => {
  it("verifies the ten runtime source files byte-for-byte", async () => {
    const index = createStoryIndex({ readText, readBytes: p => readFile(resolve(root, p)) });
    expect(await index.verifySourceFiles()).toEqual(sourceInventory.map(s => ({ path: s.path, matches: true })));
    expect(createHash("sha256").update(JSON.stringify(sourceInventory.map(s => [s.path, s.size, s.sha256]))).digest("hex"))
      .toBe("4814e97b7f68132ab29ff1e2a59da1a34855185bc6291295062d0019aa12297d");
  });
  it.each(["v19.0", "v20.0", "v22.0", "v22.8", "v23.3", "v23.4", "v24.1", "v24.5", "v25.1"] as const)("matches the legacy %s fingerprint", async version => {
    const release = resolve(`哀鸿·雪落无声_${version}`);
    const inventory = await Promise.all(sourceInventory.map(async source => {
      const path = version === "v19.0" && source.path === charactersPath ? "01_人物与CG.md" : source.path;
      const bytes = await readFile(resolve(release, path));
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (source.path.startsWith("CG/") || (source.path === originalPath && version !== "v19.0")) expect(digest).toBe(source.sha256);
      return [path, bytes.length, digest];
    }));
    expect(createHash("sha256").update(JSON.stringify(inventory)).digest("hex")).toBe(legacyStoryReleases[version]);
  });
  it("resolves original rule references and the new scene references", async () => {
    const index = createStoryIndex({ readText });
    for (const source of Object.values(ruleSources)) {
      if ("path" in source) expect((await index.section(source.path, "anchor" in source ? source.anchor : source.title)).text).toBeTruthy();
    }
    expect(await index.section(charactersPath, "ref-r0")).toMatchObject({ title: "R0　她也认出了知宥" });
    expect(await index.section(charactersPath, "ref-r05")).toMatchObject({ title: "R0.5　你为什么来北京？" });
    expect(await index.section(charactersPath, "ref-r7")).toMatchObject({ title: "R7　临别才答的那一句" });
    expect((await index.section(manualPath, "temple-night")).title).toBe("留观期间的出入与晨检");
    expect((await index.section(manualPath, "fan-12")).title).toBe("5.3b 二月十二 她亲自来取扇");
    expect((await index.section(manualPath, "npc-evidence")).title).toBe("轮到谁开口，就从谁的见闻接笔。");
    expect((await index.section(manualPath, "theatre-14")).text).toContain("什刹海西胡同鸣玉园唱京剧《荆轲刺秦王》");
    expect((await index.section(manualPath, "gate-visits")).text).toContain("十一、十二日白天留址，当天下午便去");
    for (const [anchor, text] of [
      ["palace-house", "进前院才给前院图"], ["palace-visit", "同档第二次普通白日来访换另一景"],
      ["palace-prince", "海成站在多铎所在的房门口"], ["palace-chase", "三关全部过才脱身"],
      ["5.3a 二月十一 那一眼", "醒来等玩家决定。躺着就留在铺上"], ["十二日下午遇见顾福", "主动提议捎他回城"], ["水关与城门人情", "旧水关，以前有人从那边进过城"],
      ["palace-prince", "回府后才又在房门前当差"], ["gate-visits", "知宥听到才算送达"],
    ] as const) expect((await index.section(manualPath, anchor)).text).toContain(text);
    expect((await index.section(charactersPath, "lin")).text).toContain("早年替清兵带路");
    for (const section of [await index.section(manualPath, ruleSources.huodeRite.title), await index.section(charactersPath, "lin")]) {
      expect(section.text).toContain("我眼下没工夫");
      expect(section.text).toContain("见礼");
    }
    expect((await index.section(manualPath, "banquet-15")).text).toContain("曲终，先看他们约好在哪里见");
    const gate = (await index.section(manualPath, "gate-wine")).text;
    expect(gate).toContain("先办完知宥的查验，再演快马到关");
    expect(gate).toContain("到这里停，等玩家行动");
    expect(gate).toContain("这句话与下文写在同一条回复里");
    expect((await index.section(manualPath, "dance-15")).title).toBe("登台与献舞");
  });

  it("keeps Old Lin's private past out of unrelated and OOC lore retrieval", async () => {
    const index = createStoryIndex({ readText });
    expect((await index.section(charactersPath, "2. 旧经历与关系")).text).toContain("暗递警告");
    for (const command of [{ command_type: "player_action", payload: { text: "我在街边看雪。" } },
      { command_type: "ooc_question", payload: { text: "老林头旧事？" } }] as const) {
      const ctx = context("S02");
      ctx.history = [];
      ctx.command = { ...ctx.command, ...command };
      const { writer } = await buildStoryContext(index, ctx);
      expect(writer.segments.filter(segment => segment.kind === "lore_excerpt").map(segment => segment.id).join(" ")).not.toContain("老林头");
    }
  });

  it("resolves short citations to the new R0.5 chapter independently of R0", async () => {
    const { chapterRefs } = await createStoryIndex({ readText }).fullBookWithRefs(charactersPath);
    for (const alias of ["ref-r05", "R0.5", "01§R0.5"]) {
      await expect(canonicalSource(alias, chapterRefs, 0)).resolves.toBe(charactersPath + "#R0.5　你为什么来北京？");
    }
    await expect(canonicalSource("ref-r0", chapterRefs, 0)).resolves.toBe(charactersPath + "#R0　她也认出了知宥");
  });

  it("refreshes the prompt, references and OOC sections together after editing either book", async () => {
    const sources = new Map<string, string>([
      [manualPath, "## 旧路\n旧时城道。"],
      [charactersPath, "## 旧人\n初稿。"],
    ]);
    const read = vi.fn(async (path: string) => {
      const text = sources.get(path);
      if (text === undefined) throw new Error("missing");
      return text;
    });
    const index = createStoryIndex({ readText: read });
    const ctx = context("S02");
    expect((await index.section(manualPath, "旧路")).text).toContain("旧时城道。");
    expect((await index.chapters(charactersPath)).map(section => section.title)).toEqual(["旧人"]);
    const first = await buildStoryContext(index, ctx);
    expect(first.chapterRefs).toEqual([manualPath + "#旧路", charactersPath + "#旧人"]);
    const newManual = '<a id="route"></a>\n## 新路\n换走南街。';
    sources.set(manualPath, newManual);
    sources.set(charactersPath, "## 新人\n再稿。");
    read.mockClear();
    const updated = await buildStoryContext(index, ctx);
    for (const path of [manualPath, charactersPath]) {
      expect(read.mock.calls.filter(([p]) => p === path)).toHaveLength(1);
      expect(updated.writer.system).toContain(sources.get(path));
    }
    expect(updated.chapterRefs).toEqual([manualPath + "#新路", charactersPath + "#新人"]);
    expect(await index.section(manualPath, "route")).toMatchObject({ line: 2, text: "## 新路\n换走南街。" });
    await expect(index.section(charactersPath, "旧人")).rejects.toThrow("STORY_SECTION_NOT_FOUND");
    sources.delete(manualPath);
    await expect(index.section(manualPath, "route")).rejects.toThrow("STORY_SOURCE_UNAVAILABLE");
    sources.set(manualPath, newManual);
    expect(await index.fullBook(manualPath)).toBe(newManual);
  });

  it("scans unchanged chapter text once and isolates returned chapter data", async () => {
    const manual = "## 城道\n城西。";
    const characters = "## 脚夫\n挑灯。";
    const index = createStoryIndex({ readText: async path => {
      if (path === manualPath) return manual;
      if (path === charactersPath) return characters;
      throw new Error("missing");
    } });
    const split = vi.spyOn(String.prototype, "split");
    try {
      const ctx = context("S02");
      const first = await buildStoryContext(index, ctx);
      first.chapterRefs.pop();
      (await index.fullBookWithRefs(manualPath)).chapterRefs.pop();
      (await index.chapters(manualPath))[0]!.title = "改写返回值";
      expect((await index.section(manualPath, "城道")).title).toBe("城道");
      const second = await buildStoryContext(index, ctx);
      expect(second.chapterRefs).toEqual([manualPath + "#城道", charactersPath + "#脚夫"]);
      for (const source of [manual, characters]) {
        expect(split.mock.contexts.filter(receiver => String(receiver) === source)).toHaveLength(1);
      }
    } finally { split.mockRestore(); }
  });

  it("parses each worldbook revision once and protects its entries and keyword lists", async () => {
    const entry = { id: "one", title: "荷包", enabled: true, keywords: ["花纹"], content: "一瓣莲。" };
    const first = JSON.stringify({ version: 1, entries: [entry] });
    const second = JSON.stringify({ version: 1, entries: [{ ...entry, title: "竹叶" }] });
    let text: string | undefined = first;
    const index = createStoryIndex({ readText: async () => {
      if (text === undefined) throw new Error("missing");
      return text;
    } });
    const parse = vi.spyOn(JSON, "parse");
    try {
      const copy = await index.worldbook();
      copy[0]!.keywords.pop();
      copy[0]!.title = "改写返回值";
      copy.pop();
      expect(await index.worldbook()).toEqual([entry]);
      text = "{bad";
      expect(await index.worldbook()).toEqual([]);
      expect(await index.worldbook()).toEqual([]);
      text = undefined;
      expect(await index.worldbook()).toEqual([]);
      text = second;
      expect(await index.worldbook()).toEqual([{ ...entry, title: "竹叶" }]);
      for (const source of [first, "{bad", second]) {
        expect(parse.mock.calls.filter(([value]) => value === source)).toHaveLength(1);
      }
    } finally { parse.mockRestore(); }
  });

  it("loads verbatim public intro and source-order opening without reading the corpus", async () => {
    const track = vi.fn(readText);
    const index = createStoryIndex({ readText: track });
    const { intro, narration } = await index.opening();
    const manual = await readText(manualPath);
    const source = manual.split(/### 固定导语\s*\r?\n/)[1]!.split(/\r?\n## 1\. 先读哪些/)[0]!.trim();
    expect(intro).toBe(source.split(/\r?\n/).map(s => s.replace(/^> ?/, "").replace(/^## /, "").replace(/\*\*/g, "")).join("\n"));
    expect(narration).toBe(quotedGateOpening(manual));
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).not.toHaveBeenCalledWith(originalPath);
  });
  it.each(["v22.0", "v22.8", "v24.5", "v25.1"])("continues the delivered %s gate opening", async version => {
    const index = createStoryIndex({ readText });
    const ctx = context("S01");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我端详前面的桌子。" } };
    ctx.history = [{ block_id: "opening", turn_id: "t", candidate_id: "c", kind: "narration", seq: 0,
      text: quotedGateOpening(await readFile(resolve(`哀鸿·雪落无声_${version}`, manualPath), "utf8")) }];
    const { writer } = await buildStoryContext(index, ctx);
    expect(writer.user).toContain("固定开场已经交付，从玩家当前行动接续");
    expect(writer.user).not.toContain("让高个实际开口抱怨");
  });
  it("retains section references and retrieves neighboring entries including a chunk boundary", async () => {
    const index = createStoryIndex({ readText });
    const tutorial = await index.section(manualPath,"第三段 偷听教学");
    expect((await readText(manualPath)).split(/\r?\n/)[tutorial.line - 1]).toBe("### 第三段 偷听教学");
    const entries = await index.originalEntry(1200);
    expect(entries.map(r => [r.id,r.chunk])).toEqual([[1199,"chunk-001"],[1200,"chunk-001"],[1201,"chunk-002"]]);
    expect(entries[1]!.text).not.toContain('<a id=');
    expect((await index.originalEntry(117621)).at(-1)?.id).toBe(117621);
    expect(await index.searchOriginal("麦穗",1)).toEqual([{ id: 4, chunk: "chunk-001" }]);
  });
  it("loads complete Writer books and keeps the Extractor free of private source text", async () => {
    const track = vi.fn(readText);
    const index = createStoryIndex({ readText: track });
    const ctx = context("S02");
    ctx.state = { ...ctx.state, reflection: ["隔离测试的私有角色推测"] };
    ctx.history = [{ block_id: "shown", turn_id: "t", candidate_id: "c", kind: "narration", seq: 0,
      text: "玩家公屏的上一句。" }];
    const { trace, writer, extractor } = await buildStoryContext(index, ctx);
    expect(track).not.toHaveBeenCalledWith(originalPath);
    const privateManual = "主持人选定的本局 D0（二月十八至二十五之间自定）";
    expect(writer.system).toContain(privateManual);
    expect(writer.user).toContain("玩家公屏的上一句");
    expect(trace.sources.map(s => s.ref)).toEqual(expect.arrayContaining([manualPath, charactersPath]));
    expect(writer.segments.find(s => s.kind === "manual")?.text === await readText(manualPath)).toBe(true);
    expect(writer.segments.find(s => s.kind === "characters")?.text === await readText(charactersPath)).toBe(true);
    expect(JSON.stringify(trace)).not.toContain(privateManual);
    expect(extractor.context.source_refs).toEqual(trace.sources.map(source => source.ref));
    expect(JSON.stringify(extractor.context)).not.toContain(privateManual);
    expect(JSON.stringify(extractor.context)).not.toMatch(/玩家公屏的上一句|隔离测试的私有角色推测/u);
    expect(JSON.parse(writer.user).幕后人物记忆).toMatchObject({ 她的心境: ["隔离测试的私有角色推测"] });
  });
  it("keeps the full standing prefix byte-identical when the same scene gains history and a turn-specific source", async () => {
    const index = createStoryIndex({ readText });
    const first = context("S02");
    first.state = { ...first.state, relationships: "offered",
      calendar: { ...calendarFor(first.state), clock: storyMoment(2, 11, 14) } };
    first.command = { ...first.command, command_type: "player_action", payload: { text: "我听她说。" } };
    first.history = [{ block_id: "one", turn_id: "t", candidate_id: "c", kind: "narration", seq: 0, text: "她把茶碗搁下。" }];
    const second: StoryContext = {
      ...first,
      state: { ...first.state, calendar: { ...calendarFor(first.state), clock: storyMoment(2, 11, 14.5) } },
      history: [...first.history, { ...first.history[0]!, block_id: "two", seq: 1, text: "门外有一声咳嗽。" }],
      command: { ...first.command, command_type: "player_action", payload: { text: "我记得你为我送粥。" } },
    };
    const a = await buildStoryContext(index, first);
    const b = await buildStoryContext(index, second);
    expect(Buffer.from(b.writer.system)).toEqual(Buffer.from(a.writer.system));
    expect(a.writer.system.length).toBeGreaterThan(100_000);
    const cutoff = a.writer.user.indexOf('],"当前场景"');
    expect(cutoff).toBeGreaterThan(0);
    expect(Buffer.from(b.writer.user).subarray(0, Buffer.byteLength(a.writer.user.slice(0, cutoff))))
      .toEqual(Buffer.from(a.writer.user.slice(0, cutoff)));
    const newer = JSON.parse(b.writer.user);
    expect(newer.当前场景.时刻).toBe("14:30");
    expect(Object.keys(newer).at(-1)).toBe("本轮输入");
    expect(newer).not.toHaveProperty("本轮参考");
    expect(b.extractor.system).toBe(a.extractor.system);
    const ooc = await buildStoryContext(index, { ...second,
      command: { ...second.command, command_type: "ooc_question", payload: { text: "附近能看见什么？" } },
    });
    expect(ooc.writer.system).not.toContain("常驻原稿指导");
    expect(ooc.writer.system.length).toBeLessThan(2048);
    expect(ooc.trace.sources).toEqual([]);
  });
  it("keeps an old open appointment ahead of older prose without reviving a closed one", async () => {
    const ctx = context("S02");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "听她说下去。" } };
    const meeting = "【待办·散戏】" + "甲".repeat(520) + "明晨回到原地";
    const closed = "【待办·旧约】茶馆";
    ctx.state = { ...ctx.state, host: { maps: [], notes: [meeting, closed, "【已结·旧约】已经取消",
      ...Array.from({ length: 45 }, (_, i) => i + "乙".repeat(200))] } };
    ctx.history = Array.from({ length: 160 }, (_, seq) => ({ block_id: "b" + seq, turn_id: "t", candidate_id: "c",
      kind: "narration", seq, text: "檐下雪落。".repeat(44) + seq }));
    const result = await buildStoryContext(createStoryIndex({ readText }), ctx);
    for (const built of [result, result.writerPrompt(["补写末段。".repeat(160)])]) {
      const { writer, trace } = built;
      expect(trace.history_omitted).toBeGreaterThan(0);
      expect(writer.system.length + writer.user.length).toBeLessThanOrEqual(180_000);
      expect(JSON.parse(writer.user).主持记录.待办事项).toEqual([meeting]);
      expect(writer.user).toContain(ctx.history.at(-1)!.text);
      expect(writer.user).not.toContain(closed);
    }
    expect(JSON.stringify(result.extractor)).not.toContain(meeting);
  });

  it("trims history and lore under pressure and preserves mandatory material even above budget", async () => {
    const ctx = context("S01");
    const text = "请考据原作条目 #112919。";
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
    ctx.history = [{ block_id: "old", turn_id: "t", candidate_id: "c", kind: "narration", seq: 0, text: "旧文".repeat(5000) }];
    const characters = "角色".repeat(1000);
    const supplement = "改".repeat(16_001) + "\n收尾。";
    let manual = "手".repeat(155_000);
    const index = createStoryIndex({ readText: path => Promise.resolve(path === manualPath ? manual : path === charactersPath
      ? characters : path.startsWith("03") ? supplement : readText(path)) });
    const fits = await buildStoryContext(index, ctx);
    expect(fits.writer.system.length + fits.writer.user.length).toBeLessThanOrEqual(180_000);
    expect(JSON.parse(fits.writer.user).当前场景.时刻换算).toBeUndefined();
    expect(fits.trace.history_omitted).toBe(1);
    expect(fits.writer.segments.some(segment => segment.kind === "lore_excerpt")).toBe(true);
    manual += "规则".repeat(5_000);
    const overflow = await buildStoryContext(index, ctx);
    const fields = JSON.parse(overflow.writer.user);
    expect(Object.keys(fields).slice(-2)).toEqual(["编剧补充规则", "本轮输入"]);
    expect(fields.本轮输入).toBe(text);
    expect(fields.编剧补充规则 === supplement).toBe(true);
    expect(overflow.writer.segments.find(segment => segment.kind === "manual")?.text === manual).toBe(true);
    expect(overflow.writer.segments.find(segment => segment.kind === "characters")?.text === characters).toBe(true);
    expect(overflow.writer.segments.some(segment => segment.kind === "lore_excerpt")).toBe(false);
    expect(overflow.repair_attempts).toHaveLength(2);
  });
  it("loads the author's full R1 question on a relevant memory and retains a pending real question", async () => {
    const ctx = context("S02");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text:"我记得你为我送粥。" } };
    ctx.state = { ...ctx.state, response_point: { type:"npc_question_pending", question:"你还记得那天吗？" } };
    const prompt = await buildStoryContext(createStoryIndex({ readText }),ctx);
    expect(prompt.writer.system.includes("那你还记得你是怎样待我的吗？")).toBe(true);
    expect(prompt.writer.user).toContain("你还记得那天吗？");
    expect(prompt.trace.sources.some(s => s.ref === charactersPath && !s.truncated)).toBe(true);
  });
  it("only matches selected sections for OOC and lets the host resolve changes of visibility during a turn", async () => {
    const index = createStoryIndex({ readText });
    const lookup = vi.spyOn(index, "section");
    const gate = context("S01");
    gate.command = { ...gate.command, command_type: "ooc_question", payload: { text: "偷听要如何判定？请查原作条目 #112919。" } };
    await buildStoryContext(index, gate);
    expect(lookup.mock.calls).toEqual([[manualPath, "2.2 一颗骰子，两种结果"]]);
    lookup.mockClear();

    const talk = context("S02");
    const visible = await buildStoryContext(index, talk);
    expect(visible.extractor.context.illustration_options.some(option => option.kind === "cg06")).toBe(true);
    talk.state = { ...talk.state, location: "courtyard_outer_wall", visibility: "behind_wall" };
    talk.command = { ...talk.command, command_type: "continue_narration", payload: {} };
    const hidden = await buildStoryContext(index, talk);
    expect(hidden.extractor.context.illustration_options).toEqual(visible.extractor.context.illustration_options);
    expect(hidden.writer.system === visible.writer.system).toBe(true);
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    "我强装镇定，支撑自己没有发热的迹象，往官差那里走",
    "我走向当差。",
    "我照实回答查问。",
    "我站到桌边。",
    "我到了门洞。",
    "队伍排到我了。",
    "轮到我了。",
    "我继续受查。",
    "我上前。",
  ])("retrieves the gate checkpoint for the natural action %s", async (text) => {
    const track = vi.fn(readText);
    const ctx = context("S01");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
    const prompt = await buildStoryContext(createStoryIndex({ readText: track }), ctx);
    expect(prompt.writer.system.includes("第四段 临到城门")).toBe(true);
    expect(prompt.writer.system).toContain("问姓名、来处，停下来听他答");
    expect(track).not.toHaveBeenCalledWith(originalPath);
    expect(track).toHaveBeenCalledWith(charactersPath);
  });

  it("keeps the same open host contract for a reply, a transfer and a freely chosen destination", async () => {
    const ctx = context("S01");
    ctx.state = { ...ctx.state, response_point: { type: "npc_question_pending", question: "路上发热没有？" } };
    const index = createStoryIndex({ readText });
    let system: string | undefined;
    for (const text of ["方，方知宥。秀才。路上冻的。", "我同意转送，跟车夫去观察院。", "我回到旧日同窗的宅子。"]) {
      const { writer, extractor } = await buildStoryContext(index, { ...ctx,
        command: { ...ctx.command, command_type: "player_action", payload: { text } },
      });
      system ??= writer.system;
      expect(writer.system === system).toBe(true);
      expect(writer.system).toContain("第四段 临到城门");
      expect(writer.system).toContain("location_label");
      expect(writer.user).toContain(text);
      expect(writer.user).toContain("路上发热没有？");
      expect(JSON.stringify(extractor)).not.toMatch(/turn_preset|event_choices|scene_moves|calendar_focus/u);
    }
  });

  it("supplies clock limits without deciding whether an action needs a check", async () => {
    const index = createStoryIndex({ readText });
    const gate = context("S01");
    gate.command = { ...gate.command, command_type: "player_action", payload: { text: "我走到官差面前。" } };
    const opening = await buildStoryContext(index, gate);
    expect(opening.extractor.context.action_time_limit_minutes).toBe(10_080);
    expect(opening.extractor.context.calendar).toEqual({ clock: expect.any(Object) });
    expect(opening.extractor.context).not.toHaveProperty("ending");
    expect(opening.writer.system).toContain("gate_eavesdropping");
    gate.command = { ...gate.command, payload: { text: "我侧耳细听前面两人说话。" } };
    const next = await buildStoryContext(index, gate);
    expect(next.writer.system === opening.writer.system).toBe(true);
    expect(next.extractor.system).toBe(opening.extractor.system);
    expect(next.extractor.context).not.toHaveProperty("eavesdropping_decision");
    expect(next.writer.user).toContain("选本事、讲解规则和选择掷骰方式由界面展示");
    expect(opening.writer.user).toContain("只看守卫、不想偷听或离队等其他行动照常裁定");
    for (const patch of [{ gate_queue: false }, { gate_tutorial_used: true }]) {
      const elsewhere = await buildStoryContext(index, { ...gate, state: { ...gate.state, ...patch } });
      expect(elsewhere.writer.user).not.toContain("选本事、讲解规则和选择掷骰方式由界面展示");
    }
  });

  it("leaves same-turn contact up to the host and keeps voice identity in the current state", async () => {
    const ctx = context("S03");
    ctx.command = { ...ctx.command, command_type: "continue_narration", payload: {} };
    const result = await buildStoryContext(createStoryIndex({ readText }), ctx);
    expect(result.extractor.context.visibility).toBe(ctx.state.visibility);
    expect(result.extractor.context.identity_known).toBe(ctx.state.identity_known);
    expect(result.extractor.context).not.toHaveProperty("scene_contacts");
    expect(result.writer.system).toContain("unknown_voice");
  });

  it("keeps the full prefix across actual D0 and orders while supplying only current calendar facts", async () => {
    const index = createStoryIndex({ readText });
    const ctx = context("S02");
    const calendar = calendarFor(ctx.state);
    const at = storyMoment(3,12,14);
    ctx.state = { ...ctx.state,calendar:{ ...calendar,clock:at,milestones:{ doduo_onset:storyMoment(3,8,9) } } };
    const first = await buildStoryContext(index,ctx);
    const actual = JSON.parse(first.writer.user).主持记录.历次记载;
    expect(actual).toHaveProperty("milestones", { doduo_onset: storyMoment(3,8,9) });
    expect(first.extractor.context.calendar).toEqual({ clock: at });
    ctx.state = { ...ctx.state,calendar:{...ctx.state.calendar!,milestones:{
      ...ctx.state.calendar!.milestones,return_order_received:at,
    }} };
    const ordinary = await buildStoryContext(index,ctx);
    expect(JSON.parse(ordinary.writer.user).主持记录.历次记载.milestones).toMatchObject({ return_order_received: at });
    expect(ordinary.extractor.context.calendar).not.toHaveProperty("milestone_ids");
    ctx.state = { ...ctx.state, calendar:{ ...ctx.state.calendar!,
      inquiry: { basis: { kind: "original" }, verified_at: at },
      milestones:{ ...ctx.state.calendar!.milestones, inquiry_order_received: at },
    } };
    const ordered = await buildStoryContext(index,ctx);
    expect(ordered.writer.system === first.writer.system && ordinary.writer.system === first.writer.system).toBe(true);
    expect(JSON.parse(ordered.writer.user).主持记录.历次记载.milestones).toMatchObject({ inquiry_order_received: at });
    expect(JSON.stringify(ordered.extractor)).not.toContain("inquiry_order_received");
  });
  it("uses this branch's threshold, visits, wall and message state only in the GM prompt", async () => {
    const index = createStoryIndex({ readText });
    const ctx = context("S02");
    const at = storyMoment(2, 12, 14);
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我抬头打量门房。" } };
    ctx.state = { ...ctx.state, location: "prince_residence_doorway",
      scene: { ...ctx.state.scene, location_label: "主府门边" },
      calendar: { ...calendarFor(ctx.state), clock: at, wall: { site: "main_residence", discovered_at: at, discovered_place: "west_wall_south" } },
      mansion: { doorway_side: "inside", day_visits: [{ at, scene: "dance" }], gate_reports: [{ at, participant: "zhiyou", word: "求见", address: "东巷" }],
        messages: [{ at, report_index: 0, outcome: "entrusted", word: "本分支尚未送到的口信" }] } };
    let result = await buildStoryContext(index, ctx);
    const record = JSON.parse(result.writer.user).主持记录;
    expect(record.历次记载.wall).toEqual(ctx.state.calendar!.wall);
    expect(record.王府).toEqual(ctx.state.mansion);
    expect(record.王府.doorway_side).toBe("inside");
    expect(JSON.stringify(result.extractor)).not.toMatch(/本分支尚未送到的口信|west_wall_south|palace-chase|王府图\/主持用/u);
    ctx.state.mansion!.doorway_side = "outside";
    result = await buildStoryContext(index, ctx);
    expect(JSON.parse(result.writer.user).主持记录.王府.doorway_side).toBe("outside");
    ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "此刻我看得见什么？" } };
    result = await buildStoryContext(index, ctx);
    expect(result.writer.user + result.writer.system + JSON.stringify(result.extractor)).not.toMatch(/本分支尚未送到的口信|west_wall_south|palace-chase|王府图\/主持用/u);
    expect(result.trace.sources).toEqual([]);
  });
  it("injects only the global and current stage sections at the user tail", async () => {
    const stages = [
      "W01_FIRST_NIGHT", "W02_POX_TEMPLE_DAY11", "W03_POX_TEMPLE_DAY12_TALK", "W04_HUODE_OLD_LIN",
      "W05_CITY_SHOP_INVESTIGATION", "W06_DAY15_BANQUET", "W07_COURTYARD_DAILY", "W08_COURTYARD_WALL_SACHET",
      "W09_INQUIRY_TIGHTENED", "W10_DEPARTURE_FERRY_FATE", "W11_RECONCILIATION",
    ] as const;
    const global = "全局通用：每句须有来处。";
    const raw = ["# 编剧札记", "这段是文件前言。",
      ...stages.map(id => `## [stage:${id}] 节点备注\r\n${id} 对应叮嘱。`),
      "## [global] 全局通用", global,
    ].join("\r\n");
    const index = createStoryIndex({ readText: path => path === supplementRulesPath ? Promise.resolve(raw) : readText(path) });
    const base = context("S02");
    const ctx: StoryContext = { ...base, command: { ...base.command, command_type: "player_action", payload: { text: "我望向门边。" } } };
    let prefix: string | undefined;
    async function assertScope(state: StoryContext["state"], id: typeof stages[number]) {
      const { writer, trace } = await buildStoryContext(index, { ...ctx, state });
      const expected = global + "\n\n" + id + " 对应叮嘱。";
      expect(Object.keys(JSON.parse(writer.user)).slice(-2)).toEqual(["编剧补充规则", "本轮输入"]);
      expect(JSON.parse(writer.user).编剧补充规则).toBe(expected);
      expect(writer.segments.find(segment => segment.kind === "supplement")).toMatchObject({
        label: `${supplementRulesPath}（全局 + ${id.slice(0, 3)}）`, role: "user", text: expected,
      });
      expect(trace.sources).toContainEqual({ ref: supplementRulesPath, characters: expected.length, truncated: false });
      prefix ??= writer.system;
      expect(writer.system === prefix).toBe(true);
    }
    for (const id of stages) {
      const { state } = developmentCheckpoint(id);
      await assertScope(state, id);
    }
    const court = developmentCheckpoint("W07_COURTYARD_DAILY").state;
    const chosen = reduceEvent(court, { type: "host_recorded", change: { supplement_stage: "W06_DAY15_BANQUET" } });
    expect(chosen.scene).toEqual(court.scene);
    await assertScope(chosen, "W06_DAY15_BANQUET");
    await assertScope(reduceEvent(chosen, { type: "host_recorded", change: {} }), "W07_COURTYARD_DAILY");
    const calendar = calendarFor(court);
    await assertScope({ ...court, location: "qianhai_banquet", scene: { ...court.scene, location_label: "前海席间" },
      calendar: { ...calendar, clock: storyMoment(2, 16, 0.1) } }, "W06_DAY15_BANQUET");
    await assertScope({ ...court, calendar: { ...calendar, clock: storyMoment(3, 19, 14) } }, "W07_COURTYARD_DAILY");
    const onset = storyMoment(2, 16, 8);
    await assertScope({ ...court, calendar: { ...calendar, clock: storyMoment(2, 23, 14),
      milestones: { doduo_onset: onset } } }, "W07_COURTYARD_DAILY");
    await assertScope({ ...court, calendar: { ...calendar, clock: storyMoment(2, 24, 14),
      milestones: { doduo_onset: onset } } }, "W09_INQUIRY_TIGHTENED");
    await assertScope({ ...court, calendar: { ...calendar, clock: storyMoment(2, 23, 14),
      milestones: { doduo_onset: onset, inquiry_order_received: storyMoment(2, 23, 9) } } }, "W09_INQUIRY_TIGHTENED");
    const temple = developmentCheckpoint("W03_POX_TEMPLE_DAY12_TALK").state;
    await assertScope({ ...temple, location: "city_street" }, "W03_POX_TEMPLE_DAY12_TALK");
    const departure = developmentCheckpoint("W11_RECONCILIATION").state;
    await assertScope({ ...departure, ending: { ...departure.ending!, phase: "afterword" } }, "W11_RECONCILIATION");
  });

  it("preserves an unscoped legacy supplement verbatim", async () => {
    const legacy = "  # 编剧旧札\r\n\r\n<!-- 留原样 -->\r\n## 普通二级标题\r\n留一寸话。\r\n  ";
    const index = createStoryIndex({ readText: path => path === supplementRulesPath ? Promise.resolve(legacy) : readText(path) });
    const { writer } = await buildStoryContext(index, context("S02"));
    expect(JSON.parse(writer.user).编剧补充规则).toBe(legacy);
    expect(writer.segments.find(segment => segment.kind === "supplement")).toMatchObject({
      label: `${supplementRulesPath}（全局）`, role: "user", text: legacy, truncated: false,
    });
    expect(writer.system.includes(legacy)).toBe(false);
  });

  it("loads the official global supplement into the scoped user segment", async () => {
    const { writer } = await buildStoryContext(createStoryIndex({ readText }), context("S02"));
    const segment = writer.segments.find(segment => segment.kind === "supplement");
    expect(segment).toMatchObject({
      label: `${supplementRulesPath}（全局）`, role: "user", text: expect.stringContaining("**这回是谁在听。**"),
    });
    expect(segment!.text).not.toContain("## [global]");
    for (const instruction of ["起身走动才听到窸窣", "顾福的家书", "旧水关", "春杏当日下午去他留的地方", "鸣玉园就在什刹海西胡同"]) {
      expect(segment!.text).toContain(instruction);
    }
    expect(JSON.parse(writer.user).编剧补充规则).toBe(segment!.text);
  });

  it.each([
    ["痘神庙大殿", "痘神庙前殿", "pox_temple"],
    ["痘神庙墙边", "痘神庙后殿", "observation_ward"],
    ["痘神庙侧门外的小摊", "痘神庙侧门外的小摊", "pox_temple"],
  ])("continues the saved v22.8 temple scene %s using the proper hall", async (savedLabel, label, anchor) => {
    const ctx = context("S02");
    ctx.state = { ...ctx.state, location: "pox_temple", scene: { ...ctx.state.scene, location_label: savedLabel },
      calendar: { ...calendarFor(ctx.state), clock: storyMoment(2, 12, 7), milestones: {} } };
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我看看周围。" } };
    const { writer, extractor } = await buildStoryContext(createStoryIndex({ readText }), ctx);
    expect(JSON.parse(writer.user).当前场景.地点).toBe(label);
    expect(extractor.context.location).toBe(anchor);
    expect(JSON.parse(writer.user).当前场景.地点锚点).toBe(anchor);
    expect(extractor.context).not.toHaveProperty("turn_preset");
    expect(ctx.state.scene.location_label).toBe(savedLabel);
    expect(ctx.state.location).toBe("pox_temple");
  });

  it.each([
    ["wb_1645_final_farewell", "藏身处"],
    ["wb_lingyin_pavilion", "弹琴"],
    ["wb_oldlin_river", "水上营生"],
    ["wb_oldlin_debt", "带路"],
    ["wb_oldlin_care", "照护"],
    ["r2_07_exact_example", "因为你就是你呀，翩翩。你本来就值得被爱。"],
  ])("retrieves official worldbook entry %s in response to its keyword", async (id, text) => {
    const index = createStoryIndex({ readText });
    const entry = (await index.worldbook()).find(candidate => candidate.id === id);
    expect(entry).toMatchObject({ enabled: true, keywords: expect.arrayContaining([text]), content: expect.stringMatching(/\S/u) });
    const ctx = context("S02");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
    const { writer } = await buildStoryContext(index, ctx);
    expect(writer.segments).toContainEqual(expect.objectContaining({
      kind: "lore_excerpt", role: "user", id: "世界书 · " + entry!.title, text: entry!.content,
    }));
  });

  it("sends the bridge, song and both reactions together when only 琵琶 matches", async () => {
    const ctx = context("S02");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "还记得那晚的琵琶声吗？" } };
    const index = createStoryIndex({ readText });
    const entry = (await index.worldbook()).find(row => row.id === "wb_lingyin_pavilion")!;
    const { writer } = await buildStoryContext(index, ctx);
    const lore = writer.segments.filter(s => s.kind === "lore_excerpt");
    expect(lore).toEqual([expect.objectContaining({
      id: "世界书 · 泠音阁旧事", text: entry.content, truncated: false,
    })]);
    expect(entry.content).toMatch(/林翩翩踮起脚尖.*一曲清歌.*我愣愣地看着她.*林翩翩：“好美……她就像天上的仙子一样。”/su);
    expect(entry.content.match(/那位泠音阁头牌花魁/g)).toHaveLength(1);
    expect(writer.user).toContain(JSON.stringify(entry.content));
  });

  it("skips disabled, unusable, missing and malformed worldbook entries", async () => {
    const entry = { id: "sachet", title: "香囊细节", enabled: false, keywords: ["香囊"], content: "这段不应进入正文上下文。" };
    let raw: string | undefined = JSON.stringify({ version: 1, entries: [
      entry, { ...entry, id: "blank", enabled: true, keywords: ["  "] }, { ...entry, enabled: true, keywords: "香囊" },
    ] });
    const index = createStoryIndex({ readText: async path => {
      if (path !== worldbookPath) return readText(path);
      if (raw === undefined) throw new Error("ENOENT");
      return raw;
    } });
    const ctx = context("S02");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我看看香囊。" } };
    for (const contents of [raw, undefined, "{bad json", '{"version":2,"entries":[]}']) {
      raw = contents;
      const { writer } = await buildStoryContext(index, ctx);
      expect(writer.segments.some(segment => segment.kind === "lore_excerpt")).toBe(false);
    }
  });
  it("loads adjacent original entries on an explicit out-of-character reference", async () => {
    const ctx = context("S01");
    ctx.command = { ...ctx.command, command_type:"ooc_question", payload:{ text:"原作条目 #112919 写的什么？" } };
    const prompt = await buildStoryContext(createStoryIndex({ readText }),ctx);
    expect(prompt.trace.sources.map(s => s.ref).filter(r => r.startsWith("02#"))).toEqual(["02#112918","02#112919","02#112920"]);
    expect(prompt.writer.segments.filter(segment => segment.kind === "lore_excerpt").map(segment => segment.id))
      .toEqual(["02#112918", "02#112919", "02#112920"]);
    expect(prompt.writer.user.length).toBeLessThan(24000);
  });
  it("does not allow out-of-character questions or unknown-voice text to change the scene or reveal the speaker", async () => {
    const ctx = context("S03");
    const proposal = internalFixtures.S03.proposals[0]!;
    const unknown = { ...ctx, state: { ...ctx.state, identity_known:false, visibility:"unknown_voice" as const } };
    const bad = { ...proposal, blocks: [{ kind:"dialogue", text:"林翩翩叹气了。" }] };
    expect(() => validateProposal(bad,unknown)).toThrow("INVALID_PROPOSAL");
    const ooc = { ...ctx, command: { ...ctx.command, command_type:"ooc_question" as const, payload:{ text:"怎么掷骰？" } } };
    await expect(createFixedNarrator(() => proposal).propose(ooc)).rejects.toThrow("INVALID_PROPOSAL");
  });
});
