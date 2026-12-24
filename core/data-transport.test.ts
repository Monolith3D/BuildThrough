// Where the page reads its files from: fresh from a computer that serves them, and by their content from a packaged Builder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bundleLacksData, dataResourceURL, fetchData, runtimeResourceURL, staticBundleId } from './data-transport.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';

globalThis.location = { hostname: 'localhost', pathname: '/', search: '?allpaths=1' } as unknown as Location;
globalThis.localStorage = { getItem: () => null, setItem: () => undefined } as unknown as Storage;
const { createReaderSurfaces } = await import('../builder/reader-surfaces.js');
const { fetchBuilderVersion, licenceRowHTML } = await import('../builder/about-surface.js');
const { loadLook } = await import('./appearance.js');
const { loadBuilderCopy } = await import('./builder-copy.js');
const { loadBuilderProject } = await import('./builder-project.js');
const { loadBuilderSettings } = await import('./builder-settings.js');
const { DEFAULT_LIGHT_SETTINGS } = await import('./environment.js');
const { loadForm } = await import('./form.js');
const { fetchGuide } = await import('./guide-load.js');
const { loadPartNames, partNamesDocument } = await import('./part-names.js');
const { isPhaseSurfaceAvailable } = await import('./phase-surfaces.js');
const { fetchProjectPayload } = await import('./project-payload.js');
const { thumbnailUrl } = await import('./project-thumbnail-sidecar.js');
const { ST } = await import('./state.js');
const { BUILDER_DOCS_STATE, setBuilderDocs } = await import('./state-builder-docs.js');
const { datasetRow, listGuide } = await import('./state-doubles.support.ts');
const { setProject } = await import('./state-project.js');
const { SETTINGS_STATE } = await import('./state-settings.js');

const [ID, OTHER, RUNTIME] = ['a', 'b', 'd'].map(letter => letter.repeat(64)) as [string, string, string];
const FILE = 'variants/_sequence/sample.json', guide = listGuide({}), text = JSON.stringify(guide), HASH = createHash('sha256').update(text).digest('hex'), SRI = 'sha256-' + createHash('sha256').update(text).digest('base64');
/** Opens a page of a packaged Builder with the lists it carries, or a page of a local one. */
function page({ bundle, data, version = 1, runtime, runtimeText, absent }: { bundle?: string; data?: unknown; version?: number; runtime?: Record<string, string>; runtimeText?: string; absent?: string[] } = {}): void {
  const lists: Record<string, string | undefined> = {
    'builder-data-identity': data === undefined ? undefined : JSON.stringify({ version, files: data }), 'builder-absent-files': absent && JSON.stringify({ version: 1, files: absent }),
    'builder-runtime-identity': runtimeText ?? (runtime && JSON.stringify({ version: 1, id: RUNTIME, files: runtime })),
  };
  globalThis.document = { documentElement: { dataset: { ...(bundle && { builderBundle: bundle }), ...((runtime ?? runtimeText) !== undefined && { builderRuntime: RUNTIME }) } }, body: { classList: { contains: () => false } }, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => undefined,
    getElementById: (id: string) => lists[id] === undefined ? null : { textContent: lists[id] } } as unknown as Document;
}
/** Serves documents by their path without its question mark, and notes what is asked. */
function serve(docs: Record<string, unknown>): { url: string; options: RequestInit }[] {
  const asked: { url: string; options: RequestInit }[] = [];
  globalThis.fetch = ((url: string, options: RequestInit) => { asked.push({ url, options }); const doc = docs[url.split('?')[0] ?? '']; return Promise.resolve({ ok: !!doc, status: doc ? 200 : 404, json: () => Promise.resolve(doc) }); }) as unknown as typeof fetch;
  return asked;
}

test('a local page reads fresh files, a packaged one reads those of its release', async () => {
  const asked = serve({ 'variants/file.json': {} });
  page();
  assert.deepEqual([staticBundleId(), isLocalReview()], [null, true]);
  await fetchData('variants/file.json');
  page({ bundle: 'invalid' });
  assert.equal(staticBundleId(), null);
  page({ bundle: ID });
  assert.deepEqual([staticBundleId(), isLocalReview(), localPathsShown()], [ID, false, false], 'also when it is opened from this computer');
  assert.equal(dataResourceURL('variants/file.json?q=1#ref'), `variants/file.json?q=1&v=${ID}#ref`);
  await fetchData('variants/file.json');
  assert.deepEqual(asked, [{ url: 'variants/file.json', options: { cache: 'no-store' } }, { url: 'variants/file.json?v=' + ID, options: { cache: 'default' } }]);
});

