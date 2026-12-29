import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Windows Electron safeStorage preserves beta routes across clean launches', {skip:process.platform!=='win32'}, t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'snow-dpapi-'));
  t.after(()=>fs.rmSync(temp,{force:true,recursive:true,maxRetries:10,retryDelay:300}));
  const frontend=fileURLToPath(new URL('../frontend/',import.meta.url));
  const exe=path.join(frontend,'node_modules/electron/dist/electron.exe');
  const server=new URL('../frontend/server/',import.meta.url).href;
  const script=path.join(temp,'probe.cjs');
  fs.writeFileSync(script,`
    const {app,safeStorage}=require('electron');
    const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
    app.setPath('userData',__dirname);
    app.disableHardwareAcceleration();
    app.whenReady().then(async()=>{
      const {createDesktopBetaPresetStore,PRESERVED_BETA_PRESET_FILENAME}=await import('${server}betaPresetStore.mjs');
      const {encodeBuiltinProfilesPayload}=await import('${server}builtinModelLoader.mjs');
      const dataDir=path.join(__dirname,'data');
      const store=createDesktopBetaPresetStore({frontendRoot:__dirname,dataDir,isPackaged:true,safeStorage});
      const bundle=path.join(__dirname,'dist-electron','runtime-preset.bin');
      const cache=path.join(dataDir,PRESERVED_BETA_PRESET_FILENAME);
      const key='synthetic-credential-for-local-test';
      const stage=process.argv.at(-1);
      if(stage==='bootstrap'){
        assert.equal(store.loadEffectiveProfiles().profiles.length,0);
        fs.mkdirSync(path.dirname(bundle));
        const encoded=JSON.stringify(encodeBuiltinProfilesPayload([{id:'beta',provider:'openai_compatible',base_url:'https://example.invalid/v1',model:'mock',api_key:key}]));
        fs.writeFileSync(bundle,encoded);
        assert.equal(store.loadEffectiveProfiles().source,'bundled');
        assert.equal(fs.existsSync(cache),false);
        assert.equal((await store.preserveForUpdate()).ok,true);
        assert.ok(!fs.readFileSync(cache).includes(key));
        assert.ok(!fs.readFileSync(cache).includes(encoded));
        fs.unlinkSync(bundle);
      }else{
        const loaded=store.loadEffectiveProfiles();
        assert.equal(loaded.source,'preserved');
        assert.equal(loaded.profiles[0].api_key,key);
        assert.equal((await store.preserveForUpdate()).ok,true);
        if(stage==='clear'){
          await store.clearPreserved();
          assert.equal(store.loadEffectiveProfiles().profiles.length,0);
        }
      }
      app.exit(0);
    }).catch(e=>{console.error(e);app.exit(1)});
  `);
  for(const stage of ['bootstrap','clean','clear']){
    const run=spawnSync(exe,['--user-data-dir='+temp,script,stage],{cwd:temp,encoding:'utf8',timeout:20000,windowsHide:true});
    assert.ifError(run.error);
    assert.equal(run.status,0,stage+': '+run.stderr);
  }
});
