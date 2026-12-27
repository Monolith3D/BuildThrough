// A look into the guide of a project beside the open one: it stands as on its own page, and afterwards nothing has moved.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const { allPartners, openProject } = await import('./build-projects.js');
const { beamLength, beamSizes, drawnFrom, openBuild, parts, tree } = await import('./build-scene.support.ts');
const { guideOf } = await import('./guide.support.ts');
const { inGuideOf } = await import('./guest-guide.js');
const { openGuideOfBuild } = await import('./open-guide.js');
const { showPage } = await import('./page-player.js');
const { CURSOR_STATE, setCursor } = await import('./state-cursor.js');
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { MODEL_STATE } = await import('./state-model.js');
import type { Side, World } from './build-scene.support.ts';

const rail: Side = {
  matrix: tree({ kind: ['K'] }, ['beam', 'cap', 'old'], { dimensions: [beamLength] }), sizes: beamSizes, guide: guideOf([{ id: 'beam', stage: 'Rail', shows: ['occ|beam', 'occ|cap'] }]),
  boxes: { beam: [[-50, 100, 0], [50, 120, 20]], cap: [[-5, 130, 0], [5, 140, 5]], old: [[0, 100, 60], [5, 105, 65]] },
};
const slider: Side = { matrix: tree({ opt: ['O'] }, ['left', 'right', 'dummy']), guide: guideOf([{ id: 'left', stage: 'Slider', shows: ['occ|left'] }, { id: 'both', stage: 'Slider', shows: ['occ|left', 'occ|right', 'occ|dummy'] }]), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], right: [[40, 0, 0], [60, 20, 20]], dummy: [[45, 30, 0], [50, 35, 5]] } };
const lamp: Side = { matrix: tree({ glow: ['G'] }, ['bulb']), boxes: { bulb: [[0, 0, 90], [5, 5, 95]] } };
const world: World = { sides: { lamp: { ...lamp, guide: null }, rail, slider }, pairs: [{ projects: ['rail', 'slider'], assemble: [{ project: 'slider', partner: 'rail' }], rows: [{ target: { project: 'slider', occurrences: ['dummy'] }, cells: { pair: { both: 'out' } } }],
  align: [{ project: 'slider', datum: { occurrences: ['beam'], min: [-50, 0, 0], max: [50, 20, 20], span: 'x' } }] }, { projects: ['lamp', 'slider'], rows: [] }] };
function openAt(id: string, page: number): void {
  openBuild(id, world);
  setGuide('GUIDE', world.sides[id]?.guide ?? null);
  openGuideOfBuild();
  setCursor('cur', page);
  setCursor('t', 1);
  showPage(page, 1);
}
const now = () => ({ id: openProject().id, beside: allPartners().map(({ id }) => id), at: [CURSOR_STATE.cur, CURSOR_STATE.t], cells: [openProject(), ...allPartners()].map(({ cell }) => [cell?.parent?.uuid, cell?.visible, cell?.position.toArray(), cell?.quaternion.toArray(), cell?.scale.toArray()]) });

test('the guide of a project beside shows what its own page shows, and the open guide is given back as it was', () => {
  openAt('rail', 0);
  const own = drawnFrom('beam');
  openAt('slider', 1);
  const before = now(), screen = drawnFrom('left'), { OPEN } = GUIDE_STATE, { BUILD } = MODEL_STATE;
  assert.deepEqual(inGuideOf('rail', () => { showPage(0, 1); return [GUIDE_STATE.OPEN?.pages.map(({ id }) => id), drawnFrom('beam')]; }), [['beam'], own]);
  assert.deepEqual(now(), before);
  assert.ok(GUIDE_STATE.OPEN === OPEN && MODEL_STATE.BUILD === BUILD, 'the very same guide and build');
  showPage(1, 1);
  assert.deepEqual(drawnFrom('left'), screen, 'and the page is drawn as before');
  assert.throws(() => inGuideOf('rail', () => { throw new Error('no picture'); }), /no picture/);
  assert.deepEqual(now(), before, 'also after a picture that failed');
});

test('there is no look into a project without a guide, nor into one that is not beside', () => {
  openAt('slider', 0);
  const seen = parts().length;
  assert.deepEqual([inGuideOf('lamp', () => 1), inGuideOf('unknown', () => 1), parts().length], [undefined, undefined, seen]);
});
