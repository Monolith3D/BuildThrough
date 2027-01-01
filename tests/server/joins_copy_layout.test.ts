// How a copies step lays out the copies it draws for the camera that shows them: in the shape that frames them largest,
// on the side where none flies through or lands left of the unit that was taught. Long parts lying across the screen
// stack into one line, compact parts take the grid nearest to the frame. The spacing stays as authored.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COPY_PREFIX, copyRows } from '../../core/copies.ts';
import type { GuideCopy } from '../../core/guide.ts';
import { coverViewName, gizmoView, gizmoViews, viewTurn, type GizmoFace } from '../../core/gizmo-views.ts';
import { benchUp, fromBelowBench } from '../../server/frames/propose_cameras.ts';
import { must, numAt } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { builderCamera, fitExtent, screenShift, translatedFitDistance, viewBasis } from '../../server/joins/framing.ts';
import { commonLongSide, copyGridFor, copyGridStats, longSide, type CopyGrid, type CopyLayout } from '../../server/joins/guide.ts';
import { normalizeChapters, normalizeStepPresentation, type Problem } from '../../server/joins/model.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { besideView } from '../../server/joins/views.ts';
import { bare, box, design, type Json, modelOf, type Part, place, played, projectFile } from './joins_boxes.support.ts';

const view = (name: string): number[] => must(gizmoView(name), name);
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Where copy n (1 to copies) of a grid stands from the unit (slot 1). */
const copyAt = (g: CopyGrid, n: number): Vec3 => { const c = n % g.columns, r = Math.floor(n / g.columns); return [0, 1, 2].map(i => numAt(g.offset, i) * c + numAt(g.rowOffset, i) * r) as Vec3; };
/** Every copy's offset on the screen of a view: right and up. */
const onScreen = (g: CopyGrid, copies: number, q: number[]): [number, number][] => { const { right, up } = viewBasis(q); return Array.from({ length: copies }, (_, k) => { const o = copyAt(g, k + 1); return [dot(o, right), dot(o, up)]; }); };
/** The Builder fit's distance for a unit box and its copies: the smaller, the larger the copies in the 4:3 frame. */
const fitOf = (g: CopyGrid, copies: number, unit: Vec3, q: number[]): number => {
  const corners = [0, ...Array.from({ length: copies }, (_, k) => k + 1)].flatMap(n => { const o = n ? copyAt(g, n) : [0, 0, 0]; return Array.from({ length: 8 }, (_, k) => [0, 1, 2].map(i => numAt(o, i) + ((k >> i) & 1 ? 1 : -1) * numAt(unit, i) / 2) as Vec3); });
  return must(builderCamera(corners, q), 'fit').dist;
};

// A rail lying along CAD X on the floor, its copies stepping across it along -Y or along it: the default grid's axes.
const rail = (length: number, gap = 15): CopyLayout => ({ axes: [[0, -1, 0], [1, 0, 0]], steps: [20 + gap, length + gap], unit: [length, 20, 20], gap, parts: [] });

