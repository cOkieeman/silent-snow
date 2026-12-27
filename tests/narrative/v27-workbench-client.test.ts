import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoryIndex } from "../../packages/engine/src/retrieval/index.js";
import { OFFICIAL_BOOKS } from "../../frontend/shared/storyBooks.mjs";

// Exercise the actual browser/mobile clients with an in-memory WebView. Never open
// real game storage, register a native plugin or contact the local engine.
const client = "../../frontend/src/";
const writer = await import(client + "platform/writerWorkbench.ts");
const mobile = await import(client + "platform/capacitorNativeHost.ts");
vi.spyOn(mobile, "isCapacitorNativeHostReady").mockReturnValue(true);
const viewport = await import(client + "play/WriterPromptViewport.tsx");
const manifest = "索引/装载.json";
const manual = "00_开团与主持手册.md";
const story = (name: string) => readFile(join("哀鸿·雪落无声_v28.2", name), "utf8");
const manifestText = await story(manifest);
const legacy = '<a id="fixed-intro"></a>\n## 导语\n> 欢迎\n<a id="cg"></a>\n## 插图\n文字';
const upload = (path: string, value: string) => ({
  webkitRelativePath: path.includes("/") ? path : "",
  name: path.split("/").at(-1),
  text: vi.fn(async () => value),
});

