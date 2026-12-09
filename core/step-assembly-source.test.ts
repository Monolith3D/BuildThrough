// The pieces of the whole-build STEP that need no kernel: the STEP structure reader
// (core/step-assembly/step-structure.ts), the matcher (core/step-assembly/match.ts), where a linked
// subassembly file is read from, when the Download page offers the STEP, the engine notice, the
// section loops the extrusions are drawn from, the colour conversion, and the reader's missing line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import type { MatrixDocument } from './build-resolve.js';
import type { SectionProfile } from './frame-geometry.js';
import type { ConfigureGroup } from './step-assembly/adapter.js';
import { at, must } from './checked.js';
globalThis.location=({search:'',pathname:'/builder.html',hostname:'build.monolith3d.xyz',href:'https://build.monolith3d.xyz/builder'}) as unknown as Location;
const {readStepStructure,multiply,invertRigid}=await import('./step-assembly/step-structure.js');
const {partKey,fileFrame,matchParts}=await import('./step-assembly/match.js');
const {sectionCurveLoops,srgbToLinear,treeName}=await import('./step-assembly/assembler.js');
const {missingFromStats,stepFailureReason,SOURCE_MIRROR}=await import('./step-assembly/client.js');
const {setMatrix}=await import('./state-matrix.js');
const {setProject}=await import('./state-project.js');
const { datasetRow }=await import('./state-doubles.support.ts');
const read=(path:string): unknown=>JSON.parse(readFileSync(path,'utf8'));
const near=(a:readonly number[],b:readonly number[],tol=1e-9)=>a.length===b.length&&a.every((v,i)=>Math.abs(v-at(b,i))<=tol);

// ── the structure of a STEP file: names, nesting, placements, units ──
// A two-level assembly as a CAD package writes it: the plate at the root, a screw placed twice in a
// sub-assembly that is itself turned a quarter about Z and moved, in millimetres.
const stepText=`ISO-10303-21;
HEADER;
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1=PRODUCT('Root','Root','',(#90));
#2=PRODUCT_DEFINITION_FORMATION('','',#1);
#3=PRODUCT_DEFINITION('design','',#2,#91);
#4=PRODUCT('Screws','Screws','',(#90));
#5=PRODUCT_DEFINITION_FORMATION('','',#4);
#6=PRODUCT_DEFINITION('design','',#5,#91);
#7=PRODUCT('Plate','Plate','',(#90));
#8=PRODUCT_DEFINITION_FORMATION('','',#7);
#9=PRODUCT_DEFINITION('design','',#8,#91);
#10=PRODUCT('M3 screw','M3 screw','',(#90));
#11=PRODUCT_DEFINITION_FORMATION('','',#10);
#12=PRODUCT_DEFINITION('design','',#11,#91);
#20=PRODUCT_DEFINITION_SHAPE('','',#3);
#21=PRODUCT_DEFINITION_SHAPE('','',#6);
#22=PRODUCT_DEFINITION_SHAPE('','',#9);
#23=PRODUCT_DEFINITION_SHAPE('','',#12);
#30=SHAPE_REPRESENTATION('',(#60),#80);
#31=SHAPE_REPRESENTATION('',(#60),#80);
#32=SHAPE_REPRESENTATION('',(#60),#80);
#33=SHAPE_REPRESENTATION('',(#60),#80);
#34=SHAPE_DEFINITION_REPRESENTATION(#20,#30);
#35=SHAPE_DEFINITION_REPRESENTATION(#21,#31);
#36=SHAPE_DEFINITION_REPRESENTATION(#22,#32);
#37=SHAPE_DEFINITION_REPRESENTATION(#23,#33);
#40=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','Plate:1','',#3,#9,$);
#41=NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','_Screws:1','',#3,#6,$);
#42=NEXT_ASSEMBLY_USAGE_OCCURRENCE('3','M3 screw:1','',#6,#12,$);
#43=NEXT_ASSEMBLY_USAGE_OCCURRENCE('4','M3 screw:2','',#6,#12,$);
#44=PRODUCT_DEFINITION_SHAPE('','',#40);
#45=PRODUCT_DEFINITION_SHAPE('','',#41);
#46=PRODUCT_DEFINITION_SHAPE('','',#42);
#47=PRODUCT_DEFINITION_SHAPE('','',#43);
#50=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#55,#44);
#51=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#56,#45);
#52=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#57,#46);
#53=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#58,#47);
#55=(REPRESENTATION_RELATIONSHIP('','',#32,#30)REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#70)SHAPE_REPRESENTATION_RELATIONSHIP());
#56=(REPRESENTATION_RELATIONSHIP('','',#31,#30)REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#71)SHAPE_REPRESENTATION_RELATIONSHIP());
#57=(REPRESENTATION_RELATIONSHIP('','',#33,#31)REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#72)SHAPE_REPRESENTATION_RELATIONSHIP());
#58=(REPRESENTATION_RELATIONSHIP('','',#33,#31)REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#73)SHAPE_REPRESENTATION_RELATIONSHIP());
#60=AXIS2_PLACEMENT_3D('',#61,#62,#63);
#61=CARTESIAN_POINT('',(0.,0.,0.));
#62=DIRECTION('',(0.,0.,1.));
#63=DIRECTION('',(1.,0.,0.));
#64=AXIS2_PLACEMENT_3D('',#65,#62,#66);
#65=CARTESIAN_POINT('',(100.,0.,5.));
#66=DIRECTION('',(0.,1.,0.));
#67=AXIS2_PLACEMENT_3D('',#68,#62,#63);
#68=CARTESIAN_POINT('',(10.,0.,0.));
#69=AXIS2_PLACEMENT_3D('',#74,#62,#63);
#74=CARTESIAN_POINT('',(20.,0.,0.));
#70=ITEM_DEFINED_TRANSFORMATION('','',#60,#60);
#71=ITEM_DEFINED_TRANSFORMATION('','',#60,#64);
#72=ITEM_DEFINED_TRANSFORMATION('','',#60,#67);
#73=ITEM_DEFINED_TRANSFORMATION('','',#60,#69);
#80=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#81))REPRESENTATION_CONTEXT('',''));
#81=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#90=PRODUCT_CONTEXT('',#92,'mechanical');
#91=PRODUCT_DEFINITION_CONTEXT('part definition',#92,'design');
#92=APPLICATION_CONTEXT('automotive design');
ENDSEC;
END-ISO-10303-21;
`;

