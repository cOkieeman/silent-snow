import {
  isEditableBook, isImportableFile, isLegacyManual, manifestBookPaths, normalizeImportFiles,
  OFFICIAL_BOOKS, parseStoryManifest
} from '../../shared/storyBooks.mjs';
import type {
  TurnSourceTrace,
  VisibilityMode,
  WriterCheckpointId,
  WriterRelationshipStage
} from '../contracts/public';
import {
  createMobileStorySourceLoader,
  getMobileStoryOverrideFiles as getAndroidStoryOverrideFiles,
  getOrCreateMobileEngineRuntime as getOrCreateAndroidEngineRuntime,
  isCapacitorNativeHostReady as isAndroidNativeHostReady,
  setMobileStoryOverrideFiles as setAndroidStoryOverrideFiles
} from './capacitorNativeHost';
import { getDesktopBridge, type StoryOverrideStatus } from './desktopWindow';
import { exportTextFile } from './fileExport';

/**
 * Cross-platform Writer Workbench client (Electron Desktop + Vite Dev + Android APK).
 *
 * Designed for human writers (zero programmer jargon):
 * - PC: one-click export starter folder + fs.watch auto hot-reload on Ctrl+S + open folder
 * - Android: in-app quick rule editor + SAF export of official docs + .md import + client anchor check
 */

export const SUPPLEMENT_FILENAME = '03_编剧补充规则.md';
export const WORLDBOOK_FILENAME = '04_原文世界书.json';

export interface WorldbookEntry {
  id: string;
  title: string;
  enabled: boolean;
  keywords: string[];
  source_ref?: string;
  content: string;
}

export interface WorldbookDocument {
  version: 1;
  entries: WorldbookEntry[];
}

export interface EditableChapterItem {
  file: string;
  target: string;
  title: string;
  depth: number;
  chars: number;
}

export const SUPPLEMENT_QUICK_TEMPLATES: ReadonlyArray<{ label: string; snippet: string }> = [
  {
    label: '调整林翩翩语气',
    snippet: '- 林翩翩本场说话更克制留三分，先回应眼前的实际事，不主动追问知宥的来意。'
  },
  {
    label: '禁止常见套话',
    snippet: '- 本场不要写「拢袖」「垂眼抿唇」「碎发贴颊」，多用眼前物件、脚步和声响推进。'
  },
  {
    label: '临时剧情强调',
    snippet: '- 本场重点突出两人久别重逢的克制与试探，把关键选择留给玩家自己开口。'
  }
];

export interface WriterCheckpointPreset {
  id: WriterCheckpointId;
  act: '初入京师' | '痘神庙与火德观' | '王府偏院与调查线' | '离京与终章';
  tag: string;
  title: string;
  dateLabel: string;
  desc: string;
}

export const WRITER_CHECKPOINT_PRESETS: readonly WriterCheckpointPreset[] = [
  {
    id: 'W01_FIRST_NIGHT',
    act: '初入京师',
    tag: 'W01',
    title: '痘神庙后殿 · 初夜留观',
    dateLabel: '二月初十 · 夜',
    desc: '入夜留在痘神庙后殿歇脚，适合测试初夜梦醒与扬州旧忆回笼'
  },
  {
    id: 'W02_POX_TEMPLE_DAY11',
    act: '痘神庙与火德观',
    tag: 'W02',
    title: '痘神庙后殿 · 二月十一梦醒',
    dateLabel: '二月十一 · 上午',
    desc: '初夜梦醒后仍在后殿留观（尚无红疹），衣架旁传来轻响，测试相认初逢'
  },
  {
    id: 'W03_POX_TEMPLE_DAY12_TALK',
    act: '痘神庙与火德观',
    tag: 'W03',
    title: '痘神庙后殿 · 二月十二取扇',
    dateLabel: '二月十二 · 午后',
    desc: '昨日后殿相认后团扇遗落，今晨仍热无疹，林翩翩亲自来后殿取扇'
  },
  {
    id: 'W04_HUODE_OLD_LIN',
    act: '痘神庙与火德观',
    tag: 'W04',
    title: '火德观法事 · 见老林头',
    dateLabel: '二月十三 · 上午',
    desc: '法事现场与老林头搭话，测试老林头人设与线索交付'
  },
  {
    id: 'W05_CITY_SHOP_INVESTIGATION',
    act: '痘神庙与火德观',
    tag: 'W05',
    title: '京城街面 · 衣饰铺打探',
    dateLabel: '二月十四 · 午后',
    desc: '衣饰铺与戏院一带打听消息，测试分阶段调查节奏'
  },
  {
    id: 'W06_DAY15_BANQUET',
    act: '痘神庙与火德观',
    tag: 'W06',
    title: '二月十五 · 夜宴梳妆前',
    dateLabel: '二月十五 · 傍晚',
    desc: '花朝节夜宴前夕进入王府梳妆室，测试入府与夜宴前奏'
  },
  {
    id: 'W07_COURTYARD_DAILY',
    act: '王府偏院与调查线',
    tag: 'W07',
    title: '王府偏院 · 门边当面',
    dateLabel: '三月十二 · 午后',
    desc: '已相认且尚未起病，测试偏院日常与递话'
  },
  {
    id: 'W08_COURTYARD_WALL_SACHET',
    act: '王府偏院与调查线',
    tag: 'W08',
    title: '偏院外墙 · 墙缝与香囊',
    dateLabel: '三月十三 · 傍晚',
    desc: '已发现墙缝，测试隔墙传话、递香囊与不可见神态的边界'
  },
  {
    id: 'W09_INQUIRY_TIGHTENED',
    act: '王府偏院与调查线',
    tag: 'W09',
    title: '多铎起病 · 府中门禁收紧',
    dateLabel: '三月十九 · 午后',
    desc: '门口加查、墙缝被堵阶段，测试危机下的对话与信息隔离'
  },
  {
    id: 'W10_DEPARTURE_FERRY_FATE',
    act: '离京与终章',
    tag: 'W10',
    title: '离府出城 · 渡口与命运骰',
    dateLabel: '三月廿三 · 清晨',
    desc: '已离府到城外渡口，测试离京边界与命运骰判定'
  },
  {
    id: 'W11_RECONCILIATION',
    act: '离京与终章',
    tag: 'W11',
    title: '终章 · 江南客舍和解',
    dateLabel: '四月初二 · 上午',
    desc: '测试结局余话、当面和解对白与全卷收束'
  }
];

