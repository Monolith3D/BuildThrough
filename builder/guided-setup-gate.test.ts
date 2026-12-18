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
  const { setSequence, SEQUENCE_STATE }=await import('../core/state-sequence.js');
  const { setModel, MODEL_STATE }=await import('../core/state-model.js');
  const { datasetRow }=await import('../core/state-doubles.support.ts');
  const { CONFIGURE_START_NOTE }=await import('./configure-tile.js');
  assert.ok(!/printer/i.test(CONFIGURE_START_NOTE), 'default Configure note is project-neutral');

  const saved={mat:MATRIX_STATE.MAT, ds:PROJECT_STATE.DS, projKey:PROJECT_STATE.projKey, dsKey:PROJECT_STATE.dsKey, seq:SEQUENCE_STATE.SEQ, build:MODEL_STATE.BUILD, registry:MODEL_STATE.registry, manifest:MODEL_STATE.MANIFEST, deliv:BUILDER_DOCS_STATE._deliv, copy:BUILDER_DOCS_STATE.BUILDER_COPY};
  const seq={steps:[{key:'s1',id:'s1',stageId:'frame',group:'Frame',title:'Mount bracket',start:{visible:[],pose:{}},finish:{visible:['occ|a'],pose:{}},focus:['occ|a']}],groups:[],roleGroup:{}} as unknown as typeof SEQUENCE_STATE.SEQ;
  const build={vars:new Set([0]),variants:new Set([0]),keep:new Set(['occ|a']),config:{}} as unknown as typeof MODEL_STATE.BUILD;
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
    setSequence('SEQ', seq); setModel('BUILD', build); setBuilderDocs('_deliv', null);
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
    setSequence('SEQ', {steps:[],groups:[],roleGroup:{}});
    h.api.buildBuildTiles();
    assert.equal(findByClass(h.hosts.buildTiles,'soontile').length, 1, 'unwritten zero-axis generated project still renders the coming-soon tile');
    setSequence('SEQ', seq);

    setMatrix('MAT', {version:1,axes:[{id:'size',label:'Size',values:[{code:'S',label:'Small',default:true}]}],rows:[],sections:[]});
    setConfiguration('configured', false);
    setBuilderDocs('BUILDER_COPY', {version:1,_rev:1,records:{'builder.tile.configure':{note:'Choose the size for your enclosure'}}});
    h.api.buildBuildTiles();
    const cfgTile=findByClass(h.hosts.buildTiles,'cfgtile')[0];
    assert.ok(cfgTile&&cfgTile.innerHTML.includes('Choose the size for your enclosure'), 'Configure tile note routes through copyText');
  }finally{
    setMatrix('MAT', saved.mat); setProject('DS', saved.ds); setProject('projKey', saved.projKey); setProject('dsKey', saved.dsKey);
    setSequence('SEQ', saved.seq); setModel('BUILD', saved.build); setModel('registry', saved.registry); setModel('MANIFEST', saved.manifest); setBuilderDocs('_deliv', saved.deliv); setBuilderDocs('BUILDER_COPY', saved.copy);
  }
});

test('Download stays a locked tile when deliverables are off and a withheld path keeps the retry tile', async ()=>{
  const { setProject, PROJECT_STATE }=await import('../core/state-project.js');
  const { setSequence, SEQUENCE_STATE }=await import('../core/state-sequence.js');
  const { setModel, MODEL_STATE }=await import('../core/state-model.js');
  const { setSettings, SETTINGS_STATE }=await import('../core/state-settings.js');
  const { datasetRow }=await import('../core/state-doubles.support.ts');
  const { LOCKED_LABEL }=await import('../core/deploy-flags.js');
  const { CONFIGURATION_STATE }=await import('../core/state-configuration.js');

  const saved={mat:MATRIX_STATE.MAT, ds:PROJECT_STATE.DS, projKey:PROJECT_STATE.projKey, dsKey:PROJECT_STATE.dsKey, seq:SEQUENCE_STATE.SEQ, build:MODEL_STATE.BUILD, registry:MODEL_STATE.registry, manifest:MODEL_STATE.MANIFEST, deliv:BUILDER_DOCS_STATE._deliv, settings:SETTINGS_STATE.BUILDER_SETTINGS, configured:CONFIGURATION_STATE.configured, treeCfg:CONFIGURATION_STATE.treeCfg, flags:globalThis.MONOLITH_DEPLOY_FLAGS, getById:document.getElementById.bind(document)};
  const seq={steps:[{key:'s1',id:'s1',stageId:'frame',group:'Frame',title:'Mount bracket',start:{visible:[],pose:{}},finish:{visible:['occ|a'],pose:{}},focus:['occ|a']}],groups:[],roleGroup:{}} as unknown as typeof SEQUENCE_STATE.SEQ;
  const build={vars:new Set([0]),variants:new Set([0]),keep:new Set(['occ|a']),config:{}} as unknown as typeof MODEL_STATE.BUILD;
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
    setSequence('SEQ', seq); setModel('BUILD', build); setBuilderDocs('_deliv', null);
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
    setSequence('SEQ', {steps:[], groups:[], roleGroup:{}});
    setProject('DS', datasetRow({project:'sized',seq:'sized',matrix:'variants/projects/sized/decision_matrix.json',derived:{bom:true,provenance:false}}));
    setBuilderDocs('_deliv', {bom:{schemaVersion:2, data:[{name:'Bracket', category:'Parts', quantity:1, componentId:'cmp_a', geomId:'geo_a', url:'files/bracket.stl'}], occurrences:{a:{item:'cmp_a'}}, rules:{version:1, ignoreComponents:[], aliases:{}}}, preflight:{}});
    for(const offered of [true, false]){
      lead.textContent='';
      const u=harness({deliverablesEnabled:()=>offered});
      u.api.enterBuilder();
      assert.equal(findByClass(u.hosts.buildTiles,'soontile').length, 1, 'an unwritten guide renders its coming-soon tile');
      assert.equal(findByClass(u.hosts.buildTiles,'delivtile').length, offered ? 1 : 0, offered ? 'an unwritten guide still renders Download when BOM or files exist' : 'no Download tile on an unwritten guide while deliverables are off');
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
    setSequence('SEQ', saved.seq); setModel('BUILD', saved.build); setModel('registry', saved.registry); setModel('MANIFEST', saved.manifest); setBuilderDocs('_deliv', saved.deliv);
    setSettings('BUILDER_SETTINGS', saved.settings); setConfiguration('configured', saved.configured); setConfiguration('treeCfg', saved.treeCfg);
  }
});

