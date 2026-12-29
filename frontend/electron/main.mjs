import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scrypt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { localRecall } from '../server/localRecall.mjs';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  safeStorage,
  screen,
  shell
} from 'electron';
import {
  resolveBuiltinProfile,
  toPublicBuiltinStatus,
  toSaveModelConfigInput
} from '../server/builtinModelLoader.mjs';
import {
  createDesktopBetaPresetStore,
  planActiveConfigCleanupAfterClear
} from '../server/betaPresetStore.mjs';
import {
  collectSqliteCampaignDiagnostics,
  redactSecrets
} from '../server/diagnosticsCollector.mjs';
import { fetchAvailableModels } from '../server/modelListFetcher.mjs';
import { createDesktopUpdater } from '../server/desktopUpdater.mjs';
import {
  importedStoryConfig,
  folderStoryConfig,
  validateStoryOverride,
  watchStoryFolder,
  cachePackagedBooks,
  createOverlayStoryLoader,
  exportEditableStoryCopy,
  inspectStoryOverrideStatus,
  listBookChapters,
  loadStoryOverrideConfig,
  resolveOfficialStoryRoot,
  readSectionBody,
  readSupplementRule,
  readWorldbook,
  saveStoryOverrideConfig,
  writeSectionBody,
  writeStageDirectorNote,
  writeSupplementRule,
  writeWorldbook
} from '../server/storyOverrideLoader.mjs';

// Allow early-spring BGM to start automatically on desktop launch when user hasn't muted audio
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Capture main-process engine warnings/errors (redacted) for playtest diagnostic log exports
const hostConsoleLogs = [];
const origMainWarn = console.warn.bind(console);
const origMainError = console.error.bind(console);
function pushHostLog(level, args) {
  const msg = redactSecrets(
    args
      .map((a) => (typeof a === 'string' ? a : a instanceof Error ? `${a.name}: ${a.message}` : String(a)))
      .join(' ')
  );
  hostConsoleLogs.push({ at: new Date().toISOString(), level, message: msg });
  if (hostConsoleLogs.length > 200) hostConsoleLogs.splice(0, hostConsoleLogs.length - 200);
}
console.warn = (...args) => {
  origMainWarn(...args);
  pushHostLog('warn', args);
};
console.error = (...args) => {
  origMainError(...args);
  pushHostLog('error', args);
};

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendRoot, '..');

const dataDir = app.isPackaged
  ? path.join(app.getPath('userData'), 'xueluo-data')
  : path.join(frontendRoot, '.local-data');
const dbPath = path.join(dataDir, 'xueluo.sqlite');
const secretsPath = path.join(dataDir, 'secrets.dpapi.json');
const legacySecretsPath = path.join(dataDir, 'secrets.json');
const windowStatePath = path.join(dataDir, 'window-state.json');
const storyOverridePath = path.join(dataDir, 'story-override.json');
const betaPresetStore = createDesktopBetaPresetStore({
  frontendRoot,
  dataDir,
  isPackaged: app.isPackaged,
  platform: process.platform,
  safeStorage
});

const storyRoot = resolveOfficialStoryRoot(repoRoot, app.isPackaged ? process.resourcesPath : undefined);
let packagedBooks;
const engineBundlePath = path.join(frontendRoot, 'dist-electron', 'engine.mjs');
const recallEncoder = localRecall(path.join(frontendRoot, 'dist-electron', 'recall'));
const distRoot = path.join(frontendRoot, 'dist');
const appIconPath = path.join(__dirname, 'icon.png');

const ALLOWED_RPC_METHODS = new Set([
  'listCampaigns',
  'createCampaign',
  'renameCampaign',
  'deleteCampaign',
  'createCheckpointCampaign',
  'createCustomCheckpointCampaign',
  'listWriterCheckpoints',
  'getLastTurnTrace',
  'getPlayerState',
  'getHistory',
  'getTurn',
  'listBranches',
  'submitCommand',
  'recordCgExposure',
  'saveReadingCursor',
  'exportSaveArchive',
  'importSaveArchive',
  'exportNovelMarkdown',
  'getModelConfig',
  'saveModelConfig',
  'testModelConnection'
]);

function toSqlParams(params = []) {
  return params.map((value) => {
    if (
      value === null ||
      typeof value === 'number' ||
      typeof value === 'string' ||
      typeof value === 'bigint' ||
      value instanceof Uint8Array
    ) {
      return value;
    }
    throw new TypeError(`Unsupported SQLite parameter type: ${typeof value}`);
  });
}

class ElectronSqliteDriver {
  constructor(filePath) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    this.tail = Promise.resolve();
  }

  serialize(work) {
    const prev = this.tail;
    let release;
    this.tail = new Promise((r) => {
      release = r;
    });
    return prev.then(async () => {
      try {
        return await work();
      } finally {
        release();
      }
    });
  }

  rawTx() {
    return {
      exec: async (sql) => {
        this.db.exec(sql);
      },
      run: async (sql, params) => {
        const res = this.db.prepare(sql).run(...toSqlParams(params));
        return {
          changes: Number(res.changes),
          lastInsertRowid:
            typeof res.lastInsertRowid === 'bigint'
              ? res.lastInsertRowid.toString()
              : res.lastInsertRowid
        };
      },
      query: async (sql, params) => this.db.prepare(sql).all(...toSqlParams(params))
    };
  }

  exec(sql) {
    return this.serialize(() => this.rawTx().exec(sql));
  }

  run(sql, params) {
    return this.serialize(() => this.rawTx().run(sql, params));
  }

  query(sql, params) {
    return this.serialize(() => this.rawTx().query(sql, params));
  }

  transaction(fn) {
    return this.serialize(async () => {
      this.db.exec('BEGIN IMMEDIATE');
      let committed = false;
      try {
        const result = await fn(this.rawTx());
        this.db.exec('COMMIT');
        committed = true;
        return result;
      } finally {
        if (!committed) {
          this.db.exec('ROLLBACK');
        }
      }
    });
  }

  close() {
    this.db.close();
  }
}

