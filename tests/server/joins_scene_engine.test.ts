import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { geometryEngine, GeometryUnavailable, withGeometryEngine } from '../../server/joins/engine.ts';
import { readEvaluation } from '../../server/joins/evaluate.ts';
import type { Params, Project, Sample } from '../../server/joins/project.ts';
import { paramsKey } from '../../server/joins/project.ts';
import { parametricScene } from '../../server/joins/scene.ts';
import type { SceneMesh } from '../../server/joins/scene.ts';
import * as native from '../../server/joins/solidcraft.ts';
import { memoryEngine } from './joins_memory_engine.ts';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'joins-scene-engine-')));
const previousState = process.env['MONOLITH_STUDIO_STATE_ROOT'];
process.env['MONOLITH_STUDIO_STATE_ROOT'] = root;
test.after(() => {
  native.testingWorker.kill();
  if (previousState === undefined) delete process.env['MONOLITH_STUDIO_STATE_ROOT'];
  else process.env['MONOLITH_STUDIO_STATE_ROOT'] = previousState;
  fs.rmSync(root, { recursive: true, force: true });
});

function fixture(dataset: string) {
  const params: Params = { family: 'T', size: 20 };
  const makeEvaluation = (size: number) => {
    const dir = path.join(root, 'joins', 'eval', dataset, String(size));
    fs.mkdirSync(dir, { recursive: true });
    const entry = { dir, params: { family: 'T', size }, step: path.join(dir, 'model.step'), measure: path.join(dir, 'measure.json') };
    fs.writeFileSync(path.join(dir, 'params.json'), JSON.stringify({ params: entry.params, step: 'model.step', measure: 'measure.json' }));
    fs.writeFileSync(entry.step, 'stand-in source, only the native parity test reads it');
    fs.writeFileSync(entry.measure, JSON.stringify({ bodies: [
      { name: 'T_1_box_1', bbox: { min: [0, 0, 0], max: [size, 4, 6] } },
      { name: 'T_2_curve_1', bbox: { min: [-2, -2, 0], max: [2, 2, size] } },
      { name: 'T_3_rigid_1', bbox: { min: [size, 0, 0], max: [size + 1, 1, 1] } },
      { name: 'T_4_tolerance_1', bbox: { min: [0, 0, 0], max: [1 + size / 4000, 1, 1] } },
    ] }));
    return entry;
  };
  const reference = makeEvaluation(10), entry = makeEvaluation(20);
  const sample: Sample = { key: paramsKey(reference.params), params: reference.params, family: 'family=T', label: 'T 10', code: 'T-10',
    evaluation: 'reference', occIds: new Set(), seatsHash: 'reference', stored: true, seat: () => undefined };
  const project: Project = { dataset, projectId: dataset, root: path.resolve(import.meta.dirname, '../..'), occ: new Map(),
    space: { axes: [{ id: 'family', values: ['T'] }], dimensions: [{ id: 'size', min: 10, max: 20, step: 10, default: 10 }], source: 'declared' },
    samples: [sample], checkSamples: new Map(), evaluator: null, deflectionFile: '', factsHash: '', connections: [], connectionsOf: new Map(),
    contentHash: '', background: new Set(), references: new Map([['family=T', { family: 'family=T', sample,
      evaluation: readEvaluation(reference, sample.key), byNumber: new Map([['T_1', 'box'], ['T_2', 'curve'], ['T_3', 'rigid'], ['T_4', 'tolerance'], ['T_5', 'absent']]),
      offset: [10, -20, 0.5], residualMm: 0, deviations: [] }]]) };
  return { project, params, entry };
}

const triangle: SceneMesh = {
  positions: Buffer.from(new Float32Array([0, 0, 0, 1.25, -2.5, 3.75, -4, 5, -6]).buffer).toString('base64'),
  indices: Buffer.from(new Uint32Array([2, 0, 1]).buffer).toString('base64'), vertices: 3, triangles: 1,
};

