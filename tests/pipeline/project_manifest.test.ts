// The project manifest: stable occurrence ids across re-imports, the stored
// slim shape, the comp -> OBJ map read from either shape, and the shipped
// manifests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildManifest, componentObjects, dumpManifest, fusionPathsFromSidecar, objectPathFor, oldFusionPaths, roundedMatrix, slimManifest, writeProjectManifest } from '../../pipeline/project_manifest.ts';
import type { SlimCounts } from '../../pipeline/project_manifest.ts';
import { MATRIX_EPS, rigidMatrix } from '../../pipeline/placement.ts';
import { at, must } from '../../server/checked.ts';
import { jsonEquals, numberValueOf } from '../../server/json_value.ts';
import { importChanges, reachingParts } from '../../server/import_report.ts';
import { parse } from '../../server/storage_json.ts';

// Type aliases rather than interfaces, so a parsed JSON value casts to them.
/** A manifest part, the keys these tests read or delete. */
type ManifestPart = {
  occId: string; geomId?: string; componentId?: string; name?: string; comp?: string; rel?: string[];
  sourcePath?: string; path: string; m: unknown; c: unknown; obj?: string;
};
/** One manifest entry in either the legacy or the slim shape. */
type ManifestEntry = { doc?: string; variant?: string; parts: ManifestPart[]; objects?: Record<string, string> };
type Manifest = Record<string, ManifestEntry>;
/** The face-group sidecar keys the writer test reads. */
type FaceGroupsDoc = { format: string; groups: Record<string, unknown> };

function legacyEntry(): ManifestEntry {
  return {
    doc: 'sample',
    variant: 'sample',
    parts: [
      {
        occId: 'occ_a',
        geomId: 'geo_a',
        componentId: 'cmp_a',
        name: 'Bolt:1',
        comp: 'M3 bolt',
        rel: ['Frame:1', 'Bolt:1'],
        sourcePath: 'Frame:1+Bolt:1',
        path: 'Frame:1+Bolt:1',
        m: [1.0, 0.0, 0.0, 1.2345678901234, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, -2.465221557162504e-12, 0.0, 0.0, 0.0, 1.0],
        c: [1.23456789, 0.0, 0.0],
        obj: 'components/M3_bolt.obj',
      },
    ],
  };
}

/** The slim shape slim_manifest writes: no per-part obj or duplicate sourcePath, one objects map. */
function slimEntry(): ManifestEntry {
  const entry = legacyEntry();
  const part = at(entry.parts, 0);
  delete part.obj;
  delete part.sourcePath;
  entry.objects = { 'M3 bolt': 'components/M3_bolt.obj' };
  return entry;
}

function partsByPath(manifest: Manifest, entryId: string): Record<string, ManifestPart> {
  return Object.fromEntries(must(manifest[entryId], `the ${entryId} entry`).parts.map(part => [part.path, part]));
}

test('occurrence ids survive wrapper paths and geometry re-exports', () => {
  const oldManifest = {
    'example:1': {
      parts: [
        { occId: 'occ_path', geomId: 'geo_old_bolt', sourcePath: 'Section:1+Bolt:1', c: [10.0, 0.0, 0.0] },
        { occId: 'occ_exact', geomId: 'geo_exact', sourcePath: 'Exact:1+Part:1', c: [0.0, 0.0, 0.0] },
        { occId: 'occ_geometry', geomId: 'geo_shared', sourcePath: 'Old:1+Widget:1', c: [50.0, 0.0, 0.0] },
      ],
    },
  };
  const ones = Array.from({ length: 16 }, () => 1.0);
  const occurrences = [
    { path: 'Document:1+Section:1+Bolt:1+=>product:1', comp: 'bolt_new', c: [10.0, 0.0, 0.0], m: ones },
    { path: 'Document:1+Detached:1+Section:1+Bolt:1+=>product:1', comp: 'bolt_new', c: [10.0, 0.0, 0.0], m: ones },
    { path: 'Exact:1+Part:1', comp: 'exact', c: [0.0, 0.0, 0.0], m: ones },
    { path: 'New:1+Widget:1', comp: 'shared', c: [51.0, 0.0, 0.0], m: ones },
  ];
  const identities = { bolt_new: { geomHash: 'new_bolt' }, exact: { geomHash: 'exact' }, shared: { geomHash: 'shared' } };
  const objMap = Object.fromEntries(Object.keys(identities).map(key => [key, `${key}.obj`]));
  const [result, report] = buildManifest('example', occurrences, identities, objMap, { oldManifest });
  const built = result as Manifest;
  const parts = partsByPath(built, 'example:1');
  const byPath = (key: string): ManifestPart => must(parts[key], `the ${key} part`);
  assert.equal(byPath('Document:1+Section:1+Bolt:1+=>product:1').occId, 'occ_path');
  assert.notEqual(byPath('Document:1+Detached:1+Section:1+Bolt:1+=>product:1').occId, 'occ_path');
  assert.equal(byPath('Exact:1+Part:1').occId, 'occ_exact');
  assert.equal(byPath('New:1+Widget:1').occId, 'occ_geometry');
  assert.equal(report.matchedExact, 1);
  assert.equal(report.matchedByPath, 1);
  assert.equal(report.matchedByGeometry, 1);
  assert.equal(report.newOccurrences, 1);
  assert.deepEqual(report.orphanedOccurrences, []);
  assert.ok(Object.values(parts).every(part => !('sourcePath' in part) && !('obj' in part)));
  assert.deepEqual(must(built['example:1'], 'the example:1 entry').objects, Object.fromEntries(Object.keys(objMap).sort().map(key => [key, `components/${key}.obj`])));

  // Fusion can drop the version suffix from the document root on re-export
  // ("Doc v4:1" -> "Doc:1"): one old
  // root, one new root, tails identical, so the occurrence keeps its id even
  // though its geometry hash changed with the tessellation. A mixed-root
  // export (above) never takes this path.
  const renamedOld = {
    'heaters:1': {
      parts: [
        { occId: 'occ_keep', geomId: 'geo_a', path: 'Doc v4:1+Sec:1+Fan:3', c: [0.0, 1.0, 0.0] },
        { occId: 'occ_stub', geomId: 'geo_b', path: 'Doc v4:1+Sec:1+Stub:1', c: [5.0, 0.0, 0.0] },
      ],
    },
  };
  const [renamed, renamedReport] = buildManifest('heaters', [
    { path: 'Doc:1+Sec:1+Fan:3', comp: 'fan', c: [0.0, 1.0, 0.0], m: ones },
    { path: 'Doc:1+Ctx:1+Frame:1', comp: 'frame', c: [9.0, 9.0, 9.0], m: ones },
  ], { fan: { geomHash: 'fan_new' }, frame: { geomHash: 'frame' } }, { fan: 'fan.obj', frame: 'frame.obj' }, { oldManifest: renamedOld });
  const renamedParts = partsByPath(renamed as Manifest, 'heaters:1');
  assert.equal(must(renamedParts['Doc:1+Sec:1+Fan:3'], 'the fan part').occId, 'occ_keep');
  assert.ok(!['occ_keep', 'occ_stub'].includes(must(renamedParts['Doc:1+Ctx:1+Frame:1'], 'the frame part').occId));
  assert.equal(renamedReport.matchedByPath, 1);
  assert.equal(renamedReport.newOccurrences, 1);
  assert.deepEqual(renamedReport.orphanedOccurrences, ['occ_stub']);
});