test('every document of a packaged Builder is read as a file and still checked', async () => {
  page({ bundle: ID });
  setProject('DS', datasetRow({ seq: 'sample', project: 'sample' }));
  const project = { version: 1, sourceRevision: 5, geometryRoles: {}, geometryMeta: {}, geometryAppearances: {}, phases: {} }, look = { version: 2, _rev: 1, exposure: 1, env: 1, mats: {}, light: { ...DEFAULT_LIGHT_SETTINGS } };
  const docs: Record<string, unknown> = {
    'variants/_settings/builder.json': { version: 1, _rev: 4, projectAvailability: { sample: true }, phaseSurfaces: { sample: { 'builder.introduction': false } } }, 'variants/_builder_project/sample.json': project, 'variants/_builder_copy/sample.json': { version: 1, _rev: 3, records: { title: { title: 'Sample' } } },
    [FILE]: guide, 'variants/_forms/sample.json': { version: 1, _rev: 1, questions: [] }, 'variants/_look/sample.json': look, 'variants/_look/_global.json': look,
  };
  const asked = serve(docs);
  await loadBuilderSettings();
  assert.deepEqual([SETTINGS_STATE.BUILDER_SETTINGS.projectAvailability, SETTINGS_STATE.BUILDER_SETTINGS.cfgCameraDir, isPhaseSurfaceAvailable('builder.introduction', 'sample')], [{ sample: true }, null, false]);
  await loadBuilderProject();
  assert.equal(BUILDER_DOCS_STATE.BUILDER_PROJECT, project);
  await loadBuilderCopy();
  await loadForm();
  assert.deepEqual(await fetchGuide('sample'), { guide, failure: '', staticFallback: true });
  Object.assign(ST, { renderer: { toneMappingExposure: 1 }, L: { ...DEFAULT_LIGHT_SETTINGS } });
  await loadLook({ requireMaterialReferences: true });
  assert.equal(SETTINGS_STATE.MATERIAL_REFERENCE_DOC, look);
  await fetchProjectPayload('variants/projects/sample/');
  assert.deepEqual(asked.map(({ url }) => url).sort(), [...Object.keys(docs), 'variants/projects/sample/payload.json'].map(url => `${url}?v=${ID}`).sort());
  assert.ok(asked.every(({ options }) => options.cache === 'default'));
  docs['variants/_builder_project/sample.json'] = { ...project, sourceRevision: -1 };
  await assert.rejects(loadBuilderProject(), /missing or invalid/);
  Reflect.deleteProperty(docs, FILE);
  assert.match((await fetchGuide('sample')).failure, /404/);
});

test('a file keeps its address until its content changes, and what arrives is what was published', async () => {
  const at = (bundle: string, files: unknown, version = 1) => { page({ bundle, data: files, version }); return dataResourceURL(FILE); }, addressed = `variants/_sequence/sample.${HASH}.json`;
  assert.deepEqual([at(ID, { [FILE]: HASH }), dataResourceURL(`./${FILE}?q=1#step`), at(OTHER, { [FILE]: HASH }), at(ID, { [FILE]: OTHER })], [`${FILE}?v=${HASH}`, `./${FILE}?q=1&v=${HASH}#step`, `${FILE}?v=${HASH}`, `${FILE}?v=${OTHER}`]);
  assert.deepEqual(['variants/unmapped.json', 'toString'].map(url => dataResourceURL(url)), ['variants/unmapped.json', 'toString'].map(url => `${url}?v=${ID}`));
  assert.deepEqual([at(ID, { [FILE]: HASH }, 2), dataResourceURL(`./${FILE}?q=1#step`), at(OTHER, { [FILE]: HASH }, 2)], [addressed, `./${addressed}?q=1#step`, addressed]);
  for (const [files, version] of [[{ [FILE]: 'bad' }, 1], [[], 1], [{ [FILE]: HASH }, 3], [{ 'other/file.json': HASH }, 1], [{ 'variants/../secret.json': HASH }, 2], [{ 'variants/a%2fb.json': HASH }, 2], [{ 'variants/a\\b.json': HASH }, 2]] as [unknown, number][]) assert.throws(() => at(ID, files, version), /Invalid Builder data identity/, JSON.stringify(files));
  for (const [version, url] of [[1, `${FILE}?v=${HASH}`], [2, addressed]] as const) {
    page({ bundle: ID, data: { [FILE]: HASH }, version });
    const asked = serve({ [url.split('?')[0] ?? '']: guide });
    assert.equal((await fetchGuide('sample')).guide, guide);
    assert.deepEqual(asked, [{ url, options: { cache: 'default', integrity: SRI } }]);
  }
  await assert.rejects(fetchData(FILE, () => Promise.reject(new TypeError('integrity mismatch'))), /Reload the current release/);
  const stopped = new DOMException('cancelled', 'AbortError');
  await assert.rejects(fetchData(FILE, () => Promise.reject(stopped)), error => error === stopped);
  page({ data: { [FILE]: HASH } });
  const asked = serve({});
  await fetchData(FILE);
  assert.deepEqual(asked, [{ url: FILE, options: { cache: 'no-store' } }], 'a page that is no release checks nothing');
});

