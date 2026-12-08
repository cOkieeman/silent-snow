import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';

/**
 * Local-First Mobile Native Host Ports for Codex's @xueluo/engine (Android + iOS).
 *
 * Implements the exact 4 platform-neutral ports from @xueluo/contracts/ports
 * (`SqliteDriver`, `HttpTransport`, `SecretStore`, `StorySourceLoader`) on top of
 * Capacitor 6 native plugins so standalone Android APKs and iOS apps run 100% locally
 * with zero backend server.
 */

export interface MobileSqliteTx {
  exec(sql: string): Promise<void>;
  run(
    sql: string,
    params?: unknown[]
  ): Promise<{ changes: number; lastInsertRowid?: string | number }>;
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface MobileSqliteDriver extends MobileSqliteTx {
  transaction<T>(fn: (tx: MobileSqliteTx) => Promise<T>): Promise<T>;
}

export interface MobileHttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface MobileHttpTransport {
  request(
    req: MobileHttpRequest
  ): Promise<{ status: number; headers: Record<string, string>; text: string }>;
}

export interface MobileSecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface MobileStorySourceLoader {
  readText(relPath: string): Promise<string>;
  readBytes?(relPath: string): Promise<Uint8Array>;
}

// Backwards-compatible type aliases for Android imports
export type AndroidSqliteTx = MobileSqliteTx;
export type AndroidSqliteDriver = MobileSqliteDriver;
export type AndroidHttpRequest = MobileHttpRequest;
export type AndroidHttpTransport = MobileHttpTransport;
export type AndroidSecretStore = MobileSecretStore;
export type AndroidStorySourceLoader = MobileStorySourceLoader;

interface CapacitorSqlitePluginLike {
  createConnection(opts: {
    database: string;
    version: number;
    encrypted: boolean;
    mode: string;
    readonly?: boolean;
  }): Promise<void>;
  open(opts: { database: string; readonly?: boolean }): Promise<void>;
  beginTransaction?(opts: { database: string }): Promise<{ changes?: { changes?: number } }>;
  commitTransaction?(opts: { database: string }): Promise<{ changes?: { changes?: number } }>;
  rollbackTransaction?(opts: { database: string }): Promise<{ changes?: { changes?: number } }>;
  execute(opts: {
    database: string;
    statements: string;
    transaction?: boolean;
  }): Promise<{ changes?: { changes?: number } }>;
  run(opts: {
    database: string;
    statement: string;
    values?: unknown[];
    transaction?: boolean;
  }): Promise<{ changes?: { changes?: number; lastId?: number } }>;
  query(opts: {
    database: string;
    statement: string;
    values?: unknown[];
  }): Promise<{ values?: unknown[] }>;
}

interface CapacitorSecureStoragePluginLike {
  get(opts: { key: string }): Promise<{ value: string }>;
  set(opts: { key: string; value: string }): Promise<{ value: boolean }>;
  remove(opts: { key: string }): Promise<{ value: boolean }>;
}

interface CapacitorPreferencesPluginLike {
  get(opts: { key: string }): Promise<{ value: string | null }>;
  set(opts: { key: string; value: string }): Promise<void>;
  remove(opts: { key: string }): Promise<void>;
}

const registeredPluginCache = new Map<string, unknown>();

function getCapacitorPlugin<T>(name: string): T | null {
  if (!Capacitor.isPluginAvailable(name)) return null;
  if (!registeredPluginCache.has(name)) {
    registeredPluginCache.set(name, registerPlugin<T>(name));
  }
  return registeredPluginCache.get(name) as T;
}

export function isCapacitorNativeHostReady(): boolean {
  if (!Capacitor.isNativePlatform()) return false;
  const platform = Capacitor.getPlatform();
  if (platform !== 'android' && platform !== 'ios') {
    return false;
  }
  return Capacitor.isPluginAvailable('CapacitorSQLite');
}

export const isAndroidNativeHostReady = isCapacitorNativeHostReady;

/**
 * Serialized SQLite driver backed by @capacitor-community/sqlite on Android & iOS.
 * Ensures single-writer ordering and BEGIN IMMEDIATE / COMMIT / ROLLBACK semantics.
 */
export async function createCapacitorSqliteDriver(
  dbName = 'xueluo_local'
): Promise<MobileSqliteDriver> {
  const plugin = getCapacitorPlugin<CapacitorSqlitePluginLike>('CapacitorSQLite');
  if (!plugin) {
    throw new Error('CapacitorSQLite plugin is not registered in this native mobile shell.');
  }

  await plugin.createConnection({
    database: dbName,
    version: 1,
    encrypted: false,
    mode: 'no-encryption',
    readonly: false
  });
  await plugin.open({ database: dbName, readonly: false });
  // Foreign keys are enabled natively on open; PRAGMA journal_mode returns a row so MUST use query()
  await plugin
    .query({ database: dbName, statement: 'PRAGMA journal_mode = WAL;', values: [] })
    .catch(() => undefined);

  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const rawTx: MobileSqliteTx = {
    async exec(sql: string) {
      await plugin.execute({ database: dbName, statements: sql, transaction: false });
    },
    async run(sql: string, params: unknown[] = []) {
      const res = await plugin.run({
        database: dbName,
        statement: sql,
        values: params,
        transaction: false
      });
      return {
        changes: Number(res.changes?.changes ?? 0),
        lastInsertRowid: res.changes?.lastId
      };
    },
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      const res = await plugin.query({
        database: dbName,
        statement: sql,
        values: params
      });
      return (res.values ?? []) as T[];
    }
  };

