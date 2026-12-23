// A move that goes on with a page plays in the builds that play that page. The decision matrix already decided which.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Compiled } from '../../server/joins/build.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { moversOf } from '../../server/joins/render.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { bare, box, connect, design, guideOf, type Json, modelOf, type Part, pageOf, place, played, sampleOf, shapeProblems, went } from './joins_boxes.support.ts';

const parts: Part[] = [{ id: 'frame', name: 'Frame', at: [0, 100, 0], size: [100, 10, 10] }, box('plate', 'Plate', 0, 0, [20, 20, 2]), box('nut', 'Nut', 0, 6, [4, 4, 2]), box('spacer', 'Spacer', 6, 6, [4, 4, 2])];
const project = design(parts, ['on', 'off'].map(addon => ({ params: { addon }, parts: parts.map(p => p.id).filter(id => id !== 'spacer' || addon === 'on') })));
/** A plate with a nut, a spacer only one build has, a move after it and another move after that one. */
const moved = (page?: string, returns = true): GraphModel => modelOf(project, [
  { id: 'unit', chapter: 'Prepare', base: { part: { name: 'Plate' } }, inputs: [{ part: { name: 'Nut' }, how: place('+z', 10) }] },
  { id: 'option', chapter: 'Prepare', base: { result: 'unit' }, inputs: [{ part: { name: 'Spacer' }, how: place('+z', 10) }] },
  { id: 'move', verb: 'actuate', chapter: 'Prepare', base: { result: 'option' }, motion: { kind: 'translate', dir: '+y', distance: 10 }, returns },
  { id: 'again', verb: 'actuate', chapter: 'Prepare', base: { result: 'move' }, parts: [{ name: 'Nut' }], motion: { kind: 'translate', dir: '+z', distance: 4 }, returns: true },
  { id: 'fit', chapter: 'Install', base: { result: 'rest' }, inputs: [{ result: 'again', how: place('+y', 30) }] },
], { ...(page ? { move: { continues: page } } : {}), again: { continues: 'move' } });
/** A move that returns has a page out and a page back. */
const back = (id: string): string[] => [id, `${id}_b2`];
const playedIn = (model: GraphModel): Record<string, string[]> => Object.fromEntries(['on', 'off'].map(label => [label, played(model, label).pages.map(page => page.id)]));

test('a move that goes on with a page plays where that page plays, and hands the whole unit on in the other builds', () => {
  const model = moved('option');
  assert.deepEqual(playedIn(model), { on: ['js_unit', 'js_option', ...back('js_move'), ...back('js_again'), 'js_fit'], off: ['js_unit', 'js_fit'] });
  for (const label of ['on', 'off']) {
    const all = label === 'on' ? ['nut', 'plate', 'spacer'] : ['nut', 'plate'];
    assert.deepEqual([bare(sampleOf(model, label).nodes.get('move')?.instances[0]?.partsAfter ?? []), bare(pageOf(played(model, label), 'js_fit').moving)], [all, all]);
  }
  assert.deepEqual(checkInvariants(model, model.graph).violations.filter(v => v.code === 'STEP_MISSING'), []);
});

test('a move with a page of its own plays in every build, also after a step only some builds play', () => {
  assert.deepEqual(playedIn(moved()), { on: ['js_unit', 'js_option', ...back('js_move'), ...back('js_again'), 'js_fit'], off: ['js_unit', ...back('js_move'), ...back('js_again'), 'js_fit'] });
});

test('a unit that stays where it was moved stays there only in the builds that move it', () => {
  const model = moved('option', false), plate = (label: string, id: string): unknown => went(pageOf(played(model, label), id), 'plate');
  assert.deepEqual([plate('on', 'js_unit'), plate('on', 'js_move')], [[[0, 20, 0], [0, 20, 0]], [[0, 20, 0], [0, 30, 0]]], 'built short of where it is moved to');
  assert.deepEqual([plate('off', 'js_unit'), plate('off', 'js_fit')], [[[0, 30, 0], [0, 30, 0]], [[0, 30, 0], [0, 0, 0]]], 'built where its installation begins');
});

test('a screw most builds bring in with one part and one build with another moves once in each, and a picture tints what moves in its own build', () => {
  const [one, two] = [box('one', 'One', 0, 25, [20, 20, 10]), box('two', 'Two', 0, 25, [20, 20, 10])], screw: Part = { ...box('screw', 'M3x10 SHCS', 0, 35, [5, 5, 10]), head: [0, 0, 1] }, builds = [['1', 'x'], ['1', 'y'], ['2', 'x'], ['2', 'y']] as const, receiver = (a: string, b: string): string => a + b === '2y' ? 'two' : 'one';
  const fixed = connect(design([box('base', 'Base', 0, 0, [60, 60, 20]), one, two, screw], builds.map(([a, b]) => ({ params: { a, b }, parts: ['base', 'screw', receiver(a, b)] }))), ...['one', 'two'].map(id => ({ kind: 'threaded', roles: { screw: 'fastener', [id]: 'threaded-into' } })));
  const fasten = (id: string, name: string): Json => ({ id, chapter: 'Main', base: { part: { name } }, inputs: [{ part: { name: 'M3x10 SHCS' }, how: { kind: 'screw', distance: 20 } }] });
  const model = modelOf(fixed, [fasten('first', 'One'), fasten('second', 'Two'), { id: 'fit', chapter: 'Main', base: { result: 'rest' }, inputs: [{ result: 'first', how: place('+z', 30) }, { result: 'second', how: place('+z', 40) }] }], { fit: { teaching: { batches: [[0, 1]] } } }), made = guideOf(model);
  for (const [a, b] of builds) {
    const page = pageOf(played(model, `${a} ${b}`), 'js_fit'), own = [receiver(a, b), 'screw'].sort();
    assert.deepEqual([bare(page.moving), page.movesOf('occ|screw').length, bare(page.shows)], [own, 1, ['base', ...own]], a + b);
    assert.deepEqual(bare(moversOf({ made, checked: { model } as Compiled['checked'] }, 'js_fit', `${a} ${b}`)), own);
  }
});

test('nothing in a guide names the builds it is for: a condition is refused', () => {
  const faces = [{ part: { occ: ['plate'] }, groups: ['fg'] }], when = { addon: 'on' };
  for (const join of [
    { id: 'm', verb: 'actuate', base: { result: 'unit' }, motion: { kind: 'translate', dir: '+y', distance: 10, when } },
    { id: 'p', verb: 'prepare', base: { result: 'unit' }, operations: [{ id: 'tap', faces, when }] },
    { id: 'v', verb: 'inspect', context: { participants: [{ id: 'nut', source: { part: { occ: ['nut'] } } }], buildCells: { addon: { on: 'need' } }, reason: 'A look' } },
  ] as Json[]) assert.ok(shapeProblems(join).length, JSON.stringify(join));
});
