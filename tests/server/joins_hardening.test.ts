import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { GeometryUnavailable, geometryEngine, withGeometryEngine } from '../../server/joins/engine.ts';
import type { GeometryEngine, GeometryReadRequest } from '../../server/joins/engine.ts';
import { freeDirections, geometryRead, testingReads } from '../../server/joins/reads.ts';
import { Refused, emptyGraph, normalizeJoin, type Join } from '../../server/joins/model.ts';
import { at, must } from '../../server/checked.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { turnMatrix } from '../../server/joins/working.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { reportReceipt, reportsFile } from '../../server/joins/history.ts';
import { storePlan } from './stored_plan.support.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-hardening-'));
const storeDir = path.join(root, 'store');
process.env['JOINS_STORE_DIR'] = storeDir;
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');

const { handle } = await import('../../server/joins/api.ts');
const { readGraphState, storePaths, storedGraphSha } = await import('../../server/joins/store.ts');

after(() => fs.rmSync(root, { recursive: true, force: true }));

type Json = Record<string, unknown>;
const I4 = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];

function makeBoxOcc(id: string, name: string, min: Vec3, max: Vec3): Occurrence {
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  return { key: `occ|${id}`, occId: id, geomId: id, name, path: ['Root', `${name}:1`], scope: ['Root'], world: I4.map(r => [...r]), box: { min, max }, local: { min, max }, center, fastener: null, deflection: null };
}

function syntheticProject(parts: Occurrence[]): { project: Project; sample: Sample } {
  const occ = new Map(parts.map(p => [p.occId, p]));
  const sample: Sample = { key: 'cfg', params: {}, family: 'cfg', label: 'cfg', code: 'cfg', evaluation: 'cfg', occIds: new Set(occ.keys()), seatsHash: 'h', seat: id => occ.get(id) };
  const project: Project = { dataset: 'synth', projectId: 'synth', root, occ, samples: [sample], space: { axes: [], dimensions: [] }, checkSamples: new Map([['cfg', sample]]), factsHash: 'h', connections: [], connectionsOf: new Map(), contentHash: 'h', inputs: [], background: new Set() };
  return { project, sample };
}

function mockReadsEngine(sample: Sample, onRequest: (body: GeometryReadRequest, timeoutMs?: number) => Record<string, unknown> | Promise<Record<string, unknown>>, generation: number): GeometryEngine {
  const base = geometryEngine('solidcraft');
  return {
    ...base,
    name: 'mock-reads',
    buildSources: (_p, _s, wanted) => ({ files: [], source: new Map([...(wanted ?? sample.occIds)].map(id => [id, { file: 'fixture.step', path: id }])) }),
    knownCatalog: () => ({ key: 'k', frame: { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0], residualMm: 0 }, solids: new Map(), missing: new Map() }),
    reads: { generation, pid: 1, request: async (body, timeoutMs) => onRequest(body, timeoutMs), close: () => undefined, kill: () => undefined },
  };
}

test('missing CAD candidates in the sweep never report clear: true on obstruction or free-directions', async () => {
  const mover = makeBoxOcc('occ_mover', 'Screw', [0, 0, 0], [2, 2, 10]);
  const missingBlocker = makeBoxOcc('occ_wall', 'MissingWall', [-5, -5, 15], [5, 5, 20]);
  const { project, sample } = syntheticProject([mover, missingBlocker]);
  const graph = emptyGraph(project.dataset), model = () => buildModel(project, graph);
  const requests: GeometryReadRequest[] = [];
  const engine = mockReadsEngine(sample, body => {
    requests.push(body);
    if ('load' in body) {
      return {
        ok: true,
        loaded: ['occ_mover'],
        missing: ['occ_wall'],
        why: { occ_wall: 'missing in CAD source' },
        placed: { occ_mover: I4.flat() },
        boxes: { occ_mover: [0, 0, 0, 2, 2, 10] },
      };
    }
    return { ok: true, paths: [{ hits: {} }], seat: {} };
  }, 9001);

  const obs = await withGeometryEngine(engine, () => geometryRead(project, model, { op: 'obstruction', config: 'cfg', part: 'occ_mover', dir: '+z', distance: 30 }, {}));
  assert.notEqual(obs['clear'], true, `missing CAD must never report clear: true: ${JSON.stringify(obs)}`);
  assert.equal(obs['unproven'], true, JSON.stringify(obs));
  assert.equal(obs['freeMm'], undefined, `unproven obstruction must omit freeMm: ${JSON.stringify(obs)}`);
  assert.equal(obs['attemptedMm'], 30, `unproven obstruction reports attemptedMm: ${JSON.stringify(obs)}`);
  assert.doesNotMatch(String(obs['reading']), /no present part is in the way, by their boxes/);
  assert.notEqual(obs['engine'], 'boxes (no present part in the way)');
  assert.equal((obs['notRead'] as Json[]).length, 1);

  const fd = await withGeometryEngine(engine, () => geometryRead(project, model, { op: 'free-directions', config: 'cfg', part: 'occ_mover' }, {}));
  const dirs = fd['directions'] as Json[];
  const plusZ = dirs.find(d => d['dir'] === '+z');
  assert.equal(plusZ?.['clear'], false, JSON.stringify(plusZ));
  assert.equal(plusZ?.['unproven'], true, JSON.stringify(plusZ));
  assert.equal(plusZ?.['clearAfterMm'], undefined, `unproven direction must omit clearAfterMm: ${JSON.stringify(plusZ)}`);
  assert.equal(plusZ?.['freeMm'], undefined, `unproven direction must omit freeMm: ${JSON.stringify(plusZ)}`);
  assert.equal(typeof plusZ?.['attemptedMm'], 'number', `unproven direction reports attemptedMm: ${JSON.stringify(plusZ)}`);
  assert.ok(Number(plusZ?.['attemptedMm']) > 0, JSON.stringify(plusZ));
  assert.doesNotMatch(String(fd['reading']), /meets undefined/);
});

