import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  isEditableBook, isImportableFile, isLegacyManual, manifestBookPaths, normalizeImportFiles, parseStoryManifest
} from '../shared/storyBooks.mjs';

/**
 * Non-destructive Writer Hot-Reload Story Overlay + 0.1s Anchor & Truncation Validator.
 *
 * The official story directory stays read-only.
 * Overridden Markdown files come either from a user-chosen local folder (PC/Dev)
 * or imported file contents stored in `dataDir/story-override.json` (all platforms).
 */

// Shared by Electron, Vite and the standalone writer preview. Packaged
// Electron cannot load the TypeScript contracts from the source checkout.
export const OFFICIAL_STORY_VERSION = 'v28.2';
export function resolveOfficialStoryRoot(repoRoot, resourcesPath) {
  const directory = '哀鸿·雪落无声_' + OFFICIAL_STORY_VERSION;
  if (!resourcesPath) return path.join(repoRoot, directory);
  const current = 'story-' + OFFICIAL_STORY_VERSION.replace('.', '-');
  const candidates = [current, directory, 'story-v28-1', 'story-v27-0', 'story-v26-5', 'story-v23-4', 'story-v22-8', 'story-v22'];
  const match = candidates.find(name => fs.existsSync(path.join(resourcesPath, name)));
  return path.join(resourcesPath, match ?? current);
}

export const MANUAL_FILE = '00_开团与主持手册.md';
export const CHARACTERS_FILE = '01_人物.md';
export const SUPPLEMENT_FILE = '03_编剧补充规则.md';
export const WORLDBOOK_FILE = '04_原文世界书.json';
export const LOAD_MANIFEST_FILE = '索引/装载.json';
export const ARCHIVE_CG_FILE = '常驻/7_存档与插图.md';

const MODULAR_BOOK_PREFIXES = ['常驻/', '详本/', '简本/', '后日谈/'];

// The engine can read the original novel. Only editable Markdown may pass
// through the writer's editor or single-book export endpoint.
function editablePath(name) {
  const file = String(name ?? '').replace(/\\/g, '/');
  if (!isEditableBook(file)) throw new Error('只允许读写可编辑剧本 Markdown 文件');
  return file;
}

export async function readEditableStoryBook(officialRoot, config, name) {
  const file = editablePath(name);
  const loader = createOverlayStoryLoader(officialRoot, () => config);
  if (file.includes('/')) {
    const manifest = parseStoryManifest(await loader.readText(LOAD_MANIFEST_FILE));
    if (!manifestBookPaths(manifest).includes(file)) throw new Error('该分册不在当前装载清单内');
  }
  return loader.readText(file);
}

const MODULAR_ANCHORS = new Map([
  [MANUAL_FILE, ['fixed-intro']],
  [ARCHIVE_CG_FILE, ['cg']],
  ['详本/10.md', ['gate-opening']],
  ['详本/15.md', ['dance-15', 'banquet-gaze']],
  ['后日谈/PE.md', ['banquet-pe-epilogue']],
  ['后日谈/二周目.md', ['he-again']]
]);

const QUOTED_ANCHORS = new Set(['fixed-intro', 'gate-opening', 'he-again', 'banquet-pe-epilogue']);
const LEGACY_ANCHORS = new Map([[MANUAL_FILE, ['fixed-intro', 'cg']]]);

const COMBINED_FULL_DOC_WARN_CHARS = 160_000;
const SUPPLEMENT_WARN_CHARS = 16_000;

function indexMarkdownSections(text) {
  const sections = [];
  const open = [];
  let line = 0;
  let offset = 0;
  let anchor;
  let markerStart;
  for (const row of text.split('\n')) {
    line += 1;
    const heading = /^(#{1,6}) +(.+?)\r?$/.exec(row);
    const marker = /^<a id="([^"]+)"><\/a>\s*$/.exec(row);
    if (marker) {
      anchor = marker[1];
      markerStart ??= offset;
    } else if (heading) {
      const depth = heading[1].length;
      while (open.length && open[open.length - 1].depth >= depth) {
        open.pop().end = markerStart ?? offset;
      }
      const section = {
        title: heading[2],
        depth,
        line,
        anchor,
        start: offset,
        end: text.length
      };
      anchor = undefined;
      markerStart = undefined;
      sections.push(section);
      open.push(section);
    } else if (row.trim()) {
      anchor = undefined;
      markerStart = undefined;
    }
    offset += row.length + 1;
  }
  return sections;
}

