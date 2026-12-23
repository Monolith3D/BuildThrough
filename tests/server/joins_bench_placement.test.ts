// A unit built at a place on the bench its author wrote.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { blocking, box, codes, design, type Json, modelOf, pageOf, place, played, sampleOf, shapeProblems, went } from './joins_boxes.support.ts';

const project = design(['frame', 'body', 'cap'].map((id, i) => box(id, id, 0, i * 5, [8, 8, 2])));
const unit = (offset: unknown): Json => ({ id: 'unit', chapter: 'Prepare', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['cap'] }, how: place('+z', 10) }], workingFrame: { offset }, rests: { face: 'BOTTOM', reason: 'The broad body lies on the bench' } });
const fit = (chapter = 'Install', result = 'unit'): Json => ({ id: 'fit', chapter, base: { part: { occ: ['frame'] } }, inputs: [{ result, how: place('+z', 30) }] });
const built = (offset: unknown, chapter?: string): GraphModel => modelOf(project, [unit(offset), fit(chapter)]);

test('a unit is built where its author puts it and starts its installation where that begins', () => {
  for (const offset of [[0, 0, 0], [15, 0, 0]]) {
    const model = built(offset), guide = played(model);
    assert.deepEqual([sampleOf(model).frames.get('unit#0')?.kind, sampleOf(model).frames.get('unit#0')?.offset], ['bench', offset]);
    for (const part of ['body', 'cap']) assert.deepEqual([went(pageOf(guide, 'js_unit'), part)[1], went(pageOf(guide, 'js_fit'), part)], [offset, [[0, 0, 30], [0, 0, 0]]]);
    assert.equal(guide.pages.length, 2, 'the change of chapter invents no move');
  }
});

test('in the same chapter the unit is carried from its place on the bench, so it never jumps', () => {
  const model = built([15, 0, 0], 'Prepare');
  assert.deepEqual([played(model).pages.map(page => went(page, 'body')), sampleOf(model).operations.get('fit')?.[0]?.fromBench], [[[[15, 0, 0], [15, 0, 0]], [[15, 0, 0], [0, 0, 30]], [[0, 0, 30], [0, 0, 0]]], true]);
});

test('a place on the bench is three finite numbers, given once, and never for parts that stay where they are', () => {
  for (const offset of [[0, 0], ['x', 0, 0], [Infinity, 0, 0]]) assert.ok(shapeProblems(unit(offset)).some(p => p.code === 'BAD_SHAPE'), JSON.stringify(offset));
  assert.ok(blocking(modelOf(project, [unit([0, 0, 0]), { id: 'more', verb: 'inspect', chapter: 'Prepare', base: { result: 'unit' }, parts: [{ occ: ['body'] }], workingFrame: { offset: [20, 0, 0] } }, fit('Install', 'more')])).some(code => code.startsWith('WORKING_FRAME_REDEFINED')));
  assert.ok(codes(sampleOf(modelOf(project, [{ id: 'fixed', verb: 'reference', parts: [{ occ: ['frame'] }], workingFrame: { offset: [15, 0, 0] } }])).problems).includes('WORKING_FRAME_REFERENCE fixed'));
});
