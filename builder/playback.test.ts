// Exercise the existing transport with a clock and browser-boundary doubles. The implementation is
// loaded unchanged, including its rewind and substep roads. No WebGL boot or second player is needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import type { PlayerFields } from '../core/state-player.js';
import { at } from '../core/checked.js';

const compiled = (file: string): string => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, code = compiled('./app-playback.ts');
type PlaybackApi = Pick<typeof import('./app-playback.js'),
  'tickPlay' | 'tickManualJobs' | 'previewNext' | 'previewPrev' | 'playToggle' | 'playAllToggle'>;

type PlayerDouble = Omit<PlayerFields, 'hlUnits'> & { hlUnits: Array<{ keys: string[]; win: [number, number] }> };

function transport(substeps = false, animation = true, takes = 500) {
  let now = 0;
  const cursor = { cur: 0, t: 0 };
  const player = { animOn: animation, substepsOn: substeps, hlUnits: [], manualJobs: [],
    playing: false, paused: false, playAll: false, repeatAll: false, replayPhase: 0,
    playGate: null, replayEndGate: null, pvTrans: null, camTween: null, annoSpan: 1500 } as unknown as PlayerDouble;
  const rows = [{ id: 'batch', ms: 500 }, { id: 'independent', ms: 500 }, { id: 'final-still', ms: 500 }], spans = [1500, 500, 500];
  const units = (): PlayerDouble['hlUnits'] => cursor.cur === 0 ? [0, 1, 2].map(slot => ({ keys: [`part-${slot}`], win: [slot * 500, slot * 500 + takes] })) : [];
  const go = (index: number, t = 0) => { cursor.cur = index; cursor.t = t; player.annoSpan = at(spans, index); player.hlUnits = units(); };
  const exports = {} as PlaybackApi;
  const boundary: Record<string, unknown> = {
    ST: {}, PLAYER_STATE: player, CURSOR_STATE: cursor, SURFACES_STATE: { builderPreview: true },
    MODEL_STATE: { registry: new Map() }, currentPage: () => rows[cursor.cur], spanOf: (page: typeof rows[number]) => spans[rows.indexOf(page)], queuePeers: (_page: unknown, keys: string[]) => keys,
    setPlayer: <K extends keyof PlayerDouble>(key: K, value: PlayerDouble[K]) => player[key] = value,
    $: () => null, setProgress: (t: number) => cursor.t = t, setFrameProgress: (t: number) => cursor.t = t,
    previewStepIndexes: () => [0, 1, 2], displayedStep: (i: number) => i, chainNext: () => null,
    continueChain: () => false, adjacentPreviewStep: (dir: number) => rows[cursor.cur + dir] ? cursor.cur + dir : null,
    atPreviewEnd: () => cursor.cur === rows.length - 1, go,
    transitionIntoStep: (index: number, done: () => void) => { go(index); done(); },
    returnToDefaultThen: (done: () => void) => done(), captureRewind: () => null,
    stepStill: (index: number) => index === 2,
  };
  const idle = () => {};
  vm.runInNewContext(code, { exports, performance: { now: () => now },
    require: () => new Proxy(boundary, { get: (o, key: string) => key in o ? o[key] : idle }),
  }, { filename: 'builder/app-playback.ts' });
  go(0);
  return { cursor, player, go, api: exports, tick(ms: number) { now += ms; exports.tickPlay(); exports.tickManualJobs(); } };
}

test('Next plays the complete 500 ms magazine span and stops before the independent lesson', () => {
  const h = transport();
  h.api.previewNext();
  assert.equal(h.player.playSpan, 1500);
  h.tick(500);
  assert.equal(h.cursor.t, 1 / 3);
  h.tick(1000);
  assert.equal(h.cursor.t, 1);
  assert.equal(h.cursor.cur, 0);
  assert.equal(h.player.playing, false);
  h.api.previewNext();
  assert.equal(h.cursor.cur, 1);
  h.tick(500);
  assert.equal(h.cursor.t, 1);
  assert.equal(h.player.playing, false);
});

test('Previous rewinds once and returns to the preceding completed lesson', () => {
  const h = transport();
  h.go(1, 1);
  h.api.previewPrev();
  assert.equal(h.player.playDir, -1);
  assert.equal(h.player.playSpan, 250);
  h.tick(250);
  assert.equal(h.cursor.cur, 0);
  assert.equal(h.cursor.t, 1);
  assert.equal(h.player.playing, false);
});

