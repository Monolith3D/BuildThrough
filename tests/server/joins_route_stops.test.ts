// A carrier worked in at one end: tilted on its first leg, shifted, levelled and centred, each leg a step of its own
// when its author teaches the stops.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeAt } from '../../core/motion.ts';
import { must } from '../../server/checked.ts';
import { normalizeStepPresentation } from '../../server/joins/model.ts';
import { phasePose } from '../../server/joins/operations.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { box, codes, design, guideOf, type Json, modelOf, place, played, sampleOf, shapeProblems, violations } from './joins_boxes.support.ts';

const rock = { axis: '+z', angle: -10, pivot: { part: { occ: ['body'] }, point: [0, 0, 0] }, coupled: 'entry', slideIn: true }, heads = ['Shift the carrier', 'Level the carrier', 'Center the carrier'];
const routed = (steps: Json = {}, via: Vec3[] = [[-20, 57, 0], [-20, 7, 0], [20, 0, 0]]): GraphModel => modelOf(design([box('frame', 'frame', 0, -10, [4, 4, 4]), box('body', 'body', 0, 10, [4, 4, 4]), box('pin', 'pin', 5, 20, [4, 4, 4])]), [
  { id: 'prepare', chapter: 'Prepare', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 5) }] }, { id: 'install', chapter: 'Install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'prepare', how: { kind: 'path', via, rock } }] },
], { install: normalizeStepPresentation({ title: 'Insert one end', ...steps }, 'install', []) });

test('the carrier tilts on its first leg, holds the tilt, and is shown on every leg as it is checked', () => {
  const model = routed({ heads, teaching: { stops: true } }), op = must(sampleOf(model).operations.get('install')?.[0], 'the install'), pages = played(model).pages.filter(page => page.id.startsWith('js_install')), tilt = -Math.PI / 18;
  assert.deepEqual(op.phases.map(ph => [ph.kind, ph.from.angle, ph.to.angle]), [['turn', 0, tilt], ['line', tilt, tilt], ['turn', tilt, 0], ['line', 0, 0]]);
  assert.deepEqual([violations(model), guideOf(model).steps.slice(1).map(step => step.title), pages.map(page => page.follows)], [[], ['Insert one end', ...heads], [false, false, false, false]]);
  pages.forEach((page, i) => { for (const done of [0, 0.5, 1]) {
    const { at, turn } = placeAt(page, 'occ|body', done * page.ms), { offset, angle } = phasePose(must(op.phases[i], 'its leg'), done), [, , z, w] = turn ?? [0, 0, 0, 1];
    assert.deepEqual([...at, 2 * Math.atan2(z, w)].map(v => Math.round(v * 1e3) / 1e3 + 0), [...offset, angle].map(v => Math.round(v * 1e3) / 1e3 + 0), `${page.id} at ${done}`);
  } });
});

test('without taught stops the same route is one displayed step', () => {
  assert.deepEqual(played(routed()).pages.slice(1).map(page => page.follows), [false, true, true, true]);
});

test('a tilt on entry needs a first leg that goes somewhere, and less than a half turn', () => {
  assert.ok(codes(sampleOf(routed({}, [[-20, 57, 0], [-20, 57, 0]])).problems).includes('ROUTE_ENTRY_EMPTY install'));
  for (const how of [{ kind: 'place', dir: '+y', distance: 20, rock }, { kind: 'path', via: [[0, 20, 0], [0, 10, 0]], rock: { ...rock, angle: 180 } }]) assert.ok(shapeProblems({ id: 'invalid', base: 'frame', inputs: [{ result: 'prepare', how }] }).some(p => p.code === 'BAD_SHAPE'));
});
