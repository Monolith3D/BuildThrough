// The Builder loads a durable decision tree: it never seeds a missing one or reconciles a stale one.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
globalThis.localStorage=({getItem(){return null;},setItem(){},removeItem(){}}) as unknown as Storage;

const { setConfiguration }=await import('./state-configuration.js');
const { MATRIX_STATE, setMatrix }=await import('./state-matrix.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { PROJECT_STATE, setProject }=await import('./state-project.js');
const { SEQUENCE_STATE, setSequence }=await import('./state-sequence.js');
const { setBuilderDocs }=await import('./state-builder-docs.js');
const { datasetRow }=await import('./state-doubles.support.ts');
const { buildSpecFromMatrix, loadMatrix }=await import('./build-resolve.js');
const { seedMatrixFromManifest }=await import('./matrix-seed.js');
const { must }=await import('./checked.js');
const { occurrenceRegistryKey: occurrenceKey }=await import('./util.js');

const manifest={
  'sample:1':{parts:[
    {occId:'occ_body',rel:['_I_Core:1','Main_module:1','body:1']}
  ]}
};

function eq(actual:unknown, expected:unknown, msg:string){
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);
}

// A whole decision matrix. `drive` offers both codes because the option row answers with '2':
// validateMatrixDocument refuses an option row naming a code its own field does not offer.
function matrix(): import('./matrix-seed.js').SeedMatrixDocument{
  return {
    version:7,
    axes:[
      {id:'drive', label:'Drive', values:[{code:'A', label:'A', default:true}, {code:'2', label:'2WD'}]}
    ],
    sections:[{id:'main', label:'Main'}],
    rows:[
      {id:'opt_drive_2', kind:'option', optAxis:'drive', optCode:'2', cells:{drive:{A:'out'}}},
      {id:'sub_a', name:'Sub A', cells:{}}
    ]
  };
}

function reset(){
  setProject('DS', datasetRow({seq:'sample',matrix:'variants/projects/sample/decision_matrix.json'}));
  setModel('MANIFEST', manifest);
  setMatrix('MAT', null);
  setModel('VARIANT_INDEX', []);
  setConfiguration('treeCfg', {});
}

test('Builder refuses to synthesize a missing decision tree', async () => {
  reset();
  globalThis.fetch=(async()=>({ok:false,status:404,json:async()=>({})})) as unknown as typeof globalThis.fetch;
  let missing='';
  try{ await loadMatrix(); }catch(error){ missing=String((error as Error|null)?.message||error); }
  if(!missing.includes('Decision tree is missing')) throw new Error('Builder synthesized a missing matrix: '+missing);
});

test('Builder refuses a stale decision tree', async () => {
  reset();
  globalThis.fetch=(async (url:string)=>{
    if(String(url).includes('decision_matrix.json')) return {ok:true,status:200,json:async()=>({version:1,axes:[],sections:[],rows:[]})};
    return {ok:true,status:200,json:async()=>({ok:true,doc:null})};
  }) as unknown as typeof globalThis.fetch;
  let stale='';
  try{ await loadMatrix(); }catch(error){ stale=String((error as Error|null)?.message||error); }
  if(!stale.includes('out of date with the imported assembly')) throw new Error('Builder reconciled a stale matrix in memory: '+stale);
});

test('concurrent loads share one decision tree download', async () => {
  // Two Builder surfaces race the `!ST.MAT` guard on a cold session; the tree is
  // one download, not two.
  reset();
  setModel('MANIFEST', {});
  let matrixFetches=0;
  globalThis.fetch=(async (url:string)=>{
    if(String(url).includes('decision_matrix.json')){
      matrixFetches++;
      await new Promise(done=>setImmediate(done));
      return {ok:true,status:200,json:async()=>matrix()};
    }
    return {ok:true,status:200,json:async()=>({ok:true,doc:null})};
  }) as unknown as typeof globalThis.fetch;
  const [routeLoad,tileLoad]=await Promise.all([loadMatrix(),loadMatrix()]);
  if(matrixFetches!==1) throw new Error('concurrent loadMatrix calls fetched the decision tree '+matrixFetches+' times');
  if(routeLoad!==tileLoad) throw new Error('concurrent loadMatrix calls resolved to different documents');
  await loadMatrix();
  if((matrixFetches as number)!==2) throw new Error('a later loadMatrix reused a settled in-flight request');
});