// Parsing errors can quote parts of the input. Surface a fixed error to the IPC/log layer.
async function readSecretMap(filePath) {
  let raw;
  try {
    raw = await fsp.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error('无法读取本机密钥库。');
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.assign(Object.create(null), parsed);
    }
  } catch {
    // Keep the original file for recovery.
  }
  throw new Error('本机密钥库格式异常。');
}

let cachedMachineId;
const deriveLocalKey = promisify(scrypt);
function machineId() {
  if (cachedMachineId) return cachedMachineId;
  const options = { encoding: 'utf8', windowsHide: true, timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] };
  try {
    let id;
    if (process.platform === 'win32') {
      const reg = path.join(process.env.SystemRoot, 'System32', 'reg.exe');
      const output = execFileSync(reg, ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'], options);
      id = /MachineGuid\s+REG_SZ\s+([a-f\d-]+)/i.exec(output)?.[1];
    } else if (process.platform === 'darwin') {
      const output = execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], options);
      id = /"IOPlatformUUID"\s*=\s*"([a-f\d-]+)"/i.exec(output)?.[1];
    } else if (process.platform === 'linux') {
      id = fs.readFileSync('/etc/machine-id', 'utf8').trim();
    }
    if (id && /^[a-f\d]{32}$/i.test(id.replaceAll('-', ''))) cachedMachineId = id.toLowerCase();
  } catch {
    // Record which identity was available at seal time so a later change in availability is safe.
  }
  return cachedMachineId;
}

function localVaultKey(salt, binding) {
  if (binding !== 'system-id' && binding !== 'hostname') throw new Error('无效的密钥封装。');
  const device = binding === 'system-id' ? machineId() : os.hostname();
  if (!device) throw new Error('无法读取本机设备标识。');
  const identity = JSON.stringify(['xueluo-local-v1', process.platform, device, os.homedir()]);
  return deriveLocalKey(identity, salt, 32);
}

class DesktopSecretStore {
  constructor(filePath, legacyPath) {
    this.filePath = filePath;
    this.legacyPath = legacyPath;
    this.cache = null;
    this.tail = Promise.resolve();
    this.legacyCleanupPending = false;
  }

  serialize(work) {
    const result = this.tail.then(work);
    this.tail = result.catch(() => {});
    return result;
  }

  async seal(key, plain) {
    try {
      if (safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' &&
          safeStorage.getSelectedStorageBackend?.() === 'basic_text')) {
        return { enc: 'dpapi', v: safeStorage.encryptString(plain).toString('base64') };
      }
    } catch {
      // A locked keychain can throw during either the availability check or encryption.
    }
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const binding = machineId() ? 'system-id' : 'hostname';
    const cipher = createCipheriv('aes-256-gcm', await localVaultKey(salt, binding), iv);
    cipher.setAAD(Buffer.from(key, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return {
      enc: 'aes-gcm-local', binding, salt: salt.toString('base64'), iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), v: ciphertext.toString('base64')
    };
  }

  async unseal(key, entry) {
    if (entry == null) return null;
    if (typeof entry === 'string') return entry;
    if (entry.enc === 'plain' && typeof entry.v === 'string') return entry.v;
    try {
      if (entry.enc === 'dpapi') {
        return safeStorage.decryptString(Buffer.from(entry.v, 'base64'));
      }
      if (entry.enc === 'aes-gcm-local') {
        const derived = await localVaultKey(Buffer.from(entry.salt, 'base64'), entry.binding);
        const decipher = createDecipheriv('aes-256-gcm', derived, Buffer.from(entry.iv, 'base64'), { authTagLength: 16 });
        decipher.setAAD(Buffer.from(key, 'utf8'));
        decipher.setAuthTag(Buffer.from(entry.tag, 'base64'));
        return Buffer.concat([decipher.update(Buffer.from(entry.v, 'base64')), decipher.final()]).toString('utf8');
      }
    } catch {
      // A locked vault is distinct from a missing key: auto-activation must not overwrite it.
    }
    throw new Error('无法解锁本机密钥。');
  }

  async readForMigration() {
    const current = await readSecretMap(this.filePath);
    const map = current ?? Object.create(null);
    const legacy = await readSecretMap(this.legacyPath);
    if (legacy) {
      for (const [key, value] of Object.entries(legacy)) {
        if (typeof value !== 'string') throw new Error('旧密钥库格式异常。');
        if (!Object.hasOwn(map, key)) map[key] = value;
      }
    }
    let needsWrite = Boolean(legacy && !current);
    for (const [key, entry] of Object.entries(map)) {
      if (typeof entry === 'string' || entry?.enc === 'plain') {
        map[key] = await this.seal(key, await this.unseal(key, entry));
        needsWrite = true;
      }
    }
    return { map, legacy, needsWrite };
  }

