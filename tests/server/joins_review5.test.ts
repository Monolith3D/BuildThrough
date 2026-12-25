import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Guide, type GuidePage, type PageMove, type Quat, type Vec } from '../../core/guide.ts';
import { guideOf } from '../../core/guide.support.ts';
import { must } from '../../server/checked.ts';
import { camerasInside } from '../../server/joins/camera_check.ts';
import { builderCamera, boxCorners } from '../../server/joins/framing.ts';
import type { SampleModel } from '../../server/joins/resolve.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';

const cube: Box = { min: [-5, -5, -5], max: [5, 5, 5] }, NO_TURN: Quat = [0, 0, 0, 1];
const cameraOf = (box: Box): Vec3 => must(builderCamera(boxCorners(box), NO_TURN, 0.2), 'a fitted camera').camera;
const camera = cameraOf(cube);

test('the removed operation is refused with the build hint and no alias',async()=>{
  const {handle}=await import('../../server/joins/api.ts');
  const old=await handle({op:'publish'});
  assert.equal(old.ok,false);
  assert.match(JSON.stringify(old),/RENAMED_OP.*build/);
  const ops=await handle({op:'ops'}) as unknown as {ops:{write:string[]}};
  assert.ok(ops.ops.write.includes('build'));
  assert.ok(!ops.ops.write.includes('publish'));
});
type Page = Partial<Pick<GuidePage, 'follows' | 'view' | 'focus' | 'keyed' | 'tile' | 'cover'>> & { lies?: { at?: Vec; turn?: Quat }; moves?: Partial<PageMove>[] };
/**
 * Pages that look closely at a cube, a blocker 4 mm wide standing at `spot`. `lies` places the blocker, a move moves
 * list 1 (the cube) or 2 (the blocker).
 */
function look(spot: Vec3, pages: Page[], subject: Box = cube): string[] {
  const parts = ['occ|cube', 'occ|blocker'], own = guideOf(pages.map(({ lies: _lies, moves: _moves, ...page }, i) => ({ id: `p${i}`, stage: 'Work', view: { r: NO_TURN, z: 0.2 }, focus: 1, ...page, shows: parts, moving: parts, ms: 500 })));
  const guide: Guide = { ...own, parts, lists: [[0, 1], [0], [1]] };
  guide.pages.forEach((page, i) => {
    const { lies, moves } = pages[i] as Page;
    Object.assign(page, { opens: 0, shows: 0, moving: 0, moves: moves?.map(move => ({ of: 1, start: 0, ms: 500, ...move })), lay: [...lies ? [{ of: 2, about: { at: [0, 0, 0] }, ...lies }] : [], ...(moves ?? []).flatMap(({ of = 1, from }) => from ? [{ of, at: from }] : [])] });
  });
  const boxes = new Map<string, Box>([['cube', subject], ['blocker', { min: spot.map(v => v - 2) as Vec3, max: spot.map(v => v + 2) as Vec3 }]]);
  const sample = { label: 'one', params: {}, occIds: new Set(boxes.keys()), seat: (id: string) => ({ box: boxes.get(id), world: [] }) };
  return camerasInside(guide, { occ: new Map() }, [{ sample, nodes: new Map() } as unknown as SampleModel], new Map([['p0', 'fit']])).map(p => String(p.subject));
}

test('a view that aims at something drawn, which has no size, is fitted to what each build shows', () => {
  const guide = guideOf([{ id: 'p0', stage: 'Work', view: { r: NO_TURN, z: 8 }, focus: 3, shows: ['occ|cube', 'occ|blocker', 'occ|wall', 'belt|x'], ms: 500 }]), boxes = new Map<string, Box>([['cube', cube], ['blocker', { min: [-20, -20, 5], max: [20, 20, 125] }], ['wall', { min: [-200, -200, -1000], max: [200, 200, -600] }]]);
  guide.lists.push([3]);
  const build = (label: string, ...parts: string[]): SampleModel => ({ sample: { label, params: {}, occIds: new Set(parts), seat: (id: string) => ({ box: boxes.get(id), world: [] }) }, nodes: new Map() }) as unknown as SampleModel;
  const large = build('large', 'cube', 'blocker', 'wall'), small = build('small', 'cube', 'blocker'), found = (...builds: SampleModel[]): (string | undefined)[] => camerasInside(guide, { occ: new Map() }, builds, new Map()).map(p => p.sample);
  assert.deepEqual([found(large), found(small), found(large, small)], [[], ['small'], ['small']]);
});

