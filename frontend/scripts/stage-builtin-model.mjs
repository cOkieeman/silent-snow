/**
 * Stages optional private built-in model profiles from `frontend/.env.builtin.local`
 * into build-time host artifacts (never committed to Git).
 *
 * - Supports 1..9 built-in profiles (`XUELUO_BUILTIN_*` + `XUELUO_BUILTIN_2_*`..`_9_*`)
 * - Desktop: stages the authenticated envelope next to the bundled main-process engine.
 * - `--android` / `--mobile`: also stages the envelope for Capacitor's native asset sync.
 * - If `.env.builtin.local` is missing or empty, removes stale staged files cleanly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  encodeBuiltinProfilesPayload,
  loadBuiltinProfilesFromEnvFile
} from '../server/builtinModelLoader.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const envPath = path.join(frontendRoot, '.env.builtin.local');
const electronTarget = path.join(frontendRoot, 'dist-electron', 'runtime-preset.bin');
const mobileTarget = path.join(frontendRoot, 'dist', 'assets', 'runtime-preset.dat');
const includeMobile = process.argv.includes('--android') || process.argv.includes('--mobile');
const skipBuiltin = process.env.XUELUO_SKIP_BUILTIN === '1';

// Remove legacy build outputs by name, including on builds without private profiles.
for (const directory of ['electron', 'dist']) {
  fs.rmSync(path.join(frontendRoot, directory, 'builtin-model.local.json'), { force: true });
}
if (!includeMobile) fs.rmSync(mobileTarget, { force: true });
const profiles = skipBuiltin ? [] : loadBuiltinProfilesFromEnvFile(envPath);

if (profiles.length === 0) {
  fs.rmSync(electronTarget, { force: true });
  fs.rmSync(mobileTarget, { force: true });
  console.log(
    skipBuiltin
      ? '[builtin-model] XUELUO_SKIP_BUILTIN=1 — building clean package (0 built-in keys).'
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