test('the default scene mesher is the unchanged native adapter function', () => {
  assert.equal(geometryEngine('solidcraft').meshParts, native.meshParts);
});

test('stretched scene parts use the scoped engine and preserve mesh bytes and offset', async () => {
  const { project, params, entry } = fixture('scoped');
  const engine = memoryEngine({ key: 'scene', solids: new Map(), missing: new Map() });
  let calls = 0;
  engine.meshParts = (p, step, parts, deflection) => {
    calls++;
    assert.equal(p, project);
    assert.equal(step, entry.step);
    assert.deepEqual([...parts], [['box', ['T_1_box_1']], ['curve', ['T_2_curve_1']]]);
    assert.equal(deflection, 0.05);
    return Promise.resolve({ box: triangle });
  };
  const scene = await withGeometryEngine(engine, () => parametricScene(project, params));
  assert.equal(calls, 1);
  assert.deepEqual(scene.meshes, { box: { ...triangle,
    positions: Buffer.from(new Float32Array([10, -20, 0.5, 11.25, -22.5, 4.25, 6, -15, -5.5]).buffer).toString('base64') } });
  assert.deepEqual(scene.missing, ['absent', 'curve']);
  assert.deepEqual(scene.shifts['box'], [5, 0, 0]);
  assert.deepEqual(scene.shifts['rigid'], [10, 0, 0]);
  assert.ok(!('tolerance' in scene.meshes), 'the existing 0.01 mm stretch threshold is unchanged');
  assert.deepEqual(await withGeometryEngine(engine, () => parametricScene(project, params)), scene);
  assert.equal(calls, 1, 'the unchanged scene cache reuses the result');
});

test('a configured adapter supplies scene meshes without a native engine', async () => {
  const { project, params } = fixture('configured');
  const file = path.join(root, 'scene-adapter.cjs');
  const methods = Object.keys(geometryEngine('solidcraft')).filter(key => !['name', 'reads', 'meshParts'].includes(key));
  fs.writeFileSync(file, `exports.create = () => ({name:'scene-fixture',
    ${methods.map(key => `${key}:()=>{throw Error('unused fixture operation')}`).join(',')},
    reads:{generation:0,pid:null,request:async()=>({}),close(){},kill(){}},
    meshParts:async()=>(${JSON.stringify({ box: triangle, curve: triangle })})})
    exports.incomplete=()=>({...exports.create(),meshParts:undefined})`);
  const previous = process.env['STUDIO_GEOMETRY_ENGINE'];
  try {
    process.env['STUDIO_GEOMETRY_ENGINE'] = file + '#create';
    const scene = await parametricScene(project, params);
    assert.deepEqual(Object.keys(scene.meshes).sort(), ['box', 'curve']);
    assert.deepEqual(scene.meshes['box'], scene.meshes['curve']);
    assert.equal(scene.meshes['box']?.indices, triangle.indices);
    assert.throws(() => geometryEngine(file + '#incomplete'), /missing or invalid engine member meshParts/);
  } finally {
    if (previous === undefined) delete process.env['STUDIO_GEOMETRY_ENGINE'];
    else process.env['STUDIO_GEOMETRY_ENGINE'] = previous;
  }
});

test('an unavailable selected mesher refuses rather than falling back to native', async () => {
  const { project, params } = fixture('unavailable');
  const engine = memoryEngine({ key: 'unavailable', solids: new Map(), missing: new Map() });
  engine.meshParts = () => { throw new GeometryUnavailable('selected scene mesher unavailable'); };
  await assert.rejects(withGeometryEngine(engine, () => parametricScene(project, params)), /selected scene mesher unavailable/);
});

