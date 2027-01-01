// A flat step in the player itself: in every build, forwards, backwards, by jump and on replay, the camera on screen is the one of the shown step.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildGuide } from '../../core/guide.ts';
import { groundViews } from '../../core/gizmo-views.ts';
import { must } from '../../server/checked.ts';
import { box, design, guideOf, type Json, modelOf, type Part, place } from './joins_boxes.support.ts';
import { openAt } from './opened_guide.support.ts';
import { playerOver } from './page_player.support.ts';

const view = must(groundViews('BOTTOM')[3], 'a standing view'), flat: Json = { view, reason: 'It shows the gap', projection: 'orthographic', approved: { said: 'Show this one flat', on: '2026-12-31' } };
const parts: Part[] = [box('plate', 'plate'), box('pin', 'pin', 0, 10), box('shim', 'shim', 0, 20), box('lid', 'lid', 0, 30), box('foot', 'foot', 300), box('pad', 'pad', 300, 10),
  ...[0, 1].flatMap(i => [box(`corner${i}`, 'corner', 100 + i * 100), box(`insert${i}`, 'insert', 100 + i * 100, 10)])];
const input = (occ: string, dir: string): Json => ({ part: { occ: [occ] }, how: place(dir, 30) }), bent: Json = { kind: 'path', via: [[60, 0, 60], [0, 0, 60]] };
const joins: Json[] = [
  { id: 'seat', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['pin'] }, how: bent }] },
  { id: 'shim', chapter: 'Bench', base: { result: 'seat' }, inputs: [input('shim', '+z')] },
  { id: 'close', chapter: 'Bench', base: { result: 'shim' }, inputs: [input('lid', '+z')] },
  { id: 'twins', chapter: 'Bench', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: bent }] },
  { id: 'last', chapter: 'Bench', base: { part: { occ: ['foot'] } }, inputs: [input('pad', '+z')] },
];
const configs = ['with', 'without'].map(size => ({ params: { size }, parts: parts.flatMap(({ id }) => size === 'without' && id === 'shim' ? [] : [id]) }));
const seats = Object.fromEntries(parts.map(({ id, at }) => [`occ|${id}`, at]));
/** The guide of every build, its first and its twin step flat or not. */
function builds(approved: boolean): BuildGuide[] {
  const camera = { camera: approved ? flat : { view, reason: 'It shows the gap' } };
  const model = modelOf(design(parts, configs), joins, { seat: { title: 'Seat it', ...camera }, shim: { continues: 'seat' }, close: { continues: 'shim' }, twins: { title: 'Fit the insert', copies: 'Repeat', ...camera }, last: { title: 'Fit the pad' } });
  const { guide } = guideOf(model);
  return ['with', 'without'].map(size => openAt(guide, model, size));
}
const isFlat = (guide: BuildGuide, index: number): boolean => guide.pages[index]?.view()?.projection === 'orthographic';

test('the guide has a flat step of two beats, one that goes on with it in some builds, one in all, and flat copies', () => {
  const pages = builds(true).map(guide => guide.pages.map(page => [page.id, page.follows, isFlat(guide, page.index)]));
  const rest = [['js_close', true, false], ['js_twins', false, true], ['js_twins_b2', true, true], ['js_twins_copies', false, true], ['js_last', false, false]];
  assert.deepEqual(pages, [[['js_seat', false, true], ['js_seat_b2', true, true], ['js_shim', true, false], ...rest], [['js_seat', false, true], ['js_seat_b2', true, true], ...rest]]);
  assert.deepEqual(builds(true).map(guide => guide.pages.filter(page => page.continues).map(({ id }) => id)), [['js_seat_b2', 'js_close', 'js_twins_b2'], ['js_seat_b2', 'js_twins_b2']], 'a page goes on with a camera only when the page before it in this build is seen the same way');
});

for (const animated of [true, false]) test(`the camera is that of the shown step, whichever way the player comes to it, with animation ${animated ? 'on' : 'off'}`, () => {
  for (const guide of builds(true)) {
    const h = playerOver(guide, seats), last = guide.pages.length - 1, seen = new Set<string>();
    const right = (how: string) => (): void => { if (h.moving()) return; seen.add(how + h.page().id); assert.equal(h.camera().flat, isFlat(guide, h.page().index), `${how} ${h.page().id}`); };
    const all = (how: string): void => { assert.deepEqual(guide.pages.filter(({ id }) => !seen.has(how + id)).map(({ id }) => id), [], `${how} passes every page`); };
    h.animate(animated);
    h.player.go(0, 0);
    h.player.playAllToggle();
    h.run(right('play all '));
    all('play all ');
    h.player.go(0, 0);
    for (let n = 0; n <= last * 2; n++) { h.player.previewNext(); h.run(right('next ')); }
    all('next ');
    h.player.go(last, 1);
    for (let n = 0; n <= last * 2; n++) { h.player.previewPrev(); h.run(right('previous ')); }
    if (animated) all('previous ');
    for (let from = 0; from <= last; from++) for (let to = 0; to <= last; to++) { h.player.go(from, 1); h.player.go(to, 0); h.run(right('jump ')); }
    all('jump ');
    for (let index = 1; index <= last; index++) if (guide.pages[index]?.follows) {
      h.player.go(index, 0);
      assert.ok(h.player.continueChain(-1));
      right('back a beat ')();
      h.player.stopPlay();
      h.player.go(index - 1, 1);
      assert.ok(h.player.continueChain(1));
      right('on a beat ')();
      h.player.stopPlay();
    }
    for (let index = 0; index <= last; index++) { h.player.go(index, 1); h.player.playToggle(); h.run(right('replay ')); }
    all('replay ');
  }
});

test('between two steps in perspective the camera stays where it is, both ways', () => {
  for (const guide of builds(false)) {
    const h = playerOver(guide, seats);
    for (const { index, follows } of guide.pages) if (!follows) {
      h.player.go(index, 1);
      const before = h.camera();
      for (const dir of [1, -1]) while (h.player.continueChain(dir)) assert.deepEqual(h.camera(), before, h.page().id);
      assert.equal(h.page().index, index);
      h.player.stopPlay();
    }
  }
});
