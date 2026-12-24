// Loading the decision matrix of a project, and the build a set of choices gives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ManifestDocument } from './bom.js';
import type { MatrixDocument } from './matrix-document.js';

globalThis.location = { search: '', pathname: '/builder.html' } as unknown as Location;
globalThis.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } as unknown as Storage;
const { buildSpecFromMatrix, loadMatrix } = await import('./build-resolve.js');
const { must } = await import('./checked.js');
const { normalizeCfg } = await import('./config-resolve.js');
const { validateMatrixDocument } = await import('./matrix-document.js');
const { setBuilderDocs } = await import('./state-builder-docs.js');
const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
const { datasetRow } = await import('./state-doubles.support.ts');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { setProject } = await import('./state-project.js');

const project = (id: string) => datasetRow({ id, seq: id, matrix: `variants/projects/${id}/decision_matrix.json`, manifest: `variants/projects/${id}/manifest.json` });
const MATRIX = { version: 7, axes: [{ id: 'drive', label: 'Drive', values: [{ code: 'A', label: 'A', default: true }, { code: '2', label: '2WD' }] }], sections: [{ id: 'main', label: 'Main' }], rows: [{ id: 'opt_drive_2', kind: 'option', optAxis: 'drive', optCode: '2', cells: { drive: { A: 'out' } } }, { id: 'sub_a', name: 'Sub A', cells: {} }] };
const MODEL: ManifestDocument = { 'sample:1': { parts: [{ occId: 'occ_body', rel: ['_I_Core:1', 'Main_module:1', 'body:1'] }] } };
/** Opens a project whose files are these, and counts how often its matrix is asked for. `meanwhile` runs while a file is on its way. */
function open(manifest: ManifestDocument | null, files: { matrix?: unknown; manifest?: unknown }, meanwhile: (file: string) => void = () => undefined): { asked: number } {
  const count = { asked: 0 };
  setProject('DS', project('sample'));
  setModel('MANIFEST', manifest);
  setMatrix('MAT', null);
  setConfiguration('treeCfg', {});
  setBuilderDocs('FORM', null);
  globalThis.fetch = (async (url: string) => {
    const file = url.includes('decision_matrix.json') ? 'matrix' : url.includes('manifest.json') ? 'manifest' : '';
    if (file === 'matrix') count.asked++;
    await new Promise(done => setImmediate(done));
    meanwhile(file);
    const doc = file ? files[file as 'matrix'] : { ok: true, doc: null };
    return { ok: !!doc, status: doc ? 200 : 404, json: () => Promise.resolve(doc) };
  }) as unknown as typeof fetch;
  return count;
}

test('a matrix that is missing or older than the model is refused, never made up', async () => {
  open(MODEL, {});
  await assert.rejects(loadMatrix(), /Decision tree is missing/);
  open(MODEL, { matrix: { version: 1, axes: [], sections: [], rows: [] } });
  await assert.rejects(loadMatrix(), /out of date with the imported assembly/);
});

test('two pages that need the matrix at once share one download', async () => {
  const count = open({}, { matrix: MATRIX }), [one, other] = await Promise.all([loadMatrix(), loadMatrix()]);
  assert.deepEqual([count.asked, one === other], [1, true]);
  await loadMatrix();
  assert.equal(count.asked, 2, 'a later one is a new one');
});

test('what arrives for a project that is not open any more is not used', async () => {
  const leave = (when: string) => (file: string) => { if (file === when) setProject('DS', project('other')); };
  open(null, { matrix: MATRIX, manifest: MODEL }, leave('manifest'));
  await assert.rejects(loadMatrix(), /Manifest load superseded/);
  assert.deepEqual([MODEL_STATE.MANIFEST, MATRIX_STATE.MAT], [null, null]);
  open({ 'project:1': { parts: [] } }, { matrix: MATRIX }, leave('matrix'));
  await assert.rejects(loadMatrix(), /Decision tree load superseded/);
  assert.equal(MATRIX_STATE.MAT, null);
});

