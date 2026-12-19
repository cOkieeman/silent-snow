// Run from anywhere with Node. Reads the checked-out scripts, rules and public types only.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const read = file => readFileSync(resolve(here, file), 'utf8').replace(/^\uFEFF/, '');
const write = (file, value) => {
  const output = value.trimEnd() + '\n';
  if (process.argv.includes('--check')) assert(read(file).replace(/\r\n/g, '\n') === output.replace(/\r\n/g, '\n'), file + ' 需要重新生成');
  else writeFileSync(resolve(here, file), output);
};
const sources = new Map();
const source = path => {
  assert(/^(frontend\/(src|server|recall|electron|package\.json)|packages\/|哀鸿·雪落无声_v26\.5\/0[0134]|tests\/|docs\/|README\.md)/.test(path) && !path.includes('..'), path);
  if (!sources.has(path)) sources.set(path, readFileSync(resolve(root, path),'utf8'));
  return sources.get(path);
};
const fileRef = str => {
  const [,path,start,end] = /^(.+):(\d+)(?:-(\d+))?$/.exec(str) || [];
  assert(path, '引用应包含文件和行号 '+str);
  const n = source(path).trimEnd().split('\n').length;
  assert(+start >= 1 && +(end || start) >= +start && +(end || start) <= n, str + ' 末行 ' + n);
  return {path,start,end:end || start};
};
const groups = [
  ['总览','overview'],
  ['玩家与画面','entry','play','stage'],
  ['故事与人物','journey','banquet','people','end'],
  ['回合与记录','turn','dice','clock','save'],
  ['主持与记忆','host','context','memory']
];
const json = ['overview','client','story','engine','narration'].flatMap(f => JSON.parse(read('data/' + f + '.json')));
const chapters = groups.flatMap(([, ...ids]) => ids.map(id => json.find(c=>c.id === id)));
assert.equal(chapters.length,json.length);
assert.equal(new Set(chapters.map(c=>c.id)).size,json.length);
const nodes = new Map();
let citations = 0;
const roles = {玩家:'选择行动或回应',主持:'依据剧本和情境裁量',程序:'由客户端或引擎处理',协作:'主持提议，程序核对或由玩家落实',兼容:'旧资料、测试或兼容路径'};
for (const [ci,c] of chapters.entries()) {
  c.no = String(ci).padStart(2,'0');
  for (const [gi,g] of c.groups.entries()) for (const [ni,n] of g.nodes.entries()) {
    assert(!nodes.has(n.id) && /^[a-z][a-z0-9-]+$/.test(n.id) && roles[n.role] && n.text && n.title && n.refs.length, n.id);
    n.no = c.no + '.' + (gi+1) + '.' + (ni+1);
    n.refs.forEach(fileRef);
    citations += n.refs.length;
    nodes.set(n.id,n);
  }
}

// A row contains up to three peer choices. Parent digits refer to the preceding row.
// ~ links are explicit jumps, displayed in the diagram and carried into Mermaid.
const maps = [];
let map;
for (const raw of read('data/flows.txt').split(/\r?\n/)) {
  const row = raw.trim();
  if (!row) continue;
  if (row.startsWith('@')) {
    const [,chapter,id,title] = /^@(\w+) (\w+) (.+)$/.exec(row);
    assert(chapters.some(c => c.id===chapter) && !maps.some(m=>m.id===id), row);
    map = {chapter,id,title,rows:[],jumps:[]};
    maps.push(map);
  } else if (row.startsWith('>')) map.note = row.slice(1);
  else if (row.startsWith('~')) {
    const [,from,to,label] = /^~(\S+) (\S+) (.+)$/.exec(row);
    map.jumps.push({from,to,label});
  } else {
    const prev = map.rows.at(-1) || [];
    const items = row.split(/\s*\|\s*/).map(s => {
      const [,id,parents,title,sub] = /^([\w-]+)(?::([123]+))? ([^/]+)\/(.+)$/.exec(s) || [];
      assert(nodes.has(id), '未知节点 '+s);
      if(parents)assert(new Set(parents).size===parents.length && [...parents].every(i=>prev[+i-1]),'父节点编号无效 '+s);
      const from = (parents ? [...parents].map(i=>prev[+i-1]) : prev).map(n=>n.id);
      return {id,title,sub,from};
    });
    assert(items.length <= 3,row);
    map.rows.push(items);
  }
}
for (const m of maps) {
  const flat = m.rows.flat(), ids = new Set(flat.map(n=>n.id));
  assert.equal(ids.size,flat.length,m.id+' 节点不唯一');
  assert(m.note && m.rows.length>1);
  for(const {from,to} of m.jumps) assert(ids.has(from) && ids.has(to) && from !== to,m.id+' '+from+'→'+to);
}
for (const c of chapters) assert(maps.some(m=>m.chapter===c.id),c.id);
const chapterOrder = new Map(chapters.map((c,i)=>[c.id,i]));
maps.sort((a,b)=>chapterOrder.get(a.chapter)-chapterOrder.get(b.chapter));

