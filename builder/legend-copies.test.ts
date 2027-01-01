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
  './app.js': 'export const $=()=>null;export const readerSurfaces={buildMembers:()=>globalThis.trackerPages(),stageMembersBefore:()=>globalThis.trackerBefore??[],loadDeliverables:async()=>null};',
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
const { builderCalloutName, manualPartName, stepParts } = await import('../core/callout-name.js');
const { setPartNames } = await import('../core/part-names.js');
const { trackerLegendCopies, trackerLegendRows } = await import('../core/stage-tracker.js');
const { trackerIntroducedRows, trackerIsAssembly, trackerKeysContents, trackerListed } = await import('./app-tracker.js');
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
  const copy = (id: string, page: number, of: string[], fields: Partial<GuideCopy> = {}): GuideCopy => ({ id, of: list(of), page, copies: 1, offset: [0, 0, 9], ...fields });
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

test('the list has the parts of an assembly until the step after it is fitted, and only a hand-made cart a page names is a row before that', () => {
  const parts = { 'occ|leaf': 'Leaf', 'occ|pin': 'Pin', 'occ|rail': 'Rail', 'occ|cap': 'Cap' }, hinge = ['occ|leaf', 'occ|pin'], own = [...hinge, 'occ|rail'], every = [...own, 'occ|cap'];
  registry(parts);
  setBuilderDocs('_deliv', { bom: { schemaVersion: 1, data: Object.values(parts).map(name => ({ name, componentId: name })), occurrences: Object.fromEntries(Object.entries(parts).map(([key, item]) => [key.slice(4), { item }])) } });
  const guide = guideOf([
    { id: 'leaf', stage: 'Hinge', shows: ['occ|leaf'] }, { id: 'pin', stage: 'Hinge', opens: ['occ|leaf'], shows: hinge }, { id: 'turn', stage: 'S', opens: hinge, shows: hinge, moving: hinge }, { id: 'rail', stage: 'S', opens: hinge, shows: own, moving: ['occ|rail'] },
    { id: 'fit', stage: 'S', opens: own, shows: own, moving: hinge }, { id: 'cap', stage: 'S', opens: own, shows: every }, { id: 'end', stage: 'S', opens: every, shows: every, moving: ['occ|cap'] },
  ]);
  const list = (keys: string[]) => guide.lists.push(keys.map(key => guide.parts.indexOf(key))) - 1, held = list(hinge);
  guide.carts.push({ id: 'hinge', name: 'Hinge', unit: true, at: [[0, list(['occ|leaf']), null], [1, held, null], [4, held, 'frame']] }, { id: 'frame', at: [[3, list(['occ|rail']), null], [4, list(own), null]] });
  Object.assign(globalThis, { trackerBefore: [0, 1] });
  const rows = (): string[][] => { openTestGuide(guide); return pages().map(page => trackerListed(page).rows.map(row => row.name).sort()); }, wanted = [[], ['Leaf'], [], ['Leaf', 'Pin'], ['Leaf', 'Pin', 'Rail'], ['Hinge', 'Rail'], ['Cap', 'Hinge', 'Rail']];
  assert.deepEqual(rows(), wanted);
  at(guide.pages, 2).sets = [{ id: 'hinge', of: held, name: 'Hinge', cart: true }];
  assert.deepEqual(rows(), wanted, 'a page that names the assembly does not make it a row');
  delete at(guide.carts, 0).unit;
  assert.deepEqual(rows()[3], ['Hinge'], 'a hand-made cart is one row from the page that names it');
});

/** Every way to put the bodies into moves and the moves in an order. */
function* splits(bodies: readonly string[]): Generator<string[][]> {
  const [first, ...rest] = bodies;
  if (first === undefined) { yield []; return; }
  for (const moves of splits(rest)) {
    for (const i of moves.keys()) yield moves.map((move, k) => k === i ? [first, ...move] : move);
    for (let i = 0; i <= moves.length; i++) yield [...moves.slice(0, i), [first], ...moves.slice(i)];
  }
}