test('eight long rails seen across the frame stack into one line, each spanning it, not a three by three grid', () => {
  // From the front edge above, the rail runs across the screen.
  const q = view('FRONT+TOP');
  const chosen = must(copyGridFor(rail(283), 7, q), 'grid');
  const line = onScreen(chosen, 7, q);
  // One line: every copy steps across the rail only (along -Y or +Y), never along its length.
  for (let n = 1; n <= 7; n++) assert.equal(copyAt(chosen, n)[0], 0, JSON.stringify(chosen));
  assert.equal(chosen.rows * Math.min(chosen.columns, 8) >= 8 && (chosen.rows === 1 || chosen.columns === 1), true, JSON.stringify(chosen));
  // Down the screen, below the rail: none left of it, none above it.
  assert.ok(line.every(([x, y]) => Math.abs(x) < 1e-3 && y < 0), JSON.stringify(line));
  assert.equal(chosen.left + chosen.overlapping, 0);
  // Straight from the front, where the rails' depth does not show, no copy's rows meet the rail's at all.
  assert.equal(must(copyGridFor(rail(283), 7, view('FRONT')), 'grid').crossing, 0);
  // Each copy far larger than in the grid the compiler laid out before (3 by 3, columns across the rail).
  const before: CopyGrid = { offset: [0, -35, 0], rowOffset: [298, 0, 0], columns: 3 };
  assert.ok(chosen.dist < 0.5 * fitOf(before, 7, [283, 20, 20], q), JSON.stringify({ chosen: chosen.dist, before: fitOf(before, 7, [283, 20, 20], q) }));
  // Four side verticals the same: one line of four, not two by two.
  const four = must(copyGridFor(rail(283), 3, q), 'grid');
  assert.ok(four.rows === 1 || four.columns === 1, JSON.stringify(four));
  for (let n = 1; n <= 3; n++) assert.equal(copyAt(four, n)[0], 0, JSON.stringify(four));
  // Every size plays one layout: a longer rail chooses the same, written with its own steps.
  const longer = must(copyGridFor(rail(383), 7, q), 'grid');
  assert.deepEqual([longer.columns, longer.offset.map(Math.sign), longer.rowOffset.map(Math.sign)], [chosen.columns, chosen.offset.map(Math.sign), chosen.rowOffset.map(Math.sign)]);
});

test('a long rail standing up the screen lines its copies up side by side to its right', () => {
  // From the right edge, the rail along X runs up the screen and the default grid's -Y to the screen's left: its copies
  // go across it, to the right.
  const q = view('RIGHT+TOP');
  const chosen = must(copyGridFor(rail(283), 3, q), 'grid');
  const line = onScreen(chosen, 3, q);
  assert.ok(line.every(([x]) => x > 0), JSON.stringify({ chosen, line }));
  assert.equal(chosen.left + chosen.crossing, 0);
});

test('compact parts take the grid whose outline frames them largest, every copy to the right of the unit', () => {
  const cube: CopyLayout = { axes: [[0, -1, 0], [1, 0, 0]], steps: [80, 80], unit: [65, 65, 40], gap: 15, parts: [] };
  for (const name of ['FRONT+TOP', 'BACK+TOP', 'FRONT+RIGHT+TOP', 'BACK+LEFT+TOP']) {
    const q = view(name);
    const chosen = must(copyGridFor(cube, 7, q), name);
    // No single line of eight: the frame is 4:3.
    assert.ok(chosen.rows > 1 && chosen.columns > 1, `${name} ${JSON.stringify(chosen)}`);
    // No shape the grid could take frames the copies more than COPY_SIDE_SLACK larger.
    for (const columns of [2, 3, 4]) for (const along of [0, 1] as const) {
      const other: CopyGrid = { offset: cube.axes[along].map(v => v * 80) as Vec3, rowOffset: cube.axes[along === 0 ? 1 : 0].map(v => v * 80) as Vec3, columns };
      assert.ok(chosen.dist <= 1.25 * fitOf(other, 7, cube.unit, q) + 1e-6, `${name} ${columns}`);
    }
    // Every copy right of the unit or straight below it: the bridge flies them in from the right past nothing.
    assert.equal(chosen.left, 0, `${name} ${JSON.stringify(chosen)}`);
    assert.ok(onScreen(chosen, 7, q).every(([x]) => x > -1e-6), name);
  }
});

