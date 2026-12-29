// Standalone Windows bridge for clients that predate the built-in updater.
// Keep beta and public inputs, outputs and temporary files entirely separate.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { delta, digest } from '../update-delta.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const versionPattern = /^\d+\.\d+\.\d+(?:\.\d+)?$/;
const maxSize = 1024 * 1024 * 1024;
const literalFlag = 0x80000000;
function checkedBytes(name, sha, beta, ext) {
  const size = fs.statSync(name).size;
  if (size < 8 || size > maxSize || path.extname(name).toLowerCase() !== ext) throw Error('Unexpected input type or size');
  const bytes = fs.readFileSync(name);
  if (digest(bytes) !== sha) throw Error('Input hash mismatch: ' + path.basename(name));
  const preset = ext === '.exe' ? 'runtime-preset.bin' : 'runtime-preset.dat';
  if (bytes.includes(Buffer.from(preset)) !== beta || bytes.includes(Buffer.from('builtin-model.local.json'))) {
    throw Error('Mixed distribution channels');
  }
  return bytes;
}

// XLD1 has the same block boundaries for a given target regardless of the base.
// Share changed bytes between recipes. A high bit on an offset selects the
// embedded pool instead of the old file. The online .xld format stays unchanged.
function makeRecipe(base, target, pool) {
  const patch = delta(base, target);
  if (patch.readUInt32LE(0) !== 0x31444c58 || patch.readUInt32LE(4) !== target.length) throw Error('Invalid delta');
  const pairs = [];
  let total = 0;
  for (let i = 8; i < patch.length;) {
    let offset = patch.readUInt32LE(i);
    const size = patch.readUInt32LE(i + 4);
    i += 8;
    if (offset === 0xffffffff) {
      const literal = patch.subarray(i, i + size);
      i += size;
      const hash = digest(literal);
      if (!pool.offsets.has(hash)) {
        pool.offsets.set(hash, pool.length);
        pool.parts.push(Buffer.from(literal));
        pool.length += size;
      }
      offset = literalFlag + pool.offsets.get(hash);
    }
    if (pairs.length && pairs.at(-1)[0] + pairs.at(-1)[1] === offset) pairs.at(-1)[1] += size;
    else pairs.push([offset, size]);
    total += size;
  }
  if (total !== target.length || pool.length > maxSize) throw Error('Invalid recipe length');
  const result = Buffer.alloc(pairs.length * 8);
  pairs.forEach(([offset, size], i) => {
    result.writeUInt32LE(offset, 8 * i);
    result.writeUInt32LE(size, 8 * i + 4);
  });
  return result;
}

export function buildBridge({ beta, version, inputs, output }) {
  if (typeof beta !== 'boolean' || !versionPattern.test(version) || !inputs.length || fs.existsSync(output)) {
    throw Error('Provide a channel, inputs, target version and unused output path');
  }
  const pool = {length: 0, offsets: new Map(), parts: []};
  const index = [], recipes = [], seen = new Set(), targets = new Map();
  let position = 0;
  for (const {source, sha, from, target, targetSha} of inputs) {
    const ext = path.extname(target).toLowerCase();
    const filename = path.basename(target);
    if (!['.exe', '.apk'].includes(ext) || !versionPattern.test(from) || from === version ||
        !filename.includes(version) || /[\x00-\x1f]/.test(filename) || seen.has(sha)) throw Error('Invalid mapping');
    seen.add(sha);
    const prev = checkedBytes(source, sha, beta, ext);
    if (!targets.has(ext)) targets.set(ext, { target, targetSha, bytes: checkedBytes(target, targetSha, beta, ext) });
    const next = targets.get(ext);
    if (next.target !== target || next.targetSha !== targetSha) throw Error('Inconsistent target');
    const recipe = makeRecipe(prev, next.bytes, pool);
    index.push([prev.length, sha, from, filename, next.bytes.length, targetSha, position, recipe.length].join('\t'));
    recipes.push(recipe);
    position += recipe.length;
  }
  const data = Buffer.concat([...recipes, ...pool.parts]);
  const table = Buffer.from(index.join('\n'));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'snow-offline-'));
  try {
    fs.writeFileSync(path.join(temp, 'index'), table);
    fs.writeFileSync(path.join(temp, 'data'), data);
    fs.writeFileSync(path.join(temp, 'Release.cs'), [
      '[assembly:System.Reflection.AssemblyVersion("' + version + '")]',
      '[assembly:System.Reflection.AssemblyTitle("雪落无声 · 离线升级")]',
      'static class Release {',
      ' public const string Version = "' + version + '";',
      ' public const string Channel = "' + (beta ? '内测版' : '公开版') + '";',
      ' public const int Pool = ' + position + ';',
      ' public const string IndexHash = "' + digest(table) + '";',
      ' public const string DataHash = "' + digest(data) + '";',
      '}'
    ].join('\n'));
    const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    execFileSync(csc, [
      '/nologo', '/target:winexe', '/optimize+', '/platform:x64', '/codepage:65001',
      '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
      '/resource:index,index', '/resource:data,data', '/out:Update.exe',
      '/win32icon:' + path.resolve(here, '../../frontend/electron/icon.ico'),
      'Release.cs', path.join(here, 'Patch.cs')
    ], {cwd: temp, windowsHide: true, stdio: 'inherit'});
    fs.mkdirSync(path.dirname(output), {recursive:true});
    fs.copyFileSync(path.join(temp, 'Update.exe'), output, fs.constants.COPYFILE_EXCL);
    return {count: index.length, bytes: fs.statSync(output).size, sha256: digest(fs.readFileSync(output))};
  } finally {
    fs.rmSync(temp, {recursive:true, force:true});
  }
}