let storage: string | null;
beforeEach(() => {
  storage = null;
  vi.stubGlobal("localStorage", {
    getItem: () => storage,
    setItem: (_: string, value: string) => { storage = value; },
    removeItem: () => { storage = null; },
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const prefix = "./xueluo-story/";
    if (!url.startsWith(prefix)) throw new Error("unexpected request");
    const name = decodeURIComponent(url.slice(prefix.length));
    if (/^02_|(^|\/)\.\./u.test(name)) throw new Error("unexpected asset");
    try { return new Response(await story(name)); }
    catch { return new Response("", { status: 404 }); }
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("v28.2 workbench imports", () => {
  it("shares installed mobile books across reads while keeping writer changes live", async () => {
    const overrides: Record<string, string> = {};
    const loader = mobile.createMobileStorySourceLoader("./xueluo-story/", overrides);
    const [text, bytes] = await Promise.all([loader.readText(manifest), loader.readBytes(manifest)]);
    expect(text).toBe(manifestText);
    bytes.fill(0);
    overrides[manifest] = "edited";
    expect(await loader.readText(manifest)).toBe("edited");
    delete overrides[manifest];
    expect(await loader.readText(manifest)).toBe(manifestText);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("evicts a failed mobile asset read for a subsequent retry", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response("", { status: 503 }));
    const loader = mobile.createMobileStorySourceLoader();
    await expect(loader.readText(manifest)).rejects.toMatchObject({ code: "EAGAIN" });
    await expect(loader.readText(manifest)).resolves.toBe(manifestText);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("retains both same-named volumes, accepts the manifest and skips non-writer files without reading them", async () => {
    const ignored = upload("稿件/02_替身.md", "private placeholder");
    const detailed = (await story("详本/15.md")) + "\n详本修改";
    const items = writer.planWriterImport([
      upload("稿件/详本/15.md", detailed), upload("稿件/简本/15.md", "# 简本修改"),
      upload("稿件/索引/装载.json", manifestText), ignored,
    ], OFFICIAL_BOOKS);
    expect(writer.summarizeWriterImport(items).rejected).toHaveLength(1);
    const result = await writer.importWriterSelection(items);
    expect(result.count).toBe(3);
    await expect(createStoryIndex(mobile.createMobileStorySourceLoader()).loadManifest()).resolves.toMatchObject({ version: "28.2" });
    expect(result.status.health.ok).toBe(true);
    expect(new Set(result.status.editableBooks)).toEqual(new Set(OFFICIAL_BOOKS));
    expect(mobile.getMobileStoryOverrideFiles()).toEqual({
      "详本/15.md": detailed, "简本/15.md": "# 简本修改", [manifest]: manifestText,
    });
    expect(ignored.text).not.toHaveBeenCalled();
  });

  it("requires an explicit target when a bare name is ambiguous and rejects duplicate or empty selections", async () => {
    const bare = upload("15.md", "# 内容");
    const items = writer.planWriterImport([bare, bare], OFFICIAL_BOOKS);
    expect(items[0].candidates).toEqual(["详本/15.md", "简本/15.md"]);
    expect(writer.summarizeWriterImport(items).pending).toBe(2);
    await expect(writer.importWriterSelection(items)).rejects.toThrow();
    items[0].target = items[1].target = "简本/15.md";
    expect(writer.summarizeWriterImport(items).conflicts).toEqual(["简本/15.md"]);
    await expect(writer.importWriterSelection(items)).rejects.toThrow();
    await expect(writer.importWriterSelection([])).rejects.toThrow();
    expect(bare.text).not.toHaveBeenCalled();
    expect(storage).toBeNull();
    expect((await writer.importWriterSelection(items.slice(1))).count).toBe(1);
    expect(mobile.getMobileStoryOverrideFiles()).toEqual({ "简本/15.md": "# 内容" });
  });

  it("does not report success if the host accepted no files", async () => {
    const setFiles = vi.fn(async () => ({ active: true, overriddenFiles: [], health: { ok: true } }));
    vi.stubGlobal("window", { xueluoDesktop: { isElectron: true, storyOverride: { setFiles } } });
    await expect(writer.applyStoryOverrideFiles({})).rejects.toThrow();
    expect(setFiles).not.toHaveBeenCalled();
    await expect(writer.applyStoryOverrideFiles({ "简本/15.md": "稿" })).rejects.toThrow(/未全部生效/u);
    expect(setFiles).toHaveBeenCalledOnce();
  });
});

describe("native story checks", () => {
  it("keeps a legacy manual on the legacy loader for both text and bytes", async () => {
    const status = await writer.applyStoryOverrideFiles({ [manual]: legacy });
    expect(status.editableBooks).toEqual([manual, "01_人物.md"]);
    const loader = mobile.createMobileStorySourceLoader();
    await expect(createStoryIndex(loader).loadManifest()).resolves.toBeNull();
    await expect(loader.readText(manifest)).rejects.toThrow();
    await expect(loader.readBytes(manifest)).rejects.toThrow();
    await expect(loader.readText(manual)).resolves.toBe(legacy);
    await expect(writer.applyStoryOverrideFiles({ [manifest]: manifestText })).rejects.toThrow();
    await expect(writer.applyStoryOverrideFiles({ "简本/15.md": "混用" })).rejects.toThrow();
    await expect(writer.exportEditableStoryFile("详本/15.md")).rejects.toThrow();
    expect(mobile.getMobileStoryOverrideFiles()).toEqual({ [manual]: legacy });
  });

  it("rejects damaged manifests, a missing volume, invalid worldbook and missing anchors without overwriting drafts", async () => {
    await writer.applyStoryOverrideFiles({ "简本/14.md": "原草稿" });
    const before = storage;
    const noHE = JSON.parse(manifestText);
    delete noHE.endings.HE;
    const empty = JSON.parse(manifestText);
    empty.stages["10/9"] = [];
    const missing = JSON.parse(manifestText);
    missing.stages["10/9"].push("详本/未找到.md");
    for (const input of [
      { [manifest]: "{" }, { [manifest]: JSON.stringify(noHE) }, { [manifest]: JSON.stringify(empty) },
      { [manifest]: JSON.stringify(missing) }, { "04_原文世界书.json": "{}" },
      { "常驻/7_存档与插图.md": "## cg\n无实际锚点" },
      { "后日谈/二周目.md": '<a id="he-again"></a>\n## 结尾\n没有引用行' },
      { "详本/15.md": "## 章节缺失" }, { [manual]: legacy.replace("> 欢迎", "无导语") },
    ]) {
      await expect(writer.applyStoryOverrideFiles(input)).rejects.toThrow();
      expect(storage).toBe(before);
    }
  });

  it("surfaces a storage quota error instead of announcing a save", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("quota"); } });
    await expect(writer.applyStoryOverrideFiles({ "简本/13.md": "稿" })).rejects.toThrow(/存储/u);
    expect(storage).toBeNull();
  });
});

describe("v28.2 volume editing and diagnostics", () => {
  it("opens every official book including volumes with only a top-level heading", async () => {
    const status = await writer.fetchStoryOverrideStatus();
    expect(status.health.ok).toBe(true);
    for (const name of OFFICIAL_BOOKS) {
      const chapters = await writer.listEditableChapters(name);
      expect(chapters.length, name).toBeGreaterThan(0);
      expect((await writer.readEditableSection(name, chapters[0].target)).title).toBe(chapters[0].title);
    }
    const again = await writer.listEditableChapters("后日谈/二周目.md");
    expect(again[0].depth).toBe(1);
  });

  it("keeps adjacent anchors intact through section and director-note saves", async () => {
    const name = "简本/15.md";
    const draft = '# 大纲\n\n<a id="one"></a>\n\n## 第一章\n原稿\n\n<a id="two"></a>\n\n## 第二章\n另一章';
    await writer.applyStoryOverrideFiles({ [name]: draft });
    expect((await writer.readEditableSection(name, "one")).body).toBe("原稿");
    await writer.saveEditableSection(name, "one", "改稿");
    await writer.saveStageDirectorNote(name, "one", "保持短句");
    expect((await writer.readEditableSection(name, "one")).directorNote).toBe("保持短句");
    expect((await writer.readEditableSection(name, "two")).body).toBe("另一章");
    expect(mobile.getMobileStoryOverrideFiles()[name]).toContain('改稿\n\n<a id="two">');
  });

  it("keeps the heading separate when editing a file without a trailing line break", async () => {
    const name = "简本/15.md";
    await writer.applyStoryOverrideFiles({ [name]: "# 初稿" });
    await writer.saveEditableSection(name, "初稿", "正文");
    expect((await writer.readEditableSection(name, "初稿")).body).toBe("正文");
  });

  it("refuses stale writes when another save finishes while the book is being read", async () => {
    const name = "简本/15.md";
    await writer.applyStoryOverrideFiles({ [name]: "# 草稿\n内容" });
    const saving = writer.saveEditableSection(name, "草稿", "旧窗口修改");
    storage = JSON.stringify({ [name]: "# 草稿\n新窗口修改" });
    await expect(saving).rejects.toThrow(/文稿已变化/u);
    expect((await writer.readEditableSection(name, "草稿")).body).toBe("新窗口修改");
  });

  it("exports one volume with an unambiguous portable name and never reads disallowed names", async () => {
    const saveText = vi.fn(async (_file: unknown) => ({ canceled: false }));
    vi.stubGlobal("window", { xueluoDesktop: { isElectron: true, files: { saveText } } });
    await writer.applyStoryOverrideFiles({ "简本/15.md": "# 导出定稿" });
    await writer.exportEditableStoryFile("简本/15.md");
    expect(saveText).toHaveBeenCalledWith(expect.objectContaining({
      defaultName: "简本_15.md", content: "# 导出定稿",
    }));
    const [item] = writer.planWriterImport([upload("简本_15.md", "稿")], OFFICIAL_BOOKS);
    expect(item.target).toBe("简本/15.md");
    vi.mocked(fetch).mockClear();
    for (const file of ["02_替身.md", "../02_替身.md", "详本/../02_替身.md", "详本/不在清单中.md"]) {
      await expect(writer.exportEditableStoryFile(file)).rejects.toThrow();
      await expect(writer.listEditableChapters(file)).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(saveText).toHaveBeenCalledOnce();
  });

  it("jumps from #4a to the current detailed book and remembers an explicit selection", () => {
    const segment = { id: "active", kind: "manual" };
    const trace = { active_packs: ["15/14", "简本/14.md", "详本/15.md", "简本/偏院预告.md"] };
    expect(viewport.segmentEditorBook(segment, trace)).toBe("详本/15.md");
    expect(viewport.segmentEditorBook(segment, trace, "简本/14.md")).toBe("简本/14.md");
    expect(viewport.segmentEditorBook(segment, { active_packs: ["16/9", "详本/16.md"] }, "简本/14.md")).toBe("详本/16.md");
    expect(viewport.segmentEditorBook({ id: "core", kind: "manual" }, trace)).toBe(manual);
  });

  it("excludes another branch or a superseded completed turn, without dropping in-flight or failed retries", () => {
    const trace = { branch_id: "a", turn_id: "t1", status: "completed" };
    expect(viewport.traceForBranch(trace, "b", "t1")).toBeNull();
    expect(viewport.traceForBranch(trace, "a", "t2")).toBeNull();
    expect(viewport.traceForBranch({ ...trace, branch_id: undefined }, "a", "t1")).toBeNull();
    expect(viewport.traceForBranch(trace, "a", "t1")).toBe(trace);
    for (const status of ["generating", "failed"]) {
      const next = { ...trace, status };
      expect(viewport.traceForBranch(next, "a", "t2")).toBe(next);
      expect(viewport.traceForBranch(next, "b", "t2")).toBeNull();
    }
  });

  it("uses the recorded prompt total in both the viewport and the Markdown export", () => {
    const trace = { total_characters: 146224, branch_id: "b1" };
    const segments = [{ kind: "manual", role: "system", label: "#4a", text: "正文", characters: 146098, est_tokens: 70000 }];
    expect(viewport.promptCharacterCount(trace, segments)).toBe(146224);
    expect(viewport.promptCharacterCount(null, segments)).toBe(146098);
    const markdown = viewport.formatExportMarkdown(trace, segments, [], "本轮");
    expect(markdown).toContain("总注入字符数：" + (146224).toLocaleString() + " 字");
    expect(markdown).toContain("分支：b1");
  });
});