test('a pair of long units lies side by side and level across the screen, though the step before was seen from a corner', () => {
  const holder: CopyLayout = { axes: [[1, 0, 0], [0, -1, 0]], steps: [24, 114], unit: [14, 104, 30], gap: 10, parts: [] };
  for (const name of ['FRONT+RIGHT+TOP', 'BACK+LEFT+TOP', 'RIGHT+TOP']) assert.equal(copyAt(must(copyGridFor(holder, 1, view(name)), name), 1)[1], 0, `${name}: by the long side`);
  for (const [count, unit] of [[4, [50, 100, 30]], [6, [50, 100, 30]], [8, [14, 104, 30]]] as const) {
    const grid = must(copyGridFor({ ...holder, unit: [...unit] }, count - 1, view('FRONT+RIGHT+TOP')), 'grid');
    for (let k = 1; k < count; k++) assert.equal(copyAt(grid, k)[1], 0, `${count} in one line, never end to end`);
  }
  const tall = { ...holder, unit: [28, 44, 45] as Vec3 };
  assert.deepEqual([longSide(holder), longSide(tall), longSide({ ...holder, unit: [30, 30, 5] })], [1, null, null], 'only a unit that lies long has a long side');
  const model = railsOf(2, 'FRONT+RIGHT+TOP'), copy = copyOf(model), seen = played(model).pages.map(page => viewTurn(must(page.view(), 'its view'))), { right, up } = viewBasis(seen[1] ?? null);
  assert.deepEqual([copyAt(gridOf(copy), 1).map(Math.abs), Math.abs(dot([1, 0, 0], right)) > 0.99, Math.abs(dot([1, 0, 0], up)) < 0.02, seen[0]], [[0, 30, 0], true, true, view('FRONT+RIGHT+TOP')]);
  const kept = railsOf(2, 'FRONT+RIGHT+TOP', { offset: [0, -55, 0], rowOffset: [350, 0, 0], columns: 2 });
  assert.deepEqual(viewTurn(must(played(kept).pages[1]?.view(), 'its view')), view('FRONT+RIGHT+TOP'), 'a layout its author wrote keeps its view');
  const flat = railsOf(2, 'FRONT+RIGHT+TOP');
  Object.assign(must(flat.graph.presentation.steps?.['drill']?.camera, 'its camera'), { projection: 'orthographic', approved: { said: 'Show the rails flat', on: '2026-12-31' } });
  assert.deepEqual(played(flat).pages.map(page => viewTurn(must(page.view(), 'its view'))), [0, 1].map(() => view('FRONT+RIGHT+TOP')), 'a flat view is only the one that was approved');
});

test('from every view above the bench, on every face, long units lie side by side, each in sight and none end to end', () => {
  const faces: GizmoFace[] = ['BOTTOM', 'TOP', 'LEFT', 'RIGHT', 'FRONT', 'BACK'], basis: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const units = [[14, 104, 30], [104, 14, 30], [50, 100, 30], [20, 300, 20]] as const;
  for (const [f, face] of faces.entries()) {
    const up = benchUp(face), high = up.findIndex(v => Math.abs(v) > 0.5), [first = 0, second = 1] = [0, 1, 2].filter(i => i !== high);
    for (const [n, { name, r }] of gizmoViews().entries()) {
      if (fromBelowBench(r, up)) continue;
      const [wide, long, tall] = must(units[(n + f) % units.length], 'unit'), copies = numAt([1, 3, 7], n % 3), unit: Vec3 = [0, 0, 0], [gap, spaced] = must(([[10, false], [10, true], [0, true], [60, true]] as const)[(n >> 2) % 4], 'gap'); unit[first] = wide; unit[second] = long; unit[high] = tall;
      const layout: CopyLayout = { axes: [must(basis[first], 'axis'), must(basis[second], 'axis')], steps: [wide + gap, long + gap], unit, gap, ...(spaced ? { spaced } : {}), parts: [] };
      const seen = viewTurn(besideView({ r }, [{ layout, copies }], face)), grid = must(copyGridFor(layout, copies, seen), name), told = `${face} ${name} ${unit.join('x')} ${copies} at ${spaced ? 'a written ' : ''}${gap}`;
      assertLevelRow(grid, copies, unit, seen, told);
      assert.deepEqual([grid.beside, grid.overlapping, fromBelowBench(seen, up)], [true, 0, false], told);
      if (spaced) assert.equal(Math.max(...copyAt(grid, 1).map(Math.abs)), Math.min(wide, long) + gap, told);
    }
  }
});