export function loadStoryOverrideConfig(configPath, { strict = false } = {}) {
  try {
    if (!fs.existsSync(configPath)) {
      return { enabled: false, mode: 'builtin', folderPath: null, files: {}, updatedAt: null };
    }
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        (strict && typeof parsed.enabled !== 'boolean')) throw new Error('文稿配置格式有误');
    return {
      enabled: Boolean(parsed.enabled),
      mode: parsed.mode === 'folder' || parsed.mode === 'files' ? parsed.mode : 'builtin',
      folderPath: typeof parsed.folderPath === 'string' ? parsed.folderPath : null,
      files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null
    };
  } catch {
    if (strict) throw new Error('文稿配置损坏或无法读取，已保留当前挂载');
    return { enabled: false, mode: 'builtin', folderPath: null, files: {}, updatedAt: null };
  }
}

async function replaceText(destination, text) {
  const temporary = destination + '.' + randomUUID() + '.tmp';
  await fsp.mkdir(path.dirname(destination), { recursive: true });
  try {
    await fsp.writeFile(temporary, text, { encoding: 'utf8', flag: 'wx' });
    await fsp.rename(temporary, destination);
  } finally {
    await fsp.rm(temporary, { force: true });
  }
}

export async function saveStoryOverrideConfig(configPath, config) {
  await replaceText(configPath, JSON.stringify(config, null, 2));
}

export function importedStoryConfig(current, files) {
  const incoming = normalizeImportFiles(files);
  return {
    enabled: true,
    mode: 'files',
    folderPath: null,
    files: { ...(current.mode === 'files' ? current.files : {}), ...incoming },
    updatedAt: new Date().toISOString()
  };
}

export function folderStoryConfig(folderPath) {
  return { enabled: true, mode: 'folder', folderPath, files: {}, updatedAt: new Date().toISOString() };
}

export function watchStoryFolder(dir, onChange) {
  return fs.watch(dir, { recursive: true }, (_eventType, filename) => {
    const name = filename ? String(filename).replace(/\\/gu, '/') : null;
    if (!name || isImportableFile(name)) onChange(name);
  });
}

function resolveSafeChild(rootDir, rel) {
  const cleanRel = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, cleanRel);
  const resolvedRoot = path.resolve(rootDir);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error('STORY_PATH_OUT_OF_BOUNDS');
  }
  return resolved;
}

function resolveDiskFileWithPrefixFallback(rootDir, cleanRel) {
  const direct = resolveSafeChild(rootDir, cleanRel);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    return direct;
  }
  // Resilient fallback for packaged portable Windows archives where non-ASCII filenames may normalize differently
  const prefixMatch = /^(\d{2}_).*(\.md)$/i.exec(path.basename(cleanRel));
  if (prefixMatch && !cleanRel.includes('/') && fs.existsSync(rootDir)) {
    const dir = path.dirname(direct);
    if (fs.existsSync(dir)) {
      const entries = fs.readdirSync(dir);
      const hit = entries.find(
        (name) => name.startsWith(prefixMatch[1]) && name.toLowerCase().endsWith(prefixMatch[2])
      );
      if (hit) return path.join(dir, hit);
    }
  }
  return direct;
}

