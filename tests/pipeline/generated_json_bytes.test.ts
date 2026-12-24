// Generated JSON is written the size it claims to be (the manifest half).
//
// The packager case lives in package_builder_deploy.test.ts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { dumpManifest, slimManifest, slimManifestFile } from '../../pipeline/project_manifest.ts';
import { membersOf, numberValueOf } from '../../server/json_value.ts';
import { dumps, toFloat } from '../../server/storage_json.ts';

test('the migration and the generator agree', () => {
  // A migrated manifest is byte-identical to a rebuilt one: one writer.
  const document = {
    'sample:1': {
      doc: 'sample',
      variant: 'sample',
      parts: [{
        occId: 'occ_a', geomId: 'geo_a', componentId: 'cmp_a',
        name: 'Bolt:1', comp: 'M3 bolt', rel: ['Frame:1', 'Bolt:1'],
        sourcePath: 'Frame:1+Bolt:1', path: 'Frame:1+Bolt:1',
        m: Array.from({ length: 16 }, () => toFloat(1.0)), c: [0.0, 0.0, 0.0].map(value => toFloat(value)), obj: 'components/M3_bolt.obj',
      }],
    },
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'generated-json-bytes-'));
  try {
    const indented = path.join(root, 'manifest.json');
    fs.writeFileSync(indented, dumps(document, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
    const before = fs.statSync(indented).size;
    const report = slimManifestFile(indented);
    const raw = fs.readFileSync(indented);
    assert.ok(!raw.includes(0x0d));
    assert.equal(raw.toString('utf8'), dumpManifest(slimManifest(document)[0]));
    assert.ok(numberValueOf(report.after) < before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the members of a list, a record and a text are read alike, as the part tools of the projects ask for them', () => {
  assert.deepEqual([membersOf(['b', 'a']), membersOf({ b: 1, a: 2 }), membersOf('ab'), membersOf(new Set([1]))], [['b', 'a'], ['b', 'a'], ['a', 'b'], [1]]);
  assert.throws(() => membersOf(3), /expected an array, object or string/);
});
