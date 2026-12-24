import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Unevaluated, matrixFileOf, paramsKey, registryRow, type Params, type Project } from './project.ts';
import { listEvaluations, readEvaluation } from './evaluate.ts';
import { GeometryUnavailable, meshParts } from './engine.ts';
import { boxSize, sub, type Vec3 } from './vec.ts';
import { defaultStateRoot } from '../studio_local_state.ts';
import { Refused, refuse } from './model.ts';
import { STEP_SLICE_FORMAT } from './stepslice.ts';
import { atomicWriteFile, errMsg, sha256 } from './util.ts';

export const SCENE_FORMAT = 'monolith-join-scene-v1';
const SCENE_VERSION = 'scene-2', STRETCH_MM = 0.01;
type Json = Record<string, unknown>;
export interface SceneMesh {
  positions: string;
  indices: string;
  vertices: number;
  triangles: number
}
export interface Scene {
  format: string;
  dataset: string;
  key: string;
  label: string;
  params: Params;
  family: string
  reference: { label: string; code: string; key: string };
  shifts: Record<string, Vec3>;
  meshes: Record<string, SceneMesh>;
  missing: string[];
  evaluation: string
}

const familyOf = (project: Project, params: Params): string => project.space.axes.map(a => `${a.id}=${params[a.id] ?? ''}`).join(',') || 'all';

export async function paramsFromCode(project: Project, code: string): Promise<Params> {
  const matrix = JSON.parse(fs.readFileSync(matrixFileOf(registryRow(project.dataset, project.root), project.root), 'utf8')) as Json;
  const lanes = await import(pathToFileURL(path.join(project.root, 'core', 'build-lanes.js')).href) as Json;
  const dims = await import(pathToFileURL(path.join(project.root, 'core', 'dimensions.js')).href) as Json;
  const parsed = (lanes['parseConfigCode'] as (m: unknown, c: unknown) => Record<string, string> | null)(matrix, code);
  const config = parsed ?? {};
  const isSizeKeyed = lanes['sizeKeyed'] as (a: unknown) => boolean;
  const axes = Array.isArray(matrix['axes']) ? (matrix['axes'] as Json[]).filter(a => !isSizeKeyed(a)).map(a => String(a['id'])) : [];
  const unnamed = axes.filter(id => !config[id]);
  const why = unnamed.length ? `: it names no ${unnamed.join(', ')}` : axes.length ? '' : `: its one build is ${String(lanes['SINGLE_BUILD_CODE'])}`;
  if (!parsed || unnamed.length) refuse('UNKNOWN_CONFIG', `${code} is not a configuration code of ${project.dataset}${why}`);
  const family = project.samples.find(s => s.stored && Object.entries(config).every(([k, v]) => String(s.params[k]) === String(v)));
  if (!family) refuse('UNKNOWN_CONFIG', `${code} names no family of ${project.dataset}`);
  const declared = Array.isArray(matrix['dimensions']) ? matrix['dimensions'] as Json[] : [];
  const { unknown, sizes } = (lanes['readCode'] as (m: unknown, c: unknown) => { unknown: string[]; sizes: string[] })(matrix, code), rawTail = [...unknown, ...sizes];
  const keyedTail = declared.length && !unknown.length ? (dims['dimensionTail'] as (m: unknown, c: unknown, d?: unknown) => string[])(matrix, code, declared) : [];
  const tail = keyedTail.length ? keyedTail : rawTail;
  const expanded = rawTail.length === 1 && keyedTail.length > 0 && (keyedTail.length !== 1 || keyedTail[0] !== rawTail[0]);
  if (tail.length > declared.length) refuse('BAD_SIZE', `${code} has ${tail.length} size numbers, ${project.dataset} declares ${declared.length}`);
  const applies = dims['dimensionApplies'] as (d: unknown, c: unknown) => boolean;
  const effective = dims['effectiveDimension'] as (d: unknown, c: unknown) => { min: number; max: number; step: number; default: number; snap?: boolean };
  const clamp = dims['clampDimension'] as (d: unknown, v: unknown, c: unknown) => number;
  const params: Params = {
    ...Object.fromEntries(project.space.axes.map(a => [a.id, family.params[a.id] as string | number])),
    ...Object.fromEntries(project.space.dimensions.map(d => {
      const raw = declared.find(entry => String(entry['id']) === d.id);
      return [d.id, raw ? clamp(raw, d.default, config) : d.default];
    })),
  };
  const sizeValues: Record<string, number> = Object.fromEntries(declared.map(d => [String(d['id']), clamp(d, d['default'], config)]));
  tail.forEach((text, k) => {
    const d = declared[k] as Json;
    const id = String(d['id']);
    const eff = effective(d, config);
    const min = Number(eff.min);
    const max = Number(eff.max);
    const step = Number(eff.step ?? 1);
    const byDefault = clamp(d, eff.default, config);
    if (text === '' && expanded) return;
    const v = Number(text);
    if (text === '' || !Number.isFinite(v)) refuse('BAD_SIZE', `${id} "${text}" in ${code} is not a number`);
    if (!applies(d, config)) {
      if (v !== byDefault) refuse('BAD_SIZE', `${id} does not apply to ${family.label}: its place in the code holds the default ${byDefault}`);
      return;
    }
    if (min === max) { if (v !== min) refuse('BAD_SIZE', `${id} ${v} is not offered: fixed at ${min}`); }
    else if (v < min || v > max || (step > 0 && Math.abs((v - min) / step - Math.round((v - min) / step)) > 1e-9)) refuse('BAD_SIZE', `${id} ${v} is not offered: ${min} to ${max} in steps of ${step}`);
    sizeValues[id] = v;
    if (project.space.dimensions.some(s => s.id === id)) params[id] = v;
  });
  const keyed: Record<string, string> = { ...config };
  (dims['applySizeKeys'] as (m: unknown, c: Record<string, string>, s: Record<string, number>, d?: unknown) => boolean)(matrix, keyed, sizeValues, declared);
  for (const a of (Array.isArray(matrix['axes']) ? matrix['axes'] as Json[] : []).filter(isSizeKeyed)) {
    const id = String(a['id']);
    if (id in params && keyed[id] !== undefined) params[id] = keyed[id];
  }
  return params;
}