const contractPath = 'packages/contracts/src/public.ts';
const contract = source(contractPath);
function values(key) {
  const line = contract.split('const '+key+'Schema = z.enum([')[1].split('])')[0];
  return [...line.matchAll(/"([^"]+)"/g)].map(m=>m[1]);
}
const commands = {
  confirm_intro:'entry-intro',skip_intro:'entry-new',select_specialty:'dice-setup',player_action:'turn-action',ooc_question:'turn-aside',
  confirm_decision_gm_roll:'dice-gm',choose_player_self_roll:'dice-self',submit_player_roll:'dice-lock',cancel_decision:'dice-cancel',
  stop_generation:'turn-stop',continue_narration:'turn-action',regenerate_latest:'turn-retry',adopt_candidate:'save-adopt',
  backtrack_to_turn:'save-fork',activate_branch:'save-switch',fast_forward:'turn-skip',edit_fact:'save-edit',revise_expression:'save-polish'
};
const methods = {
  listCampaigns:'entry-title',renameCampaign:'save-new',deleteCampaign:'save-delete',createCampaign:'entry-new',getPlayerState:'turn-view',
  getHistory:'save-history',getTurn:'save-preview',listBranches:'play-history',submitCommand:'turn-in',subscribeEvents:'turn-notify',
  recordCgExposure:'stage-receipt',saveReadingCursor:'save-cursor',exportSaveArchive:'save-export',importSaveArchive:'save-import',
  exportNovelMarkdown:'save-novel',getModelConfig:'entry-model',saveModelConfig:'entry-secret',testModelConnection:'entry-configure'
};
assert.deepEqual(Object.keys(commands),values('CommandType'));
assert.deepEqual(Object.keys(methods),[...contract.split('export interface GameRuntimePort {')[1].split('\n}')[0].matchAll(/^\s*(\w+)\(/gm)].map(m=>m[1]));
for (const id of [...Object.values(commands),...Object.values(methods)]) assert(nodes.has(id),id);
const enums = {'回合阶段':'TurnPhase','生成任务':'JobStatus','判定状态':'DecisionStatus','回应点':'ResponsePointType','可见性':'Visibility','本事':'Specialty','正文块类型':'StoryBlockKind','演出通道':'Channel','演出动作':'CueAction','返回错误':'ErrorCode'};
const states = Object.entries(enums).map(([label,key])=>[label,values(key)]);
const manual = '哀鸿·雪落无声_v26.5/00_开团与主持手册.md';
const rules = source('packages/engine/src/narrative/event-tracking.ts');
const whole = source(manual), lines = whole.split(/(?<=\n)/);
const ranges = source('packages/engine/src/narrative/manual-review.ts').split('const ranges = {')[1].split('} as const')[0];
const sections = [...ranges.matchAll(/^  (\w+): \[(\d+), (\d+)\],/gm)].map(([,key,a,b])=>{
  const name = rules.split('  '+key+': ["')[1].split('"')[0];
  return {key,name,a,b,size:lines.slice(+a-1,+b).join('').length};
});
assert.equal(sections.length,21);
for(const [i,s] of sections.entries())assert(+s.a>(i?+sections[i-1].b:0) && +s.b>=+s.a && +s.b<=lines.length,s.name);
assert.equal(whole.length,94233);
assert.equal(sections.reduce((sum,s)=>sum+s.size,0),29269);
assert.equal(source('哀鸿·雪落无声_v26.5/01_人物.md').length,49295);
assert.equal(JSON.parse(source('frontend/package.json')).version,'0.9.4');
assert(contract.includes('STORY_VERSION = "v26.5"'));
const stats = {nodes:nodes.size,groups:chapters.reduce((s,c)=>s+c.groups.length,0),citations,files:sources.size};
const data = {chapters,groups,maps,roles,methods,commands,states,sections,stats,manual,contractPath};
const page = read('viewer.html').replace('/*BOOK_DATA*/',()=>JSON.stringify(data).replaceAll('<','\\u003c'));
write('index.html',page);
const mdRef = ref => {
  const {path,start,end} = fileRef(ref);
  return '['+path.split('/').pop()+' L'+start+'–'+end+'](../../'+encodeURI(path)+'#L'+start+'-L'+end+')';
};
let tree = '# 《哀鸿·雪落无声》全游戏逻辑树\n\n'+
  'v26.5 剧本 · 0.9.4 工作区 · 2026 年 12 月 18 日 · **编剧与开发资料，含完整剧透**\n\n'+
  '[打开交互图](index.html)　[PDF 图册](雪落无声_v26.5_游戏逻辑图册.pdf)　[流程图源文](流程图.md)　[核对说明](维护说明.md)\n\n'+
  '本图按当前工作区归纳，包括尚未提交的动态上下文改动。'+chapters.length+' 章，'+stats.groups+' 组，'+nodes.size+' 个细项，'+maps.length+' 张图。树按问题归类，阅读顺序不代表通关顺序。每条链接指向仓库中的文件，行号对应此版本。\n\n'+
  Object.entries(roles).map(([k,v])=>'**'+k+'** '+v).join('　')+'。\n\n';
for (const [title,...ids] of groups) tree+='- **'+title+'**　'+ids.map(id=>'['+chapters.find(c=>c.id===id).title+'](#ch-'+id+')').join(' · ')+'\n';
tree+='\n[指令、接口、状态与手册分段](#lookup)\n';
for (const c of chapters) {
  tree+='\n<a id="ch-'+c.id+'"></a>\n\n## '+c.no+'　'+c.title+'\n\n'+c.intro+'\n\n'+maps.filter(m=>m.chapter===c.id).map(m=>'['+m.title+'](流程图.md#map-'+m.id+')').join('　')+'\n';
  for(const g of c.groups) {
    tree+='\n### '+g.title+'\n';
    for (const n of g.nodes) tree+='\n<a id="n-'+n.id+'"></a>\n\n- **'+n.no+'　'+n.title+'**　'+n.role+'\n  - '+n.text+'\n  - '+n.refs.map(mdRef).join(' · ')+'\n';
  }
}
tree+='\n<a id="lookup"></a>\n\n## 指令、接口、状态与手册分段\n\n公开类型以 '+mdRef(contractPath+':1-294')+' 为准。声明过的状态不一定在当前版本实际停留。按钮还受客户端条件限制。\n';
for(const [title,entries] of [['玩家命令',commands],['引擎接口',methods]]) {
  tree+='\n### '+title+'\n\n';
  for(const [name,id] of Object.entries(entries)) tree+='- '+name+' → ['+nodes.get(id).title+'](#n-'+id+')\n';
}
tree+='\n### 公开状态及枚举\n\n'+states.map(([key,list])=>'- **'+key+'**　'+list.join('、')).join('\n')+'\n\n### 可按条件卸载的手册原文\n\n其余手册原文与《01_人物》全文在常规正戏中保留。每个候选段落需满足各自的卸载条件。\n\n| 段落 | 原稿 | 字符 |\n| --- | --- | ---: |\n';
for(const s of sections) tree+='| '+s.name+' | '+mdRef(manual+':'+s.a+'-'+s.b)+' | '+s.size+' |\n';
write('README.md',tree);

let charts = '# 《哀鸿·雪落无声》流程图集\n\n[可直接打开的离线交互图](index.html)　[完整逻辑树](README.md)\n\n箭头表示条件满足后的可能去向。同层可以是不同选择，也可以是并行检查项。虚线表示重试、回环或跨步接续。节点下方列出分支说明。**含剧透。**\n\n';
for (const c of chapters) charts+='- '+c.title+'　'+maps.filter(m=>m.chapter===c.id).map(m=>'['+m.title+'](#map-'+m.id+')').join(' · ')+'\n';
for(const m of maps) {
  const all = m.rows.flat();
  const key = id=>'s'+(all.findIndex(n=>n.id===id)+1);
  charts+='\n<a id="map-'+m.id+'"></a>\n\n## '+m.title+'\n\n'+m.note+'\n\n~~~mermaid\nflowchart TD\n';
  for(const n of all) charts+='  '+key(n.id)+'["'+n.title+'<br/>'+nodes.get(n.id).role+' · '+n.sub+'"]\n';
  for(const n of all) for (const prev of n.from) charts+='  '+key(prev)+' --> '+key(n.id)+'\n';
  for(const j of m.jumps) charts+='  '+key(j.from)+' -. '+j.label+' .-> '+key(j.to)+'\n';
  charts+='~~~\n\n'+all.map(n=>'['+n.title+'](README.md#n-'+n.id+')').join(' · ')+'\n';
}
write('流程图.md',charts);
if(process.argv.includes('--check')){
  let links=0;
  for(const name of ['README.md','流程图.md','维护说明.md']){
    const md=read(name);
    for(const [,link] of md.matchAll(/\]\(([^)]+)\)/g)){
      const [file,fragment]=decodeURI(link).split('#');
      assert(existsSync(resolve(here,file||name)),link);
      if(fragment && !file.startsWith('../../')){
        if(file==='index.html'){
          const [kind,id,point]=fragment.split('/');
          if(kind==='tree')assert(['all','outline'].includes(id)||chapters.some(c=>c.id===id&&(!point||c.groups.some(g=>g.nodes.some(n=>n.id===point)))),link);
          else if(kind==='flow')assert(maps.some(m=>m.id===id&&(!point||m.rows.flat().some(n=>n.id===point))),link);
          else assert(kind==='index'&&['commands','ports','states','sections','diff'].includes(id),link);
        }else assert((file?read(file):md).includes('<a id="'+fragment+'"></a>'),link);
      }
      links++;
    }
  }
  assert.equal(charts.split('~~~mermaid\n').length-1,maps.length);
  console.log({links});
}
console.log({chapters:chapters.length,maps:maps.length,...stats,sections:sections.length,commands:Object.keys(commands).length,methods:Object.keys(methods).length});
