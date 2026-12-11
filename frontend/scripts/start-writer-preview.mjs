import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';
import { createLocalEngineRequestHandler } from '../server/localEngineHostCore.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendRoot, '..');
const distDir = path.join(frontendRoot, 'dist');
const previewDataDir = path.join(frontendRoot, '.writer-preview-data');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.ico': 'image/x-icon'
};

function parseCliArgs(argv) {
  const out = {
    port: Number(process.env.XUELUO_PREVIEW_PORT || '4188') || 4188,
    host: String(process.env.XUELUO_PREVIEW_HOST || '127.0.0.1').trim() || '127.0.0.1',
    token: String(process.env.XUELUO_PREVIEW_TOKEN || '').trim(),
    noBuild: process.env.XUELUO_PREVIEW_NO_BUILD === '1',
    allModels: process.env.XUELUO_PREVIEW_MONTHLY_ONLY !== '1'
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      out.port = Number(argv[++i]) || out.port;
    } else if (arg === '--host' && argv[i + 1]) {
      out.host = String(argv[++i]).trim() || out.host;
    } else if (arg === '--token' && argv[i + 1]) {
      out.token = String(argv[++i]).trim();
    } else if (arg === '--no-build') {
      out.noBuild = true;
    } else if (arg === '--all-models') {
      out.allModels = true;
    } else if (arg === '--monthly-only') {
      out.allModels = false;
    }
  }
  if (!out.token) {
    out.token = crypto.randomBytes(9).toString('base64url');
  }
  return out;
}

function isMonthlyOrZeroSurchargeProfile(profile) {
  const model = String(profile?.model || '');
  return /glm-5\.|minimax/i.test(model) && !/(claude|gemini|deepseek|gpt)/i.test(model);
}

function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function parseCookies(cookieHeader) {
  const map = new Map();
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        map.set(key, decodeURIComponent(val));
      } catch {
        map.set(key, val);
      }
    }
  }
  return map;
}

