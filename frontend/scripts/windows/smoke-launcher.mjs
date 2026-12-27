// Opt-in smoke test. This starts a Windows GUI and needs the build toolchain.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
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
