// Guided Setup deployment gate: with the flag off (the default) a visitor arriving with a
// config code lands on the build with that configuration applied and no question UI exists;
// with the flag on the guided flow behaves as before. Run from the repo root:
//   node builder/guided-setup-gate.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { must } from '../core/checked.js';

const SEARCH='?view=builder';
globalThis.location=({search:SEARCH, pathname:'/builder.html', origin:'http://127.0.0.1:8787', href:'http://127.0.0.1:8787/builder.html'+SEARCH}) as unknown as Location;

// ── a deliberately small DOM: enough for tiles, surfaces and the guide host ──────────────────
class ClassList {
  // undefined is let in: a surface the harness has no class for adds and removes undefined, as before.
  set: Set<string|undefined>;
  constructor(){ this.set=new Set(); }
  add(...names:(string|undefined)[]){ names.forEach(n=>this.set.add(n)); }
  remove(...names:(string|undefined)[]){ names.forEach(n=>this.set.delete(n)); }
  contains(name:string){ return this.set.has(name); }
  toggle(name:string, force?:unknown){ const on=force===undefined?!this.set.has(name):!!force; if(on) this.set.add(name); else this.set.delete(name); return on; }
  clear(){ this.set.clear(); }
}
type Listener={type:string; fn:(event?:unknown)=>unknown};
class El {
  tagName: string; children: El[]; className: string; classList: ClassList; dataset: Record<string,string>;
  attrs: Record<string,string>; innerHTML: string; textContent: string; style: Record<string,string>; hidden: boolean;
  tabIndex: number; onclick: ((event?:unknown)=>unknown)|null; listeners: Listener[]; isConnected: boolean;
  constructor(tag:string){ this.tagName=String(tag).toUpperCase(); this.children=[]; this.className=''; this.classList=new ClassList(); this.dataset={}; this.attrs={}; this.innerHTML=''; this.textContent=''; this.style={}; this.hidden=false; this.tabIndex=-1; this.onclick=null; this.listeners=[]; this.isConnected=true; }
  appendChild(child:El){ this.children.push(child); return child; }
  append(...children:El[]){ children.forEach(c=>this.children.push(c)); }
  before(){}
  replaceChildren(...children:El[]){ this.children=[...children]; }
  setAttribute(key:string, value:unknown){ this.attrs[key]=String(value); }
  getAttribute(key:string){ return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null; }
  removeAttribute(key:string){ delete this.attrs[key]; }
  addEventListener(type:string, fn:Listener['fn']){ this.listeners.push({type, fn}); }
  removeEventListener(){}
  querySelector(_selector?:string): El|null { return null; }
  querySelectorAll(){ return []; }
  closest(){ return null; }
  focus(){}
  get content(){ return this; }
}
const body=new El('body');
globalThis.document=({
  body,
  documentElement:new El('html'),
  createElement:(tag:string)=>new El(tag),
  createDocumentFragment:()=>new El('#fragment'),
  getElementById:()=>null,
  querySelector:()=>null,
  querySelectorAll:()=>[],
  addEventListener(){},
  removeEventListener(){}
}) as unknown as Document;
globalThis.window=(globalThis) as unknown as Window & typeof globalThis;
globalThis.history=({state:null, replaceState(){}, pushState(){}, back(){}, go(){}}) as unknown as History;
globalThis.matchMedia=(()=>({matches:false, addEventListener(){}, removeEventListener(){}, addListener(){}, removeListener(){}})) as unknown as typeof globalThis.matchMedia;
globalThis.requestAnimationFrame=(fn)=>setImmediate(fn, performance.now()) as unknown as number;
globalThis.cancelAnimationFrame=(id)=>clearImmediate(id as unknown as NodeJS.Immediate);
const ls=new Map<string,string>();
globalThis.localStorage=({getItem:(k:string)=>ls.has(k)?ls.get(k):null, setItem:(k:string,v:unknown)=>ls.set(k,String(v)), removeItem:(k:string)=>ls.delete(k), clear(){ ls.clear(); }}) as unknown as Storage;
globalThis.fetch=(async ()=>({ok:false, status:404, json:async()=>({}), text:async()=>''})) as unknown as typeof globalThis.fetch;

const { setConfiguration }=await import('../core/state-configuration.js');
const { SURFACES_STATE, setSurfaces, supersedeRoute }=await import('../core/state-surfaces.js');
const { BUILDER_DOCS_STATE, setBuilderDocs }=await import('../core/state-builder-docs.js');
const { MATRIX_STATE, setMatrix }=await import('../core/state-matrix.js');
const { hasQuestionnaire }=await import('../core/questionnaire.js');
const { createReaderSurfaces }=await import('./reader-surfaces.js');

