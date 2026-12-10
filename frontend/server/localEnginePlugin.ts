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

      server.middlewares.use(async (req, res, next) => {
        const handled = await host.handleRequest(req, res);
        if (!handled) {
          return next();
        }
      });
    }
  };
}