  return {
    exec: (sql) => serialize(() => rawTx.exec(sql)),
    run: (sql, params) => serialize(() => rawTx.run(sql, params)),
    query: <T>(sql: string, params?: unknown[]) => serialize(() => rawTx.query<T>(sql, params)),
    transaction: <T>(fn: (tx: MobileSqliteTx) => Promise<T>) =>
      serialize(async () => {
        if (typeof plugin.beginTransaction === 'function') {
          await plugin.beginTransaction({ database: dbName });
        } else {
          await rawTx.exec('BEGIN IMMEDIATE');
        }
        let committed = false;
        try {
          const result = await fn(rawTx);
          if (typeof plugin.commitTransaction === 'function') {
            await plugin.commitTransaction({ database: dbName });
          } else {
            await rawTx.exec('COMMIT');
          }
          committed = true;
          return result;
        } finally {
          if (!committed) {
            if (typeof plugin.rollbackTransaction === 'function') {
              await plugin.rollbackTransaction({ database: dbName }).catch(() => undefined);
            } else {
              await rawTx.exec('ROLLBACK').catch(() => undefined);
            }
          }
        }
      })
  };
}

/**
 * CORS-free direct LLM transport powered by CapacitorHttp on Android & iOS.
 * Communicates directly from the player's device to their chosen LLM provider.
 */
export function createCapacitorHttpTransport(): MobileHttpTransport {
  return {
    async request(req: MobileHttpRequest) {
      if (req.signal?.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }

      const timeoutMs = req.timeoutMs ?? 90_000;
      const response = await CapacitorHttp.request({
        url: req.url,
        method: req.method,
        headers: req.headers,
        data: req.body,
        connectTimeout: timeoutMs,
        readTimeout: timeoutMs,
        responseType: 'text'
      });

      if (req.signal?.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }

      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(response.headers ?? {})) {
        headers[k.toLowerCase()] = String(v);
      }

      const text =
        typeof response.data === 'string'
          ? response.data
          : response.data == null
            ? ''
            : JSON.stringify(response.data);

      return {
        status: response.status,
        headers,
        text
      };
    }
  };
}

/**
 * Device-local SecretStore for Android & iOS native shells.
 * Uses Keystore/Keychain-backed SecureStoragePlugin when installed,
 * with app-private Preferences (SharedPreferences / UserDefaults) fallback.
 */
