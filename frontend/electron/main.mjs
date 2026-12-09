import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  loadBuiltinProfiles,
  resolveBuiltinProfile,
  toPublicBuiltinStatus,
  toSaveModelConfigInput
} from '../server/builtinModelLoader.mjs';
import {
  collectSqliteCampaignDiagnostics,
  redactSecrets
} from '../server/diagnosticsCollector.mjs';
import { fetchAvailableModels } from '../server/modelListFetcher.mjs';
import {
  ALLOWED_OVERRIDE_FILES,
  createOverlayStoryLoader,
  exportEditableStoryCopy,
  inspectStoryOverrideStatus,
  listBookChapters,
  loadStoryOverrideConfig,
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

// One-time seamless migration when switching from dev `.cmd` launch to packaged `.exe` on this PC
if (app.isPackaged && !fs.existsSync(dbPath)) {
  const devDataDir = path.resolve(process.execPath, '..', '..', '..', '.local-data');
  if (fs.existsSync(path.join(devDataDir, 'xueluo.sqlite'))) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      for (const fname of ['xueluo.sqlite', 'secrets.dpapi.json', 'secrets.json', 'window-state.json']) {
        const src = path.join(devDataDir, fname);
        const dst = path.join(dataDir, fname);
        if (fs.existsSync(src) && !fs.existsSync(dst)) {
          fs.copyFileSync(src, dst);
        }
      }
    } catch {
      // non-fatal: starts clean if copy fails
    }
  }
}
const storyRoot = app.isPackaged
  ? (fs.existsSync(path.join(process.resourcesPath, 'story-v23-4'))
      ? path.join(process.resourcesPath, 'story-v23-4')
      : fs.existsSync(path.join(process.resourcesPath, '哀鸿·雪落无声_v23.4'))
        ? path.join(process.resourcesPath, '哀鸿·雪落无声_v23.4')
        : fs.existsSync(path.join(process.resourcesPath, 'story-v22-8'))
          ? path.join(process.resourcesPath, 'story-v22-8')
          : path.join(process.resourcesPath, 'story-v22'))
  : path.join(repoRoot, '哀鸿·雪落无声_v23.4');
const engineBundlePath = path.join(frontendRoot, 'dist-electron', 'engine.mjs');
const distRoot = path.join(frontendRoot, 'dist');
const defaultWorldbookPath = fs.existsSync(path.join(distRoot, 'default-worldbook.json'))
  ? path.join(distRoot, 'default-worldbook.json')
  : path.join(frontendRoot, 'public', 'default-worldbook.json');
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

/**
 * OS-encrypted SecretStore backed by Electron safeStorage (Windows DPAPI / macOS Keychain).
 */
class DesktopSecretStore {
  constructor(filePath, fallbackPath) {
    this.filePath = filePath;
    this.fallbackPath = fallbackPath;
    this.cache = null;
  }

