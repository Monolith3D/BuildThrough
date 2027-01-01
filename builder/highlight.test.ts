// Drive the real highlight pass across step boundaries with a clock and browser-boundary doubles. The
// camera tween and the bridge into a step both run while the cursor still rests at the end of the step being
// left, and the next step then lands at its start. A key the next step opens with must stay lit throughout.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import * as THREE from 'three';

globalThis.location = { search: '', pathname: '/studio.html' } as unknown as Location;
const { at } = await import('../core/checked.js');
const { guideOf, openTestGuide } = await import('../core/guide.support.ts');
const { CURSOR_STATE, setCursor } = await import('../core/state-cursor.js');
const { MODEL_STATE, setModel } = await import('../core/state-model.js');
const { setBuilderDocs } = await import('../core/state-builder-docs.js');
const { PLAYER_STATE, setPlayer } = await import('../core/state-player.js');
const { setSurfaces } = await import('../core/state-surfaces.js');

type Unit = { keys: string[]; win: [number, number] };
type HighlightApi = Pick<typeof import('./app-highlight.js'), 'rebuildUnits' | 'updateMoveHighlight' | 'clearMoveHighlight'>;

// Page 0 ends on a cable route and a clip, page 1 opens on the same route, page 2 starts on other parts,
// and page 2 runs on into its follow-up 3 with the same panel. The panel is in no cart. Page 4 is another stage.
const PAGES: Unit[][] = [
  [{ keys: ['occ|bracket'], win: [0, 500] }, { keys: ['route|cable', 'occ|clip'], win: [500, 1000] }],
  [{ keys: ['route|cable'], win: [0, 800] }, { keys: ['occ|tie'], win: [800, 1000] }],
  [{ keys: ['occ|panel'], win: [0, 1000] }],
  [{ keys: ['occ|panel', 'occ|screw'], win: [0, 1000] }],
  [{ keys: ['occ|screw'], win: [0, 1000] }],
];
const guide = guideOf(PAGES.map((units, index) => ({ id: String(index), stage: index < 4 ? 'S' : 'T', shows: units.flatMap(unit => unit.keys), ...(index === 3 ? { follows: true } : {}) })));
guide.pages.forEach((page, index) => {
  page.moves = at(PAGES, index).map(({ keys, win: [start, end] }) => ({ of: guide.lists.push(keys.map(key => guide.parts.indexOf(key))) - 1, start: 0, ms: end - start, from: [0, 0, 9], to: [0, 0, 0] }));
  page.order = page.moves.map(({ of }) => of);
});

let now = 0;
Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
const lit = new Map<string, number>();
const materials = new Map(PAGES.flat().flatMap(unit => unit.keys).map(key => [key, new THREE.MeshStandardMaterial({ name: key })]));
setModel('registry', new Map([...materials].map(([key, material]) => [key, { meshes: [{ material }] }])) as never);
openTestGuide(guide);
let isRewinding = false, pictures = 0, bomArrived = (): void => {};
const doubles: Record<string, (...args: never[]) => unknown> = {
  $: () => null, manualJobsActive: () => false, rewinding: () => isRewinding, displayedStep: (index: number) => index,
  invalidate: () => { pictures++; },
  onTrackerBomArrived: (listener: () => void) => { bomArrived = listener; },
  setPartHighlight: (material: THREE.MeshStandardMaterial, iv: number) => { if (iv > 0) lit.set(material.name, iv); else lit.delete(material.name); },
};
const STUBS: Record<string, string[]> = {
  '../core/appearance.js': ['setPartHighlight'], './app.js': ['$'], './app-frame-loop.js': ['invalidate', 'requestBuilderFrame'], './app-island.js': ['followInstructions', 'showInstruction'], '../core/part-mesh.js': ['takeOwnFinish', 'returnToSharedFinish'],
  './app-tracker.js': ['onTrackerBomArrived', 'trackerForgetDecorated', 'trackerIntroducedRows', 'trackerIsAssembly', 'trackerRowDecorate'],
  './app-playback.js': ['manualJobsActive', 'rewinding'], './app-stage-nav.js': ['displayedStep'],
};
Object.assign(globalThis, { highlightDoubles: doubles });
const stub = (names: string[]) => 'data:text/javascript,' + encodeURIComponent(names.map(name => `export const ${name}=(...a)=>globalThis.highlightDoubles.${name}?.(...a);`).join('\n'));
registerHooks({ resolve(specifier, context, next) {
  const names = context.parentURL?.includes('/builder/app-highlight.ts') ? STUBS[specifier] : undefined;
  return names ? { url: stub(names), shortCircuit: true } : next(specifier, context);
} });

