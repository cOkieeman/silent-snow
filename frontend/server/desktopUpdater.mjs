import { createHash, randomUUID, verify as cryptoVerify } from 'node:crypto';
import { spawn as defaultSpawn } from 'node:child_process';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_MANIFEST_BYTES,
  MAX_REDIRECTS,
  UPDATE_MANIFEST_URL,
  UPDATE_PUBLIC_KEY_PEM,
  buildReleasePageUrl,
  normalizeCurrentVersion,
  resolvePlatformUpdatePlan,
  verifySignedManifestEnvelope
} from '../shared/updateProtocol.mjs';
import { applyXld1DeltaInWorker } from './deltaPatcher.mjs';

const CHECK_TIMEOUT_MS = 10_000;
const DOWNLOAD_CONNECT_TIMEOUT_MS = 20_000;
const SPAWN_TIMEOUT_MS = 10_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isSubPath(parentDir, childPath) {
  if (!parentDir || !childPath) return false;
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isReparseOrSymlink(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    return stat.isSymbolicLink();
  } catch {
    return true;
  }
}

/**
 * Validates the portable launcher path supplied via XUELUO_PORTABLE_EXE.
 * Returns normalized path if valid for safe in-place replacement, else null.
 */
export function validatePortableExePath({
  platform,
  isPackaged,
  portableExePath,
  userDataDir,
  execPath,
  resourcesPath
}) {
  if (platform !== 'win32' || !isPackaged) return null;
  if (typeof portableExePath !== 'string' || !portableExePath.trim()) return null;
  const raw = portableExePath.trim();
  if (!path.win32.isAbsolute(raw) && !path.isAbsolute(raw)) return null;
  if (!/\.exe$/i.test(raw)) return null;

  const resolved = path.resolve(raw);
  try {
    const stat = fs.lstatSync(resolved);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const parentStat = fs.lstatSync(path.dirname(resolved));
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) return null;
  } catch {
    return null;
  }

  if (userDataDir && isSubPath(userDataDir, resolved)) return null;
  if (resourcesPath && isSubPath(resourcesPath, resolved)) return null;
  if (execPath && isSubPath(path.dirname(execPath), resolved)) return null;
  return resolved;
}

async function assertDirectoryWritable(dirPath) {
  const probe = path.join(dirPath, `.xueluo-write-probe-${randomUUID()}.tmp`);
  try {
    await fsp.writeFile(probe, '', { flag: 'wx' });
  } catch {
    throw new Error(
      '程序所在目录没有写入权限，请将便携版移到桌面或用户目录后重试，或前往官方发布页手动下载。'
    );
  } finally {
    await fsp.rm(probe, { force: true }).catch(() => {});
  }
}

async function hashFileAndCheckMz(filePath) {
  const hash = createHash('sha256');
  let size = 0;
  let firstTwo = null;
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (!firstTwo && buf.length > 0) {
      firstTwo = Buffer.from(buf.subarray(0, 2));
    } else if (firstTwo && firstTwo.length < 2 && buf.length > 0) {
      firstTwo = Buffer.concat([firstTwo, buf.subarray(0, 2 - firstTwo.length)]);
    }
    hash.update(buf);
    size += buf.length;
  }
  const hasMzHeader = Boolean(
    firstTwo && firstTwo.length >= 2 && firstTwo[0] === 0x4d && firstTwo[1] === 0x5a
  );
  return { size, sha256: hash.digest('hex'), hasMzHeader };
}

async function computeFileSha256Safe(filePath) {
  try {
    const { sha256 } = await hashFileAndCheckMz(filePath);
    return sha256;
  } catch {
    return null;
  }
}

/**
 * Fetches an HTTPS resource with strict manual redirect handling.
 * Every hop MUST remain HTTPS and total redirects MUST NOT exceed MAX_REDIRECTS.
 */
