// A small unit held in the hand (rests: {hand: true, reason}): a pulley on its pin with its spring and spacer, built in
// the air and then put onto its plate. Its scene has no bench plane, the pin it starts from holds what goes on, and
// every other check still applies, on it and on the plate it joins.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin, physicalOf } from '../../server/joins/model.ts';
import type { Join, Problem } from '../../server/joins/model.ts';
import type { Project, Sample, Occurrence } from '../../server/joins/project.ts';
import type { Catalog } from '../../server/joins/solidcraft.ts';
import type { Box } from '../../server/joins/vec.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { checkGraph } from '../../server/joins/api.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkJoins, physicalIdentity, proofOf, testing } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import { checkCameras, gateContext, supportFromProofStore } from '../../server/joins/gate.ts';
import { groundFacesOf, handFace, handJoins, restFaces } from '../../server/joins/ground.ts';
import { cameraCells } from '../../server/joins/camera_data.ts';
import { gizmoView, groundViews, viewLevel } from '../../core/gizmo-views.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-hand-'));
process.env['JOINS_STORE_DIR'] = scratch;
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(scratch, 'project-revisions');
/** The value, or a failed test where it is missing. */
const got = <T>(value: T | null | undefined, what: string): T => { if (value === null || value === undefined) throw new Error(`missing ${what}`); return value; };
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const HAND = { hand: true, reason: 'A round unit with no stable face: the builder holds the pin level and slides the pieces on' };
type Json = Record<string, unknown>;
interface Options {
  /** The shaft join's rests. */
  rests?: Json | null
  /** The way the pulley, spring and spacer go onto the pin: +z from above, -z from below (through a bench plane under the pin). */
  from?: '+z' | '-z'
  /** The way the finished shaft goes onto the plate. */
  onto?: '+z' | '-z'
  /** Whether a mover touches a partner when its operation leaves it (the sweeps' contacts). */
  touch?: (mover: string, partner: string) => boolean
  /** A continuation of the shaft with its own rests (undefined: none). */
  more?: Json | null | 'none'
  /** The plate join's chapter: the shaft's own keeps the finished shaft in sight until it is put on. */
  mountChapter?: string
}

