import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const errors = [];
const warnings = [];

const REQUIRED_FILES = [
  '00_开团与主持手册.md',
  '01_人物.md',
  '02_原作文本.md',
  '03_编剧补充规则.md',
  '04_原文世界书.json',
  'CG/01.png',
  'CG/02.png',
  'CG/03.png',
  'CG/04.png',
  'CG/05.png',
  'CG/06.png',
  'CG/07.png'
];

const MODULAR_TARGETS = {
  '00_开团与主持手册.md': ['fixed-intro', 'schedule'],
  '常驻/1_主持与判定.md': ['npc-evidence', '2.2 一颗骰子，两种结果', '0.3 车卡'],
  '常驻/2_世界与人物.md': ['4.1 方知宥'],
  '常驻/3_城内外.md': ['temple-night', '水关与城门人情'],
  '常驻/4_春杏捎话.md': ['gate-visits', 'theatre-14'],
  '常驻/5_王府.md': ['palace-house', 'palace-visit', 'palace-prince', 'palace-chase', 'meeting-plan'],
  '常驻/6_离京与结局.md': ['banquet-departure', '6.2 人物意愿与外部可行性', 'endings'],
  '常驻/7_存档与插图.md': ['cg', 'log'],
  '详本/10.md': ['gate-opening', '第一段 队伍里', '第三段 偷听教学', 'gate-wine', 'first-sleep'],
  '详本/11.md': ['face-eleven', '5.3a 二月十一 那一眼'],
  '详本/12.md': ['fan-12', '十二日下午遇见顾福'],
  '详本/14.md': ['ritual', 'theatre-show', '火德观与二月十三或十四的法事'],
  '详本/赴宴前.md': ['banquet-wine-kitchen', 'palace-days'],
  '详本/15.md': ['banquet-15', 'banquet-player', 'dance-15', 'banquet-gaze', 'banquet-wine-aftermath', 'banquet-exit', 'banquet-ice'],
  '详本/离席以后.md': ['banquet-after'],
  '后日谈/二周目.md': ['he-again'],
  '后日谈/PE.md': ['pe-yangzhou', 'banquet-pe-epilogue'],
  '索引/按事件查阅.md': ['by-event']
};

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function indexSections(text) {
  const sections = [];
  const open = [];
  let line = 0;
  let offset = 0;
  let anchor;
  for (const row of text.split('\n')) {
    line += 1;
    const heading = /^(#{1,6}) +(.+?)\r?$/.exec(row);
    const marker = /^<a id="([^"]+)"><\/a>\s*$/.exec(row);
    const anchoredLabel = anchor ? /^\*\*(.+?)\*\*(?:\s|$)/u.exec(row) : null;
    const title = heading?.[2] ?? anchoredLabel?.[1];
    if (marker) {
      anchor = marker[1];
    } else if (title) {
      const depth = heading ? heading[1].length : Math.min(6, (open.at(-1)?.depth ?? 0) + 1);
      while (open.length && open[open.length - 1].depth >= depth) {
        open.pop().end = offset;
      }
      const section = { title, depth, line, anchor, start: offset, end: text.length };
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

const isModular = fs.existsSync(path.join(root, '索引/装载.json'));
const manifestFiles = [];
const allRequired = [...REQUIRED_FILES];

if (isModular) {
  allRequired.push('索引/装载.json', '索引/按事件查阅.md');
  try {
    const m = JSON.parse(fs.readFileSync(path.join(root, '索引/装载.json'), 'utf8').replace(/^\uFEFF/u, ''));
    const extra = new Set([
      ...(m.resident ?? []),
      ...Object.values(m.stages ?? {}).flat(),
      ...Object.values(m.endings ?? {}).flat(),
      ...(m.on_demand ?? [])
    ]);
    for (const rel of extra) {
      if (!allRequired.includes(rel)) allRequired.push(rel);
    }
  } catch (err) {
    errors.push(`索引/装载.json 解析失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

for (const rel of allRequired) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    errors.push(`缺少必需文件: ${rel}`);
    continue;
  }
  const bytes = fs.readFileSync(full);
  if (bytes.length === 0) {
    errors.push(`文件不能为空: ${rel}`);
    continue;
  }
  if (rel.endsWith('.png') && (bytes.length < 8 || Buffer.compare(bytes.subarray(0, 8), PNG_SIG) !== 0)) {
    errors.push(`PNG 文件头损坏: ${rel}`);
  }
  manifestFiles.push({
    path: rel,
    size: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex')
  });
}

function checkBook(rel, requiredTargets) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return;
  const text = fs.readFileSync(full, 'utf8').replace(/^\uFEFF/u, '');
  const sections = indexSections(text);
  for (const target of requiredTargets) {
    const hit = sections.find((s) => s.anchor === target || s.title === target);
    if (!hit) {
      errors.push(`${rel} 缺少运行锚点或标题: ${target}`);
      continue;
    }
    if (target === 'fixed-intro') {
      const body = text.slice(hit.start, hit.end);
      if (!body.split(/\r?\n/).some((row) => row.startsWith('>'))) {
        errors.push(`${rel} 的 fixed-intro 缺少 '>' 固定导语引用行`);
      }
    }
  }
}

if (isModular) {
  for (const [rel, targets] of Object.entries(MODULAR_TARGETS)) {
    checkBook(rel, targets);
  }
} else {
  checkBook('00_开团与主持手册.md', [
    'fixed-intro', 'gate-opening', '第一段 队伍里', '第三段 偷听教学',
    '2.2 一颗骰子，两种结果', '0.3 车卡', '4.1 方知宥', '6.2 人物意愿与外部可行性',
    'temple-night', 'fan-12', 'theatre-14', 'banquet-15', 'dance-15', 'cg'
  ]);
}

checkBook('01_人物.md', [
  'reflection', 'ref-r0', 'ref-r05', 'ref-r1', 'ref-r2', 'ref-r3',
  'ref-r4', 'ref-r41', 'ref-r42', 'ref-r6', 'ref-r7',
  'ref-continuity', 'ref-vitality', 'ref-reconcile', '三、气口：在哪里把这一轮交给玩家'
]);

const supPath = path.join(root, '03_编剧补充规则.md');
if (fs.existsSync(supPath)) {
  const supText = fs.readFileSync(supPath, 'utf8');
  const validStages = new Set([
    'W01_FIRST_NIGHT', 'W02_POX_TEMPLE_DAY11', 'W03_POX_TEMPLE_DAY12_TALK',
    'W04_HUODE_OLD_LIN', 'W05_CITY_SHOP_INVESTIGATION', 'W06_DAY15_BANQUET',
    'W07_COURTYARD_DAILY', 'W08_COURTYARD_WALL_SACHET', 'W09_INQUIRY_TIGHTENED',
    'W10_DEPARTURE_FERRY_FATE', 'W11_RECONCILIATION'
  ]);
  for (const m of supText.matchAll(/^##[ \t]+\[stage:([A-Z0-9_]+)\]/gmu)) {
    if (!validStages.has(m[1])) {
      errors.push(`03_编剧补充规则.md 出现未知阶段 ID: [stage:${m[1]}]`);
    }
  }
  if (supText.length > 16000) {
    warnings.push(`03_编剧补充规则.md 总长 ${supText.length} 字符（建议控制在 16,000 字符内）`);
  }
}

const wbPath = path.join(root, '04_原文世界书.json');
if (fs.existsSync(wbPath)) {
  try {
    const doc = JSON.parse(fs.readFileSync(wbPath, 'utf8').replace(/^\uFEFF/u, ''));
    if (!doc || typeof doc !== 'object' || doc.version !== 1 || !Array.isArray(doc.entries)) {
      errors.push('04_原文世界书.json 顶层必须为 { "version": 1, "entries": [...] }');
    } else {
      const seenIds = new Set();
      const junkTail = /([。！？…—”」』])\s*(?:[\]］]|[\\/`<>$+@!&:~^(){}|,;0-9A-Za-z"'])+$/u;
      const uiNoise = /(?:\[\s*存档\s*\]|\[\s*读档\s*\]|\[\s*快进\s*\]|Ctrl\s*跳过)/u;
      for (const [idx, entry] of doc.entries.entries()) {
        const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
        const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
        const content = typeof entry?.content === 'string' ? entry.content.trim() : '';
        if (!id) errors.push(`04_原文世界书.json entries[${idx}] 缺少非空 id`);
        else if (seenIds.has(id)) errors.push(`04_原文世界书.json 存在重复 id: ${id}`);
        else seenIds.add(id);
        if (!title) errors.push(`04_原文世界书.json [${id || idx}] 缺少非空 title`);
        if (typeof entry.enabled !== 'boolean') errors.push(`04_原文世界书.json [${id || idx}] enabled 必须为布尔值`);
        if (!Array.isArray(entry.keywords)) errors.push(`04_原文世界书.json [${id || idx}] keywords 必须为字符串数组`);
        if (!content) {
          errors.push(`04_原文世界书.json [${id || idx}] content 不能为空`);
          continue;
        }
        if (uiNoise.test(content)) errors.push(`04_原文世界书.json [${id || idx}] 含疑似菜单/UI解包噪声`);
        for (const [lno, line] of content.split(/\r?\n/).entries()) {
          if (junkTail.test(line)) errors.push(`04_原文世界书.json [${id || idx}] 第 ${lno + 1} 行末尾含疑似解包残留字符: ${line.slice(-18)}`);
        }
      }
    }
  } catch (err) {
    errors.push(`04_原文世界书.json 解析失败: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const outDir = process.env.SCRIPT_MANIFEST_OUT_DIR;
if (outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const manifestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(manifestFiles.map((f) => [f.path, f.size, f.sha256])))
    .digest('hex');
  fs.writeFileSync(
    path.join(outDir, 'script-manifest.json'),
    JSON.stringify({ generated_at: new Date().toISOString(), modular: isModular, files: manifestFiles, manifest_sha256: manifestHash }, null, 2) + '\n',
    'utf8'
  );
}

for (const w of warnings) console.warn(`[WARN] ${w}`);
if (errors.length) {
  console.error('剧本静态校验未通过：');
  for (const e of errors) console.error(` - ${e}`);
  process.exit(1);
}
console.log(`剧本静态校验通过（${manifestFiles.length} 个文件齐全，模式：${isModular ? 'v27 模块化' : '单卷'}，锚点与世界书均合规）。`);