test('a part one build has, or has in another place, is found around the camera whichever build comes first', () => {
  const guide = guideOf([{ id: 'p0', stage: 'Work', view: { r: NO_TURN, z: 0.2 }, focus: 3, shows: ['occ|cube', 'occ|blocker'], ms: 500 }]), at = (spot: Vec3): Box => ({ min: spot.map(v => v - 2) as Vec3, max: spot.map(v => v + 2) as Vec3 });
  guide.lists.push([0]);
  const build = (label: string, blocker?: Box): SampleModel => { const boxes = new Map([['cube', cube], ...blocker ? [['blocker', blocker] as const] : []]); return { sample: { label, params: {}, occIds: new Set(boxes.keys()), seat: (id: string) => boxes.has(id) ? { box: boxes.get(id), world: [boxes.get(id)?.min] } : undefined }, nodes: new Map() } as unknown as SampleModel; };
  const near = build('near', at(camera));
  for (const clear of [build('without'), build('far', at([500, 500, 500]))]) for (const builds of [[clear, near], [near, clear]]) assert.deepEqual(camerasInside(guide, { occ: new Map() }, builds, new Map()).map(p => p.sample), ['near'], builds.map(({ sample }) => sample.label).join());
});

test('a part longer in one build, and a page longer in another build, are both judged as that build plays them', () => {
  const guide = guideOf([{ id: 'p0', stage: 'Work', view: { r: NO_TURN, z: 0.2 }, focus: 3, shows: ['occ|cube', 'occ|blocker', 'occ|screw'], ms: 500 }]), seat = { world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], box: cube }, blocker = (half: number) => ({ ...seat, local: { min: [-half, -half, -half], max: [half, half, half] } });
  guide.lists.push([0], [1], [2]);
  const build = (label: string, seats: Record<string, unknown>): SampleModel => ({ sample: { label, params: {}, occIds: new Set(Object.keys(seats)), seat: (id: string) => seats[id] }, nodes: new Map() }) as unknown as SampleModel, found = (...builds: SampleModel[]): (string | undefined)[] => camerasInside(guide, { occ: new Map([['blocker', blocker(2)]]) } as unknown as Parameters<typeof camerasInside>[1], builds, new Map()).map(p => p.sample);
  assert.deepEqual(found(build('short', { cube: seat, blocker: blocker(2) }), build('long', { cube: seat, blocker: blocker(1000) })), ['long']);
  const through = camera.map(v => v * 2) as Vec, page = must(guide.pages[0], 'the page');
  Object.assign(page, { moves: [{ of: 4, start: 0, ms: 500, from: [0, 0, 0], to: through }, { of: 5, start: 0, ms: 500, from: [0, 0, 300], to: [0, 0, 0], how: { screw: true, thread: { pitchMm: 0.5, travelMm: 20 } } }] });
  const small = { cube: seat, blocker: blocker(2) }, screwed = build('screwed', { ...small, screw: blocker(1) });
  assert.deepEqual([found(build('plain', small)), found(build('plain', small), screwed), found(screwed, build('plain', small))], [['plain'], ['plain'], ['plain']]);
});

test('a camera that stands inside a part is found on its page, on the join that has it', () => {
  assert.deepEqual(look(camera, [{}]), ['p0']);
  assert.deepEqual(look([500, 500, 500], [{}]), []);
  assert.deepEqual(look(camera, [{ view: { r: NO_TURN, z: 0.2, projection: 'orthographic' } }]), [], 'a flat view has no camera to stand in anything');
});

