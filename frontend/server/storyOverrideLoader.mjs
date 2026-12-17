import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';

/**
 * Non-destructive Writer Hot-Reload Story Overlay + 0.1s Anchor & Truncation Validator.
 *
 * The official story directory stays read-only.
 * Overridden Markdown files come either from a user-chosen local folder (PC/Dev)
 * or imported file contents stored in `dataDir/story-override.json` (all platforms).
 */

// Shared by Electron, Vite and the standalone writer preview. Packaged
// Electron cannot load the TypeScript contracts from the source checkout.
export const OFFICIAL_STORY_VERSION = 'v26.5';
export function resolveOfficialStoryRoot(repoRoot, resourcesPath) {
  const directory = '哀鸿·雪落无声_' + OFFICIAL_STORY_VERSION;
  if (!resourcesPath) return path.join(repoRoot, directory);
  const current = 'story-' + OFFICIAL_STORY_VERSION.replace('.', '-');
  const candidates = [current, directory, 'story-v23-4', 'story-v22-8', 'story-v22'];
  const match = candidates.find(name => fs.existsSync(path.join(resourcesPath, name)));
  return path.join(resourcesPath, match ?? current);
}

export const MANUAL_FILE = '00_开团与主持手册.md';
export const CHARACTERS_FILE = '01_人物.md';
export const SUPPLEMENT_FILE = '03_编剧补充规则.md';
export const WORLDBOOK_FILE = '04_原文世界书.json';

export const ALLOWED_OVERRIDE_FILES = new Set([
  MANUAL_FILE,
  CHARACTERS_FILE,
  '02_原作文本.md',
  SUPPLEMENT_FILE,
  WORLDBOOK_FILE
]);

// Core structural anchors still required by fixed-intro & CG manifest (full-document mode: zero per-section truncation!)
const REQUIRED_MANUAL_SECTIONS = [
  { target: 'fixed-intro' },
  { target: 'cg' }
];

const REQUIRED_CHARACTER_SECTIONS = [];

const COMBINED_FULL_DOC_WARN_CHARS = 160_000;
const SUPPLEMENT_WARN_CHARS = 16_000;

function indexMarkdownSections(text) {
  const sections = [];
  const open = [];
  let line = 0;
  let offset = 0;
  let anchor;
  for (const row of text.split('\n')) {
    line += 1;
    const heading = /^(#{1,6}) +(.+?)\r?$/.exec(row);
    const marker = /^<a id="([^"]+)"><\/a>\s*$/.exec(row);
    if (marker) {
      anchor = marker[1];
    } else if (heading) {
      const depth = heading[1].length;
      while (open.length && open[open.length - 1].depth >= depth) {
        open.pop().end = offset;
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
      sections.push(section);
      open.push(section);
    } else if (row.trim()) {
      anchor = undefined;
    }
    offset += row.length + 1;
  }
  return sections;
}

export function loadStoryOverrideConfig(configPath) {
  try {
    if (!fs.existsSync(configPath)) {
      return { enabled: false, mode: 'builtin', folderPath: null, files: {}, updatedAt: null };
    }
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object') {
      return { enabled: false, mode: 'builtin', folderPath: null, files: {}, updatedAt: null };
    }
    return {
      enabled: Boolean(parsed.enabled),
      mode: parsed.mode === 'folder' || parsed.mode === 'files' ? parsed.mode : 'builtin',
      folderPath: typeof parsed.folderPath === 'string' ? parsed.folderPath : null,
      files: parsed.files && typeof parsed.files === 'object' ? parsed.files : {},
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null
    };
  } catch {
    return { enabled: false, mode: 'builtin', folderPath: null, files: {}, updatedAt: null };
  }
}

