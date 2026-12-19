// Optional offline browser regression. See 维护说明.md for dependency setup.
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';

const home = dirname(fileURLToPath(import.meta.url));
const file = pathToFileURL(resolve(home,'index.html')).href;
const {chromium} = await import(process.env.PLAYWRIGHT_CORE
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_CORE)).href : 'playwright-core');
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH, headless:true});
const errors = [];
const widths = [1440,1024,768,390,320];
const report = {widths};
const exportFiles = process.argv.includes('--export');
const pdfName = '雪落无声_v26.5_游戏逻辑图册.pdf';
try {
  const page = await browser.newPage({offline:true});
  page.setDefaultTimeout(4500);
  page.on('pageerror', e=>errors.push(String(e)));
  page.on('console', m=>{ if(m.type()==='error')errors.push(m.text()); });
  page.on('request', r=>{ if(!r.url().startsWith(file))errors.push(r.url()); });
  await page.goto(file);
  await page.waitForSelector('#workspace .graph');
  for(const width of widths) {
    await page.setViewportSize({width,height:900});
    const result = await page.evaluate(()=>{
      const issues=[];
      const check=(test,why)=>{ if(!test)issues.push(location.hash+' '+why); };
      const go=href=>{ history.replaceState(null,'',href);render(); };
      const widthOK=()=>{
        check(document.documentElement.scrollWidth<=innerWidth,'page overflow');
        for(const el of document.querySelectorAll('#workspace .stop, #workspace .point, .leaf, .tree-branch, .lookup .line, .top, #detail[open] .card')) {
          if(el.clientWidth) check(el.scrollWidth<=el.clientWidth+1,'overflow '+el.className+' '+el.textContent.slice(0,40));
        }
      };
      let boxes=0, arrows=0, jumps=0;
      for(const m of maps){
        go(url('flow',m.id));
        widthOK();
        const graph=document.querySelector('#workspace .graph');
        const items=m.rows.flat();
        check(graph.dataset.graph===m.id,'router');
        const rect=graph.getBoundingClientRect();
        const edges=[...graph.querySelectorAll('[data-edge]')];
        check(edges.length===items.reduce((sum,n)=>sum+n.from.length,0),'edge count');
        for(const line of edges){
          const [a,b]=line.dataset.edge.split(' ');
          const get=id=>graph.querySelector('[data-key="'+id+'"]').getBoundingClientRect();
          const start=line.getPointAtLength(0),end=line.getPointAtLength(line.getTotalLength());
          check(Math.abs(start.y+rect.top-get(a).bottom-1)<1&&Math.abs(end.y+rect.top-get(b).top+4)<1,'wire height '+a+' '+b);
          check(Math.abs(end.x+rect.x-get(b).x-get(b).width/2)<1,'wire alignment '+b);
        }
        check(graph.querySelectorAll('.jump').length===m.jumps.length,'jump count');
        check(graph.querySelectorAll('.point').length===items.length,'point count');
        for(const a of graph.querySelectorAll('a')){
          const [,key,target]=a.hash.split('/');
          check(key===m.id&&items.some(i=>i.id===target),'missing target '+a.hash);
        }
        for(const row of graph.querySelectorAll('.row')){
          let last=rect.left-1;
          for(const cell of row.children){
            const r=cell.getBoundingClientRect();
            check(r.left>=last&&r.right<=rect.right+1,'overlap');
            last=r.right;
          }
        }
        boxes+=items.length;arrows+=edges.length;jumps+=m.jumps.length;
      }
      go('#tree/outline');
      check(document.querySelectorAll('.atlas-tree .topics a').length===stats.groups,'group index');
      check(document.querySelectorAll('.atlas-tree .trunk').length===chapters.length,'chapter index');
      widthOK();
      for(const c of chapters){
        go(url('tree',c.id));
        check(document.querySelectorAll('#workspace .leaf').length===leaves.filter(n=>n.chapter===c.id).length,'missing leaf');
        document.querySelector('[data-fold="open"]').click();
        widthOK();
      }
      go('#tree/all');
      document.querySelector('[data-fold="open"]').click();
      check(document.querySelectorAll('#workspace .leaf[open]').length===stats.nodes,'open all');
      check(document.querySelectorAll('#workspace .sources a').length===stats.citations,'citations');
      widthOK();
      document.querySelector('[data-fold="close"]').click();
      check(!document.querySelector('#workspace details[open]'),'collapse');
      for(const [id,count] of Object.entries({commands:18,ports:18,states:states.length,sections:21,diff:edges.length})){
        go('#index/'+id);
        check(document.querySelectorAll(id==='diff'?'#workspace .leaf':'#workspace .line').length===count,'index count');
        widthOK();
      }
      go('#flow/loop');
      return {issues,boxes,arrows,jumps};
    });
    const {issues,...stats}=result;
    report.graphs=stats;
    assert.equal(issues.length,0,width+'px '+JSON.stringify(issues.slice(0,8)));
    const panel=width<=820?'#detail[open]':'#secondary';
    await page.locator('#workspace .point').first().click();
    await page.locator(panel+' [data-close]').waitFor();
    assert.ok(await page.locator(panel+' .sources a').count());
    await page.locator(panel+' .chip').first().click();
    await page.waitForSelector('#leaf-entry-new[open]');
    assert.equal(await page.locator('dialog[open]').count(),0);
    await page.locator('#flow-tab').click();
    await page.waitForSelector('[data-graph="start"]');
    if(width<=1060)await page.selectOption('#chapter-picker','#flow/loop');
    else await page.locator('#rail a[href="#flow/loop"]').click();
    await page.locator('#workspace .jump').first().click();
    await page.locator(panel+' [data-close]').click();
    assert.equal(await page.locator('.stop.active').count(),0);
    await page.click('#tree-tab');
    await page.click('.atlas-tree a[href="#tree/clock/g1"]');
    await page.waitForSelector('#group-clock-1[open]');
    await page.waitForSelector('#group-clock-1 .leaf');
    await page.click('#index-tab');
    await page.waitForSelector('#workspace .lookup');
    for(const word of ['春杏','春杏送信','D0','edit_fact','[?*(\\','<script>']){
      await page.fill('#query',word);
      const n=await page.locator('.results a').count();
      if(['春杏','春杏送信','D0','edit_fact'].includes(word))assert.ok(n>0,word);
      else assert.equal(n,0);
      if(word.startsWith('春杏'))assert.equal(await page.locator('#workspace a[href="#flow/event"]').count(),1);
    }
    await page.click('[data-clear]');
    await page.waitForSelector('#workspace .lookup');
    await page.fill('#query','edit_fact');
    await page.locator('.results a[href="#tree/save/save-edit"]').first().click();
    await page.waitForSelector('#leaf-save-edit[open]');
    assert.equal(await page.inputValue('#query'),'');
  }
  await page.setViewportSize({width:1440,height:950});
  await page.goto(file+'#flow/loop');
  await page.waitForSelector('#workspace [data-graph="loop"]');
  await page.emulateMedia({media:'print'});
  const bookStats=await page.evaluate(()=>{
    document.title='哀鸿 · 雪落无声  v26.5　游戏逻辑树与流程图';
    makeBook();
    const paper=$('print');
    const pages=[...paper.querySelectorAll('.paper')];
    const slack=pages.map(el=>{
      const end=el.querySelector('.foot');
      return Math.floor(end.getBoundingClientRect().top-end.previousElementSibling.getBoundingClientRect().bottom);
    });
    const bad=pages.filter((el,i)=>slack[i]<5||el.scrollWidth>el.clientWidth||
      [...el.querySelectorAll('.stop,.line,article,.citations,.pstate,.pindex')].some(item=>item.scrollWidth>item.clientWidth+1));
    const links=[...paper.querySelectorAll('a')];
    const broken=links.filter(a=>!paper.contains($(decodeURIComponent(a.hash.slice(1))))).map(a=>a.hash);
    const locations={};
    for(const [i,sheet] of pages.entries()) {
      for(const el of [sheet,...sheet.querySelectorAll('article')])locations[el.id]=i+1;
    }
    return {pages:pages.length,slack:Math.min(...slack),tree:paper.querySelectorAll('article').length,
      maps:paper.querySelectorAll('.graph').length,wires:paper.querySelectorAll('[data-edge]').length,
      overflow:bad.map(el=>el.id),links:links.length,broken,locations};
  });
  const {locations,...summary}=bookStats;
  report.print=summary;
  assert.deepEqual(summary.broken,[]);
  assert.deepEqual(summary.overflow,[]);
  assert.equal(summary.tree,281);
  assert.equal(summary.maps,34);
  assert.equal(summary.wires,report.graphs.arrows);
  assert.deepEqual(errors,[]);
  if(exportFiles){
    const pdf=await page.pdf({printBackground:true,preferCSSPageSize:true,outline:true,tagged:true});
    assert.deepEqual(errors,[]);
    writeFileSync(resolve(home,pdfName),pdf);
    if(process.env.ATLAS_PAGE_MAP)writeFileSync(process.env.ATLAS_PAGE_MAP,JSON.stringify(locations));
    // Render the same print layout at 2x, without suggesting the PNG itself is interactive.
    const pictures=await browser.newPage({offline:true,viewport:{width:950,height:1250},deviceScaleFactor:2});
    await pictures.goto(file);
    await pictures.emulateMedia({media:'print'});
    await pictures.evaluate(()=>{
      makeBook();
      document.querySelector('#outline .pnote').textContent='剧本 v26.5　·　客户端 0.9.4　｜　15 章，63 组，281 个细项。章号对应图册目录。';
      for(const hint of document.querySelectorAll('#print .legend > span:not(.role)'))hint.textContent='编号与页码对应图册中的细项';
      for(const foot of document.querySelectorAll('#print .foot > a'))foot.textContent='雪落无声';
      redrawPrint();
    });
    for (const [id,label] of [['outline','逻辑树总览'],['flow-loop','一局的主循环'],['flow-story','故事的主要分岔']]) {
      await pictures.locator('#'+id).screenshot({path:resolve(home,label+'.png')});
    }
    await pictures.close();
  }
  console.log(JSON.stringify(report));
} finally { await browser.close(); }