export async function fetchHttpsStrict(
  urlString,
  { fetchImpl = globalThis.fetch, signal, timeoutMs, headers = {} } = {}
) {
  let currentUrl = new URL(urlString);
  if (currentUrl.protocol !== 'https:') {
    throw new Error('仅允许使用 HTTPS 协议获取更新');
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = timeoutMs
      ? setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs)
      : null;
    const onCallerAbort = () => controller.abort(signal?.reason || new Error('已取消'));
    if (signal) {
      if (signal.aborted) {
        if (timer) clearTimeout(timer);
        throw new DOMException('Request aborted', 'AbortError');
      }
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    let response;
    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Xueluo-Desktop-Updater/1',
          ...headers
        },
        signal: controller.signal
      });
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onCallerAbort);
    }

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error('更新服务器返回了无效重定向');
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error('更新请求重定向次数过多');
      }
      const nextUrl = new URL(location, currentUrl);
      if (nextUrl.protocol !== 'https:') {
        throw new Error('拒绝非 HTTPS 的更新下载跳转');
      }
      currentUrl = nextUrl;
      continue;
    }

    return response;
  }

  throw new Error('更新请求重定向次数过多');
}

async function readBoundedUtf8(response, maxBytes) {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('更新清单体积超出限制');
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('更新清单体积超出限制');
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function toFriendlyNetworkError(err, fallback) {
  if (err && (err.name === 'AbortError' || String(err.message || '').includes('aborted'))) {
    return '连接超时，请检查网络后重试';
  }
  const msg = err instanceof Error ? err.message : '';
  if (
    !msg ||
    /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|CERT_|TLS|network/i.test(msg)
  ) {
    return fallback;
  }
  return msg;
}

function toPublicAvailable(plan) {
  if (!plan || !plan.updateAvailable) return null;
  const isDelta = plan.strategy === 'delta' && Boolean(plan.delta);
  return {
    version: plan.latestVersion,
    tag: plan.tag,
    notes: plan.notes,
    mode: plan.mode,
    strategy: isDelta ? 'delta' : 'full',
    downloadSize: isDelta ? plan.delta.size : (plan.asset?.size ?? null),
    fullSize: plan.asset?.size ?? null,
    fileName: isDelta ? plan.delta.file : (plan.asset?.file ?? null)
  };
}

/**
 * Waits for a spawned ChildProcess to confirm successful OS launch via the `'spawn'` event.
 * Rejects cleanly on asynchronous `'error'`, premature `'exit'`, or timeout so the host
 * NEVER quits if the updater failed to start.
 */
function waitForChildSpawn(child) {
  if (!child || typeof child.once !== 'function') {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      finish(new Error('启动更新安装器超时，请重试'));
    }, SPAWN_TIMEOUT_MS);

    const cleanup = () => {
      clearTimeout(timer);
      if (typeof child.removeListener === 'function') {
        child.removeListener('spawn', onSpawn);
        child.removeListener('error', onError);
        child.removeListener('exit', onEarlyExit);
      }
    };

    const finish = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) {
        reject(err);
      } else {
        // Attach a safe post-spawn error sink so any late detached child error cannot crash main.
        if (typeof child.on === 'function') {
          child.on('error', () => {});
        }
        resolve();
      }
    };

    const onSpawn = () => finish();
    const onError = (err) => finish(err instanceof Error ? err : new Error(String(err)));
    const onEarlyExit = (code, signal) => {
      finish(new Error(`更新安装器启动失败（退出状态：${code ?? signal ?? 'unknown'}）`));
    };

    child.once('spawn', onSpawn);
    child.once('error', onError);
    child.once('exit', onEarlyExit);
  });
}