test('however a step splits its bodies into moves, its rows count each bought unit once', () => {
  const bodies: Record<string, [comp: string, item: string, unit: string]> = {
    housingA: ['Fan housing', 'fan', 'fan:1'], rotorA: ['Fan rotor', 'fan', 'fan:1'], housingB: ['Fan housing', 'fan', 'fan:2'], rotorB: ['Fan rotor', 'fan', 'fan:2'],
    bolt: ['M3x8 SHCS', 'bolt', ''], jig: ['Drill jig', '', ''], motor: ['Lift motor', 'lift', ''],
  };
  const ids = Object.keys(bodies), unitOf = (id: string): string => at(bodies[id] ?? [], 2) || id, titles: Record<string, string> = { fan: 'Cooling fan', bolt: 'M3x8 SHCS', lift: 'Lift motor' };
  registry(Object.fromEntries(Object.entries(bodies).map(([id, [comp]]) => ['occ|' + id, comp])));
  setBuilderDocs('_deliv', { bom: { schemaVersion: 2, data: Object.entries(titles).map(([componentId, name]) => ({ name, componentId })), occurrences: Object.fromEntries(Object.entries(bodies).flatMap(([id, [, item, unit]]) => item ? [[id, { item, ...(unit ? { unit } : {}) }]] : [])) } });
  /** What is wrong with the rows of one split, when the guide wrote the same name for the moves of these bodies, or one name for the set of them. */
  const wrong = (moves: string[][], written: readonly string[], set: boolean): string => {
    const parts = stepParts(at(pages(), 0), moves.map(move => move.map(id => 'occ|' + id))), all = moves.flat(), bought = new Set(all.filter(id => id !== 'jig').map(unitOf));
    const rows = trackerLegendRows(parts.map(part => ({ ...part, assembly: trackerIsAssembly(part.keys) }))).map(row => ({ ...row, ids: row.keys.map(key => key.slice(4)), moves: new Set(row.units.flatMap(i => at(parts, i).windows)) }));
    const group = set ? (moves.find(move => move.length > 1 && move.every(id => written.includes(id))) ?? []).filter(id => id !== 'jig').map(unitOf) : [];
    const total = rows.reduce((sum, { name, count }) => sum + (set && name === 'Written name' ? group.length : count * Number(/^(\d+) parts$/.exec(name)?.[1] ?? 1)), 0);
    const says = (id: string): boolean => !set && written.includes(id) && moves.some(move => move.includes(id) && move.every(other => other === id || (other === 'jig' && id !== 'jig')));
    const named = rows.filter(row => row.name === 'Written name'), part = written.find(id => id !== 'jig' && says(id)), jigRow = says('jig') && !part, jigMove = moves.findIndex(move => move.includes('jig'));
    if (total !== bought.size + Number(jigRow)) return `counts ${String(total)} units of ${String(bought.size)}`;
    for (const unit of bought) if (rows.filter(row => row.ids.some(id => unitOf(id) === unit)).length !== 1) return `${unit} is not in one row`;
    for (const [i, move] of moves.entries()) {
      const marked = rows.filter(row => row.moves.has(i));
      for (const id of move) if (id !== 'jig' && marked.filter(row => row.ids.includes(id)).length !== 1) return `${id} does not light its row`;
      if (marked.some(row => !row.ids.some(id => move.includes(id)) && !(i === jigMove && says('jig') && named.includes(row)))) return `move ${String(i)} lights a row it has no part of`;
    }
    if (rows.some(row => (row.ids.includes('jig') && !(jigRow && named.includes(row) && row.ids.length === 1)) || row.name.includes('jig'))) return 'the jig is beside bought parts without a name of the guide';
    if (says('jig') && !named.some(row => row.moves.has(jigMove))) return 'the named move of the jig marks no row';
    const holds = set ? group : part || jigRow ? [unitOf(part ?? 'jig')] : [];
    if (named.length !== Number(holds.length > 0) || named.some(row => row.count !== 1 || [...new Set(row.ids.map(unitOf))].sort().join() !== [...holds].sort().join())) return 'the written name is not on its part';
    for (const row of rows) if (!named.includes(row)) {
      const items = new Set(row.ids.map(id => at(bodies[id] ?? [], 1))), [item] = items;
      if (items.size === 1 ? row.name !== titles[item ?? ''] : !/^\d+ parts$/.test(row.name)) return `${row.ids.join()} is called ${row.name}`;
    }
    return '';
  };
  const six = (without: string): string[] => ids.filter(id => id !== without);
  for (const [written, own, ways, set] of [[['motor'], ids, 47293, false], [['housingA'], six('motor'), 4683, false], [['jig'], six('motor'), 4683, false], [['motor', 'jig'], six('bolt'), 4683, false], [['motor', 'bolt', 'jig'], ids, 47293, true]] as [string[], string[], number, boolean][]) {
    const guide = guideOf([{ id: 'fit', stage: 'S', shows: own.map(id => 'occ|' + id), moving: own.map(id => 'occ|' + id) }]);
    if (set) at(guide.pages, 0).sets = [{ id: 'kit', of: guide.lists.push(written.map(id => guide.parts.indexOf('occ|' + id))) - 1, name: 'Written name' }];
    else at(guide.pages, 0).moves = written.map(id => ({ of: guide.lists.push([guide.parts.indexOf('occ|' + id)]) - 1, start: 0, ms: 500, from: [0, 0, 9], to: [0, 0, 0], cart: 'own ' + id, name: 'Written name' }));
    openTestGuide(guide);
    let seen = 0;
    const failed: string[] = [];
    for (const moves of splits(own)) { seen++; const why = wrong(moves, written, set); if (why) failed.push(JSON.stringify(moves) + ' ' + why); }
    assert.deepEqual([seen, failed.length, failed.slice(0, 5)], [ways, 0, []], `with the name on ${set ? 'the set of ' : ''}${written.join(' and ')}`);
  }
});
