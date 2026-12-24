// Opt-in smoke test. This starts a Windows GUI and needs the build toolchain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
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
    class Probe {
      static void Main(string[] args) {
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        File.WriteAllLines(Path.Combine(local, "started.txt"),
          new [] { Environment.CurrentDirectory, args[0], args[1] });
      }
    }`);
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  execFileSync(csc, ['/nologo', '/target:winexe', '/out:win-unpacked/雪落无声.exe', 'probe.cs'],
    { cwd: tmp, windowsHide: true });
  const args = ['路径 带空格\\', 'a"b'];
  const launch = exe => {
    fs.rmSync(receipt, { force: true });
    execFileSync(exe, args, {
      cwd: tmp, timeout: 20000, windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, TEMP: tmp, TMP: tmp, LOCALAPPDATA: local }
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
  assert.equal(fs.readFileSync(path.join(repaired, sample), 'utf8'), 'A');
  fs.unlinkSync(path.join(repaired, '.xueluo-ready'));
  const restored = launch(exe);
  assert.notEqual(restored, repaired);
  assert.notEqual(restored, first);
  fs.writeFileSync(path.join(app, sample), 'C');
  const changed = launch(await buildLauncher(tmp));
  assert.notEqual(changed, restored);
  assert.equal(fs.readFileSync(path.join(changed, sample), 'utf8'), 'C');
  fs.writeFileSync(path.join(app, 'resources/app/package.json'), '{"version":"0.0.1.1"}');
  const revision = launch(await buildLauncher(tmp));
  assert.match(path.basename(revision), /^v0\.0\.1\.1-/);
});
