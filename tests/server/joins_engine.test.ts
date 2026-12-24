import { presentOf } from '../../server/joins/operations.ts';
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { geometryEngine, withGeometryEngine } from '../../server/joins/engine.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { memoryEngine } from './joins_memory_engine.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(),'joins-engine-'));
process.env['JOINS_STORE_DIR'] = root;
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root,'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
const savedOcct = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? '';
const savedSolidCraft = process.env['SOLIDCRAFT_CLI'] ?? '';
for (const key of ['SOLIDCRAFT_CLI','JOINS_OCCT_PYTHON','STUDIO_NATIVE_OCCT_PYTHON','JOINS_CAD_SOURCE_ROOT','STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root,{recursive:true,force:true}));

test('cleanup does not resolve an unused invalid engine setting', () => {
  const engine = pathToFileURL(path.resolve(import.meta.dirname, '../../server/joins/engine.ts')).href;
  const reads = pathToFileURL(path.resolve(import.meta.dirname, '../../server/joins/reads.ts')).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {closeSession,killSession,geometryEngine} from ${JSON.stringify(engine)};
    import {closeReads,killReads} from ${JSON.stringify(reads)};
    await closeSession();killSession();closeReads();killReads();
    assert.throws(()=>geometryEngine(),/unknown geometry engine/);
    await closeSession();killSession();closeReads();killReads();
  `], {encoding:'utf8',windowsHide:true,env:{...process.env,STUDIO_GEOMETRY_ENGINE:'bogus'}});
  assert.equal(result.status, 0, result.stderr);
});

test('cleanup reaches the engine that was used even after its setting changes', async () => {
  const {closeSession,killSession} = await import('../../server/joins/engine.ts');
  const {closeReads,killReads} = await import('../../server/joins/reads.ts');
  const engine = memoryEngine({key:'cleanup',solids:new Map(),missing:new Map()});
  const calls: string[] = [];
  engine.closeSession = async () => {calls.push('close-session');};
  engine.killSession = () => {calls.push('kill-session');};
  engine.reads.close = () => {calls.push('close-reads');};
  engine.reads.kill = () => {calls.push('kill-reads');};
  const old = process.env['STUDIO_GEOMETRY_ENGINE'];
  try {
    await withGeometryEngine(engine, async () => {
      geometryEngine();
      process.env['STUDIO_GEOMETRY_ENGINE'] = 'bogus';
      await closeSession();killSession();closeReads();killReads();
    });
    assert.deepEqual(calls,['close-session','kill-session','close-reads','kill-reads']);
  } finally {
    if(old === undefined) delete process.env['STUDIO_GEOMETRY_ENGINE']; else process.env['STUDIO_GEOMETRY_ENGINE'] = old;
  }
});

test('the unconfigured engine is OpenCascade and accepts legacy solidcraft alias', async () => {
  const { SolidCraftProcess, occtPython } = await import('../../server/joins/solidcraft.ts');
  const old = process.env['STUDIO_GEOMETRY_ENGINE'];
  delete process.env['STUDIO_GEOMETRY_ENGINE'];
  try {
    assert.equal(geometryEngine().name,'opencascade');
    assert.equal(geometryEngine('solidcraft').name,'opencascade');
    assert.equal(geometryEngine().sessionInfo()['running'],false);
    assert.throws(() => occtPython(), err => err instanceof Error && !/solidcraft/i.test(err.message));
    await assert.rejects(SolidCraftProcess.start([]), err => err instanceof Error && /SOLIDCRAFT_CLI is not set: the path of solidcraft-cli$/.test(err.message));
  } finally { if(old !== undefined) process.env['STUDIO_GEOMETRY_ENGINE'] = old; }
});

test('an unknown engine setting refuses clearly and never falls back', () => {
  const old = process.env['STUDIO_GEOMETRY_ENGINE'];
  process.env['STUDIO_GEOMETRY_ENGINE'] = 'no-such-engine';
  try { assert.throws(() => geometryEngine(),/unknown geometry engine.*no-such-engine.*STUDIO_GEOMETRY_ENGINE/); }
  finally { if(old === undefined) delete process.env['STUDIO_GEOMETRY_ENGINE']; else process.env['STUDIO_GEOMETRY_ENGINE'] = old; }
});

test('an external engine factory is selected by configuration and incomplete adapters refuse', () => {
  const file = path.join(root,'engine.cjs');
  const methods = Object.keys(geometryEngine('solidcraft')).filter(key => !['name','reads'].includes(key));
  fs.writeFileSync(file,`exports.create = () => ({name:'configured-fixture',${methods.map(key => `${key}: () => null`).join(',')},reads:{generation:0,pid:null,request:async()=>({}),close(){},kill(){}}})\nexports.incomplete = () => ({name:'incomplete'})`);
  const selected = geometryEngine(file+'#create');
  assert.equal(selected.name,'configured-fixture');
  assert.equal(geometryEngine(file+'#create'),selected,'the configured factory is created once');
  assert.throws(() => geometryEngine(file+'#incomplete'),/missing or invalid engine member solidCatalog/);
  assert.throws(() => geometryEngine(file+'#absent'),/no factory export absent/);
});

test('the in-memory engine checks a clear arrival and an obstruction end to end through geometry.ts', async () => {
  const { fixtureHandle: handle } = await import('./joins_fixture.ts');
  const { loadProject } = await import('../../server/joins/project.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { checkJoins } = await import('../../server/joins/geometry.ts');
  let rev = 0;
  for (const join of [
    {id:'frame',verb:'reference',parts:[{name:'HFSB5-2020-*',in:'*_Frame'}]},
    {id:'sheet',verb:'given',parts:['*_back_sheet']},
    {id:'install',base:{result:'frame'},inputs:[{result:'sheet',how:{kind:'place',dir:'+y',distance:10}}]},
  ]) {
    const answer = await handle({op:'add',dataset:'enclosure',expectedRev:rev,join});
    assert.equal(answer.ok,true,JSON.stringify(answer));
    rev = Number(answer['rev']);
  }
  const project = await loadProject('enclosure');
  const model = buildModel(project,readGraph('enclosure'));
  const sm = model.samples.find(s => s.sample.label === 'FI 250x250x250');
  assert.ok(sm);
  const operations = sm.operations.get('install');
  assert.ok(operations);
  const op = operations[0];
  assert.ok(op);
  const sheet = op.movers[0], blocker = presentOf(op).find(p => !op.movers.includes(p));
  assert.ok(sheet && blocker);
  const identity = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
  for (const [label,x] of [['clear',1.03],['collision',0]] as const) {
    const catalog: Catalog = {key:label,solids:new Map(),missing:new Map()};
    for(const id of sm.sample.occIds) catalog.solids.set(id,[{
      hash:label+id,world:identity,box:id===sheet?{min:[0,0,0],max:[1,1,1]}:id===blocker?{min:[0,5,0],max:[2.03,6,1]}:{min:[1000,1000,0],max:[1001,1001,1]},
    }]);
    // Catalogue bounds may be conservative. The engine measures the actual box body inside them.
    const engine = memoryEngine(catalog,new Map([[blocker,{min:[x,5,0],max:[x+1,6,1]}]]));
    const answer: Awaited<ReturnType<typeof checkJoins>> = await withGeometryEngine(engine,() => checkJoins(project,model,['install'],[sm.sample.family],{timeoutMs:10000}));
    const arrival = (answer['results'] as import('../../server/joins/geometry.ts').JoinSampleResult[])[0]?.arrivals[0];
    assert.equal(arrival?.status,label,JSON.stringify(answer));
    assert.ok(engine.calls.meshes > 0 && engine.calls.bounds > 0,JSON.stringify({calls:engine.calls,op,answer}));
    if(label==='collision') assert.equal(arrival?.findings[0]?.blocker,blocker);
    else assert.deepEqual(arrival?.findings,[]);
    assert.equal(geometryEngine().name,'opencascade','engine scope is restored');
  }
});

test('OpenCascade answers exact distance and checkJoins without SOLIDCRAFT_CLI', { skip: savedOcct && fs.existsSync(savedOcct) ? false : 'needs OpenCascade Python (JOINS_OCCT_PYTHON or STUDIO_NATIVE_OCCT_PYTHON), not configured here' }, async () => {
  const { closeSession, solidCatalog, withGeometry } = await import('../../server/joins/engine.ts');
  const { checkJoins } = await import('../../server/joins/geometry.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const { emptyGraph } = await import('../../server/joins/model.ts');
  const crypto = await import('node:crypto');
  const work = fs.mkdtempSync(path.join(root, 'occt-default-'));
  const step = path.join(work, 'parts.step');
  const make = spawnSync(savedOcct, ['-I', '-B', '-c', `
import sys
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.gp import gp_Pnt
from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
w = STEPControl_Writer()
w.Transfer(BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 10, 10, 10).Shape(), STEPControl_AsIs)
w.Write(sys.argv[1])
`, step], { encoding: 'utf8', windowsHide: true });
  assert.equal(make.status, 0, make.stderr);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(step)).digest('hex');
  const projDir = path.join(work, 'variants', 'projects', 'occt-demo');
  fs.mkdirSync(projDir, { recursive: true });
  const I = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
  const shiftM = (x: number) => [[1,0,0,x],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
  fs.writeFileSync(path.join(projDir, 'cad_sources.json'), JSON.stringify({
    schema: 'studio-cad-sources-v1',
    files: { 'parts.step': { name: 'parts.step', sha256: sha } },
    occurrences: {
      base: { file: 'parts.step', path: '', part: true },
      mover: { file: 'parts.step', path: '', part: true },
      wall: { file: 'parts.step', path: '', part: true },
    },
  }));
  const occ = new Map<string, import('../../server/joins/project.ts').Occurrence>([
    ['base', { key: 'occ|base', occId: 'base', geomId: 'box', name: 'Base', path: ['Root', 'Base:1'], scope: ['Root'], world: I, box: { min: [0,0,0], max: [10,10,10] }, local: { min: [0,0,0], max: [10,10,10] }, center: [5,5,5], fastener: null, deflection: null }],
    ['mover', { key: 'occ|mover', occId: 'mover', geomId: 'box', name: 'Mover', path: ['Root', 'Mover:1'], scope: ['Root'], world: shiftM(12.5), box: { min: [12.5,0,0], max: [22.5,10,10] }, local: { min: [0,0,0], max: [10,10,10] }, center: [17.5,5,5], fastener: null, deflection: null }],
    ['wall', { key: 'occ|wall', occId: 'wall', geomId: 'box', name: 'Wall', path: ['Root', 'Wall:1'], scope: ['Root'], world: shiftM(30), box: { min: [30,0,0], max: [40,10,10] }, local: { min: [0,0,0], max: [10,10,10] }, center: [35,5,5], fastener: null, deflection: null }],
  ]);
  const sample: import('../../server/joins/project.ts').Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  const project: import('../../server/joins/project.ts').Project = { dataset: 'occt-demo', projectId: 'occt-demo', root: work, occ, samples: [sample], space: { axes: [], dimensions: [], source: 'declared' }, checkSamples: new Map([['one', sample]]), evaluator: null, deflectionFile: '', factsHash: 'one', connections: [], connectionsOf: new Map(), contentHash: 'one', references: new Map(), background: new Set() };
  process.env['JOINS_OCCT_PYTHON'] = savedOcct;
  process.env['JOINS_CAD_SOURCE_ROOT'] = work;
  delete process.env['SOLIDCRAFT_CLI'];
  try {
    const catalog = await solidCatalog(project, sample);
    const measured = await withGeometry(project, sample, catalog, async scene => {
      const m = scene.mover(null, undefined, ['base', 'mover', 'wall']);
      const apart = await m.measure(new Map(), [['base', 'mover']]);
      const touching = await m.measure(new Map([['mover', { offset: [-2.5, 0, 0], angle: 0 }]]), [['base', 'mover']]);
      const overlapping = await m.measure(new Map([['mover', { offset: [-12.5, 0, 0], angle: 0 }]]), [['base', 'mover']]);
      return { apart: apart.get('base|mover'), touching: touching.get('base|mover'), overlapping: overlapping.get('base|mover') };
    });
    assert.ok(Math.abs((measured.apart ?? -1) - 2.5) < 1e-6, JSON.stringify(measured));
    assert.equal(measured.touching, 0);
    assert.equal(measured.overlapping, 0);
    for (const [label, dir, expected] of [['clear', '+y', 'clear'], ['collision', '+x', 'collision']] as const) {
      const graph = emptyGraph('occt-demo');
      graph.joins = [
        { id: 'base', verb: 'reference', parts: [{ name: 'Base' }, { name: 'Wall' }] },
        { id: 'fit', verb: 'join', base: { result: 'base' }, inputs: [{ part: { name: 'Mover' }, how: { kind: 'place', dir, distance: 15 } }] },
      ];
      const model = buildModel(project, graph);
      const res = await checkJoins(project, model, ['fit'], ['one'], { timeoutMs: 60000, force: true });
      const arrival = (res['results'] as import('../../server/joins/geometry.ts').JoinSampleResult[])[0]?.arrivals[0];
      assert.equal(arrival?.status, expected, `${label}: ${JSON.stringify(res)}`);
      assert.equal(arrival?.proof, expected === 'clear' ? 'boxes' : 'opencascade', JSON.stringify(arrival));
      assert.doesNotMatch(JSON.stringify(res), /solidcraft/i);
    }
  } finally {
    await closeSession();
    delete process.env['JOINS_OCCT_PYTHON'];
    delete process.env['JOINS_CAD_SOURCE_ROOT'];
  }
});

test('optional SolidCraft backend runs when SOLIDCRAFT_CLI is configured and matches OpenCascade', { skip: savedOcct && fs.existsSync(savedOcct) && savedSolidCraft && fs.existsSync(savedSolidCraft) ? false : 'needs OpenCascade Python and optional SOLIDCRAFT_CLI, not configured here' }, async () => {
  const { closeSession, solidCatalog, withGeometry } = await import('../../server/joins/engine.ts');
  const crypto = await import('node:crypto');
  const work = fs.mkdtempSync(path.join(root, 'sc-opt-'));
  const step = path.join(work, 'box.step');
  const make = spawnSync(savedOcct, ['-I', '-B', '-c', `
import sys
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.gp import gp_Pnt
from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
w = STEPControl_Writer()
w.Transfer(BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 10, 10, 10).Shape(), STEPControl_AsIs)
w.Write(sys.argv[1])
`, step], { encoding: 'utf8', windowsHide: true });
  assert.equal(make.status, 0, make.stderr);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(step)).digest('hex');
  const projDir = path.join(work, 'variants', 'projects', 'sc-demo');
  fs.mkdirSync(projDir, { recursive: true });
  const I = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
  const shiftM = (x: number) => [[1,0,0,x],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
  fs.writeFileSync(path.join(projDir, 'cad_sources.json'), JSON.stringify({
    schema: 'studio-cad-sources-v1',
    files: { 'box.step': { name: 'box.step', sha256: sha } },
    occurrences: { a: { file: 'box.step', path: '', part: true }, b: { file: 'box.step', path: '', part: true } },
  }));
  const occ = new Map<string, import('../../server/joins/project.ts').Occurrence>([
    ['a', { key: 'occ|a', occId: 'a', geomId: 'box', name: 'A', path: ['Root', 'A:1'], scope: ['Root'], world: I, box: { min: [0,0,0], max: [10,10,10] }, local: { min: [0,0,0], max: [10,10,10] }, center: [5,5,5], fastener: null, deflection: null }],
    ['b', { key: 'occ|b', occId: 'b', geomId: 'box', name: 'B', path: ['Root', 'B:1'], scope: ['Root'], world: shiftM(13), box: { min: [13,0,0], max: [23,10,10] }, local: { min: [0,0,0], max: [10,10,10] }, center: [18,5,5], fastener: null, deflection: null }],
  ]);
  const sample: import('../../server/joins/project.ts').Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  const project: import('../../server/joins/project.ts').Project = { dataset: 'sc-demo', projectId: 'sc-demo', root: work, occ, samples: [sample], space: { axes: [], dimensions: [], source: 'declared' }, checkSamples: new Map([['one', sample]]), evaluator: null, deflectionFile: '', factsHash: 'one', connections: [], connectionsOf: new Map(), contentHash: 'one', references: new Map(), background: new Set() };
  process.env['JOINS_OCCT_PYTHON'] = savedOcct;
  process.env['JOINS_CAD_SOURCE_ROOT'] = work;
  try {
    const catalog = await solidCatalog(project, sample);
    delete process.env['SOLIDCRAFT_CLI'];
    const occtD = await withGeometry(project, sample, catalog, s => s.mover(null, undefined, ['a', 'b']).measure(new Map(), [['a', 'b']]));
    await closeSession();
    process.env['SOLIDCRAFT_CLI'] = savedSolidCraft;
    const scD = await withGeometry(project, sample, catalog, s => s.mover(null, undefined, ['a', 'b']).measure(new Map(), [['a', 'b']]));
    assert.ok(Math.abs((occtD.get('a|b') ?? -1) - 3) < 1e-6);
    assert.ok(Math.abs((scD.get('a|b') ?? -1) - 3) < 1e-6);
  } finally {
    await closeSession();
    delete process.env['SOLIDCRAFT_CLI'];
    delete process.env['JOINS_OCCT_PYTHON'];
    delete process.env['JOINS_CAD_SOURCE_ROOT'];
  }
});