const sceneDir = (project: Project): string => path.join(defaultStateRoot(project.root), 'joins', 'scene', project.dataset);

export async function parametricScene(project: Project, params: Params): Promise<Scene> {
  const family = familyOf(project, params), ref = project.references.get(family);
  if (!ref && !project.evaluator) refuse('NO_REFERENCE', `${project.dataset} has no parametric model, so no configuration has a scene to pose: its parts sit where the imported CAD placed them`, { alternatives: ['read its parts with joins_read mode "inventory" or "part", or measure them with joins_geometry'] });
  if (!ref) refuse('NO_REFERENCE', `${project.dataset} has no parametric reference for ${family}: the model was not evaluated at a stored tree of that family`);
  const key = paramsKey(params);
  const entry = listEvaluations(project.root, project.dataset).find(e => paramsKey(e.params) === key);
  if (!entry) throw new Unevaluated(`${key} of ${project.dataset} has not been evaluated: the scene of a configuration is its evaluation`, params, project.samples.filter(s => s.family === family).map(s => s.label).slice(0, 3));
  const stamp = sha256([SCENE_VERSION, STEP_SLICE_FORMAT, sha256(fs.readFileSync(entry.measure)), sha256(fs.readFileSync(ref.evaluation.measure)), JSON.stringify([...ref.byNumber].sort()), JSON.stringify(ref.offset)].join('|')).slice(0, 24);
  const file = path.join(sceneDir(project), `${key.replace(/[^A-Za-z0-9=,_-]+/g, '_')}-${stamp}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')) as Scene;
  const evaluation = readEvaluation(entry, key);
  const shifts: Record<string, Vec3> = {};
  const stretched = new Map<string, string[]>();
  const missing: string[] = [];
  for (const [number, id] of ref.byNumber) {
    const part = evaluation.parts.get(number);
    const was = ref.evaluation.parts.get(number);
    if (!part || !was) {
      missing.push(id);
      continue;
    }
    shifts[id] = sub(part.center, was.center).map(v => Math.round(v * 1e4) / 1e4) as Vec3;
    const now = boxSize(part.box), before = boxSize(was.box);
    if ([0, 1, 2].some(k => Math.abs((now[k] ?? 0) - (before[k] ?? 0)) > STRETCH_MM)) stretched.set(id, part.solids);
  }
  const meshes: Record<string, SceneMesh> = {};
  if (stretched.size) {
    for (const [id, m] of Object.entries(await meshParts(project, entry.step, stretched, 0.05))) {
      const raw = Buffer.from(m.positions, 'base64');
      const positions = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
      for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) positions[i + k] = (positions[i + k] ?? 0) + (ref.offset[k] ?? 0);
      meshes[id] = { positions: Buffer.from(positions.buffer).toString('base64'), indices: m.indices, vertices: m.vertices, triangles: m.triangles };
    }
    for (const id of stretched.keys()) if (!meshes[id]) missing.push(id);
  }
  const label = [project.space.axes.map(a => String(params[a.id] ?? '')).join(' '), project.space.dimensions.map(d => String(params[d.id] ?? d.default)).join('x')].filter(Boolean).join(' ');
  const scene: Scene = { format: SCENE_FORMAT, dataset: project.dataset, key, label, params, family, reference: { label: ref.sample.label, code: ref.sample.code, key: ref.sample.key }, shifts, meshes, missing: [...new Set(missing)].sort(), evaluation: path.basename(entry.dir) };
  atomicWriteFile(file, JSON.stringify(scene));
  return scene;
}

const running = new Map<string, { done: boolean; error?: string }>();

export async function sceneForBuilder(dataset: string, code: string, opts: { evaluate: boolean }): Promise<{ status: number; body: Json }> {
  const { loadProject } = await import('./project.ts');
  const project = await loadProject(dataset);
  let params: Params;
  try { params = await paramsFromCode(project, code); } catch (error) {
    if (error instanceof Refused) return { status: 400, body: { ok: false, problems: error.problems } };
    throw error;
  }
  try {
    return { status: 200, body: { ok: true, doc: await parametricScene(project, params) } };
  } catch (error) {
    if (error instanceof Unevaluated) {
      const key = paramsKey(params);
      const run = running.get(key);
      if (run && !run.done) return { status: 202, body: { ok: false, code: 'EVALUATING', params, message: 'the parametric model is evaluating this configuration (4 to 9 minutes)' } };
      if (run?.error) {
        running.delete(key);
        return { status: 409, body: { ok: false, code: 'EVALUATION_FAILED', params, message: run.error } };
      }
      if (opts.evaluate && project.evaluator) {
        const { runEvaluation } = await import('./evaluate.ts');
        const { occtPython } = await import('./solidcraft.ts');
        const order = [...project.space.axes.map(a => a.id), ...project.space.dimensions.map(d => d.id)];
        running.set(key, { done: false });
        void runEvaluation(project.root, dataset, project.evaluator, params, order, { python: occtPython(), minFreeGb: Number(process.env['JOINS_EVALUATE_FREE_GB'] ?? 6), timeoutMs: 1800000 })
          .then(() => running.set(key, { done: true }), (e: unknown) => running.set(key, { done: true, error: errMsg(e) }));
        return { status: 202, body: { ok: false, code: 'EVALUATING', params, message: 'the parametric model is evaluating this configuration (4 to 9 minutes)' } };
      }
      return { status: 409, body: { ok: false, code: 'UNEVALUATED', params, message: error.message, alternatives: project.evaluator ? ['ask again with evaluate=1: the parametric model evaluates it once (4 to 9 minutes, 6 GB free memory)'] : [] } };
    }
    if (error instanceof Refused) return { status: 400, body: { ok: false, problems: error.problems } };
    if (error instanceof GeometryUnavailable) return { status: 503, body: { ok: false, code: 'GEOMETRY_UNAVAILABLE', message: error.message } };
    throw error;
  }
}
