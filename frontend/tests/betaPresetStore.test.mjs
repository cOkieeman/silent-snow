import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createModelService } from '../../packages/engine/src/providers/index.ts';
import {
  createDesktopBetaPresetStore,
  planActiveConfigCleanupAfterClear,
  providerCredentialId
} from '../server/betaPresetStore.mjs';
import {
  encodeBuiltinProfilesPayload,
  toPublicBuiltinStatus
} from '../server/builtinModelLoader.mjs';
import { planMobileActiveConfigCleanup } from '../src/platform/capacitorNativeHost';

const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xueluo-beta-preset-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function makeFakeSafeStorage({ available = true, corruptReadback = false, failEncrypt = false } = {}) {
  const prefix = 'FAKE_DPAPI_SEAL:';
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => {
      if (failEncrypt) throw new Error('DPAPI encrypt failed');
      const masked = Buffer.from(prefix + plain, 'utf8').map((b) => b ^ 0x5c);
      return Buffer.from(masked);
    },
    decryptString: (buf) => {
      const unmasked = Buffer.from(buf).map((b) => b ^ 0x5c).toString('utf8');
      if (!unmasked.startsWith(prefix)) throw new Error('Invalid DPAPI payload');
      const raw = unmasked.slice(prefix.length);
      return corruptReadback ? `${raw}-corrupted` : raw;
    }
  };
}

function writeBundledPreset(frontendRoot, profiles) {
  const dir = path.join(frontendRoot, 'dist-electron');
  fs.mkdirSync(dir, { recursive: true });
  const encoded = JSON.stringify(encodeBuiltinProfilesPayload(profiles));
  fs.writeFileSync(path.join(dir, 'runtime-preset.bin'), encoded, 'utf8');
  return encoded;
}

function makeInMemorySecretStore() {
  const map = new Map();
  return {
    map,
    async get(key) {
      return map.has(key) ? map.get(key) : null;
    },
    async set(key, value) {
      map.set(key, value);
    },
    async delete(key) {
      map.delete(key);
    }
  };
}

