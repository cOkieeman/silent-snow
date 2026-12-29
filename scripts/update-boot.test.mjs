import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {buildLauncher} from '../frontend/scripts/windows/build-launcher.cjs';
import {digest} from './update-delta.mjs';

test('portable launcher swaps, verifies startup and restores on failure', {skip:process.platform!=='win32'}, async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'snow-boot-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:300}));
  const staging=path.join(root,'Xueluo','Updates');
  const app=path.join(root,'win-unpacked');
  const pkg=path.join(app,'resources','app');
  fs.mkdirSync(staging,{recursive:true});
  fs.mkdirSync(pkg,{recursive:true});
  const csc=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  fs.writeFileSync(path.join(root,'stub.cs'),`
    using System;
    using System.IO;
    using System.IO.Pipes;
    class Stub {
      static void Main() {
        if (Environment.GetEnvironmentVariable("FAIL_BOOT")=="1") {
          string marker=String.IsNullOrEmpty(Environment.GetEnvironmentVariable("XUELUO_STARTUP_PIPE"))?"recovered":"failed";
          File.WriteAllText(Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"),marker),"ok");
          return;
        }
        var name=Environment.GetEnvironmentVariable("XUELUO_STARTUP_PIPE");
        if(String.IsNullOrEmpty(name)) return;
        using(var client=new NamedPipeClientStream(".",name,PipeDirection.InOut)){
          client.Connect(3000);
          System.Threading.Thread.Sleep(1300);
        }
      }
    }`);
  execFileSync(csc,['/nologo','/target:winexe','/out:'+path.join(app,'雪落无声.exe'),'stub.cs'],{cwd:root});
  const update=path.join(staging,'new.exe');
  fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({version:'0.0.1.2'}));
  fs.renameSync(await buildLauncher(root),update);
  const bytes=fs.readFileSync(update);
  for(const fail of [true,false]){
    const target=path.join(root,fail?'回滚 测试.exe':'升级 测试.exe');
    fs.copyFileSync(path.join(app,'雪落无声.exe'),target);
    const old=fs.readFileSync(target);
    const result=spawnSync(update,['--xueluo-apply-update'],{cwd:staging,timeout:45000,windowsHide:true,
      env:{...process.env,LOCALAPPDATA:root,APPDATA:root,FAIL_BOOT:fail?'1':'0',
        XUELUO_UPDATE_MODE:'apply',XUELUO_UPDATE_TARGET:target,XUELUO_UPDATE_SHA256:digest(bytes),
        XUELUO_UPDATE_SIZE:String(bytes.length),XUELUO_UPDATE_VERSION:'0.0.1.2'}});
    assert.ifError(result.error);
    assert.equal(result.status,fail?1:0);
    assert.equal(digest(fs.readFileSync(target)),digest(fail?old:bytes));
    if(fail) {
      assert.ok(fs.existsSync(path.join(root,'failed')));
      assert.ok(fs.existsSync(path.join(root,'recovered')));
    }
    if(!fail) assert.equal(fs.readdirSync(path.join(staging,'Backup')).length,1);
  }
});