test('the brief of a join and free-directions give the same ways out, as far as each other', async () => {
  const head: Vec3 = [0.5, 0, Math.cos(Math.PI / 6)];
  const screw: Occurrence = { ...makeBoxOcc('occ_mover', 'Screw', [0, 0, 0], [2, 2, 10]), fastener: { axis: head, head: null, inferredHead: head, headFrom: 'its shape' } };
  const { project, sample } = syntheticProject([screw, makeBoxOcc('occ_wall', 'Wall', [-5, -5, 40], [5, 5, 50]), makeBoxOcc('occ_base', 'Base', [-5, -5, -10], [5, 5, -1])]);
  const join = (id: string, name: string, base: unknown): Join => must(normalizeJoin({ id, verb: 'join', base, inputs: [{ part: { name }, how: { kind: 'place', dir: '+z', distance: 60 } }] }, []), id);
  const graph = { ...emptyGraph(project.dataset), joins: [join('wall', 'Wall', { part: { name: 'Base' } }), join('fit', 'Screw', { result: 'wall' })] }, model = buildModel(project, graph), casts: unknown[] = [];
  const engine = mockReadsEngine(sample, body => {
    if ('load' in body) return { ok: true, loaded: ['occ_mover', 'occ_wall', 'occ_base'], placed: {}, boxes: {} };
    const { paths } = body as unknown as { paths: Vec3[][] };
    casts.push(paths);
    return { ok: true, paths: paths.map(([leg]) => ({ hits: leg && leg[2] > 30 && leg[0] === 0 ? { occ_wall: { travel: 30, mover: 'occ_mover', kind: 'hit' } } : {} })), seat: {} };
  }, 9003);
  const [brief] = await withGeometryEngine(engine, () => freeDirections(project, model, at(model.samples, 0), 'fit')) as unknown as { directions: Json[]; driverAccess: Json }[];
  const asked = await withGeometryEngine(engine, () => geometryRead(project, () => model, { op: 'free-directions', config: 'cfg', part: 'occ_mover', at: 'fit' }, {}));
  assert.ok(brief?.directions.length === 7, JSON.stringify(brief));
  assert.deepEqual(brief.directions, asked['directions']);
  assert.deepEqual(casts[0], casts[1], 'both go as far');
  assert.equal(brief.directions.find(d => d['dir'] === '+z')?.['freeMm'], 30);
  assert.equal(brief.driverAccess['headSide'], true, 'a head read from its shape counts too');
});

test('the ways out of a tool are read from the CAD of the part it stands in for, and past the time budget nothing is asked', async () => {
  const { project, sample } = syntheticProject([makeBoxOcc('occ_pin', 'Pin', [0, 0, 0], [2, 2, 10]), makeBoxOcc('occ_base', 'Base', [-5, -5, -10], [5, 5, -1])]);
  const join = must(normalizeJoin({ id: 'guide', verb: 'tool', base: { part: { name: 'Base' } }, inputs: [{ part: { name: 'Pin' }, how: { kind: 'place', dir: '+z', distance: 40 } }] }, []), 'guide');
  const model = buildModel(project, { ...emptyGraph(project.dataset), joins: [join] }), tool = must(model.samples[0]?.operations.get('guide')?.[0]?.movers[0], 'the tool');
  assert.notEqual(tool, 'occ_pin', 'a tool moves a part of its own');
  const asked: GeometryReadRequest[] = [];
  const engine: GeometryEngine = {
    ...mockReadsEngine(sample, body => { asked.push(body); return 'load' in body ? { ok: true, loaded: [tool, 'occ_base'], placed: {}, boxes: {} } : { ok: true, paths: (body as unknown as { paths: unknown[] }).paths.map(() => ({ hits: {} })), seat: {} }; }, 9005),
    buildSources: () => ({ files: [], source: new Map(['occ_pin', 'occ_base'].map(id => [id, { file: 'fixture.step', path: id }])) }),
  };
  const read = (timeoutMs?: number) => withGeometryEngine(engine, () => freeDirections(project, model, at(model.samples, 0), 'guide', timeoutMs === undefined ? {} : { timeoutMs })) as unknown as Promise<{ directions: Json[]; reason?: string }[]>;
  const [ways] = await read();
  assert.equal(ways?.directions.length, 6, JSON.stringify(ways));
  assert.ok(ways.directions.every(d => d['clear'] === true));
  for (const budget of [-1, NaN]) {
    const before = asked.length, [late] = await read(budget);
    assert.deepEqual([late?.directions, asked.length], [[], before], String(budget));
    assert.match(late?.reason ?? '', /request budget expired/);
  }
});

