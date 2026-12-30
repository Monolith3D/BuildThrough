// CAD recipes: a small document that says which part files a station is made of and where each part goes, and the versions that change it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MatrixDocument } from './build-resolve.js';
import type { CadRecipe, ManifestPart, RecipeVersionOverlay, StepAdapterContext } from './step-assembly/adapter.js';

const page = (host: string, query = '') => { globalThis.location = { search: '?builder=1' + query, pathname: '/builder.html', hostname: host, href: `https://${host}/builder.html?builder=1${query}` } as unknown as Location; };
page('example.test');
const { must } = await import('./checked.js');
const { validateDatasetRegistry } = await import('./dataset-schema.js');
const { datasetRow, listGuide } = await import('./state-doubles.support.ts');
const { currentBuild, guideOf } = await import('./build-projects.js');
const { hiddenParts } = await import('./configure-hidden.js');
const { setMatrix } = await import('./state-matrix.js');
const { setModel } = await import('./state-model.js');
const { setProject } = await import('./state-project.js');
const { applyRecipeOverlay, fetchRowRecipes, isCadRecipe, isRecipeVersionOverlay, RECIPE_LINK, recipePartLink, recipeVersionLink, rowStepLink, subassemblyFileLabel, subassemblyFolderLabel } = await import('./step-assembly/adapter.js');
const { stationFilesAdapter, stationFilesStepManifest } = await import('./step-assembly/adapters/station-files.js');
const { IDENTITY } = await import('./step-assembly/assembler.js');
const { captureStepAssemblyContext, linksStepFiles, LOCAL_RECIPE_VERSION_PARAM, SOURCE_MIRROR, sameSiteFile, stepSourceUrl } = await import('./step-assembly/client.js');

const GITHUB = 'https://github.com/ExampleOrg/', MOTION = GITHUB + 'Motion_CAD/blob/main/', ADDON = GITHUB + 'Addons/blob/main/Duct_Pack/';
const moved = (x: number, y: number, z: number): number[] => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const sourceUrl = (url: string): string | null => stepSourceUrl(url, false, null), readFrom = (url: string) => must(sourceUrl(url), url);
const one = (part: string, m: number[] = [...IDENTITY], n = 1) => ({ part, name: `${part}:${n}`, m });
const recipeOf = (recipe: string, folders: Record<string, string>, instances: CadRecipe['instances'], more: Partial<CadRecipe> = {}): CadRecipe => ({ recipe, files: Object.fromEntries(Object.entries(folders).map(([part, folder]) => [part, `CAD/Parts/${folder}/${part}.step`])), instances, ...more });

