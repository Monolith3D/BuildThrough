// The Builder credits the open-source code it runs on in ONE place: the About page, opened from the
// top-right button of the project root's header and nowhere else. The page is the Download page's
// layout with other cards in it, and it also names the Builder's version and the sequence revision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { at, must } from '../core/checked.js';
import { threePackageFile } from '../pipeline/three_package.ts';

const read=(path:string)=>readFileSync(new URL(path,import.meta.url),'utf8');
const shell=read('./shell.ts');
const about=await import('./about-surface.js');

// ── the page: Download's cards, the BOM's groups ──
test("the page: Download's cards, the BOM's groups", () => {
  const at=shell.indexOf('id="aboutPanel"');
  assert.ok(at>0,'the About panel is in the shell');
  const panel=shell.slice(at,shell.indexOf('</div>\n  </div>\n</div>',at));
  assert.match(panel,/id="aboutBody" class="builder-page-body"/);
  assert.match(panel,/<section class="delivsec" id="licSec">/);
  assert.match(panel,/<div class="delivcol delivcol-side">\s*<section class="delivsec" id="verSec">/);

  const groups=about.licenceGroupsHTML();
  assert.equal((groups.match(/<details class="bomcat">/g)||[]).length,about.LICENCE_GROUPS.length,'one BOM category per licence group');
  const entry=(name:string)=>{
    for(const g of about.LICENCE_GROUPS) for(const it of g.items) if(it.name.startsWith(name)) return it;
    assert.fail('the page names '+name);
  };
  assert.equal(entry('replicad-opencascadejs').licence,'LGPL-2.1');
  assert.equal(entry('replicad-opencascadejs').source,'https://github.com/sgenoud/replicad/tree/main/packages/replicad-opencascadejs');
  assert.equal(entry('Open CASCADE Technology').source,'https://github.com/Open-Cascade-SAS/OCCT');
  assert.equal(entry('three.js').text,'vendor/three/LICENSE.txt');
  assert.equal(entry('JSZip').text,'assets/vendor/jszip-3.10.1.LICENSE.txt');
  assert.equal(entry('node-qrcode').text,'assets/vendor/qrcode-1.5.4.LICENSE.txt');
  for(const g of about.LICENCE_GROUPS) for(const it of g.items){
    assert.ok(existsSync(threePackageFile(it.text)??new URL('../'+it.text,import.meta.url)),it.text+' exists and ships with the Builder');
    assert.match(about.licenceRowHTML(it),new RegExp('<td class="qty">'+it.licence.replace('.','\\.')+'</td>'),'the licence stands where a BOM row keeps its quantity');
  }
  assert.match(read('../assets/licences/LGPL-2.1.txt'),/^\s+GNU LESSER GENERAL PUBLIC LICENSE\n\s+Version 2\.1, February 1999/,'the LGPL-2.1 text, verbatim');
});

// ── the version card ──
test('the version card', async () => {
  const rows=about.versionRowsHTML({projectLabel:'Example Assembly', sequenceRevision:2666, builderVersion:{version:'2026.09.26', commit:'46d9db6'}});
  assert.match(rows,/<div class="pkgrow">Builder<span>2026\.09\.26 · 46d9db6<\/span><\/div>/);
  assert.match(rows,/<div class="pkgrow">Example Assembly assembly sequence<span>Revision 2666<\/span><\/div>/);
  // A compiled guide says the join graph revision it was written from: the number that orders guides.
  const compiled=about.versionRowsHTML({projectLabel:'Alpha Assembly', sequenceRevision:97, graphRevision:260, builderVersion:null});
  assert.match(compiled,/<div class="pkgrow">Alpha Assembly assembly sequence<span>Graph revision 260<\/span><\/div>/);
  assert.match(about.builderVersionText({version:'2026.09.26', commit:'46d9db6', local:true}),/\(local\)$/,'a dev machine never passes for a release');
  const stamped=await about.fetchBuilderVersion((async()=>({ok:true, json:async()=>({version:'2026.09.26', commit:'46d9db6'})})) as unknown as typeof fetch);
  assert.deepEqual(stamped,{version:'2026.09.26', commit:'46d9db6', local:false});
  assert.equal(await about.fetchBuilderVersion((async()=>({ok:false, status:404})) as unknown as typeof fetch),null,'no stamp file: an unstamped local build');
  // a read that failed says nothing about which build this is, so it never claims a local one
  assert.equal(await about.fetchBuilderVersion((async()=>({ok:false, status:503})) as unknown as typeof fetch),about.VERSION_UNAVAILABLE);
  assert.equal(await about.fetchBuilderVersion((async()=>{ throw new Error('offline'); })),about.VERSION_UNAVAILABLE);
  assert.equal(about.builderVersionText(about.VERSION_UNAVAILABLE),'Unavailable');
  assert.equal(about.builderVersionText(null),'Local build, unstamped');
});

