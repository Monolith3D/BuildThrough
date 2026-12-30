// A prepared unit lowered while its bolts come in on two legs at the same time, and the part of a bolt's way that is
// only fetching it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { indexOccurrenceSlots } from '../../core/instance.ts';
import { placeAt } from '../../core/motion.ts';
import { unitsOf } from '../../core/page-player.ts';
import { setModel } from '../../core/state-model.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { codes, design, modelOf, type Part, pageOf, place, played, sampleOf, violations } from './joins_boxes.support.ts';

const parts = ([['frame', 0, -10], ['body', 0, 10], ['pin', 0, 20], ['bolt1', 30, 5], ['bolt2', -30, 5]] as const).map(([id, x, z]): Part => ({ id, name: id, at: [x, 0, z], size: [4, 4, 4], ...(id.startsWith('bolt') ? { head: [0, 0, 1] } : {}) }));
const project = design(parts), bolts = ['bolt1', 'bolt2'];
const installed = (concurrent: boolean, feed?: Record<string, number>): GraphModel => modelOf(project, [
  { id: 'prepare', chapter: 'Prepare', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 5) }] },
  { id: 'install', chapter: 'Install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'prepare', how: place('+z', 40) }, ...bolts.map(id => ({ part: { occ: [id] }, how: { kind: 'path', via: [[0, 0, 60], [0, 0, 54]] } }))] },
], { install: { teaching: { batches: [[0], [1], [2]], ...(concurrent ? { concurrent: [[0, 1, 2]] } : {}), magazine: false, copies: false, ...(feed ? { feed } : {}) } } });

test('bolts on two legs come in while the unit is lowered, each driven on its last leg only', () => {
  const model = installed(true), page = pageOf(played(model), 'js_install');
  assert.deepEqual([violations(model), played(model).pages.length, page.ms], [[], 2, 1000]);
  for (const id of bolts) assert.deepEqual(page.movesOf(`occ|${id}`).map(move => [move.start, move.from, move.to, !!move.how.screw]), [[0, [0, 0, 60], [0, 0, 54], false], [500, [0, 0, 54], [0, 0, 0], true]]);
  assert.deepEqual(['body', ...bolts].map(id => placeAt(page, `occ|${id}`, 500).at), [[0, 0, 0], [0, 0, 54], [0, 0, 54]], 'the unit is home when the bolts are driven');
});

test('taught one after the other, each bolt finishes both legs before the next starts', () => {
  assert.deepEqual(played(installed(false)).pages.slice(1).map(page => [page.moving.map(part => part.slice(4)).sort().join(' '), page.follows]), [['body pin', false], ['bolt1', false], ['bolt1', true], ['bolt2', false], ['bolt2', true]]);
});

test('a leg that only fetches a bolt moves as before, and is lit up with the bolt only once it is fitted', () => {
  setModel('registry', new Map(parts.map(({ id, at }) => { const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4), new THREE.MeshBasicMaterial()); mesh.position.set(...at); mesh.userData['seat'] = mesh.position.clone(); return [`occ|${id}`, { name: id, meshes: [mesh] }]; })) as never);
  indexOccurrenceSlots();
  const [plain, fed] = [installed(true), installed(true, { 1: 1, 2: 1 })].map(model => pageOf(played(model), 'js_install')) as [ReturnType<typeof pageOf>, ReturnType<typeof pageOf>];
  const motion = (page: typeof plain): unknown[] => page.movesOf('occ|bolt1').map(({ from, to, start, ms, how: { feed: _, ...how } }) => [from, to, start, ms, how]);
  assert.deepEqual(motion(fed), motion(plain));
  assert.deepEqual(unitsOf(fed, ['body', 'pin', ...bolts].map(id => `occ|${id}`)).map(({ keys, win }) => [[...keys].sort(), win]), [[['occ|body', 'occ|pin'], [0, 500]], [['occ|bolt1', 'occ|bolt2'], [500, 1000]]]);
  for (const feed of [{ 99: 1 }, { 1: 2 }] as Record<string, number>[]) { const model = installed(true, feed); assert.ok(codes([...model.problems, ...sampleOf(model).problems]).some(code => code.startsWith('BAD_TEACHING')), 'a fetched leg is one of an input that goes on after it'); }
});