test('a way out the movement check cannot confirm from the seat stays free and says so', async () => {
  const { project, sample } = syntheticProject([makeBoxOcc('occ_mover', 'Nut', [0, 0, 0], [2, 2, 2]), makeBoxOcc('occ_base', 'Slot', [-5, -5, -1], [5, 5, 3])]);
  const join = must(normalizeJoin({ id: 'fit', verb: 'join', base: { part: { name: 'Slot' } }, inputs: [{ part: { name: 'Nut' }, how: { kind: 'place', dir: '+z', distance: 60 } }] }, []), 'fit');
  const model = buildModel(project, { ...emptyGraph(project.dataset), joins: [join] });
  const engine: GeometryEngine = {
    ...mockReadsEngine(sample, body => 'load' in body ? { ok: true, loaded: ['occ_mover', 'occ_base'], placed: {}, boxes: {} } : { ok: true, paths: (body as unknown as { paths: unknown[] }).paths.map(() => ({ hits: {} })), seat: { occ_base: { movers: ['occ_mover'], overlap: false } } }, 9008),
    solidCatalog: () => Promise.reject(new GeometryUnavailable('request budget expired during CAD geometry work')),
  };
  const [brief] = await withGeometryEngine(engine, () => freeDirections(project, model, at(model.samples, 0), 'fit')) as unknown as { directions: Json[] }[];
  assert.deepEqual(brief?.directions.map(d => [d['clear'], d['seatConfirmed']]), Array.from({ length: 6 }, () => [true, false]));
  const read = await withGeometryEngine(engine, () => geometryRead(project, () => model, { op: 'free-directions', config: 'cfg', part: 'occ_mover', at: 'fit' }, {}));
  assert.deepEqual(read['directions'], brief?.directions);
});

test('an error while one part of a join is confirmed leaves the answers of its other parts', async () => {
  const { project, sample } = syntheticProject([makeBoxOcc('occ_one', 'Nut one', [0, 0, 0], [2, 2, 2]), makeBoxOcc('occ_two', 'Nut two', [0, 20, 0], [2, 22, 2]), makeBoxOcc('occ_base', 'Slot', [-5, -5, -1], [5, 25, 3])]);
  const nut = (name: string) => ({ part: { name }, how: { kind: 'place', dir: '+z', distance: 60 } });
  const model = buildModel(project, { ...emptyGraph(project.dataset), joins: [must(normalizeJoin({ id: 'fit', verb: 'join', base: { part: { name: 'Slot' } }, inputs: [nut('Nut one'), nut('Nut two')] }, []), 'fit')] });
  let mover = '', confirmed = 0;
  const engine: GeometryEngine = {
    ...mockReadsEngine(sample, body => {
      if ('load' in body) return { ok: true, loaded: ['occ_one', 'occ_two', 'occ_base'], placed: {}, boxes: {} };
      const { movers, paths } = body as unknown as { movers: string[]; paths: unknown[] };
      mover = movers[0] ?? '';
      return { ok: true, paths: paths.map(() => ({ hits: {} })), seat: { occ_base: { movers: [mover], overlap: false } } };
    }, 9010),
    solidCatalog: () => Promise.reject(confirmed++ < 6 ? new GeometryUnavailable('request budget expired during CAD geometry work') : new Error('the answers folder cannot be written')),
  };
  const [one, two] = await withGeometryEngine(engine, () => freeDirections(project, model, at(model.samples, 0), 'fit')) as unknown as { directions: Json[]; status?: string; reason?: string }[];
  assert.deepEqual([one?.directions.length, one?.status], [6, undefined], JSON.stringify(one));
  assert.deepEqual([two?.directions, two?.status, two?.reason], [[], 'unchecked', 'the answers folder cannot be written']);
});

test('a free-directions read without anything to confirm does not work out the graph', async () => {
  const { project, sample } = syntheticProject([makeBoxOcc('occ_mover', 'Nut', [0, 0, 0], [2, 2, 2]), makeBoxOcc('occ_base', 'Slot', [-5, -5, -1], [5, 5, 3])]);
  const engine = mockReadsEngine(sample, body => 'load' in body ? { ok: true, loaded: ['occ_mover', 'occ_base'], placed: {}, boxes: {} } : { ok: true, paths: (body as unknown as { paths: unknown[] }).paths.map(() => ({ hits: {} })), seat: { occ_base: { movers: ['occ_mover'], overlap: false } } }, 9011);
  const read = await withGeometryEngine(engine, () => geometryRead(project, () => { throw new Error('the graph was worked out'); }, { op: 'free-directions', config: 'cfg', part: 'occ_mover' }, {}));
  assert.ok((read['directions'] as Json[]).every(d => d['clear'] === true && d['seatConfirmed'] === false), JSON.stringify(read['directions']));
});