test('referenced geometry retains its own source and licence beside project geometry',()=>{
  const credit={name:'Donor Frame',licence:'GPL-3.0',source:'https://github.com/example-org/donor-frame',text:'https://github.com/example-org/donor-frame/blob/main/LICENSE',what:'Reference geometry used to explain assembly.'};
  const groups=about.aboutGroups({label:'Example Assembly',repo:'example-org/example-assembly',repoLicense:'CC BY-NC-SA 4.0'},[credit]);
  assert.equal(must(groups.at(-1),'source credit group').name,'Narration geometry');
  assert.equal(about.licenceCount(groups),about.licenceCount(about.aboutGroups({label:'Example Assembly'}))+1);
  const row=about.licenceRowHTML(at(must(groups.at(-1),'source credit group').items,0));
  assert.match(row,/GPL-3.0/);assert.match(row,/example-org\/donor-frame/);assert.match(row,/main\/LICENSE/);
});

// ── the project root: the same About, with no project ──
// The About button sits in the shell the project root mounts too. There it opens the same About page
// in place, with the Builder's version and the licences and no project's sequence, and Escape or the
// All projects crumb puts the project list back.
class ClassList {
  set=new Set<string>();
  add(...names:string[]){ names.forEach(n=>this.set.add(n)); }
  remove(...names:string[]){ names.forEach(n=>this.set.delete(n)); }
  contains(name:string){ return this.set.has(name); }
  toggle(name:string, force?:boolean){ const on=force===undefined?!this.set.has(name):force; if(on) this.set.add(name); else this.set.delete(name); return on; }
}
class El {
  id=''; className=''; classList=new ClassList(); dataset:Record<string,string>={}; attrs:Record<string,string>={}; children:El[]=[];
  textContent=''; innerHTML=''; onclick:((event?:unknown)=>unknown)|null=null; onkeydown:((event?:unknown)=>unknown)|null=null;
  style={ props:new Map<string,string>(), setProperty(k:string,v:string){ this.props.set(k,v); }, getPropertyValue(k:string){ return this.props.get(k)||''; }, removeProperty(k:string){ this.props.delete(k); } };
  parts:Record<string,El>={};
  get childElementCount(){ return this.innerHTML ? 1 : 0; }
  querySelector(selector:string):El|null { return this.parts[selector]||null; }
  links:{html:string;els:El[]}={html:'',els:[]};
  querySelectorAll(selector:string):El[] {
    if(selector!=='.clink') return [];
    if(this.links.html!==this.innerHTML) this.links={html:this.innerHTML,els:[...this.innerHTML.matchAll(/class="clink" data-ci="(\d+)"/g)].map(match=>{ const a=new El(); a.dataset.ci=String(match[1]); return a; })};
    return this.links.els;
  }
  click(){ this.onclick?.({preventDefault(){}}); }
  focus(){ focusedId=this.id; }
  setAttribute(key:string, value:unknown){ this.attrs[key]=String(value); }
  hasAttribute(key:string){ return key in this.attrs; }
  addEventListener(){}
  replaceChildren(...children:El[]){ this.children=children; }
  appendChild(child:El){ this.children.push(child); return child; }
  remove(){}
}
let focusedId='';
const ids=new Map<string,El>();
const element=(id:string,parts:string[]=[])=>{ const el=new El(); el.id=id; parts.forEach(p=>{ el.parts[p]=new El(); }); ids.set(id,el); return el; };
['aboutHd','buildHd'].forEach(id=>element(id,['.k','.lead','.crumbs']));
['aboutOpen','buildTiles','aboutVersions','aboutLicences','aboutLicenceCount'].forEach(id=>element(id));
const body=new El();
const keydown:Array<(event:KeyboardEvent)=>void>=[];
const root=new El();
function installRootDocument(){
  globalThis.document=({
    body:Object.assign(body,{insertAdjacentHTML(){}, firstElementChild:null}),
    documentElement:root,
    title:'',
    activeElement:null,
    getElementById:(id:string)=>ids.get(id)||null,
    querySelector:()=>null,
    querySelectorAll:()=>[],
    createElement:()=>new El(),
    addEventListener:(type:string, fn:(event:KeyboardEvent)=>void)=>{ if(type==='keydown') keydown.push(fn); },
  }) as unknown as Document;
  globalThis.window=Object.assign(globalThis,{innerHeight:800, innerWidth:1200, screen:{width:1920, height:1080}, addEventListener(){}}) as unknown as Window & typeof globalThis;
  globalThis.getComputedStyle=(()=>({display:'none'})) as unknown as typeof getComputedStyle;
  globalThis.requestAnimationFrame=()=>0;
  globalThis.location=({href:'http://127.0.0.1/', search:'', pathname:'/', hash:''}) as unknown as Location;
  globalThis.history=({state:null, replaceState(){}, pushState(){}}) as unknown as History;
  globalThis.fetch=(async()=>({ok:true, status:200, json:async()=>({version:'2026.12.11', commit:'abc1234'})})) as unknown as typeof fetch;
}