export const WRITER_LOCATIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'yongding_gate', label: '永定门外' },
  { id: 'road', label: '城外官道' },
  { id: 'reception_shelter', label: '城外收容处' },
  { id: 'observation_ward', label: '痘神庙后殿' },
  { id: 'lumberyard', label: '木料行后场' },
  { id: 'pox_temple', label: '痘神庙前殿' },
  { id: 'pox_temple_laundry', label: '痘神庙后殿（衣架旁）' },
  { id: 'huode_temple', label: '火德观' },
  { id: 'city_street', label: '京城街面' },
  { id: 'clothing_shop', label: '衣饰铺' },
  { id: 'theater', label: '戏院' },
  { id: 'prince_residence', label: '王府外院' },
  { id: 'prince_residence_doorway', label: '王府门边' },
  { id: 'prince_residence_grooming', label: '王府梳妆室' },
  { id: 'courtyard', label: '偏院门边' },
  { id: 'courtyard_outer_wall', label: '偏院外墙' },
  { id: 'outside_beijing', label: '北京城外渡口' }
];

export const WRITER_TIME_OPTIONS: readonly string[] = [
  '清晨',
  '上午',
  '正午',
  '午后',
  '傍晚',
  '夜里',
  '深夜'
];

export const WRITER_VISIBILITIES: ReadonlyArray<{ id: VisibilityMode; label: string }> = [
  { id: 'face_to_face', label: '当面相见（可见立绘）' },
  { id: 'behind_wall', label: '隔墙听声（已认出是谁）' },
  { id: 'unknown_voice', label: '隔墙听声（尚不知是谁）' },
  { id: 'offstage', label: '此时不在同一处' }
];

export const WRITER_RELATIONSHIPS: ReadonlyArray<{ id: WriterRelationshipStage; label: string }> = [
  { id: 'none', label: '尚未谈过同行' },
  { id: 'offered', label: '刚提出想带她走' },
  { id: 'considering', label: '她正在考虑' },
  { id: 'agreed', label: '双方意愿已谈妥' },
  { id: 'permitted', label: '已获府中或外部许可' },
  { id: 'completed', label: '已付诸行动' }
];

const MANUAL = '00_开团与主持手册.md';
const PEOPLE = '01_人物.md';
const MANIFEST = '索引/装载.json';
const MOBILE_ANCHORS: Record<string, string[]> = {
  [MANUAL]: ['fixed-intro'],
  '常驻/7_存档与插图.md': ['cg'],
  '详本/10.md': ['gate-opening'],
  '详本/15.md': ['dance-15', 'banquet-gaze'],
  '后日谈/PE.md': ['banquet-pe-epilogue'],
  '后日谈/二周目.md': ['he-again']
};

// Only cache immutable assets packaged in the APK. Never cache user drafts or failed reads.
const builtinBooks = new Map<string, string>();
const cacheableBooks = new Set([MANIFEST, WORLDBOOK_FILENAME, SUPPLEMENT_FILENAME, ...OFFICIAL_BOOKS]);
async function readMobileAsset(files: Record<string, string>, name: string) {
  if (typeof files[name] === 'string') return files[name];
  const cached = builtinBooks.get(name);
  if (cached !== undefined) return cached;
  const text = await createMobileStorySourceLoader(undefined, files).readText(name);
  if (/^\s*(?:<!doctype html|<html[\s>])/i.test(text)) throw new Error('内置文稿不可读');
  if (cacheableBooks.has(name)) builtinBooks.set(name, text);
  return text;
}