const SURFACE_CLASS: Partial<Record<string,string>>={builder:'builder', guide:'guide', config:'config', deliverables:'deliv', 'builder-preview':'preview'};
function harness(overrides: Partial<Parameters<typeof createReaderSurfaces>[0]>={}){
  const calls:string[]=[];
  const hosts: {buildTiles:El; guideQuestions:El; guideActions:El} & Record<string,El|undefined>={buildTiles:new El('div'), guideQuestions:new El('section'), guideActions:new El('div')};
  body.classList.clear();
  setSurfaces('builderOn', false); setSurfaces('guideOn', false); setSurfaces('configOn', false); setSurfaces('delivOn', false); setSurfaces('builderPreview', false); setSurfaces('_navTok', 0);
  const api=createReaderSurfaces({
    $:(id:string)=>(hosts[id]||null) as unknown as HTMLElement|null,
    enterSurface:(id)=>{ calls.push('enter:'+id); body.classList.add(SURFACE_CLASS[id]); },
    exitSurface:(id)=>{ calls.push('exit:'+id); body.classList.remove(SURFACE_CLASS[id]); },
    loadMatrix:()=>Promise.resolve(MATRIX_STATE.MAT),
    setBuild:()=>{},
    syncBuildUrl:()=>{},
    setDocTitle:()=>{},
    getThumbs:()=>({}),
    historyEnabled:false,
    ...overrides
  });
  return {api, calls, hosts};
}

// The guide entry waits for the matrix. A navigation in between owns the surfaces, so the deferred
// entry stands down on its route lease (Phase 10, route/surfaces). Without one it enters as before.
test('a guide entry superseded while the matrix loads enters nothing', async ()=>{
  const savedMatrix=MATRIX_STATE.MAT, savedForm=BUILDER_DOCS_STATE.FORM;
  const syntheticForm=JSON.parse(readFileSync(new URL('../tests/fixtures/synthetic-setup-form.json', import.meta.url), 'utf8')) as import('../core/form.js').FormDocument;
  const syntheticMatrix={version:1, axes:[{id:'family', label:'Frame', values:[{code:'FL', label:'Flying', default:true}, {code:'FI', label:'Fixed'}]}], rows:[], sections:[]};
  setBuilderDocs('FORM', syntheticForm);
  assert.equal(hasQuestionnaire(), true);
  try{
    for(const navigate of [true, false]){
      let resolveMatrix:((value:unknown)=>void)|undefined;
      const h=harness({guidedSetupEnabled:()=>true, loadMatrix:()=>new Promise(resolve=>{ resolveMatrix=resolve; })});
      setConfiguration('configured', false);
      h.api.enterBuilder();
      setMatrix('MAT', null);
      h.api.enterGuide();
      if(navigate) supersedeRoute();
      setMatrix('MAT', syntheticMatrix);
      must(resolveMatrix,'the matrix wait')(syntheticMatrix);
      for(let i=0;i<6;i++) await Promise.resolve();
      assert.equal(SURFACES_STATE.guideOn, !navigate, navigate?'a superseded entry sets no flag':'an entry nobody superseded opens the guide');
      assert.equal(h.calls.includes('enter:guide'), !navigate);
      if(!navigate){ assert.notEqual(h.hosts.guideQuestions.innerHTML, ''); h.api.applyView('builder'); }
    }
  }finally{
    setMatrix('MAT', savedMatrix);
    setBuilderDocs('FORM', savedForm);
  }
});

