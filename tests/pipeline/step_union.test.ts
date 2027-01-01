// The merge of several STEP intakes (one per configuration) into one, on small written intakes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readComponentMeshes, writeComponentMeshes, type ComponentMesh } from '../../pipeline/component_meshes.ts';
import * as fidelity from '../../pipeline/source_fidelity.ts';
import { mergeIntakes } from '../../pipeline/step_union.ts';
import { parse } from '../../server/storage_json.ts';

type Dict = Record<string, unknown>;

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const moved = (x: number): number[] => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** A mesh that carries where it came from. */
const meshOf = (appearance: string): ComponentMesh[] => [{ appearance, rgb: [0, 0, 0], vertices: Float64Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: null, faces: Int32Array.from([0, 1, 2]) }];

/** An intake directory holding `rows` ([path, comp, matrix]) and one mesh per component with the given mesh hash. */
function intake(root: string, name: string, rows: [string, string, number[]][], hashes: Record<string, string>): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const occurrences = rows.map(([p, comp, m]) => ({ doc: name, path: p, comp, m, c: [m[3], 0, 0] }));
  const objMap: Dict = {};
  for (const comp of Object.keys(hashes)) objMap[comp] = `${comp}.obj`;
  writeComponentMeshes(dir, new Map(Object.keys(hashes).map(comp => [comp, meshOf(`${name} ${comp}`)])));
  const contract = {
    schemaVersion: fidelity.VERSION, kind: 'studio-source-contract', inputs: { step: { name: `${name}.step`, sha256: name } },
    occurrences: occurrences.map(row => ({ ...row, source_path: row.path, bbox: [[0, 0, 0], [1, 1, 1]] })),
    components: Object.fromEntries(Object.entries(hashes).map(([comp, hash]) => [comp, { intakeMeshHash: hash }])),
    units: 'mm (matrix translation: cm)', tessellationMm: Object.fromEntries(Object.keys(hashes).map(comp => [comp, 0.05])),
  };
  const write = (file: string, value: unknown): void => fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
  write('occurrences.json', occurrences);
  write('comp_obj_map.json', objMap);
  write(fidelity.CONTRACT_FILE, contract);
  write('export_meta.json', { master: `${name}.step`, doc: name, mode: 'step', occurrences: rows.length, triangles: 10, palette: {} });
  return dir;
}