test('a build spec over an imported tree selects exact occurrence rows', () => {
  const imported={
    'project:1':{parts:[
      {occId:'heater_body', rel:['_I_100W_Heaters:1','100W_heater:1','body:1']},
      {occId:'heater_hardware', rel:['_I_100W_Heaters:1','100W_mount_hardware:1','bolt:1']}
    ]}
  };
  // The tree the page holds, read at call time.
  const loadedMatrix=()=>must(MATRIX_STATE.MAT,'loaded decision tree');
  try{
    setMatrix('MAT', seedMatrixFromManifest(imported));
    const heaterRow=must(loadedMatrix().rows.find(row=>row.name==='100W heater'),'100W heater row');
    const hardwareRow=must(loadedMatrix().rows.find(row=>row.name==='100W mount hardware'),'100W mount hardware row');
    heaterRow.cells={fit:{heater:'need'}};
    hardwareRow.cells={fit:{heater:'out'}};
    heaterRow.source='project:1';
    hardwareRow.source='project:1';
    setModel('variants', [{vi:0,vkey:'project:1',label:'project:1'}]);
    setModel('registry', new Map([
      ['occ|heater_body',{meshes:[],members:new Set([0])}],
      ['occ|heater_hardware',{meshes:[],members:new Set([0])}],
    ]));
    loadedMatrix().axes=[{id:'fit', values:[{code:'heater', default:true},{code:'hardware'}]}];
    const spec=must(buildSpecFromMatrix({fit:'heater'}),'build spec');
    eq([...must(spec.keep,'keep census')], ['occ|heater_body'], 'exact occurrence rows do not expand back to every part in their shared imported variant');
    eq(spec.config, {fit:'heater'}, 'matrix build spec preserves native option identity for step applicability');

    loadedMatrix().axes=[
      {id:'shape', values:[{code:'round', default:true},{code:'square'}]},
      {id:'joint', values:[{code:'fixed', default:true},{code:'hinged'}]}
    ];
    loadedMatrix().rows=[
      {id:'opt_shape_square', kind:'option', optAxis:'shape', optCode:'square', cells:{joint:{fixed:'out',hinged:'out'}}},
      {id:'fixed_package', name:'Fixed package', occurrences:['heater_body'], cells:{joint:{fixed:'need',hinged:'out'}}},
      {id:'hinged_package', name:'Hinged package', occurrences:['heater_hardware'], cells:{joint:{fixed:'out',hinged:'need'}}}
    ];
    const inactiveSpec=must(buildSpecFromMatrix({shape:'square',joint:'hinged'}),'build spec');
    eq(inactiveSpec.config, {shape:'square',joint:'fixed'}, 'inactive option fields canonicalize to their declared default before row selection');
    eq(inactiveSpec.rows, ['fixed_package'], 'canonical inactive defaults select exactly one established matrix row');
    eq([...must(inactiveSpec.keep,'keep census')], ['occ|heater_body'], 'inactive fields retain deterministic occurrence resolution');
  } finally {
    setMatrix('MAT', null);
    setModel('registry', new Map());
    setModel('variants', []);
  }
});

test('a manifest fetched for a project the page no longer holds is not installed', async () => {
  const originalFetch=globalThis.fetch;
  const first=datasetRow({matrix:'variants/projects/matrix-test/decision_matrix.json',manifest:'variants/projects/matrix-test/manifest.json',seq:'matrix-test'});
  const second=datasetRow({id:'other',matrix:'variants/projects/other/decision_matrix.json',manifest:'variants/projects/other/manifest.json',seq:'other'});
  // Deliberately partial: the loader reads only `ok`, `status` and `json()`. The manifest answer
  // arrives after another project was loaded in place.
  globalThis.fetch=(((async (url:string)=>{
    if(String(url).endsWith('decision_matrix.json')) return {ok:true, status:200, json:async()=>matrix()};
    setProject('DS', second);
    return {ok:true, status:200, json:async()=>({'project:1':{parts:[{occId:'a', rel:['A:1','a:1']}]}})};
  }) as unknown) as typeof globalThis.fetch);
  try{
    setProject('DS', first);
    setModel('MANIFEST', null);
    setMatrix('MAT', null);
    await assert.rejects(loadMatrix(), /Manifest load superseded/);
    eq(MODEL_STATE.MANIFEST, null, 'the stale manifest is not installed over the loaded project');
    eq(MATRIX_STATE.MAT, null, 'no tree is installed with it');
  } finally {
    globalThis.fetch=originalFetch;
    Reflect.set(PROJECT_STATE,'DS',null);
    setModel('MANIFEST', null);
    setMatrix('MAT', null);
  }
});

