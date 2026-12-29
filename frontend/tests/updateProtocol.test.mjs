import { generateKeyPairSync, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  UPDATE_MANIFEST_URL,
  UPDATE_PUBLIC_KEY_PEM,
  buildAssetDownloadUrl,
  buildReleasePageUrl,
  compareUpdateVersions,
  decodeStrictBase64,
  formatDownloadBytes,
  isVersionNewer,
  normalizeCurrentVersion,
  resolvePlatformUpdatePlan,
  verifySignedManifestEnvelope
} from '../shared/updateProtocol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendRoot, '..');

function makeSignedEnvelope(payloadObj, privateKey) {
  const rawBytes = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const signature = sign('sha256', rawBytes, privateKey);
  return JSON.stringify({
    payload: rawBytes.toString('base64'),
    signature: signature.toString('base64')
  });
}

function makeNodeVerifier(publicKey) {
  return (payloadBytes, signatureBytes) =>
    verify('sha256', Buffer.from(payloadBytes), publicKey, Buffer.from(signatureBytes));
}

describe('update public key parity across repository and native shells', () => {
  it('matches deploy/update-public.pem in JS shared protocol and both Android MainActivity files', () => {
    const repoPem = fs
      .readFileSync(path.join(repoRoot, 'deploy', 'update-public.pem'), 'utf8')
      .replace(/\r\n/g, '\n')
      .trim();
    expect(UPDATE_PUBLIC_KEY_PEM.trim()).toBe(repoPem);

    const expectedBody = repoPem
      .replace('-----BEGIN PUBLIC KEY-----', '')
      .replace('-----END PUBLIC KEY-----', '')
      .replace(/\s+/g, '');

    for (const rel of [
      path.join('scripts', 'MainActivity.template.java'),
      path.join('android', 'app', 'src', 'main', 'java', 'cn', 'xueluowusheng', 'client', 'MainActivity.java')
    ]) {
      const javaSrc = fs.readFileSync(path.join(frontendRoot, rel), 'utf8');
      const match = javaSrc.match(/UPDATE_PUBLIC_KEY_B64\s*=\s*([\s\S]*?);/);
      expect(match, `Missing UPDATE_PUBLIC_KEY_B64 in ${rel}`).not.toBeNull();
      const extracted = [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).join('');
      expect(extracted).toBe(expectedBody);
    }

    const templateSrc = fs.readFileSync(
      path.join(frontendRoot, 'scripts', 'MainActivity.template.java'),
      'utf8'
    );
    const androidSrc = fs.readFileSync(
      path.join(
        frontendRoot,
        'android',
        'app',
        'src',
        'main',
        'java',
        'cn',
        'xueluowusheng',
        'client',
        'MainActivity.java'
      ),
      'utf8'
    );
    expect(androidSrc).toBe(templateSrc);

    for (const rule of ['backup_rules.xml', 'data_extraction_rules.xml']) {
      const tpl = fs.readFileSync(path.join(frontendRoot, 'scripts', 'android-backup', rule), 'utf8');
      const dst = fs.readFileSync(
        path.join(frontendRoot, 'android', 'app', 'src', 'main', 'res', 'xml', rule),
        'utf8'
      );
      expect(dst).toBe(tpl);
      expect(tpl).toContain('xueluo_beta_preset_vault.xml');
    }
  });
});

