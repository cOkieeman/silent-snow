import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { syncIosVersion } from '../scripts/sync-ios-version.mjs';

const require = createRequire(import.meta.url);
const { parseReleaseVersion } = require('../scripts/release-version.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(frontendRoot, '..');

describe('parseReleaseVersion', () => {
  it('encodes 3-part and 4-part (+ / .) versions consistently', () => {
    expect(parseReleaseVersion('0.9.8')).toMatchObject({
      marketingVersion: '0.9.8',
      displayVersion: '0.9.8',
      versionCode: 908,
    });
    expect(parseReleaseVersion('0.9.9')).toMatchObject({
      marketingVersion: '0.9.9',
      displayVersion: '0.9.9',
      versionCode: 909,
    });
    expect(parseReleaseVersion('0.9.9+1')).toMatchObject({
      marketingVersion: '0.9.9',
      displayVersion: '0.9.9.1',
      versionCode: 90901,
    });
    expect(parseReleaseVersion('0.9.9+2')).toMatchObject({
      marketingVersion: '0.9.9',
      displayVersion: '0.9.9.2',
      versionCode: 90902,
    });
    expect(parseReleaseVersion('0.9.9+3')).toMatchObject({
      marketingVersion: '0.9.9',
      displayVersion: '0.9.9.3',
      versionCode: 90903,
    });
    expect(parseReleaseVersion('0.9.9.3')).toMatchObject({
      marketingVersion: '0.9.9',
      displayVersion: '0.9.9.3',
      versionCode: 90903,
    });
    expect(parseReleaseVersion('0.9.10')).toMatchObject({
      marketingVersion: '0.9.10',
      displayVersion: '0.9.10',
      versionCode: 91000,
    });
  });

  it('rejects invalid versions and out-of-range hotfix numbers', () => {
    const invalidInputs = [
      '',
      '   ',
      'invalid',
      '0.9',
      '0.9.9+0',
      '0.9.9.0',
      '0.9.9+100',
      '0.9.9.100',
      '0.9.9+abc',
      '0.9.9+',
      '0.9.9.1.2',
      null,
      undefined,
    ];
    for (const input of invalidInputs) {
      expect(() => parseReleaseVersion(input)).toThrow();
    }
  });
});

describe('syncIosVersion', () => {
  it('writes MARKETING_VERSION without hotfix and numeric CURRENT_PROJECT_VERSION in temp fixture', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xueluo-ios-ver-'));
    try {
      const pbxDir = path.join(tempRoot, 'ios', 'App', 'App.xcodeproj');
      fs.mkdirSync(pbxDir, { recursive: true });
      fs.writeFileSync(
        path.join(tempRoot, 'package.json'),
        JSON.stringify({ name: 'fixture', version: '0.9.9+3' }),
        'utf8'
      );
      const pbxPath = path.join(pbxDir, 'project.pbxproj');
      fs.writeFileSync(
        pbxPath,
        [
          'MARKETING_VERSION = 1.0;',
          'CURRENT_PROJECT_VERSION = 1;',
          'IPHONEOS_DEPLOYMENT_TARGET = 13.0;',
        ].join('\n'),
        'utf8'
      );

      const result = syncIosVersion(tempRoot);
      expect(result).toMatchObject({
        marketingVersion: '0.9.9',
        displayVersion: '0.9.9.3',
        versionCode: 90903,
      });

      const updated = fs.readFileSync(pbxPath, 'utf8');
      expect(updated).toContain('MARKETING_VERSION = 0.9.9;');
      expect(updated).toContain('CURRENT_PROJECT_VERSION = 90903;');
      expect(updated).toContain('IPHONEOS_DEPLOYMENT_TARGET = 16.4;');
      expect(updated).not.toContain('+');
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('throws on invalid package.json version instead of falling back to 808', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xueluo-ios-bad-'));
    try {
      fs.mkdirSync(path.join(tempRoot, 'ios', 'App'), { recursive: true });
      fs.writeFileSync(
        path.join(tempRoot, 'package.json'),
        JSON.stringify({ name: 'fixture', version: '0.9.9+0' }),
        'utf8'
      );
      expect(() => syncIosVersion(tempRoot)).toThrow();
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('throws when ios/App exists but project.pbxproj or version assignments are missing', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xueluo-ios-missing-'));
    try {
      fs.mkdirSync(path.join(tempRoot, 'ios', 'App'), { recursive: true });
      fs.writeFileSync(
        path.join(tempRoot, 'package.json'),
        JSON.stringify({ name: 'fixture', version: '0.9.9+3' }),
        'utf8'
      );
      expect(() => syncIosVersion(tempRoot)).toThrow(/Missing Xcode project file/);

      const pbxDir = path.join(tempRoot, 'ios', 'App', 'App.xcodeproj');
      fs.mkdirSync(pbxDir, { recursive: true });
      const pbxPath = path.join(pbxDir, 'project.pbxproj');

      fs.writeFileSync(pbxPath, 'CURRENT_PROJECT_VERSION = 1;\n', 'utf8');
      expect(() => syncIosVersion(tempRoot)).toThrow(/MARKETING_VERSION/);

      fs.writeFileSync(pbxPath, 'MARKETING_VERSION = 1.0;\n', 'utf8');
      expect(() => syncIosVersion(tempRoot)).toThrow(/CURRENT_PROJECT_VERSION/);
    } finally {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe('Apple release config and CI workflow', () => {
  it('keeps package.json, package-lock.json, and electron-builder.cjs in sync', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(frontendRoot, 'package.json'), 'utf8'));
    const expected = parseReleaseVersion(pkg.version);

    const pkgLock = JSON.parse(fs.readFileSync(path.join(frontendRoot, 'package-lock.json'), 'utf8'));
    expect(pkgLock.version).toBe(pkg.version);
    expect(pkgLock.packages?.['']?.version).toBe(pkg.version);

    const ebConfig = require('../electron-builder.cjs');
    if (expected.hotfix > 0) {
      expect(ebConfig.extraMetadata?.version).toBe(expected.displayVersion);
      expect(ebConfig.buildVersion).toBe(expected.displayVersion);
      expect(ebConfig.buildNumber).toBe(String(expected.hotfix));
    } else {
      expect(ebConfig.extraMetadata?.version ?? expected.displayVersion).toBe(
        expected.displayVersion
      );
      expect(ebConfig.buildVersion).toBeUndefined();
      expect(ebConfig.buildNumber).toBeUndefined();
    }
  });

  it('uses electron-builder.cjs for macOS CI and dot-formatted version for iOS IPA', () => {
    const workflow = fs.readFileSync(
      path.join(repoRoot, '.github', 'workflows', 'build-apple-platforms.yml'),
      'utf8'
    );
    expect(workflow).toContain('npx electron-builder --config electron-builder.cjs --mac --arm64 --x64');
    expect(workflow).not.toContain('--config electron-builder.json');
    expect(workflow).toContain("require('./scripts/release-version.cjs').parseReleaseVersion");
    expect(workflow).toContain('.displayVersion');

    const iosScript = fs.readFileSync(
      path.join(frontendRoot, 'scripts', 'build-ios-release.sh'),
      'utf8'
    );
    expect(iosScript).not.toContain('\r\n');
    expect(iosScript).toContain("require('./scripts/release-version.cjs').parseReleaseVersion");
    expect(iosScript).toContain('.displayVersion');
  });
});
