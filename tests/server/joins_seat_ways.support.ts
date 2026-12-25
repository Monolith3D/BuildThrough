// The pairs of real parts of the joins_seat_ways tests as a project with one join each. The shapes need the OCCT Python.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-seat-ways-')), root = path.join(scratch, 'project'), python = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? '';
Object.assign(process.env, { JOINS_STORE_DIR: path.join(scratch, 'store'), MONOLITH_STUDIO_STATE_ROOT: path.join(scratch, 'state'), MONOLITH_STUDIO_REVISION_DIR: path.join(scratch, 'project-revisions'), JOINS_CAD_SOURCE_ROOT: root });
delete process.env['SOLIDCRAFT_CLI'];
const { closeSession } = await import('../../server/joins/engine.ts');
const { closeReads, geometryRead } = await import('../../server/joins/reads.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { emptyGraph, normalizeJoin } = await import('../../server/joins/model.ts');
type Project = import('../../server/joins/project.ts').Project;
type Occurrence = import('../../server/joins/project.ts').Occurrence;
type Join = import('../../server/joins/model.ts').Join;
type Vec3 = [number, number, number];
const STEP = 1000;
// The parts with a thread, and the side of their head.
const HEADS = new Map<string, Vec3 | null>([['threaded screw mover', null], ['blind screw mover', null], ['headed screw mover', [0, 0, 1]], ['held screw mover', [0, 0, 1]], ['nut on its bolt mover', null], ['nut on its bolt other', [0, 0, 1]], ['opposed screws mover', [0, 0, -1]], ['opposed screws other', [0, 0, 1]]]);
export const skip = python ? false : 'needs the OCCT Python (STUDIO_NATIVE_OCCT_PYTHON or JOINS_OCCT_PYTHON), not configured here';
export interface Way { dir: string; clear: boolean; blockedBy?: string; freeMm?: number; seatConfirmed?: boolean }
test.after(async () => { await closeSession(); closeReads(); fs.rmSync(scratch, { recursive: true, force: true }); });

export type Read = (name: string, more?: Record<string, unknown>) => Promise<Record<string, Way>>;

export function scene(group: 'walls' | 'threads' | 'long'): { project: Project; model: ReturnType<typeof buildModel>; names: string[]; read: Read } {
  fs.mkdirSync(root, { recursive: true });
  const made = spawnSync(python, ['-I', '-B', path.join(import.meta.dirname, 'joins_seat_ways_shapes.py'), root], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(made.status, 0, made.stderr);
  const shapes = JSON.parse(made.stdout.trim().split('\n').at(-1) ?? '') as Record<string, Record<string, { file: string; min: Vec3; max: Vec3 }>>, names = Object.keys(shapes).filter(name => group === (HEADS.has(`${name} mover`) ? 'threads' : name === 'nut in a long slot' ? 'long' : 'walls'));
  const occ = new Map<string, Occurrence>(), connectionsOf = new Map<string, unknown[]>(), files: Record<string, unknown> = {}, occurrences: Record<string, unknown> = {}, joins: Join[] = [];
  names.forEach((name, k) => {
    const world = [[1, 0, 0, 0], [0, 1, 0, STEP * k], [0, 0, 1, 0], [0, 0, 0, 1]];
    for (const [role, { file, min, max }] of Object.entries(shapes[name] ?? {})) {
      const id = `${role}_${k}`, at = ([x, y, z]: Vec3): Vec3 => [x, y + STEP * k, z], label = `${name} ${role}`;
      occ.set(id, { key: `occ|${id}`, occId: id, geomId: file, name: label, path: ['Root', `${label}:1`], scope: ['Root'], world, box: { min: at(min), max: at(max) }, local: { min, max }, center: at([0, 1, 2].map(i => ((min[i] ?? 0) + (max[i] ?? 0)) / 2) as Vec3), fastener: HEADS.has(label) ? { axis: [0, 0, 1], head: HEADS.get(label), ...(label === 'nut on its bolt mover' ? { threadedOnto: 'nut on its bolt other' } : {}) } as unknown as Occurrence['fastener'] : null, deflection: null });
      files[file] = { name: file, sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex') };
      occurrences[id] = { file, path: '', part: true };
    }
    const bench = name === 'nut on the bench', part = (role: string) => ({ part: { name: `${name} ${role}` } });
    const threaded = HEADS.has(`${name} mover`), opposed = name === 'opposed screws', both = name === 'nut on its bolt', screwedIn = { kind: 'screw', dir: 'head', distance: 20 };
    if (opposed) joins.push(normalizeJoin({ id: `before_${k}`, verb: 'join', base: part('receiver'), inputs: [{ ...part('other'), how: screwedIn }, { ...part('mover'), how: screwedIn }] }, []) as Join);
    joins.push(normalizeJoin(opposed ? { id: `fit_${k}`, verb: 'actuate', base: { result: `before_${k}` }, parts: [part('other').part, part('mover').part], motion: { kind: 'translate', dir: '+z', distance: 5 } } : both ? {
      id: `fit_${k}`, verb: 'join', base: part('receiver'), inputs: [{ part: { ...part('other').part, supplied: [part('mover').part] }, how: { kind: 'place', dir: '+z', distance: 20 } }],
    } : {
      id: `fit_${k}`, verb: 'join', base: part(bench ? 'other' : 'receiver'), inputs: [
        // On the bench the slot itself is set down first, and stands 20 mm short of its place.
        ...(bench ? [{ ...part('receiver'), short: 20, how: { kind: 'place', dir: '+z', distance: 60 } }] : []),
        { ...part('mover'), ...(name === 'held screw' ? { held: true } : {}), how: threaded && name !== 'held screw' ? { kind: 'screw', dir: '+z', distance: 20 } : { kind: 'place', dir: name === 'held screw' ? '+z' : '+y', distance: 60 } },
      ],
    }, []) as Join);
    for (const [fastener, into] of !threaded ? [] : both ? [['other', 'mover']] : opposed ? [['mover', 'receiver'], ['other', 'receiver']] : [['mover', 'receiver']]) {
      const thread = { kind: 'threaded', members: [{ occId: `${fastener}_${k}`, role: 'fastener' }, { occId: `${into}_${k}`, role: 'threaded-into' }] };
      for (const { occId } of thread.members) connectionsOf.set(occId, [...connectionsOf.get(occId) ?? [], thread]);
    }
  });
  fs.mkdirSync(path.join(root, 'variants', 'projects', 'seat-ways'), { recursive: true });
  fs.writeFileSync(path.join(root, 'variants', 'projects', 'seat-ways', 'cad_sources.json'), JSON.stringify({ schema: 'studio-cad-sources-v1', files, occurrences }));
  const sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', seat: (id: string) => occ.get(id) };
  const project = { dataset: 'seat-ways', projectId: 'seat-ways', root, occ, samples: [sample], space: { axes: [], dimensions: [] }, checkSamples: new Map([['one', sample]]), factsHash: 'one', contentHash: 'one', connections: [], connectionsOf, references: new Map(), background: new Set(), omitted: new Set(), sceneAssets: [], partners: new Map(), evaluator: null } as unknown as Project;
  const model = buildModel(project, { ...emptyGraph('seat-ways'), joins });
  return { project, names, model, read: async (name, more = {}) => {
    const k = names.indexOf(name), answer = await geometryRead(project, () => model, { op: 'free-directions', part: `mover_${k}`, at: `fit_${k}`, ...more }, {});
    return Object.fromEntries((answer['directions'] as Way[]).map(way => [way.dir, way]));
  } };
}