test('a budget that runs out while the CAD loads is refused before the worker is asked again', async t => {
  const { project, sample } = syntheticProject([makeBoxOcc('occ_mover', 'Screw', [0, 0, 0], [2, 2, 10]), makeBoxOcc('occ_base', 'Base', [-5, -5, -10], [5, 5, -1])]);
  const join = must(normalizeJoin({ id: 'fit', verb: 'join', base: { part: { name: 'Base' } }, inputs: [{ part: { name: 'Screw' }, how: { kind: 'place', dir: '+z', distance: 60 } }] }, []), 'fit');
  const model = buildModel(project, { ...emptyGraph(project.dataset), joins: [join] }), limits: [string, number][] = [];
  const now = performance.now.bind(performance);
  let later = 0;
  t.mock.method(performance, 'now', () => now() + later);
  const engine = mockReadsEngine(sample, (body, timeoutMs) => {
    limits.push(['load' in body ? 'load' : 'cast', timeoutMs ?? Infinity]);
    if ('load' in body) later = 70000;
    return 'load' in body ? { ok: true, loaded: ['occ_mover', 'occ_base'], placed: {}, boxes: {} } : { ok: true, paths: (body as unknown as { paths: unknown[] }).paths.map(() => ({ hits: {} })), seat: {} };
  }, 9006);
  const [late] = await withGeometryEngine(engine, () => freeDirections(project, model, at(model.samples, 0), 'fit', { timeoutMs: 60000 })) as unknown as { directions: Json[]; reason?: string }[];
  assert.deepEqual(limits.map(([what]) => what), ['load'], 'the cast is never asked');
  assert.ok(limits.every(([, ms]) => ms > 0 && ms <= 60000), `the load has the budget of the read: ${JSON.stringify(limits)}`);
  assert.match(late?.reason ?? '', /request budget expired/);
});

test('reads at a join with a tool in the scene know the tool: as the part that moves, as a neighbour and as what is in the way', async () => {
  const { project, sample } = syntheticProject([makeBoxOcc('occ_pin', 'Pin', [0, 0, 20], [2, 2, 30]), makeBoxOcc('occ_base', 'Base', [-5, -5, -10], [5, 5, -1]), makeBoxOcc('occ_screw', 'Screw', [0, 0, 0], [2, 2, 10])]);
  const made = (raw: Json): Join => must(normalizeJoin(raw, []), String(raw['id']));
  const joins = [made({ id: 'guide', verb: 'tool', base: { part: { name: 'Base' } }, inputs: [{ part: { name: 'Pin' }, how: { kind: 'place', dir: '+z', distance: 40 } }] }), made({ id: 'fit', verb: 'join', base: { result: 'guide' }, inputs: [{ part: { name: 'Screw' }, how: { kind: 'place', dir: '+x', distance: 40 } }] })];
  const model = buildModel(project, { ...emptyGraph(project.dataset), joins }), tool = must(model.samples[0]?.operations.get('guide')?.[0]?.movers[0], 'the tool');
  assert.ok([...must(model.samples[0]?.operations.get('fit')?.[0], 'fit').present].includes(tool), 'the tool stands there while the screw goes in');
  const engine: GeometryEngine = {
    ...mockReadsEngine(sample, body => 'load' in body ? { ok: true, loaded: [tool, 'occ_base', 'occ_screw'], placed: {}, boxes: {} }
      : 'nearby' in body ? { ok: true, near: { [tool]: { d: 10, lb: 10, ub: 10, a: [1, 1, 10], b: [1, 1, 20] } } }
        : { ok: true, hits: {}, seat: {}, paths: ((body as { paths?: Vec3[][] }).paths ?? []).map(([leg]) => ({ hits: leg && leg[2] > 0 && (body as unknown as { others: string[] }).others.includes(tool) ? { [tool]: { travel: 10, mover: 'occ_screw', kind: 'hit' } } : {} })) }, 9007),
    buildSources: () => ({ files: [], source: new Map(['occ_pin', 'occ_base', 'occ_screw'].map(id => [id, { file: 'fixture.step', path: id }])) }),
  };
  const read = (req: Json): Promise<Json> => withGeometryEngine(engine, () => geometryRead(project, () => model, { config: 'cfg', ...req }, {}));
  const ways = await read({ op: 'free-directions', part: 'Screw', at: 'fit' });
  assert.equal((ways['directions'] as Json[]).find(d => d['dir'] === '+z')?.['blockedBy'], 'Pin');
  assert.equal(((await read({ op: 'obstruction', part: 'Screw', at: 'fit', dir: '+z' }))['first'] as Json)['part'], 'Pin');
  const near = await read({ op: 'neighbours', part: 'Screw', at: 'fit', within: 15 });
  assert.deepEqual((near['neighbours'] as Json[]).map(n => [n['part'], n['occ']]), [['Pin', tool]]);
  // The tool itself, by the name of the part it stands in for and by its own id.
  for (const part of ['Pin', tool]) assert.deepEqual((await read({ op: 'free-directions', part, at: 'guide' }))['moving'], [{ part: 'Pin', occ: tool }], part);
  // Without a join, or in a read that has none, there is no tool.
  for (const req of [...['free-directions', 'obstruction', 'neighbours'].map(op => ({ op, dir: '+z' })), { op: 'distance', a: tool, b: 'Base' }, ...['features', 'rest-faces', 'brep', 'faces'].map(op => ({ op }))]) {
    await assert.rejects(read({ part: tool, ...req }), (e: unknown) => e instanceof Refused && e.problems[0]?.code === 'UNKNOWN_PART', req.op);
  }
  await assert.rejects(read({ op: 'features', part: tool, at: 'guide' }), (e: unknown) => e instanceof Refused && e.problems[0]?.code === 'UNKNOWN_PART');
  await assert.rejects(read({ op: 'neighbours', part: 'occ_screw~guide', at: 'fit' }), Refused, 'a tool that is not there');
});