  async finishMigration({ map, legacy, needsWrite }) {
    if (needsWrite) await this.flush(map);
    if (legacy) {
      try {
        // A running legacy dev host may have saved a newer value during encryption.
        const latest = await readSecretMap(this.legacyPath);
        if (latest && JSON.stringify(latest) !== JSON.stringify(legacy)) {
          this.legacyCleanupPending = true;
        } else if (latest) {
          // A current record wins a conflict, but it may be locked or corrupted.
          // Retain the recovery file until every surviving replacement can be opened.
          for (const key of Object.keys(legacy)) await this.unseal(key, map[key]);
          await fsp.unlink(this.legacyPath);
        }
      } catch (err) {
        this.legacyCleanupPending = err.code !== 'ENOENT';
      }
      if (this.legacyCleanupPending) console.warn('[xueluo-desktop] 旧密钥文件待清理。');
    }
    this.cache = map;
  }

  async load() {
    if (!this.cache) await this.finishMigration(await this.readForMigration());
    return this.cache;
  }

  async importMissing(source) {
    const next = Object.assign(Object.create(null), await this.load());
    let changed = false;
    for (const [key, entry] of Object.entries(source)) {
      if (!Object.hasOwn(next, key)) {
        next[key] = entry;
        changed = true;
      }
    }
    if (changed) await this.flush(next);
    this.cache = next;
  }

  async flush(map) {
    await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = this.filePath + '.' + randomUUID() + '.tmp';
    try {
      await fsp.writeFile(temporary, JSON.stringify(map), { flag: 'wx', mode: 0o600, flush: true });
      await fsp.rename(temporary, this.filePath);
    } finally {
      await fsp.rm(temporary, { force: true }).catch(() => {});
    }
  }

  get(key) {
    return this.serialize(async () => this.unseal(key, (await this.load())[key]));
  }

  set(key, value) {
    return this.serialize(async () => {
      const next = Object.assign(Object.create(null), await this.load());
      next[key] = await this.seal(key, value);
      await this.flush(next);
      this.cache = next;
    });
  }

  delete(key) {
    return this.serialize(async () => {
      const next = Object.assign(Object.create(null), await this.load());
      // If deletion of a legacy file was denied, prevent re-import of a revoked key on restart.
      if (this.legacyCleanupPending) next[key] = null;
      else delete next[key];
      await this.flush(next);
      this.cache = next;
    });
  }
}