function overrideSource(cfg, name) {
  if (!cfg?.enabled) return null;
  if (cfg.mode === 'files' && typeof cfg.files?.[name] === 'string') return { text: cfg.files[name] };
  if (cfg.mode === 'folder' && cfg.folderPath) {
    const fullPath = resolveSafeChild(cfg.folderPath, name);
    // A broken entry or an alias inside a draft must not silently read a
    // different document, including a linked copy of the private novel.
    if (name.includes('/') && fs.lstatSync(path.dirname(fullPath), { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('文稿子目录不允许使用链接');
    }
    const entry = fs.lstatSync(fullPath, { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw new Error('请检查文稿文件类型');
    if (entry) return { fullPath };
  }
  return null;
}

// A portable executable may lose its temporary resources while still running.
// Keep only the shipped books in memory. Writer overrides must always stay live.
export async function cachePackagedBooks(officialRoot) {
  const books = new Map();
  const names = await fsp.readdir(officialRoot, { recursive: true }).catch(() => []);
  await Promise.all(names.map(async entry => {
    const name = entry.replaceAll('\\', '/');
    if (!isImportableFile(name) && name !== '02_原作文本.md') return;
    try {
      const bytes = await fsp.readFile(resolveSafeChild(officialRoot, name));
      if (bytes.length) books.set(name, bytes);
    } catch { /* A later on-demand read can recover. */ }
  }));
  return books;
}

export function createOverlayStoryLoader(officialRoot, getConfig, packagedBooks) {
  const read = async (rel, encoding) => {
    const name = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const cfg = getConfig();
    // Never fill in a modular manifest over a complete, older manual. Partial
    // overrides of 01, 03, 04 and individual v27 modules still inherit it.
    if (name === LOAD_MANIFEST_FILE) {
      const manual = overrideSource(cfg, MANUAL_FILE);
      if (manual && isLegacyManual(manual.text ?? await fsp.readFile(manual.fullPath, 'utf8'))) {
        throw Object.assign(new Error('旧版整本没有分册清单'), { code: 'ENOENT' });
      }
    }
    const source = overrideSource(cfg, name);
    if (source?.text !== undefined) return encoding ? source.text : Buffer.from(source.text);
    if (source?.fullPath) return fsp.readFile(source.fullPath, encoding);
    const bytes = packagedBooks?.get(name);
    if (bytes) return encoding ? bytes.toString(encoding) : Buffer.from(bytes);
    return fsp.readFile(resolveDiskFileWithPrefixFallback(officialRoot, name), encoding);
  };
  return {
    readText: rel => read(rel, 'utf8'),
    async readBytes(rel) {
      const buf = await read(rel);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  };
}

// Validate and freeze the complete editable set before writing any file.
export async function exportEditableStoryCopy(officialRoot, targetDir, config = { enabled: false }) {
  const { status, documents } = await reviewStory(officialRoot, config);
  requireHealthy(status, config);
  await fsp.mkdir(targetDir, { recursive: true });
  if ((await fsp.readdir(targetDir)).length) throw new Error('请选择空文件夹，以免覆盖已有文稿');
  const stage = await fsp.mkdtemp(path.join(targetDir, '.story-export-'));
  const copied = new Map();
  const created = new Set();
  try {
    for (const [name, text] of documents) {
      const file = resolveSafeChild(stage, name);
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
    }
    for (const [name, text] of documents) {
      const source = resolveSafeChild(stage, name);
      const destination = resolveSafeChild(targetDir, name);
      const dir = await fsp.mkdir(path.dirname(destination), { recursive: true });
      if (dir) created.add(dir);
      await fsp.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      copied.set(destination, text);
      if (await fsp.readFile(destination, 'utf8') !== text) throw new Error('导出校验失败，已保留当前稿件');
    }
    return [...documents.keys()];
  } catch (error) {
    // Roll back only our own unchanged files. Do not erase a concurrent edit.
    for (const [file, text] of copied) {
      if (await fsp.readFile(file, 'utf8').catch(() => null) === text) {
        await fsp.unlink(file).catch(() => {});
      }
    }
    for (const dir of created) await fsp.rmdir(dir).catch(() => {});
    throw error;
  } finally {
    await fsp.rm(stage, { force: true, recursive: true });
  }
}

export async function listBookChapters(officialRoot, config, fileName) {
  const full = await readEditableStoryBook(officialRoot, config, fileName);
  const sections = indexMarkdownSections(full);
  const modular = editablePath(fileName).includes('/');
  return sections
    .filter((s) => (s.depth >= 2 || modular) && s.depth <= 3)
    .map((s) => {
      const nl = full.indexOf('\n', s.start);
      const bodyStart = nl === -1 ? s.end : nl + 1;
      const bodyLen = Math.max(0, full.slice(bodyStart, s.end).trim().length);
      return {
        file: fileName,
        target: s.anchor || s.title,
        title: s.title,
        depth: s.depth,
        chars: bodyLen
      };
    });
}

function normalizeWorldbook(parsed) {
  const entries = Array.isArray(parsed?.entries)
    ? parsed.entries
        .filter((e) => e && typeof e === 'object' && typeof e.title === 'string')
        .map((e, i) => ({
          id: typeof e.id === 'string' && e.id.trim() ? e.id.trim() : `wb_${Date.now()}_${i}`,
          title: String(e.title).trim() || `词条 ${i + 1}`,
          enabled: e.enabled !== false,
          keywords: Array.isArray(e.keywords)
            ? e.keywords.map((k) => String(k).trim()).filter(Boolean)
            : [],
          ...(typeof e.source_ref === 'string' && e.source_ref.trim()
            ? { source_ref: e.source_ref.trim() }
            : {}),
          content: String(e.content ?? '').trim()
        }))
    : [];
  return { version: 1, entries };
}

export async function readWorldbook(officialRoot, config) {
  try {
    const loader = createOverlayStoryLoader(officialRoot, () => config);
    const raw = await loader.readText(WORLDBOOK_FILE);
    return normalizeWorldbook(JSON.parse(raw.replace(/^\uFEFF/u, '')));
  } catch {
    return { version: 1, entries: [] };
  }
}

export async function writeWorldbook(officialRoot, configPath, config, doc) {
  const normalized = normalizeWorldbook(doc);
  return persistBookText(
    configPath,
    config,
    WORLDBOOK_FILE,
    JSON.stringify(normalized, null, 2) + '\n'
  );
}

export async function readSupplementRule(officialRoot, config) {
  try {
    const loader = createOverlayStoryLoader(officialRoot, () => config);
    return await loader.readText(SUPPLEMENT_FILE);
  } catch {
    return '';
  }
}

export async function writeSupplementRule(configPath, config, text) {
  const clean = typeof text === 'string' ? text : '';
  if (config.enabled && config.mode === 'folder' && config.folderPath && fs.existsSync(config.folderPath)) {
    const dst = path.join(config.folderPath, SUPPLEMENT_FILE);
    if (clean.trim().length === 0) {
      await fsp.rm(dst, { force: true });
    } else {
      await replaceText(dst, clean);
    }
    return { ...config, updatedAt: new Date().toISOString() };
  }
  const nextFiles = config.mode === 'files' && config.files ? { ...config.files } : {};
  if (clean.trim().length === 0) {
    delete nextFiles[SUPPLEMENT_FILE];
  } else {
    nextFiles[SUPPLEMENT_FILE] = clean;
  }
  const hasAny = Object.keys(nextFiles).length > 0;
  const nextConfig = {
    enabled: hasAny,
    mode: hasAny ? 'files' : 'builtin',
    folderPath: null,
    files: nextFiles,
    updatedAt: new Date().toISOString()
  };
  await saveStoryOverrideConfig(configPath, nextConfig);
  return nextConfig;
}

export const DIRECTOR_NOTE_START = '<!-- 导演纸条:开始 -->';
export const DIRECTOR_NOTE_END = '<!-- 导演纸条:结束 -->';

function locateSectionInText(text, target) {
  const sections = indexMarkdownSections(text);
  const found = sections.find((s) => s.title === target || s.anchor === target);
  if (!found) return null;
  const headingLineEnd = text.indexOf('\n', found.start);
  const bodyStart = headingLineEnd === -1 ? text.length : headingLineEnd + 1;
  return {
    ...found,
    headingLine: text.slice(found.start, headingLineEnd === -1 ? text.length : headingLineEnd),
    bodyStart,
    body: text.slice(bodyStart, found.end)
  };
}

function extractDirectorNote(sectionBody) {
  const startIdx = sectionBody.indexOf(DIRECTOR_NOTE_START);
  const endIdx = sectionBody.indexOf(DIRECTOR_NOTE_END);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return '';
  const inner = sectionBody
    .slice(startIdx + DIRECTOR_NOTE_START.length, endIdx)
    .replace(/^\s*【本环节导演提示】\s*/u, '')
    .trim();
  return inner;
}

function injectDirectorNote(sectionBody, noteText) {
  let cleaned = sectionBody;
  const startIdx = cleaned.indexOf(DIRECTOR_NOTE_START);
  const endIdx = cleaned.indexOf(DIRECTOR_NOTE_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = cleaned.slice(0, startIdx);
    const after = cleaned.slice(endIdx + DIRECTOR_NOTE_END.length).replace(/^\r?\n\r?\n?/, '');
    cleaned = before + after;
  }
  const cleanNote = String(noteText || '').trim();
  if (!cleanNote) return cleaned;
  const block = `${DIRECTOR_NOTE_START}\n【本环节导演提示】${cleanNote}\n${DIRECTOR_NOTE_END}\n\n`;
  return block + cleaned.replace(/^\r?\n/, '');
}

async function persistBookText(configPath, config, fileName, newText) {
  const cleanRel = String(fileName || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!isImportableFile(cleanRel)) {
    throw new Error(`不支持修改该文件：${fileName}`);
  }
  if (config.enabled && config.mode === 'folder' && config.folderPath && fs.existsSync(config.folderPath)) {
    const dst = resolveSafeChild(config.folderPath, cleanRel);
    await replaceText(dst, newText);
    return { ...config, updatedAt: new Date().toISOString() };
  }
  const nextFiles = config.mode === 'files' && config.files ? { ...config.files } : {};
  nextFiles[cleanRel] = newText;
  const nextConfig = {
    enabled: true,
    mode: 'files',
    folderPath: null,
    files: nextFiles,
    updatedAt: new Date().toISOString()
  };
  await saveStoryOverrideConfig(configPath, nextConfig);
  return nextConfig;
}

export async function readSectionBody(officialRoot, config, fileName, target) {
  const full = await readEditableStoryBook(officialRoot, config, fileName);
  const loc = locateSectionInText(full, target);
  if (!loc) throw new Error(`未找到章节：${target}`);
  return {
    file: fileName,
    target,
    title: loc.title,
    headingLine: loc.headingLine,
    body: loc.body.replace(/\s+$/, ''),
    directorNote: extractDirectorNote(loc.body)
  };
}

function replaceSectionBody(full, loc, body) {
  const heading = full.slice(0, loc.bodyStart);
  return heading + (body && !heading.endsWith('\n') ? '\n' : '') + body + full.slice(loc.end);
}

function checkAnchors(text, required) {
  if (!required) return [];
  const issues = [];
  const sections = indexMarkdownSections(text);
  for (const target of required) {
    const section = sections.find(s => s.anchor === target);
    if (!section) issues.push(target);
    else if (QUOTED_ANCHORS.has(target) &&
        !/^>[^\S\r\n]*\S/mu.test(text.slice(section.start, section.end).replace(/\*\*/gu, ''))) {
      issues.push(target + '（缺少 > 引用正文）');
    }
  }
  return issues;
}

export async function writeSectionBody(officialRoot, configPath, config, fileName, target, newBody) {
  const full = await readEditableStoryBook(officialRoot, config, fileName);
  const loc = locateSectionInText(full, target);
  if (!loc) throw new Error(`未找到章节：${target}`);
  const normalizedBody = `${String(newBody ?? '').replace(/\s+$/, '')}\n\n`;
  const updatedFull = replaceSectionBody(full, loc, normalizedBody);
  const name = editablePath(fileName);
  const legacy = name === MANUAL_FILE && isLegacyManual(full);
  if (name === MANUAL_FILE && isLegacyManual(updatedFull) !== legacy) throw new Error('编辑章节不能切换整本与分册模式');
  const anchors = legacy ? LEGACY_ANCHORS : MODULAR_ANCHORS;
  const [issue] = checkAnchors(updatedFull, anchors.get(name));
  if (issue) throw new Error(name + '  ·  ' + issue);
  return persistBookText(configPath, config, name, updatedFull);
}

export async function writeStageDirectorNote(
  officialRoot,
  configPath,
  config,
  fileName,
  target,
  noteText
) {
  const full = await readEditableStoryBook(officialRoot, config, fileName);
  const loc = locateSectionInText(full, target);
  if (!loc) throw new Error(`未找到章节：${target}`);
  const updatedBody = injectDirectorNote(loc.body, noteText);
  const updatedFull = replaceSectionBody(full, loc, updatedBody);
  return persistBookText(configPath, config, fileName, updatedFull);
}

async function reviewStory(officialRoot, config) {
  const loader = createOverlayStoryLoader(officialRoot, () => config);
  const overriddenFiles = [];
  let hasSupplementRule = false;

  if (config.enabled) {
    if (config.mode === 'folder' && config.folderPath && fs.existsSync(config.folderPath)) {
      const scanDir = (dir, prefix = '') => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            if (MODULAR_BOOK_PREFIXES.includes(`${rel}/`) || rel === '索引') {
              scanDir(full, rel);
            }
          } else if (entry.isFile() && isImportableFile(rel)) {
            const stat = fs.statSync(full);
            overriddenFiles.push({
              name: rel,
              bytes: stat.size,
              mtime: stat.mtime.toISOString()
            });
            if (rel === SUPPLEMENT_FILE) hasSupplementRule = true;
          }
        }
      };
      scanDir(config.folderPath);
    } else if (config.mode === 'files' && config.files) {
      for (const [fname, content] of Object.entries(config.files)) {
        if (isImportableFile(fname) && typeof content === 'string') {
          overriddenFiles.push({
            name: fname,
            bytes: Buffer.byteLength(content, 'utf8'),
            mtime: config.updatedAt || new Date().toISOString()
          });
          if (fname === SUPPLEMENT_FILE) hasSupplementRule = true;
        }
      }
    }
  }

  const documents = new Map();
  const missingAnchors = [];
  const truncationWarnings = [];
  const problem = (file, target) => missingAnchors.push({ file, target });
  let manifest;
  let books = [MANUAL_FILE, CHARACTERS_FILE, SUPPLEMENT_FILE];
  try {
    const raw = await loader.readText(LOAD_MANIFEST_FILE);
    manifest = parseStoryManifest(raw);
    books = manifestBookPaths(manifest);
    documents.set(LOAD_MANIFEST_FILE, raw);
  } catch (err) {
    if (err?.code !== 'ENOENT') problem(LOAD_MANIFEST_FILE, err.message || '装载清单无法读取');
  }

  const selected = new Set([...books, WORLDBOOK_FILE]);
  if (manifest) selected.add(LOAD_MANIFEST_FILE);
  for (const file of overriddenFiles) {
    if (!selected.has(file.name)) problem(file.name, manifest ? '分册不在装载清单中' : '旧版整本不能与清单或分册混用');
  }
  // Each selected file must resolve through the same loader used for play.
  // Preserve even empty supplements and keep the unmodified JSON for export.
  for (const name of [...books, WORLDBOOK_FILE]) {
    try {
      const text = await loader.readText(name);
      documents.set(name, text);
      if (name === WORLDBOOK_FILE) {
        const data = JSON.parse(text.replace(/^\uFEFF/u, ''));
        if (data?.version !== 1 || !Array.isArray(data.entries)) problem(name, '世界书格式错误');
      } else if (name !== SUPPLEMENT_FILE && !text.trim()) {
        problem(name, '稿件为空');
      }
    } catch {
      problem(name, '文件缺失、损坏或无法读取');
    }
  }
  if (!manifest && !isLegacyManual(documents.get(MANUAL_FILE))) {
    problem(LOAD_MANIFEST_FILE, '分册版缺少有效装载清单');
  }

  const anchors = manifest ? MODULAR_ANCHORS : LEGACY_ANCHORS;
  for (const [name, required] of anchors) {
    for (const issue of checkAnchors(documents.get(name) ?? '', required)) problem(name, issue);
  }

  const resident = manifest?.resident ?? [MANUAL_FILE, CHARACTERS_FILE];
  const combinedFullDocChars = resident.reduce((sum, name) => sum + (documents.get(name)?.length ?? 0), 0);
  if (combinedFullDocChars > COMBINED_FULL_DOC_WARN_CHARS) {
    truncationWarnings.push({
      file: resident.join(' + '), target: '全本常驻总篇幅', actualChars: combinedFullDocChars,
      budgetChars: COMBINED_FULL_DOC_WARN_CHARS
    });
  }
  const supplementChars = documents.get(SUPPLEMENT_FILE)?.length ?? 0;
  if (supplementChars > SUPPLEMENT_WARN_CHARS) {
    truncationWarnings.push({
      file: SUPPLEMENT_FILE, target: '补充规则总篇幅', actualChars: supplementChars,
      budgetChars: SUPPLEMENT_WARN_CHARS
    });
  }

  const active = Boolean(config.enabled && overriddenFiles.length);
  return {
    documents,
    status: {
      active, mode: active ? config.mode : 'builtin',
      folderPath: config.enabled && config.mode === 'folder' ? config.folderPath : null,
      overriddenFiles, hasSupplementRule, updatedAt: config.updatedAt,
      editableBooks: books.filter(name => name !== SUPPLEMENT_FILE),
      health: { ok: !missingAnchors.length, missingAnchors, truncationWarnings }
    }
  };
}

function requireHealthy(status, config) {
  const first = status.health.missingAnchors[0];
  if (first) throw new Error(first.file + '  ·  ' + first.target);
  if (config.enabled && !status.active) throw new Error('未找到可挂载的文稿，请核对分册目录与文件名');
}

export async function inspectStoryOverrideStatus(officialRoot, config) {
  return (await reviewStory(officialRoot, config)).status;
}

export async function validateStoryOverride(officialRoot, config) {
  const status = await inspectStoryOverrideStatus(officialRoot, config);
  requireHealthy(status, config);
  return status;
}