test('the structure of a STEP file: names, nesting, placements, units', () => {
  const structure=readStepStructure(stepText);
  assert.equal(structure.unitMm,1,'millimetres');
  const leaves=Object.fromEntries(structure.leaves.map(leaf=>[leaf.names.join(' > '),leaf]));
  const leaf=(path:string)=>must(leaves[path],path);
  assert.deepEqual(Object.keys(leaves).sort(),['Plate:1','_Screws:1 > M3 screw:1','_Screws:1 > M3 screw:2'],'every part occurrence by its instance path');
  assert.ok(near(leaf('Plate:1').matrix,[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]));
  // The sub-assembly turns a quarter about Z and sits at (100,0,5): a screw 10 mm along its X lands at (100,10,5).
  assert.ok(near(leaf('_Screws:1 > M3 screw:1').matrix,[0,-1,0,100,1,0,0,10,0,0,1,5,0,0,0,1]),JSON.stringify(leaf('_Screws:1 > M3 screw:1').matrix));
  assert.ok(near(leaf('_Screws:1 > M3 screw:2').matrix,[0,-1,0,100,1,0,0,20,0,0,1,5,0,0,0,1]));
  assert.equal(leaf('_Screws:1 > M3 screw:1').definition,12,'the part\'s own product definition');
  assert.equal(leaf('_Screws:1 > M3 screw:1').rank,12,'and its rank in the model: the twelfth entity');
  // Metres scale placements to millimetres.
  const metres=readStepStructure(stepText.replace('SI_UNIT(.MILLI.,.METRE.)','SI_UNIT($,.METRE.)'));
  assert.equal(metres.unitMm,1000);
  assert.equal(must(metres.leaves.find(l=>l.names.at(-1)==='M3 screw:1'),'M3 screw:1 in metres').matrix[3],100000);
  assert.throws(()=>readStepStructure('not a step file'),/no DATA section/);
  // Rigid inverse.
  const m=[0,-1,0,100,1,0,0,10,0,0,1,5,0,0,0,1];
  assert.ok(near(multiply(m,invertRigid(m)),[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]));
});

