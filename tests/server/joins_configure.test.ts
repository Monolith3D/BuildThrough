// A parametric design in Configure (the enclosure fixture). The tree offers its family (FL or FI) and the
// build volume (build_x, build_y, build_z, 250 to 600 mm in 50 mm steps), and nothing else: no preset,
// no size name. Each family shows its reference tree's parts, and the seven stored CAD trees stay
// internal samples, keyed by their parameter values, never shown.
//
// Run from the repository root (after the browser build): node tests/server/joins_configure.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { at } from '../../server/checked.ts';
import type { MatrixDocument } from '../../core/matrix-document.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const read = (file: string): unknown => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const matrix = read('tests/fixtures/enclosure/model/decision_matrix.json') as MatrixDocument;
const manifest = read('tests/fixtures/enclosure/model/manifest.json') as Record<string, { parts: { occId: string; path: string }[] }>;
const lanes = await import('../../core/build-lanes.js');
const selection = await import('../../core/matrix-selection-domain.js');

const parts = Object.values(manifest).flatMap(v => v.parts);
const treeOf = (p: { path: string }): string => (p.path.split('+')[1] ?? '').replace(/:\d+$/, '');
const inTree = (tree: string): Set<string> => new Set(parts.filter(p => treeOf(p) === tree).map(p => p.occId));

test('Configure offers the family and the three build dimensions, nothing else', () => {
  assert.deepEqual(matrix.axes.map(a => a.id), ['family']);
  assert.deepEqual(at(matrix.axes, 0).values.map(v => [v.code, v.label]), [['FL', 'FL'], ['FI', 'FI']]);
  assert.deepEqual(matrix.dimensions?.map(d => [d.id, d.min, d.max, d.step, d.default]), [
    ['build_x', 250, 600, 50, 250], ['build_y', 250, 600, 50, 250], ['build_z', 250, 600, 50, 250],
  ]);
  assert.ok(matrix.dimensions?.every(d => d.when === undefined), 'every size applies to both families');
  assert.deepEqual(lanes.matrixBuildConfigs(matrix), [{ family: 'FL' }, { family: 'FI' }], 'two builds, one per family');
  // What Configure can print: axis, value and dimension labels. No size, no code, no underscore.
  const words = [at(matrix.axes, 0).label, ...at(matrix.axes, 0).values.map(v => v.label), ...(matrix.dimensions ?? []).map(d => d.label)];
  for (const word of words) assert.ok(!/\d{3}|_|printer_variant/i.test(word ?? ''), `${word ?? ''} names no size and no code`);
  assert.ok(!JSON.stringify(matrix).includes('printer_variant'), 'the preset axis is gone');
});

test('each family shows its reference tree, and the other stored trees are never shown', () => {
  const trees = [...new Set(parts.map(treeOf))].sort();
  assert.deepEqual(trees, ['FI_250', 'FI_300', 'FI_300_Cube', 'FI_350', 'FL_250', 'FL_300', 'FL_350']);
  for (const [family, reference, count] of [['FL', 'FL_250', 246], ['FI', 'FI_250', 250]] as const) {
    const shown = selection.selectedOccurrenceIds(matrix, { family });
    assert.deepEqual([...shown].sort(), [...inTree(reference)].sort(), `${family} shows ${reference}`);
    assert.equal(shown.size, count);
    const excluded = selection.partsLeftOut(matrix, { family });
    for (const tree of trees.filter(t => t !== reference)) for (const id of inTree(tree)) assert.ok(excluded.has(id), `${id} of ${tree} is never shown under ${family}`);
  }
});
