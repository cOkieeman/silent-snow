import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Loads optional build-time / local-private built-in model configurations
 * strictly inside the trusted local host (Electron main process or Vite Node host).
 *
 * Supports both legacy single-slot (`XUELUO_BUILTIN_*`) and multi-slot
 * (`XUELUO_BUILTIN_2_*` .. `XUELUO_BUILTIN_9_*`) profiles.
 *
 * SECURITY RULE: NEVER return `api_key` or raw `base_url` credentials to the renderer UI.
 */

const VALID_PROVIDERS = new Set(['openai_compatible', 'gemini', 'anthropic']);

export function parseEnvFile(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function normalizeTimeoutSeconds(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) return undefined;
  const rounded = Math.round(num);
  return rounded >= 10 && rounded <= 300 ? rounded : undefined;
}

function normalizeEntry(raw, fallbackIndex = 1) {
  if (!raw || typeof raw !== 'object') return null;
  const provider = VALID_PROVIDERS.has(raw.provider) ? raw.provider : 'openai_compatible';
  const base_url = String(raw.base_url || '').trim().replace(/\/+$/, '');
  const model = String(raw.model || '').trim();
  const api_key = String(raw.api_key || '').trim();
  if (!base_url || !model || !api_key) return null;

  const defaultLabel = fallbackIndex === 1 ? '内置体验模型' : `内置体验线路 ${fallbackIndex}`;
  const label = String(raw.label || defaultLabel).trim() || defaultLabel;
  const rawId = String(raw.id || `builtin_${fallbackIndex}`)
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  const id = rawId || `builtin_${fallbackIndex}`;
  const extractor_model = String(raw.extractor_model || '').trim() || undefined;
  const rawExtProvider = String(raw.extractor_provider || '').trim();
  const extractor_provider = VALID_PROVIDERS.has(rawExtProvider) ? rawExtProvider : undefined;
  const extractor_base_url = String(raw.extractor_base_url || '').trim().replace(/\/+$/, '') || undefined;
  const extractor_api_key = String(raw.extractor_api_key || '').trim() || undefined;
  const extractor_from = String(raw.extractor_from || '').trim() || undefined;
  const timeout_seconds = normalizeTimeoutSeconds(raw.timeout_seconds);
  const is_default = Boolean(raw.is_default);

  return {
    id,
    label,
    provider,
    base_url,
    model,
    api_key,
    ...(extractor_model ? { extractor_model } : {}),
    ...(extractor_provider ? { extractor_provider } : {}),
    ...(extractor_base_url ? { extractor_base_url } : {}),
    ...(extractor_api_key ? { extractor_api_key } : {}),
    ...(extractor_from ? { extractor_from } : {}),
    ...(timeout_seconds !== undefined ? { timeout_seconds } : {}),
    ...(is_default ? { is_default: true } : {})
  };
}

function decodeLegacyMask(bytes) {
  const out = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    out[i] = bytes[i] ^ ((0x5a + (i * 17)) & 0xff);
  }
  return out;
}

// Shared offline envelope with the Web Crypto reader in capacitorNativeHost.ts.
// The seed travels with the client. Each artifact gets its own salt and IV.
function derivePresetKey(salt) {
  const seed = ['autumn/47', 'paper.19', 'north-82', 'ink:36'].join('|');
  return hkdfSync('sha256', Buffer.from(seed, 'utf8'), salt, 'runtime-preset/v3', 32);
}

export function encodeBuiltinProfilesPayload(profiles) {
  const list = Array.isArray(profiles) ? profiles : profiles ? [profiles] : [];
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derivePresetKey(salt), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({ profiles: list }), 'utf8'),
    cipher.final()
  ]);
  return {
    v: 3,
    s: salt.toString('base64'),
    iv: iv.toString('base64'),
    d: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64')
  };
}

export function encodeBuiltinPayload(entry) {
  return encodeBuiltinProfilesPayload(entry);
}

function readPresetBytes(encoded, length) {
  if (typeof encoded !== 'string') throw new Error('Invalid preset field');
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length || bytes.toString('base64') !== encoded || (length && bytes.length !== length)) {
    throw new Error('Invalid preset field');
  }
  return bytes;
}