const DEFAULT_STATUS: StoryOverrideStatus = {
  active: false,
  mode: 'builtin',
  folderPath: null,
  overriddenFiles: [],
  hasSupplementRule: false,
  updatedAt: null,
  health: {
    ok: true,
    missingAnchors: [],
    truncationWarnings: []
  }
};

async function buildAndroidStatus(files = getAndroidStoryOverrideFiles()): Promise<StoryOverrideStatus> {
  const entries = Object.entries(files).map(([name, content]) => ({
    name,
    bytes: new TextEncoder().encode(content).byteLength,
    mtime: new Date().toISOString()
  }));
  const missingAnchors: StoryOverrideStatus['health']['missingAnchors'] = [];
  const legacy = isLegacyManual(files[MANUAL] ?? '');
  let paths: readonly string[] = [MANUAL, PEOPLE, SUPPLEMENT_FILENAME];
  if (legacy) {
    if (MANIFEST in files) missingAnchors.push({ file: MANIFEST, target: '旧版整本不能搭配分册清单' });
  } else {
    try {
      paths = manifestBookPaths(parseStoryManifest(await readMobileAsset(files, MANIFEST)));
    } catch (error) {
      missingAnchors.push({ file: MANIFEST, target: error instanceof Error ? error.message : '装载清单不可读' });
    }
  }
  for (const name of Object.keys(files)) {
    if (!isImportableFile(name) || (isEditableBook(name) && name !== SUPPLEMENT_FILENAME && !paths.includes(name))) {
      missingAnchors.push({ file: name, target: '当前剧本未装载此文件' });
    }
  }
  const required: Record<string, string[]> = legacy ? { [MANUAL]: ['fixed-intro', 'cg'] } : MOBILE_ANCHORS;
  const editableBooks = paths.filter((name) => name !== SUPPLEMENT_FILENAME);
  await Promise.all([...paths, WORLDBOOK_FILENAME].map(async (file) => {
    try {
      const text = await readMobileAsset(files, file);
      if ((file !== SUPPLEMENT_FILENAME && !text.trim()) || /^\s*(?:<!doctype html|<html[\s>])/i.test(text)) {
        throw new Error('文稿不可读');
      }
      if (file === WORLDBOOK_FILENAME) {
        const data = JSON.parse(text.replace(/^\uFEFF/u, ''));
        if (data?.version !== 1 || !Array.isArray(data.entries)) {
          missingAnchors.push({ file, target: '世界书格式错误' });
        }
      }
      for (const target of required[file] ?? []) {
        const section = clientSections(text).find((s) => s.anchor === target);
        const needsQuote = ['fixed-intro', 'gate-opening', 'he-again', 'banquet-pe-epilogue'].includes(target);
        if (!section || (needsQuote && !/^>[^\S\r\n]*\S/m.test(text.slice(section.start, section.end)))) {
          missingAnchors.push({ file, target });
        }
      }
    } catch {
      missingAnchors.push({ file, target: '文稿缺失或不可读' });
    }
  }));
  for (const file of Object.keys(required)) {
    if (!paths.includes(file)) missingAnchors.push({ file, target: '缺少必需分册' });
  }
  return {
    active: entries.length > 0,
    mode: entries.length > 0 ? 'files' : 'builtin',
    folderPath: null,
    editableBooks,
    overriddenFiles: entries,
    hasSupplementRule: Boolean(files[SUPPLEMENT_FILENAME]?.trim()),
    updatedAt: entries.length > 0 ? new Date().toISOString() : null,
    health: {
      ok: missingAnchors.length === 0,
      missingAnchors,
      truncationWarnings: []
    }
  };
}

function checkHealth(status: StoryOverrideStatus) {
  if (!status.health.ok) {
    const issue = status.health.missingAnchors[0];
    throw new Error(issue ? '文稿检查失败：' + issue.file + ' · ' + issue.target : '文稿检查失败');
  }
}

async function commitMobileFiles(files: Record<string, string>, previous = getAndroidStoryOverrideFiles()) {
  const status = await buildAndroidStatus(files);
  checkHealth(status);
  if (JSON.stringify(previous) !== JSON.stringify(getAndroidStoryOverrideFiles())) {
    throw new Error('文稿已变化，请刷新后重试');
  }
  setAndroidStoryOverrideFiles(files);
  return status;
}

export async function fetchStoryOverrideStatus(): Promise<StoryOverrideStatus> {
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride) {
    return desktop.storyOverride.getStatus();
  }
  if (isAndroidNativeHostReady()) {
    return buildAndroidStatus();
  }
  try {
    const res = await fetch('/_local-engine/story-override/status');
    if (res.ok) return (await res.json()) as StoryOverrideStatus;
  } catch {
    // ignore in pure mock mode
  }
  return DEFAULT_STATUS;
}