describe('strict version comparison and URL builders', () => {
  it('compares 3-part and 4-part numeric versions strictly', () => {
    expect(compareUpdateVersions('0.9.9', '0.9.9.0')).toBe(0);
    expect(compareUpdateVersions('0.9.9.1', '0.9.9')).toBe(1);
    expect(compareUpdateVersions('0.9.9.4', '0.9.9.3')).toBe(1);
    expect(compareUpdateVersions('0.9.10', '0.9.9.4')).toBe(1);
    expect(compareUpdateVersions('0.9.9.3', '0.9.9.4')).toBe(-1);
    expect(compareUpdateVersions('1.0.0', '0.99.99.99')).toBe(1);
    expect(normalizeCurrentVersion('0.9.9+3')).toBe('0.9.9.3');
    expect(isVersionNewer('0.9.9.4', '0.9.9+3')).toBe(true);
    expect(isVersionNewer('0.9.9.3', '0.9.9+3')).toBe(false);
    expect(isVersionNewer('0.9.9.2', '0.9.9+3')).toBe(false);
  });

  it('rejects malformed versions', () => {
    for (const bad of ['', '0.9', '0.9.9.1.2', 'v0.9.9', '01.0.0', '0.9.9-beta', '0.9.a']) {
      expect(() => compareUpdateVersions(bad, '0.9.9')).toThrow();
    }
  });

  it('constructs fixed GitHub Release URLs and rejects traversal', () => {
    expect(UPDATE_MANIFEST_URL).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/latest/download/xueluo-update.json'
    );
    expect(buildAssetDownloadUrl('win', 'v0.9.9.4-v28.2', 'Xueluo-0.9.9.4-Windows-x64.exe')).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.4-v28.2/Xueluo-0.9.9.4-Windows-x64.exe'
    );
    expect(buildReleasePageUrl('v0.9.9.4-v28.2')).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/tag/v0.9.9.4-v28.2'
    );
    expect(buildReleasePageUrl(null)).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/latest'
    );

    expect(() => buildAssetDownloadUrl('win', '../evil', 'Xueluo-1.0.0-Windows-x64.exe')).toThrow();
    expect(() => buildAssetDownloadUrl('win', 'v1.0.0', '../evil.exe')).toThrow();
    expect(() => buildAssetDownloadUrl('win', 'v1.0.0', 'https://evil.example/a.exe')).toThrow();
    expect(() => buildAssetDownloadUrl('win', 'v1.0.0', 'Xueluo-1.0.0-Android.apk')).toThrow();
    expect(() => buildAssetDownloadUrl('android', 'v1.0.0', 'Xueluo-1.0.0-Windows-x64.exe')).toThrow();
  });

  it('rejects non-standard base64', () => {
    expect(() => decodeStrictBase64('')).toThrow();
    expect(() => decodeStrictBase64('abc')).toThrow();
    expect(() => decodeStrictBase64('ab-d')).toThrow();
    expect(() => decodeStrictBase64('ab c')).toThrow();
    // Non-zero unused padding bits for single byte
    expect(() => decodeStrictBase64('AB==')).toThrow();
  });

  it('formats download sizes cleanly', () => {
    expect(formatDownloadBytes(512)).toBe('512 B');
    expect(formatDownloadBytes(2048)).toBe('2.0 KB');
    expect(formatDownloadBytes(150 * 1024 * 1024)).toBe('150.0 MB');
  });
});

