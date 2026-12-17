import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { localRecall } from './localRecall.mjs';
import {
  loadBuiltinProfiles,
  resolveBuiltinProfile,
  toPublicBuiltinStatus,
  toSaveModelConfigInput
} from './builtinModelLoader.mjs';
import { collectSqliteCampaignDiagnostics } from './diagnosticsCollector.mjs';
import { fetchAvailableModels } from './modelListFetcher.mjs';
import {
  ALLOWED_OVERRIDE_FILES,
  CHARACTERS_FILE,
  MANUAL_FILE,
  createOverlayStoryLoader,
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
} from './storyOverrideLoader.mjs';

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

class LocalNodeSqliteDriver {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    this.tail = Promise.resolve();
  }

  serialize(work) {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => {});
    return next;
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

class LocalFileSecretStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.cache = null;
    this.queue = Promise.resolve();
  }

  serialize(fn) {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async load() {
    if (this.cache) return this.cache;
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Secret store JSON root must be an object');
      }
      this.cache = parsed;
    } catch (err) {
      if (err && typeof err === 'object' && err.code === 'ENOENT') {
        this.cache = {};
      } else {
        throw new Error(
          'Refusing to overwrite corrupted local secret store (SECRET_STORE_CORRUPT). Inspect or remove the store file manually before saving again.'
        );
      }
    }
    return this.cache;
  }

  async flush() {
    const data = this.cache ?? {};
    const dir = path.dirname(this.filePath);
    await fsp.mkdir(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    try {
      await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2), {
        encoding: 'utf8',
        mode: 0o600
      });
      await fsp.rename(tmpPath, this.filePath);
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  get(key) {
    return this.serialize(async () => {
      const map = await this.load();
      return map[key] ?? null;
    });
  }

  set(key, value) {
    return this.serialize(async () => {
      const map = await this.load();
      const prevExists = Object.prototype.hasOwnProperty.call(map, key);
      const prevValue = map[key];
      map[key] = value;
      try {
        await this.flush();
      } catch (err) {
        if (prevExists) map[key] = prevValue;
        else delete map[key];
        throw err;
      }
    });
  }

  delete(key) {
    return this.serialize(async () => {
      const map = await this.load();
      const prevExists = Object.prototype.hasOwnProperty.call(map, key);
      const prevValue = map[key];
      delete map[key];
      try {
        await this.flush();
      } catch (err) {
        if (prevExists) map[key] = prevValue;
        throw err;
      }
    });
  }
}

