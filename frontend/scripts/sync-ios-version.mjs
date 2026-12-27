/**
 * Synchronizes iOS Xcode project version (`MARKETING_VERSION`, `CURRENT_PROJECT_VERSION`),
 * iOS deployment target (`16.4`, required for Safari/WKWebView regex lookbehind in @xueluo/engine),
 * Info.plist metadata (display name, portrait orientation, photo-save permission, LAN HTTP),
 * and installs `AppDelegate.template.swift` + branded Storyboards after `cap add/sync ios`.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { parseReleaseVersion } = require('./release-version.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultFrontendRoot = path.resolve(__dirname, '..');

export function syncIosVersion(frontendRoot = defaultFrontendRoot) {
  const iosRoot = path.join(frontendRoot, 'ios', 'App');

  if (!fs.existsSync(iosRoot)) {
    console.log('[sync-ios-version] ios/App not found yet; skipping.');
    return null;
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(frontendRoot, 'package.json'), 'utf8'));
  const parsed = parseReleaseVersion(pkg.version);
  const { marketingVersion, versionCode } = parsed;

  // 1. Update Xcode project.pbxproj: version, build number, and iOS 16.4 minimum target
  const pbxprojPath = path.join(iosRoot, 'App.xcodeproj', 'project.pbxproj');
  if (!fs.existsSync(pbxprojPath)) {
    throw new Error(`[sync-ios-version] Missing Xcode project file: ${pbxprojPath}`);
  }
  let pbx = fs.readFileSync(pbxprojPath, 'utf8');
  if (!/MARKETING_VERSION = [^;]+;/.test(pbx)) {
    throw new Error(`[sync-ios-version] MARKETING_VERSION assignment not found in ${pbxprojPath}`);
  }
  if (!/CURRENT_PROJECT_VERSION = [^;]+;/.test(pbx)) {
    throw new Error(`[sync-ios-version] CURRENT_PROJECT_VERSION assignment not found in ${pbxprojPath}`);
  }
  pbx = pbx.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${marketingVersion};`);
  pbx = pbx.replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${versionCode};`);
  pbx = pbx.replace(/IPHONEOS_DEPLOYMENT_TARGET = [^;]+;/g, 'IPHONEOS_DEPLOYMENT_TARGET = 16.4;');
  fs.writeFileSync(pbxprojPath, pbx, 'utf8');
  console.log(
    `[sync-ios-version] Synced project.pbxproj -> MARKETING_VERSION=${marketingVersion}, CURRENT_PROJECT_VERSION=${versionCode}, IPHONEOS_DEPLOYMENT_TARGET=16.4`
  );

  // 2. Update Podfile minimum iOS platform to 16.4
  const podfilePath = path.join(iosRoot, 'Podfile');
  if (fs.existsSync(podfilePath)) {
    let podfile = fs.readFileSync(podfilePath, 'utf8');
    podfile = podfile.replace(/platform :ios,\s*'[^']+'/g, "platform :ios, '16.4'");
    fs.writeFileSync(podfilePath, podfile, 'utf8');
    console.log('[sync-ios-version] Synced Podfile -> platform :ios, 16.4');
  }

  // 3. Patch Info.plist: Chinese display name, portrait lock on iPhone, light status bar, Photo Library add, ATS
  const plistPath = path.join(iosRoot, 'App', 'Info.plist');
  if (fs.existsSync(plistPath)) {
    let plist = fs.readFileSync(plistPath, 'utf8');

    const upsertString = (key, value) => {
      const re = new RegExp(`(<key>${key}<\\/key>\\s*<string>)[^<]*(<\\/string>)`);
      if (re.test(plist)) {
        plist = plist.replace(re, `$1${value}$2`);
      } else {
        plist = plist.replace(
          /<\/dict>\s*<\/plist>/,
          `\t<key>${key}</key>\n\t<string>${value}</string>\n</dict>\n</plist>`
        );
      }
    };

    const upsertBool = (key, boolVal) => {
      const tag = boolVal ? '<true/>' : '<false/>';
      const re = new RegExp(`(<key>${key}<\\/key>\\s*)<(?:true|false)\\s*\\/>`);
      if (re.test(plist)) {
        plist = plist.replace(re, `$1${tag}`);
      } else {
        plist = plist.replace(
          /<\/dict>\s*<\/plist>/,
          `\t<key>${key}</key>\n\t${tag}\n</dict>\n</plist>`
        );
      }
    };

    upsertString('CFBundleDevelopmentRegion', 'zh_CN');
    upsertString('CFBundleDisplayName', '雪落无声');
    upsertString('UIStatusBarStyle', 'UIStatusBarStyleLightContent');
    upsertString('NSPhotoLibraryAddUsageDescription', '用于将已解锁的剧情画卷保存至系统相册');
    upsertBool('UIViewControllerBasedStatusBarAppearance', true);
    upsertBool('UIStatusBarHidden', false);
    upsertBool('ITSAppUsesNonExemptEncryption', false);

    // Lock iPhone to Portrait (matching Android shell); keep iPad multi-orientation
    plist = plist.replace(
      /(<key>UISupportedInterfaceOrientations<\/key>\s*<array>)[\s\S]*?(<\/array>)/,
      '$1\n\t\t<string>UIInterfaceOrientationPortrait</string>\n\t$2'
    );

    // Allow local network HTTP (Ollama / LAN self-hosted relays) cleanly under ATS
    if (!plist.includes('<key>NSAppTransportSecurity</key>')) {
      plist = plist.replace(
        /<\/dict>\s*<\/plist>/,
        `\t<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t</dict>\n</dict>\n</plist>`
      );
    }

    fs.writeFileSync(plistPath, plist, 'utf8');
    console.log('[sync-ios-version] Updated Info.plist -> 雪落无声, portrait, ATS local networking, photo save usage');
  }

  // 4. Copy Swift AppDelegate/XueluoBridgeViewController & Storyboards
  const copyTemplate = (srcRel, dstPath) => {
    const srcPath = path.join(__dirname, 'ios', srcRel);
    if (fs.existsSync(srcPath) && fs.existsSync(path.dirname(dstPath))) {
      fs.copyFileSync(srcPath, dstPath);
      console.log(`[sync-ios-version] Applied ${srcRel} -> ${path.relative(iosRoot, dstPath)}`);
    }
  };

  copyTemplate('AppDelegate.template.swift', path.join(iosRoot, 'App', 'AppDelegate.swift'));
  copyTemplate('Main.template.storyboard', path.join(iosRoot, 'App', 'Base.lproj', 'Main.storyboard'));
  copyTemplate('LaunchScreen.template.storyboard', path.join(iosRoot, 'App', 'Base.lproj', 'LaunchScreen.storyboard'));

  return parsed;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  syncIosVersion();
}
