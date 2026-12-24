import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { STORY_VERSION } from '../packages/contracts/src/public';
import { validateWorldbook } from '../scripts/validate-worldbook.mjs';
import { localEngineHostPlugin } from './server/localEnginePlugin';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const frontendPkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')) as {
  version?: string;
};
const privateAssetNames = ['runtime-preset.bin', 'runtime-preset.dat', 'builtin-model.local.json'];

export default defineConfig({
  plugins: [react(), localEngineHostPlugin(repoRoot), {
    name: 'check-story-worldbook',
    apply: 'build',
    buildStart() {
      const source = path.join(repoRoot, '哀鸿·雪落无声_' + STORY_VERSION, '04_原文世界书.json');
      const report = validateWorldbook(fs.readFileSync(source, 'utf8'));
      for (const warning of report.warnings) this.warn(warning);
      if (report.errors.length) this.error(report.errors.join('\n'));
    }
  }, {
    name: 'private-native-preview-assets',
    configurePreviewServer(server) {
      // vite preview serves dist directly and does not use the dev server's fs.deny.
      server.middlewares.use((req, res, next) => {
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
        } catch {
          res.statusCode = 400;
          res.end();
          return;
        }
        if (privateAssetNames.includes(path.basename(pathname).toLowerCase().replace(/[ .]+$/, ''))) {
          res.statusCode = 403;
          res.end();
          return;
        }
        next();
      });
    }
  }],
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify((frontendPkg.version || '0.2.1').replace('+', '.'))
  },
  resolve: {
    alias: {
      '@xueluo/contracts/ports': path.join(repoRoot, 'packages', 'contracts', 'src', 'ports.ts'),
      '@xueluo/contracts/internal': path.join(
        repoRoot,
        'packages',
        'contracts',
        'src',
        'internal.ts'
      ),
      '@xueluo/contracts/fixtures': path.join(
        repoRoot,
        'packages',
        'contracts',
        'src',
        'fixtures',
        'public.ts'
      ),
      '@xueluo/contracts': path.join(repoRoot, 'packages', 'contracts', 'src', 'public.ts'),
      '@xueluo/engine': path.join(repoRoot, 'packages', 'engine', 'src', 'index.ts'),
      zod: path.join(repoRoot, 'node_modules', 'zod')
    }
  },
  server: {
    port: 5173,
    host: process.env.XUELUO_VITE_LAN === '1' ? true : '127.0.0.1',
    fs: {
      allow: [__dirname, path.join(repoRoot, 'packages'), path.join(repoRoot, 'node_modules')],
      // Setting deny replaces Vite 6's defaults. Keep them alongside app-private files.
      deny: [
        '.env', '.env.*', '*.{crt,pem}', '**/.git/**',
        ...privateAssetNames, 'secrets*.json', '**/.local-data/**', '**/.writer-preview-data/**',
        '**/*.tmp', '**/.android-release/**', '*.{jks,keystore}', 'keystore.properties'
      ]
    }
  },
  build: {
    outDir: 'dist',
    sourcemap: true
  }
});