export async function saveStoryOverrideConfig(configPath, config) {
  await fsp.mkdir(path.dirname(configPath), { recursive: true });
  await fsp.writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');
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
  if (prefixMatch && fs.existsSync(rootDir)) {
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

export function createOverlayStoryLoader(officialRoot, getConfig) {
  const resolveFileSource = (rel) => {
    const cleanRel = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const cfg = getConfig();
    if (cfg && cfg.enabled) {
      if (cfg.mode === 'files' && typeof cfg.files?.[cleanRel] === 'string') {
        return { kind: 'inline', text: cfg.files[cleanRel] };
      }
      if (cfg.mode === 'folder' && cfg.folderPath) {
        try {
          const candidate = resolveSafeChild(cfg.folderPath, cleanRel);
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return { kind: 'disk', fullPath: candidate };
          }
        } catch {
          // fall through to official baseline
        }
      }
    }
    const officialPath = resolveDiskFileWithPrefixFallback(officialRoot, cleanRel);
    return { kind: 'disk', fullPath: officialPath };
  };

  return {
    async readText(rel) {
      const src = resolveFileSource(rel);
      if (src.kind === 'inline') return src.text;
      return fsp.readFile(src.fullPath, 'utf8');
    },
    async readBytes(rel) {
      const src = resolveFileSource(rel);
      if (src.kind === 'inline') {
        const buf = Buffer.from(src.text, 'utf8');
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      }
      const buf = await fsp.readFile(src.fullPath);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  };
}

export const SUPPLEMENT_TEMPLATE = `# 编剧临时补充规则（保存即自动生效）

<!-- 说明：
1. 在这里写下的内容会放在本轮玩家输入前注入给 AI（最多 16,000 字），高频修改也不会击穿 00+01 全本静态缓存。
2. 不影响官方原稿；清空内容或点「恢复官方原稿」即可取消。
3. 你可以直接写人物语气微调、某场戏的重点提醒、或不想看到的套话。
-->

`;

export async function exportEditableStoryCopy(officialRoot, targetDir, config = null) {
  await fsp.mkdir(targetDir, { recursive: true });
  const loader = createOverlayStoryLoader(officialRoot, () => config);
  const exported = [];
  for (const fname of [MANUAL_FILE, CHARACTERS_FILE]) {
    try {
      const content = await loader.readText(fname);
      await fsp.writeFile(path.join(targetDir, fname), content, 'utf8');
      exported.push(fname);
    } catch {
      // skip unreadable
    }
  }
  const supDst = path.join(targetDir, SUPPLEMENT_FILE);
  const currentSup = config ? await readSupplementRule(officialRoot, config) : '';
  await fsp.writeFile(supDst, currentSup.trim() ? currentSup : SUPPLEMENT_TEMPLATE, 'utf8');
  exported.push(SUPPLEMENT_FILE);

  const wb = await readWorldbook(officialRoot, config);
  await fsp.writeFile(
    path.join(targetDir, WORLDBOOK_FILE),
    JSON.stringify(wb, null, 2) + '\n',
    'utf8'
  );
  exported.push(WORLDBOOK_FILE);
  return exported;
}

export async function listBookChapters(officialRoot, config, fileName) {
  const loader = createOverlayStoryLoader(officialRoot, () => config);
  const full = await loader.readText(fileName);
  const sections = indexMarkdownSections(full);
  return sections
    .filter((s) => s.depth >= 2 && s.depth <= 3)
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
    return normalizeWorldbook(JSON.parse(raw));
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
      if (fs.existsSync(dst)) await fsp.unlink(dst).catch(() => undefined);
    } else {
      await fsp.writeFile(dst, clean, 'utf8');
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
  if (!ALLOWED_OVERRIDE_FILES.has(fileName)) {
    throw new Error(`不支持修改该文件：${fileName}`);
  }
  if (config.enabled && config.mode === 'folder' && config.folderPath && fs.existsSync(config.folderPath)) {
    const dst = resolveSafeChild(config.folderPath, fileName);
    await fsp.writeFile(dst, newText, 'utf8');
    return { ...config, updatedAt: new Date().toISOString() };
  }
  const nextFiles = config.mode === 'files' && config.files ? { ...config.files } : {};
  nextFiles[fileName] = newText;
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
  const loader = createOverlayStoryLoader(officialRoot, () => config);
  const full = await loader.readText(fileName);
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

export async function writeSectionBody(officialRoot, configPath, config, fileName, target, newBody) {
  const loader = createOverlayStoryLoader(officialRoot, () => config);
  const full = await loader.readText(fileName);
  const loc = locateSectionInText(full, target);
  if (!loc) throw new Error(`未找到章节：${target}`);
  const normalizedBody = `${String(newBody ?? '').replace(/\s+$/, '')}\n\n`;
  const updatedFull = full.slice(0, loc.bodyStart) + normalizedBody + full.slice(loc.end);
  return persistBookText(configPath, config, fileName, updatedFull);
}

export async function writeStageDirectorNote(
  officialRoot,
  configPath,
  config,
  fileName,
  target,
  noteText
) {
  const loader = createOverlayStoryLoader(officialRoot, () => config);
  const full = await loader.readText(fileName);
  const loc = locateSectionInText(full, target);
  if (!loc) throw new Error(`未找到章节：${target}`);
  const updatedBody = injectDirectorNote(loc.body, noteText);
  const updatedFull = full.slice(0, loc.bodyStart) + updatedBody + full.slice(loc.end);
  return persistBookText(configPath, config, fileName, updatedFull);
}

export async function inspectStoryOverrideStatus(officialRoot, config) {
  const loader = createOverlayStoryLoader(officialRoot, () => config);
  const overriddenFiles = [];
  let hasSupplementRule = false;

  if (config.enabled) {
    if (config.mode === 'folder' && config.folderPath && fs.existsSync(config.folderPath)) {
      for (const fname of ALLOWED_OVERRIDE_FILES) {
        const candidate = path.join(config.folderPath, fname);
        if (fs.existsSync(candidate)) {
          const stat = fs.statSync(candidate);
          if (stat.isFile()) {
            overriddenFiles.push({
              name: fname,
              bytes: stat.size,
              mtime: stat.mtime.toISOString()
            });
            if (fname === SUPPLEMENT_FILE) hasSupplementRule = true;
          }
        }
      }
    } else if (config.mode === 'files' && config.files) {
      for (const [fname, content] of Object.entries(config.files)) {
        if (ALLOWED_OVERRIDE_FILES.has(fname) && typeof content === 'string') {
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

  const missingAnchors = [];
  const truncationWarnings = [];
  let combinedFullDocChars = 0;

  const checkBook = async (fileName, specs) => {
    let text = '';
    try {
      text = await loader.readText(fileName);
    } catch {
      missingAnchors.push({ file: fileName, target: '（文件缺失或无法读取）' });
      return;
    }
    combinedFullDocChars += text.length;
    const sections = indexMarkdownSections(text);
    for (const spec of specs) {
      const found = sections.find(
        (s) => s.title === spec.target || s.anchor === spec.target
      );
      if (!found) {
        missingAnchors.push({ file: fileName, target: spec.target });
        continue;
      }
      if (spec.target === 'fixed-intro') {
        const body = text.slice(found.start, found.end);
        const hasQuote = body.split(/\r?\n/).some((line) => line.startsWith('>'));
        if (!hasQuote) {
          missingAnchors.push({ file: fileName, target: 'fixed-intro（缺少 > 引用行）' });
        }
      }
    }
  };

  await checkBook(MANUAL_FILE, REQUIRED_MANUAL_SECTIONS);
  await checkBook(CHARACTERS_FILE, REQUIRED_CHARACTER_SECTIONS);

  if (combinedFullDocChars > COMBINED_FULL_DOC_WARN_CHARS) {
    truncationWarnings.push({
      file: `${MANUAL_FILE} + ${CHARACTERS_FILE}`,
      target: '全本常驻总篇幅',
      actualChars: combinedFullDocChars,
      budgetChars: COMBINED_FULL_DOC_WARN_CHARS
    });
  }

  try {
    const sup = await readSupplementRule(officialRoot, config);
    if (sup.length > SUPPLEMENT_WARN_CHARS) {
      truncationWarnings.push({
        file: SUPPLEMENT_FILE,
        target: '补充规则总篇幅',
        actualChars: sup.length,
        budgetChars: SUPPLEMENT_WARN_CHARS
      });
    }
  } catch {
    // ignore optional supplement check errors
  }

  return {
    active: Boolean(config.enabled && overriddenFiles.length > 0),
    mode: config.enabled && overriddenFiles.length > 0 ? config.mode : 'builtin',
    folderPath: config.enabled && config.mode === 'folder' ? config.folderPath : null,
    overriddenFiles,
    hasSupplementRule,
    updatedAt: config.updatedAt,
    health: {
      ok: missingAnchors.length === 0,
      missingAnchors,
      truncationWarnings
    }
  };
}
