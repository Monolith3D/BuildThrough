// The ways out of a part that touches another one at its seat, through free-directions and the brief of its join, on real solids:
// what the cast lets slide out is confirmed by the movement check. The shapes need the OCCT Python.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-seat-ways-')), root = path.join(scratch, 'project'), python = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? '';
Object.assign(process.env, { JOINS_STORE_DIR: path.join(scratch, 'store'), MONOLITH_STUDIO_STATE_ROOT: path.join(scratch, 'state'), MONOLITH_STUDIO_REVISION_DIR: path.join(scratch, 'project-revisions'), JOINS_CAD_SOURCE_ROOT: root });
delete process.env['SOLIDCRAFT_CLI'];
const { closeSession } = await import('../../server/joins/engine.ts');
const { closeReads, freeDirections, geometryRead } = await import('../../server/joins/reads.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { emptyGraph, normalizeJoin } = await import('../../server/joins/model.ts');
type Project = import('../../server/joins/project.ts').Project;
type Occurrence = import('../../server/joins/project.ts').Occurrence;
type Join = import('../../server/joins/model.ts').Join;
type Vec3 = [number, number, number];
const STEP = 1000;
// The screws with a modelled thread, and the side of their head.
const HEADS = new Map<string, Vec3 | null>([['threaded screw', null], ['blind screw', null], ['headed screw', [0, 0, 1]], ['held screw', [0, 0, 1]]]);
interface Way { dir: string; clear: boolean; blockedBy?: string; freeMm?: number; seatConfirmed?: boolean }
test.after(async () => { await closeSession(); closeReads(); fs.rmSync(scratch, { recursive: true, force: true }); });

function scene(): { project: Project; model: ReturnType<typeof buildModel>; names: string[] } {
  fs.mkdirSync(root, { recursive: true });
  const made = spawnSync(python, ['-I', '-B', path.join(import.meta.dirname, 'joins_seat_ways_shapes.py'), root], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(made.status, 0, made.stderr);
  const shapes = JSON.parse(made.stdout.trim().split('\n').at(-1) ?? '') as Record<string, Record<string, { file: string; min: Vec3; max: Vec3 }>>, names = Object.keys(shapes);
  const occ = new Map<string, Occurrence>(), connectionsOf = new Map<string, unknown[]>(), files: Record<string, unknown> = {}, occurrences: Record<string, unknown> = {}, joins: Join[] = [];
  names.forEach((name, k) => {
    const world = [[1, 0, 0, 0], [0, 1, 0, STEP * k], [0, 0, 1, 0], [0, 0, 0, 1]];
    for (const [role, { file, min, max }] of Object.entries(shapes[name] ?? {})) {
      const id = `${role}_${k}`, at = ([x, y, z]: Vec3): Vec3 => [x, y + STEP * k, z], label = `${name} ${role}`;
      occ.set(id, { key: `occ|${id}`, occId: id, geomId: file, name: label, path: ['Root', `${label}:1`], scope: ['Root'], world, box: { min: at(min), max: at(max) }, local: { min, max }, center: at([0, 1, 2].map(i => ((min[i] ?? 0) + (max[i] ?? 0)) / 2) as Vec3), fastener: role === 'mover' && HEADS.has(name) ? { axis: [0, 0, 1], head: HEADS.get(name) } as unknown as Occurrence['fastener'] : null, deflection: null });
      files[file] = { name: file, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex') };
      occurrences[id] = { file, path: '', part: true };
    }
    const bench = name === 'nut on the bench', part = (role: string) => ({ part: { name: `${name} ${role}` } });
    joins.push(normalizeJoin({
      id: `fit_${k}`, verb: 'join', base: part(bench ? 'floor' : 'receiver'), inputs: [
        // On the bench the slot itself is set down first, and stands 20 mm short of its place.
        ...(bench ? [{ ...part('receiver'), short: 20, how: { kind: 'place', dir: '+z', distance: 60 } }] : []),
        { ...part('mover'), ...(name === 'held screw' ? { held: true } : {}), how: HEADS.has(name) && name !== 'held screw' ? { kind: 'screw', dir: '+z', distance: 20 } : { kind: 'place', dir: name === 'held screw' ? '+z' : '+y', distance: 60 } },
      ],
    }, []) as Join);
    if (HEADS.has(name)) {
      const thread = { kind: 'threaded', members: [{ occId: `mover_${k}`, role: 'fastener' }, { occId: `receiver_${k}`, role: 'threaded-into' }] };
      for (const { occId } of thread.members) connectionsOf.set(occId, [thread]);
    }
  });
  fs.mkdirSync(path.join(root, 'variants', 'projects', 'seat-ways'), { recursive: true });
  fs.writeFileSync(path.join(root, 'variants', 'projects', 'seat-ways', 'cad_sources.json'), JSON.stringify({ schema: 'studio-cad-sources-v1', files, occurrences }));
  const sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', seat: (id: string) => occ.get(id) };
  const project = { dataset: 'seat-ways', projectId: 'seat-ways', root, occ, samples: [sample], space: { axes: [], dimensions: [] }, checkSamples: new Map([['one', sample]]), factsHash: 'one', contentHash: 'one', connections: [], connectionsOf, references: new Map(), background: new Set(), omitted: new Set(), sceneAssets: [], partners: new Map(), evaluator: null } as unknown as Project;
  return { project, names, model: buildModel(project, { ...emptyGraph('seat-ways'), joins }) };
}

test('a part leaves its seat only where nothing it touches stands in its way', { skip: python ? false : 'needs the OCCT Python (STUDIO_NATIVE_OCCT_PYTHON or JOINS_OCCT_PYTHON), not configured here' }, async () => {
  const { project, model, names } = scene();
  const read = async (name: string, more: Record<string, unknown> = {}): Promise<Record<string, Way>> => {
    const k = names.indexOf(name), answer = await geometryRead(project, () => model, { op: 'free-directions', part: `mover_${k}`, at: `fit_${k}`, ...more }, {});
    return Object.fromEntries((answer['directions'] as Way[]).map(way => [way.dir, way]));
  };
  for (const lips of ['0.8', '1.1', '1.5', '2', '3']) {
    const ways = await read(`nut ${lips}`);
    assert.equal(ways['+z']?.clear, false, `under lips of ${lips} mm: ${JSON.stringify(ways['+z'])}`);
    assert.equal(ways['+z'].blockedBy, `nut ${lips} receiver`);
    assert.ok((ways['+z'].freeMm ?? 9) < 1, JSON.stringify(ways['+z']));
    assert.deepEqual([ways['+y']?.clear, ways['+y']?.seatConfirmed], [true, undefined], `along its slot: ${JSON.stringify(ways['+y'])}`);
  }
  const screw = await read('set screw');
  for (const dir of ['+y', '-y', '+z', '-z']) assert.equal(screw[dir]?.clear, false, `a set screw goes ${dir}: ${JSON.stringify(screw[dir])}`);
  assert.equal(screw['+x']?.clear, true, JSON.stringify(screw['+x']));
  for (const name of ['sliding shaft', 'pressed shaft', 'block on a plate', 'thin shims']) {
    const way = (await read(name))['+z'];
    assert.deepEqual([way?.clear, way?.seatConfirmed], [true, undefined], `${name}: ${JSON.stringify(way)}`);
  }
  assert.equal((await read('thin shims'))['-z']?.clear, false);
  const threaded = await read('threaded screw');
  for (const dir of ['+x', '-x', '+y', '-y']) assert.equal(threaded[dir]?.clear, false, `a screw goes ${dir} through its tapped collar: ${JSON.stringify(threaded[dir])}`);
  assert.deepEqual([threaded['+z']?.clear, threaded['+z']?.seatConfirmed], [true, undefined], `back out of its thread: ${JSON.stringify(threaded['+z'])}`);
  // Without a head either side may be open, and behind the thread the check cannot tell a floor from an open end.
  for (const name of ['threaded screw', 'blind screw']) {
    const way = (await read(name))['-z'];
    assert.ok(way?.clear === false || way?.seatConfirmed === false, `${name}, on through its thread: ${JSON.stringify(way)}`);
  }
  for (const name of ['headed screw', 'held screw']) {
    const ways = await read(name);
    assert.deepEqual([ways['+z']?.clear, ways['+z']?.seatConfirmed], [true, undefined], `${name}, towards its head: ${JSON.stringify(ways['+z'])}`);
    assert.equal(ways['-z']?.clear, false, `${name}, head first through the sheet: ${JSON.stringify(ways['-z'])}`);
  }
  const long = await read('nut in a long slot');
  assert.deepEqual([long['+y']?.clear, long['+y']?.seatConfirmed, long['+z']?.clear], [true, undefined, false], JSON.stringify(long));
  // Seen on the bench nothing is displaced: the slot is around the nut, as the cast looks at it.
  const onBench = await freeDirections(project, model, must(model.samples[0], 'the build'), `fit_${names.indexOf('nut on the bench')}`, { bench: true }) as unknown as { directions: Way[] }[];
  assert.equal(onBench.at(-1)?.directions.find(way => way.dir === '+z')?.clear, false, JSON.stringify(onBench.at(-1)));
  const [brief] = await freeDirections(project, model, must(model.samples[0], 'the build'), 'fit_0') as unknown as { directions: Way[] }[];
  assert.deepEqual(brief?.directions, Object.values(await read('nut 0.8')), 'the brief says the same');
});