let opened = 0;
async function stage() {
  now = 0; isRewinding = false; lit.clear(); setCursor('cur', 0); setCursor('t', 0); setSurfaces('builderPreview', true);
  setPlayer('hlUnits', []); setPlayer('manualJobs', []); setPlayer('_hlPrev', new Map()); setPlayer('_fade', new Map()); setPlayer('pvTrans', null); setPlayer('camTween', null);
  const api = await import(new URL(`./app-highlight.ts?stage=${String(++opened)}`, import.meta.url).href) as HighlightApi;
  const frame = (ms = 50) => { now += ms; api.updateMoveHighlight(); };
  const go = (index: number, t = 0) => { setCursor('cur', index); setCursor('t', t); api.rebuildUnits(); frame(0); };
  const steady = (key: string) => (lit.get(key) ?? 0) >= 0.5 && !PLAYER_STATE._fade.has(key);
  return { frame, go, steady, api };
}

test('a smart object the next step opens with stays lit through the camera tween and the bridge', async () => {
  const s = await stage();
  s.go(0);
  assert.ok(s.steady('occ|bracket'), 'the first unit lights at the start');
  setCursor('t', 0.7); s.frame();
  assert.ok(s.steady('route|cable') && s.steady('occ|clip'), 'the last unit lights while it runs');
  setCursor('t', 1);
  const seen: boolean[] = [];
  const watch = () => { seen.push(s.steady('route|cable')); };
  s.frame(); watch();
  setPlayer('camTween', {} as never);
  for (let i = 0; i < 4; i++) { s.frame(); watch(); }
  assert.equal(lit.has('occ|clip'), false, 'the clip does not continue and has faded out cleanly');
  setPlayer('camTween', null); setPlayer('pvTrans', {} as never);
  for (let i = 0; i < 4; i++) { s.frame(); watch(); }
  setPlayer('pvTrans', null);
  s.go(1); watch();
  for (let i = 0; i < 4; i++) { setCursor('t', CURSOR_STATE.t + 0.1); s.frame(); watch(); }
  assert.deepEqual(seen.filter(on => !on), [], 'the cable never fades at the end of the step, in the tween, in the bridge or on landing');
  assert.equal(lit.has('occ|tie'), false, 'the next step\'s later unit waits for its turn');
});

test('a standalone part stays lit into its linked step, and a part that does not continue fades', async () => {
  const s = await stage();
  s.go(1, 0.9);
  assert.ok(s.steady('occ|tie'), 'the step ends on the tie');
  setCursor('t', 1); setPlayer('camTween', {} as never);
  for (let i = 0; i < 4; i++) s.frame();
  assert.equal(lit.size, 0, 'nothing of the tie step continues into the panel step, so the tween runs unlit');
  setPlayer('camTween', null);
  s.go(2); setCursor('t', 1); s.frame();
  assert.ok(s.steady('occ|panel'), 'the panel holds at the end of its step');
  s.go(3);
  assert.ok(s.steady('occ|panel'), 'the linked step opens with the panel still lit');
  assert.equal(lit.has('occ|screw'), true, 'and lights the screw with it');
  setCursor('t', 1); s.frame(); s.frame(200);
  assert.equal(lit.size, 0, 'the last page of a stage holds nothing, though the next stage opens with the same screw');
});

test('leaving the stage or rewinding never leaves a held highlight lit', async () => {
  const s = await stage();
  s.go(0); setCursor('t', 1); s.frame();
  assert.ok(s.steady('route|cable'), 'the cable holds at the end of the step');
  s.api.clearMoveHighlight();
  setSurfaces('builderPreview', false);
  s.frame(); s.frame(200);
  assert.equal(lit.size, 0, 'clearing the highlight on the way out drops the hold');
  setSurfaces('builderPreview', true);
  s.go(1, 1);
  setCursor('t', 0.5); s.frame(); s.frame(200);
  assert.deepEqual([...lit.keys()], ['route|cable'], 'scrubbing back into the step shows only the unit running there');
  isRewinding = true;
  s.frame(); s.frame(200);
  assert.equal(lit.size, 0, 'rewinding drops active highlights cleanly');
});

test('a new picture is drawn only while the light changes', async () => {
  const s = await stage();
  s.go(0);
  const drawn = (ms: number): number => { const before = pictures; s.frame(ms); return pictures - before; };
  now = 170 * Math.PI * 2;
  s.frame(0);
  assert.equal(drawn(100), 1, 'the light rises');
  now = 170 * Math.PI * 1.2;
  s.frame(0);
  assert.equal(drawn(50), 0, 'it rests at its lowest');
  assert.ok(s.steady('occ|bracket'), 'and stays on');
});