function withTemp(action: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'step-union-'));
  try { action(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const read = (target: string): unknown => parse(fs.readFileSync(target, 'utf8'));

test('configurations merge into one intake, a part shared by both kept once', () => withTemp(root => {
  const a = intake(root, 'mount_a', [['Doc:1+Shared:1', 'Shared', IDENTITY], ['Doc:1+A:1', 'A', moved(1)]], { Shared: 's1', A: 'a1' });
  const b = intake(root, 'mount_b', [['Doc:1+Shared:1', 'Shared', IDENTITY], ['Doc:1+B:1', 'B', moved(2)]], { Shared: 's1', B: 'b1' });
  const out = path.join(root, 'merged');
  const summary = mergeIntakes([a, b], out);
  assert.deepEqual(summary, { exports: 2, occurrences: 3, repeated: 1, components: 3 });
  const rows = read(path.join(out, 'occurrences.json')) as Dict[];
  assert.deepEqual(rows.map(row => row.path), ['Doc:1+A:1', 'Doc:1+B:1', 'Doc:1+Shared:1']);
  const contract = read(path.join(out, fidelity.CONTRACT_FILE)) as Dict;
  assert.equal((contract.occurrences as Dict[]).length, 3);
  assert.deepEqual(Object.keys(contract.inputs as Dict).sort(), ['step:mount_a.step', 'step:mount_b.step']);
  assert.deepEqual(Object.keys(contract.tessellationMm as Dict).sort(), ['A', 'B', 'Shared']);
  assert.deepEqual(readComponentMeshes(out), new Map([['A', meshOf('mount_a A')], ['B', meshOf('mount_b B')], ['Shared', meshOf('mount_a Shared')]]));
  const meta = read(path.join(out, 'export_meta.json')) as Dict;
  assert.equal(meta.source_contract_sha256, fidelity.sha256(path.join(out, fidelity.CONTRACT_FILE)));
  assert.equal(meta.palette, undefined);
  assert.deepEqual(read(path.join(out, 'step_sources.json')), { 'Doc:1+A:1': 'mount_a.step', 'Doc:1+B:1': 'mount_b.step', 'Doc:1+Shared:1': 'mount_a.step' });
}));

test('one path at two placements is refused, naming both exports', () => withTemp(root => {
  const a = intake(root, 'mount_a', [['Doc:1+Shared:1', 'Shared', IDENTITY]], { Shared: 's1' });
  const b = intake(root, 'mount_b', [['Doc:1+Shared:1', 'Shared', moved(0.5)]], { Shared: 's1' });
  assert.throws(() => mergeIntakes([a, b], path.join(root, 'merged')), /one occurrence path with a different component or placement.*mount_a\.step.*mount_b\.step/);
}));

test('one component name meshed to different geometry is refused', () => withTemp(root => {
  const a = intake(root, 'mount_a', [['Doc:1+Plate:1', 'Plate', IDENTITY]], { Plate: 'p1' });
  const b = intake(root, 'mount_b', [['Doc:1+Plate:2', 'Plate', moved(3)]], { Plate: 'p2' });
  assert.throws(() => mergeIntakes([a, b], path.join(root, 'merged')), /one component name with different geometry/);
}));

test('a shared part cannot lose a finish when configurations are merged', () => withTemp(root => {
  const sources = ['steel', 'brass'].map(name => {
    const dir = intake(root, name, [['motor:1', 'Motor', IDENTITY]], { Motor: 'same' });
    const target = path.join(dir, fidelity.CONTRACT_FILE);
    const contract = parse(fs.readFileSync(target, 'utf8')) as { components: { Motor: Dict } };
    contract.components.Motor.appearances = [{ name, faces: 6 }];
    fs.writeFileSync(target, JSON.stringify(contract));
    return dir;
  });
  assert.throws(() => mergeIntakes(sources, path.join(root, 'merged')), /Motor.*different face appearances.*steel.*brass/);
}));

test('a single intake is not a merge', () => withTemp(root => {
  const a = intake(root, 'mount_a', [['Doc:1+A:1', 'A', IDENTITY]], { A: 'a1' });
  assert.throws(() => mergeIntakes([a], path.join(root, 'merged')), /at least two/);
}));

test('names of two exports whose runtime keys collide take their mesh hashes, everywhere the merge writes them', () => withTemp(root => {
  // "M3 nut" and "M3-nut" are distinct names, but componentKey reads both as M3_nut, the library key.
  const a = intake(root, 'mount_a', [['Doc:1+M3 nut:1', 'M3 nut', IDENTITY], ['Doc:1+Plate:1', 'Plate', moved(1)]], { 'M3 nut': 'aaaaaaaaaaaa1111', Plate: 'p1' });
  const b = intake(root, 'mount_b', [['Doc:1+M3-nut:1', 'M3-nut', moved(2)], ['Doc:1+Plate:1', 'Plate', moved(1)]], { 'M3-nut': 'bbbbbbbbbbbb2222', Plate: 'p1' });
  const out = path.join(root, 'merged');
  assert.deepEqual(mergeIntakes([a, b], out), { exports: 2, occurrences: 3, repeated: 1, components: 3 });
  const nut = 'M3 nut__geo_aaaaaaaaaaaa', dash = 'M3-nut__geo_bbbbbbbbbbbb';
  const renamed = [nut, dash];
  const rows = read(path.join(out, 'occurrences.json')) as Dict[];
  assert.deepEqual(rows.map(row => [row.path, row.comp]), [['Doc:1+M3 nut:1', nut], ['Doc:1+M3-nut:1', dash], ['Doc:1+Plate:1', 'Plate']]);
  const contract = read(path.join(out, fidelity.CONTRACT_FILE)) as Dict;
  assert.deepEqual((contract.occurrences as Dict[]).map(row => row.comp), [nut, dash, 'Plate']);
  assert.deepEqual(Object.keys(contract.components as Dict).sort(), [...renamed, 'Plate']);
  assert.deepEqual((contract.components as Record<string, Dict>)[dash], { intakeMeshHash: 'bbbbbbbbbbbb2222' });
  assert.deepEqual(Object.keys(contract.tessellationMm as Dict).sort(), [...renamed, 'Plate']);
  const objMap = read(path.join(out, 'comp_obj_map.json')) as Record<string, string>;
  assert.deepEqual(objMap, { [nut]: 'M3_nut_geo_aaaaaaaaaaaa.obj', [dash]: 'M3_nut_geo_bbbbbbbbbbbb.obj', Plate: 'Plate.obj' });
  const keys = Object.keys(objMap).map(comp => fidelity.componentKey(comp).toLowerCase());
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual(readComponentMeshes(out), new Map([[nut, meshOf('mount_a M3 nut')], [dash, meshOf('mount_b M3-nut')], ['Plate', meshOf('mount_a Plate')]]));
}));
