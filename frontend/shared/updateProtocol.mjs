/**
 * Shared client-side update manifest verification, strict version comparison,
 * fixed-origin URL construction, and platform update planning.
 *
 * Security invariants:
 * - Fixed repository and manifest URL; never accepts arbitrary URLs, file paths, or shell commands.
 * - Verifies RSA SHA-256 PKCS#1 v1.5 signature over raw base64-decoded payload bytes BEFORE JSON parsing.
 * - Strict 3-part or 4-part numeric version comparison (e.g. 0.9.9 < 0.9.9.4 < 0.9.10).
 * - Forward-compatible with future incremental/delta update metadata under schema 1.
 */

export const UPDATE_REPO = 'cOkieeman/silent-snow';
export const UPDATE_MANIFEST_URL =
  'https://github.com/cOkieeman/silent-snow/releases/latest/download/xueluo-update.json';
export const UPDATE_RELEASES_BASE_URL =
  'https://github.com/cOkieeman/silent-snow/releases';

export const MAX_MANIFEST_BYTES = 262_144; // 256 KiB
export const MAX_ASSET_BYTES = 1024 * 1024 * 1024; // 1 GiB
export const MAX_NOTES_LENGTH = 4000;
export const MAX_REDIRECTS = 5;

export const UPDATE_PUBLIC_KEY_PEM = [
  '-----BEGIN PUBLIC KEY-----',
  'MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA2ZD3gu7bTNF2xDOA4ps2',
  'CcnuHV6qrijBkjjTgxl01zmOYISfmTJwyRxDmTtMwHJx+uVnzZu2r0CzOqWznHY2',
  'xHPgZDR7EA46k3bcbI6ztMQGLo1qrY+0YR2tGac1/kgOBPBrO0S8nZEiW+C/cbGE',
  'N0lp03hx0e3FhXUK5KndNeqt9Fh/D2PKT37ZgbWGzwsRAUnmkl3N1dc2a39RQ1QF',
  'ufmrUiwCnX8WNQM4K4JNyRl8d6UbNlmdPixQXxyNFJV5j6095qHPgZw2bvANGl81',
  'l4o6NFjlEiJK+HoJmd+6fESr8dB4w3Vmt0G5o4szvnjOynxlvuxMIYDy1uoi9jFB',
  '9B+WgXOQ/wzgMHs8WrDrAF9CD4CZ6pXrE9king7AlGvHSx/gnBt0NhQMPsZ2Vzek',
  '0U1SzlytQTSr+NBMAprGSINEC8Fc4AZcvr4Ol/RZi47VHhUFPG2zKiI2+zjxuUoa',
  '0Tct4xXLBNW84UIvM6tY0lM5+FEGRAbylrrh7dRb3CGTAgMBAAE=',
  '-----END PUBLIC KEY-----'
].join('\n');

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const VERSION_RE = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))?$/;
const TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const ASSET_FILE_RE = {
  win: /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.exe$/,
  win_delta: /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.xld$/,
  android: /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.apk$/
};

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

export function encodeStandardBase64(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Expected Uint8Array');
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 63];
    out += BASE64_ALPHABET[(triple >>> 12) & 63];
    out += has1 ? BASE64_ALPHABET[(triple >>> 6) & 63] : '=';
    out += has2 ? BASE64_ALPHABET[triple & 63] : '=';
  }
  return out;
}

/**
 * Decodes strict canonical standard Base64 (RFC 4648, no whitespace, no URL-safe alphabet,
 * canonical trailing padding bits).
 */
export function decodeStrictBase64(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) {
    throw new Error('更新数据编码无效');
  }
  if (!STRICT_BASE64_RE.test(value)) {
    throw new Error('更新数据不是标准 Base64 编码');
  }
  const pad = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const outLen = (value.length / 4) * 3 - pad;
  const bytes = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < value.length; i += 4) {
    const c0 = value.charCodeAt(i);
    const c1 = value.charCodeAt(i + 1);
    const c2 = value.charCodeAt(i + 2);
    const c3 = value.charCodeAt(i + 3);
    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? BASE64_LOOKUP[c2] : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? BASE64_LOOKUP[c3] : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error('更新数据 Base64 字符无效');
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < outLen) bytes[outIdx++] = (triple >>> 16) & 0xff;
    if (outIdx < outLen) bytes[outIdx++] = (triple >>> 8) & 0xff;
    if (outIdx < outLen) bytes[outIdx++] = triple & 0xff;
  }

  if (encodeStandardBase64(bytes) !== value) {
    throw new Error('更新数据 Base64 填充位异常');
  }
  return bytes;
}