export async function exportDesktopStarterFolder(): Promise<{
  canceled: boolean;
  exported?: string[];
  status?: StoryOverrideStatus;
}> {
  const desktop = getDesktopBridge();
  if (!desktop?.storyOverride?.exportStarter) {
    return { canceled: true };
  }
  return desktop.storyOverride.exportStarter();
}

export async function openDesktopStoryFolder(): Promise<{ ok: boolean; message?: string }> {
  const desktop = getDesktopBridge();
  if (!desktop?.storyOverride?.openFolder) {
    return { ok: false, message: '仅桌面客户端支持直接打开本地文件夹' };
  }
  return desktop.storyOverride.openFolder();
}

export async function pickDesktopStoryFolder(): Promise<{
  canceled: boolean;
  status?: StoryOverrideStatus;
}> {
  const desktop = getDesktopBridge();
  if (!desktop?.storyOverride) {
    return { canceled: true };
  }
  return desktop.storyOverride.pickFolder();
}

export async function applyStoryOverrideFolder(folderPath: string): Promise<StoryOverrideStatus> {
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride) {
    return desktop.storyOverride.setFolder(folderPath);
  }
  const res = await fetch('/_local-engine/story-override/set-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folderPath })
  });
  const body = (await res.json()) as {
    ok?: boolean;
    status?: StoryOverrideStatus;
    message?: string;
  };
  if (!res.ok || !body.ok || !body.status) {
    throw new Error(body.message || '挂载文稿目录失败');
  }
  return body.status;
}

export interface WriterImportItem {
  file: File;
  candidates: string[];
  target: string;
}

function importTargets(file: File, books: readonly string[]): string[] {
  const relative = (file.webkitRelativePath || file.name).replace(/\\/g, '/').normalize('NFC');
  const parts = relative.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return [];
  if (parts.length > 1) {
    // A directory picker prefixes the selected root. A single book directory
    // (e.g. 详本) may also be picked directly.
    const path = isImportableFile(relative) ? relative : parts.slice(1).join('/');
    return isImportableFile(path) ? [path] : [];
  }
  if (isImportableFile(relative)) return [relative];
  if (relative === '装载.json') return [MANIFEST];
  // SAF / browser downloads have flat names. Round-trip our own named exports.
  const exported = relative.replace(/^(常驻|详本|简本|后日谈)_/, '$1/');
  if (isEditableBook(exported)) return [exported];
  return [...new Set([...books, ...OFFICIAL_BOOKS])].filter(
    (book) => isEditableBook(book) && book.endsWith('/' + relative)
  );
}

export function planWriterImport(files: File[], books: readonly string[]): WriterImportItem[] {
  return files.map((file) => {
    const candidates = importTargets(file, books);
    return { file, candidates, target: candidates.length === 1 ? candidates[0] : '' };
  });
}

export function summarizeWriterImport(items: WriterImportItem[]) {
  const rejected = items.filter((item) => !item.candidates.length);
  const accepted = items.filter((item) => item.candidates.includes(item.target));
  const pending = items.length - rejected.length - accepted.length;
  const seen = new Set<string>();
  const conflicts = new Set<string>();
  for (const { target } of accepted) {
    const name = target.toLowerCase();
    if (seen.has(name)) conflicts.add(target);
    seen.add(name);
  }
  const ready = accepted.length > 0 && !pending && !conflicts.size;
  return { accepted, rejected, conflicts: [...conflicts], pending, ready };
}

export async function importWriterSelection(items: WriterImportItem[]) {
  const { accepted, ready } = summarizeWriterImport(items);
  if (!ready) throw new Error('未选择有效文稿或目标册冲突，原设置未变。');
  const files: Record<string, string> = {};
  for (const { file, target } of accepted) files[target] = await file.text();
  const status = await applyStoryOverrideFiles(files);
  const received = status.overriddenFiles.filter(({ name }) => Object.hasOwn(files, name));
  return { status, count: received.length };
}

export async function applyStoryOverrideFiles(
  input: Record<string, string>
): Promise<StoryOverrideStatus> {
  const files = normalizeImportFiles(input);
  const desktop = getDesktopBridge();
  const status = desktop?.storyOverride
    ? await desktop.storyOverride.setFiles(files)
    : isAndroidNativeHostReady()
      ? await commitMobileFiles({ ...getAndroidStoryOverrideFiles(), ...files })
      : await applyWebFiles(files);
  checkHealth(status);
  const accepted = new Set(status.overriddenFiles.map(({ name }) => name));
  if (!status.active || Object.keys(files).some((name) => !accepted.has(name))) {
    throw new Error('文稿未全部生效，请核对已接收的文件和目录');
  }
  return status;
}

async function applyWebFiles(files: Record<string, string>) {
  const res = await fetch('/_local-engine/story-override/set-files', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files })
  });
  const body = (await res.json()) as {
    ok?: boolean;
    status?: StoryOverrideStatus;
    message?: string;
  };
  if (!res.ok || !body.ok || !body.status) {
    throw new Error(body.message || '导入文稿失败');
  }
  return body.status;
}

