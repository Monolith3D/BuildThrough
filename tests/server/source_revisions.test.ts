// The Builder's freshness check reads two integers, not two documents.
//
// installBuilderFreshnessGuard runs on every window focus and visibility
// change. It only ever compares `_rev` numbers, but the only way to get them
// used to be downloading both documents, 3.0 MB of sequence for a phone that
// just woke up. /source-revisions answers the same two numbers in 56 bytes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { documentRevision } from '../../server/studio_app.ts';


function withFolder(action: (folder: string) => void): void {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-revision-'));
  try {
    action(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

test('a nested _rev is never mistaken for the document own one', () => {
  withFolder(folder => {
    // `_rev` appears first inside nested data. The real one is far later.
    const target = path.join(folder, 'doc.json');
    fs.writeFileSync(target, JSON.stringify({ seq: { steps: [{ _rev: 999, pad: 'x'.repeat(8000) }] }, _rev: 7 }));
    assert.equal(documentRevision(target), 7);
    // An array before it is nesting too.
    const arrayFirst = path.join(folder, 'array.json');
    fs.writeFileSync(arrayFirst, JSON.stringify({ rows: [{ _rev: 999 }], _rev: 5 }));
    assert.equal(documentRevision(arrayFirst), 5);
  });
});

test('the ordinary shape is read from the prefix', () => {
  withFolder(folder => {
    const target = path.join(folder, 'doc.json');
    for (const text of ['{\n  "version": 2,\n  "_rev": 2013,\n  "steps": {}\n}\n', '{\n"format": "buildthrough-guide-v1",\n"rev": 2013,\n"parts": []\n}\n']) {
      fs.writeFileSync(target, text);
      assert.equal(documentRevision(target), 2013);
    }
  });
});

test('missing and malformed documents answer null', () => {
  withFolder(folder => {
    assert.equal(documentRevision(path.join(folder, 'absent.json')), null);
    fs.writeFileSync(path.join(folder, 'broken.json'), '{not json');
    assert.equal(documentRevision(path.join(folder, 'broken.json')), null);
    fs.writeFileSync(path.join(folder, 'norev.json'), '{"version": 1}');
    assert.equal(documentRevision(path.join(folder, 'norev.json')), null);
  });
});
