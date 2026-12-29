import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { delta, digest } from '../../scripts/update-delta.mjs';
import {
  XLD1_LITERAL_OFFSET,
  XLD1_MAGIC,
  applyXld1DeltaInWorker,
  applyXld1DeltaSync
} from '../server/deltaPatcher.mjs';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xueluo-delta-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function makeDeterministicPayload(size, seed) {
  const buf = Buffer.alloc(size);
  let x = seed >>> 0;
  for (let i = 0; i < size; i += 1) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    buf[i] = (x >>> 24) & 0xff;
  }
  buf[0] = 0x4d; // 'M'
  buf[1] = 0x5a; // 'Z'
  return buf;
}

function pair(a, b) {
  const buf = Buffer.alloc(8);
  buf.writeUInt32LE(a, 0);
  buf.writeUInt32LE(b, 4);
  return buf;
}

describe('XLD1 deltaPatcher compatibility and boundary checks', () => {
  it('reconstructs real Codex update-delta.mjs patches accurately in sync and worker modes without modifying base', async () => {
    const tmp = makeTempDir();
    const baseBytes = makeDeterministicPayload(200_000, 12345);
    // Create a next binary that reuses most blocks while inserting & editing content in the middle
    const nextBytes = Buffer.concat([
      baseBytes.subarray(0, 65_000),
      Buffer.from('INSERTED-UPDATED-CHUNK-DATA-0.9.9.4', 'utf8'),
      baseBytes.subarray(65_000, 150_000),
      makeDeterministicPayload(22_000, 99999),
      baseBytes.subarray(160_000)
    ]);
    nextBytes[0] = 0x4d;
    nextBytes[1] = 0x5a;

    const patchBytes = delta(baseBytes, nextBytes);
    expect(patchBytes.length).toBeLessThan(nextBytes.length);

    const basePath = path.join(tmp, 'old.exe');
    const patchPath = path.join(tmp, 'update.xld');
    const syncOutPath = path.join(tmp, 'rebuilt-sync.exe');
    const workerOutPath = path.join(tmp, 'rebuilt-worker.exe');
    fs.writeFileSync(basePath, baseBytes);
    fs.writeFileSync(patchPath, patchBytes);

    const baseSha = digest(baseBytes);
    const patchSha = digest(patchBytes);
    const nextSha = digest(nextBytes);

    const syncRes = applyXld1DeltaSync({
      basePath,
      patchPath,
      outputPath: syncOutPath,
      expectedBaseSha256: baseSha,
      expectedPatchSize: patchBytes.length,
      expectedPatchSha256: patchSha,
      expectedTargetSize: nextBytes.length,
      expectedTargetSha256: nextSha
    });
    expect(syncRes).toEqual({ size: nextBytes.length, sha256: nextSha });
    expect(fs.readFileSync(syncOutPath).equals(nextBytes)).toBe(true);
    expect(digest(fs.readFileSync(basePath))).toBe(baseSha);

    const progressUpdates = [];
    const workerRes = await applyXld1DeltaInWorker({
      basePath,
      patchPath,
      outputPath: workerOutPath,
      expectedBaseSha256: baseSha,
      expectedPatchSize: patchBytes.length,
      expectedPatchSha256: patchSha,
      expectedTargetSize: nextBytes.length,
      expectedTargetSha256: nextSha,
      onProgress: (p) => progressUpdates.push(p)
    });
    expect(workerRes).toEqual({ size: nextBytes.length, sha256: nextSha });
    expect(fs.readFileSync(workerOutPath).equals(nextBytes)).toBe(true);
    expect(progressUpdates.length).toBeGreaterThan(0);
    expect(progressUpdates.at(-1).percent).toBe(100);
    expect(digest(fs.readFileSync(basePath))).toBe(baseSha);
  });

  it('rejects every malformed XLD1 header, range overrun, length mismatch, in-place write, and bad hash', () => {
    const tmp = makeTempDir();
    const baseBytes = Buffer.from('MZ0123456789ABCDEF');
    const basePath = path.join(tmp, 'base.exe');
    fs.writeFileSync(basePath, baseBytes);
    const baseSha = digest(baseBytes);

    const validNext = Buffer.from('MZ0123456789XXXXXX');
    const validNextSha = digest(validNext);

    // 1. Refuse in-place modification
    const dummyPatchPath = path.join(tmp, 'dummy.xld');
    fs.writeFileSync(dummyPatchPath, delta(baseBytes, validNext));
    expect(() =>
      applyXld1DeltaSync({
        basePath,
        patchPath: dummyPatchPath,
        outputPath: basePath,
        expectedBaseSha256: baseSha,
        expectedTargetSize: validNext.length,
        expectedTargetSha256: validNextSha
      })
    ).toThrow('禁止原地修改');

    const cases = [
      {
        name: 'wrong base sha256',
        patch: delta(baseBytes, validNext),
        opts: { expectedBaseSha256: '0'.repeat(64) },
        err: '基线不匹配'
      },
      {
        name: 'bad magic',
        patch: Buffer.concat([pair(0xdeadbeef, validNext.length), pair(0, validNext.length)]),
        err: 'XLD1'
      },
      {
        name: 'header target size mismatch',
        patch: Buffer.concat([pair(XLD1_MAGIC, validNext.length + 1), pair(0, validNext.length)]),
        err: '目标长度'
      },
      {
        name: 'truncated record header',
        patch: Buffer.concat([pair(XLD1_MAGIC, validNext.length), Buffer.from([1, 2, 3])]),
        err: '截断'
      },
      {
        name: 'zero-length record',
        patch: Buffer.concat([pair(XLD1_MAGIC, validNext.length), pair(0, 0)]),
        err: '空长度'
      },
      {
        name: 'base offset out of bounds',
        patch: Buffer.concat([
          pair(XLD1_MAGIC, validNext.length),
          pair(baseBytes.length - 2, validNext.length)
        ]),
        err: '越界'
      },
      {
        name: 'literal overrun past patch EOF',
        patch: Buffer.concat([
          pair(XLD1_MAGIC, validNext.length),
          pair(XLD1_LITERAL_OFFSET, validNext.length),
          Buffer.from('MZshort')
        ]),
        err: '越界'
      },
      {
        name: 'output overflow beyond target length',
        patch: Buffer.concat([
          pair(XLD1_MAGIC, validNext.length),
          pair(0, baseBytes.length),
          pair(0, 4)
        ]),
        err: '超出'
      },
      {
        name: 'output underflow shorter than target length',
        patch: Buffer.concat([pair(XLD1_MAGIC, validNext.length), pair(0, 4)]),
        err: '总长度不足'
      },
      {
        name: 'trailing garbage bytes after target length',
        patch: Buffer.concat([delta(baseBytes, validNext), Buffer.from([0xaa])]),
        err: '截断'
      },
      {
        name: 'reconstructed sha256 mismatch',
        patch: Buffer.concat([pair(XLD1_MAGIC, baseBytes.length), pair(0, baseBytes.length)]),
        err: 'SHA-256'
      },
      {
        name: 'missing MZ header',
        patch: Buffer.concat([
          pair(XLD1_MAGIC, 4),
          pair(XLD1_LITERAL_OFFSET, 4),
          Buffer.from('NOPE')
        ]),
        opts: {
          expectedTargetSize: 4,
          expectedTargetSha256: createHash('sha256').update('NOPE').digest('hex')
        },
        err: '可执行文件'
      }
    ];

    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i];
      const pPath = path.join(tmp, `bad-${i}.xld`);
      const oPath = path.join(tmp, `out-${i}.exe`);
      fs.writeFileSync(pPath, c.patch);
      expect(
        () =>
          applyXld1DeltaSync({
            basePath,
            patchPath: pPath,
            outputPath: oPath,
            expectedBaseSha256: baseSha,
            expectedTargetSize: validNext.length,
            expectedTargetSha256: validNextSha,
            ...(c.opts || {})
          }),
        `Case failed: ${c.name}`
      ).toThrow(c.err);
      expect(fs.existsSync(oPath), `Temp output not cleaned up for ${c.name}`).toBe(false);
    }
  });
});
