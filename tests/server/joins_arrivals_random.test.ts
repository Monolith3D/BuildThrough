// Pages of washers and screws nobody thought of: what the engine loads by itself its own check accepts, and a load that
// is wrong on purpose it never does. The same pages on every run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUIDE_FORMAT, type Guide, type GuidePage, type Vec } from '../../core/guide.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { arrivalFaults } from '../../server/joins/played_arrivals.ts';
import type { Project, Sample } from '../../server/joins/project.ts';
import { blocking, connect, design, modelOf, type Part, place } from './joins_boxes.support.ts';

let state = 20261225;
const random = (): number => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const between = (low: number, high: number): number => low + random() * (high - low), one = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)] as T, mixed = <T>(of: readonly T[]): T[] => of.map(value => [random(), value] as const).sort(([a], [b]) => a - b).map(([, value]) => value);
const ring = (n: number, radius: number): [number, number][] => Array.from({ length: n }, (_, i) => [Math.cos(2 * Math.PI * i / n) * radius, Math.sin(2 * Math.PI * i / n) * radius]), block = (w: number, h: number, x = 0): [number, number][] => [[x, 0], [x + w, 0], [x + w, h], [x, h]];
const layouts: readonly (() => [number, number][])[] = [() => [[0, 0]], () => [[0, 0], [between(8, 90), 0]], () => { const far = between(9, 60); return [0, 1, 2, 3, 4].map(i => [i * far, 0]); }, () => block(between(12, 110), between(12, 110)), () => { const side = one([26, 31, 47.14]); return [[0, 0], [side, 0], [0, side]]; }, () => { const n = one([5, 6, 8, 12]); return ring(n, between(n * 2, 70)); }, () => { const [w, h] = [between(12, 50), between(12, 50)]; return [0, 1, 2].flatMap((x): [number, number][] => [[x * w, 0], [x * w, h]]); }, () => { const w = between(12, 30); return [...block(w, w), ...block(w, w, between(80, 160))]; }];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (v: Vec): Vec => { const long = Math.hypot(...v); return v.map(n => n / long) as Vec; }, times = (v: Vec, by: number): Vec => v.map(n => n * by) as Vec, plus = (a: Vec, b: Vec): Vec => a.map((n, i) => n + (b[i] ?? 0)) as Vec;

