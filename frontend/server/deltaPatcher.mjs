import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { MAX_ASSET_BYTES } from '../shared/updateProtocol.mjs';

export const XLD1_MAGIC = 0x31444c58; // ASCII "XLD1" in little-endian
export const XLD1_LITERAL_OFFSET = 0xffffffff;
const CHUNK_SIZE = 262_144; // 256 KiB reusable buffer

function readExact(fd, buffer, offset, length, position) {
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, buffer, offset + done, length - done, position + done);
    if (n <= 0) {
      throw new Error('读取文件意外到达末尾');
    }
    done += n;
  }
}

function writeAll(fd, buffer, offset, length) {
  let done = 0;
  while (done < length) {
    const n = fs.writeSync(fd, buffer, offset + done, length - done);
    if (n <= 0) {
      throw new Error('写入重建文件失败');
    }
    done += n;
  }
}

function hashOpenFd(fd, fileSize, chunkBuf) {
  const hash = createHash('sha256');
  let pos = 0;
  while (pos < fileSize) {
    const toRead = Math.min(chunkBuf.length, fileSize - pos);
    readExact(fd, chunkBuf, 0, toRead, pos);
    hash.update(chunkBuf.subarray(0, toRead));
    pos += toRead;
  }
  return hash.digest('hex');
}

/**
 * Reconstructs a target binary from `basePath` + XLD1 `patchPath` into a NEW file `outputPath`.
 * Never modifies `basePath` in place. Enforces all header, range, total length, base SHA-256,
 * patch SHA-256, target SHA-256, and optional PE MZ header invariants.
 */