export async function readSupplementRuleText(): Promise<string> {
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.readSupplement) {
    const res = await desktop.storyOverride.readSupplement();
    return res.text ?? '';
  }
  if (isAndroidNativeHostReady()) {
    const overridden = getAndroidStoryOverrideFiles()[SUPPLEMENT_FILENAME];
    if (typeof overridden === 'string') return overridden;
    try {
      const res = await fetch(`./xueluo-story/${encodeURIComponent(SUPPLEMENT_FILENAME)}`);
      if (res.ok) return await res.text();
    } catch {
      // ignore if not staged
    }
    return '';
  }
  try {
    const res = await fetch('/_local-engine/story-override/supplement');
    if (res.ok) {
      const body = (await res.json()) as { text?: string };
      return body.text ?? '';
    }
  } catch {
    // ignore in mock mode
  }
  return '';
}

export async function saveSupplementRuleText(text: string): Promise<StoryOverrideStatus> {
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.saveSupplement) {
    return desktop.storyOverride.saveSupplement(text);
  }
  if (isAndroidNativeHostReady()) {
    const next = { ...getAndroidStoryOverrideFiles() };
    if (text.trim().length === 0) {
      delete next[SUPPLEMENT_FILENAME];
    } else {
      next[SUPPLEMENT_FILENAME] = text;
    }
    return commitMobileFiles(next);
  }
  const res = await fetch('/_local-engine/story-override/supplement', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text })
  });
  const body = (await res.json()) as {
    ok?: boolean;
    status?: StoryOverrideStatus;
    message?: string;
  };
  if (!res.ok || !body.ok || !body.status) {
    throw new Error(body.message || '保存补充规则失败');
  }
  return body.status;
}

export async function exportEditableStoryFile(
  fileName: string
): Promise<{ saved: boolean; message?: string }> {
  if (fileName === WORLDBOOK_FILENAME) return exportWorldbookFile();
  assertEditableBook(fileName);

  let content: string;
  if (fileName === SUPPLEMENT_FILENAME) {
    content = await readSupplementRuleText();
  } else if (isAndroidNativeHostReady()) {
    content = await readAndroidBookText(fileName);
  } else {
    // Preview serves the app shell for unknown static paths. Read the active
    // manuscript through the same private writer endpoint as the editor.
    const res = await fetch('/_local-engine/story-override/section', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'export', fileName })
    });
    const body = (await res.json()) as { ok?: boolean; content?: string; message?: string };
    if (!res.ok || !body.ok || typeof body.content !== 'string') {
      throw new Error(body.message || `未能导出文稿：${fileName}`);
    }
    content = body.content;
  }
  if (/^\s*(?:<!doctype html|<html[\s>])/i.test(content)) {
    throw new Error(`未能读取文稿：${fileName}，请检查客户端资源`);
  }
  return exportTextFile({
    title: `导出 ${fileName}`,
    defaultName: fileName.replace('/', '_'),
    mimeType: 'text/markdown;charset=utf-8',
    content,
    filters: [{ name: 'Markdown 文稿', extensions: ['md', 'txt'] }]
  });
}

export async function reloadStoryOverrideNow(): Promise<StoryOverrideStatus> {
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride) {
    return desktop.storyOverride.reload();
  }
  if (isAndroidNativeHostReady()) {
    return commitMobileFiles(getAndroidStoryOverrideFiles());
  }
  const res = await fetch('/_local-engine/story-override/reload', { method: 'POST' });
  const body = (await res.json()) as {
    ok?: boolean;
    status?: StoryOverrideStatus;
    message?: string;
  };
  if (!res.ok || !body.ok || !body.status) {
    throw new Error(body.message || '重载文稿失败');
  }
  return body.status;
}

export async function clearStoryOverrideNow(): Promise<StoryOverrideStatus> {
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride) {
    return desktop.storyOverride.clear();
  }
  if (isAndroidNativeHostReady()) {
    setAndroidStoryOverrideFiles({});
    return buildAndroidStatus();
  }
  const res = await fetch('/_local-engine/story-override/clear', { method: 'POST' });
  const body = (await res.json()) as {
    ok?: boolean;
    status?: StoryOverrideStatus;
    message?: string;
  };
  if (!res.ok || !body.ok || !body.status) {
    throw new Error(body.message || '恢复官方原稿失败');
  }
  return body.status;
}

export function subscribeStoryOverrideChanged(
  cb: (payload: { reason: string; filename: string | null; status: StoryOverrideStatus }) => void
): () => void {
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.onChanged) {
    return desktop.storyOverride.onChanged(cb);
  }
  return () => undefined;
}

export interface StageSectionTarget {
  id: string;
  label: string;
  hint: string;
  file: string;
  target: string;
}