async function migratePackagedDevData(sourceDir, destDir) {
  if (!fs.existsSync(sourceDir) || path.resolve(sourceDir) === path.resolve(destDir)) return;
  const sourceVault = new DesktopSecretStore(
    path.join(sourceDir, 'secrets.dpapi.json'), path.join(sourceDir, 'secrets.json')
  );
  if (fs.existsSync(path.join(destDir, 'xueluo.sqlite'))) {
    // Older installers already copied the DB but left a second plain file in the old app directory.
    if (fs.existsSync(path.join(sourceDir, 'xueluo.sqlite')) && fs.existsSync(sourceVault.legacyPath)) {
      try {
        await sourceVault.load();
      } catch {
        console.warn('[xueluo-desktop] 旧版来源目录的密钥待迁移。');
      }
    }
    return;
  }
  const source = await sourceVault.readForMigration();
  const destinationVault = new DesktopSecretStore(
    path.join(destDir, 'secrets.dpapi.json'), path.join(destDir, 'secrets.json')
  );
  // Write the encrypted destination first, including source-only keys after interrupted installs.
  await destinationVault.importMissing(source.map);
  try {
    await sourceVault.finishMigration(source);
  } catch {
    // A read-only source cannot be cleaned up. Its original keys and the destination remain usable.
    console.warn('[xueluo-desktop] 旧版来源目录的密钥待迁移。');
  }
  await fsp.mkdir(destDir, { recursive: true });
  // Copy the DB last so that a failed import can be retried at next launch.
  for (const name of ['window-state.json', 'xueluo.sqlite']) {
    const source = path.join(sourceDir, name);
    if (!fs.existsSync(source)) continue;
    try {
      await fsp.copyFile(source, path.join(destDir, name), fs.constants.COPYFILE_EXCL);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

const nativeHttpTransport = {
  async request(req) {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      signal: req.signal
    });
    const headers = {};
    res.headers.forEach((v, k) => {
      headers[k] = v;
    });
    const text = await res.text();
    return { status: res.status, headers, text };
  }
};

function createReadOnlyStoryLoader(root) {
  const safePath = (rel) => {
    const resolved = path.resolve(root, rel);
    if (!resolved.startsWith(path.resolve(root) + path.sep)) {
      throw new Error('STORY_PATH_OUT_OF_BOUNDS');
    }
    return resolved;
  };
  return {
    readText: (rel) => fsp.readFile(safePath(rel), 'utf8'),
    readBytes: async (rel) => {
      const buf = await fsp.readFile(safePath(rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  };
}

let sqliteDriver = null;
let secretStoreInstance = null;
let packagedMigration = null;
let runtime = null;
let runtimeBoot = null;
let engineModCache = null;
let storyOverrideConfig = null;
let storyFolderWatcher = null;
let storyWatchDebounce = null;
let mainWindow = null;
let desktopUpdater = null;
const activeSubscriptions = new Map();

function getDesktopUpdater() {
  if (!desktopUpdater) {
    desktopUpdater = createDesktopUpdater({
      platform: process.platform,
      isPackaged: app.isPackaged,
      currentVersion: app.getVersion(),
      getBetaPresetMode: () => betaPresetStore.getBetaPreservationMode(),
      preserveBetaPreset: () => betaPresetStore.preserveForUpdate(),
      portableExePath: process.env.XUELUO_PORTABLE_EXE,
      localAppDataDir: process.env.LOCALAPPDATA || app.getPath('temp'),
      userDataDir: app.getPath('userData'),
      execPath: process.execPath,
      resourcesPath: process.resourcesPath,
      openExternal: (url) => shell.openExternal(url),
      quitApp: () => app.quit(),
      onStateChange: (nextState) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('xueluo:update:state', nextState);
        }
      }
    });
  }
  return desktopUpdater;
}

function stopStoryFolderWatcher() {
  if (storyWatchDebounce) {
    clearTimeout(storyWatchDebounce);
    storyWatchDebounce = null;
  }
  if (storyFolderWatcher) {
    try {
      storyFolderWatcher.close();
    } catch {
      // ignore watcher close error
    }
    storyFolderWatcher = null;
  }
}

function syncStoryFolderWatcher() {
  stopStoryFolderWatcher();
  const cfg = getStoryOverrideConfig();
  if (!cfg.enabled || cfg.mode !== 'folder' || !cfg.folderPath || !fs.existsSync(cfg.folderPath)) {
    return;
  }
  try {
    storyFolderWatcher = watchStoryFolder(cfg.folderPath, filename => {
      if (storyWatchDebounce) clearTimeout(storyWatchDebounce);
      storyWatchDebounce = setTimeout(async () => {
        try {
          const status = await inspectStoryOverrideStatus(storyRoot, cfg);
          if (cfg !== getStoryOverrideConfig()) return;
          if (status.health.ok) await ensureRuntime(true);
          if (cfg !== getStoryOverrideConfig()) return;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('xueluo:story-override:changed', {
              reason: 'file_saved',
              filename: filename ? String(filename) : null,
              status
            });
          }
        } catch (err) {
          console.warn('[xueluo-desktop] auto hot-reload failed:', err?.message || err);
        }
      }, 350);
    });
    storyFolderWatcher.on('error', err => {
      console.warn('[xueluo-desktop] folder watch interrupted:', err.message);
    });
  } catch (err) {
    console.warn('[xueluo-desktop] folder watch unavailable:', err?.message || err);
  }
}

function getStoryOverrideConfig() {
  if (!storyOverrideConfig) {
    storyOverrideConfig = loadStoryOverrideConfig(storyOverridePath);
  }
  return storyOverrideConfig;
}

async function getSecretStore() {
  if (app.isPackaged) {
    const devDir = path.resolve(process.execPath, '..', '..', '..', '.local-data');
    packagedMigration ??= migratePackagedDevData(devDir, dataDir).catch((err) => {
      packagedMigration = null;
      throw err;
    });
    await packagedMigration;
  }
  if (!secretStoreInstance) {
    secretStoreInstance = new DesktopSecretStore(secretsPath, legacySecretsPath);
  }
  return secretStoreInstance;
}

async function ensureRuntime(forceRebuild = false) {
  // The window can probe the host while SQLite is still opening. Join that
  // boot instead of migrating data or activating presets twice.
  if (runtimeBoot) {
    if (!forceRebuild) return runtimeBoot;
    await runtimeBoot.catch(() => {});
    return ensureRuntime(true);
  }
  if (runtime && !forceRebuild) return runtime;
  if (app.isPackaged) packagedBooks ??= cachePackagedBooks(storyRoot);
  runtimeBoot = initializeRuntime().finally(() => { runtimeBoot = null; });
  return runtimeBoot;
}

async function initializeRuntime() {
  if (!fs.existsSync(engineBundlePath)) {
    throw new Error('Engine bundle missing. Run `npm run build:engine` first.');
  }
  if (!engineModCache) {
    engineModCache = await import(pathToFileURL(engineBundlePath).href);
  }
  const secretStore = await getSecretStore();
  await secretStore.serialize(() => secretStore.load());
  if (!sqliteDriver) {
    sqliteDriver = new ElectronSqliteDriver(dbPath);
  }
  const { profiles } = betaPresetStore.loadEffectiveProfiles();
  runtime = await engineModCache.createDevelopmentGameRuntime({
    builtinWriters: profiles,
    recallEncoder,
    sqlite: sqliteDriver,
    http: nativeHttpTransport,
    secrets: secretStore,
    storySource: createOverlayStoryLoader(storyRoot, getStoryOverrideConfig, await packagedBooks)
  });

  // Auto-activate default built-in experience model on first launch when no API key is saved yet
  const builtin = resolveBuiltinProfile(profiles);
  if (builtin) {
    try {
      const current = await runtime.getModelConfig();
      if (!current?.has_api_key) {
        await runtime.saveModelConfig(toSaveModelConfigInput(builtin));
        console.log('[xueluo-desktop] auto-activated built-in model');
      }
    } catch {
      console.warn('[xueluo-desktop] built-in auto-activation skipped');
    }
  }
  return runtime;
}

function getWinState(win) {
  return {
    maximized: win.isMaximized(),
    alwaysOnTop: win.isAlwaysOnTop(),
    fullScreen: win.isFullScreen()
  };
}

function broadcastWinState(win) {
  if (!win.isDestroyed()) {
    win.webContents.send('xueluo:win:state-changed', getWinState(win));
  }
}

function loadSavedWindowBounds() {
  const fallback = { width: 1360, height: 860, maximized: false };
  try {
    const raw = fs.readFileSync(windowStatePath, 'utf8');
    const saved = JSON.parse(raw);
    const width = Math.max(980, Number(saved.width) || fallback.width);
    const height = Math.max(660, Number(saved.height) || fallback.height);
    const x = typeof saved.x === 'number' ? saved.x : undefined;
    const y = typeof saved.y === 'number' ? saved.y : undefined;
    const maximized = Boolean(saved.maximized);

    if (typeof x === 'number' && typeof y === 'number') {
      const display = screen.getDisplayMatching({ x, y, width, height });
      const wa = display.workArea;
      const clampedW = Math.min(width, wa.width);
      const clampedH = Math.min(height, wa.height);
      const clampedX = Math.max(wa.x, Math.min(x, wa.x + wa.width - clampedW));
      const clampedY = Math.max(wa.y, Math.min(y, wa.y + wa.height - clampedH));
      return { x: clampedX, y: clampedY, width: clampedW, height: clampedH, maximized };
    }
    return { width, height, maximized };
  } catch {
    return fallback;
  }
}

function saveWindowBounds(win) {
  if (!win || win.isDestroyed()) return;
  try {
    fs.mkdirSync(path.dirname(windowStatePath), { recursive: true });
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(
      windowStatePath,
      JSON.stringify(
        {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          maximized
        },
        null,
        2
      ),
      'utf8'
    );
  } catch {
    // ignore bounds persistence error
  }
}

function buildMacApplicationMenu() {
  return Menu.buildFromTemplate([
    {
      label: '雪落无声',
      submenu: [
        { label: '关于《哀鸿 · 雪落无声》', role: 'about' },
        { type: 'separator' },
        { label: '隐藏 雪落无声', role: 'hide' },
        { label: '隐藏其他', role: 'hideOthers' },
        { label: '全部显示', role: 'unhide' },
        { type: 'separator' },
        { label: '退出 雪落无声', role: 'quit' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '缩放', role: 'zoom' },
        { type: 'separator' },
        { label: '前置全部窗口', role: 'front' }
      ]
    }
  ]);
}

function createMainWindow() {
  const isMac = process.platform === 'darwin';
  if (isMac) {
    // macOS requires Edit menu roles so Cmd+C / Cmd+V / Cmd+A / Cmd+Q work inside inputs
    Menu.setApplicationMenu(buildMacApplicationMenu());
  } else {
    Menu.setApplicationMenu(null);
  }

  const savedBounds = loadSavedWindowBounds();
  const hasPosition = typeof savedBounds.x === 'number' && typeof savedBounds.y === 'number';

  const win = new BrowserWindow({
    x: savedBounds.x,
    y: savedBounds.y,
    width: savedBounds.width,
    height: savedBounds.height,
    minWidth: 980,
    minHeight: 660,
    title: '哀鸿 · 雪落无声',
    icon: fs.existsSync(appIconPath) ? appIconPath : undefined,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 14, y: 14 }
        }
      : {
          frame: false,
          autoHideMenuBar: true
        }),
    backgroundColor: '#111A15',
    show: false,
    center: !hasPosition,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  if (savedBounds.maximized) {
    win.maximize();
  }

  let saveBoundsTimer = null;
  const scheduleBoundsSave = () => {
    if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
    saveBoundsTimer = setTimeout(() => saveWindowBounds(win), 350);
  };
  win.on('resize', scheduleBoundsSave);
  win.on('move', scheduleBoundsSave);
  win.on('close', () => saveWindowBounds(win));
  win.on('closed', () => {
    if (saveBoundsTimer) {
      clearTimeout(saveBoundsTimer);
      saveBoundsTimer = null;
    }
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  // Clean Chinese native right-click context menu for reader selection & text inputs
  win.webContents.on('context-menu', (_event, params) => {
    const template = [];
    if (params.isEditable) {
      template.push(
        { label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
        { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
        { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll }
      );
    } else if (params.selectionText && params.selectionText.trim().length > 0) {
      template.push(
        { label: '复制', role: 'copy' },
        { label: '全选', role: 'selectAll' }
      );
    }
    if (template.length > 0) {
      Menu.buildFromTemplate(template).popup({ window: win });
    }
  });

  let windowShown = false;
  const revealWindow = () => {
    if (windowShown || win.isDestroyed()) return;
    windowShown = true;
    win.show();
    win.focus();
  };

  win.once('ready-to-show', () => {
    console.log('[xueluo-desktop] window ready-to-show');
    revealWindow();
  });

  // Safety fallback in case ready-to-show is delayed on headless/slow GPU
  setTimeout(revealWindow, 1800);

  win.webContents.on('did-fail-load', (_event, errorCode, errorDesc, validatedURL) => {
    console.error('[xueluo-desktop] did-fail-load:', errorCode, errorDesc, validatedURL);
  });

  win.webContents.on('did-finish-load', () => {
    console.log('[xueluo-desktop] did-finish-load:', win.webContents.getURL());
  });

  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) {
      console.error('[xueluo-renderer]', message);
    }
  });

  win.on('maximize', () => broadcastWinState(win));
  win.on('unmaximize', () => broadcastWinState(win));
  win.on('enter-full-screen', () => broadcastWinState(win));
  win.on('leave-full-screen', () => broadcastWinState(win));
  win.on('always-on-top-changed', () => broadcastWinState(win));

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const devUrl = process.env.XUELUO_DEV_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadURL('app://xueluo/index.html');
  }

  mainWindow = win;
}