test('a neighbour a part is declared to flex into is named as declared, with a limit or without one', async () => {
  const pad = (into: unknown): Occurrence => ({ ...makeBoxOcc('occ_pad', 'Insulation', [0, 0, 0], [20, 20, 5]), deflection: { kind: 'spring', into } as Occurrence['deflection'] });
  for (const into of [['Screw'], [{ pattern: 'Screw', maxMm: 0.651 }]]) {
    const { project, sample } = syntheticProject([pad(into), makeBoxOcc('occ_screw', 'Screw', [5, 5, 4], [8, 8, 12])]), graph = emptyGraph(project.dataset);
    const engine = mockReadsEngine(sample, body => 'load' in body ? { ok: true, loaded: ['occ_pad', 'occ_screw'], placed: {}, boxes: {} } : { ok: true, near: { occ_screw: { d: 0, lb: 0, ub: 0, overlap: true, a: [6, 6, 5], b: [6, 6, 4] } } }, 9004);
    const read = await withGeometryEngine(engine, () => geometryRead(project, () => buildModel(project, graph), { op: 'neighbours', config: 'cfg', part: 'occ_pad' }, {}));
    assert.equal(at(read['neighbours'] as Json[], 0)['declared'], 'Insulation is declared a spring into Screw', JSON.stringify(into));
  }
});

