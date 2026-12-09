// The STEP import's CAD source map: which export and path each part's exact CAD is read from.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cadSourceKey, cadSourcesDoc, readCadSources, storeCadSources } from '../../server/cad_sources.ts';

const SHA_A = 'a'.repeat(64), SHA_B = 'b'.repeat(64);

test('an export is keyed by its project, name and content', () => {
  assert.equal(cadSourceKey('demo', 'Mount A v2.step', SHA_A), 'demo/Mount_A_v2@aaaaaaaaaaaa.step');
  assert.equal(cadSourceKey('demo', 'dir/part.STP', SHA_B), 'demo/part@bbbbbbbbbbbb.step');
});

test('a single export holds every part, and merged exports name each part its own', () => {
  const parts = [{ occId: 'occ_b', path: 'Doc:1+B:1' }, { occId: 'occ_a', path: 'Doc:1+A:1' }];
  const single = cadSourcesDoc('demo', parts, [{ name: 'all.step', sha256: SHA_A }], null);
  assert.deepEqual(Object.keys(single.occurrences), ['occ_a', 'occ_b']);
  assert.deepEqual(single.occurrences.occ_b, { file: 'demo/all@aaaaaaaaaaaa.step', path: 'Doc:1+B:1' });
  const merged = cadSourcesDoc('demo', parts, [{ name: 'a.step', sha256: SHA_A }, { name: 'b.step', sha256: SHA_B }],
    new Map([['Doc:1+A:1', 'a.step'], ['Doc:1+B:1', 'b.step']]));
  assert.equal(merged.occurrences.occ_a?.file, 'demo/a@aaaaaaaaaaaa.step');
  assert.equal(merged.occurrences.occ_b?.file, 'demo/b@bbbbbbbbbbbb.step');
  assert.throws(() => cadSourcesDoc('demo', parts, [{ name: 'a.step', sha256: SHA_A }], new Map([['Doc:1+A:1', 'a.step']])), /Doc:1\+B:1: no STEP export/);
});

test('exports are stored once under their keys and the map reads back', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cad-sources-'));
  try {
    const step = path.join(root, 'in', 'all.step');
    fs.mkdirSync(path.dirname(step));
    fs.writeFileSync(step, 'export');
    const doc = cadSourcesDoc('demo', [{ occId: 'occ_a', path: 'Doc:1+A:1' }], [{ name: 'all.step', sha256: SHA_A }], null);
    const store = path.join(root, 'store');
    assert.deepEqual(storeCadSources(doc, new Map([['all.step', step]]), store), ['demo/all@aaaaaaaaaaaa.step']);
    assert.deepEqual(storeCadSources(doc, new Map([['all.step', step]]), store), []);
    assert.equal(fs.readFileSync(path.join(store, 'demo/all@aaaaaaaaaaaa.step'), 'utf8'), 'export');
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    assert.equal(readCadSources(project), null);
    fs.writeFileSync(path.join(project, 'cad_sources.json'), JSON.stringify(doc));
    assert.deepEqual(readCadSources(project), doc);
    fs.writeFileSync(path.join(project, 'cad_sources.json'), JSON.stringify({ ...doc, schema: 'other' }));
    assert.equal(readCadSources(project), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
