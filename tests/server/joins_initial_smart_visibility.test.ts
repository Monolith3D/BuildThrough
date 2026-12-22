// A drawn belt that lies there from the start of its chapter, and a camera that follows whichever belt a build has.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { compileGraph } from '../../server/joins/compile.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { bare, box, codes, design, guideOf, type Json, modelOf, pageOf, place, played, projectFile, root, shapeProblems } from './joins_boxes.support.ts';
import { openAt } from './opened_guide.support.ts';

const cells = (...modes: string[]): Json => ({ mode: Object.fromEntries(modes.map(mode => [mode, 'need'])) }), belt = (more: Json): Json => ({ kind: 'belt', states: { staged: {}, routed: {} }, ...more });
projectFile('smart_objects.json', { descriptors: { 'on/belt': belt({ buildCells: cells('on') }), 'off/belt': belt({ buildCells: cells('off') }), 'off/twin': belt({ buildCells: cells('off'), focusTwinOf: 'on/belt' }), 'off/other': belt({ buildCells: cells('off'), focusTwinOf: 'test/other' }), 'both/twin': belt({ buildCells: cells('on', 'off'), focusTwinOf: 'on/belt' }) } });
fs.mkdirSync(path.join(root, 'core'), { recursive: true });
fs.writeFileSync(path.join(root, 'core/datasets.registry.json'), JSON.stringify({ datasets: { boxes: { manifest: 'manifest.json', smartObjects: 'variants/projects/boxes/smart_objects.json' } } }));

const project = design(['frame', 'body', 'extra'].map((id, i) => box(id, id, i * 30, 0, [2, 2, 2])), [['on', ['extra']], ['off', []]].map(([mode, more]) => ({ params: { mode: mode as string }, parts: ['frame', 'body', ...more as string[]] })));
const smart = (more: Json = {}): Json => ({ id: 'belt', verb: 'smart', descriptor: 'on/belt', initial: 'staged', chapter: 'Install', ...more }), LIES = { initialVisible: true };
const fit = (id: string, part: string, result = 'rest'): Json => ({ id, chapter: 'Install', base: { result }, inputs: [{ part: { occ: [part] }, how: place('+z', 10) }] }), route: Json = { id: 'route', verb: 'state', chapter: 'Install', base: { result: 'fit' }, sets: { belt: 'routed' } };
/** The pages a build shows the belt on, each with the state it goes to. */
const beltOn = (model: GraphModel, label = 'on'): [string, string, boolean][] => played(model, label).pages.flatMap(page => page.drawn.map(({ to }): [string, string, boolean] => [page.id, to, page.moving.includes('belt|belt') && page.id !== 'js_route']));

test('a belt marked as lying there is shown from the start of its chapter, unmoved, and one that is not from its first work on', () => {
  assert.deepEqual(beltOn(modelOf(project, [smart(LIES), fit('fit', 'body'), route])), [['js_fit', 'staged', false], ['js_route', 'routed', false]]);
  assert.deepEqual(beltOn(modelOf(project, [smart(), fit('fit', 'body'), route])), [['js_route', 'routed', false]]);
  const look: Json = { id: 'check', verb: 'inspect', parts: [{ occ: ['frame'] }], chapter: 'Before' }, later = modelOf(project, [look, smart(LIES), fit('fit', 'body'), route]);
  assert.deepEqual([played(later, 'on').pages[0]?.id, beltOn(later)[0]?.[0]], ['js_check', 'js_fit'], 'not in the chapter before');
  const nowhere = modelOf(project, [smart({ ...LIES, chapter: 'No work' }), fit('fit', 'body')]);
  assert.deepEqual([guideOf(nowhere).guide.stages.length, beltOn(nowhere)], [1, []], 'a declaration makes no chapter');
});

test('a belt lies there in its own build only, also when that build skips the first step of the chapter', () => {
  const model = modelOf(project, [smart({ ...LIES, descriptor: 'off/belt' }), fit('check', 'extra'), fit('fit', 'body', 'check'), route]);
  assert.deepEqual([beltOn(model, 'off'), beltOn(model, 'on')], [[['js_fit', 'staged', false], ['js_route', 'routed', false]], []]);
});

test('only a drawn thing with a chapter can lie there from the start', () => {
  for (const join of [{ id: 'bad', verb: 'inspect', parts: [{ occ: ['body'] }], chapter: 'Work', ...LIES }, smart({ initialVisible: false }), { ...smart(LIES), chapter: undefined }]) assert.ok(shapeProblems(join).length, JSON.stringify(join));
});

const both = (twin: string, on = 'route'): GraphModel => modelOf(project, [{ ...smart(), id: 'alternate', descriptor: twin }, smart(), fit('fit', 'body'), { ...route, sets: { belt: 'routed', alternate: 'routed' } }, { id: 'check', chapter: 'Install', verb: 'state', base: { result: 'route' }, sets: { belt: 'staged', alternate: 'staged' } }], { [on]: { camera: { focus: [{ result: 'belt' }], reason: 'Follow the active belt' } } });
const hidden = (model: GraphModel): boolean => compileGraph(model).errors.some(p => p.code === 'FOCUS_HIDDEN' && p.sample === 'off');

test('a camera on a belt follows the one that stands for it in the other build, and only a declared one', () => {
  const model = both('off/twin'), made = guideOf(model);
  for (const [label, own] of [['on', 'belt|belt'], ['off', 'belt|alternate']] as const) for (const id of ['js_route', 'js_check']) assert.deepEqual(bare(pageOf(openAt(made.guide, model, label), id).focus() ?? []), [own], `${id} in ${label}`);
  assert.deepEqual(codes(made.warnings.filter(p => p.code === 'FOCUS_HIDDEN')), []);
  for (const wrong of [both('off/other'), both('off/twin', 'fit')]) assert.ok(hidden(wrong));
});

test('a belt that lies beside the one the camera names never stands for it', () => {
  assert.ok(hidden(both('both/twin')));
});
