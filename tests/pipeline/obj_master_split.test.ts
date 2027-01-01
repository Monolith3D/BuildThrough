// Master OBJ splitting.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { geomHash } from '../../pipeline/asset_identity.ts';
import { objPartGroups } from '../../pipeline/build_library_pack.ts';
import * as oms from '../../pipeline/obj_master_split.ts';
import { at, f64At, must, numAt } from '../../server/checked.ts';

type Vec3 = [number, number, number];

function m(rotZDeg = 0, t: [number, number, number] = [0, 0, 0]): number[] {
  const a = rotZDeg * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, t[0], s, c, 0, t[1], 0, 0, 1, t[2], 0, 0, 0, 1];
}

const LOCAL_CUBE: Vec3[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
const TRI_FACES = [[0, 1, 2], [0, 2, 3], [4, 6, 5], [4, 7, 6], [0, 4, 5], [0, 5, 1], [1, 5, 6], [1, 6, 2], [2, 6, 7], [2, 7, 3], [3, 7, 4], [3, 4, 0]];

function apply(vertices: Vec3[], matrix: number[]): Vec3[] {
  const row = (v: Vec3, r: number): number => numAt(matrix, r * 4) * v[0] + numAt(matrix, r * 4 + 1) * v[1] + numAt(matrix, r * 4 + 2) * v[2] + numAt(matrix, r * 4 + 3);
  return vertices.map(v => [row(v, 0), row(v, 1), row(v, 2)]);
}

function withTemp(action: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-obj-split-'));
  try {
    action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function writeFixture(target: string): [number[], number[]] {
  const m1 = m(0, [2, 0, 0]);
  const m2 = m(90, [-3, 4, 0.5]);
  const wedgeBase: Vec3[] = [[0, 0, 0], [2, 0, 0], [0, 1, 0], [0, 0, 1]];
  const wedge = wedgeBase.map((v): Vec3 => [v[0] + 6, v[1], v[2]]);
  const verts = [...apply(LOCAL_CUBE, m1), ...apply(LOCAL_CUBE, m2), ...wedge, ...apply(LOCAL_CUBE, m1).map((v): Vec3 => [v[0], v[1] + 3, v[2]])];
  const lines = ['# synthetic master OBJ', 'mtllib synthetic.mtl'];
  for (const v of verts) lines.push(`v ${v.map(x => x.toFixed(8)).join(' ')}`);
  lines.push('vn 0 0 1');
  const face = (indices: number[]): string => 'f ' + indices.map(i => String(i + 1)).join(' ');
  lines.push('g CubeRepeated', 'usemtl purple', ...TRI_FACES.map(face));
  lines.push('g CubeRepeated', 'usemtl purple', ...TRI_FACES.map(f => face(f.map(i => i + 8))));
  lines.push('g Wedge', 'usemtl steel', face([16, 17, 18]), 'usemtl rubber', face([16, 18, 19]));
  // Quad cube with negative indices: the parser must resolve them against the live vertex list.
  lines.push('g QuadCube', 'usemtl purple', 'f -8 -7 -6 -5', 'f -4 -1 -2 -3', 'f -8 -4 -3 -7', 'f -7 -3 -2 -6', 'f -6 -2 -1 -5', 'f -5 -1 -4 -8');
  fs.writeFileSync(target, lines.join('\n') + '\n', 'utf8');
  return [m1, m2];
}

function sortedColumns(values: Float64Array | Vec3[]): number[][] {
  const rows = Array.isArray(values) ? values : Array.from({ length: values.length / 3 }, (_, i): Vec3 => [f64At(values, i * 3), f64At(values, i * 3 + 1), f64At(values, i * 3 + 2)]);
  return ([0, 1, 2] as const).map(axis => rows.map(row => row[axis]).sort((a, b) => a - b));
}

test('synthetic master OBJ', () => withTemp(root => {
  const obj = path.join(root, 'synthetic.obj');
  const [m1, m2] = writeFixture(obj);
  const units = oms.split(obj);
  assert.equal(units.length, 4);
  assert.equal(units.filter(unit => unit.name === 'CubeRepeated').length, 2);
  assert.equal(at(units, 0).n_tris, 12);
  assert.equal(at(units, 3).n_tris, 12);
  assert.deepEqual(at(units, 2).materials, ['steel', 'rubber']);
  assert.deepEqual(at(units, 2).face_materials, ['steel', 'rubber']);
  for (const [unit, matrix] of [[at(units, 0), m1], [at(units, 1), m2]] as const) {
    const local = sortedColumns(oms.unbake(unit, matrix));
    const expected = sortedColumns(LOCAL_CUBE);
    local.forEach((column, axis) => column.forEach((value, i) => assert.ok(Math.abs(value - numAt(at(expected, axis), i)) <= 1e-6)));
  }
  const groups = oms.dedup(units, new Map([[0, m1], [1, m2], [2, m()], [3, m1]]));
  const bucket = must([...groups.values()].find(ids => ids.includes(0)), 'the geometry bucket of unit 0');
  assert.ok(bucket.includes(1), 'repeated cubes share a geometry');
  const wedgeHash = geomHash(at(units, 2).verts, at(units, 2).tris);
  for (const [hash, ids] of groups) if (hash !== wedgeHash || ids.includes(0)) assert.ok(!ids.includes(2));
}));

test('material state survives group boundaries', () => withTemp(root => {
  // Fusion writes usemtl only when the active material changes.
  const obj = path.join(root, 'fusion-material-state.obj');
  fs.writeFileSync(obj, ['v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 2 0 0', 'v 3 0 0', 'v 2 1 0', 'v 4 0 0', 'v 5 0 0', 'v 4 1 0',
    'g Body1', 'usemtl Aluminum_-_Satin', 'f 1 2 3', 'g Body2', 'f 4 5 6', 'g Body3', 'usemtl Steel_-_Satin', 'f 7 8 9'].join('\n') + '\n', 'utf8');
  const units = oms.split(obj);
  assert.deepEqual(units.map(unit => unit.face_materials), [['Aluminum_-_Satin'], ['Aluminum_-_Satin'], ['Steel_-_Satin']]);
  assert.deepEqual(units.map(unit => unit.materials), [['Aluminum_-_Satin'], ['Aluminum_-_Satin'], ['Steel_-_Satin']]);
}));

test('a library part reads one group per finish, each corner once with a unit normal', () => withTemp(root => {
  const obj = path.join(root, 'part.obj'), finishes = new Map([['steel', 'Steel - Satin'], ['brass', 'Brass']]);
  const head = ['v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 1 1 0', 'vn 0 0 2', 'vn 0 3 0', 'o part'];
  const write = (...rows: string[]): void => fs.writeFileSync(obj, [...head, ...rows, ''].join('\n'), 'utf8');
  write('usemtl steel', 'f 1//1 2//1 3//1', 'usemtl brass', 'f 2//2 4//2 3//2', 'usemtl steel', 'f 2//1 4//1 3//2');
  assert.deepEqual(objPartGroups(obj, finishes), [
    ['Brass', [[1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 1, 0], [0, 1, 0], [0, 1, 0]], [0, 1, 2]],
    ['Steel - Satin', [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 1, 0]], [[0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 0, 1], [0, 1, 0]], [0, 1, 2, 1, 3, 4]],
  ]);
  write('usemtl steel', 'f 1//1 2//1 4//1 3//1', 'o lid', 'v 0 0 5', 'f 5//1 -4//1 3//1');
  const [steel] = objPartGroups(obj, finishes);
  assert.deepEqual([steel?.[1].length, steel?.[3]], [7, [0, 1, 2, 0, 2, 3, 4, 5, 6]], 'a quad is two triangles, and each body keeps its own corners');
  write('usemtl steel', 'f 1 2 3');
  assert.throws(() => objPartGroups(obj, finishes), /part\.obj: .*without a normal/);
  write('usemtl chrome', 'f 1//1 2//1 3//1');
  assert.throws(() => objPartGroups(obj, finishes), /chrome.* is not a declared appearance/);
}));
