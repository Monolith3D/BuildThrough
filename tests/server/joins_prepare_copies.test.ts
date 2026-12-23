// Identical work on identical parts is taught once and the others are shown done together. Other work, or a mirrored
// part, is taught on its own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bare, design, type Json, modelOf, type Part, played, projectFile, round, sampleOf, violations } from './joins_boxes.support.ts';

projectFile('face_groups.json', { format: 'monolith-face-groups-v1', groups: Object.fromEntries(['front', 'side', 'back'].map((side, i) => [`fg_${side}`, { geometry: 'geo_upright', mesh: 0, ranges: [[i * 4, 4]] }])) });
const uprights = (names: string[]): Part[] => names.map((name, i) => ({ id: `up${i}`, name, at: [i * 100, 0, 150], size: [20, 20, 300] }));
/** Uprights drilled through one face, then the next: what is taught together, the pages, and what the copies stand for. */
function drilled(names: string[], faces: (id: string) => [string, string] = () => ['fg_front', 'fg_side'], more: Json = {}) {
  const parts = uprights(names), drill = (id: string, base: Json, side: 0 | 1): Json => ({ id, verb: 'prepare', chapter: 'Drill', base, operations: [{ id: 'drill', faces: parts.map(p => ({ part: { occ: [p.id] }, groups: [faces(p.id)[side]] })) }] });
  const model = modelOf(design(parts), [{ ...drill('first', { part: { occ: parts.map(p => p.id) } }, 0), ...more }, drill('next', { result: 'first' }, 1)], { first: { camera: { view: 'TOP', reason: 'Upright on any face' } } }), guide = played(model);
  assert.deepEqual(violations(model), []);
  return { guide, taught: ['first', 'next'].map(id => sampleOf(model).copies.classes.get(id)?.map(own => own.map(name => Number(name.split('#')[1])))), pages: guide.pages.map(page => page.id), copies: guide.guide.copies.map(copy => [copy.copies, bare(guide.parts(copy.of)), bare(guide.parts(copy.standsFor ?? -1))]) };
}

test('four identical drilled uprights are taught once through both faces, then the others are shown done', () => {
  const { guide, taught, pages, copies } = drilled(Array(4).fill('upright') as string[], undefined, { workingFrame: { axis: '+x', angle: 90, pivot: { part: { name: 'upright' }, at: [0.5, 0.5, 0] } }, rests: { face: 'FRONT', reason: 'Clamped on its front, both drill lines clear' } });
  assert.deepEqual([taught, pages, copies], [[[[0, 1, 2, 3]], [[0, 1, 2, 3]]], ['js_first', 'js_next', 'js_next_copies'], [[3, ['up0'], ['up1', 'up2', 'up3']]]]);
  for (const page of guide.pages) assert.deepEqual([bare(page.shows.filter(part => part.startsWith('occ|'))), round(page.end('occ|up0').turn ?? []), page.start('occ|up0')], [['up0'], round([Math.SQRT1_2, 0, 0, Math.SQRT1_2]), page.end('occ|up0')], `only the taught upright lies there on ${page.id}, turned and still`);
});

test('an upright drilled through other faces, or a mirrored one, keeps its own taught step beside the copies', () => {
  const pages = ['js_first', 'js_first_2', 'js_next', 'js_next_2', 'js_next_copies'], odd = drilled(Array(5).fill('upright') as string[], id => id === 'up4' ? ['fg_back', 'fg_back'] : ['fg_front', 'fg_side']), mirrored = drilled(['upright', 'upright_mirror', 'upright', 'upright_mirror']);
  assert.deepEqual([odd.taught[1], odd.pages, odd.copies], [[[0, 1, 2, 3], [4]], pages, [[3, ['up0'], ['up1', 'up2', 'up3']]]]);
  assert.deepEqual([mirrored.taught[1], mirrored.pages, mirrored.copies], [[[0, 2], [1, 3]], pages, [[1, ['up0'], ['up2']], [1, ['up1'], ['up3']]]]);
});