test('relative STEP and BOM files use the document base on nested build pages', () => {
  const here = globalThis.location, doc = globalThis.document;
  globalThis.location = new URL('https://example.test/sample/A-B/deliverables') as unknown as Location;
  globalThis.document = { baseURI: 'https://example.test/' } as Document;
  try {
    assert.equal(stepSourceUrl('files/STEP-parts/part.step'), 'https://example.test/files/STEP-parts/part.step');
    assert.equal(sameSiteFile('files/bracket.stl'), 'https://example.test/files/bracket.stl');
    assert.equal(sameSiteFile('https://other.test/files/bracket.stl'), null);
  } finally {
    globalThis.location = here;
    if (doc) globalThis.document = doc;
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('the files of a recipe are found beside it, in whatever repository or folder it is', () => {
  const link = MOTION + 'CAD/Recipes/Front_left/Printed_FL.json', nested = ADDON + 'CAD/Recipes/panel_mount.json', RAW = 'https://raw.githubusercontent.com/ExampleOrg/Addons/main/Duct_Pack/', LOCAL = 'http://127.0.0.1:8801/Motion_CAD/';
  for (const [recipe, root] of [[link, MOTION], [nested, ADDON], [RAW + 'CAD/Recipes/a.json', RAW], [LOCAL + 'CAD/Recipes/Front_left/a.json', LOCAL], ['CAD/Recipes/Front_left/a.json', '']] as const) assert.equal(recipePartLink(recipe, 'CAD/Parts/FDM printed/[a]_x.step'), root + 'CAD/Parts/FDM%20printed/%5Ba%5D_x.step');
  const part = recipePartLink(nested, 'CAD/Parts/Metal printed/duct.step');
  assert.deepEqual([stepSourceUrl(part, false, null), stepSourceUrl(part, true, 'http://127.0.0.1:8801'), stepSourceUrl(part, true, 'http://127.0.0.1:8801/')],
    [SOURCE_MIRROR + 'ExampleOrg/Addons/main/Duct_Pack/CAD/Parts/Metal%20printed/duct.step', ...Array<string>(2).fill('http://127.0.0.1:8801/Addons/Duct_Pack/CAD/Parts/Metal%20printed/duct.step')]);
  assert.deepEqual(['../secret.step', 'CAD/Parts/../../secret.step', '/etc/passwd', 'https://evil.example/part.step', 'CAD\\Parts\\a.step'].map(file => recipePartLink(link, file)), Array(5).fill(''), 'and nowhere else');
  assert.deepEqual(['1.6-dev', '../escape', 'bad/slash'].map(version => recipeVersionLink(link, version)), [MOTION + 'CAD/Recipes/versions/1.6-dev.json', '', '']);
  assert.equal(recipeVersionLink('CAD/Recipes/a.json', '1.5'), 'CAD/Recipes/versions/1.5.json');
  assert.deepEqual([link, nested].map(url => [subassemblyFileLabel(url), subassemblyFolderLabel(url)]), [['Printed FL', 'Front left'], ['panel mount', 'CAD']]);
  assert.equal(rowStepLink({ files: [{ url: MOTION + 'STLs/a.stl' }, { url: link }] }), link);
});

test('only a recipe is taken for one, on GitHub or on the site itself', () => {
  const offered = (url: string, site?: string) => linksStepFiles({ rows: [{ files: [{ url: MOTION + 'STLs/a.stl' }] }, { files: [{ url }] }] }, site), site = 'https://builder.example.test/builder';
  assert.deepEqual([offered(ADDON + 'CAD/Recipes/a.json'), offered('files/CAD/Recipes/a.json', site), offered('https://other.example.test/CAD/Recipes/a.json', site), offered(MOTION + 'CAD/other.json'), offered(MOTION + 'CAD/Recipes/versions/1.6-dev.json')], [true, true, false, false, false]);
  assert.deepEqual(['CAD/Recipes/A/a.json', 'CAD/Recipes/versions/1.5.json', MOTION + 'CAD/A/a.step'].map(url => RECIPE_LINK.test(url)), [true, false, false]);
  const valid = recipeOf('Station/Base', { PartA: 'Printed' }, [{ ...one('PartA'), c: [0, 0, 0] }]), odd = (change: object) => isCadRecipe({ ...valid, instances: [{ ...one('PartA'), ...change }] });
  assert.equal(isCadRecipe(valid), true);
  assert.deepEqual([isCadRecipe({ ...valid, recipe: '  ' }), isCadRecipe({ ...valid, files: [] }), isCadRecipe({ ...valid, files: { PartA: '../escape.step' } }), isCadRecipe({ ...valid, files: { PartA: 'CAD/Parts/a.json' } }), odd({ m: [1, 0, 0] }), odd({ m: [...IDENTITY.slice(0, 15), 2] }), odd({ c: [1, NaN, 0] })], Array(7).fill(false));
  const swap = { replacePart: 'PartA', withPart: 'PartB', file: 'CAD/Parts/Printed/PartB.step', transform: moved(0, 0, 1) }, overlay = { version: '1.6-dev', extends: '1.5', partSwaps: [{ matchRecipes: ['Station/*'], ...swap }], recipeOverrides: { 'Station/Base': { removeParts: ['Old'], addInstances: [one('Washer')], files: { Washer: 'CAD/Parts/Standard/Washer.step' } } } };
  assert.equal(isRecipeVersionOverlay(overlay), true);
  for (const change of [{ version: '../bad' }, { extends: 'a/b' }, { partSwaps: [{ ...swap, file: '../bad.step' }] }, { partSwaps: [{ ...swap, transform: [1, 2, 3] }] }, { recipeOverrides: { X: { files: { A: 'CAD/Parts/bad.json' } } } }]) assert.equal(isRecipeVersionOverlay({ ...overlay, ...change }), false, JSON.stringify(change));
  const row = { label: 'Sample', manifest: 'variants/projects/sample/manifest.json', base: 'variants/projects/sample/', lib: 'variants/projects/sample/shared.glb', appearances: 'variants/projects/sample/appearances.json', derivedDir: 'variants/projects/sample/derived/', derived: { bom: true, provenance: true } };
  const check = (recipeVersion: string) => validateDatasetRegistry({ schemaVersion: 3, datasets: { sample: { ...row, recipeVersion } } });
  assert.equal(check('1.6-dev'), true);
  assert.throws(() => check('../bad'), /recipeVersion/);
});

test('a version swaps, takes out and adds parts where it says, and leaves every other station alone', () => {
  const base = recipeOf('XY_left/Printed_9mm', { Joint_r15: 'FDM printed', Screw: 'Standard', Old_spacer: 'FDM printed' }, [one('Joint_r15', moved(10, 20, 30)), one('Screw', moved(1, 2, 3)), one('Screw', moved(4, 5, 6), 2), one('Old_spacer')], { status: 'released' }), before = structuredClone(base);
  const front = recipeOf('Front_left/Printed_9mm', { Mount: 'FDM printed', Screw: 'Standard' }, [one('Mount'), one('Screw', moved(0, 0, 10))], { status: 'released' });
  const plain: RecipeVersionOverlay = { version: '1.5-public', channel: 'public', extends: null, partSwaps: [], recipeOverrides: {} };
  const dev: RecipeVersionOverlay = {
    version: '1.6-dev', channel: 'dev', extends: '1.5-public', partSwaps: [{ matchRecipes: ['XY_*/Printed_*', 'XY_?/Sheet_*', '[!F]*/Special_*'], replacePart: 'Joint_r15', withPart: 'Joint_r16', file: 'CAD/Parts/FDM printed/Joint_r16.step', transform: moved(0, 0, 1.5), renameInstance: true, status: 'in-dev' }],
    recipeOverrides: { 'XY_left/Printed_9mm': { removeParts: ['Old_spacer'], addInstances: [one('Washer')], files: { Washer: 'CAD/Parts/Standard/Washer.step' }, notes: 'Double washers.' } },
  };
  const facts = ({ version, channel, status, resolvedFromVersions, parts, notes }: CadRecipe) => ({ version, channel, status, resolvedFromVersions, parts, notes });
  assert.deepEqual(facts(applyRecipeOverlay(base, [plain])), { version: '1.5-public', channel: 'public', status: 'released', resolvedFromVersions: ['1.5-public'], parts: { Screw: 2, Old_spacer: 1, Joint_r15: 1 }, notes: undefined });
  const made = applyRecipeOverlay(base, [plain, dev]);
  assert.deepEqual(facts(made), { version: '1.6-dev', channel: 'dev', status: 'in-dev', resolvedFromVersions: ['1.5-public', '1.6-dev'], parts: { Washer: 1, Screw: 2, Joint_r16: 1 }, notes: 'Double washers.' });
  assert.deepEqual(Object.keys(made.files), ['Joint_r16', 'Screw', 'Washer']);
  assert.deepEqual(made.files, recipeOf('', { Joint_r16: 'FDM printed', Screw: 'Standard', Washer: 'Standard' }, []).files, 'with the files of what it has now');
  assert.deepEqual(made.instances.find(({ part }) => part === 'Joint_r16'), one('Joint_r16', moved(10, 20, 31.5)));
  assert.deepEqual(base, before, 'the recipe itself stays as it was read');
  const other = applyRecipeOverlay(front, [plain, dev]);
  assert.deepEqual([other.status, other.files, other.instances], ['released', front.files, front.instances]);
  const replaced = applyRecipeOverlay(front, [{ version: '1.7', recipeOverrides: { 'Front_left/Printed_9mm': { replaceInstances: [one('New')], files: { New: 'CAD/Parts/FDM printed/New.step', Unused: 'CAD/Parts/Standard/Unused.step' }, status: 'experimental' } } }]);
  assert.deepEqual([replaced.status, replaced.parts, replaced.files], ['experimental', { New: 1 }, { New: 'CAD/Parts/FDM printed/New.step' }]);
});

const reads = (docs: Record<string, unknown>, asked: string[] = []) => (url: string): Promise<unknown> => { asked.push(url); return url in docs ? Promise.resolve(docs[url]) : Promise.reject(new Error('HTTP 404 ' + url)); };
const context = (more: Partial<StepAdapterContext>): StepAdapterContext => ({ project: 'addon', base: 'p/addon/', label: 'Addon', config: { size: '1' }, build: { config: { size: '1' }, rows: ['row-a'] }, hidden: { hidden: new Set(), outOfBuild: new Set() }, matrix: null, parts: [], smartObjects: null, sourceUrl, nameOf: comp => comp, fetchJson: reads({}), ...more });

test('a version builds on the one it extends, and a chain that ends nowhere or runs in a circle is refused', async () => {
  const link = MOTION + 'CAD/Recipes/X_endstop/X_endstop.json', unused = MOTION + 'CAD/Recipes/Rear/Unused.json', swap = (from: string, to: string) => ({ matchRecipes: 'X_endstop/*', replacePart: from, withPart: to, file: `CAD/Parts/FDM printed/${to}.step`, renameInstance: true });
  const v15: RecipeVersionOverlay = { version: '1.5', extends: null, partSwaps: [swap('Body', 'Body_r15')] }, v16: RecipeVersionOverlay = { version: '1.6', extends: '1.5', partSwaps: [swap('Body_r15', 'Body_r16')] };
  const docs = { [readFrom(link)]: recipeOf('X_endstop/X_endstop', { Body: 'FDM printed' }, [one('Body')]), ...Object.fromEntries(Object.entries({ '1.5': v15, '1.6': v16, a: { version: 'a', extends: 'b' }, b: { version: 'b', extends: 'a' }, child: { version: 'child', extends: 'nobody' } }).map(([version, doc]) => [readFrom(recipeVersionLink(link, version)), doc])) };
  const matrix = { axes: [{ id: 'size', values: [{ code: '1', default: true }] }], rows: [['row-a', link], ['row-b', unused]].map(([id, url]) => ({ id, section: 'Main', kind: 'subassembly', occurrences: ['occ-' + id], files: [{ url }] })) } as unknown as MatrixDocument;
  for (const version of [{ recipeVersion: '1.6' }, { recipeOverlays: [v15, v16] }]) {
    const { missing, input } = await stationFilesAdapter.manifest(context({ matrix, fetchJson: reads(docs), ...version }));
    assert.deepEqual([missing, input.sources.map(({ url, partName }) => [url, partName])], [[], [[readFrom(recipePartLink(link, 'CAD/Parts/FDM printed/Body_r16.step')), 'Body r16']]]);
  }
  const asked: string[] = [], fetched = await fetchRowRecipes({ matrix, sourceUrl, fetchJson: reads(docs, asked) }, { config: {}, rows: ['row-a'] }, [v15]);
  assert.deepEqual([asked, [...fetched].map(([url, { parts }]) => [url, parts])], [[readFrom(link)], [[link, { Body_r15: 1 }]]], 'only the recipes of the build are read');
  for (const [recipeVersion, why] of [['9.9', /could not be loaded/], ['a', /cycle/i], ['child', /nobody/]] as const) await assert.rejects(fetchRowRecipes({ matrix, sourceUrl, fetchJson: reads(docs), recipeVersion }, { config: { size: '1' }, rows: ['row-a'] }), why);
});

test('the version of the project counts, and only a page on this computer can ask for another', () => {
  setMatrix('MAT', { axes: [], rows: [{ id: 'a', files: [{ url: MOTION + 'CAD/Recipes/a.json' }] }] } as unknown as MatrixDocument);
  setProject('DS', datasetRow({ id: 'addon', base: 'p/addon/', stepAdapter: 'station-files', recipeVersion: '1.5' }));
  setProject('projKey', 'addon');
  const version = (host: string, query = '') => { page(host, query); return captureStepAssemblyContext()?.recipeVersion; }, other = `&${LOCAL_RECIPE_VERSION_PARAM}=1.6-dev`;
  assert.deepEqual([version('example.test'), version('localhost', other), version('example.test', other)], ['1.5', '1.6-dev', '1.5']);
});

test('a station made from a recipe is the station its one file gives, in every build', async () => {
  const variants = { '1-P': 'panel_mount', '1-E': 'extrusion_mount', '5-FI': 'fixed_mount' }, [sizes, mounts] = [['1', '5'], ['P', 'E', 'FI']];
  const matrixWith = (folder: string, ext: string) => ({
    schema: 2, axes: [['size', sizes], ['mount', mounts]].map(([id, codes]) => ({ id, label: id, values: (codes as string[]).map((code, i) => ({ code, label: code, ...(!i && { default: true }) })) })),
    rows: [{ id: 'around', name: 'around', section: 'Ducts', cells: {}, occurrences: ['occ-frame'], background: ['occ-frame'] }, ...Object.entries(variants).map(([code, variant]) => { const [size, mount] = code.split('-'); return { id: variant, name: variant, section: 'Ducts', occurrences: ['occ-' + variant], files: [{ url: `${ADDON}${folder}/${variant}.${ext}` }], cells: { size: Object.fromEntries(sizes.map(own => [own, own === size ? 'need' : 'out'])), mount: Object.fromEntries(mounts.map(own => [own, own === mount ? 'need' : 'out'])) } }; })],
  }) as unknown as MatrixDocument;
  const [byFile, byRecipe] = [matrixWith('CAD', 'step'), matrixWith('CAD/Recipes', 'json')], guide = listGuide();
  const parts: ManifestPart[] = [...Object.values(variants), 'frame'].map(name => ({ occId: 'occ-' + name, comp: name, path: name + ':1', m: [...IDENTITY] }));
  setMatrix('MAT', byFile);
  setProject('DS', datasetRow({ id: 'duct-pack', base: 'p/duct-pack/' }));
  setProject('projKey', 'duct-pack');
  setModel('registry', new Map());
  const seats = { duct: moved(12.5, -8.25, 44), screws: [moved(0, 10, 5), moved(0, -10, 5)] };
  for (const [code, variant] of Object.entries(variants)) {
    const [size = '', mount = ''] = code.split('-'), config = { size, mount }, build = currentBuild(config), hidden = hiddenParts(build, { ...guideOf(build), guide }, parts), link = `${ADDON}CAD/Recipes/${variant}.json`, ask = { config, hidden, parts, guide, sourceUrl, name: 'Duct Pack' };
    const recipe = recipeOf(variant, { [variant]: 'Metal printed', Screw: 'Standard' }, [one(variant, seats.duct), ...seats.screws.map((m, i) => ({ ...one('Screw', m, i + 1), group: 'Hardware' }))]);
    const made = stationFilesStepManifest({ ...ask, matrix: byRecipe, recipes: new Map([[link, recipe]]) }), plain = stationFilesStepManifest({ ...ask, matrix: byFile });
    assert.deepEqual([made.missing, made.hidden, made.input.parts, made.size], [plain.missing, plain.hidden, [], null], code);
    const folder = SOURCE_MIRROR + 'ExampleOrg/Addons/main/Duct_Pack/CAD/Parts/', own = ['CAD', variant.replace(/_/g, ' ')];
    assert.deepEqual(made.input.sources.map(({ label, url, folder: shelf, group, seats: at }) => ({ label, url, shelf, group, at })), [{ label: variant, url: `${folder}Metal%20printed/${variant}.step`, shelf: 'CAD', group: own, at: [seats.duct] }, { label: 'Screw', url: folder + 'Standard/Screw.step', shelf: 'CAD', group: [...own, 'Hardware'], at: seats.screws }], code);
    const asked: string[] = [], adapted = await stationFilesAdapter.manifest(context({ config, build: null, hidden, parts, guide, matrix: byRecipe, label: 'Duct Pack', fetchJson: reads({ [readFrom(link)]: recipe }, asked) }));
    assert.deepEqual([asked, adapted.missing, adapted.hidden, adapted.input.sources], [[readFrom(link)], [], plain.hidden, made.input.sources], code);
    assert.ok(hidden.hidden.size > 0);
    assert.deepEqual(stationFilesStepManifest({ ...ask, matrix: byRecipe, recipes: new Map() }).missing, [{ what: own[1], file: own[1], reason: 'its recipe could not be read' }]);
  }
});

test('a row that repeats another one elsewhere places its file a second time, and any other row of the file does not', () => {
  const file = ADDON + 'CAD/duct.step', halfTurn = [-1, 0, 0, 32, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], turned = ([x, y, z]: readonly [number, number, number]) => [-1, 0, 0, 32 - x, 0, -1, 0, -y, 0, 0, 1, z, 0, 0, 0, 1];
  const places = { duct: [1, 2, 3], screwA: [4, 5, 6], screwB: [4, -5, 6] } as const, comp = (name: string) => name.startsWith('screw') ? 'Screw' : 'Duct';
  const first = Object.entries(places).map(([name, [x, y, z]]) => ({ occId: name, comp: comp(name), path: name, m: moved(x, y, z) })), second = Object.entries(places).map(([name, at]) => ({ occId: name + '-2', comp: comp(name), path: name + '-2', m: turned(at) })).reverse();
  const plate = { occId: 'plate', comp: 'Plate', path: 'plate', m: moved(0, 0, 0) }, loose = second.map((part, i) => i ? part : { ...part, occId: 'loose', m: moved(9, 9, 9) }), parts: ManifestPart[] = [...first, ...second, plate, ...loose.slice(0, 1)], ids = (list: readonly ManifestPart[]) => list.map(({ occId }) => occId);
  const sourcesOf = (rows: Record<string, readonly ManifestPart[]>) => stationFilesStepManifest({
    config: {}, build: { config: {}, rows: Object.keys(rows) }, hidden: { hidden: new Set(), outOfBuild: new Set() }, parts, guide: listGuide(), sourceUrl, name: 'Duct Pack',
    matrix: { schema: 2, axes: [], rows: Object.entries(rows).map(([id, list]) => ({ id, name: id, kind: 'subassembly', section: 'Ducts', occurrences: ids(list), files: [{ url: file }] })) } as unknown as MatrixDocument,
  }).input.sources.map(({ url, seats, seatIds }) => ({ url, seats, seatIds }));
  const url = readFrom(file), mm = halfTurn.map((v, i) => i === 3 ? v * 10 : v);
  assert.deepEqual(sourcesOf({ one: first, two: second }), [{ url, seats: [[...IDENTITY], mm], seatIds: [ids(first), ids(second)] }], 'a copy');
  assert.deepEqual(sourcesOf({ one: first, plate: [plate], two: second }), [{ url, seats: [[...IDENTITY], mm], seatIds: [[...ids(first), 'plate'], ids(second)] }], 'a copy beside other parts of the file');
  for (const [what, rows] of [['other parts', { one: first, plate: [plate] }], ['the same place', { one: first, two: [...first] }], ['one screw elsewhere', { one: first, two: loose }]] as const) assert.deepEqual(sourcesOf(rows).map(({ seats }) => seats), [[[...IDENTITY]]], what);
  // Two screws opposite each other also fit on themselves after half a turn, and a mirrored part is no copy.
  const screw = (occId: string, x: number, y: number, side: 1 | -1) => ({ occId, comp: 'Screw', path: occId, m: [side, 0, 0, x, 0, side, 0, y, 0, 0, 1, 0, 0, 0, 0, 1] });
  const pair = [screw('up', 0, 1, 1), screw('down', 0, -1, -1)], shifted = [screw('down-2', 32, -1, -1), screw('up-2', 32, 1, 1)], mirrored = [{ ...plate, occId: 'mirrored', m: [-1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }];
  parts.push(...pair, ...shifted, ...mirrored);
  const seatsOf = (rows: Record<string, readonly ManifestPart[]>) => sourcesOf(rows).map(({ seats }) => seats);
  assert.deepEqual(seatsOf({ one: pair, two: [...pair].reverse() }), [[[...IDENTITY]]], 'the same screws in another order');
  assert.deepEqual(seatsOf({ one: pair, two: shifted }), [[[...IDENTITY], [1, 0, 0, 320, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]]], 'shifted screws in another order');
  assert.deepEqual(seatsOf({ one: [plate], two: mirrored }), [[[...IDENTITY]]], 'a mirrored part');
  assert.deepEqual(seatsOf({ one: first, two: [...second, { ...plate, occId: 'unknown' }] }), [[[...IDENTITY]]], 'a part the model does not have');
  const turnedPair = [screw('up-3', 32, -1, -1), screw('down-3', 32, 1, 1)];
  parts.push(...turnedPair);
  assert.deepEqual(seatsOf({ one: first, pair, two: second, turnedPair }), [[[...IDENTITY], mm]], 'symmetric screws in a row of their own follow the seat the file has');
});
