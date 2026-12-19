import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseLoadManifest } from '../../packages/engine/src/retrieval/load-manifest.js';
import {
  OFFICIAL_BOOKS, isLegacyManual, manifestBookPaths, normalizeImportFiles, parseStoryManifest
} from '../../frontend/shared/storyBooks.mjs';

const read = (version, book) => readFileSync('哀鸿·雪落无声_v' + version + '/' + book, 'utf8');
const readLegacyManual = (book) => {
  try {
    return execFileSync('git', ['cat-file', 'blob', 'script-v26.5:' + book], {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true,
    });
  } catch {
    return '# 主持手册\n### 第一段 队伍里\n<a id="cg"></a>\n';
  }
};
const raw = read('27.0', '索引/装载.json').replace(/^\uFEFF/u, '');
const manual = '00_开团与主持手册.md';

it('uses the release catalog until workbench status arrives and identifies single-volume overrides', () => {
  const manifest = parseStoryManifest('\uFEFF' + raw);
  expect(manifest).toEqual(parseLoadManifest(raw));
  expect([...OFFICIAL_BOOKS].sort()).toEqual(
    manifestBookPaths(manifest).filter(p => !p.startsWith('03_')).sort());
  expect(isLegacyManual(readLegacyManual(manual))).toBe(true);
  expect(isLegacyManual(read('27.0', manual))).toBe(false);
});

it.each([
  ['ending', m => { delete m.endings.HE; }],
  ['empty stage', m => { m.stages['10/9'] = []; }],
  ['unknown date', m => { m.stages['10/10'] = m.stages['10/9']; delete m.stages['10/9']; }],
  ['misplaced volume', m => { m.stages['10/9'] = ['常驻/10.md']; }],
  ['repeated resident', m => { m.resident[4] = m.resident[3]; }],
  ['unknown check', m => { m.checks.试 = '15/15'; }],
  ['extra field', m => { m.extra = 1; }]
])('rejects the same invalid manifest as the engine (%s)', (_, change) => {
  const m = JSON.parse(raw);
  change(m);
  for (const parse of [parseStoryManifest, parseLoadManifest]) expect(() => parse(JSON.stringify(m))).toThrow();
});

it('preserves distinct volumes and refuses ambiguous, empty and private imports', () => {
  expect(normalizeImportFiles({ '详本\\15.md': '甲', '简本/15.md': '乙' }))
    .toEqual({ '详本/15.md': '甲', '简本/15.md': '乙' });
  for (const input of [{}, { '详本\\15.md': '甲', '详本/15.md': '乙' }, { '15.md': '甲' },
    { '02_原作文本.md': '占位' }, { '详本/02_原作文本.md': '占位' }]) {
    expect(() => normalizeImportFiles(input)).toThrow();
  }
});