test('a decision tree fetched for a project the page no longer holds installs nothing', async () => {
  const originalFetch=globalThis.fetch;
  const first=datasetRow({matrix:'variants/projects/matrix-test/decision_matrix.json',manifest:'variants/projects/matrix-test/manifest.json',seq:'matrix-test'});
  const second=datasetRow({id:'other',matrix:'variants/projects/other/decision_matrix.json',manifest:'variants/projects/other/manifest.json',seq:'other'});
  // Deliberately partial: the loader reads only `ok`, `status` and `json()`. The tree arrives after
  // another project was loaded in place.
  globalThis.fetch=(((async ()=>{
    setProject('DS', second);
    return {ok:true, status:200, json:async()=>matrix()};
  }) as unknown) as typeof globalThis.fetch);
  try{
    setProject('DS', first);
    setModel('MANIFEST', {'project:1':{parts:[]}});
    setMatrix('MAT', null);
    setSequence('SEQ', null);
    setSequence('seqRev', 3);
    await assert.rejects(loadMatrix(), /Decision tree load superseded/);
    eq(MATRIX_STATE.MAT, null, 'the stale tree is not installed over the loaded project');
    eq(SEQUENCE_STATE.seqRev, 3, 'no carried sequence refresh runs for it');
  } finally {
    globalThis.fetch=originalFetch;
    Reflect.set(PROJECT_STATE,'DS',null);
    setModel('MANIFEST', null);
    setMatrix('MAT', null);
    setBuilderDocs('FORM', null);
  }
});

test('validateMatrixDocument checks fromDimensions, snap and conditional dimension bounds', async () => {
  const { validateMatrixDocument } = await import('./matrix-document.js');
  const base = {
    version: 1,
    axes: [
      { id: 'with_mod', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'size', fromDimensions: ['bx', 'by'], values: [{ code: '300X300', default: true }] },
    ],
    dimensions: [
      { id: 'bx', min: 150, max: 500, step: 10, default: 300, snap: false, bounds: [{ when: { with_mod: ['Y'] }, min: 250, max: 350, step: 50, snap: true }] },
      { id: 'by', min: 150, max: 500, step: 10, default: 300 },
    ],
    sections: [],
    rows: [],
  };
  assert.deepEqual(validateMatrixDocument(base), []);
  const badRef = structuredClone(base) as Record<string, unknown>;
  (badRef.axes as Array<Record<string, unknown>>)[1] = { id: 'size', fromDimensions: ['bx', 'missing'], values: [{ code: '300x300', default: true }, { code: '300' }] };
  const refProblems = validateMatrixDocument(badRef);
  assert.ok(refProblems.some(p => p.includes('names no size the tree declares')));
  assert.ok(refProblems.filter(p => p.includes('size-keyed code must be 2 numbers joined by uppercase X')).length === 2);
  const badBounds = structuredClone(base) as Record<string, unknown>;
  (badBounds.dimensions as Array<Record<string, unknown>>)[0] = {
    id: 'bx', min: 150, max: 500, step: 10, default: 300,
    bounds: [
      { when: {}, min: 100, max: 600, step: 0, snap: 'yes' },
      { when: { with_mod: ['Y'] }, min: 350, max: 250 },
    ],
  };
  const problems = validateMatrixDocument(badBounds);
  assert.ok(problems.some(p => p.includes('must name at least one field condition')));
  assert.ok(problems.some(p => p.includes('must be within the dimension min')));
  assert.ok(problems.some(p => p.includes('must be within the dimension max')));
  assert.ok(problems.some(p => p.includes('must be above zero')));
  assert.ok(problems.some(p => p.includes('must be true or false')));
  assert.ok(problems.some(p => p.includes('must not exceed max')));
});