// ── one name per part, and matching a file to the build ──
test('one name per part, and matching a file to the build', () => {
  assert.equal(partKey('F695 flanged bearing__geo_cc0c45e9'),'f695 flanged bearing');
  assert.equal(partKey('_M3x8 SHCS (1):4'),'_m3x8 shcs');
  assert.equal(partKey('GT2 20T 9mm pulley de-hubbed '),'gt2 20t 9mm pulley de-hubbed');
  assert.equal(treeName('_Sheet_metal_FL_9mm_front_left_motor_mount:1'),'Sheet metal FL 9mm front left motor mount');
  // A file exported turned half a turn about Z and moved: its frame is found, and each part lands on its own.
  const frameTrue=[-1,0,0,50,0,-1,0,20,0,0,1,0,0,0,0,1];
  const file=[{key:'plate',matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]},{key:'screw',matrix:[1,0,0,10,0,1,0,5,0,0,1,0,0,0,0,1]},
    {key:'screw',matrix:[1,0,0,30,0,1,0,5,0,0,1,0,0,0,0,1]},{key:'old nut',matrix:[1,0,0,80,0,1,0,0,0,0,1,0,0,0,0,1]},
    {key:'renamed spacer',matrix:[1,0,0,5,0,1,0,15,0,0,1,0,0,0,0,1]}];
  const build=[...file.filter(p=>p.key!=='old nut').map(p=>({key:p.key==='renamed spacer'?'spacer (8mm od)':p.key,matrix:multiply(frameTrue,p.matrix)})),
    {key:'screw',matrix:[1,0,0,500,0,1,0,0,0,0,1,0,0,0,0,1]}];
  const found=fileFrame(file,build);
  assert.ok(near(must(found.matrix,'the file frame'),frameTrue,1e-9),'the frame');
  assert.equal(found.score,3,'plate and both screws land on same-named parts');
  assert.deepEqual(matchParts(file,build,must(found.matrix,'the file frame')),[0,1,2,-1,3],'each to its own; the part the build lacks unmatched; a renamed part at exactly its pose matched');
  // A file whose every part repeats still finds its frame from the rarest.
  const flat=[0,1,2,3].flatMap(i=>[{key:'joint',matrix:[1,0,0,100*i,0,1,0,0,0,0,1,0,0,0,0,1]},{key:'screw',matrix:[1,0,0,100*i+5,0,1,0,0,0,0,1,0,0,0,0,1]},{key:'screw',matrix:[1,0,0,100*i-5,0,1,0,0,0,0,1,0,0,0,0,1]}]);
  assert.equal(fileFrame(flat,flat).score,12,'all four corners');
  // A small file of parts all alike (a rear extrusion's eight T-nuts) finds its frame among many same-named parts.
  const nuts=[0,1,2,3].map(i=>({key:'t-nut',matrix:[1,0,0,50*i,0,1,0,0,0,0,1,0,0,0,0,1]}));
  const crowd=[...Array<undefined>(40)].map((_,i)=>({key:'t-nut',matrix:[1,0,0,1000+7*i,0,1,0,300,0,0,1,0,0,0,0,1]}));
  const shifted=nuts.map(n=>({key:'t-nut',matrix:multiply(frameTrue,n.matrix)}));
  assert.equal(fileFrame(nuts,[...crowd,...shifted]).score,4,'every T-nut lands, although the first eight candidates are elsewhere');
});

// ── the sections the extrusions and rails are drawn from close into loops ──
test('the sections the extrusions and rails are drawn from close into loops', () => {
  for(const id of ['2020','rail-9','rail-12']){
    const loops=sectionCurveLoops(read(`tests/fixtures/frame/${id}.profile.json`) as SectionProfile);
    assert.ok(loops.length>=1,id+' closes');
  }
  assert.ok(Math.abs(srgbToLinear(0.5)-0.2140411)<1e-6);
  assert.equal(srgbToLinear(0),0);assert.equal(srgbToLinear(1),1);
});

