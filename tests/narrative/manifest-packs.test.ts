import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { STORY_VERSION } from "@xueluo/contracts";
import type { StoryContext } from "@xueluo/contracts/internal";
import { internalFixtures } from "../../packages/contracts/src/fixtures/internal.js";
import { calendarFor, storyMoment } from "../../packages/engine/src/domain/calendar.js";
import { endingFor } from "../../packages/engine/src/domain/ending.js";
import { assertNoReservedPhrases } from "../../packages/engine/src/domain/narrative.js";
import { buildStoryContext } from "../../packages/engine/src/narrative/context-builder.js";
import { selectManifestFiles } from "../../packages/engine/src/narrative/manifest-packs.js";
import { charactersPath, createStoryIndex, ruleSources, supplementRulesPath } from "../../packages/engine/src/retrieval/index.js";
import { dynamicTrial } from "../support/dynamic-replay.js";
import { storySource } from "../support/game.js";

const index = createStoryIndex(storySource);
const manifest = (await index.loadManifest())!;
function context(key: string): StoryContext {
  const [stage, closed_day] = key.split("/").map(Number);
  const { commands, initial_state } = internalFixtures.S01;
  return {
    story_version: STORY_VERSION, campaign_id: "test", branch_id: "branch", turn_id: "now",
    generation_attempt_id: "a", state_version: 0, session_revision: 0, history: [],
    command: { ...commands[0]!, command_type: "player_action", payload: { text: "我喝口茶。" } },
    state: { ...initial_state, intro_pending: false, gate_queue: false, location: "city_street",
      response_point: { type: "free_action" }, host: { notes: [], maps: [], closed_day },
      calendar: { ...calendarFor(initial_state), clock: storyMoment(2, stage!, 8) } },
  };
}

it("matches all 168 ordered lists from the author's Python select() without generating bytecode", () => {
  const dir = resolve("哀鸿·雪落无声_" + STORY_VERSION, "索引");
  const script = [
    "import json, runpy, pathlib, sys",
    "p = pathlib.Path(sys.argv[1])",
    "m = json.loads((p / '装载.json').read_text(encoding='utf-8-sig'))",
    "select = runpy.run_path(str(p / '装载.py'))['select']",
    "print(json.dumps([[k,e,select(m,k,e)] for k in m['stages'] for e in m['endings']]))",
  ].join("\n");
  const rows: [string, keyof typeof manifest.endings, string[]][] = JSON.parse(execFileSync(
    process.platform === "win32" ? "python" : "python3", ["-B", "-X", "utf8", "-c", script, dir], { encoding: "utf8" }));
  expect(manifest.version).toBe("28.1");
  expect(manifest.endings.无名).toEqual(["后日谈/来日.md", "后日谈/二周目.md"]);
  expect(manifest.on_demand.filter(path => path.startsWith("CG/"))).toEqual(
    Array.from({ length: 12 }, (_, i) => "CG/" + String(i + 1).padStart(2, "0") + ".png"));
  expect(rows).toHaveLength(168);
  for (const [key, ending, files] of rows) {
    expect(selectManifestFiles(manifest, key, ending)).toEqual(files);
    expect(files.length).toBe(new Set(files).size);
  }
});