ipcMain.handle('xueluo:health', async () => {
  try {
    await ensureRuntime();
    return {
      ok: true,
      engine: '@xueluo/engine@0.2.0',
      sqlite_file: app.isPackaged ? dbPath : path.relative(repoRoot, dbPath)
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Engine boot failed'
    };
  }
});

ipcMain.handle('xueluo:rpc', async (_event, method, args = []) => {
  if (!ALLOWED_RPC_METHODS.has(method)) {
    return {
      ok: false,
      error: {
        code: 'UNSUPPORTED_OPERATION',
        retryable: false,
        message: `不支持的方法：${String(method)}`,
        recovery: 'none'
      }
    };
  }
  try {
    const rt = await ensureRuntime();
    if (typeof rt[method] !== 'function') {
      return {
        ok: false,
        error: {
          code: 'UNSUPPORTED_OPERATION',
          retryable: false,
          message: `当前引擎尚未支持方法：${String(method)}`,
          recovery: 'none'
        }
      };
    }
    const data = await rt[method](...(Array.isArray(args) ? args : []));
    return { ok: true, data };
  } catch (err) {
    const detail =
      err && typeof err === 'object' && 'detail' in err
        ? err.detail
        : {
            code: 'STORAGE_ERROR',
            retryable: true,
            message: err instanceof Error ? err.message : '本地引擎调用失败',
            recovery: 'get_player_state'
          };
    return { ok: false, error: detail };
  }
});