test('an omitted occurrence has no playback stop or held highlight', async () => {
  const { BuildGuide } = await import('../core/guide.js'), { setGuide } = await import('../core/state-guide.js');
  const s = await stage();
  setGuide('OPEN', new BuildGuide(guide, { config: {}, has: () => true, quantities: new Map([['route|cable', 0], ['occ|clip', 0]]) }));
  try {
    s.go(0);
    assert.deepEqual(PLAYER_STATE.hlUnits.map(unit => unit.keys), [['occ|bracket']]);
    s.go(1);
    assert.deepEqual(PLAYER_STATE.hlUnits.map(unit => unit.keys), [['occ|tie']]);
  } finally { openTestGuide(guide); }
});

interface Drawn { className: string; textContent: string; dataset: Record<string, string>; children: Drawn[]; marked: boolean; append: (...own: Drawn[]) => void }
const drawnText = (el: Drawn): string => el.textContent || el.children.map(drawnText).join('');
/** The rows the step shows, drawn by the real label, count and row code into elements that only remember what they hold. */
function legend() {
  let rows: Drawn[] = [];
  const element = (textContent = ''): Drawn => {
    const el: Drawn & Record<string, unknown> = { className: '', textContent, dataset: {}, children: [], marked: false, append: (...own) => { el.children.push(...own); }, setAttribute: () => {}, removeAttribute: () => {} };
    return Object.assign(el, { classList: { add: () => {}, toggle: (name: string, on: boolean) => { if (name === 'named') el.marked = on; } } });
  };
  Object.assign(globalThis, { document: { createElement: () => element(), createTextNode: element } });
  doubles['$'] = () => ({ style: { setProperty: () => {} }, classList: { toggle: () => {} }, replaceChildren: (...own: Drawn[]) => { rows = own; }, querySelectorAll: () => rows });
  doubles['trackerIntroducedRows'] = () => [];
  return {
    rows: () => rows.map(row => row.children.slice(1).map(drawnText).join(' ')),
    marked: () => rows.flatMap((row, i) => row.marked ? [i] : []),
    close: () => { doubles['$'] = () => null; delete doubles['trackerIntroducedRows']; },
  };
}

test('the row of the last parts stays marked while only some of them go on into the next step', async () => {
  const s = await stage(), shown = legend(), seen: number[][] = [];
  try {
    s.go(0);
    assert.deepEqual([shown.rows().length, shown.marked()], [2, [0]]);
    setCursor('t', 0.7); s.frame(); seen.push(shown.marked());
    setCursor('t', 1); s.frame(); seen.push(shown.marked());
    setPlayer('camTween', {} as never); s.frame(); s.frame(200); seen.push(shown.marked());
    assert.equal(lit.has('occ|clip'), false, 'the clip has gone dark');
    setPlayer('camTween', null); setPlayer('pvTrans', {} as never); s.frame(); seen.push(shown.marked());
    assert.deepEqual(seen, [[1], [1], [1], [1]]);
    setPlayer('pvTrans', null);
    s.go(1); assert.deepEqual(shown.marked(), [0], 'then the row of the next step');
  } finally { shown.close(); }
});