/**
 * Normalizes a local client version string (allowing npm `0.9.9+3` metadata notation)
 * into a strict 3- or 4-segment dotted numeric version string.
 */
export function normalizeCurrentVersion(raw) {
  if (typeof raw !== 'string') {
    throw new Error('无效的当前版本号');
  }
  const normalized = raw.trim().replace('+', '.');
  parseUpdateVersion(normalized);
  return normalized;
}

/**
 * Parses a strict 3-part or 4-part numeric version string into a 4-tuple [major, minor, patch, rev].
 */
export function parseUpdateVersion(raw) {
  if (typeof raw !== 'string' || !VERSION_RE.test(raw)) {
    throw new Error('版本号格式无效');
  }
  const parts = raw.split('.').map((seg) => Number(seg));
  if (parts.some((n) => !Number.isSafeInteger(n) || n < 0 || n > 999_999)) {
    throw new Error('版本号数值超出范围');
  }
  return [parts[0], parts[1], parts[2], parts[3] ?? 0];
}

/**
 * Strict segment-by-segment numeric comparison for 3- or 4-part versions.
 * Returns -1 if a < b, 0 if equal, 1 if a > b.
 */
export function compareUpdateVersions(a, b) {
  const va = parseUpdateVersion(a);
  const vb = parseUpdateVersion(b);
  for (let i = 0; i < 4; i += 1) {
    if (va[i] !== vb[i]) {
      return va[i] > vb[i] ? 1 : -1;
    }
  }
  return 0;
}

export function isVersionNewer(remoteVersion, currentVersion) {
  return compareUpdateVersions(remoteVersion, normalizeCurrentVersion(currentVersion)) > 0;
}

export function isValidReleaseTag(tag) {
  return typeof tag === 'string' && TAG_RE.test(tag) && !tag.includes('..');
}

export function isValidAssetFileName(platformKey, file) {
  const re = ASSET_FILE_RE[platformKey];
  if (!re || typeof file !== 'string') return false;
  return re.test(file) && !file.includes('..');
}

export function buildAssetDownloadUrl(platformKey, tag, file) {
  if (!isValidReleaseTag(tag)) {
    throw new Error('发布标签格式无效');
  }
  if (!isValidAssetFileName(platformKey, file)) {
    throw new Error('更新包文件名格式无效');
  }
  return `${UPDATE_RELEASES_BASE_URL}/download/${tag}/${file}`;
}

export function buildReleasePageUrl(tag) {
  if (tag == null || tag === '') {
    return `${UPDATE_RELEASES_BASE_URL}/latest`;
  }
  if (!isValidReleaseTag(tag)) {
    throw new Error('发布标签格式无效');
  }
  return `${UPDATE_RELEASES_BASE_URL}/tag/${tag}`;
}

function validateWinDeltaAsset(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('更新清单 Windows 差分包信息无效');
  }
  const { file, size, sha256, baseSha256 } = raw;
  if (!isValidAssetFileName('win_delta', file)) {
    throw new Error('Windows 差分包文件名不合法');
  }
  if (
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_ASSET_BYTES
  ) {
    throw new Error('Windows 差分包大小不合法');
  }
  if (typeof sha256 !== 'string' || !SHA256_HEX_RE.test(sha256)) {
    throw new Error('Windows 差分包校验值不合法');
  }
  if (typeof baseSha256 !== 'string' || !SHA256_HEX_RE.test(baseSha256)) {
    throw new Error('Windows 差分包基线校验值不合法');
  }
  return { file, size, sha256, baseSha256 };
}