export function applyXld1DeltaSync({
  basePath,
  patchPath,
  outputPath,
  expectedBaseSha256,
  expectedPatchSize,
  expectedPatchSha256,
  expectedTargetSize,
  expectedTargetSha256,
  requireMzHeader = true,
  onProgress = null
}) {
  if (!basePath || !patchPath || !outputPath) {
    throw new Error('差分重建缺少文件路径');
  }
  const resolvedBase = path.resolve(basePath);
  const resolvedPatch = path.resolve(patchPath);
  const resolvedOut = path.resolve(outputPath);
  if (resolvedOut === resolvedBase || resolvedOut === resolvedPatch) {
    throw new Error('禁止原地修改旧程序或补丁文件');
  }
  if (
    !Number.isSafeInteger(expectedTargetSize) ||
    expectedTargetSize <= 0 ||
    expectedTargetSize > MAX_ASSET_BYTES
  ) {
    throw new Error('目标文件大小声明不合法');
  }

  let baseFd = null;
  let patchFd = null;
  let outFd = null;
  let succeeded = false;

  try {
    baseFd = fs.openSync(resolvedBase, 'r');
    const baseStat = fs.fstatSync(baseFd);
    if (!baseStat.isFile() || baseStat.size <= 0 || baseStat.size > MAX_ASSET_BYTES) {
      throw new Error('旧版便携程序体积异常');
    }
    const baseSize = baseStat.size;

    const chunkBuf = Buffer.allocUnsafe(CHUNK_SIZE);
    const actualBaseSha = hashOpenFd(baseFd, baseSize, chunkBuf);
    if (actualBaseSha !== expectedBaseSha256) {
      throw new Error('本地旧版程序哈希与差分基线不匹配');
    }

    patchFd = fs.openSync(resolvedPatch, 'r');
    const patchStat = fs.fstatSync(patchFd);
    if (!patchStat.isFile() || patchStat.size < 8 || patchStat.size > MAX_ASSET_BYTES) {
      throw new Error('差分补丁文件大小异常');
    }
    const patchSize = patchStat.size;
    if (expectedPatchSize !== undefined && patchSize !== expectedPatchSize) {
      throw new Error('差分补丁大小与清单不一致');
    }
    if (expectedPatchSha256) {
      const actualPatchSha = hashOpenFd(patchFd, patchSize, chunkBuf);
      if (actualPatchSha !== expectedPatchSha256) {
        throw new Error('差分补丁 SHA-256 校验失败');
      }
    }

    const header = Buffer.allocUnsafe(8);
    readExact(patchFd, header, 0, 8, 0);
    if (header.readUInt32LE(0) !== XLD1_MAGIC) {
      throw new Error('差分补丁文件头不是有效的 XLD1 格式');
    }
    const headerTargetSize = header.readUInt32LE(4);
    if (
      headerTargetSize !== expectedTargetSize ||
      headerTargetSize <= 0 ||
      headerTargetSize > MAX_ASSET_BYTES
    ) {
      throw new Error('差分补丁声明的目标长度与签名清单不匹配');
    }

    outFd = fs.openSync(resolvedOut, 'wx');
    const outHash = createHash('sha256');
    const pairBuf = Buffer.allocUnsafe(8);
    const firstTwo = Buffer.alloc(2);
    let firstTwoCaptured = 0;

    let patchPos = 8;
    let written = 0;
    let lastPercent = -1;
    let lastReportAt = 0;

    const copyRange = (srcFd, srcStart, length) => {
      let remaining = length;
      let srcPos = srcStart;
      while (remaining > 0) {
        const step = Math.min(chunkBuf.length, remaining);
        readExact(srcFd, chunkBuf, 0, step, srcPos);
        const slice = chunkBuf.subarray(0, step);
        if (firstTwoCaptured < 2) {
          const take = Math.min(2 - firstTwoCaptured, step);
          slice.copy(firstTwo, firstTwoCaptured, 0, take);
          firstTwoCaptured += take;
        }
        writeAll(outFd, chunkBuf, 0, step);
        outHash.update(slice);
        srcPos += step;
        remaining -= step;
        written += step;
      }
    };

    while (patchPos < patchSize) {
      if (patchSize - patchPos < 8) {
        throw new Error('差分补丁记录头被截断');
      }
      readExact(patchFd, pairBuf, 0, 8, patchPos);
      patchPos += 8;

      const offset = pairBuf.readUInt32LE(0);
      const length = pairBuf.readUInt32LE(4);
      if (length === 0) {
        throw new Error('差分补丁包含空长度片段');
      }
      if (written + length > headerTargetSize) {
        throw new Error('差分补丁重建结果超出声明的总长度');
      }

      if (offset === XLD1_LITERAL_OFFSET) {
        if (patchPos + length > patchSize) {
          throw new Error('差分补丁原文片段越界');
        }
        copyRange(patchFd, patchPos, length);
        patchPos += length;
      } else {
        if (offset > baseSize || length > baseSize - offset) {
          throw new Error('差分补丁引用旧文件偏移越界');
        }
        copyRange(baseFd, offset, length);
      }

      if (onProgress) {
        const percent = Math.min(100, Math.floor((written * 100) / headerTargetSize));
        const now = Date.now();
        if (percent !== lastPercent && (now - lastReportAt >= 100 || percent === 100)) {
          lastPercent = percent;
          lastReportAt = now;
          onProgress({ bytesWritten: written, totalBytes: headerTargetSize, percent });
        }
      }
    }

    if (written !== headerTargetSize || written !== expectedTargetSize) {
      throw new Error('差分补丁重建总长度不足');
    }

    fs.fsyncSync(outFd);
    fs.closeSync(outFd);
    outFd = null;

    const actualTargetSha = outHash.digest('hex');
    if (actualTargetSha !== expectedTargetSha256) {
      throw new Error('差分重建后的安装包 SHA-256 校验失败');
    }
    if (requireMzHeader && (firstTwoCaptured < 2 || firstTwo[0] !== 0x4d || firstTwo[1] !== 0x5a)) {
      throw new Error('差分重建结果不是有效的 Windows 可执行文件');
    }

    succeeded = true;
    return { size: written, sha256: actualTargetSha };
  } finally {
    if (outFd !== null) {
      try {
        fs.closeSync(outFd);
      } catch {
        // ignore
      }
    }
    if (patchFd !== null) {
      try {
        fs.closeSync(patchFd);
      } catch {
        // ignore
      }
    }
    if (baseFd !== null) {
      try {
        fs.closeSync(baseFd);
      } catch {
        // ignore
      }
    }
    if (!succeeded) {
      try {
        fs.rmSync(resolvedOut, { force: true });
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Runs XLD1 delta reconstruction inside a Node worker_threads Worker so the Electron main thread
 * stays responsive while reconstructing large portable binaries.
 */
export function applyXld1DeltaInWorker({
  basePath,
  patchPath,
  outputPath,
  expectedBaseSha256,
  expectedPatchSize,
  expectedPatchSha256,
  expectedTargetSize,
  expectedTargetSha256,
  requireMzHeader = true,
  signal = null,
  onProgress = null
}) {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Patch aborted', 'AbortError'));
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./deltaPatchWorker.mjs', import.meta.url), {
      workerData: {
        basePath,
        patchPath,
        outputPath,
        expectedBaseSha256,
        expectedPatchSize,
        expectedPatchSha256,
        expectedTargetSize,
        expectedTargetSha256,
        requireMzHeader
      }
    });

    let settled = false;
    const cleanupSignal = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      cleanupSignal();
      if (err) {
        try {
          fs.rmSync(outputPath, { force: true });
        } catch {
          // ignore
        }
        reject(err);
      } else {
        resolve(result);
      }
    };

    const onAbort = () => {
      void worker.terminate().catch(() => {});
      finish(new DOMException('Patch aborted', 'AbortError'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    worker.on('message', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'progress') {
        if (onProgress) {
          onProgress({
            bytesWritten: msg.bytesWritten,
            totalBytes: msg.totalBytes,
            percent: msg.percent
          });
        }
      } else if (msg.type === 'done') {
        finish(null, msg.result);
      } else if (msg.type === 'error') {
        finish(new Error(msg.message || '差分重建失败'));
      }
    });

    worker.on('error', (err) => {
      finish(err instanceof Error ? err : new Error(String(err)));
    });

    worker.on('exit', (code) => {
      if (!settled) {
        finish(new Error(`差分重建工作线程异常退出（code ${code}）`));
      }
    });
  });
}
