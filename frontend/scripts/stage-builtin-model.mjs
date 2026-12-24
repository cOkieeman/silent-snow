/**
 * Stages private editor profiles only on explicit opt-in. Public staging
 * does not load credentials. XUELUO_SKIP_BUILTIN=1 always takes precedence.
 *
 * - Supports 1..9 built-in profiles (`XUELUO_BUILTIN_*` + `XUELUO_BUILTIN_2_*`..`_9_*`)
 * - Desktop: stages the authenticated envelope next to the bundled main-process engine.
 * - `--android` / `--mobile`: also stages the envelope for Capacitor's native asset sync.
 * - Editor builds require GLM slot 1, aimami and DEEPSEEK_API_KEY.
 * - A missing writer or extractor fails private staging after clearing stale presets.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeBuiltinProfilesPayload,
  loadEditorProfiles
} from '../server/builtinModelLoader.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const envPath = path.join(frontendRoot, '.env.builtin.local');
const electronTarget = path.join(frontendRoot, 'dist-electron', 'runtime-preset.bin');
const mobileTarget = path.join(frontendRoot, 'dist', 'assets', 'runtime-preset.dat');
const includeMobile = process.argv.includes('--android') || process.argv.includes('--mobile');
const explicitIncludeBuiltin =
  process.argv.includes('--with-builtin') || process.env.XUELUO_INCLUDE_BUILTIN === '1';
const skipBuiltin = process.env.XUELUO_SKIP_BUILTIN === '1' || !explicitIncludeBuiltin;

// Remove legacy and stale preset outputs unconditionally before deciding whether to stage.
for (const directory of ['electron', 'dist']) {
  fs.rmSync(path.join(frontendRoot, directory, 'builtin-model.local.json'), { force: true });
}
fs.rmSync(electronTarget, { force: true });
fs.rmSync(mobileTarget, { force: true });

const profiles = skipBuiltin ? [] : loadEditorProfiles(envPath);

if (profiles.length === 0) {
  console.log(
    process.env.XUELUO_SKIP_BUILTIN === '1'
      ? '[builtin-model] XUELUO_SKIP_BUILTIN=1 — building clean public package (0 built-in keys).'
      : !explicitIncludeBuiltin
        ? '[builtin-model] Clean public mode (default) — 0 built-in keys staged. Pass --with-builtin or XUELUO_INCLUDE_BUILTIN=1 for private test builds.'
        : '[builtin-model] No .env.builtin.local key found — building clean public package (0 built-in keys).'
  );
  process.exit(0);
}

const encoded = JSON.stringify(encodeBuiltinProfilesPayload(profiles));

fs.mkdirSync(path.dirname(electronTarget), { recursive: true });
fs.writeFileSync(electronTarget, encoded, { encoding: 'utf8', mode: 0o600 });
console.log(`[builtin-model] Staged ${profiles.length} desktop profile(s).`);

if (includeMobile && fs.existsSync(path.join(frontendRoot, 'dist'))) {
  fs.mkdirSync(path.dirname(mobileTarget), { recursive: true });
  fs.writeFileSync(mobileTarget, encoded, { encoding: 'utf8', mode: 0o600 });
  console.log(`[builtin-model] Staged ${profiles.length} mobile profile(s).`);
}
