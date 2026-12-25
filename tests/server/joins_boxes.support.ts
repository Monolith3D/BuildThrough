// Machines made of plain boxes, for the tests of the compiler: each part is a centre and a size in place of its CAD.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import type { BoxOf } from '../../core/arrivals.ts';
import { outlineAt } from '../../core/outlines.ts';
import type { BuildGuide, BuildPage, Vec } from '../../core/guide.ts';
import { planPage, type PagePlan } from '../../core/motion.ts';
import { must, numAt } from '../../server/checked.ts';
import { compileGraph, type CompileResult } from '../../server/joins/compile.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { emptyGraph, normalizeJoin, type Graph, type Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel, type GraphModel, type SampleModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { configureProjects, projectsRoots } from '../../server/project_files.ts';
import { writeProject } from '../project_folder.support.ts';
import { openAt } from './opened_guide.support.ts';

export type Json = Record<string, unknown>;
export interface Part { id: string; name: string; at: Vec3; size: Vec3; head?: Vec3; axis?: Vec3 }
/** One build: its choices, its parts, and the drawn things its decision matrix leaves out. */
export interface Config { params: Record<string, string>; parts: string[]; without?: string[] }

for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
export const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-boxes-'));
after(() => { fs.rmSync(root, { recursive: true, force: true }); });
configureProjects([...projectsRoots(), writeProject(root, 'boxes')]);
export function projectFile(name: string, value: unknown): void {
  writeProject(root, 'boxes', { ['model/' + name]: value }, name === 'size_recipe.json' || fs.existsSync(path.join(root, 'model/size_recipe.json')) ? { sizes: 'size_recipe.json' } : {});
}

export const box = (id: string, name: string, x = 0, z = 0, size: Vec3 = [20, 20, 10]): Part => ({ id, name, at: [x, 0, z], size });
export const place = (dir: string | Vec3, distance: number, more: Json = {}): Json => ({ kind: 'place', dir, distance, ...more });
export const all = (parts: readonly Part[]): Config[] => [{ params: { size: 'one' }, parts: parts.map(p => p.id) }];