export const WRITER_STAGE_TARGETS: readonly StageSectionTarget[] = [
  {
    id: 'stage_gate',
    label: '永定门外 · 入城查验',
    hint: '仅在永定门场景生效',
    file: '详本/10.md',
    target: '第四段 临到城门'
  },
  {
    id: 'stage_first_sleep',
    label: '初夜安眠 · 旧忆回笼',
    hint: '仅在首次入睡醒来时生效',
    file: '详本/10.md',
    target: '5.3 首次真正睡眠（记忆恢复）'
  },
  {
    id: 'stage_pox_day11',
    label: '二月十一 · 痘神庙初遇',
    hint: '仅在二月十一痘神庙那一眼生效',
    file: '详本/11.md',
    target: '5.3a 二月十一 那一眼'
  },
  {
    id: 'stage_pianpian_start',
    label: '林翩翩 · 1649年初始心境与语气',
    hint: '林翩翩出场时的基础神态与语调',
    file: '01_人物.md',
    target: '一 1649年的起点'
  },
  {
    id: 'stage_pianpian_r41',
    label: '林翩翩 · 行动前谈同行（二月十二）',
    hint: '仅在十五行动前劝她同行时生效',
    file: '01_人物.md',
    target: 'ref-r41'
  },
  {
    id: 'stage_old_lin',
    label: '火德观 · 老林头人设与台词',
    hint: '仅在火德观或提到老林头时生效',
    file: '01_人物.md',
    target: 'lin'
  },
  {
    id: 'stage_day15',
    label: '二月十五 · 十五夜宴与入府',
    hint: '仅在十五夜宴与梳妆时生效',
    file: '详本/15.md',
    target: '5.8 十五夜宴'
  },
  {
    id: 'stage_pianpian_r42',
    label: '林翩翩 · 偏院日常（行动后、未起病）',
    hint: '仅在迁入偏院后、多铎未起病时生效',
    file: '01_人物.md',
    target: 'ref-r42'
  },
  {
    id: 'stage_wall_sachet',
    label: '偏院外墙 · 墙缝传话与香囊',
    hint: '仅在偏院外墙隔墙互动时生效',
    file: '详本/16.md',
    target: '知道院门后，怎样和她说上话'
  },
  {
    id: 'stage_pianpian_r43',
    label: '林翩翩 · 多铎起病后心境',
    hint: '仅在多铎起病、尚未收紧时生效',
    file: '01_人物.md',
    target: 'ref-r43'
  },
  {
    id: 'stage_pianpian_r44',
    label: '林翩翩 · 府中收紧与危机期',
    hint: '仅在加查/提讯/堵墙缝后生效',
    file: '01_人物.md',
    target: 'ref-r44'
  },
  {
    id: 'stage_departure',
    label: '离府出城 · 渡口与后续安顿',
    hint: '仅在离府出城与渡口时生效',
    file: '常驻/6_离京与结局.md',
    target: '5.10 离城与后续安顿'
  },
  {
    id: 'stage_reconcile',
    label: '林翩翩 · 结局和解余话',
    hint: '仅在结局和解阶段生效',
    file: '01_人物.md',
    target: 'ref-reconcile'
  }
];

export interface LoadedSectionData {
  file: string;
  target: string;
  title: string;
  headingLine: string;
  body: string;
  directorNote: string;
}

const DIRECTOR_NOTE_START = '<!-- 导演纸条:开始 -->';
const DIRECTOR_NOTE_END = '<!-- 导演纸条:结束 -->';

function clientSections(text: string) {
  const sections: Array<{
    title: string;
    depth: number;
    anchor?: string;
    start: number;
    end: number;
  }> = [];
  const open: typeof sections = [];
  let offset = 0;
  let anchor: string | undefined;
  let anchorStart: number | undefined;
  for (const row of text.split('\n')) {
    const heading = /^(#{1,6}) +(.+?)\r?$/.exec(row);
    const marker = /^<a id="([^"]+)"><\/a>\s*$/.exec(row);
    if (marker) {
      anchor = marker[1];
      anchorStart ??= offset;
    } else if (heading) {
      const depth = heading[1].length;
      while (open.length && open[open.length - 1].depth >= depth) {
        open.pop()!.end = anchorStart ?? offset;
      }
      const sec = { title: heading[2], depth, anchor, start: offset, end: text.length };
      anchor = undefined;
      anchorStart = undefined;
      sections.push(sec);
      open.push(sec);
    } else if (row.trim()) {
      anchor = undefined;
      anchorStart = undefined;
    }
    offset += row.length + 1;
  }
  return sections;
}

function locateClientSection(text: string, target: string) {
  const found = clientSections(text).find((s) => s.title === target || s.anchor === target);
  if (!found) return null;
  const headingEnd = text.indexOf('\n', found.start);
  const bodyStart = headingEnd === -1 ? text.length : headingEnd + 1;
  return {
    ...found,
    headingLine: text.slice(found.start, headingEnd === -1 ? text.length : headingEnd),
    bodyStart,
    body: text.slice(bodyStart, found.end)
  };
}