test('a stage tile counts only the bill of materials parts its own stage adds', async ()=>{
  const { setProject, PROJECT_STATE }=await import('../core/state-project.js');
  const { setSequence, SEQUENCE_STATE }=await import('../core/state-sequence.js');
  const { setModel, MODEL_STATE }=await import('../core/state-model.js');
  const { datasetRow }=await import('../core/state-doubles.support.ts');
  const saved={mat:MATRIX_STATE.MAT, ds:PROJECT_STATE.DS, projKey:PROJECT_STATE.projKey, dsKey:PROJECT_STATE.dsKey, seq:SEQUENCE_STATE.SEQ, build:MODEL_STATE.BUILD, registry:MODEL_STATE.registry, deliv:BUILDER_DOCS_STATE._deliv};
  const step=(key:string, group:string, start:string[], finish:string[])=>({key, id:key, stageId:group.toLowerCase(), group, title:key, start:{visible:start, pose:{}}, finish:{visible:finish, pose:{}}});
  const seq={steps:[
    step('s1','Frame',[],['occ|a']),
    step('s2','Panel',['occ|a'],['occ|a','occ|b']),
    step('s3','Panel',['occ|a','occ|b'],['occ|a','occ|n1','occ|alt']),
    step('s4','Fasteners',['occ|a','occ|b'],['occ|a','occ|b','occ|ctx','occ|n1','occ|n2','tmpdup|copy']),
  ],groups:[],roleGroup:{}} as unknown as typeof SEQUENCE_STATE.SEQ;
  const part=(occId:string, members=[0])=>({members:new Set(members), meshes:[], occId});
  const registry=new Map<string,object>([['occ|a',part('a')],['occ|b',part('b')],['occ|n1',part('n1')],['occ|n2',part('n2')],['occ|alt',part('alt',[1])],['occ|ctx',part('ctx')],['tmpdup|copy',{members:new Set([0]), meshes:[], narrationOnly:true}]]);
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
    setModel('BUILD', {vars:new Set([0]), variants:new Set([0]), keep:new Set(['occ|a','occ|b','occ|ctx','occ|n1','occ|n2']), config:{}} as unknown as typeof MODEL_STATE.BUILD);
    setSequence('SEQ', seq);
    setMatrix('MAT', {version:1, axes:[], rows:[], sections:[]});
    setConfiguration('configured', true); setConfiguration('treeCfg', {});
    setBuilderDocs('_deliv', {bom, preflight:{}});
    const h=harness({deliverablesEnabled:()=>false});
    h.api.enterBuilder();
    const facts=findByClass(h.hosts.buildTiles,'stagetile').map(tile=>/<div class="facts">([^<]*)<\/div>/.exec(tile.innerHTML)?.[1]||'');
    assert.deepEqual(facts,['1 part','1 part','2 parts'],'the fastener stage counts its two screws, not the panel again, the reference prop or the narration copy');
  }finally{
    setMatrix('MAT', saved.mat); setProject('DS', saved.ds); setProject('projKey', saved.projKey); setProject('dsKey', saved.dsKey);
    setSequence('SEQ', saved.seq); setModel('BUILD', saved.build); setModel('registry', saved.registry); setBuilderDocs('_deliv', saved.deliv);
  }
});