describe('desktop betaPresetStore (fake credentials only)', () => {
  const fakeV1Profile = {
    id: 'fake_beta_v1',
    label: '假内测线路 V1',
    provider: 'openai_compatible',
    base_url: 'https://fixture-v1.invalid/v1',
    model: 'fake-model-v1',
    api_key: 'fake-only-key-v1',
    extractor_provider: 'openai_compatible',
    extractor_base_url: 'https://fixture-ext-v1.invalid/v1',
    extractor_model: 'fake-ext-v1',
    extractor_api_key: 'fake-only-ext-key-v1'
  };

  const fakeV2Profile = {
    id: 'fake_beta_v2',
    label: '假内测线路 V2',
    provider: 'openai_compatible',
    base_url: 'https://fixture-v2.invalid/v1',
    model: 'fake-model-v2',
    api_key: 'fake-only-key-v2'
  };

  it('persists only on confirmed update, survives clean upgrade and continuous updates, and never leaks plaintext', async () => {
    const dataDir = makeTempDir();
    const v1Root = makeTempDir();
    const v2CleanRoot = makeTempDir();
    const v3CleanRoot = makeTempDir();
    const safeStorage = makeFakeSafeStorage();

    writeBundledPreset(v1Root, [fakeV1Profile]);

    // 1. Packaged v1 with bundled key: reading status/profiles MUST NOT persist early
    const storeV1 = createDesktopBetaPresetStore({
      frontendRoot: v1Root,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage
    });
    expect(storeV1.loadEffectiveProfiles()).toMatchObject({
      source: 'bundled',
      hasBundled: true,
      bundledInvalid: false,
      hasPreserved: false
    });
    expect(storeV1.getBetaPreservationMode()).toBe('preserve_on_update');
    expect(fs.existsSync(storeV1.persistedPath)).toBe(false);

    // 2. User confirms update -> DPAPI encrypt + atomic write + readback verification succeeds
    const preserveV1 = await storeV1.preserveForUpdate();
    expect(preserveV1).toEqual({ ok: true, mode: 'preserved_from_bundled' });
    expect(fs.existsSync(storeV1.persistedPath)).toBe(true);

    const diskRaw = fs.readFileSync(storeV1.persistedPath, 'utf8');
    expect(diskRaw).not.toContain('fake-only-key-v1');
    expect(diskRaw).not.toContain('fake-only-ext-key-v1');
    expect(diskRaw).not.toContain('fake-model-v1');
    expect(diskRaw).not.toContain('fixture-v1.invalid');

    // 3. Upgraded to v2 clean package (no runtime-preset.bin) -> loads preserved beta route cleanly
    const storeV2 = createDesktopBetaPresetStore({
      frontendRoot: v2CleanRoot,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage
    });
    const loadedV2 = storeV2.loadEffectiveProfiles();
    expect(loadedV2.source).toBe('preserved');
    expect(loadedV2.hasBundled).toBe(false);
    expect(loadedV2.hasPreserved).toBe(true);
    expect(loadedV2.profiles).toHaveLength(1);
    expect(loadedV2.profiles[0]).toMatchObject(fakeV1Profile);
    expect(storeV2.getBetaPreservationMode()).toBe('already_preserved');

    const publicStatus = toPublicBuiltinStatus(loadedV2.profiles, null);
    expect(JSON.stringify(publicStatus)).not.toContain('fake-only-key-v1');
    expect(JSON.stringify(publicStatus)).not.toContain('fixture-v1.invalid');

    // 4. Continuous upgrade v2-clean -> v3-clean re-verifies preserved cache and keeps working
    expect(await storeV2.preserveForUpdate()).toEqual({ ok: true, mode: 'verified_existing' });

    const storeV3 = createDesktopBetaPresetStore({
      frontendRoot: v3CleanRoot,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage
    });
    const loadedV3 = storeV3.loadEffectiveProfiles();
    expect(loadedV3.source).toBe('preserved');
    expect(loadedV3.profiles[0]).toMatchObject(fakeV1Profile);
  });

  it('blocks replacement when bundled runtime-preset.bin exists on disk but fails to read or decode', async () => {
    const safeStorage = makeFakeSafeStorage();
    const corruptContents = [
      '',
      '{not-json',
      JSON.stringify({ v: 3, s: 'bad', iv: 'bad', tag: 'bad', d: 'bad' }),
      JSON.stringify({ v: 99, d: 'AAAA' })
    ];

    for (const content of corruptContents) {
      const dataDir = makeTempDir();
      const root = makeTempDir();
      fs.mkdirSync(path.join(root, 'dist-electron'), { recursive: true });
      fs.writeFileSync(path.join(root, 'dist-electron', 'runtime-preset.bin'), content, 'utf8');

      const store = createDesktopBetaPresetStore({
        frontendRoot: root,
        dataDir,
        isPackaged: true,
        platform: 'win32',
        safeStorage
      });

      expect(store.loadEffectiveProfiles()).toMatchObject({
        profiles: [],
        source: 'none',
        hasBundled: true,
        bundledInvalid: true
      });
      expect(store.getBetaPreservationMode()).toBe('preserve_on_update');

      const res = await store.preserveForUpdate();
      expect(res.ok).toBe(false);
      expect(res.error).toContain('解码失败');
    }
  });

  it('blocks update on safeStorage unavailable, encrypt error, or readback mismatch', async () => {
    const dataDir = makeTempDir();
    const v1Root = makeTempDir();
    writeBundledPreset(v1Root, [fakeV1Profile]);

    const noDpapi = createDesktopBetaPresetStore({
      frontendRoot: v1Root,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage: makeFakeSafeStorage({ available: false })
    });
    const res1 = await noDpapi.preserveForUpdate();
    expect(res1.ok).toBe(false);
    expect(res1.error).toContain('DPAPI');

    const encryptFail = createDesktopBetaPresetStore({
      frontendRoot: v1Root,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage: makeFakeSafeStorage({ failEncrypt: true })
    });
    expect((await encryptFail.preserveForUpdate()).ok).toBe(false);

    const badReadback = createDesktopBetaPresetStore({
      frontendRoot: v1Root,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage: makeFakeSafeStorage({ corruptReadback: true })
    });
    const res3 = await badReadback.preserveForUpdate();
    expect(res3.ok).toBe(false);
    expect(res3.error).toContain('阻止本次更新');
  });

  it('gives clean fresh installs zero built-in routes and keeps dev mode isolated from persisted cache', async () => {
    const dataDir = makeTempDir();
    const cleanRoot = makeTempDir();
    const safeStorage = makeFakeSafeStorage();

    // Clean fresh install
    const fresh = createDesktopBetaPresetStore({
      frontendRoot: cleanRoot,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage
    });
    expect(fresh.loadEffectiveProfiles()).toEqual({
      profiles: [],
      source: 'none',
      hasBundled: false,
      bundledInvalid: false,
      hasPreserved: false
    });
    expect(fresh.getBetaPreservationMode()).toBe('none');
    expect(await fresh.preserveForUpdate()).toEqual({ ok: true, mode: 'none' });

    // Persist a beta preset into dataDir, then check that dev mode (!isPackaged) NEVER reads it
    const betaRoot = makeTempDir();
    writeBundledPreset(betaRoot, [fakeV1Profile]);
    const betaPackaged = createDesktopBetaPresetStore({
      frontendRoot: betaRoot,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage
    });
    expect((await betaPackaged.preserveForUpdate()).ok).toBe(true);

    const devStore = createDesktopBetaPresetStore({
      frontendRoot: cleanRoot,
      dataDir,
      isPackaged: false,
      platform: 'win32',
      safeStorage
    });
    expect(devStore.loadEffectiveProfiles()).toEqual({
      profiles: [],
      source: 'none',
      hasBundled: false,
      bundledInvalid: false,
      hasPreserved: false
    });
    expect(devStore.getBetaPreservationMode()).toBe('none');
  });

  it('prefers newer bundled preset over older cache and refreshes cache on update', async () => {
    const dataDir = makeTempDir();
    const v1Root = makeTempDir();
    const v2BundledRoot = makeTempDir();
    const v3CleanRoot = makeTempDir();
    const safeStorage = makeFakeSafeStorage();

    writeBundledPreset(v1Root, [fakeV1Profile]);
    const storeV1 = createDesktopBetaPresetStore({
      frontendRoot: v1Root,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage
    });
    expect((await storeV1.preserveForUpdate()).ok).toBe(true);

    // Install newer bundled beta build (v2) -> immediately overrides old v1 cache
    writeBundledPreset(v2BundledRoot, [fakeV2Profile]);
    const storeV2Bundled = createDesktopBetaPresetStore({
      frontendRoot: v2BundledRoot,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage
    });
    const loadedV2 = storeV2Bundled.loadEffectiveProfiles();
    expect(loadedV2.source).toBe('bundled');
    expect(loadedV2.profiles[0]).toMatchObject(fakeV2Profile);

    // Updating from newer bundled build refreshes the persisted cache to v2
    expect(await storeV2Bundled.preserveForUpdate()).toEqual({
      ok: true,
      mode: 'preserved_from_bundled'
    });

    const storeV3Clean = createDesktopBetaPresetStore({
      frontendRoot: v3CleanRoot,
      dataDir,
      isPackaged: true,
      platform: 'win32',
      safeStorage
    });
    expect(storeV3Clean.loadEffectiveProfiles().profiles[0]).toMatchObject(fakeV2Profile);
  });

  it('warns and blocks auto-preserve on macOS packaged bundled beta builds', async () => {
    const dataDir = makeTempDir();
    const macRoot = makeTempDir();
    writeBundledPreset(macRoot, [fakeV1Profile]);

    const macStore = createDesktopBetaPresetStore({
      frontendRoot: macRoot,
      dataDir,
      isPackaged: true,
      platform: 'darwin',
      safeStorage: makeFakeSafeStorage()
    });
    expect(macStore.getBetaPreservationMode()).toBe('mac_unsupported');
    const res = await macStore.preserveForUpdate();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('macOS');
  });
});

