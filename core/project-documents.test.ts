// The documents of a project: its questions, words, settings, part notes, names and look. The local server is asked first, then the published file,
// and what arrives late for a project that is not open any more changes nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { search: '', pathname: '/builder.html' } as unknown as Location;
globalThis.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } as unknown as Storage;
const THREE = await import('three');
const { applyMaterials, loadLook } = await import('./appearance.js');
const { copyText, loadBuilderCopy } = await import('./builder-copy.js');
const { builderProjectDocValid, loadBuilderProject } = await import('./builder-project.js');
const { loadBuilderSettings, normalizeBuilderSettingsDoc } = await import('./builder-settings.js');
const { cfgDetail, cfgDetailId } = await import('./config-detail.js');
const { DEFAULT_LIGHT_SETTINGS, normalizeLightSettings } = await import('./environment.js');
const { activeForm, formDefaultTreeRoute, loadForm } = await import('./form.js');
const { LIBRARY_PART_NAMES, loadPartNames, partNamesDocument, partOrdering, readPartNames, setLibraryPartNames, setPartNames, tablePartName } = await import('./part-names.js');
const { LOOK_STATE, setLook, ST } = await import('./state.js');
const { AUTHORED_STATE } = await import('./state-authored.js');
const { BUILDER_DOCS_STATE, setBuilderDocs } = await import('./state-builder-docs.js');
const { datasetRow } = await import('./state-doubles.support.ts');
const { setMatrix } = await import('./state-matrix.js');
const { setModel } = await import('./state-model.js');
const { PROJECT_STATE, setProject } = await import('./state-project.js');
const { SETTINGS_STATE, setSettings } = await import('./state-settings.js');

type Answer = { status?: number; body?: unknown };
const api = (doc: unknown): Answer => ({ body: { ok: true, doc } });
/** Answers by address. What is not named cannot be reached. */
function serve(answers: Record<string, Answer>): string[] {
  const asked: string[] = [];
  globalThis.fetch = ((url: string) => { asked.push(url); const answer = answers[url]; return answer ? Promise.resolve({ ok: !answer.status, status: answer.status ?? 200, json: () => Promise.resolve(answer.body) }) : Promise.reject(new Error('offline')); }) as unknown as typeof fetch;
  return asked;
}
const open = (seq = 'sample') => { setProject('DS', datasetRow({ seq, form: `variants/_forms/${seq}.json` })); };

const part = { version: 1, geometryRoles: { geo_a: { screw: true } }, geometryMeta: { geo_a: { description: 'Fastener' } }, geometryAppearances: {}, phases: { narration: { Assemble: { intro: 'Build it.' } } } };
/** Each document with its addresses, a way to make one that carries `mark`, and a way to read the mark back. */
const DOCUMENTS = {
  form: { load: loadForm, api: '/load-form', file: '_forms', make: (mark: number): object => ({ version: 1, _rev: mark, title: '', questions: [] }), read: () => BUILDER_DOCS_STATE.FORM?._rev, clear: () => { setBuilderDocs('FORM', null); } },
  copy: { load: loadBuilderCopy, api: '/load-builder-copy', file: '_builder_copy', make: (mark: number): object => ({ version: 1, _rev: mark, records: {} }), read: () => BUILDER_DOCS_STATE.BUILDER_COPY._rev, clear: () => { setBuilderDocs('BUILDER_COPY', { version: 1, _rev: 0, records: {} }); } },
  project: { load: loadBuilderProject, api: '/load-builder-project', file: '_builder_project', make: (mark: number): object => ({ ...part, sourceRevision: mark }), read: () => BUILDER_DOCS_STATE.BUILDER_PROJECT.sourceRevision, clear: () => undefined },
};
for (const [name, { load, api: server, file, make, read, clear }] of Object.entries(DOCUMENTS)) {
  const live = `${server}?dataset=sample`, published = `variants/${file}/sample.json`;
  test(`the ${name} of a project comes from the server, or from the file beside the page`, async t => {
    const warned = t.mock.method(console, 'warn', () => undefined);
    open();
    clear();
    serve({ [live]: api(make(3)) });
    await load();
    assert.equal(read(), 3);
    clear();
    serve({ [live]: { status: 503 }, [published]: { body: make(4) } });
    await load();
    assert.deepEqual([read(), warned.mock.callCount()], [4, 0], 'a document that was found is no warning');
  });
  test(`the ${name} asked for last is the one that stays`, async () => {
    for (const next of ['another', 'sample']) {
      const answers: ((mark: number) => void)[] = [];
      globalThis.fetch = (() => new Promise(resolve => { answers.push(mark => { resolve({ ok: true, status: 200, json: () => Promise.resolve(api(make(mark)).body) }); }); })) as unknown as typeof fetch;
      open();
      const old = load();
      if (next !== 'sample') open(next);
      const current = load();
      answers[1]?.(20);
      await current;
      const authored = AUTHORED_STATE.AUTHORED;
      answers[0]?.(1);
      await old;
      assert.deepEqual([read(), AUTHORED_STATE.AUTHORED === authored], [20, true], next);
    }
    let answer = (): void => undefined;
    globalThis.fetch = (() => new Promise(resolve => { answer = () => { resolve({ ok: true, status: 200, json: () => Promise.resolve(api(make(7)).body) }); }; })) as unknown as typeof fetch;
    open();
    const old = load();
    open('another');
    const held = read(), authored = AUTHORED_STATE.AUTHORED;
    answer();
    await old;
    assert.deepEqual([read(), AUTHORED_STATE.AUTHORED === authored], [held, true], 'also while the other project has asked for nothing yet');
  });
}

