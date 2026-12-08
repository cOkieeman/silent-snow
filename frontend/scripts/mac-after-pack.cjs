/**
 * electron-builder afterPack hook for macOS:
 * When building without a paid Apple Developer ID certificate (`CSC_LINK` unset),
 * Apple Silicon Macs refuse to launch `.app` bundles whose modified Mach-O/plist
 * broke Electron's default signature unless re-applied with an ad-hoc signature (`-`).
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (process.env.CSC_LINK) return;

  const productFilename = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${productFilename}.app`);
  if (!fs.existsSync(appPath)) return;

  console.log(`[mac-after-pack] Applying ad-hoc codesign for Apple Silicon compatibility: ${appPath}`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
};
