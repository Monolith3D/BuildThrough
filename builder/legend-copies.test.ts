// The legend of a tensioner stage, as the audit found it: "Insert a temporary guide" printed "1x Custom 24mm standoff"
// twice for its one guide, once as the copy the page reveals and once as the unit it moves, and "Build the second
// tensioner" named its copy "Temporary duplicate". The rows the reader gets are read here, from the real tracker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { at } from '../core/checked.js';
import type { Guide, GuideCopy } from '../core/guide.js';

globalThis.location = { search: '', pathname: '/builder.html' } as unknown as Location;
const STUBS: Record<string, string> = {
  './app.js': 'export const $=()=>null;export const readerSurfaces={buildMembers:()=>globalThis.trackerPages(),stageMembersBefore:()=>[],loadDeliverables:async()=>null};',
  './bom-preview.js': 'export const openPartDialog=()=>{};', './app-island.js': 'export const revealTrackerRows=()=>{},stageEndReducedMotion=()=>true;',
};
registerHooks({ resolve(specifier, context, next) {
  const source = context.parentURL?.includes('/builder/app-tracker.') ? STUBS[specifier] : undefined;
  return source ? { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true } : next(specifier, context);
} });
const { guideOf, openTestGuide } = await import('../core/guide.support.ts');
const { pages } = await import('../core/state-guide.js');
const { setModel } = await import('../core/state-model.js');
const { setBuilderDocs } = await import('../core/state-builder-docs.js');
const { setSurfaces } = await import('../core/state-surfaces.js');
const { copyRows } = await import('../core/copies.js');
const { builderCalloutName, manualPartName } = await import('../core/callout-name.js');
const { setPartNames } = await import('../core/part-names.js');
const { trackerLegendCopies, trackerLegendRows } = await import('../core/stage-tracker.js');
const { trackerIntroducedRows, trackerKeysContents } = await import('./app-tracker.js');
Object.assign(globalThis, { trackerPages: () => pages().map(page => page.index) });
setSurfaces('builderPreview', true);

const registry = (parts: Record<string, string>, copies: Record<string, string[]> = {}): void => {
  setModel('registry', new Map<string, unknown>([
    ...Object.entries(parts).map(([key, comp]): [string, unknown] => [key, { meshes: [], comp, occId: key.slice(4) }]),
    ...Object.entries(copies).map(([id, sources]): [string, unknown] => ['tmpdup|' + id, { meshes: [], name: 'Temporary duplicate', narrationOnly: true, narrationSourceKeys: sources }]),
  ]) as never);
};

/** The rows a page draws: the copies it keeps, then what moves. */
function legendFor(index: number): string[] {
  const page = at(pages(), index), legend = trackerLegendRows(page.moving.length ? [{ name: builderCalloutName(page, page.moving), count: 1, keys: page.moving, assembly: false }] : []);
  return [...trackerLegendCopies(copyRows(page, manualPartName), legend).map(row => row.count + ' ' + row.name), ...legend.map(row => `${String(row.count)}x ${row.name}`)];
}

test('the temporary guide is one legend row, and the second tensioner is named as the tensioner it is', () => {
  const first = ['occ|body', 'occ|bearing'], twin = ['occ|body2', 'occ|bearing2'], guides = ['occ|guide_a', 'occ|guide_b'];
  setPartNames({ version: 1, names: {}, callouts: { 'Custom M3x24mm standoff': 'Custom 24mm standoff' } });
  registry({ ...Object.fromEntries([...first, ...twin].map(key => [key, key.slice(4)])), ...Object.fromEntries(guides.map(key => [key, 'Custom M3x24mm standoff'])) }, { a: [at(guides, 0)], b: [at(guides, 1)], second: first });
  const guide = guideOf([
    { id: 'guide', stage: 'Tensioners', opens: first, shows: [...first, 'tmpdup|a', 'tmpdup|b'] },
    { id: 'second', stage: 'Tensioners', shows: [...first, 'tmpdup|second'], moving: ['tmpdup|second'] },
  ]);
  const list = (keys: string[]) => guide.lists.push(keys.map(key => { const known = guide.parts.indexOf(key); return known < 0 ? guide.parts.push(key) - 1 : known; })) - 1;
  const copy = (id: string, page: number, of: string[], fields: Partial<GuideCopy> = {}): GuideCopy => ({ id, of: list(of), stage: 0, page, copies: 1, offset: [0, 0, 9], ...fields });
  const second = { standsFor: list(twin) };
  const withCopies = (title: Partial<GuideCopy>): Guide => ({ ...guide, copies: [copy('a', 0, [at(guides, 0)]), copy('b', 0, [at(guides, 1)]), copy('second', 1, first, { ...second, ...title })] });
  openTestGuide(withCopies({ title: 'Left tensioner' }), key => key !== at(guides, 1));
  assert.deepEqual(legendFor(0), ['1x Custom 24mm standoff'], 'this build has one of the two guides, and the page moves it');
  assert.deepEqual(legendFor(1), ['1x Left tensioner']);
  openTestGuide(withCopies({}), key => key !== at(guides, 1));
  assert.deepEqual(legendFor(1), ['1x 2 parts'], 'without a name it reads as how many real parts it stands for');
  setPartNames(null);
});

test('a unit that comes into sight whole is one row with its result, opened to its parts, before every other part', () => {
  const split = ['occ|nut', 'occ|side'], parts = { 'occ|flap': 'Flap', 'occ|nut': 'M3 nut', 'occ|side': 'Upright', 'occ|clip_a': 'Clip', 'occ|clip_b': 'Clip' };
  registry(parts);
  setBuilderDocs('_deliv', { bom: { schemaVersion: 1, data: [...new Set(Object.values(parts))].map(name => ({ name, componentId: name })), occurrences: Object.fromEntries(Object.entries(parts).map(([key, item]) => [key.slice(4), { item }])) } });
  const guide = guideOf([
    { id: 'taught', stage: 'S', shows: ['occ|flap'] },
    { id: 'fit', stage: 'S', opens: ['occ|flap', 'occ|clip_a', ...split, 'occ|clip_b'], shows: ['occ|flap', 'occ|clip_a', ...split, 'occ|clip_b'], moving: ['occ|flap'] },
  ]);
  const of = guide.lists.push(split.map(key => guide.parts.indexOf(key))) - 1;
  guide.carts.push({ id: 'split', name: 'Split upright', unit: true, at: [[0, of, null]] });
  openTestGuide(guide);
  const rows = () => trackerIntroducedRows(1).map(({ name, count, assembly }) => [name, count, assembly]);
  assert.deepEqual(rows(), [['Split upright', 1, true], ['Clip', 2, false]]);
  assert.deepEqual(trackerKeysContents(split).map(row => [row.count, row.name]), [[1, 'M3 nut'], [1, 'Upright']]);
  at(guide.pages, 1).sets = [{ id: 'split', of, name: 'Flap upright', cart: true }];
  assert.deepEqual(rows()[0], ['Flap upright', 1, true], 'the name the page gives it comes first');
});
