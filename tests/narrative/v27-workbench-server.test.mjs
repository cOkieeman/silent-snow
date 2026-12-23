import { execFileSync } from "node:child_process";
import { promises as fsp } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { createLocalEngineRequestHandler } from "../../frontend/server/localEngineHostCore.mjs";
import {
  createOverlayStoryLoader, exportEditableStoryCopy, inspectStoryOverrideStatus,
  watchStoryFolder, listBookChapters, readSectionBody, writeSectionBody, writeStageDirectorNote, MANUAL_FILE, LOAD_MANIFEST_FILE,
} from "../../frontend/server/storyOverrideLoader.mjs";

const current = resolve("哀鸿·雪落无声_v28.2");
const detailed = await readFile(join(current, "详本/15.md"), "utf8");
function readScriptV265(file) {
  return execFileSync("git", ["cat-file", "blob", `script-v26.5:${file}`], {
    encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true,
  });
}
const oldManual = readScriptV265(MANUAL_FILE);
const manifest = JSON.parse(await readFile(join(current, LOAD_MANIFEST_FILE), "utf8"));
const inline = files => ({ enabled: true, mode: "files", files });
const folder = folderPath => ({ enabled: true, mode: "folder", folderPath });
const overlay = config => createOverlayStoryLoader(current, () => config);
const isolated = [];
async function sandbox() {
  const dir = await mkdtemp(join(tmpdir(), "snow-workbench-"));
  isolated.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(isolated.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

it("keeps legacy manual and folder overrides single-book while partial contemporary overlays use v28.2", async () => {
  const old = await sandbox();
  for (const name of [MANUAL_FILE, "01_人物.md", "03_编剧补充规则.md", "04_原文世界书.json"]) {
    await writeFile(join(old, name), readScriptV265(name), "utf8");
  }
  for (const config of [inline({ [MANUAL_FILE]: oldManual }), folder(old)]) {
    const source = overlay(config);
    expect(await createStoryIndex(source).loadManifest()).toBeNull();
    await expect(source.readBytes(LOAD_MANIFEST_FILE)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await inspectStoryOverrideStatus(current, config)).health.ok).toBe(true);
    expect((await exportEditableStoryCopy(current, await sandbox(), config)).length).toBe(4);
  }
  const currentConfig = inline({ "03_编剧补充规则.md": "只改一处", "简本/15.md": "# 替换简本" });
  expect((await createStoryIndex(overlay(currentConfig)).loadManifest()).version).toBe("28.2");
  const status = await inspectStoryOverrideStatus(current, currentConfig);
  expect(status.health.ok).toBe(true);
  expect(status.editableBooks).toContain("简本/15.md");
});

it.each(["missingEnding", "emptyStage", "badKey", "missingModule", "unreadableManifest", "privateBook"])(
  "rejects %s before activation and full export", async variant => {
    const draft = structuredClone(manifest);
    if (variant === "missingEnding") delete draft.endings.HE;
    if (variant === "emptyStage") draft.stages["10/9"] = [];
    if (variant === "badKey") {
      draft.stages["11/11"] = draft.stages["10/9"];
      delete draft.stages["10/9"];
    }
    if (variant === "missingModule") draft.stages["10/9"].push("详本/无此册.md");
    if (variant === "privateBook") draft.stages["10/9"].push("02_原作文本.md");
    const config = inline({
      [LOAD_MANIFEST_FILE]: variant === "unreadableManifest" ? "{" : JSON.stringify(draft),
      "02_原作文本.md": "仅为测试占位",
      "详本/15.md": detailed + "\n测试导出缺册不应切换",
    });
    const dir = await sandbox();
    expect((await inspectStoryOverrideStatus(current, config)).health.ok).toBe(false);
    await expect(exportEditableStoryCopy(current, dir, config)).rejects.toThrow();
    expect(await readdir(dir)).toEqual([]);
  }
);

it("round-trips same-name books without replacing an existing export or adding private material", async () => {
  const config = inline({
    "详本/15.md": detailed + "\n修订详本\n", "简本/15.md": "# 修订简本\n", "03_编剧补充规则.md": "",
  });
  const dir = await sandbox();
  const files = await exportEditableStoryCopy(current, dir, config);
  expect(new Set(files).size).toBe(32);
  expect(files).not.toContain("02_原作文本.md");
  expect(files).toContain(LOAD_MANIFEST_FILE);
  for (const [name, text] of Object.entries(config.files)) {
    expect(await overlay(folder(dir)).readText(name)).toBe(text);
  }
  await expect(exportEditableStoryCopy(current, dir, config)).rejects.toThrow();
  expect(await readFile(join(dir, "详本/15.md"), "utf8")).toBe(config.files["详本/15.md"]);
});

it("retains the heading for the next scene when the preceding scene is edited", async () => {
  const file = "简本/15.md";
  const config = inline({ [file]: '<a id="scene-a"></a>\n## 甲\n第一场\n<a id="scene-b"></a>\n## 乙\n第二场\n' });
  const next = await writeSectionBody(current, join(await sandbox(), "config.json"), config, file, "scene-a", "新第一场");
  expect((await readSectionBody(current, next, file, "scene-b")).body.trim()).toBe("第二场");
  for (const path of ["简本/夜宴预告.md", "简本/偏院预告.md", "后日谈/二周目.md"]) {
    expect((await listBookChapters(current, next, path)).length).toBeGreaterThan(0);
  }
});

it("keeps the previous Web mount after bad imports and accepts both qualified 15.md paths", async () => {
  const dataDir = await sandbox();
  const prev = join(dataDir, "active");
  const settings = join(dataDir, "story-override.json");
  await mkdir(prev);
  await writeFile(join(prev, "03_编剧补充规则.md"), "有效稿件");
  const original = JSON.stringify(folder(prev));
  await writeFile(settings, original);
  const host = createLocalEngineRequestHandler({ repoRoot: resolve("."), dataDir });
  async function request(route, payload) {
    const req = Readable.from([JSON.stringify(payload)]);
    req.method = "POST";
    req.url = "/_local-engine/story-override/" + route;
    let response;
    const res = { setHeader() {}, end(text) { response = JSON.parse(text); } };
    expect(await host.handleRequest(req, res)).toBe(true);
    return { code: res.statusCode, ...response };
  }
  try {
    for (const files of [{}, { "15.md": "路径丢失" }, { [LOAD_MANIFEST_FILE]: "{" },
      { [MANUAL_FILE]: oldManual, [LOAD_MANIFEST_FILE]: JSON.stringify(manifest) }]) {
      expect((await request("set-files", { files })).ok).toBe(false);
      expect(await readFile(settings, "utf8")).toBe(original);
    }
    expect((await request("set-folder", { folderPath: await sandbox() })).ok).toBe(false);
    expect(await readFile(settings, "utf8")).toBe(original);
    const saved = { "详本/15.md": detailed + "\n完整", "简本/15.md": "# 精简" };
    const success = await request("set-files", { files: saved });
    expect(success).toMatchObject({ ok: true, status: { active: true, health: { ok: true } } });
    for (const damaged of ["{", JSON.stringify(inline({ [LOAD_MANIFEST_FILE]: "{" }))]) {
      await writeFile(settings, damaged);
      expect((await request("reload", {})).ok).toBe(false);
    }
    for (const [fileName, content] of Object.entries(saved)) {
      expect(await request("section", { action: "export", fileName })).toMatchObject({ ok: true, content });
    }
  } finally { host.close(); }
}, 20000);

it("uses the same writer-only allowlist for single-book exports and the chapter editor", async () => {
  const dataDir = await sandbox();
  const root = join(dataDir, "哀鸿·雪落无声_v28.2");
  await mkdir(root);
  await writeFile(join(root, "02_原作文本.md"), "# 测试占位\n## 不属于编辑器\n");
  const host = createLocalEngineRequestHandler({ repoRoot: dataDir, dataDir });
  try {
    for (const [action, fileName] of [
      ["export", "02_原作文本.md"], ["list", "02_原作文本.md"], ["read", "02_原作文本.md"],
      ["export", "/02_原作文本.md"], ["export", "\\02_原作文本.md"], ["export", "./02_原作文本.md"],
      ["export", "索引/装载.json"], ["export", "04_原文世界书.json"]
    ]) {
      const req = Readable.from([JSON.stringify({ action, fileName, target: "测试占位" })]);
      req.method = "POST";
      req.url = "/_local-engine/story-override/section";
      let response;
      const res = { setHeader() {}, end(text) { response = JSON.parse(text); } };
      await host.handleRequest(req, res);
      expect(res.statusCode).toBe(400);
      expect(response.ok).toBe(false);
      expect(response).not.toHaveProperty("content");
    }
  } finally { host.close(); }
});

it("rolls back a failed export and keeps the original draft and config", async () => {
  const config = inline({ "详本/15.md": detailed + "\n第一稿", "简本/15.md": "# 第二稿" });
  const expected = structuredClone(config);
  const dir = await sandbox();
  const copy = fsp.copyFile;
  let count = 0;
  const spy = vi.spyOn(fsp, "copyFile").mockImplementation(async (...args) => {
    if (++count === 5) throw new Error("模拟中断");
    return copy(...args);
  });
  try {
    await expect(exportEditableStoryCopy(current, dir, config)).rejects.toThrow("模拟中断");
  } finally { spy.mockRestore(); }
  expect(await readdir(dir)).toEqual([]);
  expect(config).toEqual(expected);
  const empty = await sandbox();
  await expect(exportEditableStoryCopy(current, dir, folder(empty))).rejects.toThrow();
  expect(await readdir(dir)).toEqual([]);
});

it("does not replace an unreadable override with a healthy-looking built-in document", async () => {
  const draft = await sandbox();
  await mkdir(join(draft, "详本/15.md"), { recursive: true });
  await writeFile(join(draft, "03_编剧补充规则.md"), "草稿");
  expect((await inspectStoryOverrideStatus(current, folder(draft))).health.ok).toBe(false);
  await expect(exportEditableStoryCopy(current, await sandbox(), folder(draft))).rejects.toThrow();
});

it.each([
  ["详本/10.md", "gate-opening"], ["后日谈/PE.md", "banquet-pe-epilogue"], ["后日谈/二周目.md", "he-again"]
])("requires the quoted narration that the engine reads in %s", async (name, target) => {
  const raw = await readFile(join(current, name), "utf8");
  const config = inline({ [name]: raw.replace(/^>.*$/gmu, "> ") });
  expect((await inspectStoryOverrideStatus(current, config)).health.missingAnchors)
    .toContainEqual({ file: name, target: expect.stringContaining(target) });
});

it("blocks an edit that erases the fixed intro and leaves the valid file untouched", async () => {
  const draft = await sandbox();
  const copy = await readFile(join(current, MANUAL_FILE), "utf8");
  await writeFile(join(draft, MANUAL_FILE), copy);
  await expect(writeSectionBody(current, join(draft, "cfg.json"), folder(draft),
    MANUAL_FILE, "fixed-intro", "缺少引用")).rejects.toThrow(/fixed-intro/u);
  expect(await readFile(join(draft, MANUAL_FILE), "utf8") === copy).toBe(true);
});

it("observes nested manuscripts and the manifest, then stops listening on remount", async () => {
  const dir = await sandbox();
  for (const name of ["详本", "索引"]) await mkdir(join(dir, name));
  const received = new Set();
  const watcher = watchStoryFolder(dir, name => received.add(name));
  try {
    for (const name of ["详本/15.md", LOAD_MANIFEST_FILE]) {
      await writeFile(join(dir, name), "修改");
      await vi.waitFor(() => expect(received.has(name)).toBe(true), { timeout: 3000 });
    }
  } finally { watcher.close(); }
  received.clear();
  await writeFile(join(dir, LOAD_MANIFEST_FILE), "关闭后");
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(received.size).toBe(0);
}, 10000);

it("keeps the last heading on its own line when the source has no trailing newline", async () => {
  const file = "简本/15.md";
  const cfg = inline({[file]: "# 最后一节"});
  const dest = join(await sandbox(), "test.json");
  for (const write of [writeSectionBody, writeStageDirectorNote]) {
    const next = await write(current, dest, cfg, file, "最后一节", "试写");
    expect(next.files[file]).toMatch(/^# 最后一节\n/u);
    expect((await readSectionBody(current, next, file, "最后一节")).body).toContain("试写");
  }
});
