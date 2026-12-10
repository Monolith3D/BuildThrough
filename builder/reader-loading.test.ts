import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from '../core/checked.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
globalThis.document=({documentElement:{dataset:{}},body:{classList:{contains:()=>false}},getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}}) as unknown as Document;
globalThis.localStorage=({getItem:()=>null,setItem(){}}) as unknown as Storage;
const {SURFACES_STATE,setSurfaces,supersedeRoute}=await import('../core/state-surfaces.js');
const {MATRIX_STATE,setMatrix}=await import('../core/state-matrix.js');
const {BUILDER_DOCS_STATE,setBuilderDocs}=await import('../core/state-builder-docs.js');
const {setSequence}=await import('../core/state-sequence.js');
const {PROJECT_STATE,setProject}=await import('../core/state-project.js');
const {setSettings}=await import('../core/state-settings.js');
const { datasetRow, partial }=await import('../core/state-doubles.support.ts');
const {createReaderSurfaces}=await import('./reader-surfaces.js');
const api=createReaderSurfaces({$:()=>null,enterSurface(){},exitSurface(){},historyEnabled:false});
const source=(prefix: string)=>datasetRow({seq:prefix,derivedPaths:{bom:prefix+'/bom.json',preflight:prefix+'/preflight.json'}});
const pending:{url:string; resolve:(value:unknown)=>void}[]=[], calls:{url:string; options:{cache?:string}}[]=[];
globalThis.fetch=((url:string,options:{cache?:string})=>{
  calls.push({url,options});
  return new Promise(resolve=>pending.push({url,resolve}));
}) as unknown as typeof globalThis.fetch;
const answer=(url:string,value:unknown,status=200)=>{
  const index=pending.findIndex(entry=>entry.url.split('?')[0]===url);
  assert.ok(index>=0,'no pending read for '+url);
  at(pending.splice(index,1),0).resolve({ok:status===200,status,json:async()=>value});
};
const tick=async()=>{for(let i=0;i<12;i++) await Promise.resolve();};
const rows=(name:string)=>[{name,quantity:1}];
// The loaded deliverables each read below expects, and the parts of them the tests compare.
const deliv=()=>must(BUILDER_DOCS_STATE._deliv,'the loaded deliverables');
const firstBomName=()=>{
  const bom=must(deliv().bom,'the BOM');
  if(!Array.isArray(bom)) throw new TypeError('the BOM is not a row list');
  return at(bom,0).name;
};
const firstCheckTitle=()=>at(must(must(deliv().preflight,'the preflight').build,'the build preflight').preflight,0).title;
const bomFailure=()=>must(must(deliv().failures,'the load failures').bom,'the BOM failure');

test('three overlapping consumers share the BOM and preflight reads', async () => {
  setProject('DS', source('one')); setBuilderDocs('_deliv', null); setBuilderDocs('_delivFailures', {});
  const first=api.loadDeliverables(), second=api.loadDeliverables(), third=api.loadDeliverables();
  assert.equal(calls.length,2,'three overlapping consumers share the BOM and preflight reads');
  answer('one/bom.json',rows('first'));
  answer('one/preflight.json',{build:{preflight:[]}});
  const [a,b,c]=await Promise.all([first,second,third]);
  assert.equal(a,b); assert.equal(b,c);
  assert.equal(at((a as {bom:{name:string}[]}).bom,0).name,'first');
  await api.loadDeliverables();
  assert.equal(calls.length,2,'completed data is reused');
  assert.ok(calls.every(call=>call.options.cache==='no-store'),'live reads stay fresh');
});

