// The parts list and the checks of a project: who asks for them, when they are asked again, and which answer counts.
// And a page that has to wait before it can open: it leaves what is on the screen alone until then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { must } from '../core/checked.js';
import { BUILDER_DOCS_STATE, setBuilderDocs } from '../core/state-builder-docs.js';
import { datasetRow } from '../core/state-doubles.support.ts';
import { setMatrix } from '../core/state-matrix.js';
import { setProject } from '../core/state-project.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';

const classes = new Set<string>();
Object.assign(globalThis, { location: { search: '', pathname: '/builder.html' }, localStorage: { getItem: () => null, setItem() { /* nothing is kept */ } },
  document: { documentElement: { dataset: {} }, body: { classList: { contains: (name: string) => classes.has(name) }, addEventListener() { /* no clicks here */ } }, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() { /* no clicks here */ } } });
const { createReaderSurfaces } = await import('./reader-surfaces.js');

const { loadDeliverables } = createReaderSurfaces({ $: () => null, enterSurface() { /* no page */ }, exitSurface() { /* no page */ }, historyEnabled: false });
interface Ask { url: string; cache?: string; answer(value: unknown, status?: number): void }
let asked: Ask[] = [];
globalThis.fetch = ((url: string, { cache }: { cache?: string }) => new Promise(resolve => {
  asked.push({ url, ...(cache && { cache }), answer(value, status = 200) { resolve({ ok: status === 200, status, json: () => Promise.resolve(value) }); } });
})) as unknown as typeof fetch;
/** Everything that is already answered has run. */
const settle = () => new Promise<void>(resolve => { setImmediate(resolve); });
const open = (name: string) => { asked = []; setBuilderDocs('_deliv', null); setBuilderDocs('_delivFailures', {}); setProject('DS', datasetRow({ seq: name, derivedPaths: { bom: name + '/bom.json', preflight: name + '/preflight.json' } })); };
const last = (file: string) => must([...asked].reverse().find(({ url }) => url.split('?')[0]?.endsWith(file)), 'the read of ' + file);
const parts = (name: string) => [{ name, quantity: 1 }], checks = (title: string) => ({ build: { preflight: [{ title }] } });
/** What is held now: the first part, the first check, and whether something is missing. */
function held() {
  const { bom, preflight, sourceFailed } = must(BUILDER_DOCS_STATE._deliv, 'the loaded lists');
  return [Array.isArray(bom) ? bom[0]?.name : bom, preflight?.build?.preflight?.[0]?.title, sourceFailed];
}
const failure = () => BUILDER_DOCS_STATE._deliv?.failures?.bom?.message;
async function load(name: string): Promise<void> {
  open(name);
  const loading = loadDeliverables();
  last('bom.json').answer(parts(name)); last('preflight.json').answer(checks(name));
  await loading;
}

test('everyone who asks at once shares one read of each file, and later nobody reads again', async () => {
  open('one');
  const loading = [loadDeliverables(), loadDeliverables(), loadDeliverables()];
  assert.deepEqual(asked.map(({ url, cache }) => [url, cache]), [['one/bom.json', 'no-store'], ['one/preflight.json', 'no-store']]);
  last('bom.json').answer(parts('first')); last('preflight.json').answer(checks('sound'));
  const [first, ...others] = await Promise.all(loading);
  assert.ok(others.every(one => one === first) && first === await loadDeliverables());
  assert.deepEqual([held(), asked.length], [['first', 'sound', false], 2]);
});
test('trying again reads one file, waits its turn, and leaves the other as it is', async () => {
  await load('one');
  const again = loadDeliverables({ force: true, kind: 'bom' }), after = loadDeliverables({ force: true, kind: 'preflight' });
  assert.equal(asked.length, 3);
  last('bom.json').answer(parts('new'));
  await again; await settle();
  assert.equal(asked.length, 4);
  last('preflight.json').answer(checks('new checks'));
  await after;
  assert.deepEqual(held(), ['new', 'new checks', false]);
  const wrong = loadDeliverables({ force: true, kind: 'bom' });
  last('bom.json').answer({ wrong: true });
  await wrong;
  assert.ok(must(BUILDER_DOCS_STATE._deliv, 'the lists').sourceFailed && failure());
  const mended = loadDeliverables({ force: true, kind: 'bom' });
  last('bom.json').answer(parts('mended'));
  await mended;
  assert.deepEqual(held(), ['mended', 'new checks', false]);
});
test('an answer for the project from before changes nothing', async () => {
  open('one');
  const old = loadDeliverables(), late = [last('bom.json'), last('preflight.json')];
  await load('two');
  late[0]?.answer({}, 500); late[1]?.answer({});
  assert.equal(await old, null);
  assert.deepEqual([held(), BUILDER_DOCS_STATE._delivFailures], [['two', 'two', false], {}]);
});
test('a published site keeps its files, and trying again does not take the kept one', async () => {
  document.documentElement.dataset.builderBundle = 'c'.repeat(64);
  await load('site');
  const [bom] = asked, address = 'site/bom.json?v=' + 'c'.repeat(64);
  assert.deepEqual([bom?.url, asked.map(({ cache }) => cache)], [address, ['default', 'default']]);
  const again = loadDeliverables({ force: true, kind: 'bom' });
  assert.deepEqual([last('bom.json').url, last('bom.json').cache], [address, 'no-store']);
  last('bom.json').answer(parts('fresh'));
  await again;
  assert.equal(held()[0], 'fresh');
  delete document.documentElement.dataset.builderBundle;
});
test('a file that never arrives is given up after 30 seconds, and what comes later is not used', { timeout: 5000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  open('slow');
  let loaded = false, arrive = (_: unknown): void => undefined;
  const loading = loadDeliverables().then(() => { loaded = true; });
  last('preflight.json').answer({}); last('bom.json').answer(new Promise(resolve => { arrive = resolve; }));
  await settle(); t.mock.timers.tick(29_999); await settle();
  assert.equal(loaded, false);
  t.mock.timers.tick(1);
  await loading;
  assert.match(String(failure()), /timed out/);
  const again = loadDeliverables({ force: true, kind: 'bom' });
  last('bom.json').answer(parts('second try'));
  await again;
  arrive(parts('late')); await settle();
  assert.deepEqual([held()[0], held()[2]], ['second try', false]);
});

