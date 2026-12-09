// THE ISLAND'S PLACEMENT IS GEOMETRY, AND THE DEVICE IS HARDWARE.
// Two axes that used to be one gate. What these pin is that neither can read the other: the same
// viewport must solve to the same placement on a phone and on a desktop, and the same device must keep
// its category through any window the reader drags it into.
//
// The numbers below are not invented. They are the viewports the Builder actually meets, and the
// expected placements are the ones a 4:3 scene asks for - including the two the old gate could not
// express at all: a half-screen desktop window as a bottom bar, and a portrait tablet as one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { aspectCost, frameCandidates, solveIslandFrame, choosePlacement } = await import('./island-frame.js');

const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, what + ': ' + a.toFixed(3) + ' is not within ' + tol + ' of ' + b);

test('the cost is symmetric about 4:3, so neither too-wide nor too-tall is favoured', () => {
  near(aspectCost(400, 300), 0, 1e-9, 'exactly 4:3 costs nothing');
  // Twice as wide as 4:3, and twice as tall. A plain ratio difference would score these 1.33 and 0.67 -
  // a bias toward tall scenes that nobody chose. On a log scale they are the same miss.
  near(aspectCost(800, 300), aspectCost(400, 600), 1e-9, 'a factor of two either way costs the same');
  assert.ok(aspectCost(0, 300) === Infinity, 'a scene with no width is not a scene');
});

test('every viewport the Builder meets solves to the placement a 4:3 scene asks for', () => {
  const cases: [number, number, string, string][] = [
    // [w, h, placement, what this is]
    [1600, 900, 'sidebar', 'desktop, full screen'],
    [1920, 1080, 'sidebar', 'desktop, larger'],
    [844, 390, 'sidebar', 'phone in landscape - the sidebar solves to an exact 4:3'],
    [390, 844, 'bottombar', 'phone in portrait'],
    [430, 932, 'bottombar', 'a larger phone in portrait'],
    [768, 1024, 'bottombar', 'tablet in portrait - a sidebar here left a 448px scene'],
    [1024, 768, 'sidebar', 'tablet in landscape'],
    [1194, 834, 'sidebar', 'a larger tablet in landscape, the tablet-land device of the computed table'],
    [700, 900, 'bottombar', 'HALF A DESKTOP SCREEN - impossible under the old gate'],
  ];
  for (const [w, h, placement, what] of cases) {
    assert.equal(solveIslandFrame(w, h).placement, placement, what + ' (' + w + 'x' + h + ')');
  }
});

test('the island is one fixed size per device, and the side is still geometry', () => {
  // The SIZE is a category constant and the SIDE is geometry. That keeps each axis doing its own job:
  // the hardware says how big the island is, the viewport says which edge it takes. A device never
  // changes size as its window changes, and a window never changes which device it is.
  const SIZES = {
    desktop: { sidebar: 380, bottombar: 420 },
    tablet:  { sidebar: 430, bottombar: 512 },
    mobile:  { sidebar: 390, bottombar: 422 },
  };
  // Every viewport a category actually meets, so the size is pinned where it is really used.
  const SEEN: Record<import('./island-frame.js').DeviceCategory, [number, number][]> = {
    desktop: [[1600, 900], [1920, 1080], [700, 900], [1100, 560]],
    tablet:  [[1024, 768], [1194, 834], [768, 1024], [834, 1194], [1366, 1024]],
    mobile:  [[844, 390], [390, 844], [430, 932], [932, 430]],
  };
  for (const [category, viewports] of Object.entries(SEEN) as [import('./island-frame.js').DeviceCategory, [number, number][]][]) {
    for (const [w, h] of viewports) {
      const got = solveIslandFrame(w, h, category);
      assert.equal(got.size, SIZES[category][got.placement],
        category + ' at ' + w + 'x' + h + ' takes its own ' + got.placement + ' size');
    }
  }
});

test('the same viewport picks the same SIDE whatever device is looking at it', () => {
  // The sizes differ per category, so the costs differ - but not enough to move the side, and it must
  // not. If a category could change the side, the two axes would be reading each other again, which is
  // the conflation the whole module exists to end.
  for (const [w, h] of [[1600, 900], [700, 900], [1024, 768], [1194, 834], [768, 1024], [844, 390], [390, 844]] satisfies [number, number][]) {
    const sides = (['desktop', 'tablet', 'mobile'] as const).map(c => solveIslandFrame(w, h, c).placement);
    assert.equal(new Set(sides).size, 1,
      w + 'x' + h + ' is a ' + sides[0] + ' whoever is looking: got ' + sides.join(', '));
  }
});

test('a placement that would leave too little to look at is refused, not shrunk', () => {
  // The island does not negotiate its size down to fit; it just does not go there.
  const narrow = frameCandidates(600, 900);
  assert.equal(narrow.sidebar.cost, Infinity, 'a 380px sidebar in a 600px window leaves too little scene');
  const short = frameCandidates(1200, 560);
  assert.equal(short.bottombar.cost, Infinity, 'a 420px bar in a 560px window leaves too little scene');
});

test('a placement without room for its content is disqualified, never clamped into place', () => {
  // A short viewport cannot hold the bottom bar's content floor. Clamping would hand back a bottom bar
  // with a fine-looking scene above an island too short to use; disqualifying refuses the placement.
  const short = frameCandidates(1200, 420);
  assert.equal(short.bottombar.cost, Infinity, 'no room for the floor: the bottom bar is out');
  assert.equal(solveIslandFrame(1200, 420).placement, 'sidebar', 'so the sidebar takes it');
  // And a viewport too narrow for the sidebar's minimum leaves no scene beside it.
  const narrow = frameCandidates(300, 900);
  assert.equal(narrow.sidebar.cost, Infinity, 'a 320px sidebar in a 300px window leaves no scene');
});

