import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {prepareUpdates} from './update-release.mjs';
import {envelope} from './update-sign.mjs';
import {digest} from './update-delta.mjs';
import {createDesktopUpdater} from '../frontend/server/desktopUpdater.mjs';

test('release generator to desktop updater, offline transport',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'snow-cross-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
  const previous=path.join(root,'old.exe');
  const next=path.join(root,'new.exe');
  if(process.env.SNOW_REAL_FIXTURE==='1'){
    for(const [file,v] of [[previous,'0.9.9.2'],[next,'0.9.9.3']]){
      const name='Xueluo-'+v+'-Windows-x64.exe';
      const dir='frontend/release/public-'+v+'-clean/';
      fs.copyFileSync(dir+name,file);
      assert.ok(fs.readFileSync(dir+'SHA256SUMS.txt','utf8').includes(digest(fs.readFileSync(file))+'  '+name));
    }
  } else {
    const shared=randomBytes(1024*1024);
    fs.writeFileSync(previous,Buffer.concat([Buffer.from('MZ'),shared]));
    fs.writeFileSync(next,Buffer.concat([Buffer.from('MZ2'),shared]));
  }
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const out=path.join(root,'release');
  const expected=digest(fs.readFileSync(next));
  prepareUpdates({artifacts:[{target:'win',path:next,cleanHash:expected}],version:'0.9.9.3',
    tag:'v0.9.9.3-v28.2',notes:'本地模拟',out,previous},data=>envelope(data,privateKey,publicKey));
  await t.test('private build uses clean full package when public delta base differs',async ()=>{
    const privateRoot=path.join(root,'private');
    fs.mkdirSync(privateRoot);
    const privateExe=path.join(privateRoot,'beta.exe');
    fs.writeFileSync(privateExe,'MZ-synthetic-beta');
    const requests=[];
    let preserved=0;
    const client=createDesktopUpdater({platform:'win32',isPackaged:true,currentVersion:'0.9.9+2',
      getBetaPresetMode:()=> 'preserve_on_update',
      preserveBetaPreset:async()=>{ preserved++; return {ok:true}; },localAppDataDir:privateRoot,portableExePath:privateExe,
      publicKeyPem:publicKey.export({format:'pem',type:'spki'}),
      fetchImpl:async url=>{
        const name=path.basename(new URL(url).pathname);
        requests.push(name);
        return new Response(fs.readFileSync(path.join(out,name)));
      }});
    const info=await client.checkForUpdates();
    assert.equal(info.available?.strategy,'full',JSON.stringify(info));
    assert.equal(preserved,0);
    const state=await client.downloadUpdate();
    assert.ok(preserved>0);
    assert.equal(state.status,'ready_to_apply',JSON.stringify(state));
    assert.deepEqual(requests,['xueluo-update.json','Xueluo-0.9.9.3-Windows-x64.exe']);
    assert.equal(fs.readFileSync(privateExe,'utf8'),'MZ-synthetic-beta');
  });
  const urls=[];
  const updater=createDesktopUpdater({platform:'win32',isPackaged:true,currentVersion:'0.9.9+2',
    localAppDataDir:root,portableExePath:previous,
    publicKeyPem:publicKey.export({format:'pem',type:'spki'}),
    fetchImpl:async url=>{
      const file=path.basename(new URL(url).pathname);
      urls.push(file);
      return new Response(fs.readFileSync(path.join(out,file)));
    }});
  const check=await updater.checkForUpdates();
  assert.equal(check.available?.strategy,'delta',JSON.stringify(check));
  const ready=await updater.downloadUpdate();
  assert.equal(ready.status,'ready_to_apply',JSON.stringify(ready));
  assert.deepEqual(urls,['xueluo-update.json','Xueluo-0.9.9.3-Windows-x64.xld']);
  const staging=path.join(root,'Xueluo','Updates');
  const result=fs.readdirSync(staging,{recursive:true}).find(f=>f.endsWith('.exe'));
  assert.equal(digest(fs.readFileSync(path.join(staging,result))),expected);
  t.diagnostic('download bytes '+check.available.downloadSize);
});