// A retry is fresh, serialized after the active load, and preserves the other
// resource. Two overlapping partial retries must not clobber either result.
test('a retry is fresh, serialized after the active load, and preserves the other resource', async () => {
  const bomRetry=api.loadDeliverables({force:true,kind:'bom'});
  const preflightRetry=api.loadDeliverables({force:true,kind:'preflight'});
  assert.equal(calls.length,3);
  answer('one/bom.json',rows('new BOM'));
  await bomRetry; await tick();
  assert.equal(calls.length,4);
  answer('one/preflight.json',{build:{preflight:[{title:'new checks'}]}});
  await preflightRetry;
  assert.equal(firstBomName(),'new BOM');
  assert.equal(firstCheckTitle(),'new checks');

  const invalid=api.loadDeliverables({force:true,kind:'bom'});
  answer('one/bom.json',{wrong:true});
  await invalid;
  assert.equal(deliv().sourceFailed,true,'malformed BOM still fails validation');
  assert.ok(bomFailure().message);
  const recovered=api.loadDeliverables({force:true,kind:'bom'});
  answer('one/bom.json',rows('recovered'));
  await recovered;
  assert.equal(deliv().sourceFailed,false,'explicit retry clears the original failure');
  assert.equal(firstCheckTitle(),'new checks');
});

// Changing dataset starts its own load. An old response, including an old
// failure, cannot replace the new dataset's successful result or diagnostics.
test('changing dataset starts its own load', async () => {
  setBuilderDocs('_deliv', null);
  const old=api.loadDeliverables();
  setProject('DS', source('two')); setBuilderDocs('_deliv', null); setBuilderDocs('_delivFailures', {});
  const next=api.loadDeliverables();
  answer('two/bom.json',rows('two'));
  answer('two/preflight.json',{});
  await next;
  answer('one/bom.json',{},500);
  answer('one/preflight.json',{});
  assert.equal(await old,null);
  assert.equal(firstBomName(),'two');
  assert.equal(deliv().sourceFailed,false);
  assert.deepEqual(BUILDER_DOCS_STATE._delivFailures,{});
});

// Static data uses the existing bundle cache key, while an explicit retry
// bypasses cached failure bytes under that same URL.
test('static data uses the bundle cache key, an explicit retry bypasses it', async () => {
  document.documentElement.dataset.builderBundle='c'.repeat(64);
  setProject('DS', source('static')); setBuilderDocs('_deliv', null);
  const cached=api.loadDeliverables();
  const staticCalls=calls.slice(-2);
  assert.ok(staticCalls.every(call=>call.url.endsWith('?v='+'c'.repeat(64))&&call.options.cache==='default'));
  answer('static/bom.json',rows('static')); answer('static/preflight.json',{});
  await cached;
  const retry=api.loadDeliverables({force:true,kind:'bom'});
  assert.equal(must(calls.at(-1),'the retry read').options.cache,'no-store');
  assert.equal(must(calls.at(-1),'the retry read').url,at(staticCalls,0).url);
  answer('static/bom.json',rows('fresh'));
  await retry;
  assert.equal(firstBomName(),'fresh');
  assert.equal(pending.length,0);
});