test('loadMatrix carries selector sizes through conditional bounds and keeps unstored size specs alive', async () => {
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const { CONFIGURATION_STATE } = await import('./state-configuration.js');
  const originalFetch = globalThis.fetch;
  const doc = {
    version: 1,
    axes: [
      { id: 'with_mod', values: [{ code: 'Y' }, { code: 'N', default: true }] },
      { id: 'size', fromDimensions: ['bx'], values: [{ code: '300', default: true }] },
    ],
    dimensions: [
      { id: 'bx', min: 150, max: 500, step: 10, default: 300, bounds: [{ when: { with_mod: ['Y'] }, min: 250, max: 350, step: 50, snap: true }] },
    ],
    sections: [],
    rows: [{ id: 'r300', name: 'R300', occurrences: ['occ_body'], cells: { size: { '300': 'need' } } }],
  };
  globalThis.fetch = (async (url: string) => {
    if (String(url).includes('decision_matrix.json')) return { ok: true, status: 200, json: async () => doc };
    return { ok: true, status: 200, json: async () => ({ ok: true, doc: null }) };
  }) as unknown as typeof globalThis.fetch;
  installProjectSelectorHooks({
    projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
    takeIncludes: project => project === 'carry-test' ? { with_mod: 'Y' } : null,
    takeSize: project => project === 'carry-test' ? { bx: 320 } : null,
    buildChoice: () => null, buildParts: () => null,
  });
  try {
    reset();
    setProject('projKey', 'carry-test');
    setModel('MANIFEST', {});
    await loadMatrix();
    assert.deepEqual(CONFIGURATION_STATE.cfgSize, { bx: 320 }, 'carried raw size is preserved across option toggles');
    assert.equal(CONFIGURATION_STATE.treeCfg.size, '300', 'active size key snaps into active conditional bounds');
    CONFIGURATION_STATE.treeCfg.with_mod = 'N';
    const { normalizeCfg } = await import('./config-resolve.js');
    normalizeCfg();
    assert.equal(CONFIGURATION_STATE.treeCfg.size, '320', 'turning the option off restores the held custom size key');
    const unstored = buildSpecFromMatrix({ with_mod: 'N', size: '320' });
    assert.ok(unstored, 'an unstored size-keyed build still yields a spec instead of null');
    assert.equal(unstored.config.size, '320');
  } finally {
    globalThis.fetch = originalFetch;
    installProjectSelectorHooks(null);
    setMatrix('MAT', null);
    setConfiguration('cfgSize', null);
    setConfiguration('treeCfg', {});
  }
});

test('switching off the part that owns the project source hides only that source', async () => {
  const { installProjectSelectorHooks } = await import('./project-selector.js');
  const parts = [
    { label: 'Option B', fields: ['include_b'], guide: true },
    { label: 'Part C', fields: ['include_c'], guide: false },
  ];
  installProjectSelectorHooks({
    projectsAddress: () => '', leaveForProjects: () => {}, crumbs: (_p, l) => [{ label: l }],
    takeIncludes: () => null, buildChoice: () => null, buildParts: (project, config) => project === 'host-a' ? parts.filter(part => part.fields.every(field => config[field] !== 'N')) : null,
  });
  const yesNo = [{ code: 'Y', default: true }, { code: 'N' }];
  setMatrix('MAT', {
    version: 7,
    axes: [{ id: 'include_b', tab: 'tab-b', values: yesNo }, { id: 'include_c', tab: 'tab-c', values: yesNo }],
    tabs: [{ id: 'tab-b', label: 'B', include: 'include_b' }, { id: 'tab-c', label: 'C', include: 'include_c' }],
    sections: [{ id: 'main', label: 'Main' }],
    rows: [{ id: 'row_b', name: 'Row B', section: 'main', occurrences: ['occ_b1', 'occ_b2'], cells: {} }],
  });
  const own = ['occ_b1', 'occ_b2'].map(id => occurrenceKey(id));
  const generated = (group: string) => ({ meshes: [], generatedGroup: group });
  const registryFor = (prefixA: string, prefixC: string) => new Map<string, import('./state.js').BuilderRegistryEntry>([
    [own[0] as string, { meshes: [] }], [own[1] as string, { meshes: [] }], ['narrated-b', { meshes: [], narrationOnly: true }],
    [prefixA + 'piece', generated('group-a')], [prefixC + 'shelf', generated('group-c')],
  ]);
  try {
    setProject('projKey', 'host-a');
    for (const [prefixA, prefixC] of [['host-a|', 'part-c|'], ['x/', 'y/']] as const) {
      setModel('registry', registryFor(prefixA, prefixC));
      const off = must(buildSpecFromMatrix({ include_b: 'N', include_c: 'Y' }), 'spec with B off');
      eq([...(off.exclude || [])].sort(), [...own, 'narrated-b'].sort(), 'B off hides the source it owns and nothing else (' + prefixA + ')');
      const on = must(buildSpecFromMatrix({ include_b: 'Y', include_c: 'Y' }), 'spec with B on');
      eq([...(on.exclude || [])], [], 'B on hides nothing (' + prefixA + ')');
    }
    setModel('registry', registryFor('host-a|', 'part-c|'));
    const unrelated = must(buildSpecFromMatrix({ include_b: 'Y', include_c: 'N' }), 'spec with C off');
    eq([...(unrelated.exclude || [])], [], 'switching off a part that does not own the source leaves the source in');
  } finally {
    installProjectSelectorHooks(null);
    setMatrix('MAT', null);
    setModel('registry', new Map());
    setProject('projKey', '');
  }
});
