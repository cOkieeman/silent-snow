import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,verify,randomBytes} from 'node:crypto';
import {prepareUpdates} from './update-release.mjs';
import {envelope} from './update-sign.mjs';
import {digest} from './update-delta.mjs';

const {publicKey,privateKey} = generateKeyPairSync('rsa',{modulusLength:2048});
const sign = data => envelope(data,privateKey,publicKey);
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'snow-release-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const previous = path.join(root,'old.exe');
  const file = path.join(root,'new.exe');
  const base = randomBytes(2**20);
  const next = Buffer.concat([Buffer.from('new'),base,Buffer.from('end')]);
  fs.writeFileSync(previous,base);
  fs.writeFileSync(file,next);
  const artifacts = [{target:'win',path:file,cleanHash:digest(next)}];
  return {out:path.join(root,'out'),previous,artifacts,tag:'v1.2.3.4-v28.2',version:'1.2.3.4',notes:'雪落\n修复'};
}

test('signed envelope, patch reconstruction and tamper detection',t=>{
  const input = fixture(t);
  const [exe,patch,manifest] = prepareUpdates(input,sign);
  const {payload,signature} = JSON.parse(fs.readFileSync(manifest));
  const bytes = Buffer.from(payload,'base64');
  const valid = () => verify('sha256',bytes,publicKey,Buffer.from(signature,'base64'));
  assert.ok(valid());
  const data = JSON.parse(bytes);
  assert.equal(data.notes,input.notes);
  bytes[0] ^= 1;
  assert.ok(!valid());
  const base = fs.readFileSync(input.previous);
  const d = fs.readFileSync(patch);
  assert.equal(digest(d),data.assets.win.delta.sha256);
  assert.equal(digest(base),data.assets.win.delta.baseSha256);
  assert.equal(d.toString('ascii',0,4),'XLD1');
  const chunks = [];
  for(let i=8;i<d.length;) {
    const offset=d.readUInt32LE(i), length=d.readUInt32LE(i+4);
    i+=8;
    if(offset===0xffffffff) {chunks.push(d.subarray(i,i+length)); i+=length;}
    else chunks.push(base.subarray(offset,offset+length));
  }
  const result=Buffer.concat(chunks);
  assert.equal(result.length,d.readUInt32LE(4));
  assert.deepEqual(result,fs.readFileSync(exe));
  assert.equal(digest(result),data.assets.win.sha256);
});
test('invalid tags, debug builds and unverified bytes cannot be signed',t=>{
  const input=fixture(t);
  assert.throws(()=>prepareUpdates({...input,tag:'../bad'},sign),/无效/);
  const item=input.artifacts[0];
  item.target='android-debug';
  assert.throws(()=>prepareUpdates(input,sign),/正式包/);
  item.target='win';
  item.cleanHash='bad';
  assert.throws(()=>prepareUpdates(input,sign),/变动/);
  assert.ok(!fs.existsSync(path.join(input.out,'xueluo-update.json')));
});
test('android-only stable release',t=>{
  const input=fixture(t);
  input.artifacts[0].target='android-release';
  const files=prepareUpdates(input,sign);
  assert.equal(files.length,2);
  assert.equal(path.basename(files[0]),'Xueluo-1.2.3.4-Android.apk');
});

test('private build is local only and cannot publish a signed feed', async ()=>{
  const {spawnSync}=await import('node:child_process');
  const cli=new URL('./local-release-upload.mjs',import.meta.url);
  const {fileURLToPath}=await import('node:url');
  const run=(...args)=>spawnSync(process.execPath,[fileURLToPath(cli),'--dry-run','--with-builtin',...args],{encoding:'utf8'});
  const local=run('--no-upload');
  assert.equal(local.status,0);
  assert.match(local.stdout,/local only/);
  const rejected=run();
  assert.notEqual(rejected.status,0);
  assert.match(rejected.stderr,/只允许 --no-upload/);
  const signed=run('--no-upload','--latest','--updates','not-read.txt');
  assert.notEqual(signed.status,0);
  assert.match(signed.stderr,/纯净正式包/);
});