function extractClientDirectorNote(body: string): string {
  const s = body.indexOf(DIRECTOR_NOTE_START);
  const e = body.indexOf(DIRECTOR_NOTE_END);
  if (s === -1 || e === -1 || e < s) return '';
  return body
    .slice(s + DIRECTOR_NOTE_START.length, e)
    .replace(/^\s*【本环节导演提示】\s*/u, '')
    .trim();
}

function injectClientDirectorNote(body: string, noteText: string): string {
  let cleaned = body;
  const s = cleaned.indexOf(DIRECTOR_NOTE_START);
  const e = cleaned.indexOf(DIRECTOR_NOTE_END);
  if (s !== -1 && e !== -1 && e > s) {
    cleaned = cleaned.slice(0, s) + cleaned.slice(e + DIRECTOR_NOTE_END.length).replace(/^\r?\n\r?\n?/, '');
  }
  const cleanNote = noteText.trim();
  if (!cleanNote) return cleaned;
  return `${DIRECTOR_NOTE_START}\n【本环节导演提示】${cleanNote}\n${DIRECTOR_NOTE_END}\n\n${cleaned.replace(/^\r?\n/, '')}`;
}

function assertEditableBook(fileName: string) {
  if (!isEditableBook(fileName)) throw new Error('仅可读写已允许的剧本文稿');
}

async function readAndroidBookText(fileName: string, files = getAndroidStoryOverrideFiles()): Promise<string> {
  if (fileName.includes('/')) {
    if (isLegacyManual(files[MANUAL] ?? '')) throw new Error('旧版整本没有独立分册');
    const manifest = parseStoryManifest(await readMobileAsset(files, MANIFEST));
    if (!manifestBookPaths(manifest).includes(fileName)) throw new Error('该分册不在当前装载清单内');
  }
  return readMobileAsset(files, fileName);
}

export async function readEditableSection(
  fileName: string,
  target: string
): Promise<LoadedSectionData> {
  assertEditableBook(fileName);
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.readSection) {
    return desktop.storyOverride.readSection(fileName, target);
  }
  if (isAndroidNativeHostReady()) {
    const full = await readAndroidBookText(fileName);
    const loc = locateClientSection(full, target);
    if (!loc) throw new Error(`未找到章节：${target}`);
    return {
      file: fileName,
      target,
      title: loc.title,
      headingLine: loc.headingLine,
      body: loc.body.replace(/\s+$/, ''),
      directorNote: extractClientDirectorNote(loc.body)
    };
  }
  const res = await fetch('/_local-engine/story-override/section', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'read', fileName, target })
  });
  const body = (await res.json()) as { ok?: boolean; data?: LoadedSectionData; message?: string };
  if (!res.ok || !body.ok || !body.data) {
    throw new Error(body.message || '读取章节失败');
  }
  return body.data;
}

async function updateMobileSection(fileName: string, target: string, replace: (body: string) => string) {
  const previous = getAndroidStoryOverrideFiles();
  const full = await readAndroidBookText(fileName, previous);
  const loc = locateClientSection(full, target);
  if (!loc) throw new Error('未找到章节：' + target);
  const prefix = full.slice(0, loc.bodyStart);
  const body = replace(loc.body);
  const separator = body && !prefix.endsWith('\n') ? '\n' : '';
  const updated = prefix + separator + body + full.slice(loc.end);
  return commitMobileFiles({ ...previous, [fileName]: updated }, previous);
}

export async function saveEditableSection(
  fileName: string,
  target: string,
  newBody: string
): Promise<StoryOverrideStatus> {
  assertEditableBook(fileName);
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.saveSection) {
    return desktop.storyOverride.saveSection(fileName, target, newBody);
  }
  if (isAndroidNativeHostReady()) {
    return updateMobileSection(fileName, target, () => newBody.replace(/\s+$/, '') + '\n\n');
  }
  const res = await fetch('/_local-engine/story-override/section', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'save', fileName, target, newBody })
  });
  const body = (await res.json()) as { ok?: boolean; status?: StoryOverrideStatus; message?: string };
  if (!res.ok || !body.ok || !body.status) {
    throw new Error(body.message || '保存章节失败');
  }
  return body.status;
}

export async function saveStageDirectorNote(
  fileName: string,
  target: string,
  noteText: string
): Promise<StoryOverrideStatus> {
  assertEditableBook(fileName);
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.saveDirectorNote) {
    return desktop.storyOverride.saveDirectorNote(fileName, target, noteText);
  }
  if (isAndroidNativeHostReady()) {
    return updateMobileSection(fileName, target, (body) => injectClientDirectorNote(body, noteText));
  }
  const res = await fetch('/_local-engine/story-override/section', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'director_note', fileName, target, noteText })
  });
  const body = (await res.json()) as { ok?: boolean; status?: StoryOverrideStatus; message?: string };
  if (!res.ok || !body.ok || !body.status) {
    throw new Error(body.message || '保存导演纸条失败');
  }
  return body.status;
}