describe('per-slot secret-verified cleanup against real @xueluo/engine ModelService semantics', () => {
  const betaProfile = {
    id: 'fake_beta_pair',
    label: '假内测双槽线路',
    provider: 'openai_compatible',
    base_url: 'https://fixture-writer.invalid/v1',
    model: 'fake-writer-model',
    api_key: 'fake-beta-writer-secret',
    extractor_provider: 'openai_compatible',
    extractor_base_url: 'https://fixture-extractor.invalid/v1',
    extractor_model: 'fake-extractor-model',
    extractor_api_key: 'fake-beta-extractor-secret'
  };

  const planners = [
    { name: 'Desktop (betaPresetStore)', plan: planActiveConfigCleanupAfterClear },
    { name: 'Mobile (capacitorNativeHost)', plan: planMobileActiveConfigCleanup }
  ];

  for (const { name, plan } of planners) {
    describe(name, () => {
      it('NEVER deletes user-entered writer or extractor keys on the EXACT SAME endpoint and model', async () => {
        const secrets = makeInMemorySecretStore();
        const modelService = createModelService(
          { request: async () => ({ status: 200, headers: {}, text: '{}' }) },
          secrets
        );
        const saved = await modelService.save(
          {
            provider: betaProfile.provider,
            base_url: betaProfile.base_url,
            model: betaProfile.model,
            api_key: 'user-own-same-endpoint-writer-key',
            extractor_provider: betaProfile.extractor_provider,
            extractor_base_url: betaProfile.extractor_base_url,
            extractor_model: betaProfile.extractor_model,
            extractor_api_key: 'user-own-same-endpoint-extractor-key',
            timeout_seconds: 90
          },
          null
        );

        const cleanup = await plan({
          currentConfig: saved,
          previousProfiles: [betaProfile],
          hadUnreadablePreserved: false,
          readSecret: (id) => secrets.get(id)
        });

        expect(cleanup.shouldSave).toBe(false);
        expect(cleanup.clearedWriterKey).toBe(false);
        expect(cleanup.clearedExtractorKey).toBe(false);
        expect(cleanup.keptCurrentConfig).toBe(true);
        expect(cleanup.unverifiable).toBe(false);
        expect(cleanup.message).toContain('完整保留');

        expect(
          await secrets.get(providerCredentialId(betaProfile.provider, betaProfile.base_url, 'model'))
        ).toBe('user-own-same-endpoint-writer-key');
        expect(
          await secrets.get(
            providerCredentialId(betaProfile.extractor_provider, betaProfile.extractor_base_url, 'extractor')
          )
        ).toBe('user-own-same-endpoint-extractor-key');
      });

      it('clears ONLY beta writer key while preserving user-entered separate extractor key', async () => {
        const secrets = makeInMemorySecretStore();
        const modelService = createModelService(
          { request: async () => ({ status: 200, headers: {}, text: '{}' }) },
          secrets
        );
        const saved = await modelService.save(
          {
            provider: betaProfile.provider,
            base_url: betaProfile.base_url,
            model: betaProfile.model,
            api_key: betaProfile.api_key,
            extractor_provider: betaProfile.extractor_provider,
            extractor_base_url: betaProfile.extractor_base_url,
            extractor_model: betaProfile.extractor_model,
            extractor_api_key: 'user-own-extractor-key',
            timeout_seconds: 90
          },
          null
        );

        const cleanup = await plan({
          currentConfig: saved,
          previousProfiles: [betaProfile],
          hadUnreadablePreserved: false,
          readSecret: (id) => secrets.get(id)
        });

        expect(cleanup.shouldSave).toBe(true);
        expect(cleanup.clearedWriterKey).toBe(true);
        expect(cleanup.clearedExtractorKey).toBe(false);
        expect(cleanup.keptCurrentConfig).toBe(true);
        expect(cleanup.message).toContain('其余配置与密钥已保留');

        const after = await modelService.save(cleanup.patch, saved);
        expect(after.has_api_key).toBe(false);
        expect(after.has_extractor_api_key).toBe(true);
        expect(
          await secrets.get(providerCredentialId(betaProfile.provider, betaProfile.base_url, 'model'))
        ).toBeNull();
        expect(
          await secrets.get(
            providerCredentialId(betaProfile.extractor_provider, betaProfile.extractor_base_url, 'extractor')
          )
        ).toBe('user-own-extractor-key');
      });

      it('clears ONLY beta extractor key while preserving user-entered writer key on same endpoint', async () => {
        const secrets = makeInMemorySecretStore();
        const modelService = createModelService(
          { request: async () => ({ status: 200, headers: {}, text: '{}' }) },
          secrets
        );
        const saved = await modelService.save(
          {
            provider: betaProfile.provider,
            base_url: betaProfile.base_url,
            model: betaProfile.model,
            api_key: 'user-own-writer-key',
            extractor_provider: betaProfile.extractor_provider,
            extractor_base_url: betaProfile.extractor_base_url,
            extractor_model: betaProfile.extractor_model,
            extractor_api_key: betaProfile.extractor_api_key,
            timeout_seconds: 90
          },
          null
        );

        const cleanup = await plan({
          currentConfig: saved,
          previousProfiles: [betaProfile],
          hadUnreadablePreserved: false,
          readSecret: (id) => secrets.get(id)
        });

        expect(cleanup.shouldSave).toBe(true);
        expect(cleanup.clearedWriterKey).toBe(false);
        expect(cleanup.clearedExtractorKey).toBe(true);
        expect(cleanup.keptCurrentConfig).toBe(true);
        expect(cleanup.message).toContain('其余配置与密钥已保留');

        const after = await modelService.save(cleanup.patch, saved);
        expect(after.has_api_key).toBe(true);
        expect(after.has_extractor_api_key).toBeUndefined();
        expect(
          await secrets.get(providerCredentialId(betaProfile.provider, betaProfile.base_url, 'model'))
        ).toBe('user-own-writer-key');
        expect(
          await secrets.get(
            providerCredentialId(betaProfile.extractor_provider, betaProfile.extractor_base_url, 'extractor')
          )
        ).toBeNull();
      });

      it('clears BOTH writer and extractor when both keys are verified as beta credentials', async () => {
        const secrets = makeInMemorySecretStore();
        const modelService = createModelService(
          { request: async () => ({ status: 200, headers: {}, text: '{}' }) },
          secrets
        );
        const saved = await modelService.save(
          {
            provider: betaProfile.provider,
            base_url: betaProfile.base_url,
            model: betaProfile.model,
            api_key: betaProfile.api_key,
            extractor_provider: betaProfile.extractor_provider,
            extractor_base_url: betaProfile.extractor_base_url,
            extractor_model: betaProfile.extractor_model,
            extractor_api_key: betaProfile.extractor_api_key,
            timeout_seconds: 90
          },
          null
        );

        const cleanup = await plan({
          currentConfig: saved,
          previousProfiles: [betaProfile],
          hadUnreadablePreserved: false,
          readSecret: (id) => secrets.get(id)
        });

        expect(cleanup.shouldSave).toBe(true);
        expect(cleanup.clearedWriterKey).toBe(true);
        expect(cleanup.clearedExtractorKey).toBe(true);
        expect(cleanup.keptCurrentConfig).toBe(false);

        const after = await modelService.save(cleanup.patch, saved);
        expect(after.has_api_key).toBe(false);
        expect(after.has_extractor_api_key).toBeUndefined();
        expect(secrets.map.size).toBe(0);
      });

      it('preserves active config and reports clearly when origin cannot be verified (unreadable preset or locked secret store)', async () => {
        const secrets = makeInMemorySecretStore();
        const modelService = createModelService(
          { request: async () => ({ status: 200, headers: {}, text: '{}' }) },
          secrets
        );
        const saved = await modelService.save(
          {
            provider: betaProfile.provider,
            base_url: betaProfile.base_url,
            model: betaProfile.model,
            api_key: betaProfile.api_key,
            timeout_seconds: 90
          },
          null
        );

        // Case 1: preserved preset was unreadable
        const res1 = await plan({
          currentConfig: saved,
          previousProfiles: [],
          hadUnreadablePreserved: true,
          readSecret: (id) => secrets.get(id)
        });
        expect(res1.shouldSave).toBe(false);
        expect(res1.unverifiable).toBe(true);
        expect(res1.keptCurrentConfig).toBe(true);
        expect(res1.message).toContain('无法确认当前配置来源');

        // Case 2: secret store throws / locked
        const res2 = await plan({
          currentConfig: saved,
          previousProfiles: [betaProfile],
          hadUnreadablePreserved: false,
          readSecret: async () => {
            throw new Error('vault locked');
          }
        });
        expect(res2.shouldSave).toBe(false);
        expect(res2.unverifiable).toBe(true);
        expect(res2.keptCurrentConfig).toBe(true);
        expect(res2.message).toContain('无法确认当前配置来源');
        expect(
          await secrets.get(providerCredentialId(betaProfile.provider, betaProfile.base_url, 'model'))
        ).toBe(betaProfile.api_key);
      });
    });
  }
});