test('a page turns for its long side only when every unit on it has the same one, and a written gap stays as written', () => {
  const lies = (unit: Vec3, more: Partial<CopyLayout> = {}): CopyLayout => ({ axes: [[1, 0, 0], [0, -1, 0]], steps: [numAt(unit, 0) + 10, numAt(unit, 1) + 10], unit, gap: 10, parts: [], ...more });
  const along = lies([14, 104, 30]), across = lies([104, 14, 30]);
  assert.deepEqual([[along], [along, along], [along, across], [along, lies([30, 30, 5])], [along, lies([14, 104, 30], { authored: { offset: [0, -55, 0], rowOffset: [350, 0, 0], columns: 2 } })], []].map(own => commonLongSide(own)), [[0, -1, 0], [0, -1, 0], null, null, null, null]);
  const corner = view('RIGHT+TOP'), gaps = (layout: CopyLayout): number[] => copyAt(must(copyGridFor(layout, 1, corner), 'grid'), 1).flatMap((n, i) => n ? [Math.abs(n) - numAt(layout.unit, i)] : []);
  assert.ok(numAt(gaps(along), 0) > 10, 'the next one is moved further until both are seen');
  assert.deepEqual(gaps({ ...along, spaced: true }), [10]);
});

test('the fit of a grid read from the unit\'s extent is the Builder fit of every placed point', () => {
  let seed = 3; const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const points = Array.from({ length: 40 }, () => [rnd() * 80 - 40, rnd() * 30 - 15, rnd() * 60 - 30] as Vec3);
  for (const name of ['HOME', 'FRONT+TOP', 'BACK+LEFT+TOP', 'RIGHT+TOP']) {
    const q = view(name), extent = must(fitExtent(points, q), name);
    const offsets = Array.from({ length: 9 }, (_, k) => [(k % 3) * 95, -Math.floor(k / 3) * 45, 0] as Vec3);
    const placed = offsets.flatMap(o => points.map(p => [p[0] + o[0], p[1] + o[1], p[2] + o[2]] as Vec3));
    const want = must(builderCamera(placed, q), name).dist, got = translatedFitDistance(extent, offsets.map(o => screenShift(o, q)));
    assert.ok(Math.abs(got - want) < 1e-9 * want, `${name}: ${got} != ${want}`);
  }
});

test('a large copies step searches with bounded crossing work and every size reuses the memoized shape', () => {
  // 63 copies of a 30-part unit: the unbounded search took 11 to 18 s. Counting searches and crossing checks
  // guards that regression without timing a busy machine.
  let seed = 7; const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const parts = Array.from({ length: 30 }, () => { const c = [rnd() * 60 - 30, rnd() * 60 - 30, rnd() * 10 - 5], h = [2 + rnd() * 8, 2 + rnd() * 8, 1 + rnd() * 3]; return { min: c.map((v, i) => v - numAt(h, i)) as Vec3, max: c.map((v, i) => v + numAt(h, i)) as Vec3 }; });
  const plate = (step: number): CopyLayout => ({ axes: [[0, -1, 0], [1, 0, 0]], steps: [step, step], unit: [70, 70, 15], gap: 15, parts });
  copyGridFor(plate(85), 15, view('TOP'));
  for (const name of ['HOME', 'FRONT+TOP', 'BACK+LEFT+TOP']) {
    const before = copyGridStats();
    const chosen = must(copyGridFor(plate(85), 63, view(name)), name);
    const afterFirst = copyGridStats();
    assert.equal(afterFirst.searches, before.searches + 1, `${name} searches once`);
    assert.ok(afterFirst.crossingChecks - before.crossingChecks < 4000, `${name} pruned crossing checks (${afterFirst.crossingChecks - before.crossingChecks})`);
    const sized = must(copyGridFor(plate(120), 63, view(name)), name);
    const afterSized = copyGridStats();
    assert.equal(afterSized.searches, afterFirst.searches, `${name} reuses memoized shape without searching again`);
    assert.equal(afterSized.hits, afterFirst.hits + 1, `${name} records a memo hit`);
    assert.equal(afterSized.crossingChecks, afterFirst.crossingChecks, `${name} runs zero crossing checks on a memo hit`);
    assert.deepEqual([sized.columns, sized.offset.map(Math.sign), sized.rowOffset.map(Math.sign)], [chosen.columns, chosen.offset.map(Math.sign), chosen.rowOffset.map(Math.sign)]);
    assert.equal(Math.max(...sized.offset.map(Math.abs), ...sized.rowOffset.map(Math.abs)), 120);
  }
});