test('an empty answer of the server is an answer, and a document nobody has is empty', async () => {
  open();
  const form = '/load-form?dataset=sample', copy = '/load-builder-copy?dataset=sample', files = ['variants/_forms/sample.json', 'variants/_builder_copy/sample.json'] as const;
  /** Loads both over full ones of the project before, and says what is held then and which addresses were asked. */
  const after = async (answers: Record<string, Answer>) => {
    serve({ [form]: api({ version: 1, _rev: 1, title: '', questions: [{ id: 'before', prompt: 'Before?', answers: [{ id: 'yes', label: 'Yes' }] }] }), [copy]: api({ version: 1, _rev: 1, records: { 'builder.tile.configure': { title: 'Before' } } }) });
    await loadForm(); await loadBuilderCopy();
    assert.deepEqual([BUILDER_DOCS_STATE.FORM?.questions.length, Object.keys(BUILDER_DOCS_STATE.BUILDER_COPY.records)], [1, ['builder.tile.configure']]);
    const asked = serve(answers);
    await loadForm(); await loadBuilderCopy();
    return [BUILDER_DOCS_STATE.FORM?.questions, BUILDER_DOCS_STATE.BUILDER_COPY.records, asked];
  };
  assert.deepEqual(await after({ [form]: api(null), [copy]: api(null) }), [[], {}, [form, copy]]);
  assert.deepEqual((await after({ [files[0]]: { status: 404 }, [files[1]]: { status: 404 } })).slice(0, 2), [[], {}]);
  assert.deepEqual((await after({ [form]: api({ version: 1, records: {} }), [copy]: api({ version: 1, questions: [] }) })).slice(0, 2), [[], {}], 'nor is one of another kind');
  setMatrix('MAT', { questionnaire: { version: 1, questions: [{ id: 'old' }], route: { tree: { drive: 'A' } } } } as never);
  setBuilderDocs('FORM', null);
  assert.deepEqual([activeForm(), formDefaultTreeRoute()], [null, {}], 'an old questionnaire inside the matrix is not used');
  setMatrix('MAT', null);
});

test('the words of a project replace those of the Builder, for a tile and for a choice', () => {
  setBuilderDocs('BUILDER_COPY', { version: 1, _rev: 1, records: {} });
  const id = cfgDetailId('finish', 'matte'), title = () => copyText('builder.tile.configure', 'title', 'Configure'), detail = () => { const { field, option, intro, body } = cfgDetail('finish', 'matte', { field: 'Finish', option: 'Matte' }) ?? {}; return { field, option, intro, body }; };
  assert.deepEqual([id, title(), detail()], ['config.option.finish.matte', 'Configure', { field: 'Finish', option: 'Matte', intro: '', body: '' }]);
  Object.assign(BUILDER_DOCS_STATE.BUILDER_COPY.records, { 'builder.tile.configure': { title: 'Choose options' }, [id]: { title: 'Surface finish', intro: 'Choose the look.', body: 'It stays dry.', option: 'Ignored' } });
  assert.deepEqual([title(), detail()], ['Choose options', { field: 'Surface finish', option: 'Matte', intro: 'Choose the look.', body: 'It stays dry.' }]);
});

