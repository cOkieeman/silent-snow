import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { join, matchesGlob, resolve } from "node:path";
import { expect, it } from "vitest";
import { STORY_VERSION as ENGINE_VERSION } from "@xueluo/contracts";
import { createStoryIndex, gateOpening } from "../../packages/engine/src/retrieval/index.js";
import { FIXED_INTRO_TITLE, FIXED_INTRO_PARAGRAPHS, S01_OPENING_PARAGRAPHS } from "../../frontend/src/api/mockFixtures.js";
import { createLocalEngineRequestHandler } from "../../frontend/server/localEngineHostCore.mjs";
import { validateWorldbook } from "../../scripts/validate-worldbook.mjs";
import {
  OFFICIAL_STORY_VERSION as STORY_VERSION, createOverlayStoryLoader, exportEditableStoryCopy, readWorldbook, WORLDBOOK_FILE,
  resolveOfficialStoryRoot, MANUAL_FILE, CHARACTERS_FILE, SUPPLEMENT_FILE,
} from "../../frontend/server/storyOverrideLoader.mjs";

// The client and engine must ship the same official release.
const engineRoot = resolve("哀鸿·雪落无声_" + ENGINE_VERSION);
const root = resolve("哀鸿·雪落无声_" + STORY_VERSION);
const filename = WORLDBOOK_FILE;
const official = await readFile(join(root, filename), "utf8");
const draft = { version: 1, entries: [
  { id: "draft", title: "仅供试戏", enabled: true, keywords: ["试戏"], content: "独立草稿。" },
] };

const books = [MANUAL_FILE, CHARACTERS_FILE, "02_原作文本.md", SUPPLEMENT_FILE, WORLDBOOK_FILE];

it("loads the current modular release through the desktop loader", async () => {
  expect(STORY_VERSION).toBe(ENGINE_VERSION);
  expect(validateWorldbook(await readFile(join(engineRoot, filename), "utf8")).errors).toEqual([]);
  const index = createStoryIndex(createOverlayStoryLoader(engineRoot, () => ({ enabled: false })));
  const manifest = await index.loadManifest();
  expect("v" + manifest.version).toBe(ENGINE_VERSION);
  expect((await index.opening()).narration).toBe(gateOpening);
  expect(await index.worldbook()).toEqual(JSON.parse(await readFile(join(engineRoot, filename), "utf8")).entries);
  for (const name of new Set([...manifest.resident, ...Object.values(manifest.stages).flat(),
    ...Object.values(manifest.endings).flat()])) {
    expect((await index.fullBook(name)) === await readFile(join(engineRoot, name), "utf8")).toBe(true);
  }
});

it("uses the same baseline in preview, packaged Electron, media and the public demo opening", async () => {
  const spec = JSON.parse(await readFile("frontend/electron-builder.json", "utf8"));
  const manifest = JSON.parse(await readFile("frontend/public/media/v0.1/manifest.demo.json", "utf8"));
  expect(manifest.story_version).toBe(STORY_VERSION);
  expect(spec.files).toContain("shared/storyBooks.mjs");
  expect(resolveOfficialStoryRoot(resolve("."))).toBe(root);
  const story = spec.extraResources.find(resource => resolve("frontend", resource.from) === root);
  expect(story.to).toBe("story-" + STORY_VERSION.replace(".", "-"));
  const filter = name => story.filter.some(pattern => !pattern.startsWith("!") && matchesGlob(name, pattern)) &&
    !story.filter.some(pattern => pattern.startsWith("!") && matchesGlob(name, pattern.slice(1)));
  expect(books.filter(filter)).toEqual(books);
  if (STORY_VERSION === ENGINE_VERSION) {
    const nested = ["详本/15.md", "简本/15.md", "常驻/7_存档与插图.md", "后日谈/PE.md", "索引/装载.json"];
    expect(nested.filter(filter)).toEqual(nested);
    expect(filter("索引/装载.py")).toBe(false);
  }
  expect(["CG/01.png", "王府图/主持用/地图.html", "王府图/主持用/全图.png"].filter(filter)).toEqual([]);
  const source = createStoryIndex(createOverlayStoryLoader(root, () => ({ enabled: false })));
  expect([FIXED_INTRO_TITLE, ...FIXED_INTRO_PARAGRAPHS].join("\n\n")).toBe(await source.fixedIntro());
  expect(S01_OPENING_PARAGRAPHS.join("\n\n")).toBe(gateOpening.replace("今年二十五岁", "今年二十七岁"));
  const resources = await mkdtemp(join(tmpdir(), "xueluo-story-paths-"));
  try {
    const chinese = join(resources, "哀鸿·雪落无声_" + STORY_VERSION);
    await mkdir(join(resources, "story-v23-4"));
    await mkdir(chinese);
    expect(resolveOfficialStoryRoot(".", resources)).toBe(chinese);
    await mkdir(join(resources, story.to));
    expect(resolveOfficialStoryRoot(".", resources)).toBe(join(resources, story.to));
  } finally { await rm(resources, { recursive: true, force: true }); }
});