test('zero-axis projects skip empty Configure and Download gates and keep Configure copy project-neutral', async ()=>{
  const { setProject, PROJECT_STATE }=await import('../core/state-project.js');
  const { GUIDE_STATE }=await import('../core/state-guide.js');
  const { guideOf, openTestGuide }=await import('../core/guide.support.ts');
  const { setModel, MODEL_STATE }=await import('../core/state-model.js');
  const { datasetRow }=await import('../core/state-doubles.support.ts');
  const { CONFIGURE_START_NOTE }=await import('./reader-stages.js');
  assert.ok(!/printer/i.test(CONFIGURE_START_NOTE), 'default Configure note is project-neutral');

  const saved={mat:MATRIX_STATE.MAT, ds:PROJECT_STATE.DS, projKey:PROJECT_STATE.projKey, dsKey:PROJECT_STATE.dsKey, guide:GUIDE_STATE.GUIDE, build:MODEL_STATE.BUILD, registry:MODEL_STATE.registry, manifest:MODEL_STATE.MANIFEST, deliv:BUILDER_DOCS_STATE._deliv, copy:BUILDER_DOCS_STATE.BUILDER_COPY};
  const guide=guideOf([{stage:'Frame',id:'s1',title:'Mount bracket',shows:['occ|a']}]);
  const build:typeof MODEL_STATE.BUILD={rows:['r1'],out:new Set(),config:{}};
  const findByClass=(root:El, cls:string):El[]=>{
    const out:El[]=[];
    const visit=(node:El)=>{ if(node.className.split(/\s+/).includes(cls)) out.push(node); node.children.forEach(visit); };
    visit(root);
    return out;
  };
  try{
    setProject('projKey','single'); setProject('dsKey','single');
    setProject('DS', datasetRow({project:'single',seq:'single',matrix:'variants/projects/single/decision_matrix.json',derived:{bom:false,provenance:false}}));
    setModel('registry', new Map([['occ|a', {members:new Set([0]),meshes:[]}]]) as unknown as typeof MODEL_STATE.registry);
    setModel('MANIFEST', {assembly:{parts:[{occId:'a',name:'Bracket',componentId:'cmp_a',geomId:'geo_a'}]}});
    openTestGuide(guide); setModel('BUILD', build); setBuilderDocs('_deliv', null);
    setMatrix('MAT', {version:1,axes:[],rows:[{id:'r1',name:'Bracket',section:'Frame',cells:{},occurrences:['occ|a']}],sections:[]});
    setConfiguration('configured', true); setConfiguration('treeCfg', {});

    const h=harness({deliverablesEnabled:()=>true});
    h.api.enterBuilder();
    assert.equal(findByClass(h.hosts.buildTiles,'cfgtile').length, 0, 'zero-axis project renders no empty Configure tile');
    assert.equal(findByClass(h.hosts.buildTiles,'delivtile').length, 0, 'zero-file project renders no empty Download tile');
    const stages=findByClass(h.hosts.buildTiles,'stagetile');
    assert.equal(stages.length, 1, 'stage tile renders directly');
    assert.equal(stages[0]?.className.split(/\s+/).includes('seqlocked'), false, 'Stage 1 is not locked behind an empty Download gate');
    assert.equal(stages[0]?.className.split(/\s+/).includes('ready'), true, 'Stage 1 is immediately ready');

    setBuilderDocs('_deliv', {bom:{schemaVersion:2,data:[{name:'Bracket',category:'Parts',quantity:1,componentId:'cmp_a',geomId:'geo_a',url:'files/bracket.stl'}],occurrences:{a:{item:'cmp_a'}},rules:{version:1,ignoreComponents:[],aliases:{}}},preflight:{}});
    h.api.buildBuildTiles();
    assert.equal(findByClass(h.hosts.buildTiles,'delivtile').length, 1, 'zero-axis project with files still renders Download');
    assert.equal(findByClass(h.hosts.buildTiles,'stagetile')[0]?.className.split(/\s+/).includes('seqlocked'), true, 'Stage 1 waits for real Download files');

    setProject('DS', datasetRow({project:'single',seq:'single',matrix:'variants/projects/single/decision_matrix.json',derived:{bom:true,provenance:false}}));
    setBuilderDocs('_deliv', null);
    h.api.buildBuildTiles();
    assert.equal(findByClass(h.hosts.buildTiles,'delivtile').length, 1, 'pending BOM keeps Download tile visible');
    assert.equal(findByClass(h.hosts.buildTiles,'stagetile')[0]?.className.split(/\s+/).includes('seqlocked'), true, 'Stage 1 stays locked while BOM is loading');

    setProject('DS', datasetRow({project:'single',seq:'single',generated:'frame',matrix:'variants/projects/single/decision_matrix.json',derived:{bom:false,provenance:false}}));
    openTestGuide(guideOf([]));
    h.api.buildBuildTiles();
    assert.equal(findByClass(h.hosts.buildTiles,'soontile').length, 1, 'unwritten zero-axis generated project still renders the coming-soon tile');
    openTestGuide(guide);

    setMatrix('MAT', {version:1,axes:[{id:'finish',label:'Finish',values:[{code:'S',label:'Small',default:true},{code:'L',label:'Large'}]}],rows:[],sections:[]});
    setConfiguration('configured', false);
    setBuilderDocs('BUILDER_COPY', {version:1,_rev:1,records:{'builder.tile.configure':{note:'Choose the size for your enclosure'}}});
    h.api.buildBuildTiles();
    const cfgTile=findByClass(h.hosts.buildTiles,'cfgtile')[0];
    assert.ok(cfgTile&&cfgTile.innerHTML.includes('Choose the size for your enclosure'), 'Configure tile note routes through copyText');
  }finally{
    setMatrix('MAT', saved.mat); setProject('DS', saved.ds); setProject('projKey', saved.projKey); setProject('dsKey', saved.dsKey);
    openTestGuide(saved.guide); setModel('BUILD', saved.build); setModel('registry', saved.registry); setModel('MANIFEST', saved.manifest); setBuilderDocs('_deliv', saved.deliv); setBuilderDocs('BUILDER_COPY', saved.copy);
  }
});

