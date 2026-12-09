/** The decision tree rebinds its rows from the manifest, by container path.
 *
 * This is the constraint that decides how a project can be moved onto the
 * configured Fusion sources. `reconcileMatrixWithManifest` runs on every Builder
 * load and REGENERATES each row's `occurrences` from the manifest, so a row
 * holds exactly the occurrences whose path sits under its own container - never
 * the ones a previous edit wrote into it.
 *
 * The consequence: an occurrence that stops living under a container stops being
 * bound to that container's row, and every build that selects the row loses the
 * part. De-duplicating two occurrences that sit in different containers
 * therefore cannot be done in the manifest alone.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileMatrixWithManifest, stableMatrixId } from './matrix-seed.js';
import type { MatrixDocument } from './matrix-document.js';
import { at, must } from './checked.js';

const part = (container: string, name: string, occId: string) => ({
  comp: name, occId,
  rel: ['_VI_Z_joints:1', container + ':1', name + ':1'],
  path: '_VI_Z_joints:1+' + container + ':1+' + name + ':1'
});

const both = { 'p:1': { parts: [
  part('_1_FT_FT', 'M5x10 LP SHCS', 'occ_aaaaaaaaaaaaaaaaaaaa'),
  part('_2_NP_FT', 'M5x10 LP SHCS', 'occ_bbbbbbbbbbbbbbbbbbbb')
] } };

test('rows are regenerated from the manifest by container path', () => {
const rowId = (container: string) => stableMatrixId('sub', '_VI_Z_joints+' + container);
const seeded = reconcileMatrixWithManifest(
  { version: 1, axes: [], sections: [], rows: [] }, both).document;
const rowOf = (document: MatrixDocument, container: string) =>
  document.rows.find(row => row.id === rowId(container));

assert.deepEqual(must(rowOf(seeded, '_1_FT_FT'), '_1_FT_FT row').occurrences, ['occ_aaaaaaaaaaaaaaaaaaaa']);
assert.deepEqual(must(rowOf(seeded, '_2_NP_FT'), '_2_NP_FT row').occurrences, ['occ_bbbbbbbbbbbbbbbbbbbb']);

// Now collapse the second onto the first, the way a de-duplication would: the
// duplicate leaves the manifest and the row that bound it is hand-edited to bind
// the survivor instead.
const collapsed = { 'p:1': { parts: [at(both['p:1'].parts, 0)] } };
const edited = JSON.parse(JSON.stringify(seeded)) as MatrixDocument;
must(rowOf(edited, '_2_NP_FT'), '_2_NP_FT row').occurrences = ['occ_aaaaaaaaaaaaaaaaaaaa'];

const after = reconcileMatrixWithManifest(edited, collapsed).document;
const orphaned = rowOf(after, '_2_NP_FT');

// THE POINT: the hand-edited binding does not survive. The row either loses the
// occurrence outright or disappears with its container - either way a build that
// selects it no longer gets the part, and its STEP links go with it.
assert.ok(!orphaned || !(orphaned.occurrences || []).includes('occ_aaaaaaaaaaaaaaaaaaaa'),
  'a row cannot keep an occurrence that no longer lives under its container');
assert.deepEqual(must(rowOf(after, '_1_FT_FT'), '_1_FT_FT row').occurrences, ['occ_aaaaaaaaaaaaaaaaaaaa'],
  'the surviving container keeps its own part');
});