test('unread CAD ahead of a farther loaded hit marks obstruction and free-directions unproven without claiming freeMm', async () => {
  const mover = makeBoxOcc('occ_mover', 'Screw', [0, 0, 0], [2, 2, 10]);
  const unreadNear = makeBoxOcc('occ_unread', 'UnreadNearWall', [-5, -5, 13], [5, 5, 16]);
  const loadedFar = makeBoxOcc('occ_loaded', 'LoadedFarWall', [-5, -5, 30], [5, 5, 35]);
  const { project, sample } = syntheticProject([mover, unreadNear, loadedFar]);
  const graph = emptyGraph(project.dataset), model = () => buildModel(project, graph);
  const engine = mockReadsEngine(sample, body => {
    if ('load' in body) {
      return {
        ok: true,
        loaded: ['occ_mover', 'occ_loaded'],
        missing: ['occ_unread'],
        why: { occ_unread: 'missing in CAD source' },
        placed: { occ_mover: I4.flat(), occ_loaded: I4.flat() },
        boxes: { occ_mover: [0, 0, 0, 2, 2, 10], occ_loaded: [-5, -5, 30, 5, 5, 35] },
      };
    }
    if ('cast' in body && 'paths' in body && body.paths) {
      return {
        ok: true,
        paths: body.paths.map(legs => {
          const z = legs[0]?.[2] ?? 0;
          return z > 0
            ? { hits: { occ_loaded: { travel: 20, slope: 1, band: 0, leg: 0, mover: 'occ_mover', kind: 'vertex-face', point: [1, 1, 30], face: { kind: 'plane', normal: [0, 0, -1] } } } }
            : { hits: {} };
        }),
        seat: {},
      };
    }
    return { ok: true };
  }, 9004);

  const obs = await withGeometryEngine(engine, () => geometryRead(project, model, { op: 'obstruction', config: 'cfg', part: 'occ_mover', dir: '+z', distance: 30 }, {}));
  assert.equal(obs['unproven'], true, JSON.stringify(obs));
  assert.equal(obs['freeMm'], undefined, `unread obstacle ahead of loaded hit must omit freeMm: ${JSON.stringify(obs)}`);
  assert.equal(obs['attemptedMm'], 30, JSON.stringify(obs));
  assert.equal((obs['first'] as Json)?.['occ'], 'occ_loaded');
  assert.doesNotMatch(String(obs['reading']), /moves 20 mm free/);
  assert.match(String(obs['reading']), /unproven/);

  const fd = await withGeometryEngine(engine, () => geometryRead(project, model, { op: 'free-directions', config: 'cfg', part: 'occ_mover' }, {}));
  const plusZ = (fd['directions'] as Json[]).find(d => d['dir'] === '+z');
  assert.equal(plusZ?.['clear'], false, JSON.stringify(plusZ));
  assert.equal(plusZ?.['unproven'], true, JSON.stringify(plusZ));
  assert.equal(plusZ?.['freeMm'], undefined, `unproven direction with farther loaded hit must omit freeMm: ${JSON.stringify(plusZ)}`);
  assert.equal(plusZ?.['blockedBy'], 'LoadedFarWall');
  assert.equal(plusZ?.['loadedAtMm'], 20);
  assert.match(String(fd['reading']), /unproven/);

  // Conversely, an unread part strictly behind a closer loaded hit does not invalidate the closer proven hit.
  const loadedNear = makeBoxOcc('occ_near_loaded', 'LoadedNearWall', [-5, -5, 15], [5, 5, 20]);
  const unreadFar = makeBoxOcc('occ_far_unread', 'UnreadFarWall', [-5, -5, 36], [5, 5, 40]);
  const behind = syntheticProject([mover, loadedNear, unreadFar]);
  const behindGraph = emptyGraph(behind.project.dataset), behindModel = () => buildModel(behind.project, behindGraph);
  const behindEngine = mockReadsEngine(behind.sample, body => {
    if ('load' in body) {
      return {
        ok: true,
        loaded: ['occ_mover', 'occ_near_loaded'],
        missing: ['occ_far_unread'],
        why: { occ_far_unread: 'missing in CAD source' },
        placed: { occ_mover: I4.flat(), occ_near_loaded: I4.flat() },
        boxes: { occ_mover: [0, 0, 0, 2, 2, 10], occ_near_loaded: [-5, -5, 15, 5, 5, 20] },
      };
    }
    return {
      ok: true,
      paths: [{ hits: { occ_near_loaded: { travel: 5, slope: 1, band: 0, leg: 0, mover: 'occ_mover', kind: 'vertex-face', point: [1, 1, 15], face: { kind: 'plane', normal: [0, 0, -1] } } } }],
      seat: {},
    };
  }, 9005);
  const obsBehind = await withGeometryEngine(behindEngine, () => geometryRead(behind.project, behindModel, { op: 'obstruction', config: 'cfg', part: 'occ_mover', dir: '+z', distance: 35 }, {}));
  assert.equal(obsBehind['unproven'], undefined, JSON.stringify(obsBehind));
  assert.equal(obsBehind['freeMm'], 5, JSON.stringify(obsBehind));
});

test('obstruction, free-directions and directional neighbours pass seatedFit: true consistently and allow opt-out', async () => {
  const mover = makeBoxOcc('occ_bolt', 'Bolt', [0, 0, 0], [2, 2, 10]);
  const plate = makeBoxOcc('occ_plate', 'Plate', [-5, -5, -1], [5, 5, 5]);
  const { project, sample } = syntheticProject([mover, plate]);
  const graph = emptyGraph(project.dataset), model = () => buildModel(project, graph);
  const castCalls: GeometryReadRequest[] = [];
  const engine = mockReadsEngine(sample, body => {
    if ('load' in body) {
      return { ok: true, loaded: ['occ_bolt', 'occ_plate'], missing: [], why: {}, placed: { occ_bolt: I4.flat(), occ_plate: I4.flat() }, boxes: { occ_bolt: [0, 0, 0, 2, 2, 10], occ_plate: [-5, -5, -1, 5, 5, 5] } };
    }
    if ('cast' in body) {
      castCalls.push(body);
      if ('paths' in body && body.paths) return { ok: true, paths: body.paths.map(() => ({ hits: {} })), seat: { occ_plate: { overlap: true } } };
      return { ok: true, hits: {}, seat: { occ_plate: { overlap: true } } };
    }
    return { ok: true };
  }, 9002);

  await withGeometryEngine(engine, async () => {
    await geometryRead(project, model, { op: 'obstruction', config: 'cfg', part: 'occ_bolt', dir: '+z', distance: 20 }, {});
    await geometryRead(project, model, { op: 'free-directions', config: 'cfg', part: 'occ_bolt' }, {});
    await geometryRead(project, model, { op: 'neighbours', config: 'cfg', part: 'occ_bolt', dir: '+z', within: 20 }, {});
    await geometryRead(project, model, { op: 'free-directions', config: 'cfg', part: 'occ_bolt', seatedFit: false }, {});
  });
  assert.equal(castCalls.length, 4);
  const seated = (req: GeometryReadRequest | undefined): boolean | undefined => (req && 'cast' in req ? req.seatedFit : undefined);
  assert.equal(seated(castCalls[0]), true, 'obstruction enables seatedFit');
  assert.equal(seated(castCalls[1]), true, 'free-directions enables seatedFit');
  assert.equal(seated(castCalls[2]), true, 'directional neighbours enables seatedFit');
  assert.equal(seated(castCalls[3]), false, 'explicit seatedFit: false opts out');
});