export async function listEditableChapters(
  fileName: string
): Promise<EditableChapterItem[]> {
  assertEditableBook(fileName);
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.listChapters) {
    return desktop.storyOverride.listChapters(fileName);
  }
  if (isAndroidNativeHostReady()) {
    const full = await readAndroidBookText(fileName);
    const minDepth = fileName.includes('/') ? 1 : 2;
    return clientSections(full)
      .filter(({ depth }) => depth >= minDepth && depth <= 3)
      .map(({ title, anchor, depth, start, end }) => {
        const headingEnd = full.indexOf('\n', start);
        return {
          file: fileName,
          target: anchor || title,
          title,
          depth,
          chars: headingEnd < 0 ? 0 : full.slice(headingEnd + 1, end).trim().length
        };
      });
  }
  try {
    const res = await fetch('/_local-engine/story-override/section', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'list', fileName })
    });
    const body = (await res.json()) as { ok?: boolean; chapters?: EditableChapterItem[] };
    return res.ok && body.ok && Array.isArray(body.chapters) ? body.chapters : [];
  } catch {
    return [];
  }
}

export async function readWorldbook(): Promise<WorldbookDocument> {
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.readWorldbook) {
    return desktop.storyOverride.readWorldbook();
  }
  if (isAndroidNativeHostReady()) {
    try {
      const raw = await createMobileStorySourceLoader().readText(WORLDBOOK_FILENAME);
      const parsed = JSON.parse(raw) as WorldbookDocument;
      if (parsed?.version === 1 && Array.isArray(parsed.entries)) return parsed;
    } catch {
      // An unreadable file must not fall through to a different edition.
    }
    return { version: 1, entries: [] };
  }
  try {
    const res = await fetch('/_local-engine/story-override/worldbook');
    if (res.ok) {
      const body = (await res.json()) as { ok?: boolean; doc?: WorldbookDocument };
      if (body.ok && body.doc) return body.doc;
    }
  } catch {
    // ignore
  }
  return { version: 1, entries: [] };
}

export async function saveWorldbook(doc: WorldbookDocument): Promise<StoryOverrideStatus> {
  const clean: WorldbookDocument = {
    version: 1,
    entries: doc.entries.map((e, i) => ({
      id: e.id?.trim() || `wb_${Date.now()}_${i}`,
      title: e.title.trim() || `词条 ${i + 1}`,
      enabled: Boolean(e.enabled),
      keywords: e.keywords.map((k) => k.trim()).filter(Boolean),
      ...(e.source_ref?.trim() ? { source_ref: e.source_ref.trim() } : {}),
      content: e.content.trim()
    }))
  };
  const desktop = getDesktopBridge();
  if (desktop?.storyOverride?.saveWorldbook) {
    return desktop.storyOverride.saveWorldbook(clean);
  }
  if (isAndroidNativeHostReady()) {
    const overrides = { ...getAndroidStoryOverrideFiles() };
    overrides[WORLDBOOK_FILENAME] = JSON.stringify(clean, null, 2) + '\n';
    return commitMobileFiles(overrides);
  }
  const res = await fetch('/_local-engine/story-override/worldbook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ doc: clean })
  });
  const body = (await res.json()) as { ok?: boolean; status?: StoryOverrideStatus; message?: string };
  if (!res.ok || !body.ok || !body.status) {
    throw new Error(body.message || '保存原文世界书失败');
  }
  return body.status;
}

export async function exportWorldbookFile(): Promise<{ saved: boolean; message?: string }> {
  const doc = await readWorldbook();
  return exportTextFile({
    title: '导出原文世界书 (04_原文世界书.json)',
    defaultName: WORLDBOOK_FILENAME,
    content: JSON.stringify(doc, null, 2) + '\n',
    mimeType: 'application/json;charset=utf-8'
  });
}

export async function fetchLastTurnSourceTrace(campaignId: string): Promise<TurnSourceTrace | null> {
  try {
    const desktop = getDesktopBridge();
    if (desktop) {
      const res = await desktop.rpc('getLastTurnTrace', [campaignId]);
      return res.ok ? ((res.data as TurnSourceTrace | null) ?? null) : null;
    }
    if (isAndroidNativeHostReady()) {
      const rt = await getOrCreateAndroidEngineRuntime();
      const fn = rt.getLastTurnTrace;
      if (typeof fn !== 'function') return null;
      return ((await fn(campaignId)) as TurnSourceTrace | null) ?? null;
    }
    const res = await fetch('/_local-engine/rpc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'getLastTurnTrace', args: [campaignId] })
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { ok?: boolean; data?: TurnSourceTrace | null };
    return body.ok ? (body.data ?? null) : null;
  } catch {
    return null;
  }
}