test('Download stays a locked tile when deliverables are off and a withheld path keeps the retry tile', async ()=>{
  const { setProject, PROJECT_STATE }=await import('../core/state-project.js');
  const { GUIDE_STATE }=await import('../core/state-guide.js');
  const { guideOf, openTestGuide }=await import('../core/guide.support.ts');
  const { setModel, MODEL_STATE }=await import('../core/state-model.js');
  const { setSettings, SETTINGS_STATE }=await import('../core/state-settings.js');
  const { datasetRow }=await import('../core/state-doubles.support.ts');
  const { LOCKED_LABEL }=await import('../core/deploy-flags.js');
  const { CONFIGURATION_STATE }=await import('../core/state-configuration.js');
  const { buildSpecFromMatrix }=await import('../core/build-resolve.js');

  const saved={mat:MATRIX_STATE.MAT, ds:PROJECT_STATE.DS, projKey:PROJECT_STATE.projKey, dsKey:PROJECT_STATE.dsKey, guide:GUIDE_STATE.GUIDE, build:MODEL_STATE.BUILD, registry:MODEL_STATE.registry, manifest:MODEL_STATE.MANIFEST, deliv:BUILDER_DOCS_STATE._deliv, settings:SETTINGS_STATE.BUILDER_SETTINGS, configured:CONFIGURATION_STATE.configured, treeCfg:CONFIGURATION_STATE.treeCfg, flags:globalThis.MONOLITH_DEPLOY_FLAGS, getById:document.getElementById.bind(document)};
  const guide=guideOf([{stage:'Frame',id:'s1',title:'Mount bracket',shows:['occ|a']}]);
  const build:typeof MODEL_STATE.BUILD={rows:['r1'],out:new Set(),config:{}};
  const sizedMatrix={version:1,axes:[{id:'size',label:'Size',values:[{code:'S',label:'Small',default:true},{code:'L',label:'Large'}]}],rows:[{id:'r1',name:'Bracket',section:'Frame',cells:{},occurrences:['occ|a']}],sections:[]};
  const findByClass=(root:El, cls:string):El[]=>{
    const out:El[]=[];
    const visit=(node:El)=>{ if(node.className.split(/\s+/).includes(cls)) out.push(node); node.children.forEach(visit); };
    visit(root);
    return out;
  };
  const lead=new El('p');
  const buildHd=new El('div');
  buildHd.querySelector=(selector?:string)=>selector==='.lead' ? lead : null;
  try{
    document.getElementById=((id:string)=>id==='buildHd' ? buildHd : null) as unknown as typeof document.getElementById;
    setProject('projKey','sized'); setProject('dsKey','sized');
    setProject('DS', datasetRow({project:'sized',seq:'sized',matrix:'variants/projects/sized/decision_matrix.json',derived:{bom:false,provenance:false}}));
    setModel('registry', new Map([['occ|a', {members:new Set([0]),meshes:[]}]]) as unknown as typeof MODEL_STATE.registry);
    setModel('MANIFEST', {assembly:{parts:[{occId:'a',name:'Bracket',componentId:'cmp_a',geomId:'geo_a'}]}});
    openTestGuide(guide); setModel('BUILD', build); setBuilderDocs('_deliv', null);
    setMatrix('MAT', sizedMatrix);
    setConfiguration('configured', true); setConfiguration('treeCfg', {size:'S'});

    globalThis.MONOLITH_DEPLOY_FLAGS={deliverables:false};
    const h=harness();
    h.api.enterBuilder();
    const locked=findByClass(h.hosts.buildTiles,'delivtile');
    assert.equal(locked.length, 1, 'a configurable build keeps its Download tile while deliverables are off');
    assert.equal(locked[0]?.classList.contains('locked'), true, 'the Download tile renders locked');
    assert.equal(locked[0]?.getAttribute('aria-disabled'), 'true');
    assert.equal(locked[0]?.onclick, null, 'a locked Download tile opens nothing');
    assert.ok(locked[0]?.innerHTML.includes(LOCKED_LABEL), 'the locked Download tile names its locked state');
    assert.equal(findByClass(h.hosts.buildTiles,'stagetile')[0]?.className.split(/\s+/).includes('seqlocked'), false, 'Stage 1 does not wait for a locked Download');

    setProject('DS', datasetRow({project:'sized',seq:'sized',matrix:'variants/projects/sized/decision_matrix.json',derived:{bom:false,provenance:false}}));
    setMatrix('MAT', {version:1,axes:[],rows:[{id:'r1',name:'Bracket',section:'Frame',cells:{},occurrences:['occ|a']}],sections:[]});
    setConfiguration('treeCfg', {});
    h.api.buildBuildTiles();
    assert.equal(findByClass(h.hosts.buildTiles,'delivtile').length, 0, 'a zero-axis zero-file project renders no locked Download tile');
    globalThis.MONOLITH_DEPLOY_FLAGS=saved.flags;

    setMatrix('MAT', sizedMatrix);
    setConfiguration('treeCfg', {size:'S'});
    setSettings('BUILDER_SETTINGS', {...saved.settings, withheldSurfacePaths:{sized:{'builder.stage-preview':{size:['S']}}}});
    setProject('DS', datasetRow({project:'sized',seq:'sized',matrix:'variants/projects/sized/decision_matrix.json',derived:{bom:true,provenance:false},derivedPaths:{bom:'sized/bom.json'}}));
    setBuilderDocs('_deliv', {sourceFailed:true, failures:{}});
    for(const offered of [true, false]){
      lead.textContent='';
      const w=harness({deliverablesEnabled:()=>offered});
      w.api.enterBuilder();
      assert.equal(findByClass(w.hosts.buildTiles,'soontile').length, 1, 'the withheld path renders its locked guide tile');
      assert.equal(findByClass(w.hosts.buildTiles,'delivtile').length, offered ? 1 : 0, offered ? 'a failed Download keeps its retry tile on a withheld path' : 'no Download tile while deliverables are off');
      assert.equal(/Download/.test(lead.textContent), offered, offered ? 'withheld copy points at Download' : 'withheld copy without Download names no Download');
    }

    setSettings('BUILDER_SETTINGS', saved.settings);
    openTestGuide(guideOf([]));
    setProject('DS', datasetRow({project:'sized',seq:'sized',matrix:'variants/projects/sized/decision_matrix.json',derived:{bom:true,provenance:false}}));
    setBuilderDocs('_deliv', {bom:{schemaVersion:2, data:[{name:'Bracket', category:'Parts', quantity:1, componentId:'cmp_a', geomId:'geo_a', url:'files/bracket.stl'}], occurrences:{a:{item:'cmp_a'}}, rules:{version:1, ignoreComponents:[], aliases:{}}}, preflight:{}});
    for(const parts of [{occurrences:['occ|a']}, {vkey:'frames'}]) for(const offered of [true, false]){
      setMatrix('MAT', {...sizedMatrix, rows:[{id:'r1',name:'Frame',section:'Frame',cells:{},...parts}]});
      setModel('BUILD', buildSpecFromMatrix({size:'S'}));
      lead.textContent='';
      const u=harness({deliverablesEnabled:()=>offered});
      u.api.enterBuilder();
      assert.equal(findByClass(u.hosts.buildTiles,'soontile').length, 1, 'an unwritten guide renders its coming-soon tile');
      assert.equal(findByClass(u.hosts.buildTiles,'delivtile').length, offered ? 1 : 0, offered ? 'an unwritten guide still renders Download when BOM or files exist, also of a project whose parts are generated' : 'no Download tile on an unwritten guide while deliverables are off');
      assert.equal(/Download/.test(lead.textContent), offered, offered ? 'unwritten guide with Download points at Download' : 'unwritten guide without Download names no Download');
    }

    setMatrix('MAT', {version:1, axes:[], rows:[{id:'r1', name:'Bracket', section:'Frame', cells:{}, occurrences:['occ|a']}], sections:[]});
    setConfiguration('treeCfg', {});
    const zeroUnwritten=harness({deliverablesEnabled:()=>true});
    zeroUnwritten.api.enterBuilder();
    assert.equal(findByClass(zeroUnwritten.hosts.buildTiles,'delivtile').length, 1, 'a zero-axis project with no guide still renders Download when it has files');
    assert.equal(findByClass(zeroUnwritten.hosts.buildTiles,'soontile').length, 1, 'a zero-axis project with no guide keeps its coming-soon tile');
  }finally{
    document.getElementById=saved.getById;
    globalThis.MONOLITH_DEPLOY_FLAGS=saved.flags;
    setMatrix('MAT', saved.mat); setProject('DS', saved.ds); setProject('projKey', saved.projKey); setProject('dsKey', saved.dsKey);
    openTestGuide(saved.guide); setModel('BUILD', saved.build); setModel('registry', saved.registry); setModel('MANIFEST', saved.manifest); setBuilderDocs('_deliv', saved.deliv);
    setSettings('BUILDER_SETTINGS', saved.settings); setConfiguration('configured', saved.configured); setConfiguration('treeCfg', saved.treeCfg);
  }
});