test('the settings of a site are cleaned, and without any nothing is switched on or off', async t => {
  assert.deepEqual(normalizeBuilderSettingsDoc({ version: 1, _rev: 4, projectAvailability: { alpha: false, bad: 'no', 'bad/key': true }, phaseSurfaces: { beta: { 'builder.guide': true, bad: 'yes' }, 'bad/key': { 'builder.guide': false } }, cfgCameraDir: [1, 2, 3] }),
    { version: 1, _rev: 4, projectAvailability: { alpha: false }, phaseSurfaces: { beta: { 'builder.guide': true } }, cfgCameraDir: [1, 2, 3] });
  assert.equal(normalizeBuilderSettingsDoc({ cfgCameraDir: [1, 'bad', 3] }).cfgCameraDir, null);
  const SERVER = '/load-settings?name=builder', FILE = 'variants/_settings/builder.json', read = async (answers: Record<string, Answer>) => { const asked = serve(answers); await loadBuilderSettings(); return [SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability, asked.length]; };
  assert.deepEqual([await read({ [SERVER]: api({ version: 1, projectAvailability: { alpha: false } }) }), await read({ [SERVER]: api(null), [FILE]: { body: { version: 1, projectAvailability: { gamma: true } } } })], [[{ alpha: false }, 1], [{ gamma: true }, 2]]);
  const warned = t.mock.method(console, 'warn', () => undefined);
  await read({ [SERVER]: { status: 503 }, [FILE]: { status: 503 } });
  assert.deepEqual([SETTINGS_STATE.BUILDER_SETTINGS, warned.mock.calls.map(({ arguments: said }) => said)], [{ version: 1, _rev: 0, projectAvailability: {}, phaseSurfaces: {}, cfgCameraDir: null }, [['[builder] settings: load-settings HTTP 503']]]);
});

test('the page gets the public part of a project and nothing else', async () => {
  const doc = { ...part, geometryRoles: { geo_page: { nut: true } }, sourceRevision: 17 };
  assert.deepEqual([doc, { ...doc, sourceRevision: -1 }, { ...doc, steps: { private: {} } }].map(builderProjectDocValid), [true, false, false]);
  open();
  setBuilderDocs('_builderProjectStaticFallback', false);
  serve({ '/load-builder-project?dataset=sample': { status: 404 }, 'variants/_builder_project/sample.json': { body: doc } });
  await loadBuilderProject();
  const { geometryRoles, steps, groups, deletedKeys, inserts } = AUTHORED_STATE.AUTHORED;
  assert.deepEqual([BUILDER_DOCS_STATE._builderProjectStaticFallback, geometryRoles, steps, groups, deletedKeys, inserts], [true, doc.geometryRoles, {}, {}, {}, []]);
});

const NAMES = (project: string) => `variants/projects/${project}/part_names.json`, table = (names: Record<string, unknown>, more: object = {}): Answer => ({ body: { version: 1, names, ...more } });
const absent = (...files: string[]) => { globalThis.document = { documentElement: { dataset: {} }, getElementById: (id: string) => id === 'builder-absent-files' ? { textContent: JSON.stringify({ version: 1, files }) } : null } as unknown as Document; };
test('a part has the name of the shared library, else the one its project gives it', async () => {
  try {
    setPartNames({ version: 1, names: { 'Part A': 'Project part A' } });
    assert.equal(tablePartName('Part A:2'), 'Project part A');
    const asked = serve({ [NAMES('a')]: table({ 'Part A': 'Project part A', 'Part B': 'Project part B' }), [LIBRARY_PART_NAMES]: table({ 'Part A': 'Library part A', 'Part C': 'Library part C' }) });
    await loadPartNames('variants/projects/a/');
    assert.deepEqual([asked, ['Part A:2', 'Part B', 'Part C', 'constructor'].map(name => tablePartName(name))], [[NAMES('a'), LIBRARY_PART_NAMES], ['Library part A', 'Project part B', 'Library part C', null]]);
    const beside = { version: 1, names: { 'Part B': 'Its part B', 'Part D': 'Its part D' } };
    assert.deepEqual([tablePartName('Part B', beside), tablePartName('Part A', beside), tablePartName('Part D')], ['Its part B', 'Library part A', null], 'a project beside it has its own');
  } finally { setPartNames(null); setLibraryPartNames(null); }
});

