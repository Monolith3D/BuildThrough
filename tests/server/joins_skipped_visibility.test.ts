// What a build shows and lists when pages of other builds lie between its own.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { bare, box, design, guideOf, type Json, modelOf, pageOf, place, played, projectFile, root, sampleOf } from './joins_boxes.support.ts';

projectFile('smart_objects.json', { descriptors: { 'test/belt': { kind: 'belt', states: { routed: {} } } } });
fs.mkdirSync(path.join(root, 'core'), { recursive: true });
fs.writeFileSync(path.join(root, 'core/datasets.registry.json'), JSON.stringify({ datasets: { boxes: { manifest: 'manifest.json', smartObjects: 'variants/projects/boxes/smart_objects.json' } } }));

const shared = ['frame', 'bolt', 'plate', 'pin'], parts = [...shared, 'cap', 'clip'].map((id, i) => box(id, id, i * 30, 0, [4, 4, 4]));
const project = design(parts, [['plain', 'cap'], ['clipped', 'clip']].map(([build, own]) => ({ params: { build: build as string }, parts: [...shared, own as string] })));
const join = (id: string, base: Json, part: string, more: Json = {}): Json => ({ id, chapter: 'Build', base, inputs: [{ part: { occ: [part] }, how: place('+z', 20) }], ...more }), look = (id: string, part: string, after: string, more: Json = {}): Json => ({ id, verb: 'inspect', chapter: 'Build', parts: [{ occ: [part] }], walk: { after, scope: 'step' }, ...more });
const joins = [{ id: 'loop', verb: 'smart', descriptor: 'test/belt', initial: 'routed', initialVisible: true, chapter: 'Build' }, join('frame_bolt', { part: { occ: ['frame'] } }, 'bolt'), join('plate_pin', { part: { occ: ['plate'] } }, 'pin'), join('fit_clip', { result: 'frame_bolt' }, 'clip', { walk: { after: 'plate_pin', scope: 'step' } }), join('plate_cap', { result: 'plate_pin' }, 'cap'),
  { id: 'fit_plate', chapter: 'Build', base: { result: 'fit_clip' }, inputs: [{ result: 'plate_cap', how: place('+z', 20) }] }, look('see_clip', 'clip', 'fit_plate'), look('see_cap', 'cap', 'see_clip', { base: { result: 'fit_plate' } })];

test('each build shows on each of its pages what it shows when it is compiled alone', () => {
  const frame = ['bolt', 'frame'], plate = ['pin', 'plate'], both = modelOf(project, joins), belted = (...own: string[]): string[] => bare([...own, 'belt|loop']);
  for (const [label, pages] of [
    ['plain', [['js_frame_bolt', belted(...frame)], ['js_plate_pin', plate], ['js_plate_cap', bare(['cap', ...plate])], ['js_fit_plate', belted('cap', ...frame, ...plate)], ['js_see_cap', belted('cap', ...frame, ...plate)]]],
    ['clipped', [['js_frame_bolt', belted(...frame)], ['js_plate_pin', plate], ['js_fit_clip', belted('clip', ...frame)], ['js_fit_plate', belted('clip', ...frame, ...plate)], ['js_see_clip', ['clip']]]],
  ] as const) for (const model of [both, modelOf(project, joins, {}, project.samples.filter(s => s.label === label))]) assert.deepEqual(played(model, label).pages.map(page => [page.id, bare(page.shows)]), pages, label);
});

test('a step is listed for the builds that have what it moves', () => {
  const own = design([box('plate', 'plate'), box('pin', 'pin', 20, 5), box('spacer', 'spacer', -40, 0), box('cap', 'cap', 0, 8)], [['FT', ['spacer']], ['NP', []]].map(([travel, more]) => ({ params: { travel: travel as string }, parts: ['plate', 'pin', 'cap', ...more as string[]] })));
  const model = modelOf(own, [{ id: 'pin', chapter: 'Close', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['pin'] }, how: place('-z', 20) }] }, { id: 'close', chapter: 'Close', base: { result: 'pin' }, inputs: [{ part: { occ: ['spacer'] }, how: place('-x', 20) }, { part: { occ: ['cap'] }, how: place('-z', 30) }] }],
    { pin: { title: 'Fit the pin' }, close: { title: 'Fit the spacer', heads: ['Close the unit'], teaching: { batches: [[0], [1]] } } });
  assert.deepEqual(guideOf(model).steps.map(step => [step.title, step.families]), [['Fit the pin', ['FT', 'NP']], ['Fit the spacer', ['FT']], ['Close the unit', ['FT', 'NP']]]);
  assert.deepEqual(['FT', 'NP'].map(label => played(model, label).pages.map(page => page.title)), [['Fit the pin', 'Fit the spacer', 'Close the unit'], ['Fit the pin', 'Close the unit']]);
});

test('an inspection is there where the part it works on is, whatever its camera frames', () => {
  const own = design(['body', 'pulley', 'bolt'].map((id, i) => box(id, id, 0, i * 5, [2, 2, 2])), [['2WD', ['body', 'bolt']], ['AWD', ['body', 'bolt', 'pulley']]].map(([drive, has]) => ({ params: { drive: drive as string }, parts: has as string[] })));
  const model = modelOf(own, [join('root', { part: { occ: ['body'] } }, 'pulley'), { id: 'lock', verb: 'inspect', chapter: 'Build', base: { result: 'root' }, parts: [{ occ: ['pulley'] }] }, join('later', { result: 'lock' }, 'bolt')], { lock: { camera: { focus: [{ part: { occ: ['body'] } }] } } });
  assert.equal(played(model, '2WD').find('js_lock'), null);
  const lock = pageOf(played(model, 'AWD'), 'js_lock'), two = sampleOf(model, '2WD').nodes;
  assert.deepEqual([bare(lock.about), bare(lock.focus() ?? [])], [['pulley'], ['body']]);
  assert.deepEqual(two.get('later')?.instances[0]?.baseParts, two.get('lock')?.instances[0]?.partsAfter, 'the unit goes on whole without it');
});