test('a part that turns in on a thread is looked for where it ends, however long its thread takes', () => {
  for (const how of [{ screw: true }, { screw: true, thread: { pitchMm: 0.8, travelMm: 12 } }] as const) assert.deepEqual(look(camera, [{ moves: [{ of: 2, from: [0, 0, 100], to: [0, 0, 0], how }] }]), ['p0'], JSON.stringify(how));
});

test('a part that waits in a row is looked for where it waits, not where its own move begins', () => {
  // Two 4 mm blocks come in from 100 mm, one after the other, 200 mm apart in the row: the second waits 304 mm out.
  const parts = ['occ|cube', 'occ|first', 'occ|second'], found = (seat: Vec3): string[] => {
    const own = guideOf([{ id: 'p0', stage: 'Work', view: { r: NO_TURN, z: 0.2 }, focus: 0, shows: parts, moving: parts.slice(1), ms: 500 }]), move = (of: number, cart: string): PageMove => ({ of, start: 0, ms: 500, from: [0, 0, 100], to: [0, 0, 0], cart, how: { gap: 200 } });
    const guide: Guide = { ...own, parts, lists: [[0], [1], [2], [1, 2], [0, 1, 2]] }, boxes = new Map<string, Box>([['cube', cube], ...(['first', 'second'] as const).map((id): [string, Box] => [id, { min: seat.map(v => v - 2) as Vec3, max: seat.map(v => v + 2) as Vec3 }])]);
    Object.assign(must(guide.pages[0], 'the page'), { shows: 4, opens: 4, moving: 3, lay: [{ of: 3, at: [0, 0, 100] }], moves: [move(1, 'one'), move(2, 'two')], order: [1, 2] });
    return camerasInside(guide, { occ: new Map() }, [{ sample: { label: 'one', params: {}, occIds: new Set(boxes.keys()), seat: (id: string) => ({ box: boxes.get(id), world: [] }) }, nodes: new Map() } as unknown as SampleModel], new Map()).map(p => p.message.replace(/^.* stands inside (\w+),.*$/, '$1'));
  };
  assert.deepEqual(found([camera[0], camera[1], camera[2] - 304]), ['second']);
  assert.deepEqual(found([camera[0], camera[1], camera[2] - 100]), ['first'], 'the first one begins its move there, the second never stands there');
  assert.deepEqual(found([camera[0], camera[1], camera[2] - 600]), []);
});

test('the same again on other spots is looked at too, and the camera may stand between two of them', () => {
  // A cube shown again 400 mm to either side: the camera stands back far enough for all three, where one cube alone would put it into the blocker.
  const own = guideOf([{ id: 'p0', stage: 'Work', view: { r: NO_TURN, z: 0.2 }, shows: ['occ|cube', 'occ|blocker', 'tmpdup|again'], ms: 500 }], { copies: [{ id: 'again', of: 0, page: 0, copies: 2, offset: [400, 0, 0] }] }), boxes = new Map<string, Box>([['cube', cube], ['blocker', { min: camera.map(v => v - 2) as Vec3, max: camera.map(v => v + 2) as Vec3 }]]);
  own.lists.push([0]);
  Object.assign(must(own.copies[0], 'the copy'), { of: own.lists.length - 1 });
  const build = { sample: { label: 'one', params: {}, occIds: new Set(boxes.keys()), seat: (id: string) => ({ box: boxes.get(id), world: [] }) }, nodes: new Map() } as unknown as SampleModel, found = (): string[] => camerasInside(own, { occ: new Map() }, [build], new Map()).map(p => String(p.subject));
  assert.deepEqual(found(), []);
  must(own.pages[0], 'the page').focus = own.lists.length - 1;
  assert.deepEqual(found(), ['p0'], 'aimed at the one cube it stands in the blocker');
});