it("exports active 00/01 through the writer host and excludes the original novel", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "xueluo-writer-export-"));
  const options = { repoRoot: resolve("."), dataDir, allowFolderOverride: false };
  async function exportBook(fileName) {
    const host = createLocalEngineRequestHandler(options);
    try {
      const req = Readable.from([JSON.stringify({ action: "export", fileName })]);
      req.url = "/_local-engine/story-override/section";
      req.method = "POST";
      let body;
      const res = { setHeader() {}, end(text) { body = JSON.parse(text); } };
      expect(await host.handleRequest(req, res)).toBe(true);
      return { status: res.statusCode, ...body };
    } finally { host.close(); }
  }
  try {
    for (const name of [MANUAL_FILE, CHARACTERS_FILE]) {
      const data = await exportBook(name);
      expect(data.status).toBe(200);
      expect(data.content === await readFile(join(root, name), "utf8")).toBe(true);
    }
    await writeFile(join(dataDir, "story-override.json"), JSON.stringify({
      enabled: true, mode: "files", files: { [CHARACTERS_FILE]: "编剧当前修订稿" },
    }));
    expect((await exportBook(CHARACTERS_FILE)).content).toBe("编剧当前修订稿");
    const novel = await exportBook("02_原作文本.md");
    expect(novel).toMatchObject({ status: 400, ok: false });
    expect(novel).not.toHaveProperty("content");
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

it("includes the official 04 in Electron resources and keeps the editor, export and engine in sync", async () => {
  const spec = JSON.parse(await readFile("frontend/electron-builder.json", "utf8"));
  const story = spec.extraResources.find(resource => resolve("frontend", resource.from) === root);
  expect(story.filter.some(pattern => !pattern.startsWith("!") && matchesGlob(filename, pattern))).toBe(true);
  expect(story.filter.some(pattern => pattern.startsWith("!") && matchesGlob(filename, pattern.slice(1)))).toBe(false);
  const dir = await mkdtemp(join(tmpdir(), "xueluo-wb-"));
  try {
    let config = { enabled: false };
    const loader = createOverlayStoryLoader(root, () => config);
    const check = async expected => {
      expect(JSON.parse(await loader.readText(filename))).toEqual(expected);
      expect(JSON.parse(Buffer.from(await loader.readBytes(filename)).toString())).toEqual(expected);
      expect(await readWorldbook(root, config)).toEqual(expected);
    };
    await check(JSON.parse(official));
    config = { enabled: true, mode: "files", files: { [filename]: JSON.stringify(draft) } };
    await check(draft);
    await exportEditableStoryCopy(root, dir, config);
    expect(JSON.parse(await readFile(join(dir, filename), "utf8"))).toEqual(draft);
    config = { enabled: true, mode: "folder", folderPath: dir };
    await check(draft);
    await writeFile(join(dir, filename), '{"version":1,"entries":[]}');
    await check({ version: 1, entries: [] });
    config.enabled = false;
    await check(JSON.parse(official));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([
  ["android", "app/src/main/assets/public"],
  ["ios", "App/App/public"],
])("stages 04 alone and the complete official 00–04 set byte-for-byte on %s", async (platform, target) => {
  const sandbox = await mkdtemp(join(tmpdir(), "xueluo-wb-stage-"));
  try {
    const manuscript = join(sandbox, "哀鸿·雪落无声_" + STORY_VERSION);
    const frontend = join(sandbox, "frontend");
    const script = "stage-" + platform + "-story.mjs";
    await mkdir(manuscript);
    await mkdir(join(frontend, "scripts"), { recursive: true });
    await mkdir(join(frontend, platform));
    await copyFile(join("frontend/scripts", script), join(frontend, "scripts", script));
    await writeFile(join(manuscript, filename), official);
    execFileSync(process.execPath, [join(frontend, "scripts", script)], { cwd: frontend });
    const output = join(frontend, platform, target, "xueluo-story");
    expect(await readFile(join(output, filename), "utf8")).toBe(official);
    // A second staging pass uses the whole official set, including 02, and removes stale assets.
    for (const name of books) await copyFile(join(root, name), join(manuscript, name));
    // Exercise the actual recursive copier with same-name v28.1 files under
    // its currently configured input root, without changing the client.
    const nested = ["详本/15.md", "简本/15.md", "常驻/7_存档与插图.md", "后日谈/PE.md", "索引/装载.json", "索引/装载.py"];
    for (const name of nested) {
      await mkdir(join(manuscript, name.split("/")[0]), { recursive: true });
      await copyFile(join(engineRoot, name), join(manuscript, name));
    }
    for (const name of ["CG", "王府图"]) {
      await mkdir(join(manuscript, name));
      await writeFile(join(manuscript, name, "private.md"), "not part of the public story");
    }
    await writeFile(join(output, "stale.md"), "old");
    execFileSync(process.execPath, [join(frontend, "scripts", script)], { cwd: frontend });
    const staged = nested.filter(name => !name.endsWith(".py"));
    const dirs = [...new Set(staged.map(name => name.split("/")[0]))];
    expect((await readdir(output)).sort()).toEqual([...books, ...dirs].sort());
    for (const dir of dirs) expect(await readdir(join(output, dir))).toEqual(staged.filter(name =>
      name.startsWith(dir + "/")).map(name => name.split("/")[1]));
    for (const name of staged) expect((await readFile(join(output, name))).equals(await readFile(join(engineRoot, name)))).toBe(true);
    for (const name of books) expect((await readFile(join(output, name))).equals(await readFile(join(root, name)))).toBe(true);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

it("validates 04 without shortening text or silently accepting unusable entries", () => {
  expect(validateWorldbook(official).errors).toEqual([]);
  const check = (...entries) => validateWorldbook(JSON.stringify({ version: 1, entries }));
  const entry = draft.entries[0];
  expect(check({ ...entry, content: "文".repeat(2401) })).toMatchObject({ errors: [], warnings: [expect.stringContaining("2400")] });
  expect(check(entry, entry).errors.join()).toContain("重复 id");
  expect(check({ ...entry, keywords: [42], source_ref: 1 }).errors).toHaveLength(2);
  expect(validateWorldbook("{").errors).toHaveLength(1);
});