// Rails lying along CAD X on the floor, each drilled: the first is taught, the others are shown done.
projectFile('face_groups.json', { format: 'monolith-face-groups-v1', groups: { fg_top: { geometry: 'geo_rail', mesh: 0, ranges: [[0, 4]] } } });
function railsOf(count: number, seen: string, layout?: Json, cover?: unknown, { size = [300, 20, 20], ...step }: Json & { size?: Vec3 } = {}): GraphModel {
  const parts = Array.from({ length: count }, (_, i): Part => ({ id: `rail${i}`, name: 'rail', at: [0, i * 100, 10], size })), problems: Problem[] = [];
  const drill = normalizeStepPresentation({ camera: { view: seen, reason: 'The rail lies across the frame' }, ...(layout ? { layout } : {}), ...step }, 'drill', problems);
  const model = modelOf(design(parts), [{ id: 'drill', verb: 'prepare', chapter: 'Drill the rails', base: { part: { name: 'rail' } }, operations: [{ id: 'top', faces: [{ part: { name: 'rail' }, groups: ['fg_top'] }] }] }], { drill });
  if (cover) model.graph.presentation.chapters = normalizeChapters({ 'Drill the rails': { cover } }, problems);
  assert.deepEqual(problems, []);
  return model;
}
const copyOf = (model: GraphModel): GuideCopy => must(played(model).guide.copies[0], 'the copies');
const gridOf = ({ offset, rowOffset, columns }: GuideCopy): CopyGrid => ({ offset, rowOffset: must(rowOffset, 'rows'), columns: must(columns, 'columns') });

test('a copies step is laid out for the view it shows, which is that of the step before it', () => {
  const model = railsOf(8, 'FRONT+TOP'), copy = copyOf(model), grid = gridOf(copy), page = must(played(model).pages[1], 'the copies step');
  assert.deepEqual([copy.copies, viewTurn(must(page.view(), 'its view'))], [7, view('FRONT+TOP')]);
  assert.ok(onScreen(grid, 7, view('FRONT+TOP')).every(([x, y]) => Math.abs(x) < 1e-3 && y < 0), 'one line below the first');
  assert.deepEqual(Array.from({ length: 7 }, (_, i) => copyAt(grid, i + 1).map(Math.abs)), Array.from({ length: 7 }, (_, i) => [0, 30 * (i + 1), 0]), 'the width of a rail and the 10 mm gap apart');
});

/** How a copies row lands on the screen: its long side level and in full length, and each unit straight above or below the one before it, clear of most of it. */
function assertLevelRow(grid: CopyGrid, copies: number, unit: Vec3, q: number[], told: string): void {
  const { right, up } = viewBasis(q), at = unit.indexOf(Math.max(...unit)), tall = unit.reduce((sum, mm, i) => sum + mm * Math.abs(numAt(up, i)), 0), spots = [[0, 0], ...onScreen(grid, copies, q)];
  assert.ok(Math.abs(numAt(right, at)) > 0.98 && Math.abs(numAt(up, at)) < 0.02, `${told}: the long side runs across the screen`);
  for (let k = 1; k <= copies; k++) {
    const [x, y] = [0, 1].map(i => numAt(must(spots[k], 'spot'), i) - numAt(must(spots[k - 1], 'spot'), i));
    assert.ok(Math.abs(must(x, 'x')) < 0.02 * Math.abs(must(y, 'y')) + 0.01 && Math.abs(must(y, 'y')) > 0.75 * tall - 0.01, `${told}: copy ${k} is ${x} across and ${y} along the screen from the one before it, each ${tall} high`);
  }
}
const pageView = (model: GraphModel, page: number): number[] => viewTurn(must(must(played(model).pages[page], 'page').view(), 'its view'));

test('rails seen from their end or from a low corner turn until they lie level and apart on the screen', () => {
  for (const seen of ['RIGHT', 'FRONT+RIGHT', 'FRONT', 'RIGHT+TOP', 'TOP']) for (const count of [2, 5]) {
    const model = railsOf(count, seen);
    assertLevelRow(gridOf(copyOf(model)), count - 1, [300, 20, 20], pageView(model, 1), `${seen} ${count}`);
    assert.deepEqual(pageView(model, 0), view(seen), 'the step that teaches the first one keeps its view');
  }
});