test('a parts list that did not load is asked for again when the page opens again, and only then', async ()=>{
  const { setProject, PROJECT_STATE }=await import('../core/state-project.js');
  const { GUIDE_STATE }=await import('../core/state-guide.js');
  const { guideOf, openTestGuide }=await import('../core/guide.support.ts');
  const { setModel, MODEL_STATE }=await import('../core/state-model.js');
  const { datasetRow }=await import('../core/state-doubles.support.ts');
  const saved={mat:MATRIX_STATE.MAT, ds:PROJECT_STATE.DS, projKey:PROJECT_STATE.projKey, dsKey:PROJECT_STATE.dsKey, guide:GUIDE_STATE.GUIDE, build:MODEL_STATE.BUILD, registry:MODEL_STATE.registry, deliv:BUILDER_DOCS_STATE._deliv, fetch:globalThis.fetch};
  let lost=true, asked=0;
  const settle=async()=>{ for(let i=0;i<6;i++) await new Promise(resolve=>setImmediate(resolve)); };
  const download=(root:El):string=>root.children.map(node=>(node.className.split(/\s+/).includes('delivtile') ? node.innerHTML : '')+download(node)).join('');
  try{
    globalThis.fetch=(async()=>{ asked++; return lost ? {ok:false, status:503} : {ok:true, status:200, json:async()=>[{name:'Bracket', category:'Parts', quantity:1}]}; }) as unknown as typeof globalThis.fetch;
    setProject('projKey','lost'); setProject('dsKey','lost');
    setProject('DS', datasetRow({project:'lost',seq:'lost',matrix:'variants/projects/lost/decision_matrix.json',derived:{bom:true,provenance:false},derivedPaths:{bom:'lost/bom.json'}}));
    setModel('registry', new Map([['occ|a', {members:new Set([0]),meshes:[]}]]) as unknown as typeof MODEL_STATE.registry);
    setModel('BUILD', {rows:[], out:new Set<string>(), config:{}});
    openTestGuide(guideOf([{stage:'Frame',id:'s1',title:'Mount bracket',shows:['occ|a']}]));
    setMatrix('MAT', {version:1, axes:[], rows:[], sections:[]});
    setConfiguration('configured', true); setConfiguration('treeCfg', {});
    setBuilderDocs('_deliv', null);
    const h=harness({deliverablesEnabled:()=>true});
    h.api.enterBuilder(); await settle();
    assert.match(download(h.hosts.buildTiles), /did not load/);
    h.api.buildBuildTiles(); await settle();
    assert.equal(asked, 1, 'drawing the page again asks for nothing');
    h.api.exitBuilder(); h.api.enterBuilder(); await settle();
    assert.deepEqual([asked, /did not load/.test(download(h.hosts.buildTiles))], [2, true], 'a list that is really missing still says so');
    lost=false;
    h.api.exitBuilder(); h.api.enterBuilder(); await settle();
    assert.deepEqual([asked, /did not load/.test(download(h.hosts.buildTiles))], [3, false], 'the list is there without a visit to Download');
  }finally{
    globalThis.fetch=saved.fetch;
    setMatrix('MAT', saved.mat); setProject('DS', saved.ds); setProject('projKey', saved.projKey); setProject('dsKey', saved.dsKey);
    openTestGuide(saved.guide); setModel('BUILD', saved.build); setModel('registry', saved.registry); setBuilderDocs('_deliv', saved.deliv);
  }
});