// Accelerate the clock, not the request: a never-resolving body must release
// the queue and retain its timeout diagnostic even if it completes much later.
test('a never-resolving body releases the queue and keeps its timeout diagnostic', async () => {
  const realTimer=globalThis.setTimeout;
  globalThis.setTimeout=((fn:(...args:unknown[])=>void,delay?:number,...args:unknown[])=>realTimer(fn,delay===30000?15:delay,...args)) as unknown as typeof globalThis.setTimeout;
  setProject('DS', source('timeout')); setBuilderDocs('_deliv', null);
  let lateBody:((value:unknown)=>void)|undefined;
  globalThis.fetch=(async(url:string)=>({ok:true,json:()=>url.includes('/bom.json')
    ? new Promise(resolve=>{lateBody=resolve;}) : Promise.resolve({})})) as unknown as typeof globalThis.fetch;
  await api.loadDeliverables();
  assert.equal(deliv().sourceFailed,true);
  assert.match(bomFailure().message,/timed out/);
  const timeoutFailure=bomFailure();
  globalThis.fetch=(async()=>({ok:true,json:async()=>rows('after timeout')})) as unknown as typeof globalThis.fetch;
  await api.loadDeliverables({force:true,kind:'bom'});
  must(lateBody,'the late BOM body')(rows('late stale BOM'));
  await tick();
  assert.equal(firstBomName(),'after timeout');
  assert.equal(deliv().sourceFailed,false);
  assert.match(timeoutFailure.message,/timed out/);
  globalThis.setTimeout=realTimer;
});
// A cold Configure scene is usable while its guide is still loading. Reader
// navigation must not abandon its selection or enter a destination early.
test('reader navigation waits for a cold Configure scene guide', () => {
  let ready=false,resume:(()=>void)|undefined,exits=0;
  const intents:string[]=[],entered:string[]=[];
  document.body.addEventListener=()=>{};
  document.body.classList.contains=name=>name==='config'&&SURFACES_STATE.configOn;
  setSurfaces('configOn', true);setSurfaces('builderOn', false);setSequence('SEQ', null);
  const deferred=createReaderSurfaces({$:()=>null,historyEnabled:false,
    prepareView(view,continuation){intents.push(view);if(ready)return false;resume=continuation;return true;},
    exitConfig(){exits++;setSurfaces('configOn', false);},
    enterSurface(name){entered.push(name);},exitSurface(){}});
  deferred.applyView('builder');
  assert.equal(exits,0);
  assert.equal(SURFACES_STATE.configOn,true);
  assert.deepEqual(entered,[]);
  const navigate=resume;
  deferred.applyView('config');
  assert.deepEqual(intents,['builder','config'],'even a same-surface intent reaches the cancellation hook');
  ready=true;must(navigate,'the deferred navigation')();
  assert.equal(exits,1);
  assert.equal(SURFACES_STATE.configOn,false);
  assert.equal(SURFACES_STATE.builderOn,true);
  assert.deepEqual(entered,['builder']);
});
// Tile entry calls enterIntroduction directly, outside applyView. It must
// defer before touching the current surface or invoking the scene engine.
test('tile entry defers before touching the current surface', () => {
  setProject('DS', {...PROJECT_STATE.DS,matrix:'matrix.json'});
  setProject('projKey', 'example');setSurfaces('configOn', true);setSurfaces('builderOn', false);
  setSettings('BUILDER_SETTINGS', partial<import('../core/builder-settings.js').BuilderSettingsDocument>({phaseSurfaces:{example:{'builder.introduction':true}}}));
  setBuilderDocs('INTRO', {version:3,groups:{rails:['Rails']},pages:[{title:'Start',body:'Body'},{title:'Rails',body:'Body',reveal:'rails'}]});
  let introPrepared=false;
  const directIntro=createReaderSurfaces({$:id=>id==='introPanel'?{} as HTMLElement:null,historyEnabled:false,
    prepareView(view){assert.equal(view,'intro');introPrepared=true;return true;},
    enterIntroductionScene(){throw Error('entered before preparation');},
    exitConfig(){throw Error('abandoned Configure while loading');},
    enterSurface(){throw Error('changed surface while loading');},
    exitSurface(){throw Error('changed surface while loading');}});
  directIntro.enterIntroduction();
  assert.equal(introPrepared,true);
  assert.equal(SURFACES_STATE.configOn,true);
  assert.equal(SURFACES_STATE.builderOn,false);
});
// The introduction entry waits for the matrix. A navigation in between owns the surfaces, so the
// deferred entry stands down on its route lease (Phase 10, route/surfaces): no flag, no surface, no scene.
test('an introduction entry superseded while the matrix loads enters nothing', async () => {
  setSurfaces('configOn', false);setSurfaces('builderOn', true);setSurfaces('introOn', false);
  const savedMatrix=MATRIX_STATE.MAT;setMatrix('MAT', null);
  let resolveMatrix:((value:unknown)=>void)|undefined;
  const errors:unknown[]=[];
  const stale=createReaderSurfaces({$:id=>id==='introPanel'?{} as HTMLElement:null,historyEnabled:false,
    loadMatrix:()=>new Promise(resolve=>{resolveMatrix=resolve;}),
    showError(message){errors.push(message);},
    enterIntroductionScene(){throw Error('entered a superseded introduction');},
    enterSurface(){throw Error('entered a superseded introduction');},exitSurface(){}});
  stale.enterIntroduction();
  supersedeRoute();   // the reader went somewhere else while the matrix loaded
  must(resolveMatrix,'the matrix wait')(null);
  await tick();
  assert.equal(SURFACES_STATE.introOn,false,'the stale entry sets no flag');
  assert.equal(SURFACES_STATE.builderOn,true,'and leaves the surface the navigation chose');
  assert.deepEqual(errors,[]);
  setMatrix('MAT', savedMatrix);
});