// ── what the file lacks stays internal: it is counted, never written to the page ──
test('what the file lacks stays internal', () => {
  const stats={sources:[{url:SOURCE_MIRROR+'ExampleOrg/Hardware_Kits/main/CAD/a.step',label:'Kit front mount',error:'it is not published (HTTP 404)'},
    {url:SOURCE_MIRROR+'ExampleOrg/Project_CAD/main/CAD/b.step',label:'X endstop'}],unplaced:[0,1,2]};
  const parts=[{name:'Mount-A',shown:true,file:SOURCE_MIRROR+'ExampleOrg/Hardware_Kits/main/CAD/a.step'},{name:'MGN12H',shown:true},{name:'MGN12H',shown:true}];
  const missing=missingFromStats(stats as Parameters<typeof missingFromStats>[0],parts,'ExampleOrg/Hardware_Kits');
  assert.deepEqual(missing.map(m=>[m.what,m.kit??null,m.count??null]),[['Kit front mount',true,null],['MGN12H',null,2]],'a part of an unread file is named by its file, not one by one');
  const neutral=missingFromStats(stats as Parameters<typeof missingFromStats>[0],parts);
  assert.deepEqual(neutral.map(m=>[m.what,m.kit??null,m.count??null]),[['Kit front mount',false,null],['MGN12H',null,2]],'without kitRepository declared, no source is tagged as a kit');
  // A rail fastener whose file part fits no registration onto the mesh Configure draws is left out and named.
  const unfit=missingFromStats({...stats,unplaced:[] as number[],unfitted:[3,4]} as Parameters<typeof missingFromStats>[0],[...parts,{name:'M3 2020 drop-in T-nut',shown:true},{name:'M3 2020 drop-in T-nut',shown:true}],'ExampleOrg/Hardware_Kits');
  assert.deepEqual(unfit.filter(m=>m.count).map(m=>[m.what,m.count,/shape the Builder draws/.test(m.reason)]),[['M3 2020 drop-in T-nut',2,true]],'a fastener that fits no file part is named, never drawn askew');
});

// ── why the whole-build STEP is not in the zip, in a reader's words ──
// The package used to say only that the STEP could not be made. The reason is kept now, but a file
// name, a path or an address is developer detail and is reduced to what happened.
test('a STEP failure keeps its reason without developer detail',()=>{
  assert.equal(stepFailureReason(new Error('Open a build first.')),'Open a build first.','a reader message passes through');
  assert.equal(stepFailureReason(new Error('The geometry kernel could not be downloaded (HTTP 503).')),'The geometry kernel could not be downloaded (HTTP 503).');
  assert.equal(stepFailureReason(new Error('a rail came out as 2 solids')),'A rail came out as 2 solids.','a bare clause reads as a sentence');
  assert.equal(stepFailureReason(new Error('step_seats.json HTTP 404')),'A file it needs could not be downloaded (HTTP 404).','a file name is replaced, its status kept');
  assert.equal(stepFailureReason(new Error('sizing.json has an invalid shape')),'A file it needs could not be read.');
  assert.equal(stepFailureReason(new Error('fetch failed for https://raw.githubusercontent.com/x/y/main/a.step')),'A file it needs could not be read.','an address never reaches the page');
  assert.equal(stepFailureReason(new Error('C:\\Users\\someone\\cache missing')),'A file it needs could not be read.','nor a local path');
  assert.equal(stepFailureReason(''),'The STEP file could not be made.','an empty failure still says something');
  const client=readFileSync(new URL('./step-assembly/client.ts',import.meta.url),'utf8');
  assert.doesNotMatch(client,/let busy=|if\(busy\)/,'the package download holds the only busy flag');
  assert.doesNotMatch(client,/smart_objects\.json'\)\.catch\(\(\)=>null\)/,'a smart-objects file that fails is not read as a project without belts');
  assert.match(client,/if\(response\.status===404\) return null;/,'only an absent smart-objects file means none');
});

test('instantiateKernel rejects promptly when WebAssembly.instantiate fails instead of hanging', async () => {
  const { instantiateKernel } = await import('./step-assembly/kernel.js');
  const savedInstantiate = WebAssembly.instantiate;
  WebAssembly.instantiate = (): Promise<never> => Promise.reject(new Error('wasm instantiate boom'));
  try {
    const compiled = {
      module: {} as WebAssembly.Module,
      factory: (opts: { instantiateWasm?: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => object }) => {
        opts.instantiateWasm?.({}, () => {});
        // Emscripten's factory stays pending forever unless `done` is called.
        return new Promise<never>(() => {});
      },
      timings: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: false, wasmBytes: 0 },
    };
    const outcome = await Promise.race([
      instantiateKernel(compiled).then(() => 'resolved', (error: unknown) => error),
      new Promise<string>(resolve => setTimeout(() => resolve('hung'), 300)),
    ]);
    assert.ok(outcome instanceof Error, 'rejected promptly rather than hanging: ' + String(outcome));
    assert.match(outcome.message, /wasm instantiate boom/);
  } finally {
    WebAssembly.instantiate = savedInstantiate;
  }
});