test('a part shown beside the work is looked for on every page that shows it, whichever build comes first', () => {
  const guide = guideOf(['p0', 'p1'].map(id => ({ id, stage: 'Work', view: { r: NO_TURN, z: 0.2 }, focus: 0, shows: ['occ|cube', 'tmpdup|beside'], ms: 500 })), { copies: [{ id: 'beside', of: 0, page: 0, copies: 1, offset: [0, 0, 0], context: true }] }), at = (spot: Vec3): Box => ({ min: spot.map(v => v - 2) as Vec3, max: spot.map(v => v + 2) as Vec3 });
  guide.parts.push('occ|clear', 'occ|near');
  must(guide.copies[0], 'the copy').of = guide.lists.push([2, 3]) - 1;
  const only = guide.lists.push([0]) - 1, build = (label: string, spot: Vec3): SampleModel => { const boxes = new Map([['cube', cube], [label, at(spot)]]); return { sample: { label, params: {}, occIds: new Set(boxes.keys()), seat: (id: string) => boxes.has(id) ? { box: boxes.get(id), world: [] } : undefined }, nodes: new Map() } as unknown as SampleModel; };
  for (const page of guide.pages) page.focus = only;
  const builds = [build('clear', [500, 500, 500]), build('near', camera)];
  for (const order of [builds, [...builds].reverse()]) assert.deepEqual(camerasInside(guide, { occ: new Map() }, order, new Map()).map(p => [p.sample, p.subject]), [['near', 'p0'], ['near', 'p1']]);
});

test('a blocker turned half about its pivot contains the camera', () => {
  assert.deepEqual(look([-camera[0], -camera[1], camera[2]], [{ lies: { turn: [0, 0, 1, 0] } }]), ['p0']);
});

test('the start and the middle of a page count, though its end is clear', () => {
  for (const [from, to] of [[[0, 0, 0], [1000, 0, 0]], [[1000, 0, 0], [-1000, 0, 0]]] as [Vec, Vec][]) assert.deepEqual(look(camera, [{ moves: [{ of: 2, from, to }] }]), ['p0']);
});

test('the camera is fitted once, to what it looks at from the start of the page to its end', () => {
  // The cube arrives from 1000 mm away: the camera stands well back, not where a fit to the seated cube would put it.
  assert.deepEqual(look(camera, [{ moves: [{ from: [1000, 0, 0], to: [0, 0, 0] }] }]), []);
  // A rod half turns about its middle: halfway it lies across the view, at both ends along it, and only the ends count.
  const rod: Box = { min: [-500, -5, -5], max: [500, 5, 5] };
  assert.deepEqual(look(cameraOf(rod), [{ moves: [{ turn: [NO_TURN, [0, 1, 0, 0]], about: { at: [0, 0, 0] } }] }], rod), ['p0']);
});

test('a page that goes on is seen from the camera of the page it follows', () => {
  // The follower slides the cube 300 mm: fitted afresh its camera would stand well back and clear.
  const slide: Page = { follows: true, moves: [{ from: [0, 0, 0], to: [300, 0, 0] }] };
  assert.deepEqual(look(camera, [{}, slide]), ['p0', 'p1']);
  assert.deepEqual(look(camera, [{}, { ...slide, keyed: true }]), ['p0'], 'with a camera of its own it stands clear');
});

test('a stage picture is judged by its own view, and only the one the stage shows', () => {
  const back = { r: NO_TURN, z: 0.05 }, close = { cover: { view: { r: NO_TURN, z: 0.2 }, focus: 1 } }, far: Page = { view: back, tile: true };
  assert.deepEqual(look(camera, [{ ...far, ...close }]), ['p0']);
  assert.deepEqual(look(camera, [far, { ...far, ...close }]), [], 'the second picture of a stage is never seen');
  assert.deepEqual(look(camera, [{ ...far, ...close, moves: [{ from: [1000, 0, 0], to: [0, 0, 0] }] }]), [], 'it too is fitted to both ends of its page');
});
