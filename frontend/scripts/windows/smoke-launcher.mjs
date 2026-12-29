// Opt-in smoke test. This starts a Windows GUI and needs the build toolchain.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { buildLauncher } from './build-launcher.cjs';

test('portable launcher reuses only complete, matching builds', {
  skip: process.platform !== 'win32'
}, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'snow-launcher-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
  const app = path.join(tmp, 'win-unpacked');
  const local = path.join(tmp, 'local');
  const cache = path.join(local, 'Xueluo', 'Portable');
  const receipt = path.join(local, 'started.txt');
  fs.mkdirSync(path.join(app, 'resources/app'), { recursive: true });
  fs.writeFileSync(path.join(app, 'resources/app/package.json'), '{"version":"0.0.1"}');
  fs.writeFileSync(path.join(tmp, 'probe.cs'), String.raw`
    using System;
    using System.IO;
    using System.IO.Pipes;
    class Probe {
      static void Main(string[] args) {
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (args[0] == "--hold") {
          string flag = Path.Combine(local, "hold");
          File.WriteAllText(flag, "");
          for (int n = 0; n < 300 && File.Exists(flag); n++) System.Threading.Thread.Sleep(50);
          return;
        }
        File.WriteAllLines(Path.Combine(local, "started.txt"),
          new [] { Environment.CurrentDirectory, args[0], args[1] });
        if (Environment.GetEnvironmentVariable("FAIL_BOOT") != null) return;
        using (var pipe = new NamedPipeClientStream(".", Environment.GetEnvironmentVariable("XUELUO_STARTUP_PIPE")))
          pipe.Connect(2000);
      }
    }`);
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  execFileSync(csc, ['/nologo', '/target:winexe', '/out:win-unpacked/雪落无声.exe', 'probe.cs'],
    { cwd: tmp, windowsHide: true });
  const args = ['路径 带空格\\', 'a"b'];
  const env = { SystemRoot: process.env.SystemRoot, TEMP: tmp, TMP: tmp, LOCALAPPDATA: local };
  const launch = (exe, fail = false) => {
    fs.rmSync(receipt, { force: true });
    execFileSync(exe, args, {
      cwd: tmp, timeout: 20000, windowsHide: true,
      env: fail ? { ...env, FAIL_BOOT: '1' } : env
    });
    const [dir, ...received] = fs.readFileSync(receipt, 'utf8').trimEnd().split(/\r?\n/);
    assert.deepEqual(received, args);
    assert.equal(path.dirname(dir), cache);
    assert.ok(fs.existsSync(path.join(dir, '.xueluo-ready')));
    return dir;
  };
  const sample = '资源.txt';
  fs.writeFileSync(path.join(app, sample), 'A');
  const exe = await buildLauncher(tmp);
  const first = launch(exe);
  assert.equal(launch(exe), first);
  fs.writeFileSync(path.join(first, sample), 'B');
  const repaired = launch(exe);
  assert.notEqual(repaired, first);
  assert.ok(!fs.existsSync(first), 'damaged copy was retired');
  assert.equal(fs.readFileSync(path.join(repaired, sample), 'utf8'), 'A');
  fs.unlinkSync(path.join(repaired, '.xueluo-ready'));
  fs.unlinkSync(path.join(repaired, '雪落无声.exe'));
  const restored = launch(exe);
  assert.notEqual(restored, repaired);
  assert.notEqual(restored, first);
  assert.ok(!fs.existsSync(repaired), 'incomplete extraction was retired');
  // No sidecar existed in the first released launchers.
  fs.unlinkSync(path.join(restored, '.xueluo-files'));
  fs.writeFileSync(path.join(app, sample), 'C');
  const changedExe = await buildLauncher(tmp);
  const changed = launch(changedExe, true);
  assert.ok(fs.existsSync(restored), 'a failed boot must not remove the old build');
  assert.equal(launch(changedExe), changed);
  assert.ok(!fs.existsSync(restored), 'recognizes the original legacy file inventory');
  assert.notEqual(changed, restored);
  assert.equal(fs.readFileSync(path.join(changed, sample), 'utf8'), 'C');
  fs.writeFileSync(path.join(app, 'resources/app/package.json'), '{"version":"0.0.1.1"}');
  const revisionExe = await buildLauncher(tmp);
  const hold = path.join(local, 'hold');
  const active = spawn(path.join(changed, '雪落无声.exe'), ['--hold'], {
    cwd: tmp, env, windowsHide: true, stdio: 'ignore'
  });
  const exited = once(active, 'exit');
  let revision;
  try {
    for (let i = 0; i < 100 && !fs.existsSync(hold); i++) await delay(30);
    assert.ok(fs.existsSync(hold));
    revision = launch(revisionExe);
    assert.ok(fs.existsSync(path.join(changed, '雪落无声.exe')), 'running game is protected');
    assert.equal(fs.readFileSync(path.join(changed, sample), 'utf8'), 'C');
  } finally {
    fs.rmSync(hold, { force: true });
    await exited;
  }
  assert.match(path.basename(revision), /^v0\.0\.1\.1-/);
  assert.equal(launch(revisionExe), revision);
  assert.ok(!fs.existsSync(changed), 'next boot retries a previously busy build');

  const copy = n => {
    const dir = revision.slice(0, -32) + n.toString(16).padStart(32, '0');
    fs.cpSync(revision, dir, { recursive: true });
    return dir;
  };
  const saves = path.join(tmp, 'xueluo-data');
  fs.mkdirSync(saves);
  const database = path.join(saves, 'xueluo.sqlite');
  fs.writeFileSync(database, 'progress');
  const linked = copy(1);
  fs.symlinkSync(saves, path.join(linked, 'resources', 'draft'), 'junction');
  const extra = copy(2);
  fs.writeFileSync(path.join(extra, '手动备份.json'), 'keep');
  const nested = copy(3);
  fs.copyFileSync(database, path.join(nested, 'xueluo.sqlite'));
  const forged = copy(4);
  fs.appendFileSync(path.join(forged, '.xueluo-files'), 'bad');
  const unrelated = path.join(cache, '其他目录');
  fs.cpSync(revision, unrelated, { recursive: true });
  const duplicate = copy(5);
  fs.unlinkSync(path.join(duplicate, '.xueluo-ready'));
  // The protected variants must not become the selected working cache.
  for (const dir of [linked, extra, nested, forged]) fs.unlinkSync(path.join(dir, '.xueluo-ready'));
  assert.equal(launch(revisionExe), revision);
  assert.ok(!fs.existsSync(duplicate));
  for (const dir of [linked, extra, nested, forged, unrelated]) {
    assert.equal(fs.readFileSync(path.join(dir, sample), 'utf8'), 'C');
  }
  assert.equal(fs.readFileSync(path.join(extra, '手动备份.json'), 'utf8'), 'keep');
  assert.equal(fs.readFileSync(path.join(nested, 'xueluo.sqlite'), 'utf8'), 'progress');
  assert.equal(fs.readFileSync(database, 'utf8'), 'progress');
  // Rolling back launches the previous executable from its own payload again.
  const rolledBack = launch(changedExe);
  assert.equal(fs.readFileSync(path.join(rolledBack, sample), 'utf8'), 'C');
  assert.ok(!fs.existsSync(revision));
});

