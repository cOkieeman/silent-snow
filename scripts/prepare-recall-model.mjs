// Explicit preparation only. The game never imports this script or fetches weights.
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../.local-data/semantic/', import.meta.url));
const revision = '75c43b069aac4d136ba6bc1122f995fedcfd2781';
const base = `https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/${revision}`;
const files = [
  {
    name: 'model.onnx', url: `${base}/onnx/model_quantized.onnx`, size: 24010842,
    sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc',
  },
  {
    name: 'vocab.txt', url: `${base}/vocab.txt`, size: 109540,
    sha256: '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c',
  },
  {
    // The Xenova conversion has no LICENSE file. The base model card identifies
    // MIT: https://huggingface.co/BAAI/bge-small-zh-v1.5/tree/7999e1d3359715c523056ef9478215996d62a620
    // Keep the unmodified license of the upstream FlagEmbedding project.
    name: 'LICENSE.txt', size: 1065,
    url: 'https://raw.githubusercontent.com/FlagOpen/FlagEmbedding/c086741f5e117b7b8ce1745ea00b6c262f281a01/LICENSE',
    sha256: '587a673933425dbc36ec61268d3b954051b2d3ef3c9b322ede357976055ffdd5',
  },
];

async function verify(path, file) {
  const info = await lstat(path);
  if (!info.isFile() || info.size !== file.size) throw new Error(`${file.name} 文件类型或长度不符`);
  const digest = createHash('sha256').update(await readFile(path)).digest('hex');
  if (digest !== file.sha256) throw new Error(`${file.name} 的 SHA-256 不符`);
}

async function isPresent(path, file) {
  try {
    await verify(path, file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// Packaging can omit the optional model, but must never stage an altered one.
export async function verifyRecallModel(dir = directory) {
  for (const file of files) {
    if (!(await isPresent(join(dir, file.name), file))) return false;
  }
  return true;
}

async function download(path, file) {
  const response = await fetch(file.url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body || !response.url.startsWith('https://')) {
    throw new Error(`${file.name} 下载失败 (HTTP ${response.status})`);
  }
  async function* bounded() {
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.byteLength;
      if (total > file.size) throw new Error(`${file.name} 超过预期长度`);
      yield chunk;
    }
  }
  const temp = `${path}.${randomUUID()}.part`;
  try {
    await writeFile(temp, bounded(), { flag: 'wx' });
    await verify(temp, file);
    // Publish only verified bytes, without overwriting a concurrent install.
    await link(temp, path);
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--check')) {
    throw new Error('用法 node scripts/prepare-recall-model.mjs [--check]');
  }
  const check = args[0] === '--check';
  if (!check) await mkdir(directory, { recursive: true });
  for (const file of files) {
    const path = join(directory, file.name);
    if (!(await isPresent(path, file))) {
      if (check) throw new Error(`缺少 ${file.name}，请先执行 node scripts/prepare-recall-model.mjs`);
      await download(path, file);
    }
    console.log(`OK  ${file.name}  ${file.size} B  ${file.sha256}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
