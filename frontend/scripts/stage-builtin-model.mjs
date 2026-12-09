/**
 * Stages optional private built-in model profiles from `frontend/.env.builtin.local`
 * into build-time host artifacts (never committed to Git).
 *
 * - Supports 1..9 built-in profiles (`XUELUO_BUILTIN_*` + `XUELUO_BUILTIN_2_*`..`_9_*`)
 * - Default (Electron PC / macOS): writes `frontend/electron/builtin-model.local.json`
 * - `--android` / `--mobile`: also writes `frontend/dist/builtin-model.local.json` for local Android/iOS builds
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
const electronTarget = path.join(frontendRoot, 'electron', 'builtin-model.local.json');
const androidTarget = path.join(frontendRoot, 'dist', 'builtin-model.local.json');
const includeMobile = process.argv.includes('--android') || process.argv.includes('--mobile');
const skipBuiltin = process.env.XUELUO_SKIP_BUILTIN === '1';

const profiles = skipBuiltin ? [] : loadBuiltinProfilesFromEnvFile(envPath);

if (profiles.length === 0) {
  fs.rmSync(electronTarget, { force: true });
  fs.rmSync(androidTarget, { force: true });
  console.log(
    skipBuiltin
      ? '[builtin-model] XUELUO_SKIP_BUILTIN=1 — building clean package (0 built-in keys).'
      : '[builtin-model] No .env.builtin.local key found — building clean public package (0 built-in keys).'
  );
  process.exit(0);
}

const encoded = JSON.stringify(encodeBuiltinProfilesPayload(profiles));
const summary = profiles.map((p) => `"${p.label}" (${p.provider} / ${p.model})`).join(', ');

fs.writeFileSync(electronTarget, encoded, { encoding: 'utf8', mode: 0o600 });
console.log(
  `[builtin-model] Staged ${profiles.length} private built-in profile(s): ${summary} -> electron/builtin-model.local.json`
);

if (includeMobile && fs.existsSync(path.join(frontendRoot, 'dist'))) {
  fs.writeFileSync(androidTarget, encoded, { encoding: 'utf8', mode: 0o600 });
  console.log(
    `[builtin-model] Staged ${profiles.length} private built-in profile(s) -> dist/builtin-model.local.json (local mobile build)`
  );
}
