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
    const calls: string[] = [], guide = deferred();
    const prepare = runInNewContext('(' + shipped('prepareReaderView') + ')', {
      ...owners,
      SEQUENCE_STATE: { SEQ: null }, PROJECT_STATE: { DS: { empty: false } },
      introduction: { ready: () => true, load: () => Promise.resolve() },
      ensureBuilderGuide: () => guide.promise,
      histReplace: () => { calls.push('address'); },
      readerSurfaces: { curView: () => 'builder' }, curDepth: () => 0,
      showError: () => { calls.push('error'); },
    }) as (view: string, resume: () => void) => boolean;
    assert.equal(prepare('builder', () => { calls.push('resume'); }), true, 'the guide is not in yet, so the view waits');
    if (navigate) supersedeRoute();   // the reader went somewhere else while the guide loaded
    if (fails) guide.reject(new Error('guide unavailable')); else guide.resolve();
    await settle();
    const expected = navigate ? [] : fails ? ['address', 'error'] : ['resume'];
    assert.deepEqual(calls, expected, (navigate ? 'a superseded' : 'a current') + ' view ' + (fails ? 'failure' : 'resume'));
  }
});

test('enterConfig enters Configure after the matrix wait only while nobody navigated since', async () => {
  for (const navigate of [false, true]) {
    surfaces();
    const calls: string[] = [], matrix = deferred();
    setPlayer('unloadHeld', true); setPlayer('unison', 1);
    const noop = (name: string) => () => { calls.push(name); };
    const enter = runInNewContext('(' + shipped('enterConfig') + ')', {
      ...owners, MATRIX_STATE: { MAT: null },
      loadMatrix: () => matrix.promise, showError: noop('error'),
      stopPlay: noop('stop'), configCodeNow: () => 'CODE', forgetCfgIntent: noop('forget'), enterSurface: noop('enter:config'), configModeKey: null,
      setProjectJourney: noop('journey'), projectSurfacePhase: () => 'Configure', buildCfgBar: noop('bar'), applyCfgPreview: noop('preview'),
      configureShowcase: { enter: noop('showcase') }, performance, syncConfigureShowcaseButton: noop('button'), $: () => null, setDocTitle: noop('title'),
    }) as () => void;
    enter();
    if (navigate) supersedeRoute();
    matrix.resolve({});
    await settle();
    assert.equal(SURFACES_STATE.configOn, !navigate, navigate ? 'a superseded entry sets no flag' : 'a current entry opens Configure');
    assert.equal(calls.includes('enter:config'), !navigate);
    assert.equal(PLAYER_STATE.unloadHeld, navigate, 'nothing of the entry runs once it is superseded');
  }
});

test('finishConfig applies the exit after each wait only while nobody navigated since', async () => {
  for (const at of ['none', 'confirm', 'guide', 'guide-failure'] as const) {
    surfaces(); setSurfaces('configOn', true); setSurfaces('builderOn', false);
    const calls: string[] = [], confirm = deferred(), guide = deferred();
    const finish = runInNewContext('(' + shipped('finishConfig') + ')', {
      ...owners, Error, holdForUnreadSize: () => false,
      confirmConfigSwitch: () => confirm.promise, configCodeNow: () => 'CODE',
      ensureBuilderGuide: () => { calls.push('guide'); return guide.promise; },
      applyConfigExit: (action: string) => { calls.push('apply:' + action); },
      showError: () => { calls.push('error'); },
    }) as () => Promise<void>;
    const done = finish();
    if (at === 'confirm') supersedeRoute();
    confirm.resolve('apply');
    await settle();
    if (at === 'guide' || at === 'guide-failure') supersedeRoute();
    if (at === 'guide-failure') guide.reject(new Error('guide unavailable')); else guide.resolve();
    await done;
    const expected = { none: ['guide', 'apply:apply'], confirm: [], guide: ['guide'], 'guide-failure': ['guide'] }[at];
    assert.deepEqual(calls, expected, 'navigated during: ' + at);
  }
});