function validatePlatformAsset(platformKey, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`更新清单缺少有效的 ${platformKey} 安装包信息`);
  }
  const { file, size, sha256 } = raw;
  if (!isValidAssetFileName(platformKey, file)) {
    throw new Error(`更新包文件名不合法：${platformKey}`);
  }
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > MAX_ASSET_BYTES) {
    throw new Error(`更新包大小不合法：${platformKey}`);
  }
  if (typeof sha256 !== 'string' || !SHA256_HEX_RE.test(sha256)) {
    throw new Error(`更新包校验值不合法：${platformKey}`);
  }
  if (
    platformKey === 'win' &&
    Object.hasOwn(raw, 'delta') &&
    raw.delta !== undefined &&
    raw.delta !== null
  ) {
    return { file, size, sha256, delta: validateWinDeltaAsset(raw.delta) };
  }
  return { file, size, sha256 };
}

/**
 * Validates the decrypted/verified UTF-8 manifest JSON payload.
 * Unknown optional keys (e.g. future incremental/delta metadata) are ignored safely.
 */
export function validateUpdatePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('更新清单内容格式无效');
  }
  if (raw.schema !== 1) {
    throw new Error('不支持的更新清单版本');
  }
  if (raw.channel !== 'stable') {
    throw new Error('不支持的更新通道');
  }
  if (typeof raw.version !== 'string') {
    throw new Error('更新清单缺少版本号');
  }
  parseUpdateVersion(raw.version);

  if (!isValidReleaseTag(raw.tag)) {
    throw new Error('更新清单发布标签无效');
  }
  if (typeof raw.notes !== 'string' || !raw.notes.trim() || raw.notes.length > MAX_NOTES_LENGTH) {
    throw new Error('更新公告无效');
  }
  if (!raw.assets || typeof raw.assets !== 'object' || Array.isArray(raw.assets)) {
    throw new Error('更新清单缺少安装包列表');
  }

  const assets = {};
  if (Object.hasOwn(raw.assets, 'win') && raw.assets.win !== undefined && raw.assets.win !== null) {
    assets.win = validatePlatformAsset('win', raw.assets.win);
  }
  if (
    Object.hasOwn(raw.assets, 'android') &&
    raw.assets.android !== undefined &&
    raw.assets.android !== null
  ) {
    assets.android = validatePlatformAsset('android', raw.assets.android);
  }

  return {
    schema: 1,
    channel: 'stable',
    version: raw.version,
    tag: raw.tag,
    notes: raw.notes,
    assets
  };
}

/**
 * Verifies the signed manifest envelope `{ payload, signature }`.
 * Signature verification ALWAYS executes on raw decoded payload bytes BEFORE UTF-8 decoding
 * or JSON parsing.
 *
 * @param {string} rawEnvelopeText
 * @param {(payloadBytes: Uint8Array, signatureBytes: Uint8Array) => boolean | Promise<boolean>} verifySignature
 */
export async function verifySignedManifestEnvelope(rawEnvelopeText, verifySignature) {
  if (typeof rawEnvelopeText !== 'string' || rawEnvelopeText.length === 0) {
    throw new Error('更新清单为空');
  }
  if (rawEnvelopeText.length > MAX_MANIFEST_BYTES * 2) {
    throw new Error('更新清单体积超出限制');
  }

  let outer;
  try {
    outer = JSON.parse(rawEnvelopeText);
  } catch {
    throw new Error('更新清单 JSON 解析失败');
  }
  if (!outer || typeof outer !== 'object' || Array.isArray(outer)) {
    throw new Error('更新清单信封格式无效');
  }
  if (typeof outer.payload !== 'string' || typeof outer.signature !== 'string') {
    throw new Error('更新清单缺少签名字段');
  }

  const payloadBytes = decodeStrictBase64(outer.payload);
  const signatureBytes = decodeStrictBase64(outer.signature);
  if (payloadBytes.byteLength === 0 || payloadBytes.byteLength > MAX_MANIFEST_BYTES) {
    throw new Error('更新清单载荷大小异常');
  }
  if (signatureBytes.byteLength < 128 || signatureBytes.byteLength > 1024) {
    throw new Error('更新清单签名长度异常');
  }

  const verified = await verifySignature(payloadBytes, signatureBytes);
  if (!verified) {
    throw new Error('更新清单数字签名校验失败');
  }

  let payloadText;
  try {
    payloadText = new TextDecoder('utf-8', { fatal: true }).decode(payloadBytes);
  } catch {
    throw new Error('更新清单 UTF-8 编码无效');
  }

  let parsedPayload;
  try {
    parsedPayload = JSON.parse(payloadText);
  } catch {
    throw new Error('更新清单载荷 JSON 解析失败');
  }

  return validateUpdatePayload(parsedPayload);
}

