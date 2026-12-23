import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OFFICIAL_STORY_VERSION } from '../frontend/server/storyOverrideLoader.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'frontend', 'public', 'media', 'v0.1');

const SPRITE_SOURCE_DIR = 'H:\\soda\\02-角色与世界观\\哀鸿\\原始素材\\美术资源\\03_立绘\\角色03_967x2160_15张';
const BG_SOURCE_DIR = 'H:\\soda\\02-角色与世界观\\哀鸿\\原始素材\\美术资源\\01_背景';
const CG_SOURCE_DIR = path.join(repoRoot, `哀鸿·雪落无声_${OFFICIAL_STORY_VERSION}`, 'CG');

fs.mkdirSync(outDir, { recursive: true });

const SPRITE_SPECS = [
  { id: 'char_pianpian_exp_01', file: '40通常.png', label: '通常', s02Whitelisted: true },
  { id: 'char_pianpian_exp_02', file: '41媚笑.png', label: '媚笑', s02Whitelisted: false },
  { id: 'char_pianpian_exp_03', file: '42惊愕.png', label: '惊愕', s02Whitelisted: true },
  { id: 'char_pianpian_exp_04', file: '43娇羞.png', label: '娇羞', s02Whitelisted: false },
  { id: 'char_pianpian_exp_05', file: '44斜瞟.png', label: '斜瞟', s02Whitelisted: false },
  { id: 'char_pianpian_exp_06', file: '45疲惫.png', label: '疲惫', s02Whitelisted: true },
  { id: 'char_pianpian_exp_07', file: '46莞尔一笑.png', label: '莞尔一笑', s02Whitelisted: true },
  { id: 'char_pianpian_exp_08', file: '47苦笑.png', label: '苦笑', s02Whitelisted: true },
  { id: 'char_pianpian_exp_09', file: '48微笑.png', label: '微笑', s02Whitelisted: true },
  { id: 'char_pianpian_exp_10', file: '49担忧.png', label: '担忧', s02Whitelisted: true },
  { id: 'char_pianpian_exp_11', file: '50无奈.png', label: '无奈', s02Whitelisted: true },
  { id: 'char_pianpian_exp_12', file: '51讥笑.png', label: '讥笑', s02Whitelisted: false },
  { id: 'char_pianpian_exp_13', file: '52笑出眼角泪花.png', label: '笑出眼角泪花', s02Whitelisted: false },
  { id: 'char_pianpian_exp_14', file: '委屈.png', label: '委屈', s02Whitelisted: true },
  { id: 'char_pianpian_exp_15', file: '自嘲.png', label: '自嘲', s02Whitelisted: true }
];

const BG_SPECS = [
  {
    id: 'bg_yongding_gate_dusk',
    file: '城门前.png',
    width: 1920,
    height: 1080,
    focalX: 0.5,
    focalY: 0.45,
    sceneNote: '永定门外（临时背景）'
  },
  {
    id: 'bg_courtyard_interior_quiet',
    file: '四艺堂小间冷清.png',
    width: 1920,
    height: 1080,
    focalX: 0.5,
    focalY: 0.48,
    sceneNote: '偏院室内（临时背景）'
  },
  {
    id: 'bg_courtyard_outer_wall',
    file: '方院.png',
    width: 1920,
    height: 1080,
    focalX: 0.5,
    focalY: 0.5,
    sceneNote: '偏院外廊（临时背景）'
  }
];

const CG_SPECS = [
  { id: 'cg_01', file: '01.png', width: 1344, height: 896, orientation: 'landscape' },
  { id: 'cg_02', file: '02.png', width: 928, height: 1232, orientation: 'portrait' },
  { id: 'cg_03', file: '03.png', width: 928, height: 1232, orientation: 'portrait' },
  { id: 'cg_04', file: '04.png', width: 1344, height: 896, orientation: 'landscape' },
  { id: 'cg_05', file: '05.png', width: 1344, height: 896, orientation: 'landscape' },
  { id: 'cg_06', file: '06.png', width: 1024, height: 1536, orientation: 'portrait' },
  { id: 'cg_07', file: '07.png', width: 1536, height: 1024, orientation: 'landscape' },
  { id: 'cg_08', file: '08.png', width: 1344, height: 896, orientation: 'landscape' },
  { id: 'cg_09', file: '09.png', width: 928, height: 1232, orientation: 'portrait' },
  { id: 'cg_10', file: '10.png', width: 960, height: 1200, orientation: 'portrait' },
  { id: 'cg_11', file: '11.png', width: 1024, height: 1024, orientation: 'landscape' },
  { id: 'cg_12', file: '12.png', width: 1089, height: 1445, orientation: 'portrait' },
  { id: 'cg_13', file: '13.png', width: 1344, height: 896, orientation: 'landscape' },
  { id: 'cg_14', file: '14.png', width: 1344, height: 896, orientation: 'landscape' },
  { id: 'cg_15', file: '15.png', width: 960, height: 1200, orientation: 'portrait' }
];

// Keep maps, music and other entries that are staged by separate tools.
const manifestPath = path.join(outDir, 'manifest.demo.json');
const existing = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
const assets = { ...existing.assets };
let copiedCount = 0;

function stageFile(srcPath, assetId) {
  const destName = `${assetId}.png`;
  const destPath = path.join(outDir, destName);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Source asset missing: ${srcPath}`);
  }
  fs.copyFileSync(srcPath, destPath);
  copiedCount += 1;
  return `./media/v0.1/${destName}`;
}

for (const sp of SPRITE_SPECS) {
  const url = stageFile(path.join(SPRITE_SOURCE_DIR, sp.file), sp.id);
  assets[sp.id] = {
    asset_id: sp.id,
    kind: 'character_sprite',
    url,
    width: 967,
    height: 2160,
    orientation: 'portrait',
    focal_x: 0.5,
    focal_y: 0.16,
    expression_label: sp.label,
    s02_whitelisted: sp.s02Whitelisted,
    is_temporary_demo: true,
    version: 'demo-v0.1'
  };
}

for (const bg of BG_SPECS) {
  const url = stageFile(path.join(BG_SOURCE_DIR, bg.file), bg.id);
  assets[bg.id] = {
    asset_id: bg.id,
    kind: 'background',
    url,
    width: bg.width,
    height: bg.height,
    orientation: 'landscape',
    focal_x: bg.focalX,
    focal_y: bg.focalY,
    is_temporary_demo: true,
    version: 'demo-v0.1'
  };
}

for (const cg of CG_SPECS) {
  const url = stageFile(path.join(CG_SOURCE_DIR, cg.file), cg.id);
  assets[cg.id] = {
    asset_id: cg.id,
    kind: 'cg',
    url,
    width: cg.width,
    height: cg.height,
    orientation: cg.orientation,
    focal_x: 0.5,
    focal_y: 0.42,
    label_hidden: true,
    is_temporary_demo: false,
    version: 'v20.0'
  };
}

const manifest = {
  manifest_version: existing.manifest_version ?? '0.2.0',
  story_version: OFFICIAL_STORY_VERSION,
  note: 'Public technical asset manifest. Contains no private trigger conditions, GM notes, or source paths.',
  assets
};

fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
console.log(`Synced ${copiedCount} assets into ${outDir} and wrote manifest.demo.json`);