test('names that are not there are not asked for, and a wrong table is no table', async () => {
  try {
    setPartNames({ version: 1, names: { Screw: 'Renamed screw' } });
    const asked = serve({ [LIBRARY_PART_NAMES]: { status: 404 }, [NAMES('present')]: table({ Screw: 'Mounting screw' }), [NAMES('wrong')]: table({ Screw: 42 }) }), load = async (project: string, there?: boolean) => { asked.length = 0; await loadPartNames(`variants/projects/${project}/`, there); return [[...asked], tablePartName('Screw')]; };
    assert.deepEqual([await load('none', false), await load('present', true), await load('present'), await load('wrong', true)], [[[LIBRARY_PART_NAMES], null], [[NAMES('present'), LIBRARY_PART_NAMES], 'Mounting screw'], [[NAMES('present'), LIBRARY_PART_NAMES], 'Mounting screw'], [[NAMES('wrong'), LIBRARY_PART_NAMES], null]]);
    absent(NAMES('dev'), LIBRARY_PART_NAMES);
    assert.deepEqual(await load('dev', true), [[], null]);
    Reflect.deleteProperty(globalThis, 'document');
    serve({ [LIBRARY_PART_NAMES]: table({ Screw: 7 }) });
    await loadPartNames('variants/projects/none/', false);
    setPartNames({ version: 1, names: { Screw: 'Renamed screw' } });
    assert.equal(tablePartName('Screw'), 'Renamed screw');
    const own = { version: 1, names: {}, ordering: { Plate: { file: 'own.stl' } } };
    setPartNames(own);
    serve({ [NAMES('other')]: table({}, { ordering: { Plate: { file: 'other.stl' } } }), [NAMES('wrong')]: table({}, { ordering: { Plate: { file: 123 } } }) });
    const other = await readPartNames('variants/projects/other/');
    assert.deepEqual([partOrdering('Plate', other)?.file, partOrdering('Plate')?.file, await readPartNames('variants/projects/wrong/'), partNamesDocument() === own], ['other.stl', 'own.stl', null, true], 'reading the table of another project leaves the open one alone');
  } finally { Reflect.deleteProperty(globalThis, 'document'); setPartNames(null); setLibraryPartNames(null); }
});

