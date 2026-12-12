import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyRecallModel } from '../../scripts/prepare-recall-model.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const model = join(here, '../../.local-data/semantic');
const runtime = join(here, '../node_modules/onnxruntime-web/dist');
const marker = 'recall-ready.json';
const signature = { format: 1, model: 'bge-small-zh-v1.5-int8', dimensions: 512 };
const files = [
  [model, 'model.onnx'], [model, 'vocab.txt'], [model, 'LICENSE.txt'],
  [runtime, 'ort.wasm.bundle.min.mjs'], [runtime, 'ort-wasm-simd-threaded.wasm'],
  [here, 'bge.mjs'], [here, 'tokenizer.mjs'], [here, 'worker-node.mjs'],
  [here, 'worker-web.mjs'], [here, 'LICENSE-onnxruntime.txt']
];
const mobileName = name => name.replace(/\.mjs$/, '.js');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function readExisting(path) {
  try {
    if (!(await lstat(path)).isFile()) throw new Error('Expected a regular file: ' + path);
    return await readFile(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function publish(path, bytes) {
  const tmp = path + '.' + randomUUID() + '.part';
  try {
    await writeFile(tmp, bytes, { flag: 'wx' });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

// Builds are offline. Missing optional assets leave literal recall available.
export async function stageRecall(destination, { mobile = false } = {}) {
  if (!isAbsolute(destination)) throw new Error('Expected an absolute recall directory');
  const available = await verifyRecallModel(model);
  await mkdir(destination, { recursive: true });
  if (!(await lstat(destination)).isDirectory()) throw new Error('Invalid recall destination');
  const readyPath = join(destination, marker);
  const old = JSON.parse(await readExisting(readyPath));
  if (old && (old.format !== signature.format || old.model !== signature.model || !old.files)) {
    throw new Error('Unknown recall manifest at ' + readyPath);
  }

  // Never accept paths from a manifest. Only our fixed asset names and the
  // exact bytes we published on the last build are eligible for clean-up.
  const assets = available ? files.filter(([, name]) => !mobile || name !== 'worker-node.mjs') : [];
  const targets = assets.map(([, name]) => mobile ? mobileName(name) : name);
  const known = new Set(files.flatMap(([, name]) => [name, mobileName(name)]));
  const obsolete = [];
  for (const name of known) {
    const contents = await readExisting(join(destination, name));
    if (!contents) continue;
    if (old?.files[name] !== hash(contents)) {
      if (!available && !old) continue;
      throw new Error('Unmanaged or modified recall file: ' + name);
    }
    if (!targets.includes(name)) obsolete.push(name);
  }
  if (old) await unlink(readyPath);
  for (const name of obsolete) await unlink(join(destination, name));
  if (!available) return false;

  // Some WebViews serve .mjs with an opaque MIME type. Only rewrite the
  // relative ESM imports in our own source; the ORT bundle stays byte-exact.
  const hashes = {};
  for (const [i, [directory, name]] of assets.entries()) {
    let data = await readFile(join(directory, name));
    if (mobile && directory === here && name.endsWith('.mjs')) {
      data = Buffer.from(data.toString('utf8').replace(/from '(\.\/[\w.-]+)\.mjs'/g, "from '$1.js'"));
    }
    await publish(join(destination, targets[i]), data);
    hashes[targets[i]] = hash(data);
  }
  await publish(readyPath, JSON.stringify({ ...signature, files: hashes }));
  return true;
}
