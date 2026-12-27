import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import type { StoryContext } from "@xueluo/contracts/internal";
import { buildStoryContext, createFixedNarrator, validateProposal } from "../../packages/engine/src/narrative/index.js";
import { canonicalSource } from "../../packages/engine/src/narrative/proposal-validator.js";
import { charactersPath, createStoryIndex, gateOpening, legacyStoryReleases, loadManifestPath, manualPath, originalPath, ruleSources, sourceInventory, storyVersion, supplementRulesPath, worldbookPath } from "../../packages/engine/src/retrieval/index.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { reduceEvent } from "../../packages/engine/src/domain/reducer.js";
import { developmentCheckpoint } from "../../packages/engine/src/runtime/development-checkpoints.js";
import { historicalGateOpening, legacyStorySource, readGitBlob } from "../support/game.js";

const root = resolve(`哀鸿·雪落无声_${storyVersion}`);
const readText = (p: string) => readFile(resolve(root, p), "utf8");
const readLegacy = (p: string) => legacyStorySource.readText(p);
it("retries a temporary story read failure without falling back to a different book", async () => {
  const read = vi.fn(readText).mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "EBUSY" }));
  const index = createStoryIndex({ readText: read });
  expect(await index.loadManifest()).not.toBeNull();
  expect(read.mock.calls).toEqual([[loadManifestPath], [loadManifestPath]]);
});
function quotedGateOpening(manual: string): string {
  const part = manual.split(/### 第一段 队伍里\s*\r?\n/)[1]!.split(/\r?\n### 第二段 前面两人说话/)[0]!;
  return part.split(/\r?\n/).filter(row => row.startsWith("> ")).map(row => row.slice(2)).join("\n\n");
}
function context(fixture: keyof typeof internalFixtures): StoryContext {
  const f = internalFixtures[fixture];
  return { story_version: storyVersion, campaign_id: "test", branch_id: "main", turn_id: "current", generation_attempt_id: "g",
    state_version: 0, session_revision: 0, state: f.initial_state, command: f.commands[0]!, history: [] };
}

describe("v28.2 author materials", () => {
  it("verifies the 47 runtime source files byte-for-byte", async () => {
    const index = createStoryIndex({ readText, readBytes: p => readFile(resolve(root, p)) });
    expect(sourceInventory).toHaveLength(47);
    expect(await index.verifySourceFiles()).toEqual(sourceInventory.map(s => ({ path: s.path, matches: true })));
    expect(createHash("sha256").update(JSON.stringify(sourceInventory.map(s => [s.path, s.size, s.sha256]))).digest("hex"))
      .toBe("051c8e1242fd555b086e63e8f863dcff4f55715b43560df151074cfbce7a7211");
  });
  it.each(["v19.0", "v20.0", "v22.0", "v22.8", "v23.3", "v23.4", "v24.1", "v24.5", "v25.1", "v26.5", "v27.0", "v28.1"] as const)("matches the legacy %s fingerprint", async version => {
    expect(legacyStoryReleases[version]).toMatch(/^[0-9a-f]{64}$/u);
    const release = resolve(`哀鸿·雪落无声_${version}`);
    const tag = `script-${version}`;
    const hasScriptTag = (version === "v24.5" || version === "v25.1" || version === "v26.5" || version === "v27.0" || version === "v28.1") && (() => {
      try {
        execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`], { stdio: "ignore", windowsHide: true });
        return true;
      } catch {
        return false;
      }
    })();
    if (!existsSync(release) && !hasScriptTag) return;
    // Legacy releases must keep their original inventory even if future
    // releases add chapters or split a book into several files.
    const files = existsSync(release)
      ? (await readdir(release, { recursive: true, withFileTypes: true }))
        .filter(entry => entry.isFile())
        .map(entry => relative(release, join(entry.parentPath, entry.name)).split(sep).join("/")).sort()
      : execFileSync("git", ["ls-tree", "-r", "-z", "--name-only", tag], { windowsHide: true })
        .toString("utf8").split("\0").filter(Boolean).sort();
    const books = files.includes(loadManifestPath)
      ? [loadManifestPath, ...["常驻", "详本", "简本", "后日谈"].flatMap(folder =>
        files.filter(path => path.startsWith(folder + "/") && path.endsWith(".md"))), "索引/按事件查阅.md"] : [];
    const legacyFiles = [manualPath, version === "v19.0" ? "01_人物与CG.md" : charactersPath, originalPath,
      ...books, ...sourceInventory.filter(source => source.path.startsWith("CG/") && source.path <= (version === "v28.1" ? "CG/12.png" : "CG/07.png")).map(source => source.path)];
    const inventory = await Promise.all(legacyFiles.map(async path => {
      const bytes = existsSync(release) ? await readFile(resolve(release, path)) : readGitBlob(tag, path);
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (path === originalPath && version !== "v19.0") {
        expect(digest).toBe(sourceInventory.find(source => source.path === path)!.sha256);
      }
      return [path, bytes.length, digest];
    }));
    expect(createHash("sha256").update(JSON.stringify(inventory)).digest("hex")).toBe(legacyStoryReleases[version]);
  });
  it("resolves original rule references and the new scene references", async () => {
    const index = createStoryIndex({ readText });
    for (const source of Object.values(ruleSources)) {
      if ("path" in source) expect((await index.section(source.path, "anchor" in source ? source.anchor : source.title)).text, source.path).toMatch(/\n\s*\S/u);
    }
    expect(await index.section(charactersPath, "ref-r0")).toMatchObject({ title: "R0　她也认出了知宥" });
    expect(await index.section(charactersPath, "ref-r05")).toMatchObject({ title: "R0.5　你为什么来北京？" });
    expect(await index.section(charactersPath, "ref-r7")).toMatchObject({ title: "R7　临别才答的那一句" });
    expect(await index.section(charactersPath, "ref-1649")).toMatchObject({ title: "1649年的林翩翩" });
    for (const id of ["1", "2", "3", "4", "41", "42", "43", "44", "6", "8"]) {
      expect((await index.section(charactersPath, "ref-r" + id)).title).toContain("R" + id.split("").join("."));
    }
    expect((await index.section(charactersPath, "ref-r4")).title).toContain("R4 与 R5 合并");
    expect((await index.section("常驻/3_城内外.md", "temple-night")).title).toBe("留观期间的出入与晨检");
    expect((await index.section("详本/12.md", "fan-12")).title).toBe("5.3b 二月十二 她又来痘神庙");
    expect((await index.section("常驻/1_主持与判定.md", "npc-evidence")).title).toBe("轮到谁开口，就从谁的见闻接笔。");
    expect((await index.section("常驻/4_春杏捎话.md", "theatre-14")).text).toContain("什刹海西胡同鸣玉园唱京剧《荆轲刺秦王》");
    expect((await index.section("常驻/4_春杏捎话.md", "gate-visits")).text).toContain("十一、十二日白天留址，当天下午便去");
    for (const [source, text] of [
      [ruleSources.mansionCourts, "进前院才给前院图"], [ruleSources.mansionPianpianVisit, "知宥专程来找，当天就给相见的工夫"],
      [ruleSources.mansionDays, "同档第二次普通白日来访换另一景"],
      [ruleSources.mansionPrinceVisit, "海成站在多铎所在的房门口"], [ruleSources.mansionChases, "三关全部过才脱身"],
      [ruleSources.wakingOnDay11, "醒来等玩家决定。躺着就留在铺上"], [ruleSources.gufuHelp, "主动提议捎他回城"],
      [ruleSources.oldWaterGate, "旧水关，以前有人从那边进过城"],
      [ruleSources.mansionPrinceVisit, "回府后才又在房门前当差"], [ruleSources.mansionGateVisits, "知宥听到才算送达"],
    ] as const) expect((await index.section(source.path, "anchor" in source ? source.anchor : source.title)).text).toContain(text);
    expect((await index.section(charactersPath, "lin")).text).toContain("早年替清兵带路");
    for (const section of [await index.section(ruleSources.huodeRite.path, ruleSources.huodeRite.title), await index.section(charactersPath, "lin")]) {
      expect(section.text).toContain("我眼下没工夫");
      expect(section.text).toContain("见礼");
    }
    expect((await index.section("详本/15.md", "banquet-15")).text).toContain("曲终，先看他们约好在哪里见");
    const gate = (await index.section("详本/10.md", "gate-wine")).text;
    expect(gate).toContain("先办完知宥的查验，再演快马到关");
    expect(gate).toContain("到这里停，等玩家行动");
    expect(gate).toContain("这句话与下文写在同一条回复里");
    expect((await index.section("详本/15.md", "dance-15")).title).toBe("登台与献舞");
  });

  it("validates every manifest key, refreshes hot edits and isolates the cached data", async () => {
    const source = JSON.parse(await readText(loadManifestPath));
    let text: string | undefined = "\uFEFF" + JSON.stringify(source);
    const index = createStoryIndex({ async readText(path) {
      if (path !== loadManifestPath || text === undefined) throw new Error("missing");
      return text;
    } });
    const result = (await index.loadManifest())!;
    expect(result).toEqual(source);
    result.endings.HE.pop();
    result.resident.length = 0;
    result.stages["10/9"]!.pop();
    expect(await index.loadManifest()).toEqual(source);
    text = JSON.stringify({ ...source, version: "28.2" });
    expect((await index.loadManifest())?.version).toBe("28.2");
    const invalidKeys = { ...source.stages, "10/10": source.stages["10/9"] };
    delete invalidKeys["10/9"];
    for (const patch of [
      { version: "26.5" }, { version: "27x0" }, { stages: invalidKeys }, { extra: true },
      { stages: { ...source.stages, "16/14": [originalPath] } },
      { resident: source.resident.slice(1) }, { resident: [originalPath, ...source.resident.slice(1)] },
      { endings: { ...source.endings, 无名: undefined } }, { endings: { ...source.endings, HE: ["后日谈/../02_原作文本.md"] } },
      { on_demand: ["%2E%2E/private.md"] }, { checks: { test: "15/15" } },
    ]) {
      text = JSON.stringify({ ...source, ...patch });
      await expect(index.loadManifest()).rejects.toThrow("INVALID_STORY_SOURCE");
    }
    text = "{invalid";
    await expect(index.loadManifest()).rejects.toThrow("INVALID_STORY_SOURCE");
    text = undefined;
    expect(await index.loadManifest()).toBeNull();
    text = JSON.stringify(source);
    expect(await index.loadManifest()).toEqual(source);
  });

  it("keeps same-named books separate and blocks non-relative paths before the loader", async () => {
    const sources = new Map([["详本/15.md", "\uFEFF## 舞\n细节"], ["简本/15.md", "## 舞\n简记"]]);
    const read = vi.fn(async (path: string) => sources.get(path)!);
    const index = createStoryIndex({ readText: read });
    for (const path of ["/绝对.md", "\\根.md", "C:/test.md", "a/../秘密.md", "a/.. /秘密.md", "a\\..\\秘密.md",
      "./a.md", "详本//15.md", "%2e%2e/15.md", "详本/15.md#x.md", "a?b.md", "a\0b.md", "索引/装载.json"]) {
      await expect(index.fullBook(path)).rejects.toThrow("INVALID_STORY_PATH");
      await expect(index.section(path, "舞")).rejects.toThrow("INVALID_STORY_PATH");
      await expect(index.fullBookWithRefs(path)).rejects.toThrow("INVALID_STORY_PATH");
    }
    expect(read).not.toHaveBeenCalled();
    expect(await index.section("详本/15.md", "舞")).toMatchObject({ path: "详本/15.md", line: 1, text: "## 舞\n细节" });
    expect(await index.fullBookWithRefs("简本/15.md")).toMatchObject({ chapterRefs: ["简本/15.md#舞"], text: "## 舞\n简记" });
    sources.set("详本/15.md", "## 新舞\n新稿");
    expect((await index.chapters("详本/15.md"))[0]!.title).toBe("新舞");
    expect((await index.section("简本/15.md", "舞")).text).toBe("## 舞\n简记");
  });

  it("quotes the real ending books and falls back only for a legacy source", async () => {
    const track = vi.fn(readText);
    const index = createStoryIndex({ readText: track });
    expect((await index.banquetAfterword())[0]).toContain("永历三年二月");
    expect((await index.heInvitation()).at(-1)).toBe("欢迎回到永定门外。");
    expect(track.mock.calls.flat()).toEqual([loadManifestPath, "后日谈/PE.md", loadManifestPath, "后日谈/二周目.md"]);
    const legacy = createStoryIndex({ readText: readLegacy });
    expect(await legacy.loadManifest()).toBeNull();
    expect(await legacy.banquetAfterword()).toEqual(await index.banquetAfterword());
    expect(await legacy.heInvitation()).toEqual(await index.heInvitation());
    const broken = createStoryIndex({ readText: async path => path === "后日谈/PE.md"
      ? '<a id="banquet-pe-epilogue"></a>\n## 旧链接\n请见正文' : readText(path) });
    await expect(broken.banquetAfterword()).rejects.toThrow("INVALID_STORY_SOURCE");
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
    expect(narration).toBe(quotedGateOpening(await readText("详本/10.md")));
    expect(narration).toBe(gateOpening);
    expect(track.mock.calls.flat()).toEqual([manualPath, loadManifestPath, "详本/10.md"]);
    expect(track).not.toHaveBeenCalledWith(originalPath);
  });
  it.each(["v22.0", "v22.8", "v24.5", "v25.1", "v26.5", "v27.0"])("continues the delivered %s gate opening", async version => {
    const index = createStoryIndex({ readText });
    const ctx = context("S01");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "我端详前面的桌子。" } };
    ctx.history = [{ block_id: "opening", turn_id: "t", candidate_id: "c", kind: "narration", seq: 0,
      text: historicalGateOpening(version) }];
    const { writer } = await buildStoryContext(index, ctx);
    expect(writer.user).toContain("固定开场已经交付，从玩家当前行动接续");
    expect(writer.user).not.toContain("让高个实际开口抱怨");
  });
  it.each([gateOpening, gateOpening.replace("二十五岁，", "二十七岁。"), "城门前。\r\n雪停了。", "永定门外又下雪了。"])("checks opening delivery %#", async text => {
    const index = createStoryIndex({ readText });
    index.gateNarration = async () => " 城门前。\n雪停了。 ";
    const ctx = context("S01");
    ctx.history = [{ block_id: "opening", turn_id: "t", candidate_id: "c", kind: "narration", seq: 0, text }];
    expect((await buildStoryContext(index, ctx)).writer.user.includes("固定开场已经交付")).toBe(!text.startsWith("永定门外"));
  });
  it("retains section references and retrieves neighboring entries including a chunk boundary", async () => {
    const index = createStoryIndex({ readText });
    const tutorial = await index.section("详本/10.md","第三段 偷听教学");
    expect((await readText(tutorial.path)).split(/\r?\n/)[tutorial.line - 1]).toBe("### 第三段 偷听教学");
    const entries = await index.originalEntry(1200);
    expect(entries.map(r => [r.id,r.chunk])).toEqual([[1199,"chunk-001"],[1200,"chunk-001"],[1201,"chunk-002"]]);
    expect(entries[1]!.text).not.toContain('<a id=');
    expect((await index.originalEntry(117621)).at(-1)?.id).toBe(117621);
    expect(await index.searchOriginal("麦穗",1)).toEqual([{ id: 4, chunk: "chunk-001" }]);
  });
  it("loads the active manual and complete character book and keeps the Extractor free of private source text", async () => {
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
    const manifest = (await index.loadManifest())!;
    expect(trace.active_packs).toEqual(["16/9", ...manifest.stages["16/9"]!]);
    expect(trace.omitted_packs).toContain("简本/15.md");
    expect(trace.recalled_packs).toEqual([]);
    for (const path of manifest.resident.filter(path => path !== supplementRulesPath)) {
      expect(writer.systemParts?.stable?.includes(await readText(path)), path).toBe(true);
    }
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
    ctx.history = Array.from({ length: 160 }, (_, seq) => ({ block_id: "b" + seq, turn_id: "t" + seq, candidate_id: "c" + seq,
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
    let manual = "手".repeat(154_000);
    const index = createStoryIndex({ readText: path => Promise.resolve(path === manualPath ? manual : path === charactersPath
      ? characters : path.startsWith("03") ? supplement : readLegacy(path)) });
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
    expect(lookup.mock.calls).toEqual([["常驻/1_主持与判定.md", "2.2 一颗骰子，两种结果"]]);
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
  it("anchors OOC answers to the pending question only when the public exchange contains it", async () => {
    const index = createStoryIndex({ readText });
    const ctx = context("S02");
    const question = "您要几尺布？";
    ctx.state.response_point = { type: "npc_question_pending", question };
    ctx.command = { ...ctx.command, command_type: "ooc_question", payload: { text: "我已经到铺子了吗？" } };
    ctx.history = [
      { block_id: "h", turn_id: "t", candidate_id: "c", kind: "narration", seq: 0, text: "你走进铺子，伙计迎过来。" },
      { block_id: "q", turn_id: "t", candidate_id: "c", kind: "dialogue", seq: 1, text: question },
    ];
    const get = async () => JSON.parse((await buildStoryContext(index, ctx)).writer.user);
    expect((await get()).此刻尚待回答).toBe(question);
    ctx.state.response_point.question = "你要往哪里去？";
    expect((await get()).此刻尚待回答).toBeUndefined();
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
    const index = createStoryIndex({ readText: path => path === supplementRulesPath ? Promise.resolve(raw) : readLegacy(path) });
    const base = context("S02");
    const ctx: StoryContext = { ...base, command: { ...base.command, command_type: "player_action", payload: { text: "我望向门边。" } } };
    const prefixes = new Map<string, string>();
    async function assertScope(state: StoryContext["state"], id: typeof stages[number]) {
      const { writer, trace } = await buildStoryContext(index, { ...ctx, state });
      const expected = global + "\n\n" + id + " 对应叮嘱。";
      expect(Object.keys(JSON.parse(writer.user)).slice(-2)).toEqual(["编剧补充规则", "本轮输入"]);
      expect(JSON.parse(writer.user).编剧补充规则).toBe(expected);
      expect(writer.segments.find(segment => segment.kind === "supplement")).toMatchObject({
        label: `${supplementRulesPath}（全局 + ${id.slice(0, 3)}）`, role: "user", text: expected,
      });
      expect(trace.sources).toContainEqual({ ref: supplementRulesPath, characters: expected.length, truncated: false });
      const key = JSON.stringify(trace.omitted_sections);
      if (!prefixes.has(key)) prefixes.set(key, writer.system);
      expect(writer.system === prefixes.get(key)).toBe(true);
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
    const index = createStoryIndex({ readText: path => path === supplementRulesPath ? Promise.resolve(legacy) : readLegacy(path) });
    const { writer } = await buildStoryContext(index, context("S02"));
    expect(JSON.parse(writer.user).编剧补充规则).toBe(legacy);
    expect(writer.segments.find(segment => segment.kind === "supplement")).toMatchObject({
      label: `${supplementRulesPath}（全局）`, role: "user", text: legacy, truncated: false,
    });
    expect(writer.system.includes(legacy)).toBe(false);
  });

  it("preserves the entire official global supplement in one user segment", async () => {
    const { writer } = await buildStoryContext(createStoryIndex({ readText }), context("S02"));
    const segment = writer.segments.find(segment => segment.kind === "supplement");
    expect(segment).toMatchObject({
      label: `${supplementRulesPath}（全本）`, role: "user", text: expect.stringContaining("**这回是谁在听。**"),
    });
    expect(segment!.text).toBe(await readText(supplementRulesPath));
    expect(writer.segments.filter(segment => segment.kind === "supplement")).toHaveLength(1);
    expect(writer.system.includes(segment!.text)).toBe(false);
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

  it("only recalls the porridge grievance for an actual trigger and refreshes a version 1 edit", async () => {
    const raw = await readText(worldbookPath);
    let book = raw;
    const index = createStoryIndex({ readText: async path => path === worldbookPath ? book : readText(path) });
    const entry = (await index.worldbook()).find(row => row.id === "wb_porridge_grievance")!;
    async function matches(text: string) {
      const ctx = context("S02");
      ctx.command = { ...ctx.command, command_type: "player_action", payload: { text } };
      const { writer } = await buildStoryContext(index, ctx);
      return writer.segments.filter(s => s.kind === "lore_excerpt" && s.id === "世界书 · " + entry.title);
    }
    for (const text of ["白粥", "病榻", "旧委屈"]) expect(await matches(text)).toHaveLength(0);
    for (const text of ["打翻了那碗白粥", "打翻粥"]) expect(await matches(text)).toHaveLength(1);
    book = JSON.stringify({ version: 1, entries: [{ ...entry, keywords: ["移碗"], content: "改后正文" }] });
    expect(await matches("打翻粥")).toHaveLength(0);
    expect(await matches("移碗")).toMatchObject([{ text: "改后正文" }]);
  });

  it("keeps the historical 琵琶 trigger and bridge text on legacy sources only", async () => {
    const ctx = context("S02");
    ctx.command = { ...ctx.command, command_type: "player_action", payload: { text: "还记得那晚的琵琶声吗？" } };
    const current = createStoryIndex({ readText });
    const modern = await buildStoryContext(current, ctx);
    expect(modern.writer.segments.some(s => s.id === "世界书 · 泠音阁旧事")).toBe(false);
    const index = createStoryIndex({ readText: readLegacy });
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