test('portable launcher passes self path, replaces in-place, preserves backup, and rolls back on boot failure', {
  skip: process.platform !== 'win32'
}, async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'snow-selfupdate-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));

  const app = path.join(tmp, 'win-unpacked');
  const local = path.join(tmp, 'local');
  const roaming = path.join(tmp, 'roaming');
  const savesDir = path.join(roaming, 'xueluo-frontend', 'xueluo-data');
  fs.mkdirSync(path.join(app, 'resources/app'), { recursive: true });
  fs.mkdirSync(savesDir, { recursive: true });
  const saveFile = path.join(savesDir, 'xueluo.sqlite');
  fs.writeFileSync(saveFile, 'player-save-data');

  fs.writeFileSync(path.join(tmp, 'probe2.cs'), String.raw`
    using System;
    using System.IO;
    using System.IO.Pipes;
    class Probe2 {
      static void Main(string[] args) {
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        string ver = File.ReadAllText("ver.txt").Trim();
        File.WriteAllLines(Path.Combine(local, "boot-log.txt"), new [] {
          ver,
          Environment.GetEnvironmentVariable("XUELUO_PORTABLE_EXE") ?? ""
        });
        if (File.Exists("fail-boot.flag")) return;
        string pipeName = Environment.GetEnvironmentVariable("XUELUO_STARTUP_PIPE");
        if (!string.IsNullOrEmpty(pipeName)) {
          using (var pipe = new NamedPipeClientStream(".", pipeName))
            pipe.Connect(3000);
        }
      }
    }`);
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  execFileSync(csc, ['/nologo', '/target:winexe', '/out:win-unpacked/雪落无声.exe', 'probe2.cs'],
    { cwd: tmp, windowsHide: true });

  const buildVersion = async (ver, failBoot = false) => {
    fs.writeFileSync(path.join(app, 'resources/app/package.json'), JSON.stringify({ version: ver }));
    fs.writeFileSync(path.join(app, 'ver.txt'), ver);
    const flag = path.join(app, 'fail-boot.flag');
    if (failBoot) fs.writeFileSync(flag, '1');
    else fs.rmSync(flag, { force: true });
    return await buildLauncher(tmp);
  };

  const sha256Of = filePath => {
    const h = crypto.createHash('sha256');
    h.update(fs.readFileSync(filePath));
    return h.digest('hex');
  };

  const v1Built = await buildVersion('0.1.0');
  const userDir = path.join(tmp, 'UserFolder');
  fs.mkdirSync(userDir, { recursive: true });
  const targetExe = path.join(userDir, '雪落无声_绿色便携版.exe');
  fs.copyFileSync(v1Built, targetExe);
  const v1Hash = sha256Of(targetExe);

  const baseEnv = {
    SystemRoot: process.env.SystemRoot,
    TEMP: tmp,
    TMP: tmp,
    LOCALAPPDATA: local,
    APPDATA: roaming
  };

  // 1. Normal launch passes XUELUO_PORTABLE_EXE = targetExe
  execFileSync(targetExe, [], { cwd: userDir, timeout: 20000, windowsHide: true, env: baseEnv });
  const boot1 = fs.readFileSync(path.join(local, 'boot-log.txt'), 'utf8').trimEnd().split(/\r?\n/);
  assert.equal(boot1[0], '0.1.0');
  assert.equal(path.resolve(boot1[1]), path.resolve(targetExe));

  // 2. Happy-path self-update from v1 -> v2
  const v2Built = await buildVersion('0.1.1');
  const stagingV2 = path.join(local, 'Xueluo', 'Updates', 'staging-v2');
  fs.mkdirSync(stagingV2, { recursive: true });
  const stagedV2Exe = path.join(stagingV2, 'Xueluo-0.1.1-Windows-x64.exe');
  fs.copyFileSync(v2Built, stagedV2Exe);
  const v2Hash = sha256Of(stagedV2Exe);

  execFileSync(stagedV2Exe, ['--xueluo-apply-update'], {
    cwd: stagingV2,
    timeout: 30000,
    windowsHide: true,
    env: {
      ...baseEnv,
      XUELUO_UPDATE_MODE: 'apply',
      XUELUO_UPDATE_TARGET: targetExe,
      XUELUO_UPDATE_SHA256: v2Hash,
      XUELUO_UPDATE_SIZE: String(fs.statSync(stagedV2Exe).size),
      XUELUO_UPDATE_VERSION: '0.1.1'
    }
  });

  assert.equal(sha256Of(targetExe), v2Hash, 'targetExe replaced in-place with v2');
  const boot2 = fs.readFileSync(path.join(local, 'boot-log.txt'), 'utf8').trimEnd().split(/\r?\n/);
  assert.equal(boot2[0], '0.1.1');
  const backupDir = path.join(local, 'Xueluo', 'Updates', 'Backup');
  const backups = fs.readdirSync(backupDir).filter(f => f.endsWith('.exe'));
  assert.equal(backups.length, 1);
  assert.equal(sha256Of(path.join(backupDir, backups[0])), v1Hash, 'previous v1 backup preserved');
  assert.equal(fs.readFileSync(saveFile, 'utf8'), 'player-save-data', 'player saves untouched');

  // 3. Broken v3 update fails startup verification -> auto-rollback to v2 and relaunch v2
  const v3BrokenBuilt = await buildVersion('0.1.2', true);
  const stagingV3 = path.join(local, 'Xueluo', 'Updates', 'staging-v3');
  fs.mkdirSync(stagingV3, { recursive: true });
  const stagedV3Exe = path.join(stagingV3, 'Xueluo-0.1.2-Windows-x64.exe');
  fs.copyFileSync(v3BrokenBuilt, stagedV3Exe);
  const v3Hash = sha256Of(stagedV3Exe);

  let rollbackExitCode = 0;
  try {
    execFileSync(stagedV3Exe, ['--xueluo-apply-update'], {
      cwd: stagingV3,
      timeout: 30000,
      windowsHide: true,
      env: {
        ...baseEnv,
        XUELUO_UPDATE_MODE: 'apply',
        XUELUO_UPDATE_TARGET: targetExe,
        XUELUO_UPDATE_SHA256: v3Hash,
        XUELUO_UPDATE_SIZE: String(fs.statSync(stagedV3Exe).size),
        XUELUO_UPDATE_VERSION: '0.1.2'
      }
    });
  } catch (err) {
    rollbackExitCode = err.status ?? 1;
  }
  assert.equal(rollbackExitCode, 1, 'failed update exits non-zero after rolling back');
  assert.equal(sha256Of(targetExe), v2Hash, 'targetExe automatically rolled back to v2');
  // Wait briefly for the relaunched v2 launcher to finish writing boot-log.txt
  for (let i = 0; i < 60; i++) {
    const current = fs.readFileSync(path.join(local, 'boot-log.txt'), 'utf8').trimEnd().split(/\r?\n/);
    if (current[0] === '0.1.1') break;
    await delay(100);
  }
  const bootAfterRollback = fs.readFileSync(path.join(local, 'boot-log.txt'), 'utf8').trimEnd().split(/\r?\n/);
  assert.equal(bootAfterRollback[0], '0.1.1', 'rolled back v2 was relaunched cleanly');
  assert.equal(fs.readFileSync(saveFile, 'utf8'), 'player-save-data', 'player saves still untouched after rollback');
});
