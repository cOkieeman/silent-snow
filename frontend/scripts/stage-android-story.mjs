/**
 * Stages read-only v24.1 story source files into Capacitor Android private APK assets
 * (`frontend/android/app/src/main/assets/public/xueluo-story/`).
 *
 * STRICT RULE: NEVER modifies, renames, or writes inside `哀鸿·雪落无声_v24.1/`.
 * Run right before `npx cap sync android` when compiling the standalone Android APK.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendRoot, '..');
const storySourceRoot = path.join(repoRoot, '哀鸿·雪落无声_v24.1');
const androidAssetsTarget = path.join(
  frontendRoot,
  'android',
  'app',
  'src',
  'main',
  'assets',
  'public',
  'xueluo-story'
);

if (!fs.existsSync(storySourceRoot)) {
  console.error(`[stage-android-story] Story source not found: ${storySourceRoot}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(frontendRoot, 'android'))) {
  console.error(
    '[stage-android-story] Android platform folder not found. Run `npx cap add android` inside frontend/ first.'
  );
  process.exit(1);
}

let copiedCount = 0;

function copyReadOnlyMarkdownTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      // Skip CG/ and 王府图/ here: neutral-ID player media live under public/media/v0.1/, and GM-only maps must never ship
      if (entry.name.toUpperCase() === 'CG' || entry.name === '王府图') continue;
      copyReadOnlyMarkdownTree(src, dst);
    } else if (entry.isFile() && /\.(md|txt|json)$/i.test(entry.name)) {
      // Let mobile fall back to cleaned/merged ./default-worldbook.json unless user overrides it
      if (entry.name === '04_原文世界书.json') continue;
      fs.copyFileSync(src, dst);
      copiedCount += 1;
    }
  }
}

fs.rmSync(androidAssetsTarget, { recursive: true, force: true });
copyReadOnlyMarkdownTree(storySourceRoot, androidAssetsTarget);
console.log(
  `[stage-android-story] Staged ${copiedCount} read-only story files -> ${path.relative(repoRoot, androidAssetsTarget)}`
);
