import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import {
  decodeBuiltinProfilesPayload,
  loadBuiltinProfiles
} from './builtinModelLoader.mjs';

export const PRESERVED_BETA_PRESET_FILENAME = 'preserved-beta-preset.dpapi.json';
const MAX_PRESET_BYTES = 512 * 1024;

/**
 * Normalizes a provider base URL identically to `packages/engine/src/providers/index.ts`.
 */
export function normalizeProviderBaseUrl(value) {
  try {
    return new URL(String(value || '')).toString().replace(/\/+$/, '');
  } catch {
    return String(value || '').trim().replace(/\/+$/, '');
  }
}

/**
 * Computes the exact SecretStore key used by `packages/engine/src/providers/index.ts`.
 */
export function providerCredentialId(provider, baseUrl, slot) {
  return `xueluo.${slot}.${provider}.${encodeURIComponent(normalizeProviderBaseUrl(baseUrl))}`;
}

/**
 * Verifies writer and extractor credentials independently against the actual native SecretStore
 * values and the cleared preserved beta profiles before deciding whether any active key can be cleared.
 *
 * Security & user-data invariants:
 * - NEVER clears a user-entered writer key or extractor key, even on the exact same endpoint/model.
 * - Verifies writer (`xueluo.model.<provider>.<url>`) and extractor (`xueluo.extractor.<provider>.<url>`)
 *   slots independently by exact secret match against `previousProfiles`.
 * - If secret verification cannot run or preserved profiles were unreadable (`hadUnreadablePreserved`),
 *   NEVER clears the active configuration; clears only the preserved preset list and reports clearly.
 */
