import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import type { Plugin, ViteDevServer } from 'vite';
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
  createOverlayStoryLoader,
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
} from './storyOverrideLoader.mjs';

interface SqliteTx {
  exec(sql: string): Promise<void>;
  run(
    sql: string,
    params?: unknown[]
  ): Promise<{ changes: number; lastInsertRowid?: string | number }>;
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

interface SqliteDriver extends SqliteTx {
  transaction<T>(fn: (tx: SqliteTx) => Promise<T>): Promise<T>;
}

function toSqlParams(params: unknown[] = []): SQLInputValue[] {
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

class LocalNodeSqliteDriver implements SqliteDriver {
  private readonly db: DatabaseSync;
  private tail: Promise<void> = Promise.resolve();

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((r) => {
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

  private rawTx(): SqliteTx {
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
      query: async <T>(sql: string, params?: unknown[]) =>
        this.db.prepare(sql).all(...toSqlParams(params)) as T[]
    };
  }

  exec(sql: string): Promise<void> {
    return this.serialize(() => this.rawTx().exec(sql));
  }

  run(sql: string, params?: unknown[]) {
    return this.serialize(() => this.rawTx().run(sql, params));
  }

  query<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return this.serialize(() => this.rawTx().query<T>(sql, params));
  }

  transaction<T>(fn: (tx: SqliteTx) => Promise<T>): Promise<T> {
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

  close(): void {
    this.db.close();
  }
}

class LocalFileSecretStore {
  private readonly filePath: string;
  private cache: Record<string, string> | null = null;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private async load(): Promise<Record<string, string>> {
    if (this.cache) return this.cache;
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8');
      this.cache = JSON.parse(raw) as Record<string, string>;
    } catch {
      this.cache = {};
    }
    return this.cache;
  }

  private async flush(): Promise<void> {
    const data = this.cache ?? {};
    await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
    await fsp.writeFile(this.filePath, JSON.stringify(data, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    });
  }

  async get(key: string): Promise<string | null> {
    const map = await this.load();
    return map[key] ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    const map = await this.load();
    map[key] = value;
    await this.flush();
  }

  async delete(key: string): Promise<void> {
    const map = await this.load();
    delete map[key];
    await this.flush();
  }
}

function createLocalHttpTransport() {
  return {
    async request(req: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    }) {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: req.signal
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k] = v;
      });
      const text = await res.text();
      return { status: res.status, headers, text };
    }
  };
}