// Switching active build state while downloadPackage() is awaiting the STEP worker must keep Build A's
// STEP filename, BOM CSV, NOTICE, build sheet, and ZIP filename intact.
test('downloadPackage snapshot-locks Build A STEP filename, BOM, and ZIP name when switching to Build B mid-download', async () => {
  const { CONFIGURATION_STATE, setConfiguration } = await import('../core/state-configuration.js');
  const { setModel } = await import('../core/state-model.js');
  const { ST } = await import('../core/state.js');
  const { default: JSZip } = await import('../assets/vendor/jszip-3.10.1.mjs') as unknown as {
    default: { loadAsync: (data: ArrayBuffer) => Promise<{ files: Record<string, { async: (type: 'string' | 'uint8array') => Promise<unknown> }> }> };
  };

  const savedDocument = globalThis.document;
  const savedLocation = globalThis.location;
  const savedFetch = globalThis.fetch;
  const savedWorker = globalThis.Worker;
  const savedCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const savedRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');

  const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  class FakeElement {
    tagName: string;
    className = '';
    textContent = '';
    innerHTML = '';
    href = '';
    download = '';
    type = '';
    src = '';
    alt = '';
    dataset: Record<string, string> = {};
    children: FakeElement[] = [];
    constructor(tag: string) { this.tagName = tag.toLowerCase(); }
    appendChild(child: FakeElement): FakeElement { this.children.push(child); return child; }
    click(): void { /* download triggered */ }
    remove(): void { /* removed */ }
    get outerHTML(): string {
      const attrs = [
        this.className ? ` class="${escHtml(this.className)}"` : '',
        this.href ? ` href="${escHtml(this.href)}"` : '',
      ].join('');
      const body = this.innerHTML || (this.children.length ? this.children.map(c => c.outerHTML).join('') : escHtml(this.textContent));
      return `<${this.tagName}${attrs}>${body}</${this.tagName}>`;
    }
  }

  const downloaded: { blob: Blob | null; fileName: string } = { blob: null, fileName: '' };
  const fakeDoc = {
    documentElement: { dataset: {} as Record<string, string> },
    body: {
      classList: { contains: () => false },
      appendChild(el: FakeElement) { if (el.tagName === 'a') downloaded.fileName = el.download; return el; },
      addEventListener() {},
    },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener() {},
  };

  class FakeWorker {
    onmessage: ((event: MessageEvent<Record<string, unknown>>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    posted: Record<string, unknown>[] = [];
    constructor() { workers.push(this); }
    postMessage(msg: Record<string, unknown>): void { this.posted.push(msg); }
    terminate(): void {}
  }
  const workers: FakeWorker[] = [];

  globalThis.document = fakeDoc as unknown as Document;
  globalThis.location = ({ search: '', pathname: '/builder.html', hostname: 'localhost', href: 'http://localhost:8785/builder.html', origin: 'http://localhost:8785' }) as unknown as Location;
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  URL.createObjectURL = (blob: Blob) => { downloaded.blob = blob; return 'blob:test'; };
  URL.revokeObjectURL = () => {};
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('smart_objects.json')) return { ok: false, status: 404, json: async () => ({}) };
    if (String(url).includes('checklist.js')) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode('file-bytes').buffer, text: async () => '' };
  }) as unknown as typeof fetch;

  try {
    const matrix = {
      schema: 2,
      axes: [{ id: 'size', label: 'Size', values: [{ code: 'A', label: 'Build A', default: true }, { code: 'B', label: 'Build B' }] }],
      rows: [
        { id: 'row-a', name: 'Part A', section: 'Mount', cells: { size: { A: 'need', B: 'out' } }, occurrences: ['occ-a'], files: [{ url: 'files/STEP/part_a.step' }] },
        { id: 'row-b', name: 'Part B', section: 'Mount', cells: { size: { A: 'out', B: 'need' } }, occurrences: ['occ-b'], files: [{ url: 'files/STEP/part_b.step' }] },
      ],
    };
    setMatrix('MAT', matrix as unknown as import('../core/build-resolve.js').MatrixDocument);
    const dsA = { ...datasetRow({ project: 'snap-pkg', base: 'variants/projects/snap-pkg/', derivedPaths: { bom: 'snap/bom.json' } }), stepAdapter: 'station-files' } as unknown as typeof PROJECT_STATE.DS;
    setProject('DS', dsA);
    setProject('projKey', 'snap-pkg');
    setProject('dsKey', 'snap-pkg');
    setConfiguration('treeCfg', { size: 'A' });
    setModel('registry', new Map());
    setModel('MANIFEST', {
      assembly: {
        parts: [
          { occId: 'occ-a', name: 'Alpha Bracket', componentId: 'cmp_a', geomId: 'geo_a' },
          { occId: 'occ-b', name: 'Beta Bracket', componentId: 'cmp_b', geomId: 'geo_b' },
        ],
      },
    });
    setModel('smartObjectDescriptors', null);
    setSequence('SEQ', null);
    setBuilderDocs('_deliv', {
      bom: [
        { name: 'Alpha Bracket', category: 'Parts', quantity: 2, componentId: 'cmp_a', geomId: 'geo_a' },
      ],
      preflight: {},
    });
    ST._dlBusy = false;

    const dlApi = createReaderSurfaces({
      $: () => null,
      enterSurface() {},
      exitSurface() {},
      historyEnabled: false,
      buildName: () => String(CONFIGURATION_STATE.treeCfg?.size || ''),
      projectLabel: () => 'Snapshot Project',
    });

    const dlRun = dlApi.downloadPackage();
    // Switch live Builder state to Build B IMMEDIATELY (synchronously before import('jszip') resolves and before the STEP worker starts!).
    setConfiguration('treeCfg', { size: 'B' });
    setBuilderDocs('_deliv', {
      bom: [{ name: 'Beta Bracket', category: 'Parts', quantity: 9, componentId: 'cmp_b', geomId: 'geo_b' }],
      preflight: {},
    });

    // Wait until the worker receives the STEP assemble message for Build A.
    for (let i = 0; i < 40 && !(workers.at(-1)?.posted.length); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const worker = must(workers.at(-1), 'the STEP worker for Build A');
    assert.equal(worker.posted.length, 1);
    const posted = at(worker.posted, 0);
    const jobId = Number(posted.id);
    const postedInput = posted.input as { sources?: Array<{ url?: string }> } | undefined;
    const sourceUrls = (postedInput?.sources ?? []).map(sourceEntry => String(sourceEntry.url ?? ''));
    assert.ok(sourceUrls.some(url => url.endsWith('/files/STEP/part_a.step')), 'worker receives Build A STEP source: ' + JSON.stringify(sourceUrls));
    assert.ok(!sourceUrls.some(url => url.endsWith('/files/STEP/part_b.step')), 'worker does not receive Build B STEP source: ' + JSON.stringify(sourceUrls));

    worker.onmessage?.({
      data: {
        type: 'done', id: jobId, step: new TextEncoder().encode('ISO-10303-21;BUILD-A;'),
        stats: { sources: [], placedFromFiles: 1, placedReused: 0, unplaced: [], generated: [] },
        kernel: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: true, wasmBytes: 0, cold: false, instanceMs: 0 },
      },
    } as unknown as MessageEvent<Record<string, unknown>>);

    await dlRun;
    assert.match(downloaded.fileName, /-A-files\.zip$/, 'ZIP filename stays Build A');
    const blob = must(downloaded.blob, 'the downloaded ZIP blob');
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const entryNames = Object.keys(zip.files);
    const stepEntry = entryNames.find(name => name.startsWith('CAD/') && name.endsWith('.step'));
    assert.ok(stepEntry && /-A\.step$/.test(stepEntry), 'STEP inside ZIP stays Build A: ' + JSON.stringify(entryNames));
    const bomEntry = must(zip.files['BOM/BOM.csv'], 'BOM/BOM.csv in ZIP');
    const bomText = String(await bomEntry.async('string'));
    assert.match(bomText, /Alpha Bracket/, 'BOM in ZIP keeps Build A parts');
    assert.doesNotMatch(bomText, /Beta Bracket/, 'BOM in ZIP does not leak Build B parts');
    const sheetEntry = must(zip.files['Build Sheet.html'] ?? Object.values(zip.files).find((_, i) => entryNames[i]?.endsWith('.html')), 'build sheet in ZIP');
    const sheetHtml = String(await sheetEntry.async('string'));
    assert.match(sheetHtml, /data-package-build="[^"]*A"/, 'build sheet keeps Build A id');
  } finally {
    ST._dlBusy = false;
    globalThis.document = savedDocument;
    globalThis.location = savedLocation;
    globalThis.fetch = savedFetch;
    globalThis.Worker = savedWorker;
    if (savedCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', savedCreateObjectURL);
    if (savedRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', savedRevokeObjectURL);
  }
});