test('a stage tile counts only the bill of materials parts its own stage adds', async ()=>{
  const { setProject, PROJECT_STATE }=await import('../core/state-project.js');
  const { GUIDE_STATE }=await import('../core/state-guide.js');
  const { guideOf, openTestGuide }=await import('../core/guide.support.ts');
  const { setModel, MODEL_STATE }=await import('../core/state-model.js');
  const { datasetRow }=await import('../core/state-doubles.support.ts');
  const saved={mat:MATRIX_STATE.MAT, ds:PROJECT_STATE.DS, projKey:PROJECT_STATE.projKey, dsKey:PROJECT_STATE.dsKey, guide:GUIDE_STATE.GUIDE, build:MODEL_STATE.BUILD, registry:MODEL_STATE.registry, deliv:BUILDER_DOCS_STATE._deliv};
  const guide=guideOf([
    {stage:'Frame',id:'s1',shows:['occ|a']},
    {stage:'Panel',id:'s2',opens:['occ|a'],shows:['occ|a','occ|b']},
    {stage:'Panel',id:'s3',opens:['occ|a','occ|b'],shows:['occ|a','occ|n1','occ|alt']},
    {stage:'Fasteners',id:'s4',opens:['occ|a','occ|b'],shows:['occ|a','occ|b','occ|ctx','occ|n1','occ|n2','tmpdup|copy']},
  ]);
  const part=(occId:string)=>({meshes:[], occId});
  const registry=new Map<string,object>([['occ|a',part('a')],['occ|b',part('b')],['occ|n1',part('n1')],['occ|n2',part('n2')],['occ|alt',part('alt')],['occ|ctx',part('ctx')],['tmpdup|copy',{meshes:[], narrationOnly:true}]]);
  const bom={schemaVersion:2, data:['a','b','n'].map(id=>({name:id, category:'Parts', quantity:1, componentId:'cmp_'+id, geomId:'geo_'+id})),
    occurrences:{a:{item:'cmp_a'}, b:{item:'cmp_b'}, n1:{item:'cmp_n'}, n2:{item:'cmp_n'}}, rules:{version:1, ignoreComponents:[], aliases:{}}};
  const findByClass=(root:El, cls:string):El[]=>{
    const out:El[]=[];
    const visit=(node:El)=>{ if(node.className.split(/\s+/).includes(cls)) out.push(node); node.children.forEach(visit); };
    visit(root);
    return out;
  };
  try{
    setProject('projKey','staged'); setProject('dsKey','staged');
    setProject('DS', datasetRow({project:'staged',seq:'staged',matrix:'variants/projects/staged/decision_matrix.json',derived:{bom:false,provenance:false}}));
    setModel('registry', registry as unknown as typeof MODEL_STATE.registry);
    setModel('BUILD', {rows:[], out:new Set(['occ|alt']), config:{}});
    openTestGuide(guide, key=>key!=='occ|alt');
    setMatrix('MAT', {version:1, axes:[], rows:[], sections:[]});
    setConfiguration('configured', true); setConfiguration('treeCfg', {});
    setBuilderDocs('_deliv', {bom, preflight:{}});
    const h=harness({deliverablesEnabled:()=>false});
    h.api.enterBuilder();
    const facts=findByClass(h.hosts.buildTiles,'stagetile').map(tile=>/<div class="facts">([^<]*)<\/div>/.exec(tile.innerHTML)?.[1]||'');
    assert.deepEqual(facts,['1 part','1 part','2 parts'],'the fastener stage counts its two screws, not the panel again, the reference prop or the narration copy');
  }finally{
    setMatrix('MAT', saved.mat); setProject('DS', saved.ds); setProject('projKey', saved.projKey); setProject('dsKey', saved.dsKey);
    openTestGuide(saved.guide); setModel('BUILD', saved.build); setModel('registry', saved.registry); setBuilderDocs('_deliv', saved.deliv);
  }
});