function decryptPreset(obj) {
  const salt = readPresetBytes(obj.s, 16);
  const iv = readPresetBytes(obj.iv, 12);
  const tag = readPresetBytes(obj.tag, 16);
  const ciphertext = readPresetBytes(obj.d);
  const decipher = createDecipheriv('aes-256-gcm', derivePresetKey(salt), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function decodeBuiltinProfilesPayload(obj) {
  if (!obj || typeof obj.d !== 'string' || ![1, 2, 3].includes(obj.v)) return [];
  try {
    const plain = obj.v === 3
      ? decryptPreset(obj)
      : decodeLegacyMask(Buffer.from(obj.d, 'base64')).toString('utf8');
    const parsed = JSON.parse(plain);
    if (obj.v === 1) {
      const single = normalizeEntry(parsed, 1);
      return single ? [single] : [];
    }
    const rawList = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.profiles)
        ? parsed.profiles
        : [];
    const seenIds = new Set();
    const out = [];
    for (let i = 0; i < rawList.length; i += 1) {
      const item = normalizeEntry(rawList[i], i + 1);
      if (!item) continue;
      let uniqueId = item.id;
      let suffix = 2;
      while (seenIds.has(uniqueId)) {
        uniqueId = `${item.id}_${suffix}`;
        suffix += 1;
      }
      seenIds.add(uniqueId);
      out.push({ ...item, id: uniqueId });
    }
    return out;
  } catch {
    return [];
  }
}

export function decodeBuiltinPayload(obj) {
  return decodeBuiltinProfilesPayload(obj)[0] ?? null;
}

function extractSlotFromEnv(env, prefix, fallbackIndex) {
  return normalizeEntry(
    {
      id: env[`${prefix}ID`] || `builtin_${fallbackIndex}`,
      label: env[`${prefix}LABEL`],
      provider: env[`${prefix}PROVIDER`] || 'openai_compatible',
      base_url: env[`${prefix}BASE_URL`] || '',
      model: env[`${prefix}MODEL`] || '',
      api_key: env[`${prefix}API_KEY`] || '',
      extractor_model: env[`${prefix}EXTRACTOR_MODEL`] || '',
      extractor_provider: env[`${prefix}EXTRACTOR_PROVIDER`] || '',
      extractor_base_url: env[`${prefix}EXTRACTOR_BASE_URL`] || '',
      extractor_api_key: env[`${prefix}EXTRACTOR_API_KEY`] || '',
      extractor_from: env[`${prefix}EXTRACTOR_FROM`] || '',
      timeout_seconds: env[`${prefix}TIMEOUT_SECONDS`]
    },
    fallbackIndex
  );
}

export function loadBuiltinProfilesFromEnvFile(envFilePath) {
  if (!fs.existsSync(envFilePath)) return [];
  try {
    const env = parseEnvFile(fs.readFileSync(envFilePath, 'utf8'));
    const profiles = [];
    const seenIds = new Set();

    const pushUnique = (entry) => {
      if (!entry) return;
      let uniqueId = entry.id;
      let suffix = 2;
      while (seenIds.has(uniqueId)) {
        uniqueId = `${entry.id}_${suffix}`;
        suffix += 1;
      }
      seenIds.add(uniqueId);
      profiles.push({ ...entry, id: uniqueId });
    };

    // Slot 1: legacy `XUELUO_BUILTIN_*` or numbered `XUELUO_BUILTIN_1_*`
    const slot1 =
      extractSlotFromEnv(env, 'XUELUO_BUILTIN_', 1) ||
      extractSlotFromEnv(env, 'XUELUO_BUILTIN_1_', 1);
    pushUnique(slot1);

    // Additional slots: `XUELUO_BUILTIN_2_*` through `XUELUO_BUILTIN_9_*`
    for (let idx = 2; idx <= 9; idx += 1) {
      pushUnique(extractSlotFromEnv(env, `XUELUO_BUILTIN_${idx}_`, idx));
    }

    // Resolve `extractor_from` shorthand (e.g. `1` or `builtin_1`) so a slot can borrow
    // another built-in slot's endpoint & key (such as built-in GLM-5.3) without duplicating secrets.
    for (let i = 0; i < profiles.length; i += 1) {
      const p = profiles[i];
      if (!p.extractor_from) continue;
      const hint = p.extractor_from;
      const asNum = Number(hint);
      const src =
        profiles.find((x) => x.id === hint) ||
        (Number.isInteger(asNum) && asNum >= 1 && asNum <= profiles.length ? profiles[asNum - 1] : null);
      delete p.extractor_from;
      if (src && src.id !== p.id) {
        p.extractor_provider = p.extractor_provider || src.provider;
        p.extractor_base_url = p.extractor_base_url || src.base_url;
        p.extractor_model = p.extractor_model || src.model;
        p.extractor_api_key = p.extractor_api_key || src.api_key;
      }
    }

    // Optional default selector: `XUELUO_BUILTIN_DEFAULT=2` or profile id
    const defaultHint = String(env.XUELUO_BUILTIN_DEFAULT || '').trim();
    if (defaultHint && profiles.length > 0) {
      const asNum = Number(defaultHint);
      const matched =
        profiles.find((p) => p.id === defaultHint) ||
        (Number.isInteger(asNum) && asNum >= 1 && asNum <= profiles.length
          ? profiles[asNum - 1]
          : null);
      if (matched) {
        matched.is_default = true;
      }
    }

    return profiles;
  } catch {
    return [];
  }
}

export function loadBuiltinFromEnvFile(envFilePath) {
  return loadBuiltinProfilesFromEnvFile(envFilePath)[0] ?? null;
}

function loadConfiguredProfiles(frontendRoot) {
  // 1. Prefer live local `.env.builtin.local` during dev
  const devProfiles = loadBuiltinProfilesFromEnvFile(path.join(frontendRoot, '.env.builtin.local'));
  if (devProfiles.length > 0) return withLocalWriters(devProfiles);

  // 2. Packaged desktop asset, outside the renderer's static directory.
  const stagedPath = path.join(frontendRoot, 'dist-electron', 'runtime-preset.bin');
  if (!fs.existsSync(stagedPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(stagedPath, 'utf8'));
    return decodeBuiltinProfilesPayload(parsed);
  } catch {
    return [];
  }
}

// Only the development host and an explicitly requested private build read these
// variables. Packaged clients use the authenticated preset without host overrides.
function withLocalWriters(profiles) {
  const value = process.env.aimami?.trim();
  const official = process.env.DEEPSEEK_API_KEY?.trim();
  // Never fall back to the paid writer for extraction if the GLM slot is missing.
  const extractor = profiles.find(p => p.id === 'builtin_1' && p.provider === 'openai_compatible' &&
    p.base_url === 'https://open.bigmodel.cn/api/coding/paas/v4' && p.model === 'glm-5.3');
  if (!extractor) return profiles;
  const base_url = 'https://api.iiiiitoken.com/v1';
  const runtime = {
    provider: 'openai_compatible', base_url, api_key: value, timeout_seconds: 180,
    extractor_provider: extractor.provider,
    extractor_base_url: extractor.base_url,
    extractor_model: extractor.model,
    extractor_api_key: extractor.api_key
  };
  const list = [...profiles];
  const hosted = list.findIndex(p => p.provider === 'anthropic' &&
    p.base_url === 'https://api.minimaxi.com/anthropic/v1' && p.model === 'DeepSeek-Flash');
  if (official && !list.some(p => p.base_url === 'https://api.deepseek.com/v1' && p.model === 'deepseek-flash')) {
    const flash = {
      ...runtime, id: list[hosted]?.id ?? 'builtin_deepseek_official',
      label: 'DeepSeek Flash（官方）', model: 'deepseek-flash',
      base_url: 'https://api.deepseek.com/v1', api_key: official,
      is_default: Boolean(list[hosted]?.is_default)
    };
    if (hosted >= 0) list[hosted] = flash;
    else if (!list.some(p => p.id === flash.id)) list.push(flash);
  }
  if (!value) return list;
  const routes = [
    { id: 'builtin_aimami_sol', model: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
    { id: 'builtin_aimami_astra', model: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' }
  ];
  for (const route of routes) {
    if (!list.some(p => p.id === route.id || (p.model === route.model && p.base_url === base_url))) {
      list.push({ ...runtime, ...route });
    }
  }
  const primary = list.find(p => p.model === 'gpt-6.3-astra' && p.base_url === base_url &&
    p.provider === runtime.provider && p.extractor_provider === extractor.provider &&
    p.extractor_model === extractor.model && p.extractor_base_url === extractor.base_url &&
    p.extractor_api_key === extractor.api_key);
  if (!primary) return list;
  return list.map(p => ({ ...p, is_default: p === primary }));
}

export function loadBuiltinProfiles(frontendRoot) {
  return loadConfiguredProfiles(frontendRoot);
}

export function loadEditorProfiles(envFilePath) {
  const profiles = withLocalWriters(loadBuiltinProfilesFromEnvFile(envFilePath));
  const active = resolveBuiltinProfile(profiles);
  const backup = profiles.find(p => p.model === 'deepseek-flash' && p.base_url === 'https://api.deepseek.com/v1');
  if (active?.model !== 'gpt-6.3-astra' || active.base_url !== 'https://api.iiiiitoken.com/v1' ||
      !backup || active.api_key === backup.api_key ||
      ![active, backup].every(p => p.provider === 'openai_compatible' && p.api_key &&
        p.extractor_provider === 'openai_compatible' && p.extractor_model === 'glm-5.3' &&
        p.extractor_base_url === 'https://open.bigmodel.cn/api/coding/paas/v4' && p.extractor_api_key)) {
    throw new Error('Editor build requires aimami, DEEPSEEK_API_KEY and GLM slot 1.');
  }
  return profiles;
}

export function resolveBuiltinProfile(profiles, profileId) {
  const list = Array.isArray(profiles) ? profiles : profiles ? [profiles] : [];
  if (list.length === 0) return null;
  if (profileId) {
    const found = list.find((p) => p.id === profileId);
    if (found) return found;
  }
  return list.find((p) => p.is_default) || list[0];
}

export function loadBuiltinModelConfig(frontendRoot, profileId) {
  return resolveBuiltinProfile(loadBuiltinProfiles(frontendRoot), profileId);
}

export function toSaveModelConfigInput(profile) {
  const hasSeparateExtractor = Boolean(profile.extractor_base_url);
  return {
    provider: profile.provider,
    base_url: profile.base_url,
    model: profile.model,
    api_key: profile.api_key,
    extractor_model: profile.extractor_model ?? null,
    extractor_provider: hasSeparateExtractor ? (profile.extractor_provider ?? profile.provider) : null,
    extractor_base_url: hasSeparateExtractor ? profile.extractor_base_url : null,
    extractor_api_key: hasSeparateExtractor ? (profile.extractor_api_key ?? null) : null,
    ...(profile.timeout_seconds !== undefined ? { timeout_seconds: profile.timeout_seconds } : {})
  };
}

function isProfileMatchingCurrent(profile, cur) {
  if (!cur?.has_api_key) return false;
  const curBase = String(cur.base_url || '').trim().replace(/\/+$/, '');
  return (
    cur.provider === profile.provider &&
    curBase === profile.base_url &&
    cur.model === profile.model
  );
}

/**
 * Strictly public-safe status returned to renderer UI (ZERO api_key, ZERO raw base_url).
 */
export function toPublicBuiltinStatus(profilesOrSingle, currentModelConfig = null) {
  const list = Array.isArray(profilesOrSingle)
    ? profilesOrSingle.filter(Boolean)
    : profilesOrSingle
      ? [profilesOrSingle]
      : [];

  if (list.length === 0) {
    return {
      available: false,
      label: '',
      provider: null,
      model: null,
      active: false,
      active_id: null,
      profiles: []
    };
  }

  const activeEntry = currentModelConfig
    ? list.find((p) => isProfileMatchingCurrent(p, currentModelConfig)) ?? null
    : null;
  const primary = activeEntry || resolveBuiltinProfile(list);

  return {
    available: true,
    label: primary.label,
    provider: primary.provider,
    model: primary.model,
    active: Boolean(activeEntry),
    active_id: activeEntry ? activeEntry.id : null,
    profiles: list.map((p) => ({
      id: p.id,
      label: p.label,
      provider: p.provider,
      model: p.model,
      active: activeEntry?.id === p.id
    }))
  };
}