const INTRO = { version: 4, groups: { rails: ['Rails'] }, pages: [{ title: 'Start', body: 'Body' }, { title: 'Rails', body: 'Body', reveal: 'rails' }] } as unknown as Parameters<typeof setBuilderDocs<'INTRO'>>[1];
/** The pages of a project that starts on `from`. `log` says what was entered and left. */
function pages(from: 'config' | 'builder', options: Partial<Parameters<typeof createReaderSurfaces>[0]> = {}) {
  const log: string[] = [];
  classes.clear(); if (from === 'config') classes.add('config');
  setProject('projKey', 'demo'); setProject('DS', datasetRow({ matrix: 'matrix.json' })); setBuilderDocs('INTRO', INTRO);
  setSurfaces('configOn', from === 'config'); setSurfaces('builderOn', from === 'builder'); setSurfaces('introOn', false); setSurfaces('_navTok', 0);
  const api = createReaderSurfaces({ $: id => id === 'introPanel' ? {} as HTMLElement : null, historyEnabled: false, showError: error => { log.push(String(error)); },
    enterSurface: name => { log.push(name); }, exitSurface: name => { log.push('not ' + name); setSurfaces('builderOn', false); }, enterIntroductionScene: () => { log.push('scene'); return { errors: [] }; },
    exitConfig: () => { log.push('not config'); classes.clear(); setSurfaces('configOn', false); }, ...options });
  return { api, log, on: () => (['configOn', 'builderOn', 'introOn'] as const).filter(name => SURFACES_STATE[name]) };
}
test('a page that cannot open yet leaves Configure as it is, and opens once it can', () => {
  let ready = false, goOn: (() => void) | undefined;
  const wanted: string[] = [], { api, log, on } = pages('config', { prepareView(view, then) { wanted.push(view); if (!ready) goOn ??= then; return !ready; } });
  api.applyView('builder');
  api.applyView('config');
  api.enterIntroduction();
  assert.deepEqual([wanted, log, on()], [['builder', 'config', 'intro'], [], ['configOn']]);
  ready = true;
  must(goOn, 'the way on')();
  assert.deepEqual([log, on()], [['not config', 'builder'], ['builderOn']]);
});
test('an introduction waits for the options, and opens nothing once the reader has gone elsewhere', async () => {
  for (const leaves of [true, false]) {
    setMatrix('MAT', null);
    let arrive = (_: null): void => undefined;
    const { api, log, on } = pages('builder', { loadMatrix: () => new Promise(resolve => { arrive = resolve; }) });
    api.enterIntroduction();
    if (leaves) supersedeRoute();
    assert.deepEqual([log, on()], [[], ['builderOn']]);
    arrive(null); await settle();
    assert.deepEqual([log, on()], leaves ? [[], ['builderOn']] : [['not builder', 'intro', 'scene'], ['introOn']]);
  }
});