/** One page of holes with a screw each, most with a washer under it, along any axis, after a page that shows, holds up or half does the same. On some the plate itself goes in too, named anywhere, also with a nut under each hole. */
function load(slanted: boolean): { judge: (order?: string[][]) => string[]; washers: string[]; screws: string[]; nuts: string[]; plate: boolean; short: boolean } | null {
  const holes = one(layouts)(), n = slanted ? random() < 0.3 ? unit([between(-0.02, 0.02), 1, between(-0.02, 0.02)]) : unit([between(-1, 1), between(-1, 1), between(-1, 1)]) : one([[1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as Vec[]), u = unit(cross(n, Math.abs(n[0]) < 0.5 ? [1, 0, 0] : [0, 1, 0])), v = cross(n, u), head = one([5.5, 7, 8.5, 9.5]), washer = random() < 0.7, wide = head + between(0.5, 3), thick = washer ? between(0.3, 1.6) : 0, long = one([6, 8, 12, 20, 40]);
  if (holes.some((a, i) => holes.some((b, k) => k > i && Math.hypot(a[0] - b[0], a[1] - b[1]) < (washer ? wide : head) + 0.05))) return null;
  const lengths = holes.map(() => random() < 0.3 ? one([6, 12, 30]) : long), bare = holes.map(() => random() < 0.15), occ = new Map<string, unknown>(), put = (id: string, [x, y]: [number, number], radius: number, low: number, high: number, screw: boolean): void => {
    const at = plus(plus(times(u, x), times(v, y)), times(n, (low + high) / 2)), half = n.map(part => (high - low) / 2 * Math.abs(part) + radius * Math.sqrt(Math.max(0, 1 - part * part))) as Vec;
    occ.set(id, { key: `occ|${id}`, occId: id, name: id, center: at, box: { min: plus(at, times(half, -1)), max: plus(at, half) }, local: { min: [-radius, -radius, (low - high) / 2], max: [radius, radius, (high - low) / 2] }, world: [...[0, 1, 2].map(i => [u[i as 0], v[i as 0], n[i as 0], at[i as 0]]), [0, 0, 0, 1]], fastener: screw ? { axis: n, head: n } : null });
  };
  const before = one(['nothing', 'picture', 'short', 'nothing']), plate = before === 'nothing' && random() < 0.6, nutted = plate && random() < 0.5;
  put('plate', [0, 0], 400, -5, 0, false);
  holes.forEach((hole, i) => { const under = washer && !bare[i] ? thick : 0; if (under) put(`w${i}`, hole, wide / 2, 0, under, false); put(`s${i}`, hole, head / 2, under - (lengths[i] ?? long), under + head * 0.55, true); if (nutted) put(`n${i}`, hole, head / 2, -8, -5, false); });
  const ids = [...occ.keys()], washers = ids.filter(id => id.startsWith('w')), screws = ids.filter(id => id.startsWith('s')), nuts = ids.filter(id => id.startsWith('n')), base = random() < 0.25 ? times(n, 40) : [0, 0, 0] as Vec, out = plus(base, times(n, between(12, 70))), half = plus(base, times(n, 5)), lists: number[][] = [], list = (own: readonly string[]): number => lists.push(own.map(id => ids.indexOf(id))) - 1;
  const page = (id: string, moves: [string[], from: Vec, to: Vec][]): GuidePage => { const own = moves.filter(([parts]) => parts.length), going = own.flatMap(([parts]) => parts); return { id, stage: 0, title: id, ms: 500, lead: 0, shows: list(ids), moving: list(going), lay: [{ of: list(ids.filter(part => !going.includes(part))), at: base }, ...own.map(([parts, at]) => ({ of: list(parts), at }))], moves: own.map(([parts, from, to], k) => ({ of: list(parts), start: 0, ms: 500, from, to, cart: `m${k}`, ...(parts[0]?.startsWith('s') ? { how: { screw: true as const } } : {}) })) }; };
  const short = before === 'short', all = [...one([[mixed(washers), mixed(screws)], mixed([...washers, ...screws]).map(id => [id])]), ...(plate ? [['plate'], mixed(nuts)] : [])], pages = [...(before === 'picture' ? [page('a', [[['plate'], out, base]])] : short ? [page('a', [[mixed(washers), out, base], [mixed(screws), out, half]])] : []), page('b', short ? [[mixed(screws), half, base]] : mixed(all).map(parts => [parts, out, base]))];
  const sample = { label: 'one', params: {}, occIds: new Set(ids), seat: (id: string) => occ.get(id) } as unknown as Sample, project = { occ, connections: [], connectionsOf: new Map() } as unknown as Project;
  return { washers, screws, nuts, plate, short, judge: order => { const own = structuredClone(lists), guide: Guide = { format: GUIDE_FORMAT, rev: 1, parts: ids.map(id => `occ|${id}`), lists: own, atoms: [], carts: [], copies: [], drawn: [], stages: [{ id: 's', label: 'S' }], pages: pages.map(at => at.id === 'b' && order ? { ...at, order: order.map(parts => own.push(parts.map(id => ids.indexOf(id))) - 1) } : at) }; return arrivalFaults(guide, project, [sample]).map(({ code, page: at, message }) => `${code} ${at}: ${message}`); } };
}

for (const slanted of [false, true]) test(`${slanted ? 'on slanted axes' : 'along the main axes'} the check accepts what the engine loads by itself and refuses what is wrong on purpose`, () => {
  let fine = 0, wrong = 0;
  for (let i = 0; i < 240; i++) {
    const page = load(slanted);
    if (!page) continue;
    assert.deepEqual(page.judge(), [], `page ${i}`);
    fine++;
    const { washers, screws, nuts, plate, short } = page, own = (screw: string): string[] => washers.filter(id => id.slice(1) === screw.slice(1)), under = [...nuts, ...(plate ? ['plate'] : [])].map(id => [id]);
    const orders = [...(washers.length && !short ? [screws.map(screw => [...own(screw), screw]), screws.flatMap(screw => [[screw], ...own(screw).map(id => [id])]), ...(screws.length > 2 ? [[washers, screws]] : [])] : []).map(order => [...under, ...order]), ...(nuts.length ? [[['plate'], ...nuts.map(id => [id]), ...screws.flatMap(screw => [...own(screw).map(id => [id]), [screw]])]] : []), ...(plate && washers.length ? [[...nuts.map(id => [id]), ...screws.flatMap(screw => [...own(screw).map(id => [id]), [screw]]), ['plate']]] : [])];
    for (const order of orders) assert.ok(page.judge(order).length, `page ${i} goes in as ${JSON.stringify(order)}`);
    wrong += orders.length;
  }
  assert.ok(fine > 180 && wrong > 180, `${fine} pages, ${wrong} wrong ones`);
});

test('one input of a join names plate, washers, screws and what covers, holds or stands beside some of them in any order, and the guide compiled from it has them right', () => {
  for (let i = 0; i < 120; i++) {
    const holes = one(layouts)(), parts: Part[] = [{ id: 'bed', name: 'bed', at: [0, 0, -30], size: [600, 600, 40] }, { id: 'plate', name: 'plate', at: [0, 0, -5], size: [500, 500, 10] }], long = one([4, 8, 12, 20]);
    holes.forEach(([x, y], k) => { const under = random() < 0.8 ? 1 : 0, deep = random() < 0.3 ? one([4, 14]) : long; if (under) parts.push({ id: `w${k}`, name: 'washer', at: [x, y, 0.5], size: [7, 7, 1] }); parts.push({ id: `s${k}`, name: 'screw', at: [x, y, under + (3.5 - deep) / 2], size: [6, 6, deep + 3.5], head: [0, 0, 1] }); });
    const [[x, y] = [0, 0]] = mixed(holes), nutted = random() < 0.4, beside: [number, number] = [between(-30, 120), between(-30, 120)];
    if (nutted) holes.forEach(([left, back], k) => { parts.push({ id: `n${k}`, name: 'nut', at: [left, back, -13], size: one([[10, 6, 3], [6, 10, 3]] as Vec[]) }); });
    if (random() < 0.4) parts.push({ id: 'cover', name: 'cover', at: [x, y, 7], size: [one([12, 60]), 12, 4] });
    if (random() < 0.4 && holes.every(hole => Math.hypot(hole[0] - beside[0], hole[1] - beside[1]) > 12)) parts.push({ id: 'pin', name: 'pin', at: [...beside, 1], size: one([[6, 6, 6], [5, 5, 14]] as Vec[]) });
    const ids = parts.map(({ id }) => id).filter(id => id !== 'bed'), project = design(parts);
    if (random() < 0.7) connect(project, ...ids.filter(id => id.startsWith('s')).map(id => ({ kind: 'fastens', roles: { [id]: 'fastener', plate: 'clamped', [nutted ? id.replace('s', 'n') : 'bed']: 'threaded-into' } })));
    const model = modelOf(project, [{ id: 'bed', verb: 'given', parts: ['bed'], chapter: 'Build' }, { id: 'load', chapter: 'Build', base: { result: 'bed' }, inputs: [{ part: { occ: mixed(ids) }, how: place('+z', between(15, 60)) }] }]);
    assert.deepEqual([blocking(model), arrivalFaults(compileGraph(model).guide, project, project.samples)], [[], []], `graph ${i}`);
  }
});
