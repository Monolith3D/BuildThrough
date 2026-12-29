import test from 'node:test';
import assert from 'node:assert/strict';
import { faceAppearanceProblems, MESH_METHOD, PART_LIBRARY_FORMAT, bundleProblems, partGlbProblems, requiresPartLibrary } from '../../pipeline/mesh_rules.ts';

const stamped = (method: string, materials: string[]) => ({
  asset: { extras: { partLibrary: { format: PART_LIBRARY_FORMAT, meshMethod: method } } },
  meshes: materials.map(() => ({ extras: { meshMethod: method } })), materials: materials.map(name => ({ name })),
});

test('a bundle from the part library at the one method passes', () => {
  assert.deepEqual(bundleProblems(stamped(MESH_METHOD, ['Aluminum - Satin', 'ABS (Black)'])), []);
});

test('a bundle from a STEP intake is refused', () => {
  assert.equal(bundleProblems({ asset: {}, meshes: [{}], materials: [{ name: 'Source Color 011 011 011' }] }).length, 1);
});

test('a bundle at another resolution or with an unnamed appearance is refused', () => {
  assert.ok(bundleProblems(stamped('deflection=0.05mm', ['Aluminum - Satin'])).length >= 2);
  assert.ok(bundleProblems(stamped(MESH_METHOD, ['Source Color 233 233 235', 'unmapped'])).some(p => p.includes('appearance name')));
});

test('a part GLB without its method, frame or faces is refused', () => {
  const ok = { asset: { extras: { meshMethod: MESH_METHOD, units: 'cm', frame: 'component', faces: [[0, 0, 2, 0, 0]] } },
    meshes: [{ primitives: [{}] }], materials: [{ name: 'Steel - Satin' }] };
  assert.deepEqual(partGlbProblems(ok, 'M3x8 BHCS'), []);
  assert.ok(partGlbProblems({ ...ok, asset: { extras: { units: 'cm', frame: 'component' } } }, 'x').length >= 2);
});

test('only a row that asks for it requires the part library', () => {
  assert.equal(requiresPartLibrary({ geometry: 'part-library' }), true);
  assert.equal(requiresPartLibrary({ manifest: 'x' }), false);
  assert.equal(requiresPartLibrary(null), false);
});

test('every face group keeps its source finish, even if the unused material is still in the bundle', () => {
  const motor = (a: number, b: number) => ({
    meshes: [{ name: 'motor', primitives: [{ indices: 0, material: a }, { indices: 1, material: b }] }],
    materials: [{ name: 'Black' }, { name: 'Steel' }], accessors: [{ count: 15 }, { count: 6 }]
  });
  const source = motor(0, 1);
  assert.deepEqual(faceAppearanceProblems(source, motor(0, 1)), []);
  assert.match(faceAppearanceProblems(source, motor(0, 0)).join(' '), /motor.*faces 1-2.*Steel.*Black/);
  assert.equal(faceAppearanceProblems(source, motor(1, 0)).length, 2);
  assert.match(faceAppearanceProblems(source, motor(0, 9)).join(' '), /Steel.*no appearance/);
});

test('quantization can renumber buffers and narrow indices but cannot move a finish to other faces', () => {
  const part = (width: 2 | 4, positions: number[]) => ({
    meshes: [{ extras: { part: 'Sleeve' }, primitives: positions.map((position, i) => ({
      attributes: { POSITION: position }, indices: i, material: i
    })) }],
    materials: [{ name: 'Black' }, { name: 'Steel' }],
    bufferViews: [0, 1].map(i => ({ byteOffset: i * width * 3, byteLength: width * 3 })),
    accessors: [0, 1].map(i => ({ bufferView: i, count: 3, componentType: width === 4 ? 5125 : 5123, type: 'SCALAR' }))
  });
  const a = part(4, [2, 5]), b = part(2, [2, 3]);
  const raw = Buffer.from(new Uint32Array([0, 1, 2, 2, 3, 0]).buffer);
  const packed = Buffer.from(new Uint16Array([0, 1, 2, 2, 3, 0]).buffer);
  assert.deepEqual(faceAppearanceProblems(a, b, raw, packed), []);
  assert.match(faceAppearanceProblems(a, part(2, [3, 2]), raw, packed).join(' '), /Sleeve.*different faces carry Steel/);
  const swapped = Buffer.from(new Uint16Array([2, 3, 0, 0, 1, 2]).buffer);
  assert.match(faceAppearanceProblems(a, b, raw, swapped).join(' '), /Sleeve.*different faces carry Black/);
});

test('a primitive with no POSITION reports the lost binding', () => {
  const part = (attributes: object) => ({ meshes: [{ name: 'Nut', primitives: [{ attributes, material: 0 }] }], materials: [{ name: 'Steel' }], accessors: [{ count: 3 }] });
  assert.match(faceAppearanceProblems(part({ POSITION: 0 }), part({})).join(' '), /Nut.*Steel/);
});
