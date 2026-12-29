import fs from 'node:fs';
import path from 'node:path';
import {delta,digest} from './update-delta.mjs';
import {validateUpdatePayload} from '../frontend/shared/updateProtocol.mjs';
import {signStable} from './update-sign.mjs';

export function prepareUpdates({artifacts,version,tag,notes,out,previous}, signer = signStable) {
  if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,100}$/.test(tag) ||
      !notes.trim() || notes.length > 4000) throw Error('无效版本、标签或更新公告');
  const assets = {};
  const files = [];
  fs.mkdirSync(out,{recursive:true});
  for (const item of artifacts) {
    const id = item.target === 'android-release' ? 'android' : item.target;
    if (!['win','android'].includes(id) || assets[id] || !item.cleanHash) throw Error('仅允许已核验纯净正式包');
    const file = 'Xueluo-' + version + (id === 'win' ? '-Windows-x64.exe' : '-Android.apk');
    const dest = path.join(out,file);
    fs.copyFileSync(item.path,dest,fs.constants.COPYFILE_EXCL);
    const size = fs.statSync(dest).size;
    const bytes = fs.readFileSync(dest);
    const sha256 = digest(bytes);
    if (!size || sha256 !== item.cleanHash) throw Error('构建文件已变动');
    assets[id] = {file,size,sha256};
    files.push(dest);
    if (id === 'win' && previous) {
      const base = fs.readFileSync(previous);
      const patch = delta(base,bytes);
      if (patch.length < size * 0.9) {
        const name = file.replace(/\.exe$/,'.xld');
        const patchPath = path.join(out,name);
        fs.writeFileSync(patchPath,patch,{flag:'wx'});
        assets.win.delta = {file:name,size:patch.length,sha256:digest(patch),baseSha256:digest(base)};
        files.push(patchPath);
      }
    }
  }
  if (!files.length) throw Error('缺少更新包');
  const manifest = path.join(out,'xueluo-update.json');
  const data = {schema:1,channel:'stable',version,tag,notes,assets};
  validateUpdatePayload(data);
  fs.writeFileSync(manifest,signer(data),{flag:'wx'});
  return [...files,manifest];
}
