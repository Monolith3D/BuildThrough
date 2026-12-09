// Quantizing a project GLB changes the bytes and nothing else (pipeline/quantize_glb.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as qglb from '../../pipeline/quantize_glb.ts';
import { at, f64At, got, must } from '../../server/checked.ts';

type Dict = Record<string, unknown>;
// The glTF keys the tests read, named where a document field is read.
interface GltfNode extends Dict { name: string; mesh?: number }
interface Primitive extends Dict { attributes: Record<string, number> & { POSITION: number; NORMAL: number }; indices: number }
interface GltfMesh extends Dict { primitives: Primitive[] }
interface Accessor extends Dict { bufferView: number; componentType: number; type: string; normalized?: boolean }
interface PositionAccessor extends Accessor { min: number[]; max: number[] }
interface View extends Dict { byteOffset: number; byteStride?: number; target?: number }

interface Mesh { name: string; positions: number[]; normals: number[]; uvs: number[]; indices: number[] }

function sphere(radius: number, centre: [number, number, number]): Mesh {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const rings = 24, segments = 48;
  for (let ring = 0; ring <= rings; ring++) {
    const theta = Math.PI * ring / rings;
    for (let segment = 0; segment <= segments; segment++) {
      const phi = 2 * Math.PI * segment / segments;
      const n = [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)] as const;
      normals.push(...n);
      positions.push(centre[0] + radius * n[0], centre[1] + radius * n[1], centre[2] + radius * n[2]);
      uvs.push(segment / segments, ring / rings);
    }
  }
  for (let ring = 0; ring < rings; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const a = ring * (segments + 1) + segment, b = a + segments + 1;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return { name: 'dome', positions, normals, uvs, indices };
}

function box(extents: [number, number, number]): Mesh {
  const [hx, hy, hz] = extents.map(value => value / 2) as [number, number, number];
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const faces: [number[], number[][]][] = [
    [[1, 0, 0], [[hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz], [hx, -hy, hz]]],
    [[-1, 0, 0], [[-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz], [-hx, -hy, -hz]]],
    [[0, 1, 0], [[-hx, hy, -hz], [-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz]]],
    [[0, -1, 0], [[-hx, -hy, hz], [-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz]]],
    [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]],
    [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]],
  ];
  for (const [normal, corners] of faces) {
    const base = positions.length / 3;
    for (const corner of corners) {
      positions.push(...corner);
      normals.push(...normal);
      uvs.push(0, 0);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { name: 'bar', positions, normals, uvs, indices };
}

/** A float GLB laid out the way trimesh writes one: one buffer view per accessor. */
function fixture(directory: string): string {
  const meshes = [sphere(6, [120, -40, 7.5]), box([300, 20, 20])];
  const chunks: Buffer[] = [];
  let length = 0;
  const accessors: Dict[] = [], views: Dict[] = [];
  const add = (bytes: Buffer, accessor: Dict): number => {
    views.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    chunks.push(bytes);
    length += bytes.length;
    accessors.push({ bufferView: views.length - 1, ...accessor });
    return accessors.length - 1;
  };
  const floats = (values: number[]): Buffer => Buffer.from(new Float32Array(values).buffer);
  const gltfNodes: Dict[] = [], gltfMeshes: Dict[] = [];
  const document: Dict = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }], nodes: gltfNodes, meshes: gltfMeshes };
  meshes.forEach((mesh, index) => {
    const low = [0, 1, 2].map(axis => Math.min(...mesh.positions.filter((_v, i) => i % 3 === axis).map(v => Math.fround(v))));
    const high = [0, 1, 2].map(axis => Math.max(...mesh.positions.filter((_v, i) => i % 3 === axis).map(v => Math.fround(v))));
    const indices = add(Buffer.from(new Uint32Array(mesh.indices).buffer), { componentType: qglb.UNSIGNED_INT, count: mesh.indices.length, type: 'SCALAR' });
    const position = add(floats(mesh.positions), { componentType: qglb.FLOAT, count: mesh.positions.length / 3, type: 'VEC3', min: low, max: high });
    const normal = add(floats(mesh.normals), { componentType: qglb.FLOAT, count: mesh.normals.length / 3, type: 'VEC3' });
    const uv = add(floats(mesh.uvs), { componentType: qglb.FLOAT, count: mesh.uvs.length / 2, type: 'VEC2' });
    gltfMeshes.push({ name: mesh.name, primitives: [{ attributes: { POSITION: position, NORMAL: normal, TEXCOORD_0: uv }, indices, mode: 4 }] });
    gltfNodes.push({ name: mesh.name, mesh: index });
  });
  document.accessors = accessors;
  document.bufferViews = views;
  document.buffers = [{ byteLength: length }];
  const target = path.join(directory, 'fixture.glb');
  qglb.writeGlb(target, document, Buffer.concat(chunks));
  return target;
}