it("matches the six manuscript character totals before adding any wrappers", async () => {
  const length = async (paths: string[]) => (await Promise.all(paths.map(path => storySource.readText(path))))
    .reduce((n, text) => n + text.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n").length, 0);
  expect(await length(manifest.resident)).toBe(108589);
  for (const [key, expected] of Object.entries({ "10/9": 131623, "15/14": 132778,
    "16/14": 144947, "16/15": 129011, "16/9": 156941 })) {
    expect(await length(selectManifestFiles(manifest, key, "未定"))).toBe(expected);
  }
});

it("locks the actual writer prefix across 28 stages, keeping only selected chapters and one intact 03", async () => {
  const hashes = new Set<string>();
  const supplement = await storySource.readText(supplementRulesPath);
  const people = await storySource.readText(charactersPath);
  expect(people.length).toBe(50790);
  const resident = manifest.resident.filter(path => path !== charactersPath && path !== supplementRulesPath);
  const core = (await Promise.all(resident.map(path => index.fullBook(path)))).join("");
  for (const [key, paths] of Object.entries(manifest.stages)) {
    const { writer, trace, chapterRefs, writerPrompt } = await buildStoryContext(index, context(key));
    const { stable, active, recalled } = writer.systemParts!;
    hashes.add(createHash("sha256").update(stable).digest("hex"));
    expect(stable.includes(people) && stable.endsWith(core)).toBe(true);
    expect(trace.static_core_characters).toBe(105267);
    expect(trace.context_mode).toBe("segmented");
    expect(trace.active_packs).toEqual([key, ...paths]);
    expect(trace.recalled_packs).toEqual([]);
    expect(recalled).toBeUndefined();
    expect(writer.system === stable + "\n\n" + active).toBe(true);
    expect(writer.system.includes(supplement)).toBe(false);
    expect(writer.user.split(JSON.stringify(supplement)).length).toBe(2);
    expect(writerPrompt(["重试"]).writer.system === writer.system).toBe(true);
    const refs = new Set(chapterRefs.map(ref => ref.split("#")[0]));
    expect(refs).toEqual(new Set([...resident, charactersPath, ...paths]));
    const expected = (await Promise.all(paths.map(async path =>
      "<!-- " + path + " -->\n" + await index.fullBook(path)))).join("\n");
    expect(active === "#4a 当前时段台本\n" + expected).toBe(true);
    const all = new Set([...Object.values(manifest.stages).flat(), ...Object.values(manifest.endings).flat()]);
    expect(trace.omitted_packs).toEqual([...all].filter(path => !paths.includes(path)));
  }
  expect(hashes.size).toBe(1);
});

it.each([
  ["10/9", "11/9", [], []],
  ["10/9", "11/10", ["详本/10.md"], ["简本/10.md"]],
  ["14/13", "15/13", ["简本/夜宴预告.md"], ["详本/15.md", "详本/离席以后.md"]],
  ["15/13", "15/14", ["详本/14.md"], ["简本/14.md"]],
  ["15/14", "16/14", ["简本/偏院预告.md"], ["详本/16.md"]],
  ["16/14", "16/15", ["详本/赴宴前.md", "详本/15.md"], ["简本/15.md"]],
] as const)("switches only the prescribed books from %s to %s", async (from, to, out, incoming) => {
  const before = await buildStoryContext(index, context(from));
  const after = await buildStoryContext(index, context(to));
  const a = before.trace.active_packs!.slice(1), b = after.trace.active_packs!.slice(1);
  expect(a.filter(p => !b.includes(p)).sort()).toEqual([...out].sort());
  expect(b.filter(p => !a.includes(p)).sort()).toEqual([...incoming].sort());
  if (to === "11/9") expect(after.writer.systemParts!.active!.includes('id="first-sleep"')).toBe(true);
  if (to === "16/15") expect(b).toEqual(expect.arrayContaining(["详本/离席以后.md", "详本/16.md"]));
});

it("holds HE invitation text outside every playable phase and reads PE from the real epilogue", async () => {
  expect(manifest.endings.HE).toEqual(["后日谈/来日.md", "后日谈/二周目.md"]);
  const ctx = context("16/15");
  const invitation = (await index.heInvitation())[0]!;
  for (const phase of ["announced", "reconciliation", "afterword"] as const) {
    ctx.state.ending = { ...endingFor(ctx.state), outcome: "HE", phase };
    const { trace, writer, chapterRefs } = await buildStoryContext(index, ctx);
    expect(trace.active_packs).toContain("后日谈/来日.md");
    expect(trace.omitted_packs).toContain(ruleSources.heInvitation.path);
    expect(chapterRefs.some(p => p.startsWith(ruleSources.heInvitation.path))).toBe(false);
    expect(writer.system.includes(invitation)).toBe(false);
  }
  ctx.state.ending = { ...endingFor(ctx.state), outcome: "PE", phase: "afterword" };
  const { trace } = await buildStoryContext(index, ctx);
  expect(trace.active_packs!.at(-1)).toBe("后日谈/PE.md");
  expect((await index.banquetAfterword()).join("")).toContain("桂林");
});

it("recognizes each player-only intercut after 15 has been exchanged for its short script", async () => {
  const { ctx } = await dynamicTrial("dance");
  ctx.state.host = { notes: [], maps: [], closed_day: 15 };
  ctx.state.calendar!.clock = storyMoment(2, 16, 8);
  ctx.history_moments![0]!.records = [];
  const built = await buildStoryContext(index, ctx);
  expect(built.trace.omitted_packs).toContain(ruleSources.dance.path);
  expect(built.chapterRefs.some(ref => ref.startsWith(ruleSources.dance.path))).toBe(false);
  for (const [opening, claim] of [["崇祯十六年", "她端茶时偷看过舞。"], ["有一晚，客人散", "她在房里练下腰。"],
    ["她最喜欢的却是另一处舞步", "她在月下过桥。"], ["北京前几日落了雪", "春杏在雪地里给她打拍子。"]] as const) {
    const block = ctx.history.find(b => b.text.startsWith(opening))!;
    expect(built.excluded.has(block.block_id)).toBe(true);
    expect(() => built.review!({ blocks: [{ kind: "narration", text: "台上水袖翻飞。" }], events: [],
      sources: [], response_point: { type: "free_action" }, ruling: { facts: [claim] } }))
      .toThrow(expect.objectContaining({ internalReason: "context boundary: player-only intercut" }));
  }
});

it("hot-reloads uncut supplement text once, and removes a blank edit without changing system bytes", async () => {
  let edit = "## [global] 总则\n照旧。\n## [stage:W05_CITY_SHOP_INVESTIGATION]\n新补一行。\n";
  const source = createStoryIndex({ readText: async path => path === supplementRulesPath ? edit : storySource.readText(path) });
  const first = await buildStoryContext(source, context("10/9"));
  expect(JSON.parse(first.writer.user).编剧补充规则).toBe(edit);
  expect(first.writer.user.split(JSON.stringify(edit))).toHaveLength(2);
  edit = "  \n";
  const next = await buildStoryContext(source, context("10/9"));
  expect(JSON.parse(next.writer.user)).not.toHaveProperty("编剧补充规则");
  expect(first.writer.system === next.writer.system).toBe(true);
});

it("rejects internal identifiers in public prose while ordinary place and date language stays valid", () => {
  for (const text of ["索引/装载.json", "常驻/3_城内外.md", "详本/15.md", "简本\\15.md", "后日谈/PE.md",
    "stage/closed", "closed_day", "stage=16", "15/14", "16/9"]) expect(() => assertNoReservedPhrases(text)).toThrow();
  expect(() => assertNoReservedPhrases("他常驻京城，二月十五的夜里我到过这里。")).not.toThrow();
});
