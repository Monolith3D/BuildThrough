import test from 'node:test';
import assert from 'node:assert/strict';
import { MESH_METHOD, PART_LIBRARY_FORMAT, bundleProblems, partGlbProblems, requiresPartLibrary } from '../../pipeline/mesh_rules.ts';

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
