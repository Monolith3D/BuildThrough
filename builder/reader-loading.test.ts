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
test('a never-resolving body releases the queue and keeps its timeout diagnostic', { timeout: 5000 }, async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  setProject('DS', source('timeout')); setBuilderDocs('_deliv', null);
  let lateBody:((value:unknown)=>void)|undefined;
  let announceBody=():void=>{};
  const bodyAwaited=new Promise<void>(resolve=>{announceBody=resolve;});
  globalThis.fetch=(async(url:string)=>({ok:true,json:()=>url.includes('/bom.json')
    ? new Promise(resolve=>{lateBody=resolve;announceBody();}) : Promise.resolve({})})) as unknown as typeof globalThis.fetch;
  let loaded=false;
  const loading=api.loadDeliverables().then(()=>{loaded=true;});
  await bodyAwaited; t.mock.timers.tick(29999); await tick();
  assert.equal(loaded,false,'inside the 30 s limit the read is still waited for');
  t.mock.timers.tick(1);
  await loading;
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
test('downloadPackage snapshot-locks Build A STEP filename, BOM, and ZIP name when switching to Build B mid-download', { timeout: 5000 }, async () => {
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

  let announcePost = (): void => {};
  const assembling = new Promise<void>(resolve => { announcePost = resolve; });
  class FakeWorker {
    onmessage: ((event: MessageEvent<Record<string, unknown>>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    posted: Record<string, unknown>[] = [];
    constructor() { workers.push(this); }
    postMessage(msg: Record<string, unknown>): void { this.posted.push(msg); announcePost(); }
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
    await assembling;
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

// The BOM table's shop disclosures on a small element tree: enough of the DOM for buildBomTable and its
// disclosure handlers (the generated markup, simple selectors, focus, and a toggle event after an open change).
type FakeChild = FakeBomElement | { text: string; parentElement: FakeBomElement | null };
class FakeBomElement {
  tagName: string;
  attrs = new Map<string, string>();
  kids: FakeChild[] = [];
  parentElement: FakeBomElement | null = null;
  listeners: Record<string, ((event: { target: unknown }) => void)[]> = {};
  content: FakeBomElement | null = null;
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get children(): FakeBomElement[] { return this.kids.filter((kid): kid is FakeBomElement => kid instanceof FakeBomElement); }
  get id(): string { return this.attrs.get('id') ?? ''; }
  get lineage(): FakeBomElement[] { return [this, ...(this.parentElement?.lineage ?? [])]; }
  get textContent(): string { return this.kids.map(kid => kid instanceof FakeBomElement ? kid.textContent : kid.text).join(''); }
  set textContent(text: string) { this.kids = [{ text, parentElement: this }]; }
  get classList() {
    const list = () => (this.attrs.get('class') ?? '').split(/\s+/).filter(Boolean);
    return {
      contains: (name: string) => list().includes(name),
      add: (name: string) => { if (!list().includes(name)) this.attrs.set('class', [...list(), name].join(' ')); },
      remove: (name: string) => { this.attrs.set('class', list().filter(value => value !== name).join(' ')); },
    };
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null; }
  setAttribute(name: string, value: string): void { this.attrs.set(name, String(value)); }
  removeAttribute(name: string): void { this.attrs.delete(name); }
  hasAttribute(name: string): boolean { return this.attrs.has(name); }
  get open(): boolean { return this.attrs.has('open'); }
  set open(value: boolean) {
    if (value === this.open) return;
    if (value) this.attrs.set('open', ''); else this.attrs.delete('open');
    queueMicrotask(() => this.lineage.forEach(at => (at.listeners.toggle ?? []).forEach(fn => fn({ target: this }))));
  }
  set innerHTML(html: string) { this.content = fakeBomFragment(html); }
  get firstElementChild(): FakeBomElement | null { return this.children[0] ?? null; }
  get nextElementSibling(): FakeBomElement | null {
    const siblings = this.parentElement?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  matches(selector: string): boolean {
    return selector.split(',').some(part => {
      let rest = part.trim();
      const not = /:not\(\[([\w-]+)\]\)/.exec(rest);
      if (not) { if (this.attrs.has(not[1] ?? '')) return false; rest = rest.replace(not[0], ''); }
      const tag = /^[a-z][\w-]*/i.exec(rest)?.[0];
      if (tag && tag.toUpperCase() !== this.tagName) return false;
      return [...rest.matchAll(/\.([\w-]+)/g)].every(m => this.classList.contains(m[1] ?? ''))
        && [...rest.matchAll(/\[([\w-]+)\]/g)].every(m => this.attrs.has(m[1] ?? ''));
    });
  }
  querySelectorAll(selector: string): FakeBomElement[] {
    return this.children.flatMap(kid => [...(kid.matches(selector) ? [kid] : []), ...kid.querySelectorAll(selector)]);
  }
  querySelector(selector: string): FakeBomElement | null { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector: string): FakeBomElement | null { return this.lineage.find(at => at.matches(selector)) ?? null; }
  contains(other: unknown): boolean { return other instanceof FakeBomElement && other.lineage.includes(this); }
  append(...nodes: FakeChild[]): void {
    for (const node of nodes) {
      if (node instanceof FakeBomElement && node.tagName === '#FRAGMENT') { this.append(...node.kids); continue; }
      node.parentElement = this; this.kids.push(node);
    }
  }
  replaceChildren(...nodes: FakeChild[]): void { this.kids = []; this.append(...nodes); }
  remove(): void {
    const parent = this.parentElement;
    if (parent) parent.kids = parent.kids.filter(kid => kid !== this);
    this.parentElement = null;
  }
  insertAdjacentHTML(where: string, html: string): void {
    assert.equal(where, 'afterend');
    const parent = must(this.parentElement, 'a parent for the inserted markup'), added = fakeBomFragment(html).kids;
    added.forEach(kid => { kid.parentElement = parent; });
    parent.kids.splice(parent.kids.indexOf(this) + 1, 0, ...added);
  }
  addEventListener(type: string, fn: (event: { target: unknown }) => void): void { (this.listeners[type] ??= []).push(fn); }
  focus(): void { fakeBomDocument.activeElement = this; }
  getBoundingClientRect(): { top: number } { return { top: 0 }; }
}
class FakeBomDetails extends FakeBomElement {}
class FakeBomButton extends FakeBomElement {}
const fakeBomElement = (tag: string): FakeBomElement => tag === 'details' ? new FakeBomDetails(tag) : tag === 'button' ? new FakeBomButton(tag) : new FakeBomElement(tag);
const fakeBomDocument = {
  activeElement: null as FakeBomElement | null,
  documentElement: { dataset: {} },
  body: { classList: { contains: () => false }, addEventListener() {} },
  createElement: fakeBomElement,
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
};
function fakeBomFragment(html: string): FakeBomElement {
  const root = new FakeBomElement('#fragment');
  const decode = (text: string) => text.replace(/&quot;/g, '"').replace(/&#39;/g, '\'').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  let at = root;
  for (const token of html.matchAll(/<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|[^<]+/g)) {
    if (token[1]) { at = must(at.parentElement, 'an open tag for </' + token[1] + '>'); continue; }
    if (!token[2]) { at.append({ text: decode(token[0]), parentElement: null }); continue; }
    const el = fakeBomElement(token[2].toLowerCase());
    for (const attr of (token[3] ?? '').matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) el.attrs.set(attr[1] ?? '', decode(attr[2] ?? ''));
    at.append(el);
    if (!token[4] && !/^(br|img|input|hr|meta|link|source)$/i.test(token[2])) at = el;
  }
  return root;
}

async function withShopBom(run: (host: FakeBomElement, bom: ReturnType<typeof createReaderSurfaces>) => Promise<void>): Promise<void> {
  const { setConfiguration } = await import('../core/state-configuration.js');
  const { setModel } = await import('../core/state-model.js');
  const { setPartNames } = await import('../core/part-names.js');
  const saved = { document: globalThis.document, Element: globalThis.Element, HTMLElement: globalThis.HTMLElement,
    HTMLDetailsElement: globalThis.HTMLDetailsElement, HTMLButtonElement: globalThis.HTMLButtonElement, HTMLCanvasElement: globalThis.HTMLCanvasElement };
  const fakes = { document: fakeBomDocument, Element: FakeBomElement, HTMLElement: FakeBomElement,
    HTMLDetailsElement: FakeBomDetails, HTMLButtonElement: FakeBomButton, HTMLCanvasElement: class extends FakeBomElement {} };
  Object.assign(globalThis, fakes);
  const parts = ['Rail', 'Carriage', 'Bolt', 'Spacer', 'Bracket'];
  try {
    setMatrix('MAT', { schema: 2, axes: [{ id: 'size', label: 'Size', values: [{ code: 'A', label: 'A', default: true }] }],
      rows: [{ id: 'all', name: 'All', section: 'Frame', cells: { size: { A: 'need' } }, occurrences: parts.map(name => 'occ-' + name) }] } as unknown as import('../core/build-resolve.js').MatrixDocument);
    setProject('DS', datasetRow({ project: 'shop-bom' }));
    setConfiguration('treeCfg', { size: 'A' });
    setSequence('SEQ', null);
    setModel('MANIFEST', { assembly: { parts: parts.map(name => ({ occId: 'occ-' + name, name, componentId: 'c-' + name })) } });
    setPartNames({ version: 1, names: {}, shops: [{ id: 'rails', name: 'Linear motion' }, { id: 'bolts', name: 'Fasteners' }],
      ordering: { Rail: { shop: 'rails' }, Carriage: { shop: 'rails' }, Bolt: { shop: 'bolts' } } });
    setBuilderDocs('_delivFailures', {});
    setBuilderDocs('_deliv', { preflight: {}, bom: parts.map(name => ({ name, componentId: 'c-' + name, category: name === 'Bracket' ? 'Printed' : 'Motion', url: 'https://example.com/' + name })) });
    const host = new FakeBomElement('div');
    host.attrs.set('id', 'bomTable');
    const bom = createReaderSurfaces({ $: id => id === 'bomTable' ? host as unknown as HTMLElement : null, enterSurface() {}, exitSurface() {}, historyEnabled: false });
    await run(host, bom);
  } finally {
    Object.assign(globalThis, saved);
    setPartNames(null);
    fakeBomDocument.activeElement = null;
  }
}
const bomCategory = (host: FakeBomElement, cat: string) => must(host.querySelectorAll('details.bomcat').find(el => el.getAttribute('data-bom-cat') === cat), 'the ' + cat + ' category');
const bomShop = (host: FakeBomElement, key: string) => must(host.querySelectorAll('details.bomshop').find(el => el.getAttribute('data-bom-shop') === key), 'the ' + key + ' shop');

test('a BOM category with shops opens a disclosure per shop after its ungrouped rows, a category without shops stays one table', async () => {
  await withShopBom(async (host, bom) => {
    bom.buildBomTable();
    const motion = bomCategory(host, 'Motion');
    assert.deepEqual(motion.children.map(el => el.tagName + (el.matches('details.bomshop[open]') ? '.bomshop[open]' : '')),
      ['SUMMARY', 'TABLE', 'DETAILS.bomshop[open]', 'DETAILS.bomshop[open]'], 'ungrouped rows first, then each shop, open');
    assert.deepEqual(motion.querySelectorAll('details.bomshop').map(el => el.getAttribute('data-bom-shop')), ['Motion|rails', 'Motion|bolts']);
    const rails = bomShop(host, 'Motion|rails');
    assert.equal(rails.querySelector('.bomshop-name')?.textContent, 'Linear motion');
    assert.equal(rails.firstElementChild?.querySelector('.bccount')?.textContent, '2 distinct items · 2 parts');
    assert.deepEqual(rails.querySelectorAll('tr').map(row => row.querySelector('.bomname')?.textContent), ['Carriage', 'Rail']);
    assert.equal(bomShop(host, 'Motion|bolts').firstElementChild?.querySelector('.bccount')?.textContent, '1 distinct item · 1 part');
    assert.equal(motion.querySelector('table.bom')?.querySelectorAll('tr').length, 1, 'the ungrouped table holds the ungrouped row alone');
    assert.equal(host.querySelectorAll('tr.bomshop').length, 0, 'no shop heading row is left inside a table');
    const printed = bomCategory(host, 'Printed');
    assert.deepEqual(printed.children.map(el => el.tagName), ['SUMMARY', 'TABLE']);
    assert.equal(printed.querySelectorAll('details.bomshop').length, 0);
  });
});

test('a rebuilt BOM keeps each shop the reader shut and returns focus to the shop head that had it', async () => {
  await withShopBom(async (host, bom) => {
    bom.buildBomTable();
    bomShop(host, 'Motion|rails').open = false;
    await tick();
    const head = must(bomShop(host, 'Motion|bolts').firstElementChild, 'the bolts shop head');
    head.focus();
    bom.buildBomTable();
    const rails = bomShop(host, 'Motion|rails'), bolts = bomShop(host, 'Motion|bolts');
    assert.equal(rails.open, false, 'the shut shop stays shut');
    assert.equal(bolts.open, true, 'the other shop stays open');
    assert.ok(bolts.firstElementChild !== head, 'the table was rebuilt');
    assert.ok(fakeBomDocument.activeElement === bolts.firstElementChild, 'focus returns to the rebuilt shop head');
  });
});

test('shutting a BOM shop closes the part drawer open inside it', async () => {
  await withShopBom(async (host, bom) => {
    bom.buildBomTable();
    const rails = bomShop(host, 'Motion|rails'), toggle = must(rails.querySelector('button[data-bom-toggle]'), 'a part toggle in the shop');
    (host.listeners.click ?? []).forEach(fn => fn({ target: toggle }));
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    assert.equal(rails.querySelectorAll('tr.bomdrawer').length, 1, 'the drawer opened inside the shop');
    bomShop(host, 'Motion|bolts').open = false;
    await tick();
    assert.equal(rails.querySelectorAll('tr.bomdrawer').length, 1, 'shutting another shop leaves the drawer open');
    rails.open = false;
    await tick();
    assert.equal(rails.querySelectorAll('tr.bomdrawer').length, 0, 'shutting its shop closes the drawer');
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  });
});
