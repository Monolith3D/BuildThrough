// Reject actual coarse chords and facet normals, not just changed settings. The packager's release-gate case
// lives in the packager's tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as quantize from '../../pipeline/quantize_glb.ts';
import * as quality from '../../pipeline/render_mesh_quality.ts';


/** A GLB holding one open cylinder band (radius 7.5, height 4) with smooth or flat normals. */
function cylinder(target: string, segments = 72, flat = false, name = 'F695_flanged_bearing'): string {
  const vertices: number[] = [], normals: number[] = [], faces: number[] = [];
  for (let index = 0; index < segments; index += 1) {
    const point = (k: number): readonly [number, number, number] => { const a = k * 2 * Math.PI / segments; return [Math.cos(a), Math.sin(a), 0]; };
    const radial = [point(index), point(index + 1)] as const;
    const base = vertices.length / 3;
    for (const [r, z] of [[0, -2], [1, -2], [0, 2], [1, 2]] as const) vertices.push(radial[r][0] * 7.5, radial[r][1] * 7.5, z);
    const mid = [radial[0][0] + radial[1][0], radial[0][1] + radial[1][1], 0] as const;
    const length = Math.hypot(mid[0], mid[1]);
    const midUnit = mid.map(v => v / length);
    for (const r of [0, 1, 0, 1] as const) normals.push(...(flat ? midUnit : radial[r]));
    faces.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  }
  const positionBytes = Buffer.alloc(vertices.length * 4), normalBytes = Buffer.alloc(normals.length * 4), indexBytes = Buffer.alloc(faces.length * 4);
  vertices.forEach((v, i) => positionBytes.writeFloatLE(v, i * 4));
  normals.forEach((v, i) => normalBytes.writeFloatLE(v, i * 4));
  faces.forEach((v, i) => indexBytes.writeUInt32LE(v, i * 4));
  const binary = Buffer.concat([positionBytes, normalBytes, indexBytes]);
  const count = vertices.length / 3;
  const lo = [0, 1, 2].map(k => Math.min(...vertices.filter((_, i) => i % 3 === k)));
  const hi = [0, 1, 2].map(k => Math.max(...vertices.filter((_, i) => i % 3 === k)));
  const document = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, mode: 4 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: 'VEC3', min: lo, max: hi },
      { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: faces.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBytes.length, target: 34962 },
      { buffer: 0, byteOffset: positionBytes.length, byteLength: normalBytes.length, target: 34962 },
      { buffer: 0, byteOffset: positionBytes.length + normalBytes.length, byteLength: indexBytes.length, target: 34963 },
    ],
    buffers: [{ byteLength: binary.length }],
  };
  fs.writeFileSync(target, quantize.glbBytes(document, binary));
  return target;
}

function withTemp(action: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-render-quality-'));
  try {
    action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

for (const quantized of [false, true]) {
  test(`a smooth export passes ${quantized ? 'quantized' : 'as float'}`, () => withTemp(root => {
    const target = cylinder(path.join(root, 'shared.glb'));
    if (quantized) quantize.quantizeFile(target);
    assert.equal(quality.checkLibraryMeshQuality(target, ['F695_flanged_bearing']).ok, true);
  }));
}

for (const [segments, flat, expected] of [[18, false, /coarse/], [72, true, /normals/]] as const) {
  test(`a ${flat ? 'flat-normal' : 'coarse'} replacement is rejected`, () => withTemp(root => {
    const target = cylinder(path.join(root, 'shared.glb'), segments, flat);
    quantize.quantizeFile(target);
    assert.throws(() => quality.checkLibraryMeshQuality(target, ['F695_flanged_bearing']), expected);
  }));
}

test('a missing reference cannot silently skip the gate', () => withTemp(root => {
  const target = cylinder(path.join(root, 'shared.glb'), 72, false, 'unrelated');
  assert.throws(() => quality.checkLibraryMeshQuality(target, ['F695_flanged_bearing']), /missing/);
  assert.throws(() => quality.checkLibraryMeshQuality(target, ['unrelated', 'missing_ref']), /missing_ref.*missing/);
}));

test('curvedReferencesIn reads a project mesh quality file and rejects invalid entries', () => withTemp(root => {
  const file = path.join(root, 'mesh-quality.json');
  assert.deepEqual(quality.curvedReferencesIn(file), []);
  fs.writeFileSync(file, JSON.stringify({ curvedReferences: ['pulley_a', 'bearing_b'] }));
  assert.deepEqual(quality.curvedReferencesIn(file), ['pulley_a', 'bearing_b']);
  fs.writeFileSync(file, JSON.stringify({ curvedReferences: [''] }));
  assert.throws(() => quality.curvedReferencesIn(file), /curvedReferences/);
}));
