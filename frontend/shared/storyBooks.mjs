// Shared by the preview server, packaged desktop app and native WebView.
// A loader can read other material. Import and export only serve editable books.
const manual = '00_开团与主持手册.md';
const people = '01_人物.md';
const supplement = '03_编剧补充规则.md';
const manifestFile = '索引/装载.json';
const worldbook = '04_原文世界书.json';
const roots = [manual, people, supplement];
const directories = new Set(['常驻', '详本', '简本', '后日谈']);

// Fallback until workbench status arrives. Verified against the release in tests.
export const OFFICIAL_BOOKS = Object.freeze([
  manual, people,
  '常驻/1_主持与判定.md', '常驻/2_世界与人物.md', '常驻/3_城内外.md', '常驻/4_春杏捎话.md',
  '常驻/5_王府.md', '常驻/6_离京与结局.md', '常驻/7_存档与插图.md',
  ...[10, 11, 12, 13, 14, 15, 16, '赴宴前', '离席以后'].map(day => '详本/' + day + '.md'),
  ...[10, 11, 12, 13, 14, 15, '偏院预告', '夜宴预告'].map(day => '简本/' + day + '.md'),
  '后日谈/来日.md', '后日谈/二周目.md', '后日谈/PE.md'
]);

function safePath(name) {
  return typeof name === 'string' && !/[\\:%?#<>"|*\u0000-\u001f\u007f]/u.test(name) &&
    name.split('/').every(p => p.length && p.trim() === p && !p.endsWith('.') &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(p));
}

export function isEditableBook(name) {
  if (roots.includes(name)) return true;
  if (!safePath(name)) return false;
  const parts = name.split('/');
  return parts.length === 2 && directories.has(parts[0]) &&
    parts[1] !== '02_原作文本.md' && parts[1].length > 3 && parts[1].endsWith('.md');
}

export function isImportableFile(name) {
  return name === manifestFile || name === worldbook || isEditableBook(name);
}

export function isLegacyManual(text) {
  // Modular 00 keeps links to the new books. Look for actual single-book sections.
  return typeof text === 'string' && (/^#{1,6}\s+第一段\s*队伍里\s*$/mu.test(text) ||
    /^<a id="cg"><\/a>\s*$/mu.test(text) || /^#{1,6}\s+场景插图\s*·/mu.test(text));
}

function object(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function exactKeys(value, keys) {
  return object(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
function array(value, check) {
  return Array.isArray(value) && value.every(check);
}
const stages = [];
for (let stage = 10; stage <= 16; stage++) {
  for (let day = 9; day < stage; day++) stages.push(stage + '/' + day);
}
const outcomes = ['未定', 'BE', 'NE', '无名', 'HE', 'PE'];
const keys = ['version', 'entry', 'encoding', 'guide', 'resident', 'stages', 'endings', 'on_demand', 'checks'];
function requireField(ok, field) {
  if (!ok) throw new Error('装载清单格式错误，请核对 ' + field);
}

// Electron ships without TypeScript or Zod. Tests check parity with the engine.
export function parseStoryManifest(text) {
  let m;
  try { m = JSON.parse(text.replace(/^\uFEFF/u, '')); }
  catch { throw new Error('装载清单 JSON 无法解析'); }
  requireField(exactKeys(m, keys), '字段');
  requireField(typeof m.version === 'string' && /^28\.\d+$/u.test(m.version) &&
    m.entry === manual && m.encoding === 'utf-8' && typeof m.guide === 'string' && m.guide.length, '版本与入口');
  requireField(array(m.resident, p => isEditableBook(p) && (roots.includes(p) || p.startsWith('常驻/'))) &&
    m.resident.length === 10 && new Set(m.resident).size === 10 && roots.every(p => m.resident.includes(p)), '常驻分册');
  requireField(exactKeys(m.stages, stages), '日期组合');
  for (const key of stages) {
    const list = m.stages[key];
    requireField(array(list, p => isEditableBook(p) && /^(详本|简本)\//u.test(p)) && list.length > 0, key);
  }
  requireField(exactKeys(m.endings, outcomes) &&
    outcomes.every(k => array(m.endings[k], p => isEditableBook(p) && p.startsWith('后日谈/'))), '结局分册');
  requireField(array(m.on_demand, safePath) && object(m.checks) &&
    Object.entries(m.checks).every(([k, v]) => k.length && stages.includes(v)), '按需查阅与检查项');
  return m;
}

export function manifestBookPaths(manifest) {
  const books = [...new Set([...manifest.resident, ...Object.values(manifest.stages).flat(),
    ...Object.values(manifest.endings).flat()])];
  requireField(books.every(isEditableBook), '可编辑分册');
  return books;
}

export function normalizeImportFiles(files) {
  if (!object(files) || !Object.keys(files).length) throw new Error('未收到可导入的文稿，原设置未变。');
  const next = {};
  const seen = new Set();
  for (const [raw, text] of Object.entries(files)) {
    const name = raw.replace(/\\/gu, '/').normalize('NFC');
    if (!isImportableFile(name) || typeof text !== 'string') {
      throw new Error('无法识别文稿，请保留分册目录并核对文件名。');
    }
    const id = name.toLowerCase();
    if (seen.has(id)) throw new Error('同一分册被重复选中，请检查文件。');
    seen.add(id);
    if (name === manifestFile) parseStoryManifest(text);
    next[name] = text;
  }
  return next;
}