export function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: `geo_${p.name}`, name: p.name, path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3,
    fastener: p.head ? { axis: p.head, head: p.head } : p.axis ? { axis: p.axis, head: null } : null, deflection: null };
}
/** A project with one build per entry of `configs`: what it chooses in the decision matrix and the parts it has. */
export function design(parts: readonly Part[], configs: readonly Config[] = all(parts)): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const samples: Sample[] = configs.map(c => {
    const key = Object.entries(c.params).map(([k, v]) => `${k}=${v}`).join(',');
    return { key, params: c.params, family: key, label: Object.values(c.params).join(' '), code: Object.values(c.params).join('-'), evaluation: key, occIds: new Set(c.parts), ...(c.without ? { without: new Set(c.without) } : {}), seatsHash: key, seat: (id: string) => c.parts.includes(id) ? occ.get(id) : undefined };
  });
  const axes = [...new Set(configs.flatMap(c => Object.keys(c.params)))].map(id => ({ id, values: [...new Set(configs.map(c => c.params[id] as string))] }));
  return { dataset: 'boxes', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])),
    space: { axes, dimensions: [] }, connections: [], connectionsOf: new Map(), factsHash: 'one', contentHash: 'one', inputs: [], background: new Set() } as unknown as Project;
}
/** Tells a project how its CAD holds parts together: each connection with the role of every part in it. */
export function connect(project: Project, ...held: { kind: string; roles: Record<string, string>; status?: string; axis?: Vec3 }[]): Project {
  project.connections = held.map(({ kind, roles, status = 'verified', axis = null }, i) => ({ id: `${kind}_${i}`, kind, status, axis, pattern: '', members: Object.entries(roles).map(([occId, role]) => ({ occId, role })) }));
  project.connectionsOf = new Map([...project.occ.keys()].map(id => [id, project.connections.filter(c => c.members.some(m => m.occId === id))]));
  return project;
}
export function graphOf(joins: readonly Json[], steps: Json = {}): Graph {
  const graph = emptyGraph('boxes'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = { steps: steps as NonNullable<Graph['presentation']['steps']> };
  return graph;
}
export const modelOf = (project: Project, joins: readonly Json[], steps: Json = {}, samples?: Sample[]): GraphModel => buildModel(project, graphOf(joins, steps), samples);
export const blocking = (model: GraphModel): string[] => [...model.problems, ...model.samples.flatMap(sm => sm.problems)].filter(p => !p.warning).map(p => `${p.code} ${p.join}`);
export const codes = (problems: readonly Problem[]): string[] => problems.map(p => `${p.code} ${p.join}`);
/** What a shape of a join or a presentation is refused for. */
export const shapeProblems = (join: Json): Problem[] => { const found: Problem[] = []; normalizeJoin(join, found); return found; };
export const violations = (model: GraphModel): string[] => checkInvariants(model, model.graph).violations.filter(v => v.invariant !== 3 && v.invariant !== 4).map(v => `${v.invariant}:${v.code}:${v.step ?? ''}`);
export const sampleOf = (model: GraphModel, label?: string): SampleModel => must(model.samples.find(s => label === undefined || s.sample.label === label), label ?? 'a build');

/** The guide of a model nothing is wrong with. */
export function guideOf(model: GraphModel): CompileResult {
  assert.deepEqual(blocking(model), []);
  const made = compileGraph(model);
  assert.deepEqual(made.errors, []);
  return made;
}
/** That guide as the reader of one build opens it. */
export const played = (model: GraphModel, label?: string): BuildGuide => openAt(guideOf(model).guide, model, label);
export const pageOf = (guide: BuildGuide, id: string): BuildPage => must(guide.find(id), id);

export const round = (v: readonly number[]): Vec => v.map(n => Math.round(n * 1e6) / 1e6 + 0) as Vec;
/** How far a part is from its seat before the page moves anything and after it has moved everything. */
export const went = (page: BuildPage, id: string): [Vec, Vec] => [round(page.start(`occ|${id}`).at), round(page.end(`occ|${id}`).at)];
export const bare = (parts: Iterable<string>): string[] => [...parts].map(p => p.replace(/^occ\|/, '')).sort();
/** What each displayed step of a build moves, page by page. */
export function movedBy(guide: BuildGuide): string[][] {
  const steps: string[][] = [];
  for (const page of guide.pages) { const moved = bare(page.moving).join(' '); if (page.follows) steps.at(-1)?.push(moved); else steps.push([moved]); }
  return steps;
}
export const boxOf = (project: Project): BoxOf => (key, state) => { const { box } = must(project.occ.get(key.slice(4)), key); return outlineAt([box.min, box.max], state); };
export const planOf = (page: BuildPage, project: Project): PagePlan => planPage(page, boxOf(project));
/** When each part of a build moves, from the first page on, in milliseconds. */
export function timesOf(guide: BuildGuide, project: Project): Map<string, { start: number; end: number }[]> {
  const out = new Map<string, { start: number; end: number }[]>();
  let clock = 0;
  for (const page of guide.pages) {
    const { parts, span } = planOf(page, project);
    clock += page.lead;
    for (const [key, { begin, end }] of parts) out.set(key.slice(4), [...out.get(key.slice(4)) ?? [], { start: clock + begin, end: clock + end }]);
    clock += span;
  }
  return out;
}

// A heater of a duct, a fan and two screws that is mounted on a frame. Mount P has a bracket where mount E has the screws.
export const heaterParts: Part[] = [
  { id: 'duct', name: 'duct', at: [0, 0, 0], size: [40, 40, 20] },
  { id: 'fan', name: 'fan', at: [0, 0, 15], size: [40, 40, 10] },
  { id: 'screw1', name: 'screw', at: [-10, 0, -5], size: [3, 3, 20], head: [0, 0, -1] },
  { id: 'screw2', name: 'screw', at: [10, 0, -5], size: [3, 3, 20], head: [0, 0, -1] },
  { id: 'frame', name: 'frame', at: [0, 0, -30], size: [200, 20, 20] },
  { id: 'bracket', name: 'bracket', at: [0, 30, 0], size: [10, 10, 10] },
];
export const mountP: Config = { params: { mount: 'P' }, parts: ['duct', 'fan', 'frame', 'bracket'] };
export const mountE: Config = { params: { mount: 'E' }, parts: ['duct', 'fan', 'frame', 'screw1', 'screw2'] };
export const mounts = [mountP, mountE];