ipcMain.handle('xueluo:list-models', async (_event, input = {}) => {
  return fetchAvailableModels({
    provider: input.provider || 'openai_compatible',
    baseUrl: input.base_url || '',
    apiKey: input.api_key,
    secretStore: await getSecretStore()
  });
});

ipcMain.handle('xueluo:builtin-status', async () => {
  const { profiles, source, hasPreserved } = betaPresetStore.loadEffectiveProfiles();
  const extra = { source, preserved: source === 'preserved' || hasPreserved };
  if (profiles.length === 0) return { ...toPublicBuiltinStatus(profiles, null), ...extra };
  try {
    const rt = await ensureRuntime();
    const cur = await rt.getModelConfig();
    return { ...toPublicBuiltinStatus(profiles, cur), ...extra };
  } catch {
    return { ...toPublicBuiltinStatus(profiles, null), ...extra };
  }
});

ipcMain.handle('xueluo:activate-builtin', async (_event, profileId) => {
  const { profiles } = betaPresetStore.loadEffectiveProfiles();
  const builtin = resolveBuiltinProfile(profiles, typeof profileId === 'string' ? profileId : undefined);
  if (!builtin) {
    return {
      ok: false,
      error: {
        code: 'MODEL_NOT_CONFIGURED',
        retryable: false,
        message: '此安装包未内置体验模型，请在「自定义 API」中填写你自己的接口。',
        recovery: 'model_config'
      }
    };
  }
  try {
    const rt = await ensureRuntime();
    const saved = await rt.saveModelConfig(toSaveModelConfigInput(builtin));
    const data = {};
    for (const field of ['provider', 'base_url', 'model', 'has_api_key', 'extractor_model',
      'extractor_provider', 'extractor_base_url', 'has_extractor_api_key', 'timeout_seconds']) {
      const value = saved[field];
      if (value === null || ['string', 'boolean', 'number'].includes(typeof value)) data[field] = value;
    }
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      error: {
        code: 'STORAGE_ERROR',
        retryable: true,
        message: '启用内置模型失败，请检查本机密钥库后重试。',
        recovery: 'none'
      }
    };
  }
});

ipcMain.handle('xueluo:builtin-clear-preserved', async () => {
  try {
    const { previousProfiles, hadUnreadablePreserved } = await betaPresetStore.clearPreserved();
    const afterClear = betaPresetStore.loadEffectiveProfiles();
    let cleanup;
    if (afterClear.hasBundled) {
      cleanup = {
        shouldSave: false,
        patch: null,
        clearedWriterKey: false,
        clearedExtractorKey: false,
        keptCurrentConfig: true,
        unverifiable: false,
        message: '已清除本机旧保留缓存；当前安装包仍自带内置线路，已保留当前模型配置。'
      };
    } else {
      const rt = await ensureRuntime();
      const cur = await rt.getModelConfig().catch(() => null);
      const secretStore = await getSecretStore();
      cleanup = await planActiveConfigCleanupAfterClear({
        currentConfig: cur,
        previousProfiles,
        hadUnreadablePreserved,
        readSecret: (credId) => secretStore.get(credId)
      });
      if (cleanup.shouldSave && cleanup.patch) {
        await rt.saveModelConfig(cleanup.patch);
      }
    }
    const rebuilt = await ensureRuntime(true);
    const nextCur = await rebuilt.getModelConfig().catch(() => null);
    const { profiles, source, hasPreserved } = betaPresetStore.loadEffectiveProfiles();
    return {
      ok: true,
      data: {
        status: {
          ...toPublicBuiltinStatus(profiles, nextCur),
          source,
          preserved: source === 'preserved' || hasPreserved
        },
        clearedWriterKey: cleanup.clearedWriterKey,
        clearedExtractorKey: cleanup.clearedExtractorKey,
        keptCurrentConfig: cleanup.keptCurrentConfig,
        unverifiable: cleanup.unverifiable,
        message: cleanup.message
      }
    };
  } catch {
    return {
      ok: false,
      error: {
        code: 'STORAGE_ERROR',
        retryable: true,
        message: '清除本机保留的内测线路失败，请重试。',
        recovery: 'none'
      }
    };
  }
});

ipcMain.handle('xueluo:diagnostics:export', async (_event, campaignId) => {
  try {
    await ensureRuntime();
    if (!sqliteDriver) {
      return { ok: false, error: 'SQLite driver not ready' };
    }
    return await collectSqliteCampaignDiagnostics(sqliteDriver, campaignId, hostConsoleLogs);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Diagnostics export failed'
    };
  }
});