test('a component without a geometry hash is refused', () => {
  assert.throws(() => buildManifest('x', [{ path: 'A:1', comp: 'a' }], {}, {}), /A:1: component "a" has no geometry hash/);
});

test('the manifest writer stores the slim shape, the face groups and the identity report', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'project-manifest-'));
  try {
    const write = (name: string, value: unknown): void => fs.writeFileSync(path.join(root, name), JSON.stringify(value));
    write('occurrences.json', [
      { path: 'Doc:1+Plate:2', comp: 'plate', m: [1, 0, 0, 1.23456789012345, 0, 1, 0, -2.4e-12, 0, 0, 1, 0, 0, 0, 0, 1], c: [0.1234567891, -1e-10, 3] },
      { path: 'Doc:1+Bolt:1', comp: 'bolt', m: null, c: null },
    ]);
    write('identities.json', { plate: { geomHash: 'p1' }, bolt: { geomHash: 'b1' } });
    write('comp_obj_map.json', { plate: 'plate.obj', bolt: 'bolt.obj' });
    write('face_groups.components.json', { components: { plate: [{ mesh: 0, groups: [[5, 3, 4, 9, -1, 4], []] }], nothing: [{ mesh: 1, groups: [[1]] }] } });
    const report = writeProjectManifest(root, 'demo');
    assert.equal(report.parts, 2);
    assert.equal(report.newOccurrences, 2);
    assert.equal(report.faceGroups, 1);
    const manifestText = fs.readFileSync(path.join(root, 'manifest.json'), 'utf8');
    assert.ok(!manifestText.includes('\n'), 'the stored manifest is compact');
    const manifest = parse(manifestText) as Manifest;
    assert.equal(dumpManifest(manifest), manifestText);
    const demo = must(manifest['demo:1'], 'the demo:1 entry');
    const [bolt, plate] = [at(demo.parts, 0), at(demo.parts, 1)];
    assert.equal(bolt.name, 'Bolt');
    assert.deepEqual(bolt.rel, ['Bolt:1']);
    assert.equal(bolt.m, null);
    assert.equal(plate.name, 'Plate');
    // Rotation at ten decimals, translation at nine, the centroid at six, -0.0 stored as 0.0.
    assert.ok(manifestText.includes('"m": [1.0,0.0,0.0,1.23456789,0.0,1.0,0.0,0.0,0.0,0.0,1.0,0.0,0.0,0.0,0.0,1.0]'));
    assert.ok(manifestText.includes('"c": [0.123457,0.0,3.0]'));
    assert.deepEqual(demo.objects, { bolt: 'components/bolt.obj', plate: 'components/plate.obj' });
    const faceGroups = parse(fs.readFileSync(path.join(root, 'face_groups.json'), 'utf8')) as FaceGroupsDoc;
    assert.equal(faceGroups.format, 'monolith-face-groups-v1');
    assert.deepEqual(Object.values(faceGroups.groups), [{ geometry: 'geo_p1', mesh: 0, ranges: [[3, 3], [9, 1]] }]);
    const identityReport = fs.readFileSync(path.join(root, 'identity_report.json'), 'utf8');
    assert.ok(identityReport.startsWith('{\n  "schemaVersion": 1,') && identityReport.endsWith('}\n'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the objects map reads both shapes', () => {
  assert.deepEqual(Object.fromEntries(componentObjects(legacyEntry())), { 'M3 bolt': 'components/M3_bolt.obj' });
  const slimmed = slimEntry();
  const objects = componentObjects(slimmed);
  assert.deepEqual(Object.fromEntries(objects), { 'M3 bolt': 'components/M3_bolt.obj' });
  assert.equal(objectPathFor(slimmed.parts[0], objects), 'components/M3_bolt.obj');
  // A part's own obj still wins over the map (the old shape).
  assert.equal(objectPathFor(legacyEntry().parts[0], new Map()), 'components/M3_bolt.obj');
});

test('slim drops the duplicate path and the repeated obj', () => {
  const [slimmed, counts] = slimManifest({ 'sample:1': legacyEntry() }) as [Manifest, SlimCounts];
  const entry = must(slimmed['sample:1'], 'the sample:1 entry');
  const part = at(entry.parts, 0);
  assert.ok(!('sourcePath' in part) && !('obj' in part));
  assert.deepEqual(entry.objects, { 'M3 bolt': 'components/M3_bolt.obj' });
  assert.deepEqual(counts, { parts: 1, sourcePath: 1, obj: 1, rounded: 1 });
  // Identity, naming and structure are untouched.
  assert.equal(part.occId, 'occ_a');
  assert.equal(part.path, 'Frame:1+Bolt:1');
  assert.deepEqual(part.rel, ['Frame:1', 'Bolt:1']);
  // The slim shape reads the same as the one slimEntry builds by hand.
  assert.deepEqual(Object.fromEntries(componentObjects(slimmed['sample:1'])), Object.fromEntries(componentObjects(slimEntry())));
});

test('a sourcePath that is not a duplicate is kept', () => {
  const entry = legacyEntry();
  at(entry.parts, 0).sourcePath = 'Other:1+Bolt:1';
  const [slimmed, counts] = slimManifest({ 'sample:1': entry }) as [Manifest, SlimCounts];
  assert.equal(at(must(slimmed['sample:1'], 'the sample:1 entry').parts, 0).sourcePath, 'Other:1+Bolt:1');
  assert.equal(counts.sourcePath, 0);
});

test('slim is idempotent', () => {
  const [once] = slimManifest({ 'sample:1': legacyEntry() });
  const [twice, counts] = slimManifest(parse(dumpManifest(once)));
  assert.ok(jsonEquals(twice, once));
  assert.equal(dumpManifest(twice), dumpManifest(once));
  assert.equal(counts.sourcePath, 0);
  assert.equal(counts.obj, 0);
  assert.equal(counts.rounded, 0);
});

test('rounding stays inside the rigid transform budget', () => {
  // A 30-degree rotation is the case that six decimals loses.
  const angle = (30.0 * Math.PI) / 180;
  const values = [
    Math.cos(angle), -Math.sin(angle), 0.0, 12.3456789012345,
    Math.sin(angle), Math.cos(angle), 0.0, -0.000000000123,
    0.0, 0.0, 1.0, 400.987654321,
    0.0, 0.0, 0.0, 1.0,
  ];
  const coarse = values.map(value => Math.round(value * 1e6) / 1e6);
  assert.throws(() => rigidMatrix(coarse), /not a proper rigid transform/);
  const stored = roundedMatrix(values) as unknown[];
  rigidMatrix(stored);
  const delta = Math.max(...stored.map((value, index) => Math.abs(numberValueOf(value) - at(values, index))));
  assert.ok(delta < MATRIX_EPS);
});

test("an export's occurrence sidecar keys identity by the CAD path and component, ahead of geometry", () => {
  // Two old roots, so the renamed-root tail rule does not apply, and every mesh is new: only the sidecar ties
  // "_Doc:1+A:1+Bolt:1" to the old bolt.
  const oldManifest = {
    'demo:1': {
      parts: [
        { occId: 'occ_bolt', geomId: 'geo_old_bolt', path: 'Frame:1+A:1+Bolt:1', c: [0.0, 0.0, 0.0] },
        { occId: 'occ_nut', geomId: 'geo_old_nut', path: 'Frame:1+A:1+Nut:1', c: [5.0, 0.0, 0.0] },
        { occId: 'occ_other', geomId: 'geo_other', path: 'Other:1+B:1', c: [90.0, 0.0, 0.0] },
      ],
    },
  };
  const ones = Array.from({ length: 16 }, () => 1.0);
  const occurrences = [
    { path: '_Doc:1+A:1+Bolt:1', comp: 'bolt', c: [0.0, 0.0, 0.0], m: ones },
    { path: '_Doc:1+A:1+Nut:1', comp: 'nut', c: [5.0, 0.0, 0.0], m: ones },
  ];
  const identities = { bolt: { geomHash: 'new_bolt' }, nut: { geomHash: 'new_nut' } };
  const objMap = { bolt: 'bolt.obj', nut: 'nut.obj' };
  const sidecar = { occurrences: [{ path: 'A:1+Bolt:1', component: 'Bolt' }, { path: 'A:1+Nut:1', component: 'M3 nut' }, { path: 'A:1', component: 'A' }] };
  const fusionPaths = fusionPathsFromSidecar(occurrences, sidecar);
  assert.deepEqual([...fusionPaths], [['_Doc:1+A:1+Bolt:1', { path: 'A:1+Bolt:1', component: 'Bolt' }], ['_Doc:1+A:1+Nut:1', { path: 'A:1+Nut:1', component: 'M3 nut' }]]);
  const identity = { occurrences: { occ_bolt: { path: 'A:1+Bolt:1', name: 'Bolt' }, occ_nut: { path: 'A:1+Nut:1', name: 'Nut' }, occ_other: { path: 'B:1', name: 'B' } } };
  const ids = (manifest: unknown): Record<string, unknown> => Object.fromEntries((manifest as Manifest)['demo:1']?.parts.map(part => [part.path, part.occId]) ?? []);

  const [without, plain] = buildManifest('demo', occurrences, identities, objMap, { oldManifest });
  assert.ok(!Object.values(ids(without)).some(id => id === 'occ_bolt' || id === 'occ_nut'), 'nothing matched without the sidecar');
  assert.equal(plain.newOccurrences, 2);
  assert.equal('matchedByFusionPath' in plain, false);

  const [withSidecar, report] = buildManifest('demo', occurrences, identities, objMap, { oldManifest, fusionPaths, oldFusionPaths: oldFusionPaths(identity) });
  assert.equal(ids(withSidecar)['_Doc:1+A:1+Bolt:1'], 'occ_bolt');
  // The same path with another component is another part.
  assert.notEqual(ids(withSidecar)['_Doc:1+A:1+Nut:1'], 'occ_nut');
  assert.equal(report.matchedByFusionPath, 1);
  assert.equal(report.newOccurrences, 1);
  assert.deepEqual(report.orphanedOccurrences, ['occ_nut', 'occ_other']);
});

// A container renamed between two imports (a CAD tool renaming a container after the active configuration row):
// the parts beneath it keep their relative paths and their identity.
// Every mesh is new here, so neither the path nor the geometry tier can tie them.
type RenameReport = Record<string, unknown> & {
  matchedByContainerRename?: number; containerRenames?: { from: string; to: string; kept: number }[];
  ambiguousContainerRenames?: { from: string[]; to: string[]; parts: { path: string; candidates: string[] }[] }[];
};
function renameCase(oldPaths: string[], newPaths: string[]): { ids: Record<string, string>; report: RenameReport } {
  const ones = Array.from({ length: 16 }, () => 1.0);
  const oldManifest = { 'demo:1': { parts: oldPaths.map((p, i) => ({ occId: `occ_${i}`, geomId: `geo_old_${i}`, path: p, c: [i * 100.0, 0.0, 0.0] })) } };
  const occurrences = newPaths.map((p, i) => ({ path: p, comp: `c${i}`, c: [i * 100.0, 0.0, 0.0], m: ones }));
  const identities = Object.fromEntries(newPaths.map((_, i) => [`c${i}`, { geomHash: `new_${i}` }]));
  const objMap = Object.fromEntries(newPaths.map((_, i) => [`c${i}`, `c${i}.obj`]));
  const [manifest, report] = buildManifest('demo', occurrences, identities, objMap, { oldManifest });
  const parts = must((manifest as Manifest)['demo:1'], 'the demo:1 entry').parts;
  return { ids: Object.fromEntries(parts.map(part => [part.path, part.occId])), report };
}

test('parts beneath a renamed container keep their identity', () => {
  const { ids, report } = renameCase(
    ['Doc:1+_Carriage+Plate:1', 'Doc:1+_Carriage+Plate:2', 'Doc:1+_Carriage+Idler:1+Bolt:1', 'Doc:1+Covers:1+Side:1'],
    ['Doc:1+_Carriage_SM:1+Plate:1', 'Doc:1+_Carriage_SM:1+Plate:2', 'Doc:1+_Carriage_SM:1+Idler:1+Bolt:1', 'Doc:1+Covers:1+Side:1', 'Doc:1+_Carriage_SM:1+Belt:1'],
  );
  assert.deepEqual([ids['Doc:1+_Carriage_SM:1+Plate:1'], ids['Doc:1+_Carriage_SM:1+Plate:2'], ids['Doc:1+_Carriage_SM:1+Idler:1+Bolt:1']], ['occ_0', 'occ_1', 'occ_2']);
  assert.equal(ids['Doc:1+Covers:1+Side:1'], 'occ_3');
  assert.ok(!['occ_0', 'occ_1', 'occ_2', 'occ_3'].includes(must(ids['Doc:1+_Carriage_SM:1+Belt:1'], 'the belt')));
  assert.equal(report.matchedByContainerRename, 3);
  assert.deepEqual(report.containerRenames, [{ from: 'Doc:1+_Carriage', to: 'Doc:1+_Carriage_SM:1', kept: 3 }]);
  assert.equal(report.ambiguousContainerRenames, undefined);
});

test('a container renamed inside a renamed container is found once its parent is', () => {
  const { ids, report } = renameCase(
    ['Doc:1+A:1+P:1', 'Doc:1+A:1+Q:1', 'Doc:1+A:1+B:1+X:1', 'Doc:1+A:1+B:1+Y:1'],
    ['Doc:1+A2:1+P:1', 'Doc:1+A2:1+Q:1', 'Doc:1+A2:1+B2:1+X:1', 'Doc:1+A2:1+B2:1+Y:1'],
  );
  assert.deepEqual(['P:1', 'Q:1', 'B2:1+X:1', 'B2:1+Y:1'].map(tail => ids['Doc:1+A2:1+' + tail]), ['occ_0', 'occ_1', 'occ_2', 'occ_3']);
  assert.deepEqual(report.containerRenames, [{ from: 'Doc:1+A:1', to: 'Doc:1+A2:1', kept: 2 }, { from: 'Doc:1+A:1+B:1', to: 'Doc:1+A2:1+B2:1', kept: 2 }]);
});

test('a container two old containers can explain is refused and listed with its candidates', () => {
  // Two Z axis variants of the old import both hold a bed: which one the new container is, is not the import's call.
  const { ids, report } = renameCase(
    ['Doc:1+_Z_axis:1+Bed:1', 'Doc:1+_Z_axis:1+Screw:1', 'Doc:1+_Z_axis_options+Bed:1', 'Doc:1+_Z_axis_options+Screw:1'],
    ['Doc:1+MGN9C:1+Bed:1', 'Doc:1+MGN9C:1+Screw:1'],
  );
  assert.ok(!Object.values(ids).some(id => id.startsWith('occ_') && /^occ_\d$/.test(id)), 'nothing is guessed');
  assert.equal(report.containerRenames, undefined);
  assert.deepEqual(report.ambiguousContainerRenames, [{
    from: ['Doc:1+_Z_axis:1', 'Doc:1+_Z_axis_options'], to: ['Doc:1+MGN9C:1'],
    parts: [{ path: 'Doc:1+MGN9C:1+Bed:1', candidates: ['occ_0', 'occ_2'] }, { path: 'Doc:1+MGN9C:1+Screw:1', candidates: ['occ_1', 'occ_3'] }],
  }]);
});

test('a renamed root still matches by the path tier, with no container rename', () => {
  const { ids, report } = renameCase(['Doc v4:1+Sec:1+Fan:3', 'Doc v4:1+Sec:1+Fan:4'], ['Doc:1+Sec:1+Fan:3', 'Doc:1+Sec:1+Fan:4']);
  assert.deepEqual([ids['Doc:1+Sec:1+Fan:3'], ids['Doc:1+Sec:1+Fan:4']], ['occ_0', 'occ_1']);
  assert.equal(report.matchedByPath, 2);
  assert.equal(report.containerRenames, undefined);
});

test('a component the sidecar shows was replaced keeps no identity in any later tier', () => {
  // Review round 2 of 3ca5ad64: the sidecar tier refused Original -> Replacement at one CAD path, and the renamed
  // container tier then joined them anyway. Conflicting component evidence binds every tier.
  const ones = Array.from({ length: 16 }, () => 1.0);
  const oldManifest = { 'demo:1': { parts: [{ occId: 'old_0', geomId: 'geo_old_0', path: 'Doc+A+Part:1', c: [0.0, 0.0, 0.0] }] } };
  const occurrences = [{ path: 'Doc+B+Part:1', comp: 'replacement', c: [0.0, 0.0, 0.0], m: ones }];
  const run = (fusion: boolean): [Record<string, string>, Record<string, unknown>] => {
    const [manifest, report] = buildManifest('demo', occurrences, { replacement: { geomHash: 'new_0' } }, { replacement: 'replacement.obj' }, {
      oldManifest,
      ...(fusion ? {
        fusionPaths: new Map([['Doc+B+Part:1', { path: 'A+Part:1', component: 'Replacement' }]]),
        oldFusionPaths: new Map([['old_0', { path: 'A+Part:1', component: 'Original' }]]),
      } : {}),
    });
    return [Object.fromEntries(must((manifest as Manifest)['demo:1'], 'the entry').parts.map(part => [part.path, part.occId])), report];
  };
  const [ids, report] = run(true);
  assert.notEqual(ids['Doc+B+Part:1'], 'old_0', 'the replacement took the old identity');
  assert.equal(report.containerRenames, undefined);
  assert.equal(report.newOccurrences, 1);
  assert.deepEqual(report.orphanedOccurrences, ['old_0']);
  // Without component evidence the same paths are one part beneath a renamed container.
  assert.equal(run(false)[0]['Doc+B+Part:1'], 'old_0');
  // Plain STEP component names that differ refuse the pair as well.
  const [plain] = buildManifest('demo', occurrences, { replacement: { geomHash: 'new_0' } }, { replacement: 'replacement.obj' },
    { oldManifest: { 'demo:1': { parts: [{ occId: 'old_0', geomId: 'geo_old_0', comp: 'original', path: 'Doc+A+Part:1', c: [0.0, 0.0, 0.0] }] } } });
  assert.notEqual(must((plain as Manifest)['demo:1'], 'the entry').parts[0]?.occId, 'old_0');
});

test('a strong component conflict binds the exact tier, and a plain STEP rename never costs an identity', () => {
  // Review round 3 of fc4a50ce. The sidecar's Fusion component is strong evidence. Plain STEP names are weak: a CAD
  // rename, an instance suffix or a name degraded to question marks reads the same as a replacement.
  const ones = Array.from({ length: 16 }, () => 1.0);
  const build = (oldPath: string, oldComp: string, newPath: string, newComp: string, fusion = false): [string | undefined, Record<string, unknown>] => {
    const oldManifest = { 'demo:1': { parts: [{ occId: 'old_0', geomId: 'geo_same', comp: oldComp, path: oldPath, c: [1.0, 2.0, 3.0] }] } };
    const [manifest, report] = buildManifest('demo', [{ path: newPath, comp: newComp, c: [1.0, 2.0, 3.0], m: ones }], { [newComp]: { geomHash: 'same' } }, { [newComp]: 'part.obj' }, {
      oldManifest,
      ...(fusion ? {
        fusionPaths: new Map([[newPath, { path: 'A+Part:1', component: 'Replacement' }]]),
        oldFusionPaths: new Map([['old_0', { path: 'A+Part:1', component: 'Original' }]]),
      } : {}),
    });
    return [must((manifest as Manifest)['demo:1'], 'the entry').parts[0]?.occId, report];
  };
  const [replaced, replacedReport] = build('Doc+A+Part:1', 'Part', 'Doc+A+Part:1', 'Part', true);
  assert.notEqual(replaced, 'old_0', 'the exact tier kept a part the sidecar shows was replaced');
  assert.equal(replacedReport.matchedExact, 0);
  for (const [oldComp, newComp, newPath] of [['Part', 'Part:1', 'Doc+B+Part:1'], ['Part', '?', 'Doc+B+?:1'], ['Bracket', 'RenamedBracket', 'Doc+A+RenamedBracket:1']] as const) {
    const [occId, report] = build(`Doc+A+${oldComp}:1`, oldComp, newPath, newComp);
    assert.equal(occId, 'old_0', `${oldComp} -> ${newComp} lost its identity`);
    // A renamed leaf has no path to go on: the geometry keeps it.
    if (newComp === 'RenamedBracket') assert.equal(report.matchedByGeometry, 1);
  }
  // At one path, a plain rename is still the exact part.
  assert.equal(build('Doc+A+Part:1', 'Part', 'Doc+A+Part:1', 'Part:1')[0], 'old_0');
});

test('Spacer_2 and Spacer_3 are two components: a renamed container joins them only when their geometry agrees', () => {
  // Review round 4 of 7e32c86f: `_N` is part of a component name, only `:N` is an occurrence number.
  const ones = Array.from({ length: 16 }, () => 1.0);
  const build = (newHash: string): [string | undefined, Record<string, unknown>] => {
    const oldManifest = { 'demo:1': { parts: [{ occId: 'old_0', geomId: 'geo_spacer2', comp: 'Spacer_2', path: 'Doc+A+Body:1', c: [0.0, 0.0, 0.0] }] } };
    const [manifest, report] = buildManifest('demo', [{ path: 'Doc+B+Body:1', comp: 'Spacer_3', c: [500.0, 0.0, 0.0], m: ones }],
      { Spacer_3: { geomHash: newHash } }, { Spacer_3: 'spacer.obj' }, { oldManifest });
    return [must((manifest as Manifest)['demo:1'], 'the entry').parts[0]?.occId, report];
  };
  const [other, otherReport] = build('spacer3');
  assert.notEqual(other, 'old_0', 'a different spacer took the old identity');
  assert.equal(otherReport.matchedByContainerRename, undefined);
  const [same, sameReport] = build('spacer2');
  assert.equal(same, 'old_0', 'the renamed spacer with the same geometry lost its identity');
  assert.equal(sameReport.matchedByContainerRename, 1);
});

// Review rounds 5 and 6: a renamed part is judged by its exact B-rep signature (intake brepSignature), never by its
// mesh, which a new triangulation changes. An agreeing sidecar needs no geometry. Without B-rep evidence the pair is
// listed for the author, who can carry the old id over with a confirmation.
// A part whose handedness the intake decided (distinct principal moments, skewed along each). One it could not decide is
// no evidence for a rename (round 7), so these use a decided one.
const CUBE = { volume: 1000, area: 600, moments: [150000, 166666.6667, 183333.3] as [number, number, number], chirality: 1 };
const TALLER = { volume: 1040, area: 616, moments: [156000, 173333.3, 190666.6] as [number, number, number], chirality: 1 };

function renamedBracket(oldPath: string, newPath: string, options: Partial<Parameters<typeof buildManifest>[4]> = {}): [string | undefined, Record<string, unknown>] {
  const ones = Array.from({ length: 16 }, () => 1.0);
  const oldManifest = { 'demo:1': { parts: [{ occId: 'old_0', geomId: 'geo_cube_a', comp: 'Bracket', path: oldPath, c: [5.0, 5.0, 5.0] }] } };
  const [manifest, report] = buildManifest('demo', [{ path: newPath, comp: 'RenamedBracket', c: [5.0, 5.0, 5.0], m: ones }],
    { RenamedBracket: { geomHash: 'cube_b' } }, { RenamedBracket: 'bracket.obj' }, { oldManifest, ...options });
  return [must((manifest as Manifest)['demo:1'], 'the entry').parts[0]?.occId, report];
}

test('a renamed part whose exact B-rep is the same keeps its identity after a new triangulation', () => {
  const brep = { brep: new Map([['RenamedBracket', CUBE]]), oldBrep: new Map([['Bracket', CUBE]]) };
  assert.equal(renamedBracket('Doc+A+Part:1', 'Doc+A+Part:1', brep)[0], 'old_0', 'at one path');
  assert.equal(renamedBracket('Doc+A+Part:1', 'Doc+B+Part:1', brep)[0], 'old_0', 'beneath a renamed container');
  assert.equal(renamedBracket('Doc+A+Part:1', 'Doc+B+Part:1', {
    fusionPaths: new Map([['Doc+B+Part:1', { path: 'A+Bracket:1', component: 'Bracket' }]]),
    oldFusionPaths: new Map([['old_0', { path: 'A+Bracket:1', component: 'Bracket' }]]),
  })[0], 'old_0', 'with agreeing sidecars and no B-rep');
  assert.notEqual(renamedBracket('Doc+A+Part:1', 'Doc+A+Part:1', { brep: new Map([['RenamedBracket', TALLER]]), oldBrep: new Map([['Bracket', CUBE]]) })[0], 'old_0',
    'a near-identical but different part kept the identity');
});

test('without B-rep evidence a renamed part takes a new id and is listed until the author confirms it', () => {
  const [id, report] = renamedBracket('Doc+A+Part:1', 'Doc+A+Part:1', { brep: new Map([['RenamedBracket', CUBE]]) });
  assert.notEqual(id, 'old_0');
  assert.deepEqual(report.renameCandidates, [{ path: 'Doc+A+Part:1', newOccId: id, candidates: [{
    occId: 'old_0', tier: 'path', oldPath: 'Doc+A+Part:1', oldComp: 'Bracket', comp: 'RenamedBracket', evidence: 'no B-rep signature for the old part',
  }] }]);
  const [carried, confirmedReport] = renamedBracket('Doc+A+Part:1', 'Doc+A+Part:1', { confirmedRenames: new Map([['Doc+A+Part:1', 'old_0'], ['Doc+A+Gone:1', 'old_9']]) });
  assert.equal(carried, 'old_0');
  assert.deepEqual(confirmedReport.confirmedRenames, [{ path: 'Doc+A+Part:1', occId: 'old_0' }]);
  assert.deepEqual(confirmedReport.unappliedConfirmations, [{ path: 'Doc+A+Gone:1', occId: 'old_9', reason: 'the old occurrence is not in the project' }]);
  assert.equal(confirmedReport.renameCandidates, undefined);
});

test('a sidecar with more than one row for a path is ambiguous evidence, neither for nor against a pair', () => {
  // Review round 6: a replacement listed twice, the last row naming the old component, read as agreement.
  const occurrences = [{ path: 'Doc+B+Part:1', comp: 'RenamedBracket' }];
  const sidecar = { occurrences: [{ path: 'B+Part:1', component: 'Replacement' }, { path: 'B+Part:1', component: 'Bracket' }] };
  assert.equal(fusionPathsFromSidecar(occurrences, sidecar).size, 0);
  const twice = oldFusionPaths({ occurrences: { old_0: { path: 'A+Part:1', name: 'Bracket' }, old_1: { path: 'A+Part:1', name: 'Bracket' } } });
  assert.equal(twice.size, 0);
  const [id] = renamedBracket('Doc+A+Part:1', 'Doc+B+Part:1', { fusionPaths: fusionPathsFromSidecar(occurrences, sidecar), oldFusionPaths: new Map([['old_0', { path: 'A+Part:1', component: 'Bracket' }]]) });
  assert.notEqual(id, 'old_0', 'ambiguous rows let a renamed part through without geometry');
});

test('a confirmation never overrides a sidecar conflict, and a release undoes an installed carry', () => {
  // Review round 7 of 6af8a362.
  const sidecars = {
    fusionPaths: new Map([['Doc+A+Part:1', { path: 'A+Part:1', component: 'Replacement' }]]),
    oldFusionPaths: new Map([['old_0', { path: 'A+Part:1', component: 'Bracket' }]]),
  };
  const [id, report] = renamedBracket('Doc+A+Part:1', 'Doc+A+Part:1', { ...sidecars, confirmedRenames: new Map([['Doc+A+Part:1', 'old_0']]) });
  assert.notEqual(id, 'old_0', 'a confirmation gave a replacement the old identity');
  assert.equal(report.confirmedRenames, undefined);
  assert.deepEqual(report.unappliedConfirmations, [{ path: 'Doc+A+Part:1', occId: 'old_0', reason: 'the occurrence sidecar shows a different component' }]);
  // An installed carry is matched exactly on the next import, so only a release gives the part a new id.
  const ones = Array.from({ length: 16 }, () => 1.0);
  const installed = { 'demo:1': { parts: [{ occId: 'old_0', geomId: 'geo_cube_b', comp: 'RenamedBracket', path: 'Doc+A+Part:1', c: [5.0, 5.0, 5.0] }] } };
  const next = (releasedOccurrences?: Set<string>): [string | undefined, Record<string, unknown>] => {
    const [manifest, nextReport] = buildManifest('demo', [{ path: 'Doc+A+Part:1', comp: 'RenamedBracket', c: [5.0, 5.0, 5.0], m: ones }],
      { RenamedBracket: { geomHash: 'cube_b' } }, { RenamedBracket: 'bracket.obj' }, { oldManifest: installed, ...(releasedOccurrences ? { releasedOccurrences } : {}) });
    return [must((manifest as Manifest)['demo:1'], 'the entry').parts[0]?.occId, nextReport];
  };
  assert.equal(next()[0], 'old_0');
  const [fresh, releasedReport] = next(new Set(['old_0']));
  assert.notEqual(fresh, 'old_0', 'a released id was matched again');
  assert.deepEqual(releasedReport.releasedOccurrences, [{ occId: 'old_0', path: 'Doc+A+Part:1' }]);
  assert.deepEqual(releasedReport.orphanedOccurrences, ['old_0']);
});

test('a released, refused or replaced id is never issued again, so its joins see the change', () => {
  // Review round 8 of 5e1355fc: new ids are derived from path and mesh, so an unchanged part rejected from its old id
  // got that id back and read as kept. These use the ids the builder itself generates.
  const ones = Array.from({ length: 16 }, () => 1.0);
  const occurrences = [{ path: 'Doc+A+Part:1', comp: 'Part', c: [5.0, 5.0, 5.0], m: ones }];
  const identities = { Part: { geomHash: 'part' } }, objMap = { Part: 'part.obj' };
  const [first] = buildManifest('demo', occurrences, identities, objMap);
  const generated = must(must((first as Manifest)['demo:1'], 'the entry').parts[0], 'the part').occId;
  // An authored attach join refers to the generated id: the ids the import reaches are its moved, changed and removed.
  const reached = (options: Partial<Parameters<typeof buildManifest>[4]>): [string, string[], Record<string, unknown>] => {
    const [next, report] = buildManifest('demo', occurrences, identities, objMap, { oldManifest: first, ...options });
    const id = must(must((next as Manifest)['demo:1'], 'the entry').parts[0], 'the part').occId;
    return [id, reachingParts(importChanges(first, next), false), report];
  };
  assert.equal(reached({})[0], generated, 'an unchanged reimport keeps its id');
  for (const [label, options] of [
    ['a release', { releasedOccurrences: new Set([generated]) }],
    ['a release plus a carry', { releasedOccurrences: new Set([generated]), confirmedRenames: new Map([['Doc+A+Part:1', generated]]) }],
    ['a sidecar replacement', {
      fusionPaths: new Map([['Doc+A+Part:1', { path: 'A+Part:1', component: 'Replacement' }]]),
      oldFusionPaths: new Map([[generated, { path: 'A+Part:1', component: 'Original' }]]),
    }],
  ] as const) {
    const [id, reaching, report] = reached(options);
    assert.notEqual(id, generated, `${label} brought the rejected id back`);
    assert.ok(reaching.includes(generated), `${label}: the join on ${generated} is not reached`);
    assert.deepEqual(report.orphanedOccurrences, [generated], label);
  }
  const [, , unknown] = reached({ releasedOccurrences: new Set(['occ_nowhere']) });
  assert.deepEqual(unknown.unappliedReleases, [{ occId: 'occ_nowhere', reason: 'the old occurrence is not in the project' }]);
});

test('a part the export splits into several bodies hands its id to none of them', () => {
  const ones = Array.from({ length: 16 }, () => 1.0);
  const oldManifest = { 'demo:1': { parts: [{ occId: 'occ_pulley', geomId: 'geo_old', comp: 'Pulley', path: 'Doc:1+Mount:1+Pulley:1', c: [0.0, 0.0, 0.0] }] } };
  const imported = (rows: [string, string, number[]][]): [Record<string, string>, Record<string, unknown>] => {
    const occurrences = rows.map(([rowPath, comp, c]) => ({ path: rowPath, comp, c, m: ones }));
    const identities = Object.fromEntries(rows.map(([, comp]) => [comp, { geomHash: `new_${comp}` }]));
    const objMap = Object.fromEntries(rows.map(([, comp]) => [comp, `${comp}.obj`]));
    const [manifest, report] = buildManifest('demo', occurrences, identities, objMap, { oldManifest });
    return [Object.fromEntries(must((manifest as Manifest)['demo:1'], 'the entry').parts.map(part => [part.path, part.occId])), report];
  };
  // Two bodies under the old part's path, one still named like it and one whose name the export degraded: neither is
  // that part, whatever their names say, so its joins are reached as removed.
  const [split, report] = imported([['Doc:1+Mount:1+Pulley:1+Pulley:1', 'Pulley', [0.0, 0.0, 0.5]], ['Doc:1+Mount:1+Pulley:1+???:1', '???', [0.0, 0.0, 6.0]]]);
  assert.ok(!Object.values(split).includes('occ_pulley'), JSON.stringify(split));
  assert.deepEqual(report.orphanedOccurrences, ['occ_pulley']);
  // One body under the old part's path is still that part.
  const [single] = imported([['Doc:1+Mount:1+Pulley:1+Body:1', 'Pulley', [0.0, 0.0, 3.0]]]);
  assert.equal(single['Doc:1+Mount:1+Pulley:1+Body:1'], 'occ_pulley');
});