const OWN = '/load-look?dataset=sample', LIBRARY = '/load-look?dataset=_global', LIBRARY_FILE = 'variants/_look/_global.json';
const look = (exposure: number, color: number[], more: object = {}) => ({ version: 2, _rev: 1, exposure, env: exposure, mats: { 'n:steel': { color, metal: 0.4, rough: 0.5, opacity: 1 } }, light: { ...DEFAULT_LIGHT_SETTINGS }, ...more });
/** Opens a project with one steel part and gives back what it looks like. */
function dressed() {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ name: 'Steel', color: new THREE.Color(1, 1, 1), metalness: 0, roughness: 1 }));
  open();
  setModel('registry', new Map());
  Object.assign(ST, { renderer: { toneMappingExposure: 1 }, envIntensity: 1, L: { ...DEFAULT_LIGHT_SETTINGS }, scene: new THREE.Scene(), pivot: new THREE.Group().add(mesh) });
  return () => { applyMaterials(); const { color, metalness, roughness, opacity } = mesh.material; return { color: color.toArray(), metalness, roughness, opacity, exposure: ST.renderer.toneMappingExposure, env: ST.envIntensity, kelvin: ST.L.cameraTemperature }; };
}
test('a part wears the look of the library, else that of its project, else the one it was made with', async () => {
  const made = { color: [1, 1, 1], metalness: 0, roughness: 1, opacity: 1, exposure: 1, env: 1, kelvin: DEFAULT_LIGHT_SETTINGS.cameraTemperature }, steel = { metalness: 0.4, roughness: 0.5 };
  const worn = async (answers: Record<string, Answer>, options?: Parameters<typeof loadLook>[0]) => { const seen = dressed(), asked = serve(answers); await loadLook(options); return [asked, seen()]; };
  assert.deepEqual(await worn({ [OWN]: api(null), [LIBRARY]: api(null) }), [[OWN, LIBRARY, LIBRARY_FILE], made], 'an answer without a look is an answer');
  assert.deepEqual((await worn({ [OWN]: api({ version: 2, exposure: 'bad' }), [LIBRARY]: api(null) }))[1], made);
  assert.deepEqual((await worn({ [OWN]: api({ version: 2, exposure: 1.75, env: 2.25, mats: { 'n:steel': { color: [0.1, 0.2, 0.3], metal: 0.4 } }, light: { cameraTemperature: 4500, ambientTint: 0.4 } }), [LIBRARY]: api(null) }))[1], { ...made, color: [0.1, 0.2, 0.3], metalness: 0.4, exposure: 1.75, env: 2.25, kelvin: 4500 });
  assert.deepEqual([ST.L.ambientTint, ST.L.cameraStrength], [0.4, DEFAULT_LIGHT_SETTINGS.cameraStrength], 'what a look does not name stays');
  assert.deepEqual(await worn({ [OWN]: api(look(1.4, [0.2, 0.2, 0.2], { light: { cameraTemperature: 4200 } })), [LIBRARY]: api(look(7, [0.7, 0.6, 0.5], { light: { cameraTemperature: 6500 } })) }), [[OWN, LIBRARY], { ...made, ...steel, color: [0.7, 0.6, 0.5], exposure: 7, env: 7, kelvin: 6500 }]);
  const own = { [OWN]: api(look(1, [0.2, 0.2, 0.2])) }, needed = { requireMaterialReferences: true };
  assert.deepEqual(await worn({ ...own, [LIBRARY]: api(null), [LIBRARY_FILE]: { body: look(1, [0.65, 0.55, 0.45]) } }, needed), [[OWN, LIBRARY, LIBRARY_FILE], { ...made, ...steel, color: [0.65, 0.55, 0.45] }]);
  await assert.rejects(worn({ ...own, [LIBRARY]: { status: 404 }, [LIBRARY_FILE]: { status: 404 } }, needed), /Builder material library unavailable/);
});

/** An answer that is given later. */
function later() { let resolve = (_: unknown): void => undefined, reject = (_: Error): void => undefined; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve: (value: unknown) => { resolve(value); }, reject: (error: Error) => { reject(error); } }; }
test('a look that arrives late, or not at all, does not touch the project that is open by then', async () => {
  for (const change of ['another project', 'loaded again', 'changed in place']) for (const fails of [false, true]) {
    dressed();
    const late = later(), fresh = look(2, [0.3, 0.5, 0.7], { _rev: 90 });
    let first = true;
    globalThis.fetch = (() => { if (first) { first = false; return late.promise; } return Promise.resolve({ ok: true, json: () => Promise.resolve(api(structuredClone(fresh)).body) }); }) as unknown as typeof fetch;
    const old = loadLook();
    if (change === 'another project') open('another');
    if (change === 'changed in place') { PROJECT_STATE.DS.seq = 'another'; setLook('LOOKDOC', structuredClone(fresh)); setSettings('MATERIAL_REFERENCE_DOC', structuredClone(fresh)); } else await loadLook();
    const [own, library] = [LOOK_STATE.LOOKDOC, SETTINGS_STATE.MATERIAL_REFERENCE_DOC];
    if (fails) late.reject(new Error('offline')); else late.resolve({ ok: true, json: () => Promise.resolve(api(look(1, [1, 0, 0])).body) });
    await old;
    assert.deepEqual([LOOK_STATE.LOOKDOC === own, SETTINGS_STATE.MATERIAL_REFERENCE_DOC === library], [true, true], change + (fails ? ', failed' : ''));
  }
});

test('the light of a look is used as it was written, without rounding', () => {
  const stored = { ambientR: 0.41254261348390375, ambientG: 0.18782077230067787, ambientB: 0.9734452903984125, ambientTint: 0.18, cameraStrength: 2.48, cameraTemperature: 3450, az: 325, el: 40, shadow: 0.3, blur: 4, bounce: 0.25 };
  assert.deepEqual(normalizeLightSettings({ ...stored }), stored);
});