// A project whose repository publishes its builds' BOMs and files (core/published-files.ts) has them read with
// the BOM, after it. A project without the document (a 404) has none, and one that does not validate fails as
// the BOM does, so a build never quietly falls back to the parts the scene shows.
test('the published build files are read after the BOM, a missing one is none and an invalid one fails the BOM', async () => {
  const published={format:'monolith-published-files-v1',repository:'https://github.com/example/parts/blob/main/',everyBuild:[],
    builds:[{when:{family:'FI',build_x:'300',build_y:'300',build_z:'250'},bom:'BOM/small.csv',sha256:'a',files:['BOM/small.csv'],rows:[{category:'Hardware',name:'M3 nut',quantity:4}]}]};
  const savedFetch=globalThis.fetch;
  globalThis.fetch=((url:string,options:{cache?:string})=>{
    calls.push({url,options});
    return new Promise(resolve=>pending.push({url,resolve}));
  }) as unknown as typeof globalThis.fetch;
  try{
    const load=async (prefix:string, reply:(url:string)=>void)=>{
      setProject('DS', datasetRow({seq:prefix,base:prefix+'/',derivedPaths:{bom:prefix+'/bom.json'}})); setBuilderDocs('_deliv', null); setBuilderDocs('_delivFailures', {});
      const loading=api.loadDeliverables();
      answer(prefix+'/bom.json',rows('scene part'));
      await tick();
      reply(prefix+'/published.json');
      await loading;
    };
    await load('pub', url=>answer(url,published));
    assert.equal(deliv().published?.builds[0]?.bom,'BOM/small.csv');
    assert.equal(deliv().sourceFailed,false);
    await load('nopub', url=>answer(url,null,404));
    assert.equal(deliv().published,null,'no document, no published builds');
    assert.equal(deliv().sourceFailed,false,'and no failure');
    await load('badpub', url=>answer(url,{...published,repository:'nowhere'}));
    assert.equal(deliv().published,null);
    assert.equal(deliv().sourceFailed,true,'an invalid document fails as the BOM does');
    assert.ok(bomFailure().message);
  } finally {
    globalThis.fetch=savedFetch;
  }
});