export function createMobileSecretStore(): MobileSecretStore {
  const secure = getCapacitorPlugin<CapacitorSecureStoragePluginLike>('SecureStoragePlugin');
  const prefs = getCapacitorPlugin<CapacitorPreferencesPluginLike>('Preferences');

  return {
    async get(key: string): Promise<string | null> {
      if (secure) {
        try {
          const res = await secure.get({ key });
          return res.value ?? null;
        } catch {
          return null;
        }
      }
      if (prefs) {
        const res = await prefs.get({ key: `sec_${key}` });
        return res.value ?? null;
      }
      return null;
    },
    async set(key: string, value: string): Promise<void> {
      if (secure) {
        await secure.set({ key, value });
        return;
      }
      if (prefs) {
        await prefs.set({ key: `sec_${key}`, value });
      }
    },
    async delete(key: string): Promise<void> {
      if (secure) {
        await secure.remove({ key }).catch(() => undefined);
        return;
      }
      if (prefs) {
        await prefs.remove({ key: `sec_${key}` });
      }
    }
  };
}

export const createAndroidSecretStore = createMobileSecretStore;

/**
 * Story source loader for Capacitor mobile private staged assets with optional
 * Writer Workbench non-destructive local overrides.
 */
const MOBILE_STORY_OVERRIDE_KEY = 'xueluo_android_story_override_v1';

