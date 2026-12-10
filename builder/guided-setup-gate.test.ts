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
globalThis.requestAnimationFrame=(fn)=>setTimeout(fn, 0);
globalThis.cancelAnimationFrame=(id)=>clearTimeout(id);
const ls=new Map<string,string>();
globalThis.localStorage=({getItem:(k:string)=>ls.has(k)?ls.get(k):null, setItem:(k:string,v:unknown)=>ls.set(k,String(v)), removeItem:(k:string)=>ls.delete(k), clear(){ ls.clear(); }}) as unknown as Storage;
globalThis.fetch=(async ()=>({ok:false, status:404, json:async()=>({}), text:async()=>''})) as unknown as typeof globalThis.fetch;

const { CONFIGURATION_STATE, setConfiguration }=await import('../core/state-configuration.js');
const { SURFACES_STATE, setSurfaces, supersedeRoute }=await import('../core/state-surfaces.js');
const { BUILDER_DOCS_STATE, setBuilderDocs }=await import('../core/state-builder-docs.js');
const { MATRIX_STATE, setMatrix }=await import('../core/state-matrix.js');
const { MODEL_STATE, setModel }=await import('../core/state-model.js');
const { PROJECT_STATE, setProject }=await import('../core/state-project.js');
const { SEQUENCE_STATE, setSequence }=await import('../core/state-sequence.js');
const { emptyDataset }=await import('../core/projects.js');
const { hasQuestionnaire }=await import('../core/questionnaire.js');
const { createReaderSurfaces }=await import('./reader-surfaces.js');

function tilesOf(root: El, cls: string): El[] {
  const out: El[]=[];
  const walk=(node: El)=>{
    if(node.className.split(/\s+/).includes(cls)) out.push(node);
    node.children.forEach(walk);
  };
  walk(root);
  return out;
}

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

test('a configured generated project keeps its Download tile only when its unwritten guide has deliverables',()=>{
  const savedDataset=PROJECT_STATE.DS, savedSeq=SEQUENCE_STATE.SEQ, savedBuild=MODEL_STATE.BUILD, savedConfigured=CONFIGURATION_STATE.configured;
  const dataset={...emptyDataset(), id:'sample', project:'sample', label:'Sample', projectLabel:'Sample',
    matrix:'variants/projects/sample/decision_matrix.json', generated:'frame' as const, derivedPaths:{bom:'variants/projects/sample/bom.json'}};
  try {
    setConfiguration('configured', true);
    setSequence('SEQ', {steps:[], groups:[], roleGroup:{}});
    setModel('BUILD', {keep:new Set(['occ|a']), vars:new Set(), variants:new Set()} as unknown as typeof MODEL_STATE.BUILD);
    setProject('DS', dataset);
    const h = harness({deliverablesEnabled:()=>true});
    h.api.enterBuilder();
    assert.equal(tilesOf(h.hosts.buildTiles, 'stagetile').length, 0);
    assert.equal(tilesOf(h.hosts.buildTiles, 'delivtile').length, 1);

    setProject('DS', {...dataset, derivedPaths:{}});
    h.api.buildBuildTiles();
    assert.equal(tilesOf(h.hosts.buildTiles, 'delivtile').length, 0);

    setProject('DS', dataset);
    const withheld = harness({deliverablesEnabled:()=>false});
    withheld.api.enterBuilder();
    assert.equal(tilesOf(withheld.hosts.buildTiles, 'delivtile').length, 0);
  } finally {
    setProject('DS', savedDataset);
    setSequence('SEQ', savedSeq);
    setModel('BUILD', savedBuild);
    setConfiguration('configured', savedConfigured);
  }
});
