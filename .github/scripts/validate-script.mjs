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

const manifestFiles = [];
for (const rel of REQUIRED_FILES) {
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
  const text = fs.readFileSync(full, 'utf8');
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

checkBook('00_开团与主持手册.md', [
  'fixed-intro',
  'gate-opening',
  '第一段 队伍里',
  '第三段 偷听教学',
  '2.2 一颗骰子，两种结果',
  '0.3 车卡',
  '4.1 方知宥',
  '6.2 人物意愿与外部可行性',
  'temple-night',
  'fan-12',
  'theatre-14',
  'banquet-15',
  'dance-15',
  'cg'
]);

checkBook('01_人物.md', [
  'reflection',
  'ref-r0',
  'ref-r05',
  'ref-r1',
  'ref-r2',
  'ref-r3',
  'ref-r4',
  'ref-r41',
  'ref-r42',
  'ref-r6',
  'ref-r7',
  'ref-continuity',
  'ref-vitality',
  'ref-reconcile',
  '三、气口：在哪里把这一轮交给玩家'
]);

const supPath = path.join(root, '03_编剧补充规则.md');
if (fs.existsSync(supPath)) {
  const supText = fs.readFileSync(supPath, 'utf8');
  const validStages = new Set([
    'W01_FIRST_NIGHT',
    'W02_POX_TEMPLE_DAY11',
    'W03_POX_TEMPLE_DAY12_TALK',
    'W04_HUODE_OLD_LIN',
    'W05_CITY_SHOP_INVESTIGATION',
    'W06_DAY15_BANQUET',
    'W07_COURTYARD_DAILY',
    'W08_COURTYARD_WALL_SACHET',
    'W09_INQUIRY_TIGHTENED',
    'W10_DEPARTURE_FERRY_FATE',
    'W11_RECONCILIATION'
  ]);
  for (const m of supText.matchAll(/^##[ \t]+\[stage:([A-Z0-9_]+)\]/gmu)) {
    if (!validStages.has(m[1])) {
      errors.push(`03_编剧补充规则.md 出现未知阶段 ID: [stage:${m[1]}]`);
    }
  }
  if (supText.length > 16000) {
    warnings.push(`03_编剧补充规则.md 总长 ${supText.length} 字符（建议按 [stage:W01..W11] 拆段控制在 16,000 字符内）`);
  }
}

const wbPath = path.join(root, '04_原文世界书.json');
if (fs.existsSync(wbPath)) {
  try {
    const doc = JSON.parse(fs.readFileSync(wbPath, 'utf8'));
    if (!doc || typeof doc !== 'object' || doc.version !== 1 || !Array.isArray(doc.entries)) {
      errors.push('04_原文世界书.json 顶层必须为 { "version": 1, "entries": [...] }');
    } else {
      const seenIds = new Set();
      const junkTail = /([。！？…—”」』])\s*(?:[\]］]|[\\/`<>$+@!&:~^(){}|,;0-9A-Za-z"'])+$/u;
      const tradLeak = /[萬與專業叢東絲兩嚴喪個豐臨為舉麼義烏樂喬習鄉書買亂爭虧雲亞產親億僅從倉儀們價眾優會傳傷偽體餘傭偵側僑備債傾濃濟濫瀕濤濕濱瀉濺濾瀏彌彎彈強歸當錄總戀恆恥悅惡惱愛態憐憑憊憲憶懇應懷懲懸懶懺懼戲戰撲執擴掃揚換揮損搖搶撐撫擬攏攔攙攜攝攢攤敘敗敵數斂斃曆曉暫暢條來楊極構樣標樓樞樹橋機橫檢檔櫃欄權歐歎欽歲歷殘殞殺毀畢氣漢湯溝溫準滅滾滿漁漲漸潔潛澤濁燒營燦燭爛爺牆牽犧狀猶狹獨獄獵獻現瑣環璽電畫異療癒發盤睜瞇瞞矚磚礙確碼禮禦離種稱積穩穀窮窺窯競筆節範築簡籌簽籠類糧糞糾紅約級紀純綱納縱紛紙紋紡紐線練組紳細織終絆結絞絡給統經綁繪繼績緒維網綴緊編緣緩緯緬縣縫縮繞繳羅罷罰罵翹聯聲聰職聽肅脅脈腦腳脫臉臘興舊艦艱艷藝蘇葉蓋蓮蔭藥蘆蘋蘭處虛號蟲蝕螞蟻術衛衝補裡裏裝製複褲視觀覺覽計訊討訓記講訝許設試詩話該詳認語誤說請諸課調誰論諦謀謝證識譯議護譽讀變讓豈貞負財貢貧貨販貪貫責貯貴費貼賀資賈賊賑賓賞賠賢賣賤賦質賬賭賴賺購賽贊贏趕趙趨跡躍軌軍軒軟載輕較輔輩輪輯輸轉轟辭辯農這進遠違連週適選遺還邊邏鄰鄭鄧醫醬釀釋針釣鈴銀鋪鎖錯錦錫錢鎮鏡鐘鐵鑑長閃閉開閏閒悶閘鬧閨聞閣閥閱閻闡闢陽陰陣階際陸險隨隱隻雙雜雞難霧靜韓韻響頁頂頃項順須預頑頓頗領頭頰頸頻顆題額顏願顛顧顯風飛飯飲飾飽養館馬駐駕驗驚髮鬆鬥鬱魯鮮鳥鳴鳳鴻鵝鷹麗麥麵點黨齊齒齡龍龜門過見迴盪廢間曠單邁問嗎淺幾時煙兒實學國]/u;
      const uiNoise = /關閉對話方塊|载入此存盘|是否初始化所有设定|解锁条件：阅读/u;
      for (const [idx, entry] of doc.entries.entries()) {
        if (!entry || typeof entry !== 'object') {
          errors.push(`04_原文世界书.json entries[${idx}] 不是有效对象`);
          continue;
        }
        const id = typeof entry.id === 'string' ? entry.id.trim() : '';
        const title = typeof entry.title === 'string' ? entry.title.trim() : '';
        const content = typeof entry.content === 'string' ? entry.content.trim() : '';
        if (!id) errors.push(`04_原文世界书.json entries[${idx}] 缺少非空 id`);
        else if (seenIds.has(id)) errors.push(`04_原文世界书.json 存在重复 id: ${id}`);
        else seenIds.add(id);
        if (!title) errors.push(`04_原文世界书.json [${id || idx}] 缺少非空 title`);
        if (typeof entry.enabled !== 'boolean') errors.push(`04_原文世界书.json [${id || idx}] enabled 必须为布尔值`);
        if (!Array.isArray(entry.keywords)) errors.push(`04_原文世界书.json [${id || idx}] keywords 必须为字符串数组`);
        else if (entry.enabled !== false && entry.keywords.filter((k) => typeof k === 'string' && k.trim()).length === 0) {
          warnings.push(`04_原文世界书.json [${id || idx}] 已启用但无有效关键词 keywords`);
        }
        if (!content) {
          errors.push(`04_原文世界书.json [${id || idx}] content 不能为空`);
          continue;
        }
        if (uiNoise.test(content)) {
          errors.push(`04_原文世界书.json [${id || idx}] 含疑似菜单/UI解包噪声`);
        }
        for (const [lno, line] of content.split(/\r?\n/).entries()) {
          if (junkTail.test(line)) {
            errors.push(`04_原文世界书.json [${id || idx}] 第 ${lno + 1} 行末尾含疑似解包残留字符: ${line.slice(-18)}`);
          }
          if (id.startsWith('wb_') && tradLeak.test(line)) {
            errors.push(`04_原文世界书.json [${id || idx}] 第 ${lno + 1} 行含疑似繁体字，请核对是否为繁体重复句: ${line.slice(0, 28)}`);
          }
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
    .update(JSON.stringify(manifestFiles.slice(0, 12).map((f) => [f.path, f.size, f.sha256])))
    .digest('hex');
  fs.writeFileSync(
    path.join(outDir, 'script-manifest.json'),
    JSON.stringify({ generated_at: new Date().toISOString(), files: manifestFiles, manifest_sha256: manifestHash }, null, 2) + '\n',
    'utf8'
  );
}

for (const w of warnings) {
  console.warn(`[WARN] ${w}`);
}
if (errors.length) {
  console.error('剧本静态校验未通过：');
  for (const e of errors) console.error(` - ${e}`);
  process.exit(1);
}
console.log(`剧本静态校验通过（${manifestFiles.length} 个必需文件齐全，锚点与世界书均合规）。`);