test('a build has the rows of its choices, and a choice that does not apply counts as its default', () => {
  const codes = (id: string, ...values: string[]) => ({ id, values: values.map((code, i) => ({ code, ...(!i && { default: true }) })) }), row = (id: string, cells: object) => ({ id, name: 'Row ' + id, cells, occurrences: [id] });
  const resolve = (axes: object[], rows: object[], config: Record<string, string>) => { setMatrix('MAT', { version: 1, sections: [], axes, rows } as unknown as MatrixDocument); const spec = must(buildSpecFromMatrix(config), 'the build'); return { config: spec.config, rows: spec.rows, out: [...spec.out] }; };
  setModel('registry', new Map(['heater', 'hardware', 'fixed', 'hinged'].map(id => ['occ|' + id, { meshes: [] }])) as never);
  assert.deepEqual(resolve([codes('fit', 'heater', 'hardware')], [row('heater', { fit: { heater: 'need' } }), row('hardware', { fit: { heater: 'out' } })], { fit: 'heater' }), { config: { fit: 'heater' }, rows: ['heater'], out: ['occ|hardware'] });
  assert.deepEqual(resolve([codes('shape', 'round', 'square'), codes('joint', 'fixed', 'hinged')], [{ id: 'opt', kind: 'option', optAxis: 'shape', optCode: 'square', cells: { joint: { fixed: 'out', hinged: 'out' } } }, row('fixed', { joint: { fixed: 'need', hinged: 'out' } }), row('hinged', { joint: { fixed: 'out', hinged: 'need' } })], { shape: 'square', joint: 'hinged' }),
    { config: { shape: 'square', joint: 'fixed' }, rows: ['fixed'], out: ['occ|hinged'] });
});

const SIZED = {
  version: 1, sections: [], axes: [{ id: 'shape', values: [{ code: 'Y' }, { code: 'N', default: true }] }, { id: 'size', fromDimensions: ['bx'], values: [{ code: '300', default: true }] }], rows: [{ id: 'r300', name: 'R300', occurrences: ['occ_body'], cells: { size: { 300: 'need' } } }],
  dimensions: [{ id: 'bx', min: 150, max: 500, step: 10, default: 300, snap: false, bounds: [{ when: { shape: ['Y'] }, min: 250, max: 350, step: 50, snap: true }] }],
};
test('a mark of a row names parts of that row, and only an option can say that it has no guide', () => {
  const row = { id: 'side', kind: 'subassembly', occurrences: ['sheet', 'tape'], smartObjects: ['belt|x'] }, problems = (more: object) => validateMatrixDocument({ ...SIZED, dimensions: [], rows: [{ ...row, ...more }] }).filter(problem => /background|duplicates|guide|note/.test(problem));
  assert.deepEqual(problems({ background: ['sheet', 'belt|x'], duplicates: ['tape'], note: 'why' }), []);
  assert.deepEqual([problems({ background: ['gone'] }).length, problems({ duplicates: 'tape' }).length, problems({ duplicates: ['belt|x'] }).length, problems({ guide: false }).length, problems({ kind: 'option', guide: true }).length, problems({ kind: 'option', guide: false }).length], [1, 1, 1, 1, 1, 0]);
});

test('the sizes of a matrix and their limits are checked', () => {
  const problems = (change: object) => validateMatrixDocument({ ...SIZED, rows: [], ...change }), [bx] = SIZED.dimensions, says = (found: string[], ...texts: string[]) => { for (const text of texts) assert.ok(found.some(problem => problem.includes(text)), `${text} in ${found.join()}`); };
  assert.deepEqual(problems({ axes: [SIZED.axes[0], { id: 'size', fromDimensions: ['bx', 'by'], values: [{ code: '300X300', default: true }] }], dimensions: [bx, { ...bx, id: 'by', bounds: [] }] }), []);
  const unknown = problems({ axes: [SIZED.axes[0], { id: 'size', fromDimensions: ['bx', 'missing'], values: [{ code: '300x300', default: true }, { code: '300' }] }] });
  says(unknown, 'names no size the tree declares');
  assert.equal(unknown.filter(problem => problem.includes('size-keyed code must be 2 numbers joined by uppercase X')).length, 2);
  says(problems({ dimensions: [{ ...bx, bounds: [{ when: {}, min: 100, max: 600, step: 0, snap: 'yes' }, { when: { shape: ['Y'] }, min: 350, max: 250 }] }] }), 'must name at least one field condition', 'must be within the dimension min', 'must be within the dimension max', 'must be above zero', 'must be true or false', 'must not exceed max');
});

test('a size of one\'s own is kept while a choice only allows certain ones, and comes back after it', async () => {
  open({}, { matrix: SIZED });
  await loadMatrix();
  setConfiguration('cfgSize', { bx: 320 });
  const key = (shape: string) => { CONFIGURATION_STATE.treeCfg.shape = shape; normalizeCfg(); return [CONFIGURATION_STATE.treeCfg.size, CONFIGURATION_STATE.cfgSize]; };
  assert.deepEqual([key('Y'), key('N')], [['300', { bx: 320 }], ['320', { bx: 320 }]]);
  assert.equal(must(buildSpecFromMatrix({ shape: 'N', size: '320' }), 'a build of a size without parts of its own').config.size, '320');
});
