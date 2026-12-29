// electron-builder finishes the x64 app first. Embed it and a deterministic
// inventory in a Windows GUI launcher, with no separate runtime download.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

async function inventory(root) {
  const rows = [];
  for (const file of fs.readdirSync(root, { recursive: true }).sort()) {
    const absolute = path.join(root, file);
    const stat = fs.lstatSync(absolute);
    if (stat.isDirectory()) continue;
    if (!stat.isFile() || /[\t\r\n]/.test(file)) throw new Error('Unsupported package entry');
    const hash = crypto.createHash('sha256');
    for await (const bytes of fs.createReadStream(absolute)) hash.update(bytes);
    rows.push([hash.digest('hex'), stat.size, file.replaceAll('\\', '/')].join('\t'));
  }
  return rows.join('\n');
}

async function buildLauncher(outDir) {
  const root = path.join(outDir, 'win-unpacked');
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'resources/app/package.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version) || !fs.existsSync(path.join(root, '雪落无声.exe'))) {
    throw new Error('Invalid Windows app directory or version');
  }
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  if (!fs.existsSync(csc)) throw new Error('Windows 打包需要 .NET Framework 4.8 的 x64 C# 编译器。');
  const work = fs.mkdtempSync(path.join(outDir, '.launcher-'));
  const target = path.join(outDir, `雪落无声_${version}_绿色便携版.exe`);
  try {
    fs.writeFileSync(path.join(work, 'files.txt'), await inventory(root));
    const assemblyVersion = version.split('.').length === 3 ? version + '.0' : version;
    fs.writeFileSync(path.join(work, 'version.cs'),
      `[assembly: System.Reflection.AssemblyVersion("${assemblyVersion}")]\n[assembly: System.Reflection.AssemblyInformationalVersion("${version}")]\n`);
    const opts = { cwd: work, windowsHide: true };
    execFileSync(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.IO.Compression.FileSystem; ' +
      '[System.IO.Compression.ZipFile]::CreateFromDirectory($env:SNOW_APP, $env:SNOW_ZIP, "Optimal", $false, [Text.Encoding]::UTF8)'
    ], { ...opts, env: { ...process.env, SNOW_APP: root, SNOW_ZIP: path.join(work, 'app.zip') } });
    execFileSync(csc, [
      '/nologo', '/target:winexe', '/optimize+', '/platform:x64', '/codepage:65001',
      '/reference:System.IO.Compression.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
      '/resource:files.txt,files', '/resource:app.zip,app', '/out:launcher.exe',
      '/win32icon:' + path.resolve(__dirname, '../../electron/icon.ico'),
      'version.cs', path.join(__dirname, 'Launcher.cs'), path.join(__dirname, 'CacheCleanup.cs'),
      path.join(__dirname, 'SelfUpdate.cs')
    ], opts);
    fs.renameSync(path.join(work, 'launcher.exe'), target);
    return target;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

exports.buildLauncher = buildLauncher;
exports.afterAllArtifactBuild = async ({ outDir, platformToTargets }) => {
  for (const [platform, targets] of platformToTargets) {
    // WinPackager skips registration for its directory-only target.
    if (platform.nodeName === 'win32' && (targets.size === 0 || targets.has('dir'))) {
      await buildLauncher(outDir);
    }
  }
  // Distribution is handled separately by the project's release script.
  return [];
};
