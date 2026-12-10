import type { Plugin, ViteDevServer } from 'vite';
import { createLocalEngineRequestHandler } from './localEngineHostCore.mjs';

/**
 * Local Node 22 Host Bridge Plugin for Vite Dev Server.
 * Mounts Codex's unmodified @xueluo/engine + real disk SQLite + CORS-free native HTTP
 * so PC browsers and LAN phones can play the real Local-First engine immediately.
 * Never bundled into browser dist/ assets.
 */
export function localEngineHostPlugin(repoRoot: string): Plugin {
  return {
    name: 'xueluo-local-engine-host',
    configureServer(server: ViteDevServer) {
      const host = createLocalEngineRequestHandler({
        repoRoot,
        allowFolderOverride: true
      });

      server.httpServer?.once('close', () => {
        host.close();
      });

      const allowLanEngine = process.env.XUELUO_ALLOW_LAN_ENGINE === '1';
      const isLoopbackAddress = (addr: string | undefined): boolean => {
        if (!addr) return false;
        return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
      };

      server.middlewares.use(async (req, res, next) => {
        if (
          !allowLanEngine &&
          typeof req.url === 'string' &&
          req.url.startsWith('/_local-engine/') &&
          !isLoopbackAddress(req.socket?.remoteAddress)
        ) {
          res.statusCode = 403;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              ok: false,
              error: 'Local engine RPC is restricted to loopback. Set XUELUO_ALLOW_LAN_ENGINE=1 to opt in.'
            })
          );
          return;
        }
        const handled = await host.handleRequest(req, res);
        if (!handled) {
          return next();
        }
      });
    }
  };
}
