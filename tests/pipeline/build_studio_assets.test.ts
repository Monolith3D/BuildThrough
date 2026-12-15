// Project GLB material identity and surface groups (pipeline/build_studio_assets.ts).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as assets from '../../pipeline/build_studio_assets.ts';
import { packGlb, placedPartGroups, readPackSpec, type Group } from '../../pipeline/build_library_pack.ts';
import { STANDARD_COMPONENTS_ENV } from '../../server/project_files.ts';

import { must } from '../../server/checked.ts';

interface GlbMaterial { name: string; pbrMetallicRoughness: { metallicFactor: number; roughnessFactor: number; baseColorFactor: number[] } }
interface GlbJson { materials: GlbMaterial[]; nodes: { name: string }[] }
interface FaceGroupsDoc { components: { Extrusion: { groups: number[][] }[] } }

function glbJson(file: string): GlbJson {
  const data = fs.readFileSync(file);
  const jsonLength = data.readUInt32LE(12);
  assert.equal(data.readUInt32LE(16), 0x4e4f534a);
  return JSON.parse(data.subarray(20, 20 + jsonLength).toString('utf-8')) as GlbJson;
}

function withRoot(action: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'build-builder-assets-'));
  try {
    fs.mkdirSync(path.join(root, 'components'));
    action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function write(file: string, lines: string[]): void {
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf-8');
}

const quiet = { log: (): void => {} };

test('equal colour material names remain distinct', () => {
  withRoot(root => {
    const components = path.join(root, 'components');
    write(path.join(components, 'extrusion.mtl'), ['newmtl Aluminum_-_Satin', 'Kd 0.5 0.5 0.5', 'newmtl Paint_-_Metallic_(Black)', 'Kd 0.5 0.5 0.5']);
    write(path.join(components, 'extrusion.obj'), [
      'mtllib extrusion.mtl', 'o Extrusion', 'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 1 1 0',
      'usemtl Aluminum_-_Satin', 'f 1 2 3', 'usemtl Paint_-_Metallic_(Black)', 'f 2 4 3',
    ]);
    const report = assets.buildGeometry({ Extrusion: 'extrusion.obj' }, null, { root, ...quiet });
    const payload = glbJson(path.join(root, 'shared.glb'));
    const names = payload.materials.map(material => material.name).sort();
    assert.deepEqual(names, ['Aluminum - Satin', 'Paint - Metallic (Black)']);
    assert.equal(report.materials, 2);
    const faceGroups = JSON.parse(fs.readFileSync(path.join(root, 'face_groups.components.json'), 'utf-8')) as FaceGroupsDoc;
    const meshes = faceGroups.components.Extrusion;
    assert.equal(meshes.reduce((sum, mesh) => sum + mesh.groups.reduce((inner, group) => inner + group.length, 0), 0), 2);
  });
});

test('Fusion PBR replaces the OBJ fallback colours', () => {
  withRoot(root => {
    const components = path.join(root, 'components');
    write(path.join(components, 'sample.mtl'), ['newmtl Aluminum_-_Satin_1', 'Kd 0.5 0.5 0.5']);
    write(path.join(components, 'sample.obj'), ['mtllib sample.mtl', 'o Sample', 'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'usemtl Aluminum_-_Satin_1', 'f 1 2 3']);
    const appearanceSource = {
      schema: 1,
      source: { kind: 'autodesk-fusion', document: 'Sample' },
      aliases: { 'aluminum-satin': 'Aluminum - Satin', 'aluminum-satin-1': 'Aluminum - Satin' },
      materials: { 'Aluminum - Satin': { pbr: { baseColorFactor: [0.91, 0.90, 0.89, 1.0], metallicFactor: 1.0, roughnessFactor: 0.26 } } },
    };
    const report = assets.buildGeometry({ Sample: 'sample.obj' }, appearanceSource, { root, ...quiet });
    const payload = glbJson(path.join(root, 'shared.glb'));
    const material = must(payload.materials.find(row => row.name === 'Aluminum - Satin'), 'the Aluminum - Satin material');
    const pbr = material.pbrMetallicRoughness;
    assert.equal(pbr.metallicFactor, 1.0);
    assert.equal(pbr.roughnessFactor, 0.26);
    assert.notDeepEqual(pbr.baseColorFactor.slice(0, 3), [0.5, 0.5, 0.5]);
    assert.equal(report.fusionAppearances, true);
  });
});

test('body OBJs load in sorted order when the component OBJ is missing', () => {
  withRoot(root => {
    const components = path.join(root, 'components');
    write(path.join(components, 'Bracket_Left__b1.obj'), ['v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 1 1 0', 'f 1 2 3', 'f 2 4 3']);
    write(path.join(components, 'Bracket_Left__b0.obj'), ['v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'f 1 2 3']);
    const loaded = assets.loadComponent('Bracket (Left)', 'Bracket_Left.obj', { root });
    assert.deepEqual(loaded.map(([, mesh]) => assets.faceCount(mesh)), [1, 2]);
    assert.throws(() => assets.loadComponent('Nothing', 'Nothing.obj', { root }), /missing component OBJ: Nothing.obj/);
    const report = assets.buildGeometry({ 'Bracket (Left)': 'Bracket_Left.obj' }, null, { root, ...quiet });
    assert.equal(report.nodes, 2);
    const nodes = glbJson(path.join(root, 'shared.glb')).nodes.map(node => node.name);
    assert.deepEqual(nodes, ['world', 'Bracket_Left--0', 'Bracket_Left--1']);
  });
});

test('surface groups join shallow folds and stop at sharp ones', () => {
  const vertices: number[] = [];
  const faces: number[] = [];
  // a strip of quads bent by 7.5 degrees per step, then a 90 degree fold
  const angles = [0, 7.5, 15, 105];
  angles.forEach(degrees => {
    const radians = degrees * Math.PI / 180;
    vertices.push(Math.cos(radians), Math.sin(radians), 0, Math.cos(radians), Math.sin(radians), 1);
  });
  for (let step = 0; step + 1 < angles.length; step += 1) {
    const a = step * 2, b = a + 1, c = a + 2, d = a + 3;
    faces.push(a, c, b, b, c, d);
  }
  const mesh: assets.BuilderMesh = {
    vertices: Float64Array.from(vertices), faces: Uint32Array.from(faces),
    vertexNormals: null, uv: null, material: null, textured: false,
  };
  assert.deepEqual(assets.surfaceFaceGroups(mesh), [[0, 1, 2, 3], [4, 5]]);
});

test('sani', () => {
  assert.equal(assets.sani('_M3x6 BHCS (black)_'), 'M3x6_BHCS_black');
  assert.equal(assets.sani('1515 Corner-angle'), '1515_Corner_angle');
});

test('library pack places parts by recorded transform, packs GLBs, reads specs, and requires explicit inputs', () => {
  const row = { libraryKey: 'Fasteners/x.sc', rotationRows: [[0, 0, -1], [0, 1, 0], [1, 0, 0]] as [[number, number, number], [number, number, number], [number, number, number]], translationMm: [2, 0, 0] as [number, number, number], placementBoxMm: [[2, 0, 0], [3, 1, 1]] as [[number, number, number], [number, number, number]] };
  const groups: Group[] = [['Steel - Satin', [[0, 0, -1], [1, 0, 0], [0, 1, 0]], [[0, 0, 1], [0, 0, 1], [0, 0, 1]], [0, 1, 2]]];
  const { groups: placed, boxErrorMm } = placedPartGroups(groups, row);
  assert.deepEqual(must(placed[0], 'placed[0]')[1], [[3, 0, 0], [2, 0, 1], [2, 1, 0]]);
  assert.equal(boxErrorMm, 0);

  const root = path.resolve(import.meta.dirname, '..', '..');
  const spec = readPackSpec(path.join(root, 'tests/fixtures/frame/hardware-pack.json'));
  assert.deepEqual(Object.keys(spec.parts), ['M5x8 BHCS', 'corner-single']);
  assert.equal(must(spec.parts['M5x8 BHCS'], 'm5x8').libraryKey, 'fasteners/m5x8.sc');

  const glb = packGlb([{ part: 'a', extras: {}, groups }], {});
  assert.equal(glb.readUInt32LE(0), 0x46546c67);

  const run = spawnSync(process.execPath, ['pipeline/build_library_pack.ts', 'pack.json', 'pack.glb'], { cwd: root, encoding: 'utf8', env: { ...process.env, [STANDARD_COMPONENTS_ENV]: '' } });
  assert.equal(run.status, 2);
  assert.match(run.stderr, new RegExp(`--library <dir> or set ${STANDARD_COMPONENTS_ENV}`));
});
