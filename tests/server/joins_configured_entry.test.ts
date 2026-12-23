// A bench chapter shows its own unit, also when another build carries installed parts through it without working there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bare, design, type Json, modelOf, type Part, place, played } from './joins_boxes.support.ts';

// A frame with a cable chain, then three bench units that go onto it: a heater (only where it is chosen), a bed plate and a panel liner.
const parts = ([['frame', [0, 0, 0], [400, 400, 20]], ['chain', [0, 150, 15], [300, 10, 10]], ['duct', [100, 0, 30], [40, 40, 20]], ['fan', [100, 0, 45], [30, 30, 10]], ['bedplate', [-100, 0, 13], [60, 60, 6]], ['bedscrew', [-100, 0, 19], [4, 4, 6]], ['liner', [0, -100, 13], [60, 60, 6]], ['linerscrew', [0, -100, 19], [4, 4, 6]]] as const).map(([id, at, size]): Part => ({ id, name: id, at: [...at], size: [...size] }));
const project = design(parts, ['on', 'off'].map(heater => ({ params: { heater }, parts: parts.map(p => p.id).filter(id => heater === 'on' || !['duct', 'fan'].includes(id)) })));
const unit = (id: string, base: string, part: string): Json => ({ id, chapter: `Prepare the ${id}`, base: { part: { occ: [base] } }, inputs: [{ part: { occ: [part] }, how: place('-z', 10) }] }), mount = (id: string, on: string): Json => ({ id: `mount_${id}`, chapter: 'Mount', base: { result: on }, inputs: [{ result: id, how: place('-z', 40) }] });
const joins = [{ id: 'frame', verb: 'reference', chapter: 'Frame', parts: [{ occ: ['frame'] }] }, { id: 'chain', chapter: 'Frame', base: { result: 'frame' }, inputs: [{ part: { occ: ['chain'] }, how: place('-z', 10) }] },
  unit('heater', 'duct', 'fan'), unit('bed', 'bedplate', 'bedscrew'), unit('panel', 'liner', 'linerscrew'), mount('heater', 'chain'), mount('bed', 'mount_heater'), mount('panel', 'mount_bed')];

test('every page of a build shows what that build has there, as when it is compiled alone', () => {
  const both = modelOf(project, joins), bed = ['bedplate', 'bedscrew'], liner = ['liner', 'linerscrew'], heater = ['duct', 'fan'], frame = ['chain', 'frame'], sorted = (...own: string[][]): string[] => own.flat().sort();
  for (const [label, pages] of [
    ['on', [['js_chain', frame], ['js_heater', heater], ['js_bed', bed], ['js_panel', liner], ['js_mount_heater', sorted(frame, heater)], ['js_mount_bed', sorted(frame, heater, bed)], ['js_mount_panel', sorted(frame, heater, bed, liner)]]],
    ['off', [['js_chain', frame], ['js_bed', bed], ['js_panel', liner], ['js_mount_bed', sorted(frame, bed)], ['js_mount_panel', sorted(frame, bed, liner)]]],
  ] as const) {
    const guide = played(both, label), alone = played(modelOf(project, joins, {}, project.samples.filter(s => s.label === label)));
    assert.deepEqual(guide.pages.map(page => [page.id, bare(page.shows)]), pages);
    assert.deepEqual(alone.pages.map(page => [page.id, bare(page.shows), page.shows.map(part => [part, page.start(part), page.end(part)]).sort()]), guide.pages.map(page => [page.id, bare(page.shows), page.shows.map(part => [part, page.start(part), page.end(part)]).sort()]));
  }
});