export async function planActiveConfigCleanupAfterClear({
  currentConfig,
  previousProfiles,
  hadUnreadablePreserved = false,
  readSecret
}) {
  const hasAnyActiveKey = Boolean(
    currentConfig?.has_api_key || currentConfig?.has_extractor_api_key
  );
  const profiles = Array.isArray(previousProfiles) ? previousProfiles : [];

  if (!currentConfig || !hasAnyActiveKey) {
    return {
      shouldSave: false,
      patch: null,
      clearedWriterKey: false,
      clearedExtractorKey: false,
      keptCurrentConfig: false,
      unverifiable: false,
      message: '已清除本机保留的内测线路。'
    };
  }

  if (hadUnreadablePreserved || profiles.length === 0 || typeof readSecret !== 'function') {
    return {
      shouldSave: false,
      patch: null,
      clearedWriterKey: false,
      clearedExtractorKey: false,
      keptCurrentConfig: true,
      unverifiable: true,
      message: '已清除本机保留的内测线路列表；因无法确认当前配置来源，已保留你当前的模型配置与密钥。'
    };
  }

  const curWriterBase = normalizeProviderBaseUrl(currentConfig.base_url);
  const curExtBase = currentConfig.extractor_base_url
    ? normalizeProviderBaseUrl(currentConfig.extractor_base_url)
    : null;
  const curExtProvider = curExtBase
    ? currentConfig.extractor_provider || currentConfig.provider
    : null;

  let unverifiable = false;
  let clearWriterKey = false;
  let matchedWriterProfile = null;

  if (currentConfig.has_api_key && currentConfig.provider && currentConfig.base_url) {
    const writerCredId = providerCredentialId(currentConfig.provider, currentConfig.base_url, 'model');
    let storedWriterKey = null;
    try {
      storedWriterKey = await readSecret(writerCredId);
    } catch {
      unverifiable = true;
    }
    if (!unverifiable && typeof storedWriterKey === 'string' && storedWriterKey.length > 0) {
      const matched = profiles.find(
        (p) =>
          p.provider === currentConfig.provider &&
          normalizeProviderBaseUrl(p.base_url) === curWriterBase &&
          p.model === currentConfig.model &&
          typeof p.api_key === 'string' &&
          p.api_key === storedWriterKey
      );
      if (matched) {
        clearWriterKey = true;
        matchedWriterProfile = matched;
      }
    }
  }

  let clearExtractorKey = false;
  let hasIndependentUserExtractorKey = false;

  if (curExtBase && curExtProvider && currentConfig.has_extractor_api_key) {
    const extCredId = providerCredentialId(curExtProvider, curExtBase, 'extractor');
    let storedExtKey = null;
    let extReadFailed = false;
    try {
      storedExtKey = await readSecret(extCredId);
    } catch {
      extReadFailed = true;
      unverifiable = true;
    }
    if (!extReadFailed && typeof storedExtKey === 'string' && storedExtKey.length > 0) {
      const matchedExt = profiles.find(
        (p) =>
          Boolean(p.extractor_base_url) &&
          (p.extractor_provider || p.provider) === curExtProvider &&
          normalizeProviderBaseUrl(p.extractor_base_url) === curExtBase &&
          (!p.extractor_model || p.extractor_model === currentConfig.extractor_model) &&
          typeof p.extractor_api_key === 'string' &&
          p.extractor_api_key === storedExtKey
      );
      if (matchedExt) {
        clearExtractorKey = true;
      } else {
        hasIndependentUserExtractorKey = true;
      }
    }
  }

  if (!clearWriterKey && !clearExtractorKey) {
    return {
      shouldSave: false,
      patch: null,
      clearedWriterKey: false,
      clearedExtractorKey: false,
      keptCurrentConfig: true,
      unverifiable,
      message: unverifiable
        ? '已清除本机保留的内测线路列表；因无法确认当前配置来源，已保留你当前的模型配置与密钥。'
        : '已清除本机保留的内测线路列表；当前使用的是自定义配置与密钥，已完整保留。'
    };
  }

  // Only clear shared (same-endpoint, no independent key) extractor_model if it came from the cleared beta writer.
  const clearSharedExtractorModel = Boolean(
    clearWriterKey &&
      !curExtBase &&
      matchedWriterProfile?.extractor_model &&
      currentConfig.extractor_model === matchedWriterProfile.extractor_model
  );
  const clearSharedSameEndpointExtractor = Boolean(
    clearWriterKey &&
      !clearExtractorKey &&
      !hasIndependentUserExtractorKey &&
      curExtBase &&
      curExtBase === curWriterBase &&
      curExtProvider === currentConfig.provider &&
      matchedWriterProfile?.extractor_base_url &&
      normalizeProviderBaseUrl(matchedWriterProfile.extractor_base_url) === curExtBase &&
      !matchedWriterProfile.extractor_api_key
  );

  const shouldDropExtractor = clearExtractorKey || clearSharedSameEndpointExtractor;

  const patch = {
    provider: currentConfig.provider,
    base_url: currentConfig.base_url,
    model: currentConfig.model,
    timeout_seconds: currentConfig.timeout_seconds ?? 90,
    ...(clearWriterKey ? { api_key: null } : {}),
    ...(shouldDropExtractor
      ? {
          extractor_model: null,
          extractor_provider: null,
          extractor_base_url: null,
          extractor_api_key: null
        }
      : {
          ...(clearSharedExtractorModel
            ? { extractor_model: null }
            : currentConfig.extractor_model !== undefined
              ? { extractor_model: currentConfig.extractor_model }
              : {}),
          ...(currentConfig.extractor_base_url !== undefined
            ? { extractor_base_url: currentConfig.extractor_base_url }
            : {}),
          ...(currentConfig.extractor_provider !== undefined
            ? { extractor_provider: currentConfig.extractor_provider }
            : {})
        })
  };

  const keptOtherSlot =
    (clearWriterKey && !shouldDropExtractor && Boolean(currentConfig.has_extractor_api_key)) ||
    (!clearWriterKey && shouldDropExtractor && Boolean(currentConfig.has_api_key));

  const message = keptOtherSlot
    ? unverifiable
      ? '已清除本机保留的内测线路及已确认的内测密钥；其余无法确认或自定义的配置与密钥已保留。'
      : '已清除本机保留的内测线路及对应的内测密钥；你自行填写的其余配置与密钥已保留。'
    : '已清除本机保留的内测线路及对应密钥，请改用自定义 API。';

  return {
    shouldSave: true,
    patch,
    clearedWriterKey: clearWriterKey,
    clearedExtractorKey: clearExtractorKey,
    keptCurrentConfig: keptOtherSlot,
    unverifiable,
    message
  };
}

function parseValidatedPresetRaw(rawText) {
  if (
    typeof rawText !== 'string' ||
    !rawText.trim() ||
    Buffer.byteLength(rawText, 'utf8') > MAX_PRESET_BYTES
  ) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawText);
    const profiles = decodeBuiltinProfilesPayload(parsed);
    if (!profiles.length) return null;
    return { rawText, parsed, profiles };
  } catch {
    return null;
  }
}