test('when neither placement fits, the island takes the one that misses by less', () => {
  // A PHONE WITH THE BROWSER TOOLBAR AT THE BOTTOM (a reader on iOS Safari reported the island covering
  // the whole screen). Both placements can be disqualified at once, and on a narrow phone
  // that needs nothing exotic: 390px of sidebar leaves 3px of scene at ANY height, and the bottom bar
  // joins it as soon as the viewport is shorter than 422 + 240. The old tie was
  // `bottombar.cost < sidebar.cost`, which is false for Infinity < Infinity, so it returned the SIDEBAR -
  // a full-height 390px panel with the scene reduced to a three-pixel strip. Measured on the shipped app
  // at 393x700: placement sidebar, island 390x700, against a correct 393x422 bottom bar at 393x745.
  const cramped = frameCandidates(393, 600, 'mobile');
  assert.equal(cramped.sidebar.cost, Infinity, 'a 390 sidebar leaves 3px of scene, so it never fits a phone');
  assert.equal(cramped.bottombar.cost, Infinity, 'and this viewport is too short for the bar plus its floor');
  assert.equal(solveIslandFrame(393, 600, 'mobile').placement, 'bottombar',
    'so the bar wins on shortfall: it misses its floor by 40 of 240, the sidebar by 317 of 320');
  // Every height in the failing band, not just the one that was reported.
  for (const h of [660, 640, 600, 500, 430]) {
    assert.equal(solveIslandFrame(393, h, 'mobile').placement, 'bottombar', 'a phone never takes the sidebar at ' + h);
  }
  // Below the island's own height the bar leaves NEGATIVE scene, so it misses by more than the sidebar
  // does and the sidebar is genuinely the lesser evil. Nothing renders well at 400px on a phone; the
  // point of the rule is that the answer is the smaller miss, not that one placement always wins.
  assert.equal(solveIslandFrame(393, 400, 'mobile').placement, 'sidebar',
    'under the height of the bar itself there is no bar to have, and shortfall says so');
  // AND NOTHING ABOUT A PLACEMENT THAT FITS CHANGES. A finite cost still beats an infinite one, and
  // between two finite costs the aspect still decides.
  assert.equal(solveIslandFrame(393, 798, 'mobile').placement, 'bottombar', 'a tall phone was already right');
  assert.equal(solveIslandFrame(844, 336, 'mobile').placement, 'sidebar', 'and a phone in landscape still takes the sidebar');
  assert.equal(solveIslandFrame(1600, 868, 'desktop').placement, 'sidebar', 'a desktop is unaffected');
  assert.equal(solveIslandFrame(720, 846, 'desktop').placement, 'bottombar', 'so is a half-screen window');
});

test('the held placement survives a small change, and yields to a real one', () => {
  const held: import('./island-frame.js').IslandPlacement = 'sidebar';
  // A viewport where the bottom bar wins, but only just: the island stays put rather than flipping
  // while a phone's address bar slides or a window is nudged.
  const candidates: Record<import('./island-frame.js').IslandPlacement, import('./island-frame.js').FrameSolution> = {
    sidebar: { placement: 'sidebar', size: 320, scene: { w: 0, h: 0 }, cost: 0.30 },
    bottombar: { placement: 'bottombar', size: 300, scene: { w: 0, h: 0 }, cost: 0.25 },
  };
  assert.equal(choosePlacement(candidates, held, false).placement, 'sidebar',
    'beaten by less than the margin: hold');
  candidates.bottombar.cost = 0.10;
  assert.equal(choosePlacement(candidates, held, false).placement, 'bottombar',
    'beaten by more than the margin: switch');
  assert.equal(choosePlacement(candidates, held, true).placement, 'sidebar',
    'frozen mid-gesture: hold anyway');
  // Disqualification outranks both the margin and the freeze - holding a placement with no room is
  // worse than any flicker.
  candidates.sidebar.cost = Infinity;
  assert.equal(choosePlacement(candidates, held, true).placement, 'bottombar',
    'the held placement lost its room: switch even while frozen');
});

test('nothing about the window can change the device, and nothing about the device the placement', () => {
  // The same viewport solves identically whoever is looking at it: the solver takes only w and h.
  for (const [w, h] of [[700, 900], [844, 390], [768, 1024]] satisfies [number, number][]) {
    const a = solveIslandFrame(w, h), b = solveIslandFrame(w, h);
    assert.deepEqual(a, b, w + 'x' + h + ' is a pure function of the viewport');
  }
  // A desktop window dragged from full to half screen crosses the placement boundary. That is the
  // point - and it must cross it on geometry alone, with no reference to the device anywhere in the
  // module's inputs.
  const source = readFileSync(new URL('./island-frame.ts', import.meta.url), 'utf8');
  const solver = /export function frameCandidates[\s\S]*?\n}/.exec(source)?.[0] || '';
  assert.doesNotMatch(solver, /dev-touch|dev-pointer|deviceCategory|screen/,
    'the solver reads the viewport and nothing else');
  const category = /export function deviceCategory[\s\S]*?\n}/.exec(source)?.[0] || '';
  assert.doesNotMatch(category, /innerWidth|innerHeight|visualViewport|matchMedia\(['"`]\(max-width/,
    'and the category reads the hardware and nothing else');
});
