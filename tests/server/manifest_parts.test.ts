import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { bomRowsForOccurrences } from '../../core/bom.js';
import { manifestEntries, manifestParts } from '../../core/manifest.ts';
import { checkDataset } from '../../pipeline/check_dataset_conformance.ts';
import { buildManifest } from '../../pipeline/project_manifest.ts';
import { bomDocument } from '../../pipeline/refresh_derived_data.ts';
import { InputError, OperationError } from '../../server/errors.ts';
import { faceLibrary } from '../../server/joins/faces.ts';
import { geometryMeshes } from '../../server/joins/mesh_library.ts';
import { JsonFloat, objectFrom, objectKeys, parse } from '../../server/storage_json.ts';
import { loadGeometryCatalog, manifestObjects } from '../../server/studio_geometry_meshes.ts';
import { box, writeGlb } from './glb.support.ts';

type Dict = Record<string, unknown>;

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function withTemp(prefix: string, action: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    action(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function multiGroupManifest(): Dict {
  return {
    groupA: {
      doc: 'sample',
      variant: 'groupA',
      objects: { BoxA: 'components/BoxA.obj' },
      parts: [
        {
          occId: 'occ_a1',
          geomId: 'geo_a',
          componentId: 'cmp_a',
          comp: 'BoxA',
          path: 'Doc:1+GroupA:1+BoxA:1',
          sourcePath: 'Doc:1+GroupA:1+BoxA:1',
          m: IDENTITY,
          c: [0, 0, 0],
        },
      ],
    },
    groupB: {
      doc: 'sample',
      variant: 'groupB',
      objects: { BoxB: 'components/BoxB.obj' },
      parts: [
        {
          occId: 'occ_b1',
          geomId: 'geo_b',
          componentId: 'cmp_b',
          comp: 'BoxB',
          path: 'Doc:1+GroupB:1+BoxB:1',
          sourcePath: 'Doc:1+GroupB:1+BoxB:1',
          m: IDENTITY,
          c: [10, 0, 0],
        },
        {
          occId: 'occ_b2',
          geomId: 'geo_b',
          componentId: 'cmp_b',
          comp: 'BoxB',
          path: 'Doc:1+GroupB:1+BoxB:2',
          sourcePath: 'Doc:1+GroupB:1+BoxB:2',
          m: IDENTITY,
          c: [20, 0, 0],
        },
      ],
    },
  };
}

test('manifestParts flattens all groups and handles top-level and strict modes', () => {
  const grouped = {
    first: { parts: [{ occId: 'occ_1' }, { occId: 'occ_2' }] },
    second: { parts: [{ occId: 'occ_3' }] },
  };
  assert.deepEqual(manifestParts(grouped).map(part => part.occId), ['occ_1', 'occ_2', 'occ_3']);
  assert.deepEqual(manifestEntries(grouped).map(([key]) => key), ['first', 'second']);

  const namedPartsGroup = {
    parts: { parts: [{ occId: 'occ_p' }] },
    other: { parts: [{ occId: 'occ_o' }] },
  };
  assert.deepEqual(manifestParts(namedPartsGroup).map(part => part.occId), ['occ_p', 'occ_o']);

  const topLevel = { parts: [{ occId: 'occ_top_1' }, { occId: 'occ_top_2' }], objects: { A: 'components/A.obj' } };
  assert.deepEqual(manifestParts(topLevel).map(part => part['occId']), ['occ_top_1', 'occ_top_2']);
  assert.deepEqual(manifestEntries(topLevel).map(([key]) => key), ['']);

  const strictErrors: string[] = [];
  assert.deepEqual(
    manifestParts(topLevel, { topLevel: false, onInvalidEntry: key => { strictErrors.push(key); } }),
    [],
  );
  assert.deepEqual(strictErrors, ['parts', 'objects']);

  const ordered = objectFrom([
    ['2', { parts: [{ occId: 'occ_two' }] }],
    ['1', { parts: [{ occId: 'occ_one' }] }],
  ]);
  assert.deepEqual(manifestParts(ordered, { keys: objectKeys }).map(part => part['occId']), ['occ_two', 'occ_one']);
});

test('manifestParts reports invalid roots, entries, parts, and missing parts lists', () => {
  const events: string[] = [];
  for (const badRoot of [null, [], 'text', new JsonFloat(1)]) {
    const seen: string[] = [];
    assert.deepEqual(
      manifestParts(badRoot, {
        onInvalidRoot: () => { seen.push('root'); },
        onMissingParts: () => { seen.push('missing'); },
      }),
      [],
    );
    assert.deepEqual(seen, ['root', 'missing']);
  }

  let missingEmpty = false;
  assert.deepEqual(manifestParts({}, { onMissingParts: () => { missingEmpty = true; } }), []);
  assert.equal(missingEmpty, true);

  let missingEmptyList = false;
  assert.deepEqual(manifestParts({ empty: { parts: [] } }, { onMissingParts: () => { missingEmptyList = true; } }), []);
  assert.equal(missingEmptyList, false);

  const mixed = {
    badEntry: { notParts: true },
    good: { parts: [{ occId: 'occ_ok' }, null, new JsonFloat(2), { occId: 'occ_ok2' }] },
  };
  const parts = manifestParts(mixed, {
    onInvalidEntry: id => { events.push(`entry:${id}`); },
    onInvalidPart: (id, index) => { events.push(`part:${id}[${index}]`); },
    onMissingParts: () => { events.push('missing'); },
  });
  assert.deepEqual(parts.map(part => part['occId']), ['occ_ok', 'occ_ok2']);
  assert.deepEqual(events, ['entry:badEntry', 'part:good[1]', 'part:good[2]']);
});

test('studio geometry catalog, manifestObjects, mesh library, and face library keep all manifest groups', () => {
  const manifest = multiGroupManifest();
  const withLegacyGroup = {
    ...manifest,
    groupC: {
      parts: [{ occId: 'occ_c1', geomId: 'geo_c', comp: 'BoxC', obj: 'components/BoxC.obj' }],
    },
  };
  assert.deepEqual(Object.fromEntries(manifestObjects(withLegacyGroup)), {
    BoxA: 'components/BoxA.obj',
    BoxB: 'components/BoxB.obj',
    BoxC: 'components/BoxC.obj',
  });
  assert.deepEqual(
    Object.fromEntries(manifestObjects({ parts: [], objects: { Top: 'components/Top.obj' } })),
    { Top: 'components/Top.obj' },
  );

  withTemp('builder-multi-group-geometry-', root => {
    fs.mkdirSync(path.join(root, 'core'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'core', 'datasets.registry.json'),
      JSON.stringify({ datasets: { sample: { manifest: 'manifest.json', lib: 'shared.glb' } } }),
    );
    const manifestPath = path.join(root, 'manifest.json');
    const glbPath = path.join(root, 'shared.glb');
    const cachePath = path.join(root, 'bbox_index.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    fs.writeFileSync(glbPath, writeGlb([['BoxA', box([10, 10, 10])], ['BoxB', box([20, 20, 20])]]));
    fs.writeFileSync(path.join(root, 'face_groups.json'), JSON.stringify({ groups: {} }));

    const catalog = loadGeometryCatalog(manifestPath, glbPath, cachePath, null);
    assert.deepEqual([...catalog.entries.keys()].sort(), ['geo_a', 'geo_b']);
    const cached = parse(fs.readFileSync(cachePath, 'utf8')) as { geometries: Record<string, unknown> };
    assert.deepEqual(Object.keys(cached.geometries).sort(), ['geo_a', 'geo_b']);

    const meshes = geometryMeshes({ root }, 'manifest.json', 'shared.glb');
    assert.ok(meshes !== null);
    assert.ok(meshes('geo_a') !== null);
    assert.ok(meshes('geo_b') !== null);

    const faces = faceLibrary({ dataset: 'sample', root });
    assert.ok(faces !== null);
    assert.equal(faces.meshes('geo_a').length, 1);
    assert.equal(faces.meshes('geo_b').length, 1);

    const emptyManifestPath = path.join(root, 'empty_manifest.json');
    fs.writeFileSync(emptyManifestPath, JSON.stringify({ groupA: {} }));
    assert.throws(
      () => loadGeometryCatalog(emptyManifestPath, glbPath, path.join(root, 'empty_bbox.json'), null),
      error => error instanceof InputError && /manifest has no parts list/.test(error.message),
    );
  });
});

test('pipeline and BOM callers process every group in a multi-group manifest', () => {
  const manifest = multiGroupManifest();

  const bom = bomDocument(manifest) as { data: Array<{ name: string; quantity: number }> };
  assert.deepEqual(bom.data.map(row => [row.name, row.quantity]), [['BoxA', 1], ['BoxB', 2]]);
  assert.throws(() => bomDocument({ parts: [] }), OperationError);
  assert.throws(() => bomDocument(null), OperationError);
  assert.throws(() => bomDocument({ groupA: { parts: [null] } }), OperationError);

  const [rebuilt, report] = buildManifest(
    'sample',
    [
      { path: 'Doc:1+GroupA:1+BoxA:1', comp: 'BoxA', m: IDENTITY, c: [0, 0, 0] },
      { path: 'Doc:1+GroupB:1+BoxB:1', comp: 'BoxB', m: IDENTITY, c: [10, 0, 0] },
    ],
    { BoxA: { geomHash: 'a' }, BoxB: { geomHash: 'b' } },
    { BoxA: 'BoxA.obj', BoxB: 'BoxB.obj' },
    { oldManifest: manifest },
  );
  const rebuiltParts = manifestParts(rebuilt);
  assert.deepEqual(rebuiltParts.map(part => part['occId']).sort(), ['occ_a1', 'occ_b1']);
  assert.deepEqual(report.orphanedOccurrences, ['occ_b2']);

  const bomRows = bomRowsForOccurrences(
    [
      { name: 'BoxA', category: 'Parts', quantity: 1, componentId: 'cmp_a', geomId: 'geo_a' },
      { name: 'BoxB', category: 'Parts', quantity: 2, componentId: 'cmp_b', geomId: 'geo_b' },
    ],
    manifest as unknown as import('../../core/bom.js').ManifestDocument,
    new Set(['occ_a1', 'occ_b1', 'occ_b2']),
  );
  assert.equal(bomRows.applied, true);
  assert.equal(bomRows.matchedOccurrences, 3);
  assert.deepEqual(bomRows.rows.map(row => [row.name, row.quantity]), [['BoxA', 1], ['BoxB', 2]]);

  withTemp('builder-multi-group-conformance-', root => {
    const manifestPath = path.join(root, 'manifest.json');
    const glbPath = path.join(root, 'shared.glb');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    fs.writeFileSync(glbPath, writeGlb([['BoxA', box([10, 10, 10])], ['BoxB', box([20, 20, 20])]]));
    const ok = checkDataset({ label: 'sample', root, manifest: manifestPath, glb: glbPath });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(ok.parts, 3);
    assert.equal(ok.components, 2);

    fs.writeFileSync(manifestPath, JSON.stringify({ parts: [] }));
    const badEntry = checkDataset({ label: 'sample', root, manifest: manifestPath, glb: glbPath });
    assert.ok((badEntry.issues as Dict[]).some(row => row.code === 'manifest-entry'));
  });
});
