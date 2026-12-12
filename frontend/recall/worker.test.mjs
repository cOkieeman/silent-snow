import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { expect, it, vi } from 'vitest';
import { verifyRecallModel } from '../../scripts/prepare-recall-model.mjs';
import { createRecallClient } from './client.mjs';
import { stageRecall } from './stage.mjs';
import { createTokenizer } from './tokenizer.mjs';

it('separates concurrent requests, ignores cancelled replies and releases the idle worker', async () => {
  vi.useFakeTimers();
  const worker = { postMessage: vi.fn(), terminate: vi.fn() };
  const spawn = vi.fn(() => worker);
  const client = createRecallClient(spawn);
  try {
    expect(spawn).not.toHaveBeenCalled();
    const cancel = new AbortController();
    const first = client.encode(['甲'], cancel.signal);
    const second = client.encode(['乙']);
    cancel.abort();
    await expect(first).rejects.toThrow(/cancelled/);
    worker.onmessage({ data: { id: 1, vectors: ['甲'] } });
    worker.onmessage({ data: { id: 2, vectors: ['乙'] } });
    expect(await second).toEqual(['乙']);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  } finally { client.close(); vi.useRealTimers(); }
});

it('backs off when a local asset fails and can retry after the cooldown', async () => {
  vi.useFakeTimers();
  const spawn = vi.fn(() => ({ postMessage: vi.fn(), terminate: vi.fn() }));
  const client = createRecallClient(spawn);
  try {
    const attempt = client.encode(['春']);
    spawn.mock.results[0].value.onerror();
    await expect(attempt).rejects.toThrow(/unavailable/);
    await expect(client.encode(['夏'])).rejects.toThrow(/unavailable/);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    const retry = client.encode(['秋']);
    expect(spawn).toHaveBeenCalledTimes(2);
    client.close();
    await expect(retry).rejects.toThrow(/unavailable/);
    expect(vi.getTimerCount()).toBe(0);
  } finally { client.close(); vi.useRealTimers(); }
});

it('keeps case, splits Chinese punctuation and treats an unresolved WordPiece as a whole unknown word', () => {
  const vocab = ['[PAD]', ...Array.from({ length: 99 }, (_, i) => '[unused' + (i + 1) + ']'),
    '[UNK]', '[CLS]', '[SEP]', '[MASK]', '折', '纸', '燕', '。', 'abc', '##de'];
  const tokenize = createTokenizer(vocab.join('\r\n'));
  expect(tokenize('折纸燕。abcde abcdef ABC [MASK]')).toEqual([101, 104, 105, 106, 107, 108, 109, 100, 100, 103, 102]);
  expect(tokenize('纸'.repeat(520))).toEqual([101, ...Array(510).fill(105), 102]);
});

// Opt in by preparing the real model. A clean checkout never downloads it.
it.runIf(await verifyRecallModel())('stages local workers and produces normalized, batch-independent CLS vectors', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xueluo-recall-test-'));
  const client = createRecallClient(() => new Worker(join(dir, 'worker-node.mjs'), { execArgv: [] }));
  try {
    expect(await stageRecall(dir)).toBe(true);
    const tokenize = createTokenizer(await readFile(join(dir, 'vocab.txt'), 'utf8'));
    // Reference IDs from the case-sensitive Hugging Face BertWordPieceTokenizer.
    const cue = '还记得咱们之前一起折的那个东西吗？';
    expect(tokenize(cue)).toEqual([101, 6820, 6381, 2533, 1493, 812, 722, 1184, 671, 6629, 2835,
      4638, 6929, 702, 691, 6205, 1408, 8043, 102]);
    const [query] = await client.encode([cue]);
    const vectors = await client.encode(['两人在石桥边一起折了一只纸燕，左翅写着缺月。', '你借了一盏灯。',
      '练字。', '晨起。', '听戏。', '出门。', '风'.repeat(90), cue]);
    for (const v of vectors) {
      expect(v.length).toBe(512);
      expect(Math.hypot(...v)).toBeCloseTo(1, 5);
    }
    expect(vectors[7]).toEqual(query);
    const similarity = v => query.reduce((sum, q, i) => sum + q * v[i], 0);
    expect(similarity(vectors[0])).toBeGreaterThan(similarity(vectors[1]));
    client.close();
    await writeFile(join(dir, 'unrelated.txt'), 'keep');
    expect(await stageRecall(dir, { mobile: true })).toBe(true);
    const names = await readdir(dir);
    expect(names).toContain('worker-web.js');
    expect(names.some(n => n.endsWith('.mjs') || n.startsWith('worker-node'))).toBe(false);
    expect(await readFile(join(dir, 'worker-web.js'), 'utf8')).toContain("from './bge.js'");
    expect(await readFile(join(dir, 'bge.js'), 'utf8')).toContain("from './ort.wasm.bundle.min.js'");
    expect(await readFile(join(dir, 'unrelated.txt'), 'utf8')).toBe('keep');
    await writeFile(join(dir, 'worker-web.js'), 'modified');
    await expect(stageRecall(dir)).rejects.toThrow(/modified recall file/);
    expect(await readFile(join(dir, 'worker-web.js'), 'utf8')).toBe('modified');
  } finally {
    client.close();
    for (const name of await readdir(dir)) await unlink(join(dir, name));
    await rmdir(dir);
  }
}, 20_000);