/** The pin stands on the plate in the CAD, the pulley around it, the spring and the spacer above the pulley. */
function fixture(o: Options = {}) {
  const boxes: Record<string, Box> = {
    plate: { min: [0, 0, 0], max: [60, 60, 3] },
    pin: { min: [27.5, 27.5, 3], max: [32.5, 32.5, 39] },
    pulley: { min: [24, 24, 10], max: [36, 36, 26] },
    spring: { min: [26, 26, 26], max: [34, 34, 27] },
    spacer: { min: [26, 26, 27], max: [34, 34, 34] },
  };
  const occ = new Map<string, Occurrence>(Object.entries(boxes).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [],
    world: IDENTITY, box, local: box, center: boxCenter(box), fastener: null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one',
    occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  const project = { dataset: 'hand-fixture', projectId: 'hand-fixture', root: scratch, occ,
    samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(),
    evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set(),
  } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  const from = o.from ?? '+z', onto = o.onto ?? '+z';
  const piece = (id: string) => ({ part: { occ: [id] }, how: { kind: 'place', dir: from, distance: 40 } });
  const shaft: Json = { id: 'shaft', chapter: 'Shaft', base: { part: { occ: ['pin'] } }, inputs: [piece('pulley'), piece('spring'), piece('spacer')] };
  if (o.rests !== undefined) shaft['rests'] = o.rests;
  else shaft['rests'] = HAND;
  const raw: Json[] = [shaft];
  if (o.more !== undefined) {
    // The spacer goes on in a second join that continues the shaft.
    shaft['inputs'] = [piece('pulley'), piece('spring')];
    const more: Json = { id: 'more', chapter: 'Shaft', base: { result: 'shaft' }, inputs: [piece('spacer')] };
    if (o.more !== 'none') more['rests'] = o.more;
    raw.push(more);
  }
  raw.push({ id: 'mount', chapter: o.mountChapter ?? 'Mount', base: { part: { occ: ['plate'] } }, rests: { face: 'BOTTOM', reason: 'The plate lies flat on the bench' },
    inputs: [{ result: o.more !== undefined ? 'more' : 'shaft', how: { kind: 'place', dir: onto, distance: 60 } }] });
  graph.joins = raw.map(j => got(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  // The views the unit is seen on: a corner of its ground, so the compile keeps it standing.
  const faces = restFaces(graph, new Map(graph.joins.map(j => [j.id, j.chapter ?? null])));
  graph.presentation.steps = Object.fromEntries(graph.joins.map(j => [j.id, { camera: { view: got(groundViews(heldInHandFace(j) ?? faces.get(j.id) ?? 'BOTTOM')[0], 'ground view') } }]));
  const model = buildModel(project, graph, [sample]), sm = got(model.samples[0], 'sample');
  const catalog: Catalog = { key: 'one', solids: new Map([...occ].map(([id, p]) => [id, [{ hash: p.geomId, world: p.world, box: p.box }]])), missing: new Map() };
  const touch = o.touch ?? (() => true);
  for (const ops of sm.operations.values()) for (const op of ops) for (const p of testing.piecesOf(op)) {
    const key = got(testing.keyOf(project, sm, catalog, op, p.movers), 'answer key');
    assert.ok(key);
    writeAnswer(project.dataset, key.key, { status: 'clear', probes: 0, findings: [], seat: [], deflection: [], thread: [],
      contact: key.movers.flatMap((mv, m) => key.partners.flatMap((pt, q) => touch(mv, pt) ? [{ m, p: q }] : [])), excusedNames: [] });
  }
  const proof = () => got(proofOf(project, model, new Map(), () => catalog)[0], 'proof').joins;
  const evidence = () => supportFromProofStore(project, model, (p, m) => proofOf(p, m, new Map(), () => catalog),
    () => ({ unchecked: new Map(), pending: [] } as never));
  const check = async (ids: string[]) => (await checkJoins(project, model, ids, ['one'], { timeoutMs: 60000 }, async () => catalog) as { results: { join: string; status: string; support?: Json; arrivals: { findings: { blocker: string }[] }[] }[] }).results;
  return { project, graph, model, sm, catalog, proof, evidence, check };
}
/** The ground a held join of the fixture is seen on: its pieces go on along Z. */
const heldInHandFace = (j: Join) => j.rests && 'hand' in j.rests && j.rests.hand ? j.rests.viewFace ?? handFace([0, 0, 1]) : undefined;

test('rests {hand: true, reason} is read as written, needs its reason and names no face, and a given or reference has none', () => {
  const problems: Problem[] = [];
  const join = normalizeJoin({ id: 'a', base: { part: { occ: ['pin'] } }, inputs: [{ part: { occ: ['pulley'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], rests: { hand: true, reason: '  held level  ' } }, problems);
  assert.deepEqual(problems, []);
  assert.deepEqual(join?.rests, { hand: true, reason: 'held level' });
  // The physical graph keeps that it is held, never the reason.
  assert.deepEqual((physicalOf({ ...emptyGraph('x'), joins: [got(join, 'join')] }) as { joins: Json[] }).joins[0]?.['rests'], { hand: true });
  for (const rests of [{ hand: true }, { hand: true, reason: ' ' }, { hand: 'yes', reason: 'held' }, { hand: true, face: 'TOP', reason: 'held' }]) {
    const refused: Problem[] = [];
    normalizeJoin({ id: 'a', base: { part: { occ: ['pin'] } }, inputs: [{ part: { occ: ['pulley'] }, how: { kind: 'place', dir: '+z', distance: 20 } }], rests }, refused);
    assert.ok(refused.some(p => /rests \{hand: true, reason\}/.test(p.message)), JSON.stringify(rests));
  }
  const given: Problem[] = [];
  normalizeJoin({ id: 'g', verb: 'given', parts: [{ occ: ['pin'] }], rests: HAND }, given);
  assert.ok(given.some(p => /no rest face/.test(p.message)));
});

test('a unit held in the hand has no bench plane: pieces from below the pin are no bench finding and rest on the pin', async () => {
  const held = fixture({ from: '-z' }), bench = fixture({ from: '-z', rests: { face: 'BOTTOM', reason: 'stands on the pin end' } });
  // On the bench the pieces come up through the plane under the pin.
  assert.ok(bench.proof().find(j => j.join === 'shaft')?.collisions?.some(c => c.other === 'bench:BOTTOM'));
  assert.ok((await bench.check(['shaft'])).find(r => r.join === 'shaft')?.arrivals.some(a => a.findings.some(f => f.blocker === 'bench:BOTTOM')));
  const proof = held.proof().find(j => j.join === 'shaft');
  assert.equal(proof?.status, 'proven', JSON.stringify(proof));
  const checked = (await held.check(['shaft'])).find(r => r.join === 'shaft');
  assert.equal(checked?.status, 'clear');
  assert.deepEqual(handJoins(held.graph), new Set(['shaft']));
  assert.equal(restFaces(held.graph, held.model.chapterOf).has('shaft'), false);
});

test('a part against part collision in the hand is still a finding', async () => {
  const f = fixture();
  // The spacer driven through the spring under it: the sweep's own finding, kept with its answer.
  const sm = f.sm, op = got(got(sm.operations.get('shaft'), 'shaft operations').find(o => o.movers.includes('spacer')), 'spacer operation');
  for (const p of testing.piecesOf(op)) {
    const key = got(testing.keyOf(f.project, sm, f.catalog, op, p.movers), 'answer key');
    const m = key.movers.indexOf('spacer'), q = key.partners.indexOf('spring');
    assert.ok(m >= 0 && q >= 0, JSON.stringify(key));
    writeAnswer(f.project.dataset, key.key, { status: 'collision', probes: 1, findings: [{ m, p: q, phase: 0, at: 12, reason: 'through the spring' }], seat: [], deflection: [], thread: [], contact: [{ m, p: q }], excusedNames: [], order: key.order } as never);
  }
  const proof = f.proof().find(j => j.join === 'shaft');
  assert.equal(proof?.status, 'collision');
  assert.deepEqual(proof?.collisions?.map(c => [c.mover, c.other]), [['spacer', 'spring']]);
});

test('its result goes onto its plate as any unit: the plate keeps its bench plane', async () => {
  const f = fixture({ onto: '-z' });
  // The held unit is fine, and the plate join finds the shaft coming up through the bench under the plate.
  assert.ok(f.proof().find(j => j.join === 'mount')?.collisions?.some(c => c.other === 'bench:BOTTOM'));
  const good = fixture();
  assert.equal(good.proof().find(j => j.join === 'mount')?.status, 'proven');
  assert.equal(good.sm.frames.get('shaft#0')?.kind, 'bench');
});

test('the shaft in sight on its way onto the plate is carried until it lands, and must rest on the plate when it has', () => {
  // In the shaft's chapter the finished shaft stays in sight and is put on from where it waits: its approach start, in the air.
  const f = fixture({ mountChapter: 'Shaft' });
  const op = got(f.sm.operations.get('mount')?.find(o => o.movers.includes('pin')), 'mount operation');
  const waits = got(f.sm.posesBefore.get('mount')?.get('pin'), 'pin pose');
  assert.ok(f.model.steps.some(st => st.join === 'mount' && f.sm.states.get(st.key)?.start.has('pin')), 'the shaft is shown when the step starts');
  assert.deepEqual(waits, op.start.offset);
  assert.ok(Math.hypot(...waits) > 1, 'away from its seat');
  // It rests on nothing there, as any arriving part does: the builder carries it in.
  assert.equal(f.proof().find(j => j.join === 'mount')?.status, 'proven');
});

test('a join continuing a held unit rests on the bench again unless it holds it in the hand too', () => {
  const plain = fixture({ from: '-z', more: 'none' });
  assert.deepEqual(handJoins(plain.graph), new Set(['shaft']));
  assert.equal(groundFacesOf(plain.model).has('more'), false);
  // Its spacer from below goes through the floor plane of the bench it now rests on.
  assert.ok(plain.proof().find(j => j.join === 'more')?.collisions?.some(c => c.other === 'bench:BOTTOM'));
  const held = fixture({ from: '-z', more: HAND });
  assert.deepEqual(handJoins(held.graph), new Set(['shaft', 'more']));
  assert.equal(held.proof().find(j => j.join === 'more')?.status, 'proven');
});

test('the held unit is seen with its axis level: its ground, its views and the gate agree', () => {
  // Pieces going on along Z: a ground whose up is square to Z, the front one first. Along X the floor keeps it level.
  assert.equal(handFace([0, 0, 1]), 'FRONT');
  assert.equal(handFace([0, 0, -1]), 'FRONT');
  assert.equal(handFace([1, 0, 0]), 'BOTTOM');
  assert.equal(handFace([0, 1, 0]), 'BOTTOM');
  assert.equal(handFace(null), 'BOTTOM');
  const f = fixture();
  assert.equal(groundFacesOf(f.model).get('shaft'), 'FRONT');
  // The cells camera-data measures for it keep FRONT's up screen-up.
  assert.ok(cameraCells('FRONT').length > 0);
  assert.ok(cameraCells('FRONT').every(([, q]) => viewLevel(q, 'FRONT').level));
  const compiled = compileGraph(f.model);
  assert.deepEqual(compiled.errors, []);
  const steps = (compiled.doc as { seq: { steps: Json[] } }).seq.steps;
  const shaftStep = got(steps.find(s => s['join'] === 'shaft' || String(s['key']).includes('shaft')), 'shaft step');
  assert.deepEqual((shaftStep['views'] as Record<string, { ground?: Json }>)['0']?.ground, { face: 'FRONT' });
  assert.ok(compiled.cameraSlots.filter(s => s.join === 'shaft').every(s => s.face === 'FRONT'));
  const ctx = gateContext(compiled.doc, f.graph, { model: f.model, support: f.evidence() });
  assert.deepEqual(checkCameras(ctx).filter(p => /GROUND/.test(p.code)), []);
});

test('held in the hand is part of the physical identity, and a supplied unit is held as any unit', () => {
  const held = fixture(), bench = fixture({ rests: { face: 'BOTTOM', reason: 'stands on the pin end' } }), floor = fixture({ rests: null });
  const id = (f: ReturnType<typeof fixture>) => physicalIdentity(f.model, f.sm, 'shaft', f.catalog);
  assert.notEqual(id(held), id(bench));
  assert.notEqual(id(held), id(floor));
  const from = (verb: 'given' | 'reference') => {
    const problems: Problem[] = [];
    const graph = emptyGraph('hand-fixture');
    graph.joins = [
      { id: 'g', verb, parts: [{ occ: ['pin'] }] },
      { id: 'on', base: { result: 'g' }, rests: HAND, inputs: [{ part: { occ: ['pulley'] }, how: { kind: 'place', dir: '+z', distance: 40 } }] },
    ].map(j => got(normalizeJoin(j, problems), 'join'));
    assert.deepEqual(problems, []);
    return got(buildModel(held.project, graph, held.project.samples).samples[0], 'sample');
  };
  // A unit supplied assembled (a given) is picked up and held as any unit.
  const supplied = from('given');
  assert.equal(supplied.frames.get('g#0')?.kind, 'bench');
});

test('a shared view on a held unit resolves on the ground its axis keeps level, as a literal view does', () => {
  const f = fixture();
  f.graph.vars = { 'shaft.view': { type: 'view', value: 'GROUND(FRONT):BACK+LEFT+TOP', why: 'the shaft is seen with its axis level' } };
  got(f.graph.presentation.steps, 'steps')['shaft'] = { camera: { view: { var: 'shaft.view' } } };
  const compiled = compileGraph(buildModel(f.project, f.graph, f.project.samples));
  assert.deepEqual(compiled.errors.filter(e => e.join === 'shaft'), []);
  assert.ok(!compiled.errors.some(e => /VAR_UNRESOLVED/.test(e.code ?? '')), JSON.stringify(compiled.errors));
  const resolved = buildModel(f.project, f.graph, f.project.samples) as unknown as { problems?: { code: string }[] };
  assert.deepEqual((resolved.problems ?? []).filter(p => p.code === 'VAR_UNRESOLVED'), []);
  assert.ok(compiled.cameraSlots.filter(s => s.join === 'shaft').every(s => s.face === 'FRONT'));
});

test('a held inspect with no arrival of its own is seen on the hand face of the unit it works on', () => {
  const f = fixture();
  const build = (rests: Json | null, view: string) => {
    const problems: Problem[] = [];
    const graph = emptyGraph('hand-fixture');
    graph.joins = [
      { id: 'shaft', chapter: 'Shaft', base: { part: { occ: ['pin'] } }, rests: HAND, inputs: ['pulley', 'spring', 'spacer'].map(id => ({ part: { occ: [id] }, how: { kind: 'place', dir: '+z', distance: 40 } })) },
      { id: 'lock', verb: 'inspect', chapter: 'Shaft', base: { result: 'shaft' }, parts: [{ occ: ['pulley'] }], ...(rests === null ? {} : { rests }) },
    ].map(j => got(normalizeJoin(j, problems), 'join'));
    assert.deepEqual(problems, []);
    graph.presentation.steps = { shaft: { camera: { view: 'GROUND(FRONT):BACK+LEFT+TOP', reason: 'the shaft level' } }, lock: { camera: { view, reason: 'the lock on the level shaft' } } };
    return buildModel(f.project, graph, f.project.samples);
  };
  // Held too: it follows its base back to the shaft's arrival, so a level hand view of the shaft is level for it.
  const held = build(HAND, 'GROUND(FRONT):LEFT+TOP');
  assert.equal(groundFacesOf(held).get('lock'), 'FRONT');
  assert.equal(groundFacesOf(held).get('shaft'), 'FRONT');
  const compiled = compileGraph(held);
  assert.deepEqual(compiled.errors.filter(e => e.join === 'lock'), []);
  assert.ok(compiled.cameraSlots.filter(s => s.join === 'lock').every(s => s.face === 'FRONT'));
  // A view that leans on that face plays as written, and its warning says the unit is held in the hand.
  const leaning = compileGraph(build(HAND, 'GROUND(BOTTOM):BACK+RIGHT')), warned = leaning.warnings.filter(e => e.join === 'lock' && e.code === 'VIEW_NOT_LEVEL');
  assert.ok(warned.some(e => /held in the hand, seen on FRONT/.test(e.message)), JSON.stringify(warned));
  const views = (leaning.doc as { seq: { steps: Json[] } }).seq.steps.find(s => s['key'] === 'js_lock')?.['views'] as Record<string, Json> | undefined;
  assert.deepEqual([views?.['0']?.['r'], views?.['0']?.['ground']], [gizmoView('GROUND(BOTTOM):BACK+RIGHT'), { face: 'FRONT' }]);
  // Not held: it rests on the floor as before.
  assert.equal(groundFacesOf(build(null, 'GROUND(BOTTOM):BACK+RIGHT')).has('lock'), false);
});

/** A model of the fixture's parts built from these joins, with no standing problem. */
function chain(raw: Json[]) {
  const f = fixture(), graph = emptyGraph('hand-fixture'), problems: Problem[] = [];
  graph.joins = raw.map(j => got(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  const model = buildModel(f.project, graph, f.project.samples);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  return model;
}
const zShaft = (rests: Json | null = HAND): Json => ({ id: 'shaft', chapter: 'Shaft', base: { part: { occ: ['pin'] } }, rests, inputs: ['pulley', 'spring'].map(id => ({ part: { occ: [id] }, how: { kind: 'place', dir: '+z', distance: 40 } })) });
const inspectOf = (id: string, base: string, rests: Json | null = HAND): Json => ({ id, verb: 'inspect', chapter: 'Shaft', base: { result: base }, parts: [{ occ: ['pulley'] }], rests });

test('a held join with arrivals of its own keeps its own axis, whatever their kind', () => {
  // A held +X actuate after a +Z shaft: its own arrival is skipped for the axis, so it stays on the floor as before.
  const m = chain([zShaft(), { id: 'move', verb: 'actuate', chapter: 'Shaft', base: { result: 'shaft' }, rests: HAND, motion: { kind: 'translate', dir: '+x', distance: 10 } }]);
  const arrivals = got(got(m.samples[0], 'sample').nodes.get('move'), 'move').instances.flatMap(i => i.arrivals);
  assert.equal(arrivals[0]?.kind, 'actuate');
  assert.equal(groundFacesOf(m).get('move'), 'BOTTOM');
  m.graph.presentation.steps = { shaft: { camera: { view: 'GROUND(FRONT):LEFT+TOP', reason: 'shaft level' } }, move: { camera: { view: 'GROUND(BOTTOM):BACK+RIGHT', reason: 'existing movement view' } } };
  assert.deepEqual(compileGraph(m).errors, []);
  // A held continuation placing its piece along X keeps its own axis over the shaft's.
  const more = chain([zShaft(), { id: 'more', chapter: 'Shaft', base: { result: 'shaft' }, rests: HAND, inputs: [{ part: { occ: ['spacer'] }, how: { kind: 'place', dir: '+x', distance: 40 } }] }]);
  assert.equal(groundFacesOf(more).get('shaft'), 'FRONT');
  assert.equal(groundFacesOf(more).get('more'), 'BOTTOM');
});

test('a held inspect follows its base to the nearest join with an arrival, held or not', () => {
  // A shaft built on the bench: the held inspect takes its +Z axis.
  const bench = chain([zShaft({ face: 'BOTTOM', reason: 'bench' }), inspectOf('lock', 'shaft')]);
  assert.equal(groundFacesOf(bench).get('shaft'), 'BOTTOM');
  assert.equal(groundFacesOf(bench).get('lock'), 'FRONT');
  // A stationary join on the bench between them moves nothing: the walk goes on past it.
  const between = chain([zShaft(), inspectOf('bench', 'shaft', { face: 'TOP', reason: 'bench' }), inspectOf('lock', 'bench')]);
  assert.equal(groundFacesOf(between).get('bench'), 'TOP');
  assert.equal(groundFacesOf(between).get('lock'), 'FRONT');
  // The nearest arrival wins: a bench join placing along X after the held shaft.
  const nearest = chain([zShaft(), { id: 'bench', chapter: 'Shaft', base: { result: 'shaft' }, rests: { face: 'BOTTOM', reason: 'bench' }, inputs: [{ part: { occ: ['spacer'] }, how: { kind: 'place', dir: '+x', distance: 40 } }] }, inspectOf('lock', 'bench')]);
  assert.equal(groundFacesOf(nearest).get('lock'), 'BOTTOM');
});

test('a held inspect on a given, in a cycle or on a missing join stays on the floor', () => {
  for (const how of [undefined, { kind: 'place', dir: '+z', distance: 40 }]) {
    const m = chain([{ id: 'g', verb: 'given', parts: [{ occ: ['pin', 'pulley', 'spring', 'spacer'] }], ...(how ? { how } : {}) }, inspectOf('lock', 'g')]);
    assert.equal(groundFacesOf(m).get('lock'), 'BOTTOM');
  }
  for (const joins of [[inspectOf('a', 'b'), inspectOf('b', 'a')], [inspectOf('a', 'a')], [inspectOf('a', 'missing')]]) {
    const m = { graph: { joins }, samples: [], chapterOf: new Map() } as unknown as Parameters<typeof groundFacesOf>[0];
    assert.equal(groundFacesOf(m).get('a'), 'BOTTOM');
  }
});

test('a repeated held inspect compiles every copy on the face it takes from its base', () => {
  const f = fixture();
  for (const name of ['pin', 'pulley', 'spring', 'spacer']) {
    const source = got(f.project.occ.get(name), 'source'), id = `${name}2`;
    const shift = (v: readonly number[]): [number, number, number] => [(v[0] ?? 0) + 100, v[1] ?? 0, v[2] ?? 0];
    const box: Box = { min: shift(source.box.min), max: shift(source.box.max) };
    f.project.occ.set(id, { ...source, occId: id, key: `occ|${id}`, path: [id], box, local: box, center: boxCenter(box) });
    got(f.project.samples[0], 'sample').occIds.add(id);
  }
  const graph = emptyGraph('hand-fixture'), problems: Problem[] = [];
  graph.joins = [
    { id: 'shaft', chapter: 'Shaft', base: { part: { occ: ['pin', 'pin2'] } }, rests: HAND, inputs: [{ part: { occ: ['pulley', 'pulley2'] }, how: { kind: 'place', dir: '+z', distance: 40 } }] },
    { id: 'lock', verb: 'inspect', chapter: 'Shaft', base: { result: 'shaft' }, rests: HAND, parts: [{ occ: ['pulley', 'pulley2'] }] },
  ].map(j => got(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  const m = buildModel(f.project, graph, f.project.samples);
  assert.deepEqual(m.problems.filter(p => !p.warning), []);
  assert.equal(got(got(m.samples[0], 'sample').nodes.get('lock'), 'lock').instances.length, 2);
  assert.equal(groundFacesOf(m).get('lock'), 'FRONT');
  const compiled = compileGraph(m), slots = compiled.cameraSlots.filter(s => s.join === 'lock');
  assert.deepEqual(compiled.errors, []);
  assert.ok(slots.length > 0);
  assert.ok(slots.every(s => s.face === 'FRONT'), JSON.stringify(slots));
});


test('an explicit held-work view keeps the chosen up direction without adding a bench or a contact', () => {
  const problems: Problem[] = [];
  const raw = {id:'held',base:{part:{occ:['pin']}},inputs:[{part:{occ:['pulley']},how:{kind:'place',dir:'+z',distance:40}}],rests:{hand:true,viewFace:'bottom',reason:'A helper holds this unit upright while its parts are fastened'}};
  const join = normalizeJoin(raw,problems);
  assert.deepEqual(problems,[]);
  assert.deepEqual(join?.rests,{hand:true,viewFace:'BOTTOM',reason:raw.rests.reason});
  assert.deepEqual(normalizeJoin(JSON.parse(JSON.stringify(join)),problems)?.rests,join?.rests,'saved source keeps the preference');
  const explicit = fixture({rests:{...HAND,viewFace:'BOTTOM'}}), ordinary=fixture();
  assert.equal(groundFacesOf(explicit.model).get('shaft'),'BOTTOM');
  assert.equal(restFaces(explicit.graph,explicit.model.chapterOf).has('shaft'),false);
  assert.equal(physicalIdentity(explicit.model,explicit.sm,'shaft',explicit.catalog),physicalIdentity(ordinary.model,ordinary.sm,'shaft',ordinary.catalog));
  const compiled=compileGraph(explicit.model);
  assert.deepEqual(compiled.errors,[]);
  const slots=compiled.cameraSlots.filter(slot=>slot.join==='shaft');
  assert.ok(slots.length);
  assert.ok(slots.every(slot=>slot.face==='BOTTOM'));
  const bad:Problem[]=[];
  normalizeJoin({...raw,rests:{...raw.rests,viewFace:'SIDEWAYS'}},bad);
  assert.ok(bad.length);
});

test('changing only the held-work view refreshes shared cameras through the model cache',()=>{
  const f=fixture();
  const view=got(groundViews('BOTTOM').find(v=>!viewLevel(got(gizmoView(v),'gizmo view'),'FRONT').level),'a view whose ground differs');
  f.graph.vars={held_view:{type:'view',value:view,why:'Keep the held work upright'}};
  got(f.graph.presentation.steps,'steps')['shaft']={title:'Build the held unit',camera:{view:{var:'held_view'},reason:'Keep the held work upright'}};
  checkGraph(f.project,f.graph);
  const changed=structuredClone(f.graph);
  Object.assign(got(got(changed.joins[0],'shaft').rests,'held rest'),{viewFace:'BOTTOM'});
  assert.deepEqual(physicalOf(changed),physicalOf(f.graph),'the preference changes no mechanics');
  const after=checkGraph(f.project,changed);
  assert.equal(after.model.graph.presentation.steps?.['shaft']?.camera?.view,view);
});