ipcMain.handle('xueluo:subscribe', async (event, subId, campaignId, afterCursor) => {
  try {
    const rt = await ensureRuntime();
    const unsub = rt.subscribeEvents(campaignId, Number(afterCursor || 0), (ev) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send(`xueluo:event:${subId}`, ev);
      }
    });
    activeSubscriptions.set(subId, unsub);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

ipcMain.handle('xueluo:unsubscribe', async (_event, subId) => {
  const unsub = activeSubscriptions.get(subId);
  if (unsub) {
    unsub();
    activeSubscriptions.delete(subId);
  }
  return { ok: true };
});

ipcMain.handle('xueluo:win:minimize', () => {
  mainWindow?.minimize();
});

ipcMain.handle('xueluo:win:toggle-maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return getWinState(mainWindow);
});

ipcMain.handle('xueluo:win:close', () => {
  mainWindow?.close();
});

ipcMain.handle('xueluo:win:toggle-pin', () => {
  if (!mainWindow) return;
  mainWindow.setAlwaysOnTop(!mainWindow.isAlwaysOnTop());
  broadcastWinState(mainWindow);
  return getWinState(mainWindow);
});

ipcMain.handle('xueluo:win:state', () => {
  return mainWindow ? getWinState(mainWindow) : { maximized: false, alwaysOnTop: false };
});

ipcMain.handle('xueluo:fs:save-text', async (_event, opts = {}) => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showSaveDialog(mainWindow, {
    title: opts.title || '保存文件',
    defaultPath: opts.defaultName || 'export.txt',
    filters: Array.isArray(opts.filters) ? opts.filters : undefined
  });
  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }
  await fsp.writeFile(result.filePath, String(opts.content ?? ''), 'utf8');
  return { canceled: false, filePath: result.filePath };
});

ipcMain.handle('xueluo:fs:save-binary', async (_event, opts = {}) => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showSaveDialog(mainWindow, {
    title: opts.title || '保存图片',
    defaultPath: opts.defaultName || 'xueluo-cg.webp',
    filters: Array.isArray(opts.filters) ? opts.filters : undefined
  });
  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }
  const buf = Buffer.from(String(opts.base64 ?? ''), 'base64');
  await fsp.writeFile(result.filePath, buf);
  return { canceled: false, filePath: result.filePath };
});

ipcMain.handle('xueluo:fs:open-text', async (_event, opts = {}) => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: opts.title || '选择文件',
    properties: ['openFile'],
    filters: Array.isArray(opts.filters) ? opts.filters : undefined
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { canceled: true };
  }
  const filePath = result.filePaths[0];
  const content = await fsp.readFile(filePath, 'utf8');
  return { canceled: false, filePath, content };
});

ipcMain.handle('xueluo:fs:open-data-folder', async () => {
  await fsp.mkdir(dataDir, { recursive: true });
  await shell.openPath(dataDir);
  return { ok: true, path: dataDir };
});

ipcMain.handle('xueluo:update:status', () => getDesktopUpdater().getStatus());
ipcMain.handle('xueluo:update:check', () => getDesktopUpdater().checkForUpdates());
ipcMain.handle('xueluo:update:download', () => getDesktopUpdater().downloadUpdate());
ipcMain.handle('xueluo:update:cancel', () => getDesktopUpdater().cancelDownload());
ipcMain.handle('xueluo:update:apply', () => getDesktopUpdater().applyUpdate());
ipcMain.handle('xueluo:update:open-release', () => getDesktopUpdater().openReleasePage());

// Writer Workbench: non-destructive story override & hot-reload IPC handlers
async function activateStoryOverride(next, persist = true) {
  const status = await validateStoryOverride(storyRoot, next);
  // The runtime reads getStoryOverrideConfig lazily. An interrupted rebuild
  // or save must leave the current draft and its folder watch intact.
  await ensureRuntime(true);
  if (persist) await saveStoryOverrideConfig(storyOverridePath, next);
  storyOverrideConfig = next;
  syncStoryFolderWatcher();
  return status;
}

ipcMain.handle('xueluo:story-override:status', async () => {
  return inspectStoryOverrideStatus(storyRoot, getStoryOverrideConfig());
});

ipcMain.handle('xueluo:story-override:pick-folder', async () => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择本地编剧模组目录（含 00_开团与主持手册.md / 01_人物.md 等）',
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { canceled: true };
  }
  const folderPath = result.filePaths[0];
  const status = await activateStoryOverride(folderStoryConfig(folderPath));
  return { canceled: false, status };
});

ipcMain.handle('xueluo:story-override:export-starter', async () => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择一个空文件夹，导出当前整套可编辑文稿并挂载',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { canceled: true };
  }
  const folderPath = result.filePaths[0];
  const exported = await exportEditableStoryCopy(storyRoot, folderPath, getStoryOverrideConfig());
  const status = await activateStoryOverride(folderStoryConfig(folderPath));
  await shell.openPath(folderPath);
  return { canceled: false, exported, status };
});

ipcMain.handle('xueluo:story-override:open-folder', async () => {
  const cfg = getStoryOverrideConfig();
  if (cfg.enabled && cfg.mode === 'folder' && cfg.folderPath && fs.existsSync(cfg.folderPath)) {
    await shell.openPath(cfg.folderPath);
    return { ok: true, path: cfg.folderPath };
  }
  return { ok: false, message: '尚未挂载本地文稿目录' };
});

ipcMain.handle('xueluo:story-override:read-supplement', async () => {
  const text = await readSupplementRule(storyRoot, getStoryOverrideConfig());
  return { ok: true, text };
});

