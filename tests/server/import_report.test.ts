// What an import changes against the live manifest, by occurrence id.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { affectedJoins, importChanges, reachingParts } from '../../server/import_report.ts';

const at = (x: number): number[] => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const manifest = (parts: [string, string, string, number][]): unknown =>
  ({ 'demo:1': { parts: parts.map(([occId, name, geomId, x]) => ({ occId, name, geomId, m: at(x) })) } });

test('parts are kept, moved, given new geometry, added and removed by occurrence id', () => {
  const live = manifest([['a', 'Plate', 'g1', 0], ['b', 'Screw', 'g2', 1], ['c', 'Nut', 'g3', 2], ['d', 'Bracket', 'g4', 3]]);
  const next = manifest([['a', 'Plate', 'g1', 0], ['b', 'Screw', 'g2', 1.5], ['c', 'Nut', 'g9', 2], ['e', 'Spacer', 'g5', 4]]);
  const changes = importChanges(live, next);
  assert.equal(changes.kept, 3);
  assert.deepEqual(changes.moved, ['b']);
  assert.deepEqual(changes.geometry, ['c']);
  assert.deepEqual(changes.added, ['e']);
  assert.deepEqual(changes.removed, ['d']);
  assert.equal(changes.allMeshesDiffer, false);
  assert.equal(changes.names.d, 'Bracket');
});

test('export noise is not a move, and every mesh new is reported as a new mesh source', () => {
  const live = manifest([['a', 'Plate', 'g1', 0], ['b', 'Screw', 'g2', 1]]);
  const next = manifest([['a', 'Plate', 'h1', 0.0000001], ['b', 'Screw', 'h2', 1]]);
  const changes = importChanges(live, next);
  assert.deepEqual(changes.moved, []);
  assert.equal(changes.allMeshesDiffer, true);
});

test('a project without a join graph reaches no joins', async () => {
  assert.equal(await affectedJoins('no-such-project', ['a']), null);
});

test('new geometry reaches its joins unless the mesh source itself changed', () => {
  const live = manifest([['a', 'Plate', 'g1', 0], ['b', 'Block', 'g2', 1]]);
  // One box made bigger in the CAD, its id and placement kept: the only kept parts, so every mesh differs.
  const one = importChanges(manifest([['b', 'Block', 'g2', 1]]), manifest([['b', 'Block', 'g9', 1]]));
  assert.equal(one.allMeshesDiffer, true);
  assert.deepEqual(reachingParts(one, false), ['b']);
  // The first STEP import of a project captured another way: every mesh is new, and that alone reaches nothing.
  assert.deepEqual(reachingParts(one, true), []);
  // Moves and removals always reach their joins.
  const mixed = importChanges(live, manifest([['a', 'Plate', 'h1', 2]]));
  assert.deepEqual(reachingParts(mixed, true), ['a', 'b']);
});