export function getMobileStoryOverrideFiles(): Record<string, string> {
  try {
    const raw = localStorage.getItem(MOBILE_STORY_OVERRIDE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function setMobileStoryOverrideFiles(files: Record<string, string>): void {
  try {
    if (Object.keys(files).length === 0) {
      localStorage.removeItem(MOBILE_STORY_OVERRIDE_KEY);
    } else {
      localStorage.setItem(MOBILE_STORY_OVERRIDE_KEY, JSON.stringify(files));
    }
  } catch {
    // ignore storage quota errors
  }
  resetMobileEngineRuntime();
}

export function resetMobileEngineRuntime(): void {
  mobileRuntimePromise = null;
}

export const getAndroidStoryOverrideFiles = getMobileStoryOverrideFiles;
export const setAndroidStoryOverrideFiles = setMobileStoryOverrideFiles;
export const resetAndroidEngineRuntime = resetMobileEngineRuntime;

export function createMobileStorySourceLoader(baseDir = './xueluo-story/'): MobileStorySourceLoader {
  const resolveAssetUrl = (relPath: string): string => {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const encoded = clean
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return `${baseDir.replace(/\/+$/, '')}/${encoded}`;
  };

  return {
    async readText(relPath: string): Promise<string> {
      const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const overrides = getMobileStoryOverrideFiles();
      if (typeof overrides[clean] === 'string') {
        return overrides[clean];
      }
      const res = await fetch(resolveAssetUrl(clean));
      if (!res.ok) {
        if (clean === '04_原文世界书.json') {
          const fallback = await fetch('./default-worldbook.json');
          if (fallback.ok) return fallback.text();
        }
        throw new Error(`Story asset unreadable (${res.status}): ${relPath}`);
      }
      return res.text();
    },
    async readBytes(relPath: string): Promise<Uint8Array> {
      const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const overrides = getMobileStoryOverrideFiles();
      if (typeof overrides[clean] === 'string') {
        return new TextEncoder().encode(overrides[clean]);
      }
      const res = await fetch(resolveAssetUrl(clean));
      if (!res.ok) {
        if (clean === '04_原文世界书.json') {
          const fallback = await fetch('./default-worldbook.json');
          if (fallback.ok) return new Uint8Array(await fallback.arrayBuffer());
        }
        throw new Error(`Story asset unreadable (${res.status}): ${relPath}`);
      }
      return new Uint8Array(await res.arrayBuffer());
    }
  };
}

export const createAndroidStorySourceLoader = createMobileStorySourceLoader;

type DynamicCodexRuntime = Record<string, (...args: unknown[]) => unknown>;

let mobileRuntimePromise: Promise<DynamicCodexRuntime> | null = null;
let mobileSqliteSingleton: MobileSqliteDriver | null = null;

export function getMobileSqliteDriver(): MobileSqliteDriver | null {
  return mobileSqliteSingleton;
}
export const getAndroidSqliteDriver = getMobileSqliteDriver;

let mobileSecretStoreSingleton: MobileSecretStore | null = null;

function getMobileSecretStoreSingleton(): MobileSecretStore {
  if (!mobileSecretStoreSingleton) {
    mobileSecretStoreSingleton = createMobileSecretStore();
  }
  return mobileSecretStoreSingleton;
}

interface BuiltinModelRecord {
  id: string;
  label: string;
  provider: 'openai_compatible' | 'gemini' | 'anthropic';
  base_url: string;
  model: string;
  api_key: string;
  extractor_model?: string;
  extractor_provider?: 'openai_compatible' | 'gemini' | 'anthropic';
  extractor_base_url?: string;
  extractor_api_key?: string;
  timeout_seconds?: number;
  is_default?: boolean;
}

let cachedMobileBuiltins: BuiltinModelRecord[] | undefined;

function normalizeBuiltinEntry(
  decoded: Partial<BuiltinModelRecord> | null | undefined,
  index: number
): BuiltinModelRecord | null {
  if (!decoded || !decoded.base_url || !decoded.model || !decoded.api_key) return null;
  const provider =
    decoded.provider === 'gemini' || decoded.provider === 'anthropic'
      ? decoded.provider
      : 'openai_compatible';
  const defaultLabel = index === 1 ? '内置体验模型' : `内置体验线路 ${index}`;
  const rawTimeout = decoded.timeout_seconds;
  const timeout_seconds =
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout >= 10 && rawTimeout <= 300
      ? Math.round(rawTimeout)
      : undefined;
  return {
    id: String(decoded.id || `builtin_${index}`).trim() || `builtin_${index}`,
    label: String(decoded.label || defaultLabel).trim() || defaultLabel,
    provider,
    base_url: decoded.base_url.replace(/\/+$/, ''),
    model: decoded.model.trim(),
    api_key: decoded.api_key.trim(),
    ...(decoded.extractor_model?.trim() ? { extractor_model: decoded.extractor_model.trim() } : {}),
    ...(decoded.extractor_provider === 'openai_compatible' ||
    decoded.extractor_provider === 'gemini' ||
    decoded.extractor_provider === 'anthropic'
      ? { extractor_provider: decoded.extractor_provider }
      : {}),
    ...(decoded.extractor_base_url?.trim()
      ? { extractor_base_url: decoded.extractor_base_url.trim().replace(/\/+$/, '') }
      : {}),
    ...(decoded.extractor_api_key?.trim() ? { extractor_api_key: decoded.extractor_api_key.trim() } : {}),
    ...(timeout_seconds !== undefined ? { timeout_seconds } : {}),
    ...(decoded.is_default ? { is_default: true } : {})
  };
}

async function loadMobileBuiltinProfiles(): Promise<BuiltinModelRecord[]> {
  if (cachedMobileBuiltins !== undefined) return cachedMobileBuiltins;
  try {
    const res = await fetch('./builtin-model.local.json');
    if (!res.ok) {
      cachedMobileBuiltins = [];
      return [];
    }
    const obj = (await res.json()) as { v?: number; d?: string };
    if ((obj?.v !== 1 && obj?.v !== 2) || typeof obj.d !== 'string') {
      cachedMobileBuiltins = [];
      return [];
    }
    const bin = atob(obj.d);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i) ^ ((0x5a + i * 17) & 0xff);
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as
      | Partial<BuiltinModelRecord>
      | { profiles?: Array<Partial<BuiltinModelRecord>> };
    const rawList =
      obj.v === 1
        ? [parsed as Partial<BuiltinModelRecord>]
        : Array.isArray(parsed)
          ? parsed
          : Array.isArray((parsed as { profiles?: unknown[] })?.profiles)
            ? (parsed as { profiles: Array<Partial<BuiltinModelRecord>> }).profiles
            : [];
    const list: BuiltinModelRecord[] = [];
    for (let i = 0; i < rawList.length; i += 1) {
      const normalized = normalizeBuiltinEntry(rawList[i], i + 1);
      if (normalized) list.push(normalized);
    }
    cachedMobileBuiltins = list;
    return list;
  } catch {
    cachedMobileBuiltins = [];
    return [];
  }
}

function resolveMobileBuiltin(
  profiles: BuiltinModelRecord[],
  profileId?: string
): BuiltinModelRecord | null {
  if (profiles.length === 0) return null;
  if (profileId) {
    const hit = profiles.find((p) => p.id === profileId);
    if (hit) return hit;
  }
  return profiles.find((p) => p.is_default) || profiles[0];
}

function toSaveBuiltinPayload(builtin: BuiltinModelRecord) {
  const hasSeparateExtractor = Boolean(builtin.extractor_base_url);
  return {
    provider: builtin.provider,
    base_url: builtin.base_url,
    model: builtin.model,
    api_key: builtin.api_key,
    extractor_model: builtin.extractor_model ?? null,
    extractor_provider: hasSeparateExtractor ? (builtin.extractor_provider ?? builtin.provider) : null,
    extractor_base_url: hasSeparateExtractor ? builtin.extractor_base_url : null,
    extractor_api_key: hasSeparateExtractor ? (builtin.extractor_api_key ?? null) : null,
    ...(builtin.timeout_seconds !== undefined ? { timeout_seconds: builtin.timeout_seconds } : {})
  };
}

export async function getMobileBuiltinModelStatus(): Promise<{
  available: boolean;
  label: string;
  provider: 'openai_compatible' | 'gemini' | 'anthropic' | null;
  model: string | null;
  active: boolean;
  active_id: string | null;
  profiles: Array<{
    id: string;
    label: string;
    provider: 'openai_compatible' | 'gemini' | 'anthropic';
    model: string;
    active: boolean;
  }>;
}> {
  const profiles = await loadMobileBuiltinProfiles();
  if (profiles.length === 0) {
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
  const fallbackPrimary = resolveMobileBuiltin(profiles)!;
  try {
    const rt = await getOrCreateMobileEngineRuntime();
    const cur = (await rt.getModelConfig()) as {
      has_api_key?: boolean;
      provider?: string;
      base_url?: string;
      model?: string;
    };
    const activeEntry =
      profiles.find(
        (p) =>
          Boolean(cur?.has_api_key) &&
          cur.provider === p.provider &&
          (cur.base_url || '').replace(/\/+$/, '') === p.base_url &&
          cur.model === p.model
      ) ?? null;
    const primary = activeEntry || fallbackPrimary;
    return {
      available: true,
      label: primary.label,
      provider: primary.provider,
      model: primary.model,
      active: Boolean(activeEntry),
      active_id: activeEntry ? activeEntry.id : null,
      profiles: profiles.map((p) => ({
        id: p.id,
        label: p.label,
        provider: p.provider,
        model: p.model,
        active: activeEntry?.id === p.id
      }))
    };
  } catch {
    return {
      available: true,
      label: fallbackPrimary.label,
      provider: fallbackPrimary.provider,
      model: fallbackPrimary.model,
      active: false,
      active_id: null,
      profiles: profiles.map((p) => ({
        id: p.id,
        label: p.label,
        provider: p.provider,
        model: p.model,
        active: false
      }))
    };
  }
}

export const getAndroidBuiltinModelStatus = getMobileBuiltinModelStatus;

export async function activateMobileBuiltinModel(profileId?: string): Promise<{
  provider: 'openai_compatible' | 'gemini' | 'anthropic';
  base_url: string;
  model: string;
  has_api_key: boolean;
  extractor_model?: string;
  timeout_seconds?: number;
}> {
  const profiles = await loadMobileBuiltinProfiles();
  const builtin = resolveMobileBuiltin(profiles, profileId);
  if (!builtin) {
    throw new Error('此安装包未内置体验模型，请在「自定义 API」中填写你自己的接口。');
  }
  const rt = await getOrCreateMobileEngineRuntime();
  return (await rt.saveModelConfig(toSaveBuiltinPayload(builtin))) as {
    provider: 'openai_compatible' | 'gemini' | 'anthropic';
    base_url: string;
    model: string;
    has_api_key: boolean;
    extractor_model?: string;
    timeout_seconds?: number;
  };
}

export const activateAndroidBuiltinModel = activateMobileBuiltinModel;

/**
 * Lazily instantiates Codex's unmodified @xueluo/engine right inside Android/iOS WebView,
 * injecting the 4 Capacitor native ports (`SqliteDriver`, `HttpTransport`, `SecretStore`, `StorySourceLoader`).
 */
export function getOrCreateMobileEngineRuntime(): Promise<DynamicCodexRuntime> {
  if (!mobileRuntimePromise) {
    mobileRuntimePromise = (async () => {
      const engineUrl = new URL('./android-engine.mjs', window.location.href).href;
      const mod = (await import(/* @vite-ignore */ engineUrl)) as {
        createDevelopmentGameRuntime: (ports: {
          sqlite: MobileSqliteDriver;
          http: MobileHttpTransport;
          secrets: MobileSecretStore;
          storySource: MobileStorySourceLoader;
        }) => Promise<DynamicCodexRuntime>;
      };
      const sqlite = mobileSqliteSingleton ?? (await createCapacitorSqliteDriver('xueluo_local'));
      mobileSqliteSingleton = sqlite;
      const rt = await mod.createDevelopmentGameRuntime({
        sqlite,
        http: createCapacitorHttpTransport(),
        secrets: getMobileSecretStoreSingleton(),
        storySource: createMobileStorySourceLoader('./xueluo-story/')
      });
      const builtin = resolveMobileBuiltin(await loadMobileBuiltinProfiles());
      if (builtin) {
        try {
          const cur = (await rt.getModelConfig()) as { has_api_key?: boolean };
          if (!cur?.has_api_key) {
            await rt.saveModelConfig(toSaveBuiltinPayload(builtin));
          }
        } catch {
          // ignore optional auto-activation error
        }
      }
      return rt;
    })().catch((err) => {
      mobileRuntimePromise = null;
      throw err;
    });
  }
  return mobileRuntimePromise;
}

export const getOrCreateAndroidEngineRuntime = getOrCreateMobileEngineRuntime;

/**
 * Direct CORS-free model list fetcher for Capacitor Android & iOS via CapacitorHttp.
 */
export async function listAvailableModelsOnMobile(input: {
  provider: string;
  base_url: string;
  api_key?: string;
}): Promise<{ ok: boolean; models: Array<{ id: string; label?: string }>; message: string }> {
  const baseUrl = input.base_url.trim().replace(/\/+$/, '');
  if (!baseUrl) {
    return { ok: false, models: [], message: '请先填写接口地址' };
  }
  const secretStore = getMobileSecretStoreSingleton();
  let key = input.api_key?.trim() || '';
  if (!key) {
    const credId = `xueluo.model.${input.provider}.${encodeURIComponent(baseUrl)}`;
    key = (await secretStore.get(credId)) || '';
  }
  if (!key) {
    return { ok: false, models: [], message: '请先填写 API Key 再拉取模型列表' };
  }

  try {
    const transport = createCapacitorHttpTransport();
    const url = `${baseUrl}/models`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (input.provider === 'gemini') {
      headers['x-goog-api-key'] = key;
    } else if (input.provider === 'anthropic') {
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers.Authorization = `Bearer ${key}`;
    }

    const res = await transport.request({ url, method: 'GET', headers, timeoutMs: 20_000 });
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, models: [], message: `拉取失败（HTTP ${res.status}）` };
    }
    const parsed = JSON.parse(res.text) as {
      data?: Array<{ id?: string; display_name?: string }>;
      models?: Array<{ name?: string; displayName?: string }>;
    };
    const items: Array<{ id: string; label?: string }> = [];
    if (Array.isArray(parsed.data)) {
      for (const m of parsed.data) {
        if (m.id) items.push({ id: m.id, label: m.display_name });
      }
    } else if (Array.isArray(parsed.models)) {
      for (const m of parsed.models) {
        const cleanId = (m.name || '').replace(/^models\//, '');
        if (cleanId) items.push({ id: cleanId, label: m.displayName });
      }
    }
    items.sort((a, b) => a.id.localeCompare(b.id));
    return {
      ok: items.length > 0,
      models: items,
      message: items.length > 0 ? `已获取 ${items.length} 个模型` : '接口未返回模型列表，可手动输入'
    };
  } catch (err) {
    return {
      ok: false,
      models: [],
      message: err instanceof Error ? err.message : '拉取模型失败'
    };
  }
}

export const listAvailableModelsOnAndroid = listAvailableModelsOnMobile;
