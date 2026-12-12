/**
 * Bundles Codex's unmodified @xueluo/engine into a browser/WebView-compatible ESM module
 * (`frontend/dist-android/android-engine.mjs`) for standalone Capacitor Android APK execution.
 *
 * Uses zero Node built-ins; runs directly inside Android WebView paired with the 4 ports
 * in `frontend/src/platform/androidNativeHost.ts`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { stageRecall } from '../recall/stage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendRoot, '..');
const outDir = path.join(frontendRoot, 'dist-android');
const outFile = path.join(outDir, 'android-engine.mjs');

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

fs.mkdirSync(outDir, { recursive: true });

await esbuild({
  entryPoints: [path.join(repoRoot, 'packages', 'engine', 'src', 'index.ts')],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: ['es2022', 'chrome100', 'safari16'],
  minify: true,
  outfile: outFile,
  nodePaths: [path.join(repoRoot, 'node_modules')],
  plugins: [
    {
      name: 'xueluo-contracts-browser-resolver',
      setup(build) {
        build.onResolve({ filter: /^@xueluo\/contracts(\/.*)?$/ }, (args) => {
          const target = contractMap[args.path];
          return target ? { path: target } : null;
        });
      }
    }
  ]
});

// Both native mobile builds run after Vite and copy this dist tree into their WebView.
const embedded = await stageRecall(path.join(frontendRoot, 'dist', 'recall'), { mobile: true });
console.log('Local recall:', embedded ? 'BGE enabled' : 'literal only (model not staged)');
const stat = fs.statSync(outFile);
console.log(
  `Built Codex Android WebView engine bundle -> ${outFile} (${Math.round(stat.size / 1024)} kB)`
);