test('the rows of a step count bought units once, named sets as they are said, and never less than one', async () => {
  const { setMatrix } = await import('../core/state-matrix.js'), { setConfiguration } = await import('../core/state-configuration.js');
  const bodies: Record<string, [comp: string, item: string, unit: string]> = {
    motorA: ['Lift motor', 'lift', 'lift:1'], screwA: ['Lift motor', 'lift', 'lift:1'], motorB: ['Lift motor', 'lift', 'lift:2'], screwB: ['Lift motor', 'lift', 'lift:2'],
    housingA: ['Fan housing', 'fan', 'fan:1'], rotorA: ['Fan rotor', 'fan', 'fan:1'], housingB: ['Fan housing', 'fan', 'fan:2'], rotorB: ['Fan rotor', 'fan', 'fan:2'],
    railX: ['Rail_300mm__X', 'railX', 'railX:1'], railY: ['Rail_300mm__Y', 'railY', 'railY:1'],
    bolt: ['M3x8 SHCS', 'bolt', 'bolt:1'], jig: ['Drill jig', '', ''],
  };
  const ids = Object.keys(bodies), entries = Object.entries(bodies), before = MODEL_STATE.registry;
  const s = await stage(), shown = legend();
  setModel('registry', new Map(entries.map(([id, [comp]]) => ['occ|' + id, { name: comp, comp, occId: id, meshes: [] }])) as never);
  setModel('MANIFEST', { main: { parts: entries.map(([occId, [name, componentId]]) => ({ occId, name, componentId })) } });
  setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [{ id: 'all', name: 'All', section: 'all', cells: {}, occurrences: ids.map(id => 'occ|' + id) }] });
  setConfiguration('treeCfg', {});
  const rule = (more: number, name: string) => ({ mm: `height + ${String(more)}`, name: '{mm}mm ' + name });
  const list = () => { setBuilderDocs('_deliv', { bom: {
    schemaVersion: 2, data: Object.entries({ lift: 'Lift motor', fan: 'Cooling fan', bolt: 'M3x8 SHCS', railX: 'Rail X', railY: 'Rail Y' }).map(([componentId, name]) => ({ name, componentId, category: 'Parts' })),
    occurrences: Object.fromEntries(entries.flatMap(([id, [, item, unit]]) => item ? [[id, { item, unit }]] : [])),
    rules: { sized: { at: { height: 200 }, bought: { 'Lift motor': rule(50, 'lift motor'), 'Rail X': rule(100, 'rail'), 'Rail Y': rule(200, 'rail') } } },
  } }); };
  const rowsOf = (windows: string[][], more: { set?: string[]; name?: string; names?: string[] } = {}): string[] => {
    const own = guideOf([{ id: 'fit', stage: 'S', shows: ids.map(id => 'occ|' + id), moving: windows.flat().map(id => 'occ|' + id) }]), page = at(own.pages, 0), of = (parts: string[]) => own.lists.push(parts.map(id => ids.indexOf(id))) - 1;
    page.moves = windows.map((parts, i) => ({ of: of(parts), start: i * 500, ms: 500, from: [0, 0, 9], to: [0, 0, 0], ...(more.names?.[i] ?? more.name ? { cart: 'own' + String(more.names ? i : ''), name: more.names?.[i] ?? more.name } : {}) }));
    page.order = page.moves.map(move => move.of);
    if (more.set) page.sets = [{ id: 'set', name: 'Fans', of: of(more.set) }];
    openTestGuide(own);
    s.go(0);
    return shown.rows();
  };
  try {
    list();
    const fans = ['housingA', 'rotorA', 'housingB', 'rotorB'], crossed = [['housingA', 'rotorB'], ['rotorA', 'housingB']];
    assert.deepEqual(rowsOf([['motorA'], ['screwA']]), ['1x 250mm lift motor'], 'one unit in two windows');
    assert.deepEqual(rowsOf([['motorA', 'screwA'], ['motorB', 'screwB']]), ['2x 250mm lift motor']);
    assert.deepEqual(rowsOf([['motorA', 'motorB'], ['screwA', 'screwB']]), ['2x 250mm lift motor'], 'two units that each move in both windows');
    assert.deepEqual(rowsOf([['motorA'], ['motorB'], ['screwA'], ['screwB']]), ['2x 250mm lift motor']);
    assert.deepEqual(rowsOf([['housingA', 'rotorA'], ['housingB', 'rotorB']]), ['2x Cooling fan'], 'units of different bodies');
    assert.deepEqual(rowsOf(crossed), ['2x Cooling fan'], 'also when each window has a body of both');
    assert.deepEqual(rowsOf([['railX', 'railY']]), ['1x 2 parts'], 'two bought sizes of one CAD name');
    assert.deepEqual(rowsOf([['railX'], ['railY']]), ['1x 300mm rail', '1x 400mm rail']);
    assert.deepEqual([rowsOf([['housingA'], ['rotorA']]), PLAYER_STATE.hlUnits.map(({ keys, win }) => [keys, win])], [['1x Cooling fan'], [[['occ|housingA'], [0, 500]], [['occ|rotorA'], [500, 1000]]]], 'one unit whose bodies are called differently and move one after the other');
    s.frame(); assert.deepEqual(shown.marked(), [0]);
    setCursor('t', 0.7); s.frame(); assert.deepEqual([shown.marked(), [...lit.keys()].length], [[0], 0], 'the row is lit in both windows');
    assert.deepEqual(rowsOf([['housingA'], ['housingB'], ['rotorA'], ['rotorB']]), ['2x Cooling fan']);
    assert.deepEqual(rowsOf([['housingA'], ['bolt'], ['rotorA']]), ['1x Cooling fan', '1x M3x8 SHCS'], 'also with another part in between');
    assert.deepEqual(rowsOf([['motorA'], ['bolt'], ['screwA'], ['motorB']]), ['1x 250mm lift motor', '1x M3x8 SHCS', '1x 250mm lift motor'], 'and a second unit after it starts its own row');
    const marks = (windows: string[][]): number[][] => windows.map((_, i) => { setCursor('t', (i + 0.5) / windows.length); s.frame(); return shown.marked(); });
    const mixedUp = [['housingA'], ['bolt'], ['housingB'], ['rotorA'], ['rotorB']], together = [['housingA'], ['bolt'], ['housingB'], ['rotorA', 'rotorB']];
    assert.deepEqual([rowsOf(mixedUp), marks(mixedUp)], [['1x Cooling fan', '1x M3x8 SHCS', '1x Cooling fan'], [[0], [1], [2], [0], [2]]], 'each rotor belongs to the row of its own fan');
    assert.deepEqual([rowsOf(together), marks(together)], [['1x Cooling fan', '1x M3x8 SHCS', '1x Cooling fan'], [[0], [1], [2], [0, 2]]], 'and one move with both rotors marks both rows');
    assert.deepEqual([rowsOf([['bolt', 'jig']]), rowsOf([['bolt'], ['jig']]), rowsOf([['jig'], ['bolt']]), rowsOf([['jig']])], [['1x M3x8 SHCS'], ['1x M3x8 SHCS'], ['1x M3x8 SHCS'], ['1x Drill jig']], 'a body the list leaves out has a row only in a step without bought parts');
    assert.deepEqual([rowsOf([['housingA', 'bolt'], ['rotorA']]), marks([['housingA', 'bolt'], ['rotorA']])], [['1x 2 parts'], [[0], [0]]], 'a unit that is already counted among others is not counted again');
    assert.deepEqual([rowsOf([['bolt'], ['jig']], { name: 'Bolt and jig' }), marks([['bolt'], ['jig']])], [['1x Bolt and jig'], [[0], [0]]], 'a left-out body whose move has the name of a row marks that row');
    assert.deepEqual([rowsOf([['jig', 'motorA', 'motorB']], { name: 'Beam' }), rowsOf([['jig', 'bolt']], { set: ['jig', 'bolt'] })], [['1x Beam'], ['1x Fans']], 'a name for a left-out body together with its bought parts is the name of all of them, once');
    const fixture = [['bolt'], ['jig'], ['housingA']];
    assert.deepEqual([rowsOf(fixture, { names: ['', 'Hold with the jig', ''] }), marks(fixture)], [['1x M3x8 SHCS', '1x Hold with the jig', '1x Fan housing'], [[0], [1], [2]]], 'and has its own row when only the guide says that name');
    assert.deepEqual([rowsOf(fixture, { names: ['', 'M3x8 SHCS', ''] }), marks(fixture)], [['1x M3x8 SHCS', '1x Fan housing'], [[0], [0], [1]]]);
    assert.deepEqual(rowsOf([['housingA'], ['rotorA']], { names: ['Left housing', 'Left rotor'] }), ['1x Left housing + Left rotor'], 'two names the guide wrote for one unit stay, in one row');
    assert.deepEqual(rowsOf([['housingA'], ['rotorA']], { names: ['Left housing', ''] }), ['1x Left housing'], 'a body without a name goes with its unit');
    assert.deepEqual(rowsOf([['rotorA', 'bolt'], ['housingA']], { names: ['', 'Left fan'] }), ['1x Left fan', '1x M3x8 SHCS']);
    assert.deepEqual(rowsOf(crossed, { set: fans }), ['1x Fans'], 'a set in two windows, each with a body of both units, is one set');
    assert.deepEqual(rowsOf([fans], { set: fans }), ['1x Fans']);
    assert.deepEqual(rowsOf([['motorA'], ['screwA']], { name: 'Left motor' }), ['1x Left motor'], 'a name of the guide counts its units');
    setBuilderDocs('_deliv', null);
    assert.deepEqual(rowsOf([['motorA', 'screwA'], ['motorB']]), ['3x Lift motor'], 'without a parts list every body counts');
    const [unit] = PLAYER_STATE.hlUnits;
    doubles['manualJobsActive'] = () => true;
    setPlayer('manualJobs', [{ step: 0, keys: unit?.keys, highlightKeys: unit?.keys, win: unit?.win, name: unit?.name }] as never);
    list();
    bomArrived();
    assert.deepEqual(shown.rows(), ['2x 250mm lift motor'], 'and the list that arrives late corrects the row');
    s.frame();
    assert.deepEqual(shown.marked(), [0], 'which stays marked for the part that is being moved');
  } finally {
    doubles['manualJobsActive'] = () => false;
    setPlayer('manualJobs', []);
    shown.close();
    setModel('registry', before);
    setBuilderDocs('_deliv', null);
    openTestGuide(guide);
  }
});