export function createDesktopUpdater({
  platform = process.platform,
  isPackaged = false,
  currentVersion,
  getBetaPresetMode = () => 'none',
  preserveBetaPreset = async () => ({ ok: true, mode: 'none' }),
  portableExePath = process.env.XUELUO_PORTABLE_EXE,
  localAppDataDir = process.env.LOCALAPPDATA || os.tmpdir(),
  userDataDir = null,
  execPath = process.execPath,
  resourcesPath = process.resourcesPath,
  publicKeyPem = UPDATE_PUBLIC_KEY_PEM,
  manifestUrl = UPDATE_MANIFEST_URL,
  fetchImpl = globalThis.fetch,
  applyDeltaImpl = applyXld1DeltaInWorker,
  openExternal = async () => {},
  spawnImpl = defaultSpawn,
  quitApp = () => {},
  parentPid = process.pid,
  onStateChange = () => {}
}) {
  const normalizedVersion = normalizeCurrentVersion(currentVersion);
  const platformKey = platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : 'other';
  const validatedPortableExe = validatePortableExePath({
    platform,
    isPackaged,
    portableExePath,
    userDataDir,
    execPath,
    resourcesPath
  });
  const canSelfUpdate = platformKey === 'win' && Boolean(validatedPortableExe);
  const updatesRoot = path.join(path.resolve(localAppDataDir), 'Xueluo', 'Updates');

  let verifiedPlan = null;
  let stagedArtifact = null; // { stagingDir, filePath, sha256, size, version }
  let activeDownloadAbort = null;
  let activeCheckPromise = null;
  let activeDownloadPromise = null;

  function resolveDisabledReason() {
    if (platformKey !== 'win' && platformKey !== 'mac') return 'unsupported_platform';
    return null;
  }

  let state = {
    supported: resolveDisabledReason() !== 'unsupported_platform',
    platform: platformKey,
    currentVersion: normalizedVersion,
    canSelfUpdate,
    disabledReason: resolveDisabledReason(),
    betaPresetMode: getBetaPresetMode(),
    status: resolveDisabledReason() ? 'disabled' : 'idle',
    available: null,
    progress: null,
    error: null,
    notice: null,
    checkedAt: null
  };

  function emitState(patch) {
    const disabledReason = resolveDisabledReason();
    state = {
      ...state,
      ...patch,
      supported: disabledReason !== 'unsupported_platform',
      disabledReason,
      betaPresetMode: getBetaPresetMode(),
      ...(disabledReason
        ? { status: 'disabled', available: null, progress: null, error: null, notice: null }
        : {})
    };
    try {
      onStateChange({ ...state });
    } catch {
      // ignore UI listener errors
    }
    return { ...state };
  }

  function getStatus() {
    const disabledReason = resolveDisabledReason();
    const betaPresetMode = getBetaPresetMode();
    if (disabledReason && state.status !== 'disabled') {
      return emitState({ status: 'disabled' });
    }
    if (state.betaPresetMode !== betaPresetMode) {
      state = { ...state, betaPresetMode };
    }
    return { ...state };
  }

  async function cleanupStaleStaging() {
    try {
      if (!fs.existsSync(updatesRoot) || isReparseOrSymlink(updatesRoot)) return;
      const entries = await fsp.readdir(updatesRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || !entry.name.startsWith('staging-')) continue;
        const dirPath = path.join(updatesRoot, entry.name);
        if (stagedArtifact && path.resolve(stagedArtifact.stagingDir) === path.resolve(dirPath)) {
          continue;
        }
        await fsp.rm(dirPath, { recursive: true, force: true }).catch(() => {});
      }
    } catch {
      // maintenance cleanup must never fail startup
    }
  }

  async function clearStagedArtifact() {
    if (!stagedArtifact) return;
    const dir = stagedArtifact.stagingDir;
    stagedArtifact = null;
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  async function prepareStagingDir() {
    const xueluoRoot = path.dirname(updatesRoot);
    await fsp.mkdir(xueluoRoot, { recursive: true });
    if (isReparseOrSymlink(xueluoRoot)) {
      throw new Error('更新缓存目录路径异常');
    }
    await fsp.mkdir(updatesRoot, { recursive: true });
    if (isReparseOrSymlink(updatesRoot)) {
      throw new Error('更新缓存目录路径异常');
    }
    const stagingDir = path.join(updatesRoot, `staging-${randomUUID()}`);
    await fsp.mkdir(stagingDir, { recursive: true });
    return stagingDir;
  }

  async function streamDownloadAndVerify({
    url,
    destPath,
    expectedSize,
    expectedSha256,
    requireMzHeader,
    signal,
    onProgress
  }) {
    let fileHandle = null;
    try {
      const res = await fetchHttpsStrict(url, {
        fetchImpl,
        signal,
        timeoutMs: DOWNLOAD_CONNECT_TIMEOUT_MS
      });
      if (!res.ok) {
        throw new Error(`更新包下载失败（HTTP ${res.status}）`);
      }
      if (!res.body) {
        throw new Error('更新包响应为空');
      }

      const hash = createHash('sha256');
      let bytesReceived = 0;
      let lastEmitAt = 0;
      let lastPercent = -1;
      let firstTwo = null;

      fileHandle = await fsp.open(destPath, 'wx');
      const reader = res.body.getReader();
      try {
        while (true) {
          if (signal?.aborted) {
            throw new DOMException('Download canceled', 'AbortError');
          }
          const { done, value } = await reader.read();
          if (done) break;
          const buf = Buffer.from(value);
          if (bytesReceived + buf.length > expectedSize) {
            await reader.cancel().catch(() => {});
            throw new Error('下载文件体积超过签名清单声明的大小');
          }
          if (!firstTwo && buf.length > 0) {
            firstTwo = Buffer.from(buf.subarray(0, 2));
          } else if (firstTwo && firstTwo.length < 2 && buf.length > 0) {
            firstTwo = Buffer.concat([firstTwo, buf.subarray(0, 2 - firstTwo.length)]);
          }
          await fileHandle.write(buf);
          hash.update(buf);
          bytesReceived += buf.length;

          const percent = Math.min(100, Math.floor((bytesReceived * 100) / expectedSize));
          const now = Date.now();
          if (percent !== lastPercent && (now - lastEmitAt >= 120 || percent === 100)) {
            lastEmitAt = now;
            lastPercent = percent;
            onProgress?.({ bytesReceived, totalBytes: expectedSize, percent });
          }
        }
      } finally {
        reader.releaseLock();
      }

      await fileHandle.sync();
      await fileHandle.close();
      fileHandle = null;

      if (bytesReceived !== expectedSize) {
        throw new Error('下载文件不完整，请重试');
      }
      const digest = hash.digest('hex');
      if (digest !== expectedSha256) {
        throw new Error('更新包 SHA-256 完整性校验失败，已自动丢弃');
      }
      if (requireMzHeader) {
        const hasMz = Boolean(
          firstTwo && firstTwo.length >= 2 && firstTwo[0] === 0x4d && firstTwo[1] === 0x5a
        );
        if (!hasMz) {
          throw new Error('更新包不是有效的 Windows 可执行文件');
        }
      }
      return { size: bytesReceived, sha256: digest };
    } finally {
      if (fileHandle) {
        await fileHandle.close().catch(() => {});
      }
    }
  }

  function verifySignatureNode(payloadBytes, signatureBytes) {
    try {
      return cryptoVerify(
        'sha256',
        Buffer.from(payloadBytes),
        publicKeyPem,
        Buffer.from(signatureBytes)
      );
    } catch {
      return false;
    }
  }

  async function checkForUpdates() {
    const disabledReason = resolveDisabledReason();
    if (disabledReason) {
      return emitState({ status: 'disabled' });
    }
    if (activeDownloadPromise) {
      return { ...state };
    }
    if (activeCheckPromise) {
      return activeCheckPromise;
    }

    activeCheckPromise = (async () => {
      emitState({ status: 'checking', error: null, notice: null });
      try {
        const res = await fetchHttpsStrict(manifestUrl, {
          fetchImpl,
          timeoutMs: CHECK_TIMEOUT_MS,
          headers: { Accept: 'application/json' }
        });
        if (!res.ok) {
          throw new Error(`更新清单获取失败（HTTP ${res.status}）`);
        }
        const rawText = await readBoundedUtf8(res, MAX_MANIFEST_BYTES * 2);
        const verifiedManifest = await verifySignedManifestEnvelope(rawText, verifySignatureNode);

        let localExeSha256 = null;
        if (
          platformKey === 'win' &&
          canSelfUpdate &&
          validatedPortableExe &&
          verifiedManifest.assets.win?.delta
        ) {
          localExeSha256 = await computeFileSha256Safe(validatedPortableExe);
        }

        const plan = resolvePlatformUpdatePlan(verifiedManifest, normalizedVersion, {
          platform: platformKey,
          canSelfUpdate,
          localExeSha256
        });
        const checkedAt = new Date().toISOString();

        if (!plan.updateAvailable) {
          verifiedPlan = null;
          await clearStagedArtifact();
          return emitState({
            status: 'up_to_date',
            available: null,
            progress: null,
            error: null,
            notice: null,
            checkedAt
          });
        }

        if (stagedArtifact && stagedArtifact.version !== plan.latestVersion) {
          await clearStagedArtifact();
        }
        verifiedPlan = plan;
        return emitState({
          status: stagedArtifact ? 'ready_to_apply' : 'available',
          available: toPublicAvailable(plan),
          progress: stagedArtifact
            ? {
                bytesReceived: stagedArtifact.size,
                totalBytes: stagedArtifact.size,
                percent: 100
              }
            : null,
          error: null,
          notice: null,
          checkedAt
        });
      } catch (err) {
        return emitState({
          status: 'error',
          error: toFriendlyNetworkError(err, '无法连接更新服务，请稍后重试')
        });
      } finally {
        activeCheckPromise = null;
      }
    })();

    return activeCheckPromise;
  }

  async function downloadUpdate() {
    const disabledReason = resolveDisabledReason();
    if (disabledReason) {
      return emitState({ status: 'disabled' });
    }
    if (activeDownloadPromise) {
      return activeDownloadPromise;
    }
    if (!verifiedPlan || !verifiedPlan.updateAvailable) {
      return emitState({ status: 'error', error: '请先检查更新后再下载' });
    }
    if (verifiedPlan.mode !== 'self_update' || !verifiedPlan.asset || !verifiedPlan.fullDownloadUrl) {
      return emitState({
        status: 'error',
        error: '当前运行环境不支持应用内替换，请前往官方发布页下载新版'
      });
    }

    activeDownloadPromise = (async () => {
      await clearStagedArtifact();
      const abortController = new AbortController();
      activeDownloadAbort = abortController;

      let currentPlan = verifiedPlan;
      let stagingDir = null;

      try {
        // Persist & readback-verify bundled/preserved beta presets ONLY upon user-confirmed update.
        const preserveRes = await preserveBetaPreset();
        if (!preserveRes?.ok) {
          throw new Error(
            preserveRes?.error || '无法安全保留内置内测线路，已阻止本次更新以避免线路丢失。'
          );
        }
        // 1. Prefer verified Windows XLD1 delta update when local portable EXE matches baseSha256.
        if (
          currentPlan.strategy === 'delta' &&
          currentPlan.delta &&
          currentPlan.downloadUrl &&
          validatedPortableExe
        ) {
          const delta = currentPlan.delta;
          const fullAsset = currentPlan.asset;
          try {
            stagingDir = await prepareStagingDir();
            const deltaFile = path.join(stagingDir, delta.file);
            const reconstructedExe = path.join(stagingDir, fullAsset.file);

            emitState({
              status: 'downloading',
              available: toPublicAvailable(currentPlan),
              error: null,
              notice: null,
              progress: { bytesReceived: 0, totalBytes: delta.size, percent: 0 }
            });

            await streamDownloadAndVerify({
              url: currentPlan.downloadUrl,
              destPath: deltaFile,
              expectedSize: delta.size,
              expectedSha256: delta.sha256,
              requireMzHeader: false,
              signal: abortController.signal,
              onProgress: (progress) => {
                emitState({ status: 'downloading', progress });
              }
            });

            emitState({
              status: 'patching',
              progress: { bytesReceived: 0, totalBytes: fullAsset.size, percent: 0 }
            });

            await applyDeltaImpl({
              basePath: validatedPortableExe,
              patchPath: deltaFile,
              outputPath: reconstructedExe,
              expectedBaseSha256: delta.baseSha256,
              expectedPatchSize: delta.size,
              expectedPatchSha256: delta.sha256,
              expectedTargetSize: fullAsset.size,
              expectedTargetSha256: fullAsset.sha256,
              requireMzHeader: platformKey === 'win',
              signal: abortController.signal,
              onProgress: ({ bytesWritten, totalBytes, percent }) => {
                emitState({
                  status: 'patching',
                  progress: { bytesReceived: bytesWritten, totalBytes, percent }
                });
              }
            });

            await fsp.rm(deltaFile, { force: true }).catch(() => {});

            emitState({
              status: 'verifying',
              progress: { bytesReceived: fullAsset.size, totalBytes: fullAsset.size, percent: 100 }
            });

            const finalCheck = await hashFileAndCheckMz(reconstructedExe);
            if (
              finalCheck.size !== fullAsset.size ||
              finalCheck.sha256 !== fullAsset.sha256 ||
              (platformKey === 'win' && !finalCheck.hasMzHeader)
            ) {
              throw new Error('差分重建后的安装包完整性校验失败');
            }

            stagedArtifact = {
              stagingDir,
              filePath: reconstructedExe,
              sha256: fullAsset.sha256,
              size: fullAsset.size,
              version: currentPlan.latestVersion
            };
            stagingDir = null;

            return emitState({
              status: 'ready_to_apply',
              progress: { bytesReceived: fullAsset.size, totalBytes: fullAsset.size, percent: 100 },
              error: null
            });
          } catch (deltaErr) {
            if (stagingDir) {
              await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
              stagingDir = null;
            }
            if (abortController.signal.aborted) {
              throw deltaErr;
            }
            // Delta download or reconstruction failed: fall back automatically to the full package.
            currentPlan = {
              ...currentPlan,
              strategy: 'full',
              delta: null,
              downloadSize: currentPlan.asset.size,
              downloadUrl: currentPlan.fullDownloadUrl
            };
            verifiedPlan = currentPlan;
            emitState({
              status: 'downloading',
              available: toPublicAvailable(currentPlan),
              notice: '增量更新未能应用，已自动切换为完整安装包下载',
              error: null,
              progress: { bytesReceived: 0, totalBytes: currentPlan.asset.size, percent: 0 }
            });
          }
        }

        // 2. Full package download (either primary strategy or automatic fallback from delta).
        const fullAsset = currentPlan.asset;
        stagingDir = await prepareStagingDir();
        const targetFile = path.join(stagingDir, fullAsset.file);

        emitState({
          status: 'downloading',
          available: toPublicAvailable(currentPlan),
          error: null,
          progress: { bytesReceived: 0, totalBytes: fullAsset.size, percent: 0 }
        });

        await streamDownloadAndVerify({
          url: currentPlan.fullDownloadUrl,
          destPath: targetFile,
          expectedSize: fullAsset.size,
          expectedSha256: fullAsset.sha256,
          requireMzHeader: platformKey === 'win',
          signal: abortController.signal,
          onProgress: (progress) => {
            emitState({ status: 'downloading', progress });
          }
        });

        emitState({
          status: 'verifying',
          progress: { bytesReceived: fullAsset.size, totalBytes: fullAsset.size, percent: 100 }
        });

        stagedArtifact = {
          stagingDir,
          filePath: targetFile,
          sha256: fullAsset.sha256,
          size: fullAsset.size,
          version: currentPlan.latestVersion
        };
        stagingDir = null;

        return emitState({
          status: 'ready_to_apply',
          progress: { bytesReceived: fullAsset.size, totalBytes: fullAsset.size, percent: 100 },
          error: null
        });
      } catch (err) {
        if (stagingDir) {
          await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
          stagingDir = null;
        }
        const isCanceled = abortController.signal.aborted;
        if (isCanceled) {
          return emitState({
            status: verifiedPlan ? 'available' : 'idle',
            available: toPublicAvailable(verifiedPlan),
            progress: null,
            error: null
          });
        }
        return emitState({
          status: 'error',
          available: toPublicAvailable(verifiedPlan),
          progress: null,
          error: toFriendlyNetworkError(err, '更新包下载中断，请检查网络后重试')
        });
      } finally {
        if (activeDownloadAbort === abortController) {
          activeDownloadAbort = null;
        }
        activeDownloadPromise = null;
      }
    })();

    return activeDownloadPromise;
  }

  function cancelDownload() {
    if (activeDownloadAbort) {
      activeDownloadAbort.abort(new Error('用户已取消下载'));
    }
    return getStatus();
  }

  async function applyUpdate() {
    const disabledReason = resolveDisabledReason();
    if (disabledReason) {
      return { ok: false, error: '当前安装包已禁用公开更新' };
    }
    if (!canSelfUpdate || !validatedPortableExe) {
      return { ok: false, error: '当前运行方式不支持自动替换，请前往官方发布页手动更新' };
    }
    if (!stagedArtifact || !fs.existsSync(stagedArtifact.filePath)) {
      emitState({ status: 'error', error: '更新包尚未就绪，请重新下载' });
      return { ok: false, error: '更新包尚未就绪，请重新下载' };
    }

    try {
      emitState({ status: 'verifying', error: null });
      const check = await hashFileAndCheckMz(stagedArtifact.filePath);
      if (
        check.size !== stagedArtifact.size ||
        check.sha256 !== stagedArtifact.sha256 ||
        !check.hasMzHeader
      ) {
        await clearStagedArtifact();
        const msg = '已下载的更新包校验失败，请重新下载';
        emitState({ status: 'error', progress: null, error: msg });
        return { ok: false, error: msg };
      }

      await assertDirectoryWritable(path.dirname(validatedPortableExe));

      // Re-verify persisted beta preset right before exiting and replacing the executable.
      const preserveRes = await preserveBetaPreset();
      if (!preserveRes?.ok) {
        const msg =
          preserveRes?.error || '无法安全保留内置内测线路，已阻止本次替换以避免线路丢失。';
        emitState({ status: 'error', error: msg });
        return { ok: false, error: msg };
      }

      emitState({ status: 'applying', error: null });
      const childEnv = { ...process.env };
      delete childEnv.XUELUO_STARTUP_PIPE;
      delete childEnv.XUELUO_VERIFY_PIPE;
      childEnv.XUELUO_UPDATE_MODE = 'apply';
      childEnv.XUELUO_UPDATE_TARGET = validatedPortableExe;
      childEnv.XUELUO_UPDATE_PARENT_PID = String(parentPid);
      childEnv.XUELUO_UPDATE_SHA256 = stagedArtifact.sha256;
      childEnv.XUELUO_UPDATE_SIZE = String(stagedArtifact.size);
      childEnv.XUELUO_UPDATE_VERSION = stagedArtifact.version;

      const child = spawnImpl(stagedArtifact.filePath, ['--xueluo-apply-update'], {
        cwd: path.dirname(stagedArtifact.filePath),
        env: childEnv,
        detached: true,
        stdio: 'ignore',
        windowsHide: false
      });

      // Wait for OS spawn confirmation before detaching or quitting Electron.
      // Any async spawn error (EACCES, ENOENT, AV block, etc.) keeps the app alive with a clear error.
      await waitForChildSpawn(child);

      if (typeof child?.unref === 'function') {
        child.unref();
      }

      setTimeout(() => {
        try {
          quitApp();
        } catch {
          // ignore quit errors
        }
      }, 150);

      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '启动更新安装器失败，请重试';
      emitState({ status: 'error', error: msg });
      return { ok: false, error: msg };
    }
  }

  async function openReleasePage() {
    const url = buildReleasePageUrl(verifiedPlan?.tag ?? null);
    await openExternal(url);
    return { ok: true };
  }

  return {
    getStatus,
    checkForUpdates,
    downloadUpdate,
    cancelDownload,
    applyUpdate,
    openReleasePage,
    cleanupStaleStaging
  };
}