test('a gap its author wrote is kept by looking from where it shows, never by laying the units end to end', () => {
  for (const [gap, seen] of [[10, 'FRONT+RIGHT+TOP'], [0, 'FRONT+RIGHT+TOP'], [10, 'RIGHT'], [60, 'HOME']] as const) {
    const model = railsOf(2, seen, undefined, undefined, { size: [104, 14, 30], spacing: gap }), grid = gridOf(copyOf(model));
    assert.deepEqual(copyAt(grid, 1).map(Math.abs), [0, 14 + gap, 0], `${seen}: the written ${gap} mm`);
    assertLevelRow(grid, 1, [104, 14, 30], pageView(model, 1), `${seen} ${gap} mm`);
  }
});

test('a picture of the copies with only a zoom is taken from where the copies are finally seen, a written direction stays', () => {
  const coverOf = (cover: Json): [unknown, unknown] => {
    const page = must(played(railsOf(2, 'FRONT', undefined, { join: 'drill', scene: 'copies' }, { camera: { view: 'FRONT', reason: 'The rail lies across the frame', cover } })).pages[1], 'the copies step');
    assert.equal(page.page.tile, true);
    return [page.view(true), page.view()];
  };
  const [zoomed, seen] = coverOf({ zoom: 0.9 }), turn = viewTurn(must(seen as { r: never }, 'its view'));
  assert.notDeepEqual(turn, view('FRONT'), 'the rails are behind each other from the front');
  assert.deepEqual(zoomed, { r: turn, z: 0.9 });
  assert.deepEqual(coverOf({ view: 'FRONT', zoom: 0.9 })[0], { r: view('FRONT'), z: 0.9 });
});

/** The copies step as a chapter picture: what its compile complains about, and where the copies and their picture are seen from. */
function pictured(seen: string, size: Vec3, cover?: Json, step: Json = {}, rests?: GizmoFace): { codes: string[]; view: number[]; grid: CopyGrid } {
  const model = railsOf(2, seen, undefined, { join: 'drill', scene: 'copies' }, { size, camera: { view: seen, reason: 'The rail lies across the frame', ...(cover ? { cover } : {}) }, ...step });
  if (rests) must(model.graph.joins[0], 'join').rests = { face: rests, reason: 'It lies on this side' };
  const { guide, errors } = compileGraph(model), page = must(guide.pages[1], 'the copies step');
  assert.equal(page.tile, true);
  return { codes: errors.map(({ code }) => code), view: viewTurn(must(page.view, 'its view')), grid: gridOf(must(guide.copies[0], 'the copies')) };
}

test('copies that turn for a chapter picture turn to a view the picture may have', () => {
  for (const cover of [undefined, { zoom: 0.9 }]) {
    const { codes, view: turned, grid } = pictured('BACK', [104, 14, 30], cover, { spacing: 10 });
    assert.deepEqual([codes, copyAt(grid, 1).map(Math.abs)], [[], [0, 24, 0]], JSON.stringify(cover));
    assertLevelRow(grid, 1, [104, 14, 30], turned, 'from above');
  }
});

test('no view a guide can write for its copies makes their chapter picture fail where that view alone did not', () => {
  const units: [Vec3, boolean][] = [[[104, 14, 30], true], [[14, 104, 30], true], [[100, 100, 5], false], [[300, 20, 20], true], [[20, 20, 120], false]], faces = [undefined, 'TOP', undefined, 'LEFT', 'RIGHT', 'FRONT', 'BACK'] as const;
  for (const [n, { name, r }] of gizmoViews().entries()) for (const [c, cover] of [undefined, { zoom: 0.9 }, { view: 'FRONT' }].entries()) {
    const [size, long] = must(units[(n + c) % units.length], 'unit'), rests = faces[n % faces.length], gap = [undefined, 0, 10][(n >> 1) % 3], told = `${name} ${size.join('x')} on ${rests ?? 'the floor'}, gap ${gap ?? 'free'}, ${JSON.stringify(cover) ?? 'no cover'}`;
    const { codes, view: turned, grid } = pictured(name, size, cover, gap === undefined ? {} : { spacing: gap }, rests), square = !!cover?.view || !!coverViewName({ r });
    if (square) assert.ok(!codes.includes('COVER_NOT_SQUARE'), told);
    if (rests && rests !== 'TOP') continue;
    if (long) assertLevelRow(grid, 1, size, turned, told); else assert.deepEqual(turned, view(name), told);
  }
});