  async load() {
    if (this.cache) return this.cache;
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8');
      this.cache = JSON.parse(raw);
    } catch {
      // One-time import from dev plain file if present
      try {
        const legacy = JSON.parse(await fsp.readFile(this.fallbackPath, 'utf8'));
        this.cache = {};
        for (const [k, v] of Object.entries(legacy)) {
          if (typeof v === 'string') {
            this.cache[k] = this.seal(v);
          }
        }
        await this.flush();
      } catch {
        this.cache = {};
      }
    }
    return this.cache;
  }

  seal(plain) {
    if (safeStorage.isEncryptionAvailable()) {
      try {
        return { enc: 'dpapi', v: safeStorage.encryptString(plain).toString('base64') };
      } catch {
        // Fall back to plain file storage if OS Keychain rejects unsigned access
      }
    }
    return { enc: 'plain', v: plain };
  }

  unseal(entry) {
    if (!entry) return null;
    if (typeof entry === 'string') return entry;
    if (entry.enc === 'dpapi' && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(entry.v, 'base64'));
    }
    return typeof entry.v === 'string' ? entry.v : null;
  }

  async flush() {
    await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
    await fsp.writeFile(this.filePath, JSON.stringify(this.cache ?? {}, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    });
  }

  async get(key) {
    const map = await this.load();
    try {
      return this.unseal(map[key]);
    } catch {
      return null;
    }
  }

  async set(key, value) {
    const map = await this.load();
    map[key] = this.seal(value);
    await this.flush();
  }

  async delete(key) {
    const map = await this.load();
    delete map[key];
    await this.flush();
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
let runtime = null;
let engineModCache = null;
let storyOverrideConfig = null;
let storyFolderWatcher = null;
let storyWatchDebounce = null;
let mainWindow = null;
const activeSubscriptions = new Map();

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
    storyFolderWatcher = fs.watch(cfg.folderPath, (_eventType, filename) => {
      if (filename && !/\.md$/i.test(String(filename))) return;
      if (storyWatchDebounce) clearTimeout(storyWatchDebounce);
      storyWatchDebounce = setTimeout(async () => {
        try {
          await ensureRuntime(true);
          const status = await inspectStoryOverrideStatus(storyRoot, getStoryOverrideConfig());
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

function getSecretStore() {
  if (!secretStoreInstance) {
    secretStoreInstance = new DesktopSecretStore(secretsPath, legacySecretsPath);
  }
  return secretStoreInstance;
}

async function ensureRuntime(forceRebuild = false) {
  if (runtime && !forceRebuild) return runtime;
  if (!fs.existsSync(engineBundlePath)) {
    throw new Error('Engine bundle missing. Run `npm run build:engine` first.');
  }
  if (!engineModCache) {
    engineModCache = await import(pathToFileURL(engineBundlePath).href);
  }
  if (!sqliteDriver) {
    sqliteDriver = new ElectronSqliteDriver(dbPath);
  }
  runtime = await engineModCache.createDevelopmentGameRuntime({
    sqlite: sqliteDriver,
    http: nativeHttpTransport,
    secrets: getSecretStore(),
    storySource: createOverlayStoryLoader(storyRoot, getStoryOverrideConfig, defaultWorldbookPath)
  });

  // Auto-activate default built-in experience model on first launch when no API key is saved yet
  const builtin = resolveBuiltinProfile(loadBuiltinProfiles(frontendRoot));
  if (builtin) {
    try {
      const current = await runtime.getModelConfig();
      if (!current?.has_api_key) {
        await runtime.saveModelConfig(toSaveModelConfigInput(builtin));
        console.log('[xueluo-desktop] auto-activated built-in model:', builtin.label);
      }
    } catch (err) {
      console.warn('[xueluo-desktop] built-in auto-activation skipped:', err?.message || err);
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
    secretStore: getSecretStore()
  });
});

ipcMain.handle('xueluo:builtin-status', async () => {
  const profiles = loadBuiltinProfiles(frontendRoot);
  if (profiles.length === 0) return toPublicBuiltinStatus(profiles, null);
  try {
    const rt = await ensureRuntime();
    const cur = await rt.getModelConfig();
    return toPublicBuiltinStatus(profiles, cur);
  } catch {
    return toPublicBuiltinStatus(profiles, null);
  }
});

ipcMain.handle('xueluo:activate-builtin', async (_event, profileId) => {
  const profiles = loadBuiltinProfiles(frontendRoot);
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
    return { ok: true, data: saved };
  } catch (err) {
    return {
      ok: false,
      error: {
        code: 'STORAGE_ERROR',
        retryable: true,
        message: err instanceof Error ? err.message : '启用内置模型失败',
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

// Writer Workbench: non-destructive story override & hot-reload IPC handlers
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
  storyOverrideConfig = {
    enabled: true,
    mode: 'folder',
    folderPath,
    files: {},
    updatedAt: new Date().toISOString()
  };
  await saveStoryOverrideConfig(storyOverridePath, storyOverrideConfig);
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
  return { canceled: false, status };
});

ipcMain.handle('xueluo:story-override:export-starter', async () => {
  if (!mainWindow) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择一个空文件夹，自动导出可编辑的官方文稿副本并挂载',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths?.[0]) {
    return { canceled: true };
  }
  const folderPath = result.filePaths[0];
  const exported = await exportEditableStoryCopy(
    storyRoot,
    folderPath,
    getStoryOverrideConfig(),
    defaultWorldbookPath
  );
  storyOverrideConfig = {
    enabled: true,
    mode: 'folder',
    folderPath,
    files: {},
    updatedAt: new Date().toISOString()
  };
  await saveStoryOverrideConfig(storyOverridePath, storyOverrideConfig);
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  await shell.openPath(folderPath);
  const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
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
  return readWorldbook(storyRoot, getStoryOverrideConfig(), defaultWorldbookPath);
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
  storyOverrideConfig = {
    enabled: true,
    mode: 'folder',
    folderPath: folderPath.trim(),
    files: {},
    updatedAt: new Date().toISOString()
  };
  await saveStoryOverrideConfig(storyOverridePath, storyOverrideConfig);
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  return inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
});

ipcMain.handle('xueluo:story-override:set-files', async (_event, filesMap) => {
  const cur = getStoryOverrideConfig();
  const nextFiles = cur.mode === 'files' && cur.files ? { ...cur.files } : {};
  if (filesMap && typeof filesMap === 'object') {
    for (const [name, content] of Object.entries(filesMap)) {
      if (ALLOWED_OVERRIDE_FILES.has(name) && typeof content === 'string') {
        nextFiles[name] = content;
      }
    }
  }
  storyOverrideConfig = {
    enabled: Object.keys(nextFiles).length > 0,
    mode: Object.keys(nextFiles).length > 0 ? 'files' : 'builtin',
    folderPath: null,
    files: nextFiles,
    updatedAt: new Date().toISOString()
  };
  await saveStoryOverrideConfig(storyOverridePath, storyOverrideConfig);
  await ensureRuntime(true);
  return inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
});

ipcMain.handle('xueluo:story-override:reload', async () => {
  storyOverrideConfig = loadStoryOverrideConfig(storyOverridePath);
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  return inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
});

ipcMain.handle('xueluo:story-override:clear', async () => {
  storyOverrideConfig = {
    enabled: false,
    mode: 'builtin',
    folderPath: null,
    files: {},
    updatedAt: new Date().toISOString()
  };
  await saveStoryOverrideConfig(storyOverridePath, storyOverrideConfig);
  await ensureRuntime(true);
  syncStoryFolderWatcher();
  return inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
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

    await ensureRuntime()
      .then(() => {
        syncStoryFolderWatcher();
        console.log('[xueluo-desktop] Codex local SQLite engine ready:', dbPath);
      })
      .catch((err) => {
        console.error('[xueluo-desktop] runtime init warning:', err);
      });
    createMainWindow();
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