test('Replay rewinds the whole batch at 2x then plays forward at the original span', () => {
  const h = transport();
  h.go(0, 1);
  h.api.playToggle();
  assert.equal(h.player.playDir, -1);
  assert.equal(h.player.playSpan, 250, 'one synchronous rewind, half the longest 500 ms unit');
  h.tick(250);
  assert.equal(h.cursor.t, 0);
  assert.equal(h.player.playDir, 1);
  assert.equal(h.player.playSpan, 1500);
  h.tick(1500);
  assert.equal(h.cursor.cur, 0);
  assert.equal(h.cursor.t, 1);
  assert.equal(h.player.playing, false);
});

test('Animation off lands the whole batch with Sub-steps off and individual slots with Sub-steps on', () => {
  for (const substeps of [false, true]) {
    const h = transport(substeps, false);
    for (const t of substeps ? [1 / 3, 2 / 3, 1] : [1]) { h.api.previewNext(); assert.equal(h.cursor.t, t); }
    assert.equal(h.cursor.cur, 0);
    h.api.previewNext();
    assert.equal(h.cursor.cur, 1);
    assert.equal(h.player.playing, false);
  }
});

test('Sub-steps on holds each 500 ms member without leaving its displayed operation', () => {
  const h = transport(true);
  for (const t of [1 / 3, 2 / 3, 1]) {
    h.api.previewNext();
    assert.equal(h.player.manualJobs.length, 1);
    assert.equal(h.cursor.t, t);
    h.tick(500);
    assert.equal(h.player.manualJobs.length, 0);
    assert.equal(h.cursor.cur, 0);
    assert.equal(h.player.playing, false);
  }
});

test('Sub-steps give a piece the time it has in the page', () => {
  for (const takes of [250, 1000]) {
    const h = transport(true, true, takes);
    h.api.previewNext();
    h.tick(takes - 1);
    assert.equal(h.player.manualJobs.length, 1);
    h.tick(1);
    assert.equal(h.player.manualJobs.length, 0);
  }
});

test('Play all crosses independent stops and the final still instruction is complete on arrival', () => {
  const h = transport();
  h.api.playAllToggle();
  h.tick(1500);
  assert.equal(h.cursor.cur, 1);
  assert.equal(h.player.playing, true);
  h.tick(500);
  assert.equal(h.cursor.cur, 2);
  h.tick(500);
  assert.equal(h.cursor.t, 1);
  assert.equal(h.player.playing, false);
  h.go(1, 1);
  h.api.previewNext();
  assert.equal(h.cursor.cur, 2);
  assert.equal(h.cursor.t, 1, 'ordinary Next lands a final still without an empty animation');
  h.api.previewPrev();
  assert.equal(h.cursor.cur, 1);
  assert.equal(h.cursor.t, 1, 'Previous leaves a still in one press');
});

test('a stage that is opened while a page change is under way stops it before anything of the new stage is shown', () => {
  const calls: string[] = [], pages = [{ id: 'one', title: 'One', text: '' }, { id: 'two', title: 'Two', text: '' }], cursor = { cur: 0, t: 1 }, anything = (note: (name: string, first: unknown) => void, own: Record<string, unknown> = {}): object => new Proxy(own, { get: (known, name: string) => name in known ? known[name] : (first: unknown) => { note(name, first); } });
  const boundary = anything((name, first) => { calls.push(name === 'setCursor' ? `${name} ${String(first)}` : name); }, { CURSOR_STATE: cursor, SURFACES_STATE: { builderPreview: true }, PLAYER_STATE: { pvTrans: {}, builderPlaySteps: [], hlUnits: [] }, pages: () => pages, currentPage: () => pages[cursor.cur], $: () => null, readerSurfaces: anything(() => undefined) });
  const exports = {} as Pick<typeof import('./app-stage-nav.js'), 'playGroup'>;
  vm.runInNewContext(compiled('./app-stage-nav.ts'), { exports, require: () => boundary, document: { querySelector: () => null }, HTMLElement: Object, performance, console });
  exports.playGroup('Frame', 1, 1, 1, [1]);
  assert.ok(calls.includes('stopPlay') && calls.indexOf('stopPlay') < calls.indexOf('setCursor cur'), calls.join(' '));
});
