/**
 * Stages read-only v24.5 story source files into Capacitor iOS private bundle assets
 * (`frontend/ios/App/App/public/xueluo-story/`) and removes source maps from the app bundle.
 *
 * STRICT RULE: NEVER modifies, renames, or writes inside `哀鸿·雪落无声_v24.5/`.
 * Run right after `npx cap sync ios` when preparing or compiling the iOS app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendRoot, '..');
const storySourceRoot = path.join(repoRoot, '哀鸿·雪落无声_v24.5');
const iosPublicRoot = path.join(frontendRoot, 'ios', 'App', 'App', 'public');
const iosStoryTarget = path.join(iosPublicRoot, 'xueluo-story');

if (!fs.existsSync(storySourceRoot)) {
  console.error(`[stage-ios-story] Story source not found: ${storySourceRoot}`);
  process.exit(1);
}

if (!fs.existsSync(path.join(frontendRoot, 'ios'))) {
  console.error(
    '[stage-ios-story] iOS platform folder not found. Run `npx cap add ios` inside frontend/ first.'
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

fs.rmSync(iosStoryTarget, { recursive: true, force: true });
copyReadOnlyMarkdownTree(storySourceRoot, iosStoryTarget);

// Strip .map files from iOS bundle assets to keep IPA lean
const iosAssetsDir = path.join(iosPublicRoot, 'assets');
if (fs.existsSync(iosAssetsDir)) {
  for (const fname of fs.readdirSync(iosAssetsDir)) {
    if (fname.endsWith('.map')) {
      fs.rmSync(path.join(iosAssetsDir, fname), { force: true });
    }
  }
}

console.log(
  `[stage-ios-story] Staged ${copiedCount} read-only story files -> ${path.relative(repoRoot, iosStoryTarget)}`
);