/**
 * Manages secure local persistence of bundled beta built-in model presets across clean updates.
 *
 * Security invariants:
 * - Only operates on trusted packaged builds (`isPackaged === true`). Development mode NEVER reads
 *   real persisted user caches.
 * - If a bundled `runtime-preset.bin` exists on disk but fails to read or decode, `preserveForUpdate`
 *   strictly FAILS CLOSED and blocks replacement (never silently treats it as a clean build).
 * - Preserves the original encrypted `runtime-preset.bin` envelope and wraps it with an additional
 *   layer of OS user-bound encryption via Electron `safeStorage` (Windows DPAPI).
 * - Persists ONLY when explicitly requested during user-confirmed update (`preserveForUpdate`),
 *   using atomic temp-file write + rename + mandatory readback decrypt comparison.
 * - Priority: bundled `dist-electron/runtime-preset.bin` ALWAYS takes precedence over old cache;
 *   updating from a newer bundled build refreshes the persisted cache atomically.
 * - NEVER exposes plaintext credentials or raw envelopes to renderer IPC or network.
 */
export function createDesktopBetaPresetStore({
  frontendRoot,
  dataDir,
  isPackaged = false,
  platform = process.platform,
  safeStorage = null
}) {
  const bundledPath = path.join(frontendRoot, 'dist-electron', 'runtime-preset.bin');
  const persistedPath = path.join(dataDir, PRESERVED_BETA_PRESET_FILENAME);

  function canUseOsSafeStorage() {
    try {
      if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function') return false;
      if (!safeStorage.isEncryptionAvailable()) return false;
      if (
        platform === 'linux' &&
        typeof safeStorage.getSelectedStorageBackend === 'function' &&
        safeStorage.getSelectedStorageBackend() === 'basic_text'
      ) {
        return false;
      }
      return (
        typeof safeStorage.encryptString === 'function' &&
        typeof safeStorage.decryptString === 'function'
      );
    } catch {
      return false;
    }
  }

  function hasBundledPresetFile() {
    if (!isPackaged) return false;
    try {
      fs.lstatSync(bundledPath);
      return true;
    } catch {
      return false;
    }
  }

  function readBundledEnvelope() {
    if (!isPackaged || !hasBundledPresetFile()) return null;
    try {
      const stat = fs.lstatSync(bundledPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > MAX_PRESET_BYTES) {
        return null;
      }
      const rawText = fs.readFileSync(bundledPath, 'utf8');
      return parseValidatedPresetRaw(rawText);
    } catch {
      return null;
    }
  }

  function hasPersistedFile() {
    if (!isPackaged) return false;
    try {
      fs.lstatSync(persistedPath);
      return true;
    } catch {
      return false;
    }
  }

  function readPersistedEnvelope() {
    if (!isPackaged || !hasPersistedFile()) return null;
    if (!canUseOsSafeStorage()) return null;
    try {
      const stat = fs.lstatSync(persistedPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > MAX_PRESET_BYTES * 2) {
        return null;
      }
      const outerText = fs.readFileSync(persistedPath, 'utf8');
      const outer = JSON.parse(outerText);
      if (!outer || outer.v !== 1 || outer.enc !== 'safeStorage' || typeof outer.d !== 'string') {
        return null;
      }
      const decrypted = safeStorage.decryptString(Buffer.from(outer.d, 'base64'));
      return parseValidatedPresetRaw(decrypted);
    } catch {
      return null;
    }
  }

  /**
   * Resolves active built-in profiles for ALL Electron host entry points.
   * Priority:
   * - Dev (`!isPackaged`): `.env.builtin.local` via `loadBuiltinProfiles`, NEVER reads persisted cache.
   * - Packaged (`isPackaged`): bundled `runtime-preset.bin` first, then DPAPI-persisted cache.
   */
  function loadEffectiveProfiles() {
    if (!isPackaged) {
      const devProfiles = loadBuiltinProfiles(frontendRoot);
      return {
        profiles: devProfiles,
        source: devProfiles.length > 0 ? 'dev' : 'none',
        hasBundled: false,
        bundledInvalid: false,
        hasPreserved: false
      };
    }

    const bundledExists = hasBundledPresetFile();
    const persistedPresent = hasPersistedFile();
    if (bundledExists) {
      const bundled = readBundledEnvelope();
      if (bundled) {
        return {
          profiles: bundled.profiles,
          source: 'bundled',
          hasBundled: true,
          bundledInvalid: false,
          hasPreserved: persistedPresent
        };
      }
      // Bundled preset file exists on disk but failed to read/decode:
      // do not silently fall back to an older cache or pretend this is a clean package.
      return {
        profiles: [],
        source: 'none',
        hasBundled: true,
        bundledInvalid: true,
        hasPreserved: persistedPresent
      };
    }

    const persisted = readPersistedEnvelope();
    if (persisted) {
      return {
        profiles: persisted.profiles,
        source: 'preserved',
        hasBundled: false,
        bundledInvalid: false,
        hasPreserved: true
      };
    }

    return {
      profiles: [],
      source: 'none',
      hasBundled: false,
      bundledInvalid: false,
      hasPreserved: persistedPresent
    };
  }

  /**
   * Public beta preservation indicator for UpdateDialog and updater guard.
   */
  function getBetaPreservationMode() {
    if (!isPackaged) return 'none';
    if (hasBundledPresetFile()) {
      if (platform === 'darwin') return 'mac_unsupported';
      return 'preserve_on_update';
    }
    if (hasPersistedFile()) {
      return 'already_preserved';
    }
    return 'none';
  }

  /**
   * Called strictly when the user confirms an update (and re-verified before replacement).
   * Fails closed on ANY error — including a present-but-corrupted bundled `runtime-preset.bin`.
   */
  async function preserveForUpdate() {
    if (!isPackaged) {
      return { ok: true, mode: 'none' };
    }

    if (hasBundledPresetFile()) {
      if (platform === 'darwin') {
        return {
          ok: false,
          error: '当前为 macOS 内测带 Key 版本，暂无法自动保留内置线路，请勿直接覆盖现有应用。'
        };
      }
      const bundled = readBundledEnvelope();
      if (!bundled) {
        return {
          ok: false,
          error: '检测到内置内测线路文件但读取或解码失败，已阻止本次更新以避免线路丢失。'
        };
      }
      if (!canUseOsSafeStorage()) {
        return {
          ok: false,
          error: '系统安全加密存储（DPAPI）不可用，无法安全保留内置内测线路，已阻止本次更新。'
        };
      }

      let tmpPath = null;
      try {
        const encryptedBuf = safeStorage.encryptString(bundled.rawText);
        if (!Buffer.isBuffer(encryptedBuf) || encryptedBuf.length === 0) {
          throw new Error('加密结果为空');
        }
        const record = JSON.stringify({
          v: 1,
          enc: 'safeStorage',
          d: encryptedBuf.toString('base64'),
          savedAt: new Date().toISOString()
        });

        await fsp.mkdir(dataDir, { recursive: true });
        tmpPath = `${persistedPath}.${randomUUID()}.tmp`;
        await fsp.writeFile(tmpPath, record, { flag: 'wx', mode: 0o600, flush: true });
        await fsp.rename(tmpPath, persistedPath);
        tmpPath = null;

        // Mandatory readback + decrypt byte-for-byte comparison
        const diskText = await fsp.readFile(persistedPath, 'utf8');
        const parsedDisk = JSON.parse(diskText);
        if (
          !parsedDisk ||
          parsedDisk.v !== 1 ||
          parsedDisk.enc !== 'safeStorage' ||
          typeof parsedDisk.d !== 'string'
        ) {
          throw new Error('回读格式异常');
        }
        const decryptedBack = safeStorage.decryptString(Buffer.from(parsedDisk.d, 'base64'));
        if (decryptedBack !== bundled.rawText) {
          throw new Error('回读内容比对不一致');
        }
        const verified = parseValidatedPresetRaw(decryptedBack);
        if (!verified || verified.profiles.length !== bundled.profiles.length) {
          throw new Error('回读线路解码校验失败');
        }

        return { ok: true, mode: 'preserved_from_bundled' };
      } catch {
        return {
          ok: false,
          error: '无法安全加密保存并验证内置内测线路，已阻止本次更新以避免线路丢失。'
        };
      } finally {
        if (tmpPath) {
          await fsp.rm(tmpPath, { force: true }).catch(() => {});
        }
      }
    }

    // Clean build running on previously preserved beta routes: verify cache stays intact before update
    if (hasPersistedFile()) {
      const persisted = readPersistedEnvelope();
      if (!persisted) {
        return {
          ok: false,
          error: '本机保留的内测线路读取校验失败，已阻止本次更新。如需继续，请先在设置中清除保留线路。'
        };
      }
      return { ok: true, mode: 'verified_existing' };
    }

    return { ok: true, mode: 'none' };
  }

  async function clearPreserved() {
    const hadFile = hasPersistedFile();
    const persisted = readPersistedEnvelope();
    const previousProfiles = persisted?.profiles ?? [];
    const hadUnreadablePreserved = hadFile && !persisted;
    await fsp.rm(persistedPath, { force: true }).catch(() => {});
    return { cleared: true, previousProfiles, hadUnreadablePreserved };
  }

  return {
    persistedPath,
    bundledPath,
    loadEffectiveProfiles,
    getBetaPreservationMode,
    preserveForUpdate,
    clearPreserved
  };
}