test('trying the parts list again asks past the memory of the browser, for the same content', async () => {
  const bom = 'variants/projects/sample/derived/bom.json', names = 'variants/projects/sample/part_names.json', doc = { version: 1, names: { Part: 'Readable part' } };
  page({ bundle: ID, data: { [bom]: HASH, [names]: HASH } });
  setProject('DS', datasetRow({ seq: 'sample', derivedPaths: { bom } }));
  setBuilderDocs('_deliv', null);
  setBuilderDocs('_delivFailures', {});
  const asked = serve({ [bom]: [{ name: 'Part', quantity: 1 }], [names]: doc }), reader = createReaderSurfaces({ $: () => null, enterSurface: () => undefined, exitSurface: () => undefined, historyEnabled: false });
  await reader.loadDeliverables();
  await reader.loadDeliverables({ force: true, kind: 'bom' });
  await loadPartNames('variants/projects/sample/');
  assert.deepEqual(asked.map(({ url, options }) => [url, options.cache, options.integrity]), [[`${bom}?v=${HASH}`, 'default', SRI], [`${bom}?v=${HASH}`, 'no-store', SRI], [`${names}?v=${HASH}`, 'default', SRI]]);
  assert.ok(asked.slice(0, 2).every(({ options }) => options.signal instanceof AbortSignal));
  assert.deepEqual(partNamesDocument(), doc);
});

test('an open page keeps the pictures and scripts of its own release', async () => {
  const picture = 'variants/projects/other/thumbnail.jpg', own = 'variants/projects/sample/thumbnail.jpg', files = Object.fromEntries(['assets/environment.hdr', 'assets/package/checklist.js', 'builder-version.json', own].map(name => [name, HASH])), held = './_runtime/' + RUNTIME + '/';
  for (const bundle of [ID, OTHER]) {
    page({ bundle, runtime: files, data: { [FILE]: HASH, [picture]: OTHER }, version: 2 });
    for (const name of Object.keys(files)) assert.deepEqual([name, `./${name}?v=old#part`].map(url => runtimeResourceURL(url)), [held + name, `${held}${name}?v=old#part`]);
  }
  for (const url of ['https://example.com/assets/environment.hdr', '//example.com/assets/environment.hdr', `variants/projects/sample/shared.${HASH}.glb`]) assert.equal(runtimeResourceURL(url), url);
  const asked = serve({ [held + 'builder-version.json']: { version: 'held release' } });
  await fetchBuilderVersion();
  assert.equal(asked[0]?.url, held + 'builder-version.json');
  assert.ok(licenceRowHTML({ name: 'Sample', licence: 'MIT', what: '', source: '', text: 'assets/package/checklist.js' }).includes(held + 'assets/package/checklist.js'));
  assert.deepEqual([thumbnailUrl('variants/projects/sample/', 7), thumbnailUrl('variants/projects/other/', 7)], [`${held}${own}?v=7`, `variants/projects/other/thumbnail.${OTHER}.jpg?v=7`], 'a picture that belongs to the data of the site has the address of its content');
  assert.deepEqual([runtimeResourceURL(FILE), dataResourceURL(FILE)], Array(2).fill(`variants/_sequence/sample.${HASH}.json`));
  page({ runtime: files });
  assert.equal(runtimeResourceURL('assets/environment.hdr'), 'assets/environment.hdr', 'a local page has no release');
  page({ bundle: ID, runtimeText: '{"version":1,"id":"wrong","files":{}}' });
  assert.throws(() => runtimeResourceURL('assets/environment.hdr'), /Invalid Builder runtime identity/);
});

test('a page knows which files are not there and does not ask for them', () => {
  const [here, gone, picture, noPicture] = ['alpha/face_groups.json', 'beta/smart_objects.json', 'alpha/thumbnail.jpg', 'beta/thumbnail.jpg'].map(name => 'variants/projects/' + name) as [string, string, string, string], lacks = (...urls: string[]) => urls.map(url => bundleLacksData(url));
  page({ bundle: ID, data: { [here]: OTHER }, version: 2 });
  assert.deepEqual(lacks(here, `./${here}?x=1`, gone), [false, false, true]);
  page({ bundle: ID });
  assert.deepEqual(lacks(gone), [false], 'without a list it has to ask');
  page();
  assert.deepEqual(lacks(gone), [false]);
  page({ absent: [gone, noPicture] });
  assert.deepEqual(lacks(gone, `./${noPicture}?v=0`, here), [true, true, false]);
  page({ bundle: ID, runtime: { [picture]: HASH }, absent: [picture] });
  assert.deepEqual(lacks(picture, noPicture), [false, true], 'a release trusts its own list');
});
