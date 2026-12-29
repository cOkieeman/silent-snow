import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {digest} from './update-delta.mjs';
import {buildBridge} from './offline-patch/build.mjs';

test('offline builder rejects mixed channels before creating any artifact', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snow-channel-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const source = path.join(root, 'sample.apk');
  const target = path.join(root, 'sample-1.0.1.apk');
  const output = path.join(root, 'patch.exe');
  const old = Buffer.from('synthetic public fixture');
  const next = Buffer.from('synthetic fixture with runtime-preset.dat marker');
  fs.writeFileSync(source, old);
  fs.writeFileSync(target, next);
  const inputs = [{source, sha:digest(old), target, targetSha:digest(next), from:'1.0.0'}];
  for (const beta of [true, false]) {
    assert.throws(() => buildBridge({beta, inputs, version:'1.0.1', output}), /Mixed distribution/);
    assert.equal(fs.existsSync(output), false);
  }
});

test('offline bridge reconstructs both targets and preserves originals and conflicts',
  {skip: process.platform !== 'win32'}, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snow-patch-'));
    t.after(() => fs.rmSync(root, {recursive:true, force:true, maxRetries:5}));
    const output = path.join(root, 'patch.exe');
    const dir = path.join(root, '新文件 1');
    fs.mkdirSync(dir);
    const inputs = [];
    for (const ext of ['.exe', '.apk']) {
      const target = path.join(root, 'game-1.0.2' + ext);
      const next = Buffer.concat([Buffer.from(ext + ' new'), Buffer.alloc(512 * 1024, 123), Buffer.from('end')]);
      fs.writeFileSync(target, next);
      for (const from of ['1.0.0', '1.0.1']) {
        const source = path.join(root, from + ext);
        const old = Buffer.concat([Buffer.from(ext + from), next.subarray(8, -20)]);
        fs.writeFileSync(source, old);
        inputs.push({source, sha:digest(old), target, targetSha:digest(next), from});
      }
    }
    const info = buildBridge({beta:false, version:'1.0.2', inputs, output});
    assert.equal(info.count, 4);
    const apply = source => spawnSync(output, ['--apply',source,dir], {windowsHide:true,timeout:15000}).status;
    for (const input of inputs) {
      const out = path.join(dir, path.basename(input.target));
      assert.equal(apply(input.source), 0);
      assert.equal(digest(fs.readFileSync(out)), input.targetSha);
      assert.equal(digest(fs.readFileSync(input.source)), input.sha);
      assert.equal(apply(input.source), 0);
      fs.writeFileSync(out, 'keep');
      assert.equal(apply(input.source), 1);
      assert.equal(fs.readFileSync(out,'utf8'), 'keep');
      fs.unlinkSync(out);
      const bytes = fs.readFileSync(input.source);
      bytes[32] ^= 1;
      fs.writeFileSync(input.source, bytes);
      assert.equal(apply(input.source), 3);
      assert.deepEqual(fs.readdirSync(dir), []);
    }
  });