async function readSmallBody(req, maxBytes = 4096) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function renderLoginHtml(errorMessage = '') {
  const escapedErr = errorMessage
    ? `<p class="err">${errorMessage.replace(/[<>&"]/g, '')}</p>`
    : '';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>哀鸿 · 雪落无声 · 编剧内部测试入口</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4efe4;color:#231f1a;font-family:"Noto Serif SC","Songti SC",serif;padding:20px}
    .card{width:100%;max-width:400px;background:#fbf8f1;border:1px solid #d8cebd;border-radius:14px;padding:28px 24px;box-shadow:0 12px 32px rgba(35,31,26,.08)}
    h1{margin:0 0 8px;font-size:22px;letter-spacing:.08em}
    p{margin:0 0 18px;font-size:14px;line-height:1.65;color:#5f564a}
    input{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #c9bea9;border-radius:8px;font-size:15px;background:#fffdfa;color:#231f1a;margin-bottom:12px}
    button{width:100%;padding:11px 14px;border:0;border-radius:8px;background:#2f4438;color:#fbf8f1;font-size:15px;cursor:pointer;font-family:inherit}
    button:hover{background:#24362c}
    .err{color:#9a2b1d;font-size:13px;margin:0 0 12px}
  </style>
</head>
<body>
  <form class="card" method="post" action="/_preview-auth">
    <h1>哀鸿 · 雪落无声</h1>
    <p>编剧内部在线测试入口。请使用创建者发给你的专属口令或完整链接进入；会话仅在本次服务运行期间有效。</p>
    ${escapedErr}
    <input type="password" name="token" placeholder="输入本次测试口令" autocomplete="off" autofocus required />
    <button type="submit">验证进入</button>
  </form>
</body>
</html>`;
}

async function serveStaticFile(req, res, targetPath) {
  const stat = await fs.promises.stat(targetPath);
  const ext = path.extname(targetPath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const isMutable = ext === '.html' || path.basename(targetPath) === 'default-worldbook.json';

  res.setHeader('Content-Type', mime);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', isMutable ? 'no-cache' : 'public, max-age=31536000, immutable');

  const rangeHeader = req.headers.range;
  if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
    const [startRaw, endRaw] = rangeHeader.replace(/^bytes=/i, '').split('-');
    let start;
    let end;
    if (!startRaw && endRaw) {
      // RFC 9110 suffix-byte-range-spec: bytes=-N requests the last N bytes
      const suffixLen = Number(endRaw);
      if (suffixLen > 0 && stat.size > 0) {
        start = Math.max(0, stat.size - suffixLen);
        end = stat.size - 1;
      }
    } else if (startRaw) {
      start = Number(startRaw);
      end = endRaw ? Math.min(Number(endRaw), stat.size - 1) : stat.size - 1;
    }
    if (
      start !== undefined &&
      end !== undefined &&
      !Number.isNaN(start) &&
      !Number.isNaN(end) &&
      start >= 0 &&
      start <= end &&
      end < stat.size
    ) {
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Content-Length', String(end - start + 1));
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(targetPath, { start, end }).pipe(res);
      return;
    }
    res.statusCode = 416;
    res.setHeader('Content-Range', `bytes */${stat.size}`);
    res.end();
    return;
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', String(stat.size));
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(targetPath).pipe(res);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const sessionCookieName = 'xueluo_writer_preview';
  const sessionSecret = crypto.randomBytes(32).toString('hex');

  if (!opts.noBuild) {
    console.log('[writer-preview] 正在构建最新前端界面 dist/ ...');
    await viteBuild({
      root: frontendRoot,
      configFile: path.join(frontendRoot, 'vite.config.ts'),
      logLevel: 'warn'
    });
  } else if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('找不到 frontend/dist/index.html，请去掉 --no-build 或先执行 npm run build');
  }

  // Neutral mobile assets can be staged while this server is running.
  const privateAssetNames = new Set(['builtin-model.local.json', 'runtime-preset.dat']);
  fs.rmSync(path.join(distDir, 'builtin-model.local.json'), { force: true });

  const localEngine = createLocalEngineRequestHandler({
    repoRoot,
    dataDir: previewDataDir,
    allowFolderOverride: false,
    builtinProfileFilter: opts.allModels ? null : isMonthlyOrZeroSurchargeProfile
  });

  // Pre-warm SQLite, v24.5 story loader, and engine bundle once before printing ready banner
  await localEngine.getRuntime();
  const allowedProfiles = localEngine.getAllowedBuiltinProfiles();

  const isAuthenticated = (req) => {
    const cookies = parseCookies(req.headers.cookie);
    return timingSafeEqualString(cookies.get(sessionCookieName) || '', sessionSecret);
  };

  const setSessionCookie = (res) => {
    res.setHeader(
      'Set-Cookie',
      `${sessionCookieName}=${encodeURIComponent(sessionSecret)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`
    );
  };

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');

      // Security headers for public tunnel exposure
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');

      // 1. Handle login POST
      if (parsedUrl.pathname === '/_preview-auth' && req.method === 'POST') {
        const rawBody = await readSmallBody(req);
        const contentType = String(req.headers['content-type'] || '');
        let submitted = '';
        if (contentType.includes('application/json')) {
          try {
            submitted = String(JSON.parse(rawBody)?.token || '').trim();
          } catch {
            submitted = '';
          }
        } else {
          submitted = String(new URLSearchParams(rawBody).get('token') || '').trim();
        }
        if (timingSafeEqualString(submitted, opts.token)) {
          setSessionCookie(res);
          if (contentType.includes('application/json')) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ ok: true }));
          } else {
            res.statusCode = 302;
            res.setHeader('Location', '/');
            res.end();
          }
          return;
        }
        res.statusCode = 401;
        if (contentType.includes('application/json')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, message: '测试口令不正确' }));
        } else {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(renderLoginHtml('口令不正确，请向创建者核对最新测试链接。'));
        }
        return;
      }

      // 2. Handle one-click ?token=... entrypoint cleanly (sets HttpOnly cookie and strips token from URL bar)
      const queryToken = parsedUrl.searchParams.get('token');
      if (queryToken && (req.method === 'GET' || req.method === 'HEAD')) {
        if (timingSafeEqualString(queryToken.trim(), opts.token)) {
          parsedUrl.searchParams.delete('token');
          const cleanLocation = parsedUrl.pathname + (parsedUrl.search ? parsedUrl.search : '');
          setSessionCookie(res);
          res.statusCode = 302;
          res.setHeader('Location', cleanLocation || '/');
          res.end();
          return;
        }
        res.statusCode = 401;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(renderLoginHtml('链接里的口令无效或已过期，请向创建者索取当前口令。'));
        return;
      }

      // 3. Enforce cookie gate across all routes & static assets
      if (!isAuthenticated(req)) {
        if (parsedUrl.pathname.startsWith('/_local-engine/')) {
          res.statusCode = 401;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              ok: false,
              error: {
                code: 'FORBIDDEN',
                retryable: false,
                message: '请先输入在线测试口令后再操作。',
                recovery: 'none'
              }
            })
          );
          return;
        }
        const acceptsHtml = String(req.headers.accept || '').includes('text/html');
        if (parsedUrl.pathname === '/' || acceptsHtml) {
          res.statusCode = 401;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(renderLoginHtml());
          return;
        }
        res.statusCode = 401;
        res.end('Unauthorized');
        return;
      }

      // 4. Forward /_local-engine/* to isolated Codex development engine
      if (await localEngine.handleRequest(req, res)) {
        return;
      }

      // 5. Serve compiled web app from frontend/dist/
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.statusCode = 405;
        res.end('Method Not Allowed');
        return;
      }

      let relPath;
      try {
        relPath = decodeURIComponent(parsedUrl.pathname).replace(/^\/+/, '');
      } catch {
        res.statusCode = 400;
        res.end('Bad Request');
        return;
      }
      if (!relPath) relPath = 'index.html';

      const resolvedDist = path.resolve(distDir);
      let target = path.resolve(distDir, relPath);
      if (target !== resolvedDist && !target.startsWith(resolvedDist + path.sep)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }
      if (privateAssetNames.has(path.basename(target).toLowerCase().replace(/[ .]+$/, ''))) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        if (!path.extname(relPath)) {
          target = path.join(distDir, 'index.html');
        } else {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }
      }

      await serveStaticFile(req, res, target);
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.end(
        JSON.stringify({
          ok: false,
          message: err instanceof Error ? err.message : 'Internal server error'
        })
      );
    }
  });

  const shutdown = () => {
    console.log('\n[writer-preview] 正在关闭编剧在线测试服务...');
    server.close(() => {
      localEngine.close();
      process.exit(0);
    });
    setTimeout(() => {
      localEngine.close();
      process.exit(0);
    }, 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await new Promise((resolve) => server.listen(opts.port, opts.host, resolve));

  const routeNames = allowedProfiles.length
    ? allowedProfiles.map((p) => `${p.label} (${p.model})`).join('、')
    : '无（仅允许访客在设置页填写自带 API Key）';
  console.log('\n====================================================================');
  console.log('《哀鸿 · 雪落无声》编剧安全在线测试服务已就绪');
  console.log('--------------------------------------------------------------------');
  console.log(`本机监听地址 : http://${opts.host}:${opts.port}`);
  console.log(`本机免输口令 : http://${opts.host}:${opts.port}/?token=${opts.token}`);
  console.log(`本次访问口令 : ${opts.token}`);
  console.log(`独立存档目录 : ${path.relative(repoRoot, previewDataDir)} （与你的 .local-data 完全隔离）`);
  console.log(`开放内置线路 : ${routeNames}`);
  console.log(`安全保护状态 : 口令 + HttpOnly Cookie 全站拦截；已禁用本机 set-folder 路径接口`);
  console.log('--------------------------------------------------------------------');
  console.log(`使用 Pass / 内网穿透时：把隧道转发目标指向 http://${opts.host}:${opts.port}`);
  console.log(`然后把下面格式发给编剧即可：`);
  console.log(`  https://<你的隧道域名>/?token=${opts.token}`);
  console.log('每次更新代码后重启本窗口，约 2 秒自动构建新版供编剧刷新即测（按 Ctrl+C 停止）。');
  console.log('====================================================================\n');
}

main().catch((err) => {
  console.error('[writer-preview] 启动失败:', err);
  process.exit(1);
});