describe('RSA SHA-256 signed manifest envelope verification', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { publicKey: otherPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const validSha = 'a'.repeat(64);

  const samplePayload = {
    schema: 1,
    channel: 'stable',
    version: '0.9.9.4',
    tag: 'v0.9.9.4-v28.2',
    notes: '修复若干交互问题\n优化桌面端启动速度',
    assets: {
      win: {
        file: 'Xueluo-0.9.9.4-Windows-x64.exe',
        size: 123456,
        sha256: validSha
      },
      android: {
        file: 'Xueluo-0.9.9.4-Android.apk',
        size: 654321,
        sha256: validSha
      }
    }
  };

  it('accepts a validly signed envelope and allows optional future delta fields', async () => {
    const withFutureField = { ...samplePayload, deltas: [{ from: '0.9.9.3' }] };
    const env = makeSignedEnvelope(withFutureField, privateKey);
    const verified = await verifySignedManifestEnvelope(env, makeNodeVerifier(publicKey));
    expect(verified).toEqual(samplePayload);
  });

  it('verifies signature BEFORE parsing payload JSON (rejects forged invalid JSON via signature error)', async () => {
    const badBytes = Buffer.from('{not-json', 'utf8');
    const fakeSig = Buffer.alloc(256, 7);
    const env = JSON.stringify({
      payload: badBytes.toString('base64'),
      signature: fakeSig.toString('base64')
    });
    await expect(verifySignedManifestEnvelope(env, makeNodeVerifier(publicKey))).rejects.toThrow(
      '更新清单数字签名校验失败'
    );
  });

  it('rejects tampered payload or wrong public key', async () => {
    const env = JSON.parse(makeSignedEnvelope(samplePayload, privateKey));
    const tampered = { ...samplePayload, version: '9.9.9.9' };
    const tamperedEnv = JSON.stringify({
      payload: Buffer.from(JSON.stringify(tampered)).toString('base64'),
      signature: env.signature
    });
    await expect(
      verifySignedManifestEnvelope(tamperedEnv, makeNodeVerifier(publicKey))
    ).rejects.toThrow('数字签名校验失败');

    await expect(
      verifySignedManifestEnvelope(JSON.stringify(env), makeNodeVerifier(otherPublicKey))
    ).rejects.toThrow('数字签名校验失败');
  });

  it('allows missing platform assets and resolves platform update plans cleanly', async () => {
    const winOnlyPayload = {
      ...samplePayload,
      assets: { win: samplePayload.assets.win }
    };
    const verified = await verifySignedManifestEnvelope(
      makeSignedEnvelope(winOnlyPayload, privateKey),
      makeNodeVerifier(publicKey)
    );
    expect(verified.assets.win).toBeDefined();
    expect(verified.assets.android).toBeUndefined();

    const winPortable = resolvePlatformUpdatePlan(verified, '0.9.9+3', {
      platform: 'win',
      canSelfUpdate: true
    });
    expect(winPortable.updateAvailable).toBe(true);
    expect(winPortable.mode).toBe('self_update');
    expect(winPortable.downloadUrl).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.4-v28.2/Xueluo-0.9.9.4-Windows-x64.exe'
    );

    const winUnpacked = resolvePlatformUpdatePlan(verified, '0.9.9+3', {
      platform: 'win',
      canSelfUpdate: false
    });
    expect(winUnpacked.mode).toBe('open_release');
    expect(winUnpacked.downloadUrl).toBeNull();

    const macPlan = resolvePlatformUpdatePlan(verified, '0.9.9+3', {
      platform: 'mac',
      canSelfUpdate: false
    });
    expect(macPlan.mode).toBe('open_release');
    expect(macPlan.releaseUrl).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/tag/v0.9.9.4-v28.2'
    );

    const androidMissing = resolvePlatformUpdatePlan(verified, '0.9.9+3', {
      platform: 'android',
      canSelfUpdate: true
    });
    expect(androidMissing.mode).toBe('open_release');
    expect(androidMissing.asset).toBeNull();
  });

  it('rejects invalid sha256, schema, channel, or empty notes even when signed', async () => {
    const badCases = [
      { ...samplePayload, schema: 2 },
      { ...samplePayload, channel: 'beta' },
      { ...samplePayload, notes: '   ' },
      { ...samplePayload, tag: '../bad' },
      {
        ...samplePayload,
        assets: { win: { ...samplePayload.assets.win, sha256: 'A'.repeat(64) } }
      },
      {
        ...samplePayload,
        assets: { win: { ...samplePayload.assets.win, size: 0 } }
      },
      {
        ...samplePayload,
        assets: {
          win: {
            ...samplePayload.assets.win,
            delta: {
              file: '../evil.xld',
              size: 100,
              sha256: validSha,
              baseSha256: validSha
            }
          }
        }
      },
      {
        ...samplePayload,
        assets: {
          win: {
            ...samplePayload.assets.win,
            delta: {
              file: 'Xueluo-0.9.9.4-Windows-x64.exe',
              size: 100,
              sha256: validSha,
              baseSha256: validSha
            }
          }
        }
      },
      {
        ...samplePayload,
        assets: {
          win: {
            ...samplePayload.assets.win,
            delta: {
              file: 'Xueluo-0.9.9.4-Windows-x64.xld',
              size: 100,
              sha256: validSha,
              baseSha256: 'not-a-sha'
            }
          }
        }
      }
    ];
    for (const bad of badCases) {
      await expect(
        verifySignedManifestEnvelope(makeSignedEnvelope(bad, privateKey), makeNodeVerifier(publicKey))
      ).rejects.toThrow();
    }
  });

  it('validates assets.win.delta and chooses delta strategy only when localExeSha256 matches baseSha256', async () => {
    const baseSha = 'b'.repeat(64);
    const patchSha = 'c'.repeat(64);
    const deltaPayload = {
      ...samplePayload,
      assets: {
        win: {
          ...samplePayload.assets.win,
          delta: {
            file: 'Xueluo-0.9.9.4-Windows-x64.xld',
            size: 4096,
            sha256: patchSha,
            baseSha256: baseSha
          }
        }
      }
    };
    const verified = await verifySignedManifestEnvelope(
      makeSignedEnvelope(deltaPayload, privateKey),
      makeNodeVerifier(publicKey)
    );
    expect(verified.assets.win.delta).toEqual(deltaPayload.assets.win.delta);

    const matchedPlan = resolvePlatformUpdatePlan(verified, '0.9.9.3', {
      platform: 'win',
      canSelfUpdate: true,
      localExeSha256: baseSha
    });
    expect(matchedPlan.strategy).toBe('delta');
    expect(matchedPlan.downloadSize).toBe(4096);
    expect(matchedPlan.fullSize).toBe(samplePayload.assets.win.size);
    expect(matchedPlan.downloadUrl).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.4-v28.2/Xueluo-0.9.9.4-Windows-x64.xld'
    );
    expect(matchedPlan.fullDownloadUrl).toBe(
      'https://github.com/cOkieeman/silent-snow/releases/download/v0.9.9.4-v28.2/Xueluo-0.9.9.4-Windows-x64.exe'
    );

    const mismatchedPlan = resolvePlatformUpdatePlan(verified, '0.9.9.3', {
      platform: 'win',
      canSelfUpdate: true,
      localExeSha256: 'd'.repeat(64)
    });
    expect(mismatchedPlan.strategy).toBe('full');
    expect(mismatchedPlan.downloadSize).toBe(samplePayload.assets.win.size);
    expect(mismatchedPlan.downloadUrl).toBe(mismatchedPlan.fullDownloadUrl);
  });
});