test('without a project the version card names the Builder alone', ()=>{
  const rows=about.versionRowsHTML({projectLabel:'', sequenceRevision:null, builderVersion:{version:'2026.12.11', commit:'abc1234'}});
  assert.equal(rows,'<div class="pkgrow">Builder<span>2026.12.11 · abc1234</span></div>');
  assert.doesNotMatch(rows,/assembly sequence/);
});

test('the project root opens About in place and closes it again', async ()=>{
  installRootDocument();
  const { THEME }=await import('../core/theme.js');
  const { renderProjectPicker }=await import('./project-picker.js');
  renderProjectPicker([]);
  const press=(key:string)=>keydown.forEach(fn=>fn({key, preventDefault(){}, stopPropagation(){}} as unknown as KeyboardEvent));
  const open=async()=>{
    must(ids.get('aboutOpen'),'the About button').click();
    for(let i=0;i<6;i++) await Promise.resolve();
  };
  assert.equal(keydown.length,1,'the root listens for keys once');
  await open();
  assert.ok(body.classList.contains('about')&&!body.classList.contains('builder'),'About replaces the project list');
  assert.equal(document.title,'About | '+THEME.name);
  assert.equal(must(ids.get('aboutHd')?.parts['.k'],'kicker').textContent,'About');
  assert.match(must(ids.get('aboutVersions'),'versions').innerHTML,/^<div class="pkgrow">Builder<span>2026\.12\.11 · abc1234<\/span><\/div>$/,'the Builder version, once fetched, and no sequence row');
  assert.match(must(ids.get('aboutLicences'),'licences').innerHTML,/three\.js/,'the licences are listed');
  assert.doesNotMatch(must(ids.get('aboutLicences'),'licences').innerHTML,/Project geometry/,'no project geometry without a project');
  focusedId='';
  press('Escape');
  assert.ok(body.classList.contains('builder')&&!body.classList.contains('about'),'Escape returns to the project list');
  assert.equal(document.title,THEME.name);
  assert.equal(focusedId,'aboutOpen','focus goes back to the About button');

  await open();
  assert.ok(body.classList.contains('about'));
  const crumbs=must(ids.get('aboutHd')?.parts['.crumbs'],'crumbs');
  assert.match(crumbs.innerHTML,/All projects<\/a>.*About/);
  must(crumbs.querySelectorAll('.clink')[0],'the All projects crumb').click();
  assert.ok(body.classList.contains('builder')&&!body.classList.contains('about'),'the All projects crumb returns to the project list');
  assert.equal(document.title,THEME.name);
});