test('native box and curved scene meshes match the former direct adapter path byte for byte', async t => {
  const python = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'];
  if (!python || !fs.existsSync(python)) { t.skip('requires the configured local OpenCascade Python'); return; }
  const { project, params, entry } = fixture('native');
  const result = spawnSync(python, ['-I', '-c', `
import re, sys
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
writer = STEPControl_Writer()
writer.Transfer(BRepPrimAPI_MakeBox(20, 4, 6).Shape(), STEPControl_AsIs)
writer.Transfer(BRepPrimAPI_MakeCylinder(2, 20).Shape(), STEPControl_AsIs)
writer.Write(sys.argv[1])
with open(sys.argv[1]) as f: text = f.read()
names = iter(['T_1_box_1', 'T_2_curve_1'])
text, count = re.subn(r"MANIFOLD_SOLID_BREP\\('[^']*'", lambda m: "MANIFOLD_SOLID_BREP('" + next(names) + "'", text)
assert count == 2, count
# Model evaluations use compact, one-line STEP entities.
text = re.sub(r"#(\\d+)\\s*=\\s*([\\s\\S]*?);", lambda m: '#' + m[1] + '=' + ' '.join(m[2].split()) + ';', text)
with open(sys.argv[1], 'w') as f: f.write(text)
`, entry.step], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(result.status, 0, result.stderr);
  const before = await native.meshParts(project, entry.step, new Map([['box', ['T_1_box_1']], ['curve', ['T_2_curve_1']]]), 0.05);
  const scene = await withGeometryEngine(geometryEngine('solidcraft'), () => parametricScene(project, params));
  assert.deepEqual(Object.keys(scene.meshes).sort(), ['box', 'curve']);
  for (const [id, mesh] of Object.entries(before)) {
    const raw = Buffer.from(mesh.positions, 'base64');
    const positions = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = (positions[i] ?? 0) + 10;
      positions[i + 1] = (positions[i + 1] ?? 0) - 20;
      positions[i + 2] = (positions[i + 2] ?? 0) + 0.5;
    }
    assert.ok(mesh.vertices > 0 && mesh.triangles > 0, id);
    assert.deepEqual(scene.meshes[id], { ...mesh, positions: Buffer.from(positions.buffer).toString('base64') }, id);
    t.diagnostic(`${id}: ${mesh.vertices} vertices, ${mesh.triangles} triangles, identical float32 positions and uint32 indices`);
  }
});

test('the slice format invalidates an empty derived scene cache without deleting it', async () => {
  const { project, params, entry } = fixture('scene-format');
  const ref = project.references.get('family=T');
  assert.ok(ref);
  const sha = (value: string | Uint8Array) => crypto.createHash('sha256').update(value).digest('hex');
  const oldStamp = sha(['scene-2', sha(fs.readFileSync(entry.measure)), sha(fs.readFileSync(ref.evaluation.measure)), JSON.stringify([...ref.byNumber].sort()), JSON.stringify(ref.offset)].join('|')).slice(0, 24);
  const key = paramsKey(params);
  const stale = path.join(root, 'joins', 'scene', project.dataset, `${key.replace(/[^A-Za-z0-9=,_-]+/g, '_')}-${oldStamp}.json`);
  fs.mkdirSync(path.dirname(stale), { recursive: true });
  const empty = JSON.stringify({ format: 'monolith-join-scene-v1', dataset: project.dataset, key, meshes: {}, missing: ['box', 'curve'] });
  fs.writeFileSync(stale, empty);
  const engine = memoryEngine({ key: 'scene-format', solids: new Map(), missing: new Map() });
  let calls = 0;
  engine.meshParts = () => { calls++; return Promise.resolve({ box: triangle, curve: triangle }); };
  const scene = await withGeometryEngine(engine, () => parametricScene(project, params));
  assert.deepEqual(Object.keys(scene.meshes).sort(), ['box', 'curve']);
  assert.equal(calls, 1);
  assert.deepEqual(await withGeometryEngine(engine, () => parametricScene(project, params)), scene);
  assert.equal(calls, 1, 'the current format reuses its cached scene');
  assert.equal(fs.readFileSync(stale, 'utf8'), empty, 'old entries remain untouched');
});
