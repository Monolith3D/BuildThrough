// The one answer what a build gets: which rows of the decision matrix are chosen, which parts they bring, and which parts only other rows bring.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { search: '', pathname: '/builder.html', origin: 'http://localhost' } as unknown as Location;
const { buildSpecFromMatrix } = await import('./build-resolve.js');
const { at, must } = await import('./checked.js');
const { buildHas } = await import('./in-build.js');
const { backgroundParts, cellSelected, cellsSelected, duplicateParts, partsLeftOut, rowSelected, selectedMatrixRows, selectedOccurrenceIds } = await import('./matrix-selection-domain.js');
const page = await import('./matrix-selection.js');
const { setConfiguration } = await import('./state-configuration.js');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.js');
const { setModel } = await import('./state-model.js');

test('a cell asks for its choices, or refuses some', () => {
  const cases: [Record<string, string> | undefined, string | undefined, boolean][] = [[undefined, undefined, true], [{}, 'unknown', true], [{ A: 'need' }, 'A', true], [{ A: 'need' }, 'B', false], [{ A: 'need' }, undefined, false], [{ A: 'need', B: 'need' }, 'B', true], [{ A: 'need', B: 'out' }, 'B', false],
    [{ A: 'out' }, 'A', false], [{ A: 'out' }, 'B', true], [{ A: 'out' }, undefined, true], [{ A: '' }, 'A', true], [{ A: 'unrecognized' }, 'A', true], [{ '': 'need' }, '', true], [{ '': 'need' }, undefined, false], [{ undefined: 'out' }, undefined, true]];
  for (const [marks, choice, selected] of cases) assert.equal(cellSelected(marks, choice), selected, JSON.stringify([marks, choice]));
  assert.deepEqual([cellsSelected({ retired: { X: 'need' } }, { drive: 'A' }), cellsSelected({ count: { 2: 'need' } }, { count: 2 }), cellsSelected({ missing: { '': 'need' } }, {}), cellsSelected({ kind: Object.create({ A: 'out' }) as Record<string, string> }, { kind: 'A' })], [false, true, true, false]);
});

const matrix = {
  axes: [{ id: 'drive', values: [{ code: '2' }, { code: 'A' }] }, { id: 'mount', values: [{ code: 'A' }, { code: 'B' }] }],
  rows: [{ id: 'winner', section: 'mounts', cells: { mount: { A: 'need' } }, occurrences: [' a ', 'shared', 'a', ''] }, { id: 'loser', section: 'mounts', cells: { mount: { B: 'need' } }, occurrences: ['b', 'shared'] }, { id: 'none', section: 'motorless', cells: { drive: { 2: 'need' } }, occurrences: ['motorless'] },
    { id: 'without-parts', section: 'other', cells: { mount: { B: 'need' } } }, { id: 'always', cells: {}, occurrences: ['always'] }, { id: 'option', kind: 'option', cells: {}, occurrences: ['option-only'] }],
}, config = { drive: 'A', mount: 'A' };

test('a build has the parts of its rows, and leaves out what only other rows name', () => {
  const before = structuredClone(matrix);
  assert.deepEqual([selectedMatrixRows(matrix, config).map(({ id }) => id), [...selectedOccurrenceIds(matrix, config)], [...partsLeftOut(matrix, config)]], [['winner', 'always'], ['a', 'shared', 'always'], ['b', 'motorless']]);
  assert.equal(rowSelected(matrix.axes, { cells: { retired: { X: 'need' } } }, config), true, 'a cell of a choice the matrix does not have decides nothing');
  assert.deepEqual(matrix, before);
  assert.deepEqual([selectedMatrixRows(null, {}), [...selectedOccurrenceIds(undefined, {})], [...partsLeftOut(null, {})], selectedMatrixRows({ axes: [], rows: [{ id: 'plain' }] }, {})], [[], [], [], [{ id: 'plain' }]]);
  assert.throws(() => selectedMatrixRows({ axes: null, rows: [{}] } as unknown as Parameters<typeof selectedMatrixRows>[0], {}), TypeError);
});

test('a body drawn twice is in no build, and a background part is in its builds', () => {
  const own = { axes: [{ id: 'size' }], rows: [{ id: 'side', occurrences: ['sheet', 'tape', 'tape again'], duplicates: ['tape again'], background: ['tape'] }] };
  assert.deepEqual([[...selectedOccurrenceIds(own, { size: 'S' })], [...partsLeftOut(own, { size: 'S' })], [...duplicateParts(own)], [...backgroundParts(own)]], [['sheet', 'tape'], ['tape again'], ['tape again'], ['tape']]);
});

test('the open page gives the same answer for its own matrix, and the answer for another one does not need the page', () => {
  setMatrix('MAT', { version: 1, sections: [], ...matrix });
  setModel('registry', new Map());
  setConfiguration('treeCfg', config);
  assert.deepEqual(matrix.rows.slice(0, 2).map(row => page.rowSelected(row, config)), [true, false]);
  assert.deepEqual([page.selectedMatrixRows(), page.selectedOccurrenceIds()], [selectedMatrixRows(matrix, config), selectedOccurrenceIds(matrix, config)]);
  const build = must(buildSpecFromMatrix(config), 'the build');
  assert.deepEqual([[...build.out], ['occ|b', 'occ|a', 'occ|nobody'].map(part => buildHas(build, part))], [['occ|b', 'occ|motorless'], [false, true, true]], 'a part no row names stays');
  setMatrix('MAT', null);
  assert.deepEqual([page.rowSelected(at(matrix.rows, 0), config), page.selectedMatrixRows()], [false, []]);
  Object.defineProperty(MATRIX_STATE, 'MAT', { configurable: true, get() { throw new Error('asked the page'); } });
  assert.deepEqual([...partsLeftOut(matrix, config)], ['b', 'motorless']);
  Reflect.deleteProperty(MATRIX_STATE, 'MAT');
});