ipcMain.handle('xueluo:story-override:save-supplement', async (_event, text) => {
  storyOverrideConfig = await writeSupplementRule(
    storyOverridePath,
    getStoryOverrideConfig(),
    String(text ?? '')
  );
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  return inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
});

ipcMain.handle('xueluo:story-override:read-section', async (_event, fileName, target) => {
  return readSectionBody(storyRoot, getStoryOverrideConfig(), String(fileName), String(target));
});

ipcMain.handle('xueluo:story-override:list-chapters', async (_event, fileName) => {
  return listBookChapters(storyRoot, getStoryOverrideConfig(), String(fileName));
});

ipcMain.handle('xueluo:story-override:read-worldbook', async () => {
  return readWorldbook(storyRoot, getStoryOverrideConfig());
});

ipcMain.handle('xueluo:story-override:save-worldbook', async (_event, doc) => {
  storyOverrideConfig = await writeWorldbook(
    storyRoot,
    storyOverridePath,
    getStoryOverrideConfig(),
    doc
  );
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  return inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
});

ipcMain.handle('xueluo:story-override:save-section', async (_event, fileName, target, newBody) => {
  storyOverrideConfig = await writeSectionBody(
    storyRoot,
    storyOverridePath,
    getStoryOverrideConfig(),
    String(fileName),
    String(target),
    String(newBody ?? '')
  );
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  return inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
});

ipcMain.handle('xueluo:story-override:save-director-note', async (_event, fileName, target, noteText) => {
  storyOverrideConfig = await writeStageDirectorNote(
    storyRoot,
    storyOverridePath,
    getStoryOverrideConfig(),
    String(fileName),
    String(target),
    String(noteText ?? '')
  );
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  return inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
});

ipcMain.handle('xueluo:story-override:set-folder', async (_event, folderPath) => {
  if (typeof folderPath !== 'string' || !folderPath.trim() || !fs.existsSync(folderPath.trim())) {
    throw new Error('所选目录不存在或无法访问');
  }
  return activateStoryOverride(folderStoryConfig(folderPath.trim()));
});

ipcMain.handle('xueluo:story-override:set-files', async (_event, filesMap) => {
  return activateStoryOverride(importedStoryConfig(getStoryOverrideConfig(), filesMap));
});

ipcMain.handle('xueluo:story-override:reload', async () => {
  return activateStoryOverride(loadStoryOverrideConfig(storyOverridePath, { strict: true }), false);
});

ipcMain.handle('xueluo:story-override:clear', async () => {
  return activateStoryOverride({
    enabled: false, mode: 'builtin', folderPath: null, files: {}, updatedAt: new Date().toISOString()
  });
});

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    console.log('[xueluo-desktop] app ready, registering app:// protocol');
    const AUDIO_MIME = {
      '.ogg': 'audio/ogg',
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav',
      '.m4a': 'audio/mp4',
      '.flac': 'audio/flac',
      '.webm': 'audio/webm'
    };

    protocol.handle('app', (request) => {
      const url = new URL(request.url);
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (!rel || rel.endsWith('/')) rel = 'index.html';
      const target = path.resolve(distRoot, rel);
      const safeTarget =
        target.startsWith(path.resolve(distRoot) + path.sep) || target === path.resolve(distRoot)
          ? target
          : path.join(distRoot, 'index.html');

      const ext = path.extname(safeTarget).toLowerCase();
      const contentType = AUDIO_MIME[ext];
      if (contentType && fs.existsSync(safeTarget)) {
        const total = fs.statSync(safeTarget).size;
        const rangeHeader = request.headers.get('range');
        if (rangeHeader && total > 0) {
          const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
          const start = match && match[1] ? Number.parseInt(match[1], 10) : 0;
          const end =
            match && match[2] ? Math.min(Number.parseInt(match[2], 10), total - 1) : total - 1;
          const clampedStart = Math.max(0, Math.min(start, total - 1));
          const clampedEnd = Math.max(clampedStart, Math.min(end, total - 1));
          const chunkSize = clampedEnd - clampedStart + 1;
          const stream = Readable.toWeb(
            fs.createReadStream(safeTarget, { start: clampedStart, end: clampedEnd })
          );
          return new Response(stream, {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(chunkSize),
              'Content-Range': `bytes ${clampedStart}-${clampedEnd}/${total}`,
              'Accept-Ranges': 'bytes'
            }
          });
        }
        const stream = Readable.toWeb(fs.createReadStream(safeTarget));
        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(total),
            'Accept-Ranges': 'bytes'
          }
        });
      }

      return net.fetch(pathToFileURL(safeTarget).toString());
    });

    createMainWindow();
    void getDesktopUpdater().cleanupStaleStaging();
    void ensureRuntime()
      .then(() => {
        syncStoryFolderWatcher();
        console.log('[xueluo-desktop] local engine ready');
      })
      .catch(() => {
        console.error('[xueluo-desktop] runtime init failed');
      });
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    } else if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('before-quit', () => {
    recallEncoder?.close();
    stopStoryFolderWatcher();
    for (const unsub of activeSubscriptions.values()) unsub();
    activeSubscriptions.clear();
    runtime = null;
    sqliteDriver?.close();
    sqliteDriver = null;
  });

  app.on('window-all-closed', () => {
    stopStoryFolderWatcher();
    for (const unsub of activeSubscriptions.values()) unsub();
    activeSubscriptions.clear();
    if (process.platform !== 'darwin') {
      runtime = null;
      sqliteDriver?.close();
      sqliteDriver = null;
      app.quit();
    }
  });
}