test('rotated parts in a scene send 3x4 rigid poses and are caught by rotated box broadphase', async () => {
  // Wall starts at x=[20, 22], y=[0, 20], z=[0, 10]: clear of mover moving along +z from x=[0, 2], y=[20, 22], z=[-15, -5].
  // Rotated +90 deg about Z around origin, wall moves to x=[-20, 0], y=[20, 22], z=[0, 10], blocking mover along +z!
  const mover = makeBoxOcc('occ_m', 'Mover', [-5, 20, -15], [-3, 22, -5]);
  const wall = makeBoxOcc('occ_w', 'Wall', [20, 0, 0], [22, 10, 10]);
  const { sample } = syntheticProject([mover, wall]);
  const rotMat = turnMatrix([0, 0, 1], [0, 0, 0], Math.PI / 2);
  const frameRot = { matrix: rotMat, pivot: [0, 0, 0] as Vec3, part: 'occ_w', local: [0, 0, 0] as Vec3 };
  const design = { key: 'k', generation: 1, loaded: new Set(['occ_m', 'occ_w']), missing: new Map<string, string>(), placed: new Map<string, number[]>(), boxes: new Map<string, number[]>(), offSeat: new Set<string>(), frame: { rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] as Vec3, residualMm: 0, from: 'test' } };
  const scene = { sample, parts: new Set(['occ_m', 'occ_w']), offsets: new Map<string, Vec3>([['occ_w', [0, 0, 5]]]), rotations: new Map([['occ_w', frameRot]]), op: null, base: null, json: {} };
  const poses = testingReads.posesOf(scene, design, { toSrcPoint: p => p, toSrcDir: d => d, point: q => q as Vec3, dir: q => q as Vec3 }, ['occ_m', 'occ_w']);
  assert.equal(poses['occ_m'], undefined, 'unmoved part omitted');
  const m = poses['occ_w'];
  assert.equal(m?.length, 12, 'rotated part emits 3x4 row-major rigid matrix');
  // +90 deg about Z: [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 5]]
  assert.ok(Math.abs((m?.[1] ?? 0) - (-1)) < 1e-9 && Math.abs((m?.[4] ?? 0) - 1) < 1e-9 && Math.abs((m?.[11] ?? 0) - 5) < 1e-9, JSON.stringify(m));

  // Verify broadphase box in geometryRead includes a part rotated into the sweep path via a scene model with rotationsAfter.
  const base = makeBoxOcc('occ_base', 'Base', [-1, -1, -20], [1, 1, -18]);
  const proj2 = syntheticProject([base, mover, wall]);
  const g = { ...emptyGraph(proj2.project.dataset), joins: [{ id: 'j1', verb: 'given' as const, parts: [{ name: 'Base' }, { name: 'Mover' }, { name: 'Wall' }] }] };
  const built = buildModel(proj2.project, g);
  const firstSample = built.samples[0];
  assert.ok(firstSample);
  firstSample.rotationsAfter = new Map([['j1', new Map([['occ_w', frameRot]])]]);
  let seenCast: GeometryReadRequest | null = null;
  const engine = mockReadsEngine(proj2.sample, body => {
    if ('load' in body) {
      const boxMap: Record<string, number[]> = {};
      const placedMap: Record<string, number[]> = {};
      for (const p of [base, mover, wall]) { boxMap[p.occId] = [...p.box.min, ...p.box.max]; placedMap[p.occId] = I4.flat(); }
      return { ok: true, loaded: [base.occId, mover.occId, wall.occId], missing: [], why: {}, placed: placedMap, boxes: boxMap };
    }
    if ('cast' in body) {
      seenCast = body;
      return { ok: true, paths: [{ hits: { occ_w: { travel: 5, slope: 1, band: 0, leg: 0, mover: 'occ_m', kind: 'vertex-face', point: [-4, 21, 0], face: { kind: 'plane', normal: [0, 0, -1] } } } }], seat: {} };
    }
    return { ok: true };
  }, 9003);
  const obs = await withGeometryEngine(engine, () => geometryRead(proj2.project, () => built, { op: 'obstruction', config: 'cfg', at: { join: 'j1', moment: 'after' }, part: 'occ_m', dir: '+z', distance: 25 }, {}));
  assert.ok(seenCast && 'cast' in seenCast, 'rotated wall entered broadphase and was sent to cast');
  const castReq = seenCast as Extract<GeometryReadRequest, { cast: true }>;
  assert.ok(castReq.others.includes('occ_w'), JSON.stringify(castReq));
  assert.equal(castReq.poses['occ_w']?.length, 12);
  assert.equal((obs['first'] as Json)?.['occ'], 'occ_w');
});