function withFixture(action: (target: string) => void): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quantize-glb-test-'));
  try {
    action(fixture(directory));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** World-space vertices and faces per node, read straight from the stored numbers. */
function worldMeshes(target: string): Map<string, { vertices: number[]; faces: number[] }> {
  const [document, binary] = qglb.readGlb(target);
  const out = new Map<string, { vertices: number[]; faces: number[] }>();
  for (const node of document.nodes as GltfNode[]) {
    const primitive = at(at(document.meshes as GltfMesh[], must(node.mesh, 'the node mesh')).primitives, 0);
    const matrix = qglb.nodeMatrix(node);
    const raw = qglb.accessorValues(qglb.accessorData(document, binary, primitive.attributes.POSITION));
    const vertices: number[] = [];
    for (let index = 0; index < raw.length; index += 3) {
      for (let row = 0; row < 3; row++) {
        const m = at(matrix, row);
        vertices.push(at(m, 0) * f64At(raw, index) + at(m, 1) * f64At(raw, index + 1) + at(m, 2) * f64At(raw, index + 2) + at(m, 3));
      }
    }
    const faces = [...qglb.accessorValues(qglb.accessorData(document, binary, primitive.indices))];
    out.set(String(node.name), { vertices, faces });
  }
  return out;
}

test('quantized geometry lands where the float geometry did', () => {
  withFixture(target => {
    const before = worldMeshes(target);
    const report = qglb.quantizeFile(target);
    const after = worldMeshes(target);
    assert.deepEqual([...after.keys()], [...before.keys()], 'quantizing changed the scene\'s node set');
    for (const [node, source] of before) {
      const placed = got(after, node);
      assert.equal(placed.vertices.length, source.vertices.length);
      // Face order is identity: face_groups.json paints triangles by index.
      assert.deepEqual(placed.faces, source.faces, `${node}: face order moved`);
      const worst = Math.max(...source.vertices.map((value, index) => Math.abs(value - at(placed.vertices, index))));
      assert.ok(worst <= report.maxDisplacementMm + 1e-9);
    }
    // A 300 mm bar quantized to int16 is still under five microns out.
    assert.ok(report.maxDisplacementMm < 0.01);
    assert.ok((report.after as number) < (report.before as number));
  });
});

test('the extension is declared and the texture coordinate is gone', () => {
  withFixture(target => {
    qglb.quantizeFile(target);
    const [document] = qglb.readGlb(target);
    assert.ok((document.extensionsRequired as string[]).includes(qglb.EXTENSION));
    assert.ok((document.extensionsUsed as string[]).includes(qglb.EXTENSION));
    const accessors = document.accessors as Accessor[];
    const views = document.bufferViews as View[];
    for (const mesh of document.meshes as GltfMesh[]) {
      for (const primitive of mesh.primitives) {
        assert.ok(!('TEXCOORD_0' in primitive.attributes));
        const position = at(accessors, primitive.attributes.POSITION) as PositionAccessor;
        assert.ok(position.componentType === qglb.SHORT && position.type === 'VEC3');
        assert.ok(position.min.length && position.max.length, 'a POSITION accessor must carry min/max');
        const normal = at(accessors, primitive.attributes.NORMAL);
        assert.ok(normal.componentType === qglb.BYTE && normal.normalized === true);
        assert.equal(at(views, normal.bufferView).byteStride, 4);
        assert.equal(at(accessors, primitive.indices).componentType, qglb.UNSIGNED_SHORT);
      }
    }
    // Every dropped attribute takes its accessor and its bytes with it.
    const referenced = new Set<number>();
    for (const mesh of document.meshes as GltfMesh[]) {
      for (const primitive of mesh.primitives) {
        for (const value of Object.values(primitive.attributes)) referenced.add(value);
        referenced.add(primitive.indices);
      }
    }
    assert.deepEqual([...referenced].sort((a, b) => a - b), accessors.map((_accessor, index) => index));
  });
});

test('vertex attributes are four-byte aligned', () => {
  withFixture(target => {
    qglb.quantizeFile(target);
    const [document] = qglb.readGlb(target);
    const sizes: Record<number, number> = { [qglb.BYTE]: 1, [qglb.UNSIGNED_BYTE]: 1, [qglb.SHORT]: 2, [qglb.UNSIGNED_SHORT]: 2, [qglb.UNSIGNED_INT]: 4, [qglb.FLOAT]: 4 };
    (document.accessors as Accessor[]).forEach((accessor, index) => {
      const view = at(document.bufferViews as View[], accessor.bufferView);
      assert.equal(view.byteOffset % 4, 0);
      const stride = view.byteStride;
      if (stride !== undefined) assert.equal(stride % 4, 0);
      if (view.target === 34962) {
        const item = must(qglb.COMPONENTS[accessor.type], 'the component count') * must(sizes[accessor.componentType], 'the component size');
        assert.equal((stride ?? item) % 4, 0, `accessor ${index} elements are not 4-byte aligned`);
      }
    });
  });
});

test('quantizing twice changes nothing', () => {
  withFixture(target => {
    qglb.quantizeFile(target);
    const once = fs.readFileSync(target);
    const second = qglb.quantizeFile(target);
    assert.equal(second.alreadyQuantized, true);
    assert.equal(second.changed, false);
    assert.deepEqual(fs.readFileSync(target), once);
  });
});

test('a uniform scale keeps the node transform a similarity', () => {
  withFixture(target => {
    qglb.quantizeFile(target);
    const [document] = qglb.readGlb(target);
    let placed = 0;
    for (const node of document.nodes as GltfNode[]) {
      if (!('mesh' in node)) continue;
      const matrix = qglb.nodeMatrix(node);
      const scales = [0, 1, 2].map(column => Math.hypot(...[0, 1, 2].map(row => at(at(matrix, row), column))));
      for (const scale of scales) assert.ok(Math.abs(scale - at(scales, 0)) <= 1e-12 * Math.abs(at(scales, 0)), `${node.name}: non-uniform scale`);
      placed += 1;
    }
    assert.ok(placed);
  });
});

test('a placeholder file is not a GLB', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quantize-glb-test-'));
  try {
    const placeholder = path.join(directory, 'placeholder.glb');
    fs.writeFileSync(placeholder, 'not a glb');
    assert.equal(qglb.isGlb(placeholder), false);
    assert.equal(qglb.isGlb(path.join(directory, 'missing.glb')), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
