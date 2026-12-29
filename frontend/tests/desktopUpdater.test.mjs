import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { delta, digest } from '../../scripts/update-delta.mjs';
import { createDesktopUpdater } from '../server/desktopUpdater.mjs';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xueluo-updater-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeFakeExeBytes(content = 'fake-win-portable-payload') {
  return Buffer.concat([Buffer.from('MZ'), Buffer.from(content, 'utf8')]);
}

function makeSignedEnvelope(payloadObj, privateKey) {
  const bytes = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const signature = sign('sha256', bytes, privateKey);
  return JSON.stringify({
    payload: bytes.toString('base64'),
    signature: signature.toString('base64')
  });
}

function streamResponse(bytes, status = 200, headers = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
  const body = new ReadableStream({
    start(controller) {
      const mid = Math.max(1, Math.floor(buf.length / 2));
      controller.enqueue(new Uint8Array(buf.subarray(0, mid)));
      if (mid < buf.length) {
        controller.enqueue(new Uint8Array(buf.subarray(mid)));
      }
      controller.close();
    }
  });
  return new Response(body, { status, headers });
}

describe('desktopUpdater', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  it('allows beta built-in Windows builds to check updates, persists only on user confirmation, and blocks replacement if persistence fails', async () => {
    const tmp = makeTempDir();
    const portableDir = path.join(tmp, 'PortableDir');
    fs.mkdirSync(portableDir, { recursive: true });
    const portableExe = path.join(portableDir, '雪落无声.exe');
    fs.writeFileSync(portableExe, makeFakeExeBytes('old-beta'));

    const newExeBytes = makeFakeExeBytes('new-clean-v0994');
    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: '内测带 Key 版升级纯净新版',
      assets: {
        win: {
          file: 'Xueluo-0.9.9.4-Windows-x64.exe',
          size: newExeBytes.length,
          sha256: digest(newExeBytes)
        }
      }
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);

    let preserveCalls = 0;
    let preserveShouldFail = true;
    let downloadFetchCalls = 0;
    let spawnCalls = 0;
    let quitCalled = false;

    const updater = createDesktopUpdater({
      platform: 'win32',
      isPackaged: true,
      currentVersion: '0.9.9+3',
      portableExePath: portableExe,
      localAppDataDir: path.join(tmp, 'local'),
      publicKeyPem,
      getBetaPresetMode: () => 'preserve_on_update',
      preserveBetaPreset: async () => {
        preserveCalls += 1;
        if (preserveShouldFail) {
          return { ok: false, error: '无法安全加密保存并验证内置内测线路，已阻止本次更新以避免线路丢失。' };
        }
        return { ok: true, mode: 'preserved_from_bundled' };
      },
      fetchImpl: async (url) => {
        if (url.endsWith('/xueluo-update.json')) return streamResponse(signedManifest, 200);
        downloadFetchCalls += 1;
        return streamResponse(newExeBytes, 200);
      },
      spawnImpl: () => {
        spawnCalls += 1;
        const child = new EventEmitter();
        child.unref = () => {};
        setImmediate(() => child.emit('spawn'));
        return child;
      },
      quitApp: () => {
        quitCalled = true;
      }
    });

    // 1. Checking update succeeds for beta builds and MUST NOT persist early
    expect(updater.getStatus()).toMatchObject({
      supported: true,
      disabledReason: null,
      betaPresetMode: 'preserve_on_update',
      canSelfUpdate: true
    });
    const checked = await updater.checkForUpdates();
    expect(checked.status).toBe('available');
    expect(checked.betaPresetMode).toBe('preserve_on_update');
    expect(preserveCalls).toBe(0);

    // 2. When persistence fails on user confirmation -> blocks download with clear error
    const blockedDownload = await updater.downloadUpdate();
    expect(blockedDownload.status).toBe('error');
    expect(blockedDownload.error).toContain('阻止本次更新');
    expect(preserveCalls).toBe(1);
    expect(downloadFetchCalls).toBe(0);

    // 3. When persistence succeeds -> downloads cleanly, then re-verifies before apply; if re-verify fails -> blocks apply & quit
    preserveShouldFail = false;
    const dlOk = await updater.downloadUpdate();
    expect(dlOk.status).toBe('ready_to_apply');
    expect(preserveCalls).toBe(2);
    expect(downloadFetchCalls).toBe(1);

    preserveShouldFail = true;
    const blockedApply = await updater.applyUpdate();
    expect(blockedApply.ok).toBe(false);
    expect(blockedApply.error).toContain('阻止本次更新');
    expect(spawnCalls).toBe(0);
    expect(quitCalled).toBe(false);

    // 4. When re-verify succeeds -> spawns replacement and quits
    preserveShouldFail = false;
    const applied = await updater.applyUpdate();
    expect(applied).toEqual({ ok: true });
    expect(spawnCalls).toBe(1);
    await new Promise((r) => setTimeout(r, 200));
    expect(quitCalled).toBe(true);
  });

  it('exposes mac_unsupported beta warning on macOS without ever allowing auto-overwrite', async () => {
    const tmp = makeTempDir();
    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: 'macOS 内测提示测试',
      assets: {}
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);

    const updater = createDesktopUpdater({
      platform: 'darwin',
      isPackaged: true,
      currentVersion: '0.9.9.3',
      localAppDataDir: tmp,
      publicKeyPem,
      getBetaPresetMode: () => 'mac_unsupported',
      fetchImpl: async () => streamResponse(signedManifest, 200)
    });

    const checked = await updater.checkForUpdates();
    expect(checked.status).toBe('available');
    expect(checked.canSelfUpdate).toBe(false);
    expect(checked.available?.mode).toBe('open_release');
    expect(checked.betaPresetMode).toBe('mac_unsupported');
  });

  it('completes full Windows portable check -> HTTPS redirect download -> SHA-256 verify -> apply spawn', async () => {
    const tmp = makeTempDir();
    const portableDir = path.join(tmp, 'PortableUserDir');
    fs.mkdirSync(portableDir, { recursive: true });
    const portableExe = path.join(portableDir, '雪落无声_0.9.9.3_绿色便携版.exe');
    fs.writeFileSync(portableExe, makeFakeExeBytes('old-v0993'));

    const newExeBytes = makeFakeExeBytes('new-v0994-portable-exe-body');
    const newExeSha = createHash('sha256').update(newExeBytes).digest('hex');
    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: '第 1 条更新说明\n第 2 条更新说明',
      assets: {
        win: {
          file: 'Xueluo-0.9.9.4-Windows-x64.exe',
          size: newExeBytes.length,
          sha256: newExeSha
        }
      }
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);

    const requestedUrls = [];
    const fetchImpl = async (url) => {
      requestedUrls.push(url);
      if (url.endsWith('/xueluo-update.json')) {
        return streamResponse(signedManifest, 200, { 'content-type': 'application/json' });
      }
      if (url.includes('/releases/download/v0.9.9.4-v28.2/Xueluo-0.9.9.4-Windows-x64.exe')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://objects.githubusercontent.com/xueluo/asset.exe' }
        });
      }
      if (url === 'https://objects.githubusercontent.com/xueluo/asset.exe') {
        return streamResponse(newExeBytes, 200);
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const spawned = [];
    let quitCalled = false;
    const updater = createDesktopUpdater({
      platform: 'win32',
      isPackaged: true,
      currentVersion: '0.9.9.3',
      portableExePath: portableExe,
      localAppDataDir: path.join(tmp, 'local'),
      userDataDir: path.join(tmp, 'roaming'),
      execPath: path.join(tmp, 'extracted', '雪落无声.exe'),
      resourcesPath: path.join(tmp, 'extracted', 'resources'),
      publicKeyPem,
      fetchImpl,
      parentPid: 4242,
      spawnImpl: (file, args, opts) => {
        spawned.push({ file, args, opts });
        return { unref() {} };
      },
      quitApp: () => {
        quitCalled = true;
      }
    });

    const checkState = await updater.checkForUpdates();
    expect(checkState.status).toBe('available');
    expect(checkState.available).toMatchObject({
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      mode: 'self_update',
      downloadSize: newExeBytes.length
    });

    const dlState = await updater.downloadUpdate();
    expect(dlState.status).toBe('ready_to_apply');
    expect(dlState.progress).toEqual({
      bytesReceived: newExeBytes.length,
      totalBytes: newExeBytes.length,
      percent: 100
    });

    const applyRes = await updater.applyUpdate();
    expect(applyRes).toEqual({ ok: true });
    expect(spawned).toHaveLength(1);
    expect(spawned[0].args).toEqual(['--xueluo-apply-update']);
    expect(spawned[0].opts.detached).toBe(true);
    expect(spawned[0].opts.env.XUELUO_UPDATE_MODE).toBe('apply');
    expect(spawned[0].opts.env.XUELUO_UPDATE_TARGET).toBe(path.resolve(portableExe));
    expect(spawned[0].opts.env.XUELUO_UPDATE_PARENT_PID).toBe('4242');
    expect(spawned[0].opts.env.XUELUO_UPDATE_SHA256).toBe(newExeSha);
    expect(spawned[0].opts.env.XUELUO_UPDATE_SIZE).toBe(String(newExeBytes.length));
    expect(spawned[0].opts.env.XUELUO_STARTUP_PIPE).toBeUndefined();

    await new Promise((r) => setTimeout(r, 200));
    expect(quitCalled).toBe(true);
    expect(requestedUrls[0]).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/latest/download/xueluo-update.json'
    );
  });

  it('rejects non-HTTPS redirect downgrades and cleans up on SHA-256 mismatch', async () => {
    const tmp = makeTempDir();
    const portableDir = path.join(tmp, 'UserDir');
    fs.mkdirSync(portableDir, { recursive: true });
    const portableExe = path.join(portableDir, '雪落无声.exe');
    fs.writeFileSync(portableExe, makeFakeExeBytes('old'));

    const expectedBytes = makeFakeExeBytes('expected');
    const tamperedBytes = makeFakeExeBytes('tampered');
    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: '安全校验测试',
      assets: {
        win: {
          file: 'Xueluo-0.9.9.4-Windows-x64.exe',
          size: expectedBytes.length,
          sha256: createHash('sha256').update(expectedBytes).digest('hex')
        }
      }
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);

    let mode = 'downgrade';
    const localDir = path.join(tmp, 'local');
    const updater = createDesktopUpdater({
      platform: 'win32',
      isPackaged: true,
      currentVersion: '0.9.9.3',
      portableExePath: portableExe,
      localAppDataDir: localDir,
      publicKeyPem,
      fetchImpl: async (url) => {
        if (url.endsWith('/xueluo-update.json')) {
          return streamResponse(signedManifest, 200);
        }
        if (mode === 'downgrade') {
          return new Response(null, {
            status: 302,
            headers: { location: 'http://insecure.example/xueluo.exe' }
          });
        }
        return streamResponse(tamperedBytes, 200);
      }
    });

    expect((await updater.checkForUpdates()).status).toBe('available');
    const res1 = await updater.downloadUpdate();
    expect(res1.status).toBe('error');
    expect(res1.error).toContain('HTTPS');

    mode = 'tampered';
    const res2 = await updater.downloadUpdate();
    expect(res2.status).toBe('error');
    expect(res2.error).toContain('SHA-256');

    const updatesRoot = path.join(localDir, 'Xueluo', 'Updates');
    const remaining = fs.existsSync(updatesRoot) ? fs.readdirSync(updatesRoot) : [];
    expect(remaining).toEqual([]);
  });

  it('uses official Release page redirect on macOS and stays non-throwing when offline', async () => {
    const tmp = makeTempDir();
    const openedUrls = [];
    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: 'macOS 说明',
      assets: {}
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);
    let offline = true;

    const updater = createDesktopUpdater({
      platform: 'darwin',
      isPackaged: true,
      currentVersion: '0.9.9.3',
      localAppDataDir: tmp,
      publicKeyPem,
      fetchImpl: async () => {
        if (offline) throw new Error('fetch failed');
        return streamResponse(signedManifest, 200);
      },
      openExternal: async (url) => {
        openedUrls.push(url);
      }
    });

    const offlineState = await updater.checkForUpdates();
    expect(offlineState.status).toBe('error');

    offline = false;
    const onlineState = await updater.checkForUpdates();
    expect(onlineState.status).toBe('available');
    expect(onlineState.available?.mode).toBe('open_release');

    const openRes = await updater.openReleasePage();
    expect(openRes.ok).toBe(true);
    expect(openedUrls).toEqual([
      'https://github.com/cOkieeman/silent-snow/releases/tag/v0.9.9.4-v28.2'
    ]);
  });

  it('downloads and reconstructs Windows XLD1 delta when local EXE matches baseSha256', async () => {
    const tmp = makeTempDir();
    const portableDir = path.join(tmp, 'PortableDir');
    fs.mkdirSync(portableDir, { recursive: true });
    const portableExe = path.join(portableDir, '雪落无声_0.9.9.3_绿色便携版.exe');

    const oldExeBytes = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(90_000, 0x41)]);
    const newExeBytes = Buffer.concat([
      oldExeBytes.subarray(0, 45_000),
      Buffer.from('NEW-RELEASE-PATCHED-SEGMENT-0.9.9.4'),
      oldExeBytes.subarray(45_000)
    ]);
    fs.writeFileSync(portableExe, oldExeBytes);

    const patchBytes = delta(oldExeBytes, newExeBytes);
    const oldSha = digest(oldExeBytes);
    const newSha = digest(newExeBytes);
    const patchSha = digest(patchBytes);

    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: '增量更新测试',
      assets: {
        win: {
          file: 'Xueluo-0.9.9.4-Windows-x64.exe',
          size: newExeBytes.length,
          sha256: newSha,
          delta: {
            file: 'Xueluo-0.9.9.4-Windows-x64.xld',
            size: patchBytes.length,
            sha256: patchSha,
            baseSha256: oldSha
          }
        }
      }
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);

    const requestedUrls = [];
    const seenStates = [];
    const updater = createDesktopUpdater({
      platform: 'win32',
      isPackaged: true,
      currentVersion: '0.9.9.3',
      portableExePath: portableExe,
      localAppDataDir: path.join(tmp, 'local'),
      publicKeyPem,
      onStateChange: (s) => seenStates.push(s),
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        if (url.endsWith('/xueluo-update.json')) return streamResponse(signedManifest, 200);
        if (url.endsWith('/Xueluo-0.9.9.4-Windows-x64.xld')) return streamResponse(patchBytes, 200);
        throw new Error(`Unexpected full download when delta should succeed: ${url}`);
      }
    });

    const checked = await updater.checkForUpdates();
    expect(checked.status).toBe('available');
    expect(checked.available).toMatchObject({
      strategy: 'delta',
      downloadSize: patchBytes.length,
      fullSize: newExeBytes.length,
      fileName: 'Xueluo-0.9.9.4-Windows-x64.xld'
    });

    const dl = await updater.downloadUpdate();
    expect(dl.status).toBe('ready_to_apply');
    expect(dl.progress).toEqual({
      bytesReceived: newExeBytes.length,
      totalBytes: newExeBytes.length,
      percent: 100
    });
    expect(requestedUrls.some((u) => u.endsWith('.xld'))).toBe(true);
    expect(requestedUrls.some((u) => u.endsWith('.exe'))).toBe(false);
    expect(seenStates.some((s) => s.status === 'downloading' && s.progress?.totalBytes === patchBytes.length)).toBe(true);
    expect(seenStates.some((s) => s.status === 'patching' && s.progress?.totalBytes === newExeBytes.length)).toBe(true);
    // Original portable EXE must never be modified in place during delta reconstruction
    expect(digest(fs.readFileSync(portableExe))).toBe(oldSha);
  });

  it('falls back automatically to full Windows package when delta download or reconstruction fails', async () => {
    const tmp = makeTempDir();
    const portableDir = path.join(tmp, 'PortableDir');
    fs.mkdirSync(portableDir, { recursive: true });
    const portableExe = path.join(portableDir, '雪落无声.exe');

    const oldExeBytes = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(40_000, 0x33)]);
    const newExeBytes = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(40_500, 0x55)]);
    fs.writeFileSync(portableExe, oldExeBytes);

    const patchBytes = delta(oldExeBytes, newExeBytes);
    const oldSha = digest(oldExeBytes);
    const newSha = digest(newExeBytes);
    const patchSha = digest(patchBytes);

    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: '差分失败回退整包测试',
      assets: {
        win: {
          file: 'Xueluo-0.9.9.4-Windows-x64.exe',
          size: newExeBytes.length,
          sha256: newSha,
          delta: {
            file: 'Xueluo-0.9.9.4-Windows-x64.xld',
            size: patchBytes.length,
            sha256: patchSha,
            baseSha256: oldSha
          }
        }
      }
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);

    const requestedUrls = [];
    const seenStates = [];
    const updater = createDesktopUpdater({
      platform: 'win32',
      isPackaged: true,
      currentVersion: '0.9.9.3',
      portableExePath: portableExe,
      localAppDataDir: path.join(tmp, 'local'),
      publicKeyPem,
      onStateChange: (s) => seenStates.push(s),
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        if (url.endsWith('/xueluo-update.json')) return streamResponse(signedManifest, 200);
        if (url.endsWith('/Xueluo-0.9.9.4-Windows-x64.xld')) {
          return new Response('Not Found', { status: 404 });
        }
        if (url.endsWith('/Xueluo-0.9.9.4-Windows-x64.exe')) {
          return streamResponse(newExeBytes, 200);
        }
        throw new Error(`Unexpected URL: ${url}`);
      }
    });

    const checked = await updater.checkForUpdates();
    expect(checked.available?.strategy).toBe('delta');
    expect(checked.available?.downloadSize).toBe(patchBytes.length);

    const dl = await updater.downloadUpdate();
    expect(dl.status).toBe('ready_to_apply');
    expect(dl.available?.strategy).toBe('full');
    expect(dl.available?.downloadSize).toBe(newExeBytes.length);
    expect(dl.notice).toContain('完整安装包');
    expect(requestedUrls.some((u) => u.endsWith('.xld'))).toBe(true);
    expect(requestedUrls.some((u) => u.endsWith('.exe'))).toBe(true);
    expect(
      seenStates.some((s) => s.status === 'downloading' && s.available?.strategy === 'full' && s.progress?.totalBytes === newExeBytes.length)
    ).toBe(true);
  });

  it('falls back to full package if local portable EXE changes before delta patching', async () => {
    const tmp = makeTempDir();
    const portableDir = path.join(tmp, 'PortableDir');
    fs.mkdirSync(portableDir, { recursive: true });
    const portableExe = path.join(portableDir, '雪落无声.exe');

    const oldExeBytes = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(32_000, 0x22)]);
    const newExeBytes = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(32_400, 0x44)]);
    fs.writeFileSync(portableExe, oldExeBytes);

    const patchBytes = delta(oldExeBytes, newExeBytes);
    const oldSha = digest(oldExeBytes);
    const newSha = digest(newExeBytes);
    const patchSha = digest(patchBytes);

    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: '旧文件变动回退测试',
      assets: {
        win: {
          file: 'Xueluo-0.9.9.4-Windows-x64.exe',
          size: newExeBytes.length,
          sha256: newSha,
          delta: {
            file: 'Xueluo-0.9.9.4-Windows-x64.xld',
            size: patchBytes.length,
            sha256: patchSha,
            baseSha256: oldSha
          }
        }
      }
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);

    const requestedUrls = [];
    const updater = createDesktopUpdater({
      platform: 'win32',
      isPackaged: true,
      currentVersion: '0.9.9.3',
      portableExePath: portableExe,
      localAppDataDir: path.join(tmp, 'local'),
      publicKeyPem,
      fetchImpl: async (url) => {
        requestedUrls.push(url);
        if (url.endsWith('/xueluo-update.json')) return streamResponse(signedManifest, 200);
        if (url.endsWith('/Xueluo-0.9.9.4-Windows-x64.xld')) {
          // Mutate local EXE after check so baseSha256 no longer matches at patch time
          fs.writeFileSync(portableExe, Buffer.concat([Buffer.from('MZ'), Buffer.alloc(32_000, 0x99)]));
          return streamResponse(patchBytes, 200);
        }
        if (url.endsWith('/Xueluo-0.9.9.4-Windows-x64.exe')) return streamResponse(newExeBytes, 200);
        throw new Error(`Unexpected URL: ${url}`);
      }
    });

    const checked = await updater.checkForUpdates();
    expect(checked.available?.strategy).toBe('delta');

    const dl = await updater.downloadUpdate();
    expect(dl.status).toBe('ready_to_apply');
    expect(dl.available?.strategy).toBe('full');
    expect(dl.available?.downloadSize).toBe(newExeBytes.length);
    expect(requestedUrls.some((u) => u.endsWith('.xld'))).toBe(true);
    expect(requestedUrls.some((u) => u.endsWith('.exe'))).toBe(true);
  });

  it('waits for async spawn confirmation before quitting and keeps app alive on async spawn error', async () => {
    const tmp = makeTempDir();
    const portableDir = path.join(tmp, 'PortableDir');
    fs.mkdirSync(portableDir, { recursive: true });
    const portableExe = path.join(portableDir, '雪落无声.exe');
    fs.writeFileSync(portableExe, makeFakeExeBytes('old'));

    const newExeBytes = makeFakeExeBytes('new-v0994');
    const payload = {
      schema: 1,
      channel: 'stable',
      version: '0.9.9.4',
      tag: 'v0.9.9.4-v28.2',
      notes: 'spawn 异步错误处理测试',
      assets: {
        win: {
          file: 'Xueluo-0.9.9.4-Windows-x64.exe',
          size: newExeBytes.length,
          sha256: digest(newExeBytes)
        }
      }
    };
    const signedManifest = makeSignedEnvelope(payload, privateKey);

    let spawnMode = 'error';
    let unrefCalled = false;
    let quitCalled = false;
    const updater = createDesktopUpdater({
      platform: 'win32',
      isPackaged: true,
      currentVersion: '0.9.9.3',
      portableExePath: portableExe,
      localAppDataDir: path.join(tmp, 'local'),
      publicKeyPem,
      fetchImpl: async (url) => {
        if (url.endsWith('/xueluo-update.json')) return streamResponse(signedManifest, 200);
        return streamResponse(newExeBytes, 200);
      },
      spawnImpl: () => {
        const fakeChild = new EventEmitter();
        fakeChild.unref = () => {
          unrefCalled = true;
        };
        setImmediate(() => {
          if (spawnMode === 'error') {
            fakeChild.emit('error', new Error('EACCES: blocked by security software'));
          } else {
            fakeChild.emit('spawn');
          }
        });
        return fakeChild;
      },
      quitApp: () => {
        quitCalled = true;
      }
    });

    expect((await updater.checkForUpdates()).status).toBe('available');
    expect((await updater.downloadUpdate()).status).toBe('ready_to_apply');

    // 1. Async spawn error: must NOT unref or quit, must surface error
    const failRes = await updater.applyUpdate();
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain('EACCES');
    expect(unrefCalled).toBe(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(quitCalled).toBe(false);
    expect(updater.getStatus().status).toBe('error');

    // 2. Async spawn success: waits for 'spawn', calls unref, then quits
    spawnMode = 'spawn';
    const okRes = await updater.applyUpdate();
    expect(okRes).toEqual({ ok: true });
    expect(unrefCalled).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(quitCalled).toBe(true);
  });
});