// ONE SINGLE WAY ON (builder/reader-stages.ts onlyWayOn): what the project offers decides whether its page is shown.
test('a project page with one single way on is not shown, one with a second way or something to read is', async ()=>{
  const { setProject, PROJECT_STATE }=await import('../core/state-project.js');
  const { GUIDE_STATE }=await import('../core/state-guide.js');
  const { guideOf, openTestGuide }=await import('../core/guide.support.ts');
  const { setModel, MODEL_STATE }=await import('../core/state-model.js');
  const { datasetRow }=await import('../core/state-doubles.support.ts');
  const saved={mat:MATRIX_STATE.MAT, ds:PROJECT_STATE.DS, projKey:PROJECT_STATE.projKey, dsKey:PROJECT_STATE.dsKey, guide:GUIDE_STATE.GUIDE, build:MODEL_STATE.BUILD, registry:MODEL_STATE.registry, primer:BUILDER_DOCS_STATE.PRIMER, deliv:BUILDER_DOCS_STATE._deliv};
  const guide=guideOf([{stage:'Frame',id:'s1',title:'Mount bracket',shows:['occ|a']}]);
  const rows=[{id:'r1',name:'Bracket',section:'Frame',cells:{},occurrences:['occ|a']}];
  const choice={version:1,axes:[{id:'finish',label:'Finish',values:[{code:'S',label:'Short',default:true},{code:'L',label:'Long'}]}],rows,sections:[]};
  const none={version:1,axes:[{id:'build',label:'Build',values:[{code:'A',label:'All',default:true}]}],rows,sections:[]};
  const primer={title:'Before you build',lead:'Read this',sections:[]} as unknown as typeof BUILDER_DOCS_STATE.PRIMER;
  const journey=new El('ol'), panel=new El('div');
  const phases=()=>[...journey.innerHTML.matchAll(/class="jlbl">([^<]*)/g)].map(found=>found[1]);
  const open=(given:{matrix:typeof choice; configured?:boolean; guided?:boolean; read?:boolean; files?:boolean})=>{
    setProject('projKey','one'); setProject('dsKey','one');
    setProject('DS', datasetRow({project:'one',seq:'one',matrix:'variants/projects/one/decision_matrix.json',derived:{bom:given.files!==false,provenance:false}}));
    setModel('registry', new Map([['occ|a', {members:new Set([0]),meshes:[]}]]) as unknown as typeof MODEL_STATE.registry);
    setModel('BUILD', {rows:['r1'],out:new Set<string>(),config:{}});
    openTestGuide(given.guided?guide:guideOf([])); setMatrix('MAT', given.matrix); setBuilderDocs('_deliv', null);
    setBuilderDocs('PRIMER', given.read?primer:null);
    setConfiguration('configured', !!given.configured); setConfiguration('treeCfg', {});
    const doors:string[]=[];
    const h=harness({deliverablesEnabled:()=>true, leaveForProjects:()=>{ doors.push('projects'); },
      enterConfig:()=>{ setSurfaces('builderOn', false); setSurfaces('configOn', true); body.classList.remove('builder'); body.classList.add('config'); h.api.setJourney('Configure'); },
      exitConfig:()=>{ setSurfaces('configOn', false); body.classList.remove('config'); },
      exitSurface:id=>{ if(id==='deliverables') setSurfaces('delivOn', false); body.classList.remove(SURFACE_CLASS[id]); }});
    h.hosts.primerPanel=panel;
    h.api.openProject();
    return {...h, doors};
  };
  const page=document as unknown as {querySelectorAll:(selector:string)=>unknown[]}, queryAll=page.querySelectorAll;
  try{
    page.querySelectorAll=selector=>selector==='.journey'?[journey]:[];
    const first=open({matrix:choice});
    assert.equal(first.api.curView(), 'config', 'options and nothing else: the project opens in Configure');
    assert.deepEqual(first.calls.filter(call=>call==='enter:builder'), [], 'and its page is never drawn on the way');
    assert.deepEqual(phases(), ['Configure','Download'], 'the steps at the top are the ones this project has');
    first.api.histBack();
    assert.deepEqual(first.doors, ['projects'], 'one page up from there are the projects, never the skipped page');

    assert.equal(open({matrix:choice, read:true}).api.curView(), 'builder', 'something to read keeps the page');
    assert.deepEqual(phases(), ['Plan','Configure','Download']);
    assert.equal(open({matrix:choice, configured:true, guided:true}).api.curView(), 'builder', 'a guide and a download are two ways on');
    assert.deepEqual(phases(), ['Configure','Download','Prepare','Assemble','Verify']);

    const chosen=open({matrix:choice, configured:true, guided:true});
    setConfiguration('configured', false); setModel('BUILD', null);
    chosen.api.redrawProject();
    assert.equal(chosen.api.curView(), 'config', 'back on the address without a build: Configure, not the page with one tile');

    const only=open({matrix:choice, configured:true});
    assert.equal(only.api.curView(), 'deliv', 'a chosen build without a guide opens its Download');
    only.api.histBack();
    assert.equal(only.api.curView(), 'config', 'and one page up is Configure');

    const single=open({matrix:none, configured:true});
    assert.equal(single.api.curView(), 'deliv', 'nothing to choose and no guide: the project opens on its Download');
    assert.deepEqual(phases(), ['Download']);
    single.api.applyView('config');
    assert.equal(single.api.curView(), 'deliv', 'an old link to its Configure lands there too');
    single.api.histBack();
    assert.deepEqual(single.doors, ['projects']);
    assert.equal(open({matrix:none, configured:true, files:false}).api.curView(), 'builder', 'a page that leads nowhere is still shown');
  }finally{
    page.querySelectorAll=queryAll;
    setMatrix('MAT', saved.mat); setProject('DS', saved.ds); setProject('projKey', saved.projKey); setProject('dsKey', saved.dsKey);
    openTestGuide(saved.guide); setModel('BUILD', saved.build); setModel('registry', saved.registry); setBuilderDocs('PRIMER', saved.primer); setBuilderDocs('_deliv', saved.deliv);
  }
});
