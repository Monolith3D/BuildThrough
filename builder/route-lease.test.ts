// The Builder's deferred surface entries hold the route lease (Phase 10, route/surfaces): each one
// supersedes the route when it starts and, after its wait, changes nothing unless it still owns the
// route. The shipped functions run with their I/O boundaries controlled, like builder/initial-route.test.ts
// (importing app.js itself would also start WebGL and the live dataset loader). The route owner is the
// real core/state-surfaces.js, so a navigation here is the real supersedeRoute().
// Run: node --test builder/route-lease.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { SURFACES_STATE, routeLease, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { CONFIGURATION_STATE, setConfiguration } from '../core/state-configuration.js';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';

const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('app.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
function shipped(name: string): string {
  const declaration = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration, 'the Builder entry owns ' + name);
  return declaration.getText(parsed);
}
interface Deferred { promise: Promise<unknown>; resolve: (value?: unknown) => void; reject: (reason?: unknown) => void }
function deferred(): Deferred {
  let resolve: Deferred['resolve'] = () => {}, reject: Deferred['reject'] = () => {};
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const owners = { SURFACES_STATE, setSurfaces, supersedeRoute, routeLease, CONFIGURATION_STATE, setConfiguration, PLAYER_STATE, setPlayer };

function surfaces(): void {
  setSurfaces('_navTok', 0); setSurfaces('_vnav', false);
  setSurfaces('configOn', false); setSurfaces('builderOn', true); setSurfaces('delivOn', false); setSurfaces('guideOn', false);
}

test('prepareReaderView resumes the view only while nobody navigated since', async () => {
  for (const navigate of [false, true]) for (const fails of [false, true]) {
    surfaces();
    const calls: string[] = [], introduction = deferred();
    const prepare = runInNewContext('(' + shipped('prepareReaderView') + ')', {
      ...owners,
      introduction: { ready: () => false, load: () => introduction.promise }, whenDrawable: (run: () => void) => { run(); return true; },
      histReplace: () => { calls.push('address'); },
      readerSurfaces: { curView: () => 'builder' }, curDepth: () => 0,
      showError: () => { calls.push('error'); },
    }) as (view: string, resume: () => void) => boolean;
    assert.equal(prepare('intro', () => { calls.push('resume'); }), true, 'the introduction is not in yet, so the view waits');
    if (navigate) supersedeRoute();   // the reader went somewhere else while it loaded
    if (fails) introduction.reject(new Error('introduction unavailable')); else introduction.resolve();
    await settle();
    const expected = navigate ? [] : fails ? ['address', 'error'] : ['resume'];
    assert.deepEqual(calls, expected, (navigate ? 'a superseded' : 'a current') + ' view ' + (fails ? 'failure' : 'resume'));
  }
});

test('enterConfig enters Configure after the matrix wait only while nobody navigated since', async () => {
  for (const navigate of [false, true]) {
    surfaces();
    const calls: string[] = [], matrix = deferred();
    setPlayer('unison', 1);
    const noop = (name: string) => () => { calls.push(name); };
    const enter = runInNewContext('(' + shipped('enterConfig') + ')', {
      ...owners, MATRIX_STATE: { MAT: null },
      loadMatrix: () => matrix.promise, showError: noop('error'),
      stopPlay: noop('stop'), configCodeNow: () => 'CODE', forgetCfgIntent: noop('forget'), enterSurface: noop('enter:config'), configModeKey: null,
      buildCfgBar: noop('bar'), applyCfgPreview: noop('preview'),
      configureShowcase: { enter: noop('showcase') }, performance, syncConfigureShowcaseButton: noop('button'), $: () => null, setDocTitle: noop('title'),
    }) as () => void;
    enter();
    if (navigate) supersedeRoute();
    matrix.resolve({});
    await settle();
    assert.equal(SURFACES_STATE.configOn, !navigate, navigate ? 'a superseded entry sets no flag' : 'a current entry opens Configure');
    assert.deepEqual(calls, navigate ? [] : ['stop', 'forget', 'enter:config', 'bar', 'preview', 'showcase', 'button', 'title'], navigate ? 'a superseded entry does nothing' : 'a current entry runs to its end without an error');
  }
});

test('finishConfig applies the exit after the question only while nobody navigated since', async () => {
  for (const navigate of [false, true]) {
    surfaces(); setSurfaces('configOn', true); setSurfaces('builderOn', false);
    const calls: string[] = [], confirm = deferred();
    const finish = runInNewContext('(' + shipped('finishConfig') + ')', {
      ...owners, Error, holdForUnreadSize: () => false,
      confirmConfigSwitch: () => confirm.promise, configCodeNow: () => 'CODE',
      applyConfigExit: (action: string) => { calls.push('apply:' + action); },
      showError: () => { calls.push('error'); },
    }) as () => Promise<void>;
    const done = finish();
    if (navigate) supersedeRoute();
    confirm.resolve('apply');
    await done;
    assert.deepEqual(calls, navigate ? [] : ['apply:apply']);
  }
});

test('a choice whose files do not come puts the shown build back, and leaving Configure waits for nothing', () => {
  const calls: string[] = [], state = { code: 'A' };
  let run = () => {}, undo = () => {}, wanted = '';
  const context = {
    ...owners, MATRIX_STATE: { MAT: {} }, waitingFit: null, shownCode: 'A', clearFaceHighlights: () => {}, loadLikely: () => {}, drawCfgPreview: () => { calls.push('draw ' + state.code); },
    configCodeNow: () => state.code, applyCfgCode: (code: string) => { state.code = code; }, buildCfgBar: () => { calls.push('bar ' + state.code); },
    drawn: (done: () => void, use: string, failed: () => void) => { run = done; undo = failed; wanted = use; }, progressForCode: () => true, otherBuildsProgress: () => [],
    thumbsDrawable: () => { calls.push('bring files'); }, switchProgressToCurrentBuild: () => { calls.push('clear progress'); },
    stopWaiting: () => { calls.push('stop'); }, applyMatrixBuild: () => { calls.push('build ' + state.code); }, setBuild: () => { calls.push('no build'); }, exitConfig: () => { calls.push('exit'); },
  };
  const { preview, leave, finish } = runInNewContext(['backToShownBuild', 'applyCfgPreview', 'discardConfigChanges', 'settleConfigBuild', 'abandonConfig', 'applyConfigExit'].map(shipped).join('\n') + '\n({ preview: applyCfgPreview, leave: abandonConfig, finish: applyConfigExit })', context) as Record<'preview' | 'leave', () => void> & { finish: (act: string) => void };
  surfaces(); setSurfaces('configOn', true); setConfiguration('_cfgEntryCode', 'A'); setConfiguration('_cfgEntryConfigured', true);
  preview(); run();
  state.code = 'B'; preview(); undo();
  assert.deepEqual(calls.splice(0), ['draw A', 'bar A']);
  state.code = 'B'; preview(); leave();
  assert.deepEqual(calls.splice(0), ['stop', 'build A', 'bring files', 'exit'], 'the files of the build it goes back to come as well');
  state.code = 'B'; preview(); finish('switch');
  assert.deepEqual([wanted, ...calls], ['guide'], 'the progress of the other build stays until this one is here');
  undo();
  assert.deepEqual(calls.splice(0), ['bar A']);
  state.code = 'B'; preview(); finish('switch'); run();
  assert.deepEqual(calls, ['build B', 'clear progress', 'exit']);
});

test('no stage picture is drawn before the shapes of the build are here, and then the stages come again', () => {
  const calls: string[] = [], state = { here: false, shown: true, build: 'A' };
  let arrive = (): void => {}, fail = (): void => {};
  const thumbs = runInNewContext('(' + shipped('tileThumbs') + ')', {
    thumbsDrawable: (redraw: () => void, failed: () => void) => { arrive = redraw; fail = failed; return state.here; }, stageJobs: () => [{ g: 'a' }, { g: 'b' }], tilesShown: () => state.shown, loadLikely: () => {},
    coverLease: () => { const build = state.build; return () => state.build === build; },
    ensureConsumerBuildThumbs: () => { calls.push('pictures'); return { a: 'a.jpg' }; }, readerSurfaces: { buildBuildTiles: () => { calls.push('stages'); } },
  }) as (onCover: (stage?: string, cover?: string) => void) => Record<string, string>;
  assert.deepEqual([Object.keys(thumbs((stage, cover) => { calls.push(`${String(stage)}:${String(cover)}`); })), calls], [[], []]);
  state.build = 'B'; fail();
  assert.deepEqual(calls, [], 'files of the build before do not end the wait of this one');
  state.build = 'A'; fail();
  assert.deepEqual(calls.splice(0), ['a:', 'b:'], 'without them no stage waits for a picture');
  arrive();
  assert.deepEqual(calls.splice(0), ['stages']);
  state.shown = false; arrive();
  assert.deepEqual(calls, [], 'nothing changes under another page');
  state.here = true;
  assert.deepEqual([thumbs(() => {}), calls], [{ a: 'a.jpg' }, ['pictures']]);
});

test('a step back in the browser ends the wait for the page that was asked for', () => {
  const heard = new Map<string, (event: object) => void>(), calls: string[] = [], address = { hash: '#sample' };
  const say = (call: string) => () => { calls.push(call); };
  const quiet: object = new Proxy(() => quiet, { get: (_, name) => name === Symbol.toPrimitive ? () => '' : quiet });
  const known: Record<string, unknown> = {
    ...owners, location: address, window: { addEventListener: (name: string, run: (event: object) => void) => { heard.set(name, run); } }, ST: { _builderCommandsReady: true }, $: () => null,
    readBuilderRoute: () => ({ view: 'builder', project: '', code: '' }), stopWaiting: say('stop'), dismissDialogs: say('dialogs'), hasProjectConfig: () => false,
    readerSurfaces: { redrawProject: say('project page'), applyView: say('view'), curView: () => 'builder', hasProjectConfig: () => false },
  };
  const scope = new Proxy(known, { has: (_, name) => typeof name === 'string' && !(name in globalThis && !(name in known)), get: (own, name) => typeof name === 'string' && name in own ? own[name] : name === Symbol.unscopables ? undefined : quiet });
  surfaces(); setConfiguration('configured', false);
  (runInNewContext('(function (scope) { with (scope) { (' + shipped('wireControls') + ')(); } })') as (scope: object) => void)(scope);
  for (const [name, hash, state, page] of [['an address', '#sample', null, 'project page'], ['a step', '', { v: 'builder' }, 'view'], ['a bare address', '', null, 'project page']] as const) {
    const asked = routeLease();
    address.hash = hash;
    heard.get('popstate')?.({ state });
    assert.equal(asked.current(), false, name + ' leaves the page that was on its way');
    assert.deepEqual(calls.splice(0), ['dialogs', 'stop', page]);
  }
  setSurfaces('configOn', true); setSurfaces('builderOn', false);
  heard.get('popstate')?.({ state: { v: 'builder' } });
  assert.deepEqual(calls, ['dialogs', 'view'], 'Configure ends its own wait when it is left');
});
