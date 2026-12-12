import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { stageRecall } from '../recall/stage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendRoot, '..');
const outDir = path.join(frontendRoot, 'dist-electron');
const outFile = path.join(outDir, 'engine.mjs');

fs.mkdirSync(outDir, { recursive: true });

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
  entryPoints: [path.join(repoRoot, 'packages', 'engine', 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: outFile,
  nodePaths: [path.join(repoRoot, 'node_modules')],
  plugins: [
    {
      name: 'xueluo-contracts-exact',
      setup(build) {
        build.onResolve({ filter: /^@xueluo\/contracts(\/.*)?$/ }, (args) => {
          const resolved = contractMap[args.path];
          return resolved ? { path: resolved } : null;
        });
      }
    }
  ]
});

const embedded = await stageRecall(path.join(outDir, 'recall'));
console.log('Local recall:', embedded ? 'BGE enabled' : 'literal only (model not staged)');
console.log(`Built Codex local engine bundle -> ${outFile}`);
