import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, verify } from 'node:crypto';

const publicFile = new URL('../deploy/update-public.pem', import.meta.url);
function protect(bytes, action) {
  const command = `
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Security
    $b=[Convert]::FromBase64String([Console]::In.ReadToEnd())
    [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${action}($b,$null,'CurrentUser'))
  `;
  const result = execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',command],
    {input:bytes.toString('base64'), windowsHide:true});
  return Buffer.from(result.toString().trim(),'base64');
}

function keyPath() {
  return path.join(process.env.LOCALAPPDATA, 'XueluoRelease', 'stable.dpapi');
}

export function initialize() {
  const file = keyPath();
  if (fs.existsSync(publicFile) || fs.existsSync(file)) throw Error('已有更新密钥，禁止覆盖');
  const pair = generateKeyPairSync('rsa', {modulusLength:3072});
  const der = pair.privateKey.export({type:'pkcs8',format:'der'});
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, protect(der,'Protect'), {flag:'wx'});
  fs.writeFileSync(publicFile, pair.publicKey.export({type:'spki',format:'pem'}), {flag:'wx'});
}

export function envelope(data, key, pub) {
  const bytes = Buffer.from(JSON.stringify(data));
  const signature = sign('sha256', bytes, key);
  if (!verify('sha256',bytes,pub,signature)) throw Error('更新签名与客户端公钥不匹配');
  return JSON.stringify({payload:bytes.toString('base64'),signature:signature.toString('base64')});
}

export function signStable(data) {
  const key = protect(fs.readFileSync(keyPath()),'Unprotect');
  try {
    return envelope(data,{key,format:'der',type:'pkcs8'},fs.readFileSync(publicFile));
  } finally { key.fill(0); }
}