function createReadOnlyStoryLoader(storyRoot: string) {
  const safePath = (rel: string) => {
    const normalized = path.resolve(storyRoot, rel);
    if (!normalized.startsWith(path.resolve(storyRoot) + path.sep)) {
      throw new Error('STORY_PATH_OUT_OF_BOUNDS');
    }
    return normalized;
  };
  return {
    async readText(rel: string): Promise<string> {
      return fsp.readFile(safePath(rel), 'utf8');
    },
    async readBytes(rel: string): Promise<Uint8Array> {
      const buf = await fsp.readFile(safePath(rel));
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
  };
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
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
 * Local Node 22 Host Bridge Plugin for Vite Dev Server.
 * Mounts Codex's unmodified @xueluo/engine + real disk SQLite + CORS-free native HTTP
 * so PC browsers and LAN phones can play the real Local-First engine immediately.
 * Never bundled into browser dist/ assets.
 */
export function localEngineHostPlugin(repoRoot: string): Plugin {
  const dataDir = path.join(repoRoot, 'frontend', '.local-data');
  const dbPath = path.join(dataDir, 'xueluo.sqlite');
  const secretsPath = path.join(dataDir, 'secrets.json');
  const storyOverridePath = path.join(dataDir, 'story-override.json');
  const storyRoot = path.join(repoRoot, '哀鸿·雪落无声_v23.3');
  const defaultWorldbookPath = path.join(repoRoot, 'frontend', 'public', 'default-worldbook.json');

  return {
    name: 'xueluo-local-engine-host',
    configureServer(server: ViteDevServer) {
      let sqliteDriver: LocalNodeSqliteDriver | null = null;
      const secretStore = new LocalFileSecretStore(secretsPath);
      let storyOverrideConfig = loadStoryOverrideConfig(storyOverridePath);
      let runtimePromise: Promise<Record<string, (...args: unknown[]) => unknown>> | null = null;
      let engineModCache: {
        createDevelopmentGameRuntime: (opts: unknown) => Promise<Record<string, (...args: unknown[]) => unknown>>;
      } | null = null;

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
              const contractMap: Record<string, string> = {
                '@xueluo/contracts': path.join(repoRoot, 'packages', 'contracts', 'src', 'public.ts'),
                '@xueluo/contracts/public': path.join(repoRoot, 'packages', 'contracts', 'src', 'public.ts'),
                '@xueluo/contracts/ports': path.join(repoRoot, 'packages', 'contracts', 'src', 'ports.ts'),
                '@xueluo/contracts/internal': path.join(repoRoot, 'packages', 'contracts', 'src', 'internal.ts'),
                '@xueluo/contracts/fixtures': path.join(repoRoot, 'packages', 'contracts', 'src', 'fixtures', 'public.ts')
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
              engineModCache = (await import(`${pathToFileURL(bundleOut).href}?t=${Date.now()}`)) as {
                createDevelopmentGameRuntime: (opts: unknown) => Promise<Record<string, (...args: unknown[]) => unknown>>;
              };
            }
            if (!sqliteDriver) {
              sqliteDriver = new LocalNodeSqliteDriver(dbPath);
            }
            const rt = await engineModCache.createDevelopmentGameRuntime({
              sqlite: sqliteDriver,
              http: createLocalHttpTransport(),
              secrets: secretStore,
              storySource: createOverlayStoryLoader(
                storyRoot,
                () => storyOverrideConfig,
                defaultWorldbookPath
              )
            });
            const builtin = resolveBuiltinProfile(
              loadBuiltinProfiles(path.join(repoRoot, 'frontend'))
            );
            if (builtin) {
              try {
                const cur = (await rt.getModelConfig()) as { has_api_key?: boolean } | null;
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

      server.httpServer?.once('close', () => {
        sqliteDriver?.close();
        sqliteDriver = null;
        runtimePromise = null;
      });

      server.middlewares.use(async (req, res, next) => {
        const urlStr = req.url || '';
        if (!urlStr.startsWith('/_local-engine/')) {
          return next();
        }

        const parsedUrl = new URL(urlStr, 'http://localhost');

        // 1. Health probe
        if (parsedUrl.pathname === '/_local-engine/health' && req.method === 'GET') {
          try {
            await getRuntime();
            return sendJson(res, 200, {
              ok: true,
              engine: '@xueluo/engine@0.2.0',
              sqlite_file: 'frontend/.local-data/xueluo.sqlite'
            });
          } catch (err) {
            return sendJson(res, 500, {
              ok: false,
              message: err instanceof Error ? err.message : 'Engine initialization failed'
            });
          }
        }

        // 1b. Fetch available model list from provider (no browser CORS!)
        if (parsedUrl.pathname === '/_local-engine/list-models' && req.method === 'POST') {
          try {
            const body = (await readJsonBody(req)) as {
              provider?: string;
              base_url?: string;
              api_key?: string;
            };
            const result = await fetchAvailableModels({
              provider: body.provider || 'openai_compatible',
              baseUrl: body.base_url || '',
              apiKey: body.api_key,
              secretStore
            });
            return sendJson(res, 200, result);
          } catch (err) {
            return sendJson(res, 200, {
              ok: false,
              models: [],
              message: err instanceof Error ? err.message : '拉取模型失败'
            });
          }
        }

        // 1c. Public-safe built-in model status & activation (ZERO secrets returned!)
        if (parsedUrl.pathname === '/_local-engine/builtin-status' && req.method === 'GET') {
          const profiles = loadBuiltinProfiles(path.join(repoRoot, 'frontend'));
          if (profiles.length === 0) {
            return sendJson(res, 200, toPublicBuiltinStatus(profiles, null));
          }
          try {
            const rt = await getRuntime();
            const cur = (await rt.getModelConfig()) as {
              has_api_key?: boolean;
              provider?: string;
              base_url?: string;
              model?: string;
            };
            return sendJson(res, 200, toPublicBuiltinStatus(profiles, cur));
          } catch {
            return sendJson(res, 200, toPublicBuiltinStatus(profiles, null));
          }
        }

        if (parsedUrl.pathname === '/_local-engine/activate-builtin' && req.method === 'POST') {
          const profiles = loadBuiltinProfiles(path.join(repoRoot, 'frontend'));
          let profileId: string | undefined;
          try {
            const body = (await readJsonBody(req)) as { profileId?: string } | null;
            if (body && typeof body.profileId === 'string' && body.profileId.trim()) {
              profileId = body.profileId.trim();
            }
          } catch {
            // empty or non-JSON body defaults to default profile
          }
          const builtin = resolveBuiltinProfile(profiles, profileId);
          if (!builtin) {
            return sendJson(res, 200, {
              ok: false,
              error: {
                code: 'MODEL_NOT_CONFIGURED',
                retryable: false,
                message: '此安装包未内置体验模型，请在「自定义 API」中填写你自己的接口。',
                recovery: 'model_config'
              }
            });
          }
          try {
            const rt = await getRuntime();
            const data = await rt.saveModelConfig(toSaveModelConfigInput(builtin));
            return sendJson(res, 200, { ok: true, data });
          } catch (err) {
            return sendJson(res, 200, {
              ok: false,
              error: {
                code: 'STORAGE_ERROR',
                retryable: true,
                message: err instanceof Error ? err.message : '启用内置模型失败',
                recovery: 'none'
              }
            });
          }
        }

        // 1.5 Read-only SQLite diagnostics export (zero secrets)
        if (parsedUrl.pathname === '/_local-engine/diagnostics' && req.method === 'GET') {
          const campaignId = parsedUrl.searchParams.get('campaignId') || '';
          try {
            await getRuntime();
            if (!sqliteDriver) {
              return sendJson(res, 500, { ok: false, error: 'SQLite driver not initialized' });
            }
            const report = await collectSqliteCampaignDiagnostics(sqliteDriver, campaignId, []);
            return sendJson(res, 200, report);
          } catch (err) {
            return sendJson(res, 500, {
              ok: false,
              error: err instanceof Error ? err.message : 'Diagnostics query failed'
            });
          }
        }

        // 1.6 Writer Workbench: non-destructive story override & hot-reload endpoints
        if (parsedUrl.pathname === '/_local-engine/story-override/status' && req.method === 'GET') {
          const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
          return sendJson(res, 200, status);
        }

        if (parsedUrl.pathname === '/_local-engine/story-override/set-folder' && req.method === 'POST') {
          try {
            const body = (await readJsonBody(req)) as { folderPath?: string };
            const dir = typeof body?.folderPath === 'string' ? body.folderPath.trim() : '';
            if (!dir || !fs.existsSync(dir)) {
              return sendJson(res, 400, { ok: false, message: '目录不存在或无法访问' });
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
            return sendJson(res, 200, { ok: true, status });
          } catch (err) {
            return sendJson(res, 500, {
              ok: false,
              message: err instanceof Error ? err.message : '设置目录失败'
            });
          }
        }

        if (parsedUrl.pathname === '/_local-engine/story-override/set-files' && req.method === 'POST') {
          try {
            const body = (await readJsonBody(req)) as { files?: Record<string, string> };
            const nextFiles: Record<string, string> =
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
            return sendJson(res, 200, { ok: true, status });
          } catch (err) {
            return sendJson(res, 500, {
              ok: false,
              message: err instanceof Error ? err.message : '导入模组文件失败'
            });
          }
        }

        if (parsedUrl.pathname === '/_local-engine/story-override/supplement' && req.method === 'GET') {
          const text = await readSupplementRule(storyRoot, storyOverrideConfig);
          return sendJson(res, 200, { ok: true, text });
        }

        if (parsedUrl.pathname === '/_local-engine/story-override/supplement' && req.method === 'POST') {
          try {
            const body = (await readJsonBody(req)) as { text?: string };
            storyOverrideConfig = await writeSupplementRule(
              storyOverridePath,
              storyOverrideConfig,
              typeof body?.text === 'string' ? body.text : ''
            );
            await getRuntime(true);
            const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
            return sendJson(res, 200, { ok: true, status });
          } catch (err) {
            return sendJson(res, 500, {
              ok: false,
              message: err instanceof Error ? err.message : '保存补充规则失败'
            });
          }
        }

        if (parsedUrl.pathname === '/_local-engine/story-override/worldbook') {
          try {
            if (req.method === 'POST') {
              const body = (await readJsonBody(req)) as { doc?: unknown };
              storyOverrideConfig = await writeWorldbook(
                storyRoot,
                storyOverridePath,
                storyOverrideConfig,
                body?.doc ?? { version: 1, entries: [] }
              );
              await getRuntime(true);
              const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
              return sendJson(res, 200, { ok: true, status });
            }
            const doc = await readWorldbook(storyRoot, storyOverrideConfig, defaultWorldbookPath);
            return sendJson(res, 200, { ok: true, doc });
          } catch (err) {
            return sendJson(res, 400, {
              ok: false,
              message: err instanceof Error ? err.message : '世界书读写失败'
            });
          }
        }

        if (parsedUrl.pathname === '/_local-engine/story-override/section' && req.method === 'POST') {
          try {
            const body = (await readJsonBody(req)) as {
              action?: 'read' | 'save' | 'director_note' | 'list';
              fileName?: string;
              target?: string;
              newBody?: string;
              noteText?: string;
            };
            const fileName = String(body?.fileName || '');
            const target = String(body?.target || '');
            if (body?.action === 'list') {
              const chapters = await listBookChapters(storyRoot, storyOverrideConfig, fileName);
              return sendJson(res, 200, { ok: true, chapters });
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
              return sendJson(res, 200, { ok: true, status });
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
              return sendJson(res, 200, { ok: true, status });
            }
            const data = await readSectionBody(storyRoot, storyOverrideConfig, fileName, target);
            return sendJson(res, 200, { ok: true, data });
          } catch (err) {
            return sendJson(res, 400, {
              ok: false,
              message: err instanceof Error ? err.message : '章节读写失败'
            });
          }
        }

        if (parsedUrl.pathname === '/_local-engine/story-override/reload' && req.method === 'POST') {
          storyOverrideConfig = loadStoryOverrideConfig(storyOverridePath);
          await getRuntime(true);
          const status = await inspectStoryOverrideStatus(storyRoot, storyOverrideConfig);
          return sendJson(res, 200, { ok: true, status });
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
          return sendJson(res, 200, { ok: true, status });
        }

        // 2. Live SSE Event stream from Codex's JobRunner outbox
        if (parsedUrl.pathname === '/_local-engine/events' && req.method === 'GET') {
          const campaignId = parsedUrl.searchParams.get('campaignId') || '';
          const afterCursor = Number(parsedUrl.searchParams.get('afterCursor') || '0');
          if (!campaignId) {
            return sendJson(res, 400, { ok: false, message: 'campaignId required' });
          }
          try {
            const runtime = await getRuntime();
            res.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache, no-transform',
              Connection: 'keep-alive'
            });
            res.write(': connected\n\n');
            const unsubscribe = (runtime.subscribeEvents as (
              cid: string,
              cursor: number,
              cb: (ev: unknown) => void
            ) => () => void)(campaignId, afterCursor, (ev) => {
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
          return;
        }

        // 3. Typed RPC calls directly to Codex's DevelopmentGameRuntime
        if (parsedUrl.pathname === '/_local-engine/rpc' && req.method === 'POST') {
          try {
            const body = (await readJsonBody(req)) as { method?: string; args?: unknown[] };
            const method = body?.method;
            const args = Array.isArray(body?.args) ? body.args : [];
            if (!method || !ALLOWED_RPC_METHODS.has(method)) {
              return sendJson(res, 400, {
                ok: false,
                error: {
                  code: 'UNSUPPORTED_OPERATION',
                  retryable: false,
                  message: `不允许调用该方法：${String(method)}`,
                  recovery: 'none'
                }
              });
            }
            const runtime = await getRuntime();
            const fn = runtime[method];
            if (typeof fn !== 'function') {
              return sendJson(res, 200, {
                ok: false,
                error: {
                  code: 'UNSUPPORTED_OPERATION',
                  retryable: false,
                  message: `当前引擎尚未支持方法：${String(method)}`,
                  recovery: 'none'
                }
              });
            }
            const data = await fn(...args);
            return sendJson(res, 200, { ok: true, data });
          } catch (err) {
            const detail =
              err && typeof err === 'object' && 'detail' in err
                ? (err as { detail: unknown }).detail
                : {
                    code: 'STORAGE_ERROR',
                    retryable: true,
                    message: err instanceof Error ? err.message : '本地引擎调用失败',
                    recovery: 'get_player_state'
                  };
            return sendJson(res, 200, { ok: false, error: detail });
          }
        }

        return next();
      });
    }
  };
}