test('assembleBuildStep locks its filename snapshot across mid-download build switches and retires a stuck worker on timeout or abort', async () => {
  const { assembleBuildStep, captureStepAssemblyContext } = await import('./step-assembly/client.js');
  const { setConfiguration } = await import('./state-configuration.js');
  const { setModel } = await import('./state-model.js');
  const { setSequence } = await import('./state-sequence.js');
  const savedWorker = globalThis.Worker;
  const savedFetch = globalThis.fetch;
  const workers: Array<{
    onmessage: ((event: MessageEvent<Record<string, unknown>>) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
    posted: Record<string, unknown>[];
    terminated: boolean;
    postMessage: (msg: Record<string, unknown>) => void;
    terminate: () => void;
  }> = [];
  class FakeWorker {
    onmessage: ((event: MessageEvent<Record<string, unknown>>) => void) | null = null;
    onerror: ((event: ErrorEvent) => void) | null = null;
    posted: Record<string, unknown>[] = [];
    terminated = false;
    constructor() { workers.push(this); }
    postMessage(msg: Record<string, unknown>): void { this.posted.push(msg); }
    terminate(): void { this.terminated = true; }
  }
  globalThis.Worker = FakeWorker as unknown as typeof Worker;
  globalThis.fetch = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
  try {
    globalThis.location = ({ search: '', pathname: '/builder.html', hostname: 'localhost', href: 'http://localhost:8785/builder.html' }) as unknown as Location;
    const matrix: MatrixDocument = {
      schema: 2,
      axes: [{ id: 'size', label: 'Size', values: [{ code: 'A', label: 'A', default: true }, { code: 'B', label: 'B' }] }],
      rows: [
        { id: 'row-a', name: 'Station A', section: 'Mount', cells: { size: { A: 'need', B: 'out' } }, occurrences: ['occ-a'], files: [{ url: 'files/STEP/a.step' }] },
        { id: 'row-b', name: 'Station B', section: 'Mount', cells: { size: { A: 'out', B: 'need' } }, occurrences: ['occ-b'], files: [{ url: 'files/STEP/b.step' }] },
      ],
    } as unknown as MatrixDocument;
    setMatrix('MAT', matrix);
    setProject('DS', datasetRow({ project: 'snap-proj', base: 'variants/projects/snap-proj/', stepAdapter: 'station-files' }));
    setProject('projKey', 'snap-proj');
    setProject('dsKey', 'snap-proj');
    setConfiguration('treeCfg', { size: 'A' });
    setModel('registry', new Map());
    setModel('MANIFEST', null);
    setModel('smartObjectDescriptors', null);
    setSequence('SEQ', null);
    const hiddenGroup: ConfigureGroup = { id: 'g', cfgExclude: true };
    assert.equal(hiddenGroup.cfgExclude, true);

    // 1. Pre-await context capture: switching Build A -> B (including replacing MATRIX_STATE.MAT and PROJECT_STATE.DS) still assembles Build A's STEP source.
    const snapshotA = must(captureStepAssemblyContext(), 'captured Build A STEP context');
    setConfiguration('treeCfg', { size: 'B' });
    const otherMatrix: MatrixDocument = {
      schema: 2,
      axes: [{ id: 'size', label: 'Size', values: [{ code: 'B', label: 'B', default: true }] }],
      rows: [
        { id: 'row-b', name: 'Station B', section: 'Mount', cells: { size: { B: 'need' } }, occurrences: ['occ-b'], files: [{ url: 'files/STEP/other-project.step' }] },
      ],
    } as unknown as MatrixDocument;
    setMatrix('MAT', otherMatrix);
    setProject('DS', datasetRow({ project: 'other-proj', base: 'variants/projects/other-proj/', stepAdapter: 'station-files' }));
    setProject('projKey', 'other-proj');
    const jobA = assembleBuildStep(() => {}, { snapshot: snapshotA });
    await new Promise(resolve => setTimeout(resolve, 10));
    const activeWorker = must(workers.at(-1), 'the STEP worker');
    assert.equal(activeWorker.posted.length, 1);
    const postedA = at(activeWorker.posted, 0);
    const jobId = Number(postedA.id);
    const sourcesA = ((postedA.input as { sources?: Array<{ url?: string }> } | undefined)?.sources ?? []).map(s => String(s.url ?? ''));
    assert.ok(sourcesA.some(url => url.endsWith('/files/STEP/a.step')), 'worker receives Build A STEP source: ' + JSON.stringify(sourcesA));
    assert.ok(!sourcesA.some(url => url.endsWith('/files/STEP/b.step') || url.endsWith('/files/STEP/other-project.step')), 'worker does not receive Build B STEP source: ' + JSON.stringify(sourcesA));
    activeWorker.onmessage?.({
      data: {
        type: 'done', id: jobId, step: new Uint8Array([1, 2, 3]),
        stats: { sources: [], placedFromFiles: 1, placedReused: 0, unplaced: [], generated: [] },
        kernel: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: true, wasmBytes: 0, cold: false, instanceMs: 0 },
      },
    } as unknown as MessageEvent<Record<string, unknown>>);
    const assembled = await jobA;
    assert.match(assembled.fileName, /-A\.step$/, 'STEP filename stays Build A after switching to Build B before assembleBuildStep');

    // 1b. Frame adapter snapshot isolation: mutating cfgSize, MATRIX_STATE.MAT, and PROJECT_STATE.DS after capture preserves the captured 250x250 frame build.
    const frameMatrix: MatrixDocument = {
      schema: 2,
      axes: [{ id: 'with_gantry', label: 'Gantry', values: [{ code: 'N', label: 'No', default: true }] }],
      dimensions: [
        { id: 'build_x', label: 'X', min: 200, max: 400, step: 50, default: 250 },
        { id: 'build_y', label: 'Y', min: 200, max: 400, step: 50, default: 250 },
        { id: 'build_z', label: 'Z', min: 200, max: 400, step: 50, default: 250 },
      ],
      rows: [],
    } as unknown as MatrixDocument;
    const profile2020 = read('tests/fixtures/frame/2020.profile.json');
    globalThis.fetch = (async (url: string | URL) => {
      const text = String(url);
      if (text.endsWith('.profile.json')) return { ok: true, status: 200, json: async () => profile2020 };
      if (text.endsWith('frame-hardware.json')) return { ok: true, status: 200, json: async () => ({ parts: {} }) };
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;
    setMatrix('MAT', frameMatrix);
    setProject('DS', datasetRow({ project: 'frame-snap', base: 'variants/projects/frame-snap/', generated: 'frame' }));
    setProject('projKey', 'frame-snap');
    setProject('dsKey', 'frame-snap');
    setConfiguration('treeCfg', { with_gantry: 'N' });
    setConfiguration('cfgSize', { build_x: 250, build_y: 250, build_z: 250 });
    const frameSnapshot = must(captureStepAssemblyContext(), 'captured 250x250 frame STEP context');
    setConfiguration('cfgSize', { build_x: 400, build_y: 400, build_z: 400 });
    setMatrix('MAT', otherMatrix);
    setProject('DS', datasetRow({ project: 'other-proj', base: 'variants/projects/other-proj/', stepAdapter: 'station-files' }));
    setProject('projKey', 'other-proj');
    const frameJob = assembleBuildStep(() => {}, { snapshot: frameSnapshot });
    await new Promise(resolve => setTimeout(resolve, 10));
    const framePosted = at(activeWorker.posted, 1);
    const frameJobId = Number(framePosted.id);
    assert.match(String((framePosted.input as { name?: string } | undefined)?.name ?? ''), /250 x 250/, 'frame worker receives captured 250x250 size');
    activeWorker.onmessage?.({
      data: {
        type: 'done', id: frameJobId, step: new Uint8Array([4, 5, 6]),
        stats: { sources: [], placedFromFiles: 0, placedReused: 0, unplaced: [], generated: [] },
        kernel: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: true, wasmBytes: 0, cold: false, instanceMs: 0 },
      },
    } as unknown as MessageEvent<Record<string, unknown>>);
    const frameAssembled = await frameJob;
    assert.deepEqual(frameAssembled.size, { x: 250, y: 250 }, 'assembled frame STEP keeps captured 250x250 size');

    // 1c. Part-library membership snapshot isolation: clearing MATRIX_STATE.MAT during cad_sources.json fetch still excludes occ-b.
    const identityM = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    setMatrix('MAT', matrix);
    setProject('DS', datasetRow({ project: 'partlib-snap', base: 'variants/projects/partlib-snap/', stepAdapter: 'part-library' }));
    setProject('projKey', 'partlib-snap');
    setProject('dsKey', 'partlib-snap');
    setConfiguration('treeCfg', { size: 'A' });
    setModel('MANIFEST', {
      assembly: {
        parts: [
          { occId: 'occ-a', comp: 'PartA', path: 'Root+PartA:1', m: identityM },
          { occId: 'occ-b', comp: 'PartB', path: 'Root+PartB:1', m: identityM },
        ],
      },
    });
    const partLibSnap = must(captureStepAssemblyContext(), 'captured part-library STEP context');
    globalThis.fetch = (async (url: string | URL) => {
      const text = String(url);
      if (text.endsWith('cad_sources.json')) {
        // Simulate a project switch clearing live matrix/model while cad_sources.json is in flight.
        setMatrix('MAT', null);
        setModel('MANIFEST', null);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            files: { a: { name: 'a.step' }, b: { name: 'b.step' } },
            occurrences: { 'occ-a': { file: 'a', part: true }, 'occ-b': { file: 'b', part: true } },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const partLibJob = assembleBuildStep(() => {}, { snapshot: partLibSnap });
    await new Promise(resolve => setTimeout(resolve, 10));
    const partLibPosted = at(activeWorker.posted, 2);
    const partLibJobId = Number(partLibPosted.id);
    const partLibSources = ((partLibPosted.input as { sources?: Array<{ url?: string }> } | undefined)?.sources ?? []).map(s => String(s.url ?? ''));
    assert.ok(partLibSources.some(url => url.endsWith('/files/STEP-parts/a.step')), 'part-library exports included a.step: ' + JSON.stringify(partLibSources));
    assert.ok(!partLibSources.some(url => url.endsWith('/files/STEP-parts/b.step')), 'part-library excludes out-of-build b.step even after matrix clear: ' + JSON.stringify(partLibSources));
    activeWorker.onmessage?.({
      data: {
        type: 'done', id: partLibJobId, step: new Uint8Array([7, 8, 9]),
        stats: { sources: [], placedFromFiles: 1, placedReused: 0, unplaced: [], generated: [] },
        kernel: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: true, wasmBytes: 0, cold: false, instanceMs: 0 },
      },
    } as unknown as MessageEvent<Record<string, unknown>>);
    await partLibJob;

    // Restore station-files state and fetch mock for timeout/abort checks.
    globalThis.fetch = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
    setMatrix('MAT', matrix);
    setProject('DS', datasetRow({ project: 'snap-proj', base: 'variants/projects/snap-proj/', stepAdapter: 'station-files' }));
    setProject('projKey', 'snap-proj');
    setProject('dsKey', 'snap-proj');

    // 2. Timeout retires a stuck worker promptly.
    setConfiguration('treeCfg', { size: 'A' });
    setConfiguration('cfgSize', {});
    const stuck = assembleBuildStep(() => {}, { timeoutMs: 25 });
    await assert.rejects(stuck, /took too long/);
    assert.equal(activeWorker.terminated, true, 'stuck worker is terminated on timeout');

    // 3. AbortSignal retires the worker promptly.
    const ac = new AbortController();
    const aborted = assembleBuildStep(() => {}, { signal: ac.signal, timeoutMs: 5000 });
    await new Promise(resolve => setTimeout(resolve, 10));
    const secondWorker = must(workers.at(-1), 'the fresh STEP worker');
    assert.notEqual(secondWorker, activeWorker, 'a fresh worker is spawned after retirement');
    ac.abort();
    await assert.rejects(aborted, /cancelled/);
    assert.equal(secondWorker.terminated, true, 'worker is terminated on abort');
  } finally {
    globalThis.Worker = savedWorker;
    globalThis.fetch = savedFetch;
  }
});