/**
 * Resolves the concrete update plan for the current platform and build capability.
 * Designed with `strategy: 'full'` so future delta/patch protocols can plug in cleanly.
 */
export function resolvePlatformUpdatePlan(manifest, currentVersion, options) {
  const normalizedCurrent = normalizeCurrentVersion(currentVersion);
  const releaseUrl = buildReleasePageUrl(manifest.tag);
  const updateAvailable = isVersionNewer(manifest.version, normalizedCurrent);

  if (!updateAvailable) {
    return {
      updateAvailable: false,
      currentVersion: normalizedCurrent,
      latestVersion: manifest.version,
      tag: manifest.tag,
      notes: manifest.notes,
      mode: 'none',
      strategy: 'full',
      asset: null,
      delta: null,
      downloadSize: null,
      fullSize: null,
      downloadUrl: null,
      fullDownloadUrl: null,
      releaseUrl
    };
  }

  const platform = options?.platform;
  const canSelfUpdate = Boolean(options?.canSelfUpdate);
  const localExeSha256 =
    typeof options?.localExeSha256 === 'string' && SHA256_HEX_RE.test(options.localExeSha256)
      ? options.localExeSha256
      : null;

  if (platform === 'win' && manifest.assets.win) {
    const asset = manifest.assets.win;
    const fullDownloadUrl = canSelfUpdate
      ? buildAssetDownloadUrl('win', manifest.tag, asset.file)
      : null;
    const canUseDelta = Boolean(
      canSelfUpdate &&
        asset.delta &&
        localExeSha256 &&
        asset.delta.baseSha256 === localExeSha256
    );
    const delta = canUseDelta ? asset.delta : null;
    const downloadUrl = canUseDelta
      ? buildAssetDownloadUrl('win_delta', manifest.tag, delta.file)
      : fullDownloadUrl;
    return {
      updateAvailable: true,
      currentVersion: normalizedCurrent,
      latestVersion: manifest.version,
      tag: manifest.tag,
      notes: manifest.notes,
      mode: canSelfUpdate ? 'self_update' : 'open_release',
      strategy: canUseDelta ? 'delta' : 'full',
      asset,
      delta,
      downloadSize: canUseDelta ? delta.size : asset.size,
      fullSize: asset.size,
      downloadUrl,
      fullDownloadUrl,
      releaseUrl
    };
  }

  if (platform === 'android' && manifest.assets.android) {
    const asset = manifest.assets.android;
    const fullDownloadUrl = canSelfUpdate
      ? buildAssetDownloadUrl('android', manifest.tag, asset.file)
      : null;
    return {
      updateAvailable: true,
      currentVersion: normalizedCurrent,
      latestVersion: manifest.version,
      tag: manifest.tag,
      notes: manifest.notes,
      mode: canSelfUpdate ? 'self_update' : 'open_release',
      strategy: 'full',
      asset,
      delta: null,
      downloadSize: asset.size,
      fullSize: asset.size,
      downloadUrl: fullDownloadUrl,
      fullDownloadUrl,
      releaseUrl
    };
  }

  // macOS or releases without a binary asset for this platform fall back to the official GitHub Release page.
  return {
    updateAvailable: true,
    currentVersion: normalizedCurrent,
    latestVersion: manifest.version,
    tag: manifest.tag,
    notes: manifest.notes,
    mode: 'open_release',
    strategy: 'full',
    asset: null,
    delta: null,
    downloadSize: null,
    fullSize: null,
    downloadUrl: null,
    fullDownloadUrl: null,
    releaseUrl
  };
}

export function formatDownloadBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