test('render and frame refuse multi-id requests with a clear message naming camera', async () => {
  const dir = path.join(storeDir, 'enclosure');
  fs.mkdirSync(dir, { recursive: true });
  storePlan(path.join(dir, 'graph.json'), {
    ...emptyGraph('enclosure'), rev: 1,
    joins: [
      { id: 'j1', verb: 'given', parts: [{ name: '*_back_sheet' }] },
      { id: 'j2', verb: 'given', parts: [{ name: '*_lid_sheet' }] },
    ],
  });
  for (const op of ['render', 'frame'] as const) {
    const res = await handle({ op, dataset: 'enclosure', ids: ['j1', 'j2'] });
    assert.equal(res.ok, false, `${op} must refuse multiple ids`);
    assert.equal(res['refused'], true);
    const problems = res['problems'] as { code: string; message: string }[];
    assert.equal(problems[0]?.code, 'BAD_SHAPE');
    assert.match(problems[0]?.message ?? '', /camera mode "shots" or "data"/);
  }
});

test('compile locks against concurrent revisions and pins the compiled graph sha in the report receipt', async () => {
  const ds = 'enclosure';
  const paths = storePaths(ds);
  const reportFile = reportsFile(paths.history);
  fs.rmSync(paths.dir, { recursive: true, force: true });
  fs.rmSync(paths.history, { force: true });
  fs.rmSync(reportFile, { force: true });

  const w1 = await handle({ op: 'add', dataset: ds, expectedRev: 0, reason: 'Add initial reference', join: { id: 'j_base', verb: 'given', parts: [{ name: '*_back_sheet' }] } });
  assert.equal(w1.ok, true, JSON.stringify(w1));
  const rev1 = w1['rev'] as number;
  const sha1 = storedGraphSha(ds);
  assert.ok(sha1);

  // Normal compile writes sequence, report and pins sha1 in the compile report receipt.
  const okCompile = await handle({ op: 'compile', dataset: ds, arrivals: false });
  assert.equal(okCompile.ok, true, JSON.stringify(okCompile));
  assert.equal(okCompile['rev'], rev1);
  assert.ok(reportReceipt(paths.history, 'compile', rev1, sha1), 'receipt recorded under pinned graphSha256');
  const readReceipts = (): { rev: number; graphSha256: string | null }[] => fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { rev: number; graphSha256: string | null }) : [];
  const receipts1 = readReceipts();
  assert.equal(receipts1.at(-1)?.rev, rev1);
  assert.equal(receipts1.at(-1)?.graphSha256, sha1);

  // Concurrent write lands mid-compile: compile refuses STALE_REVISION without overwriting outputs or appending a mismatched receipt.
  const repBefore = fs.readFileSync(paths.report, 'utf8');
  const receiptCountBefore = receipts1.length;
  let bumped = false;
  let rev2 = rev1;
  const staleCompile = await handle({ op: 'compile', dataset: ds, arrivals: false }, {
    onProgress: p => {
      if (bumped || p.phase !== 'compile' || p.step !== 'proof') return;
      bumped = true;
      fs.writeFileSync(paths.graph, JSON.stringify({ ...JSON.parse(fs.readFileSync(paths.graph, 'utf8')), rev: rev1 + 1 }, null, 2) + '\n');
      rev2 = rev1 + 1;
    },
  });
  assert.equal(bumped, true, 'hook triggered mid-compile');
  assert.equal(staleCompile.ok, false, JSON.stringify(staleCompile));
  assert.equal(staleCompile['refused'], true);
  assert.equal((staleCompile['problems'] as { code: string }[])[0]?.code, 'STALE_REVISION');
  assert.equal(fs.readFileSync(paths.report, 'utf8'), repBefore, 'compile-report.json untouched on stale compile');
  assert.equal(readReceipts().length, receiptCountBefore, 'no stale receipt appended');
  assert.equal(rev2, rev1 + 1);
});

test('store split-brain guard exposes missingStore and warns when compiled artifacts exist without graph.json', async () => {
  const paths = storePaths('enclosure');
  fs.rmSync(paths.dir, { recursive: true, force: true });
  fs.rmSync(paths.history, { force: true });

  // Clean missing store (no compile report, no history).
  const clean = readGraphState('fresh_unseen_dataset', root);
  assert.equal(clean.missingStore, true);
  assert.equal(clean.splitBrain, false);
  assert.deepEqual(clean.artifacts, []);
  assert.equal(clean.warning, undefined);

  // Split-brain: a compile report exists in the store directory without graph.json.
  fs.mkdirSync(paths.dir, { recursive: true });
  fs.writeFileSync(paths.report, JSON.stringify({ dataset: 'enclosure', graphRev: 42 }));
  const split = readGraphState('enclosure');
  assert.equal(split.missingStore, true);
  assert.equal(split.splitBrain, true);
  assert.ok(split.artifacts.includes(paths.report));
  assert.match(split.warning ?? '', /graph\.json is missing.*compile-report\.json/);

  const graphAns = await handle({ op: 'graph', dataset: 'enclosure' });
  assert.equal(graphAns.ok, true, JSON.stringify(graphAns));
  assert.equal(graphAns['missingStore'], true);
  assert.match(String(graphAns['warning']), /graph\.json is missing/);
  assert.ok(Array.isArray(graphAns['existingArtifacts']));
});
