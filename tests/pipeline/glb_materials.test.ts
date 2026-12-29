// The materials of a binary glTF, per geometry, as trimesh loaded them for the
// import's material discovery (pipeline/studio_import.ts discoverGlbMaterials).
//
// The expected values are what trimesh 4.12 gave for the same file: uint8 RGBA
// colours rounded half to even, an opaque alpha added to an RGB triple, the
// default grey for a zero colour, one entry per triangle primitive with a
// material, none for lines or an unsupported mode.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { glbMaterials } from '../../pipeline/glb_materials.ts';
import { glbBytes } from '../../pipeline/quantize_glb.ts';
import { plain } from '../../server/storage_json.ts';
import { discoverImportMaterials } from '../../pipeline/studio_import.ts';

type Dict = Record<string, unknown>;

/** One triangle, and a document whose meshes reference it with the given primitives. */
function sampleGlb(materials: unknown[], meshes: Dict[][]): Buffer {
  const binary = Buffer.alloc(48);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) => binary.writeFloatLE(value, index * 4));
  [0, 1, 2].forEach((value, index) => binary.writeUInt32LE(value, 36 + index * 4));
  const document: Dict = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 48 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 12 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5125, count: 3, type: 'SCALAR' },
    ],
    materials,
    meshes: meshes.map((primitives, index) => ({ name: `mesh${index}`, primitives: primitives.map(extra => ({ attributes: { POSITION: 0 }, indices: 1, ...extra })) })),
    nodes: meshes.map((_primitives, index) => ({ name: `node${index}`, mesh: index })),
    scenes: [{ nodes: meshes.map((_primitives, index) => index) }],
    scene: 0,
  };
  return glbBytes(document, binary);
}

const SAMPLE_MATERIALS = [
  { name: 'Steel_-_Satin', pbrMetallicRoughness: { baseColorFactor: [0.5, 0.2, 1.0, 0.3], metallicFactor: 1, roughnessFactor: 0.25 } },
  { name: 'Plain' },
  { name: 'Red', pbrMetallicRoughness: { baseColorFactor: [1.0, 0.0, 0.0024] } },
  { name: 'Grey', pbrMetallicRoughness: { baseColorFactor: 0, roughnessFactor: 2 } },
];

const SAMPLE_MESHES: Dict[][] = [
  [{ material: 0 }],
  [{ material: 1 }, { material: 2, mode: 5 }],
  [{}],
  [{ material: 3, mode: 1 }],
  [{ material: 3, mode: 6 }],
  [{ material: 0 }],
  [{ material: -1 }],
];

function withGlb(data: Buffer, action: (directory: string, target: string) => void): void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'glb-materials-'));
  try {
    const target = path.join(directory, 'shared.glb');
    fs.writeFileSync(target, data);
    action(directory, target);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('each triangle primitive with a material gives trimesh\'s PBR material', () => withGlb(sampleGlb(SAMPLE_MATERIALS, SAMPLE_MESHES), (_directory, target) => {
  assert.deepEqual(glbMaterials(target), [
    { name: 'Steel_-_Satin', baseColorFactor: [128, 51, 255, 76], metallicFactor: 1, roughnessFactor: 0.25 },
    { name: 'Plain', baseColorFactor: null, metallicFactor: null, roughnessFactor: null },
    { name: 'Red', baseColorFactor: [255, 0, 1, 255], metallicFactor: null, roughnessFactor: null },
    { name: 'Steel_-_Satin', baseColorFactor: [128, 51, 255, 76], metallicFactor: 1, roughnessFactor: 0.25 },
    { name: 'Grey', baseColorFactor: [102, 102, 102, 255], metallicFactor: null, roughnessFactor: 2 },
  ]);
}));

test('the import discovers the GLB materials when there is no appearance source', () => withGlb(sampleGlb(SAMPLE_MATERIALS, SAMPLE_MESHES), directory => {
  // Values as Python produced them: a uint8 channel above 1 is divided by 255,
  // a channel of exactly 1 stays 1.0, factors are clamped to 0..1.
  assert.deepEqual(plain(discoverImportMaterials(directory)), [
    { sourceId: 'n:grey', name: 'Grey', uses: 1, values: { color: [0.4, 0.4, 0.4], metal: 0, rough: 1, opacity: 1 } },
    { sourceId: 'n:plain', name: 'Plain', uses: 1, values: { color: [0.5, 0.5, 0.5], metal: 0, rough: 0.45, opacity: 1 } },
    { sourceId: 'n:red', name: 'Red', uses: 1, values: { color: [1, 0, 1], metal: 0, rough: 0.45, opacity: 1 } },
    { sourceId: 'n:steel-satin', name: 'Steel - Satin', uses: 2, values: { color: [128 / 255, 51 / 255, 1], metal: 1, rough: 0.25, opacity: 76 / 255 } },
  ]);
}));

test('a file trimesh could not load discovers nothing', () => {
  withGlb(Buffer.from('changed after the gate'), directory => {
    assert.throws(() => glbMaterials(path.join(directory, 'shared.glb')), /not a binary glTF file/);
    assert.deepEqual(discoverImportMaterials(directory), []);
  });
  withGlb(sampleGlb([{ name: 'Bad', pbrMetallicRoughness: { baseColorFactor: [1, 0] } }], [[{ material: 0 }]]), (_directory, target) => {
    assert.throws(() => glbMaterials(target), /Colors not of appropriate shape/);
  });
  withGlb(sampleGlb([{ name: 'Only' }], [[{ material: 1 }]]), (_directory, target) => {
    assert.throws(() => glbMaterials(target), /list index out of range/);
  });
  withGlb(sampleGlb([{ name: 'Mode', alphaMode: 'sometimes' }], [[{ material: 0 }]]), (_directory, target) => {
    assert.throws(() => glbMaterials(target), /incorrect alphaMode/);
  });
});