function createLocalHttpTransport() {
  return {
    async request(req) {
      const controller = new AbortController();
      const timeoutMs = typeof req.timeoutMs === 'number' && req.timeoutMs > 0 ? req.timeoutMs : 0;
      const timer = timeoutMs
        ? setTimeout(() => controller.abort(new Error(`HTTP timeout after ${timeoutMs}ms`)), timeoutMs)
        : null;
      const onParentAbort = () => controller.abort(req.signal?.reason);
      req.signal?.addEventListener('abort', onParentAbort, { once: true });
      try {
        const res = await fetch(req.url, {
          method: req.method,
          headers: req.headers,
          body: req.body,
          signal: controller.signal
        });
        const headers = {};
        res.headers.forEach((v, k) => {
          headers[k] = v;
        });
        const text = await res.text();
        return { status: res.status, headers, text };
      } finally {
        if (timer) clearTimeout(timer);
        req.signal?.removeEventListener('abort', onParentAbort);
      }
    }
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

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

/**
 * Shared Node 22 local engine HTTP request handler used by both Vite Dev Server
 * and the authenticated Writer Tunnel Preview Server.
 */
export function createLocalEngineRequestHandler({
  repoRoot,
  dataDir = path.join(repoRoot, 'frontend', '.local-data'),
  allowFolderOverride = true,
  builtinProfileFilter = null
}) {
  const dbPath = path.join(dataDir, 'xueluo.sqlite');
  const secretsPath = path.join(dataDir, 'secrets.json');
  const storyOverridePath = path.join(dataDir, 'story-override.json');
  const storyRoot = resolveOfficialStoryRoot(repoRoot);
  const sqliteFileLabel = path.relative(repoRoot, dbPath).replace(/\\/g, '/');

  let sqliteDriver = null;
  const secretStore = new LocalFileSecretStore(secretsPath);
  let storyOverrideConfig = loadStoryOverrideConfig(storyOverridePath);
  if (!allowFolderOverride && storyOverrideConfig.mode === 'folder') {
    storyOverrideConfig = {
      enabled: false,
      mode: 'builtin',
      folderPath: null,
      files: {},
      updatedAt: storyOverrideConfig.updatedAt ?? null
    };
  }

  let runtimePromise = null;
  let engineModCache = null;
  let recallEncoder;

  const getAllowedBuiltinProfiles = () => {
    const all = loadBuiltinProfiles(path.join(repoRoot, 'frontend'));
    return typeof builtinProfileFilter === 'function' ? all.filter(builtinProfileFilter) : all;
  };

  const getRuntime = (forceRebuild = false) => {
    if (forceRebuild) {
      runtimePromise = null;
    }
    if (!runtimePromise) {
      runtimePromise = (async () => {
        fs.mkdirSync(dataDir, { recursive: true });
        if (!engineModCache) {
          const bundleOut = path.join(dataDir, '.engine-bundle.mjs');
          const engineEntry = path.join(repoRoot, 'packages', 'engine', 'src', 'index.ts');
          const contractMap = {
            '@xueluo/contracts': path.join(repoRoot, 'packages', 'contracts', 'src', 'public.ts'),
            '@xueluo/contracts/public': path.join(repoRoot, 'packages', 'contracts', 'src', 'public.ts'),
            '@xueluo/contracts/ports': path.join(repoRoot, 'packages', 'contracts', 'src', 'ports.ts'),
            '@xueluo/contracts/internal': path.join(repoRoot, 'packages', 'contracts', 'src', 'internal.ts'),
            '@xueluo/contracts/fixtures': path.join(
              repoRoot,
              'packages',
              'contracts',
              'src',
              'fixtures',
              'public.ts'
            )
          };
          await esbuild({
            entryPoints: [engineEntry],
            bundle: true,
            platform: 'node',
            format: 'esm',
            target: 'node22',
            outfile: bundleOut,
            nodePaths: [path.join(repoRoot, 'node_modules')],
            plugins: [
              {
                name: 'xueluo-contracts-resolver',
                setup(build) {
                  build.onResolve({ filter: /^@xueluo\/contracts(\/.*)?$/ }, (args) => {
                    const target = contractMap[args.path];
                    return target ? { path: target } : null;
                  });
                }
              }
            ]
          });
          engineModCache = await import(`${pathToFileURL(bundleOut).href}?t=${Date.now()}`);
        }
        if (!sqliteDriver) {
          sqliteDriver = new LocalNodeSqliteDriver(dbPath);
        }
        if (!recallEncoder) {
          try {
            const stageUrl = pathToFileURL(path.join(repoRoot, 'frontend', 'recall', 'stage.mjs')).href;
            const { stageRecall } = await import(stageUrl);
            const destination = path.join(dataDir, 'recall');
            if (await stageRecall(destination)) recallEncoder = localRecall(destination);
          } catch {
            // An optional offline model must never prevent a preview from opening.
          }
        }
        const rt = await engineModCache.createDevelopmentGameRuntime({
          recallEncoder,
          sqlite: sqliteDriver,
          http: createLocalHttpTransport(),
          secrets: secretStore,
          storySource: createOverlayStoryLoader(storyRoot, () => storyOverrideConfig)
        });
        const builtin = resolveBuiltinProfile(getAllowedBuiltinProfiles());
        if (builtin) {
          try {
            const cur = await rt.getModelConfig();
            if (!cur?.has_api_key) {
              await rt.saveModelConfig(toSaveModelConfigInput(builtin));
            }
          } catch {
            // ignore optional auto-activation error
          }
        }
        return rt;
      })().catch((err) => {
        runtimePromise = null;
        throw err;
      });
    }
    return runtimePromise;
  };

  async function handleRequest(req, res) {
    const urlStr = req.url || '';
    if (!urlStr.startsWith('/_local-engine/')) {
      return false;
    }

    const parsedUrl = new URL(urlStr, 'http://localhost');

    if (parsedUrl.pathname === '/_local-engine/health' && req.method === 'GET') {
      try {
        await getRuntime();
        sendJson(res, 200, {
          ok: true,
          engine: '@xueluo/engine@0.2.0',
          sqlite_file: sqliteFileLabel
        });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          message: err instanceof Error ? err.message : 'Engine initialization failed'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/list-models' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const result = await fetchAvailableModels({
          provider: body.provider || 'openai_compatible',
          baseUrl: body.base_url || '',
          apiKey: body.api_key,
          secretStore
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          models: [],
          message: err instanceof Error ? err.message : '拉取模型失败'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/builtin-status' && req.method === 'GET') {
      const profiles = getAllowedBuiltinProfiles();
      if (profiles.length === 0) {
        sendJson(res, 200, toPublicBuiltinStatus(profiles, null));
        return true;
      }
      try {
        const rt = await getRuntime();
        const cur = await rt.getModelConfig();
        sendJson(res, 200, toPublicBuiltinStatus(profiles, cur));
      } catch {
        sendJson(res, 200, toPublicBuiltinStatus(profiles, null));
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/activate-builtin' && req.method === 'POST') {
      const profiles = getAllowedBuiltinProfiles();
      let profileId;
      try {
        const body = await readJsonBody(req);
        if (body && typeof body.profileId === 'string' && body.profileId.trim()) {
          profileId = body.profileId.trim();
        }
      } catch {
        // default to primary allowed profile
      }
      if (profileId && !profiles.some((p) => p.id === profileId)) {
        sendJson(res, 403, {
          ok: false,
          error: {
            code: 'FORBIDDEN',
            retryable: false,
            message: '当前在线预览模式未开放该内置按次计费线路。',
            recovery: 'model_config'
          }
        });
        return true;
      }
      const builtin = resolveBuiltinProfile(profiles, profileId);
      if (!builtin) {
        sendJson(res, 200, {
          ok: false,
          error: {
            code: 'MODEL_NOT_CONFIGURED',
            retryable: false,
            message: '此环境未内置可用体验线路，请在「自定义 API」中填写你自己的接口。',
            recovery: 'model_config'
          }
        });
        return true;
      }
      try {
        const rt = await getRuntime();
        const data = await rt.saveModelConfig(toSaveModelConfigInput(builtin));
        sendJson(res, 200, { ok: true, data });
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          error: {
            code: 'STORAGE_ERROR',
            retryable: true,
            message: err instanceof Error ? err.message : '启用内置模型失败',
            recovery: 'none'
          }
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/diagnostics' && req.method === 'GET') {
      const campaignId = parsedUrl.searchParams.get('campaignId') || '';
      try {
        await getRuntime();
        if (!sqliteDriver) {
          sendJson(res, 500, { ok: false, error: 'SQLite driver not initialized' });
          return true;
        }
        const report = await collectSqliteCampaignDiagnostics(sqliteDriver, campaignId, []);
        sendJson(res, 200, report);
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Diagnostics query failed'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/status' && req.method === 'GET') {
      const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
      sendJson(res, 200, status);
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/set-folder' && req.method === 'POST') {
      if (!allowFolderOverride) {
        sendJson(res, 403, {
          ok: false,
          message: '在线测试模式已禁用本机目录路径读取，请直接在网页「编剧模式」内修改或导入交稿。'
        });
        return true;
      }
      try {
        const body = await readJsonBody(req);
        const dir = typeof body?.folderPath === 'string' ? body.folderPath.trim() : '';
        if (!dir || !fs.existsSync(dir)) {
          sendJson(res, 400, { ok: false, message: '目录不存在或无法访问' });
          return true;
        }
        storyOverrideConfig = {
          enabled: true,
          mode: 'folder',
          folderPath: dir,
          files: {},
          updatedAt: new Date().toISOString()
        };
        await saveStoryOverrideConfig(storyOverridePath, storyOverrideConfig);
        await getRuntime(true);
        const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
        sendJson(res, 200, { ok: true, status });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          message: err instanceof Error ? err.message : '设置目录失败'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/set-files' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const nextFiles =
          storyOverrideConfig.mode === 'files' && storyOverrideConfig.files
            ? { ...storyOverrideConfig.files }
            : {};
        if (body?.files && typeof body.files === 'object') {
          for (const [name, content] of Object.entries(body.files)) {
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
        await getRuntime(true);
        const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
        sendJson(res, 200, { ok: true, status });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          message: err instanceof Error ? err.message : '导入模组文件失败'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/supplement' && req.method === 'GET') {
      const text = await readSupplementRule(storyRoot, storyOverrideConfig);
      sendJson(res, 200, { ok: true, text });
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/supplement' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        storyOverrideConfig = await writeSupplementRule(
          storyOverridePath,
          storyOverrideConfig,
          typeof body?.text === 'string' ? body.text : ''
        );
        await getRuntime(true);
        const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
        sendJson(res, 200, { ok: true, status });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          message: err instanceof Error ? err.message : '保存补充规则失败'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/worldbook') {
      try {
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          storyOverrideConfig = await writeWorldbook(
            storyRoot,
            storyOverridePath,
            storyOverrideConfig,
            body?.doc ?? { version: 1, entries: [] }
          );
          await getRuntime(true);
          const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
          sendJson(res, 200, { ok: true, status });
          return true;
        }
        const doc = await readWorldbook(storyRoot, storyOverrideConfig);
        sendJson(res, 200, { ok: true, doc });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          message: err instanceof Error ? err.message : '世界书读写失败'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/section' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const fileName = String(body?.fileName || '');
        const target = String(body?.target || '');
        if (body?.action === 'export') {
          // Only the two editable Markdown books belong in the writer export.
          if (fileName !== MANUAL_FILE && fileName !== CHARACTERS_FILE) {
            sendJson(res, 400, { ok: false, message: '只允许导出 00 主持手册和 01 人物设定' });
            return true;
          }
          const loader = createOverlayStoryLoader(storyRoot, () => storyOverrideConfig);
          const content = await loader.readText(fileName);
          sendJson(res, 200, { ok: true, content });
          return true;
        }
        if (body?.action === 'list') {
          const chapters = await listBookChapters(storyRoot, storyOverrideConfig, fileName);
          sendJson(res, 200, { ok: true, chapters });
          return true;
        }
        if (body?.action === 'save') {
          storyOverrideConfig = await writeSectionBody(
            storyRoot,
            storyOverridePath,
            storyOverrideConfig,
            fileName,
            target,
            String(body?.newBody ?? '')
          );
          await getRuntime(true);
          const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
          sendJson(res, 200, { ok: true, status });
          return true;
        }
        if (body?.action === 'director_note') {
          storyOverrideConfig = await writeStageDirectorNote(
            storyRoot,
            storyOverridePath,
            storyOverrideConfig,
            fileName,
            target,
            String(body?.noteText ?? '')
          );
          await getRuntime(true);
          const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
          sendJson(res, 200, { ok: true, status });
          return true;
        }
        const data = await readSectionBody(storyRoot, storyOverrideConfig, fileName, target);
        sendJson(res, 200, { ok: true, data });
      } catch (err) {
        sendJson(res, 400, {
          ok: false,
          message: err instanceof Error ? err.message : '章节读写失败'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/reload' && req.method === 'POST') {
      storyOverrideConfig = loadStoryOverrideConfig(storyOverridePath);
      if (!allowFolderOverride && storyOverrideConfig.mode === 'folder') {
        storyOverrideConfig = {
          enabled: false,
          mode: 'builtin',
          folderPath: null,
          files: {},
          updatedAt: storyOverrideConfig.updatedAt ?? null
        };
      }
      await getRuntime(true);
      const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
      sendJson(res, 200, { ok: true, status });
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/story-override/clear' && req.method === 'POST') {
      storyOverrideConfig = {
        enabled: false,
        mode: 'builtin',
        folderPath: null,
        files: {},
        updatedAt: new Date().toISOString()
      };
      await saveStoryOverrideConfig(storyOverridePath, storyOverrideConfig);
      await getRuntime(true);
      const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
      sendJson(res, 200, { ok: true, status });
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/events' && req.method === 'GET') {
      const campaignId = parsedUrl.searchParams.get('campaignId') || '';
      const afterCursor = Number(parsedUrl.searchParams.get('afterCursor') || '0');
      if (!campaignId) {
        sendJson(res, 400, { ok: false, message: 'campaignId required' });
        return true;
      }
      try {
        const runtime = await getRuntime();
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        });
        res.write(': connected\n\n');
        const unsubscribe = runtime.subscribeEvents(campaignId, afterCursor, (ev) => {
          res.write(`data: ${JSON.stringify(ev)}\n\n`);
        });
        const heartbeat = setInterval(() => {
          res.write(': ping\n\n');
        }, 15_000);
        req.on('close', () => {
          clearInterval(heartbeat);
          unsubscribe();
        });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          message: err instanceof Error ? err.message : 'Event subscription failed'
        });
      }
      return true;
    }

    if (parsedUrl.pathname === '/_local-engine/rpc' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const method = body?.method;
        const args = Array.isArray(body?.args) ? body.args : [];
        if (!method || !ALLOWED_RPC_METHODS.has(method)) {
          sendJson(res, 400, {
            ok: false,
            error: {
              code: 'UNSUPPORTED_OPERATION',
              retryable: false,
              message: `不允许调用该方法：${String(method)}`,
              recovery: 'none'
            }
          });
          return true;
        }
        const runtime = await getRuntime();
        const fn = runtime[method];
        if (typeof fn !== 'function') {
          sendJson(res, 200, {
            ok: false,
            error: {
              code: 'UNSUPPORTED_OPERATION',
              retryable: false,
              message: `当前引擎尚未支持方法：${String(method)}`,
              recovery: 'none'
            }
          });
          return true;
        }
        const data = await fn(...args);
        sendJson(res, 200, { ok: true, data });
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
        sendJson(res, 200, { ok: false, error: detail });
      }
      return true;
    }

    return false;
  }

  function close() {
    recallEncoder?.close();
    recallEncoder = undefined;
    sqliteDriver?.close();
    sqliteDriver = null;
    runtimePromise = null;
  }

  return {
    getRuntime,
    handleRequest,
    close,
    getAllowedBuiltinProfiles
  };
}