const authored = { offset: [0, -55, 0], rowOffset: [350, 0, 0], columns: 2 };
test('a grid or a single row its author wrote is kept as written, whatever the view', () => {
  for (const seen of ['TOP', 'RIGHT+TOP']) {
    assert.deepEqual(gridOf(copyOf(railsOf(4, seen, authored))), authored);
    const line = copyOf(railsOf(4, seen, { ...authored, columns: 0 }));
    assert.deepEqual([line.offset, line.columns, line.rowOffset], [authored.offset, undefined, undefined]);
  }
  for (const layout of [{ ...authored, offset: [0, -5, 0] }, { ...authored, offset: [0, -55, 1] }]) assert.deepEqual(compileGraph(railsOf(4, 'TOP', layout)).errors.map(p => p.code), ['COPY_LAYOUT_INVALID'], 'copies in each other or off the bench');
  for (const layout of [{ ...authored, columns: -1 }, { ...authored, offset: [0, 0, 0] }, { ...authored, rowOffset: [0, 0, NaN] }]) { const problems: Problem[] = []; normalizeStepPresentation({ layout }, 'drill', problems); assert.ok(problems.some(p => p.code === 'BAD_SHAPE')); }
});

test('a chapter can take the finished copies for its picture', () => {
  assert.deepEqual(played(railsOf(4, 'TOP', authored, { join: 'drill', scene: 'copies' })).pages.map(page => [page.id, page.page.tile ?? false]), [['js_drill', false], ['js_drill_copies', true]]);
});

test('each build has the number of copies it needs, on the same page, and none where it has one unit', () => {
  const units = [0, 1, 2].flatMap(n => [box(`pad${n}`, 'pad', n * 100), box(`washer${n}`, 'washer', n * 100, 10)]), sizes = ['one', 'two', 'three'];
  const model = modelOf(design(units, sizes.map((size, n) => ({ params: { size }, parts: units.slice(0, 2 * n + 2).map(({ id }) => id) }))), [{ id: 'pads', chapter: 'Pads', base: { part: { name: 'pad' } }, inputs: [{ part: { name: 'washer' }, how: place('+z', 20) }] }]);
  const own = (size: string) => { const open = played(model, size); return [open.guide.copies.filter(({ id }) => open.holds(COPY_PREFIX + id)).map(({ copies }) => copies), open.pages.flatMap(page => copyRows(page, () => 'Pad').map(({ count }) => count))]; };
  assert.deepEqual(sizes.map(own), [[[], []], [[1], ['1x']], [[2], ['2x']]]);
});

test('a repeated unit whose body differs per build is copied once, as far apart as the larger body needs', () => {
  // Two drives in each build, on a small or a large motor. The same worm goes onto either.
  const parts = [0, 1].flatMap(i => [box(`small${i}`, 'small motor', i * 200, 0, [36, 36, 20]), box(`large${i}`, 'large motor', i * 200, 0, [42, 42, 20]), box(`worm${i}`, 'worm', i * 200, 15, [8, 8, 10])]);
  const configs = ['a', 'b'].flatMap(cover => ['small', 'large'].map(motor => ({ params: { motor, cover }, parts: [`${motor}0`, `${motor}1`, 'worm0', 'worm1'] })));
  const model = modelOf(design(parts, configs), [{ id: 'drive', name: 'Drive', chapter: 'Drives', base: { part: { occ: ['small0', 'large0', 'small1', 'large1'] } }, inputs: [{ part: { name: 'worm' }, how: place('-z', 20) }] }]);
  for (const motor of ['small', 'large']) {
    const guide = played(model, `${motor} a`), copy = must(guide.guide.copies[0], 'the copy');
    assert.deepEqual([guide.guide.copies.length, bare(guide.parts(copy.of)), Math.max(...copy.offset.map(Math.abs))], [1, [`${motor}0`, 'worm0'], 52]);
  }
});
