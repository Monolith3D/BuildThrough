import { cameraOf, isVarRef, resolvedCamera, withRest, type Camera, type Graph, type HeadCamera, type MirrorPlane, type Problem, type VarRef, type VarType } from './model.ts';
import { modelsAt } from './project.ts';
import type { GraphModel } from './resolve.ts';
import { gizmoView, gizmoViewName, gizmoViews, qangle, qaxis, qmul, viewLevel, type CameraDirection, type GizmoFace, type Quat } from '../../core/gizmo-views.ts';
import { groundFacesOf, handJoins, restFaces } from './ground.ts';
import { matrixQuaternion } from './working.ts';
import { memoWeak } from './util.ts';
import '../builder_contexts.ts';
const { mirrorViewAcrossYZ } = await import('../sequence/view-link.ts');

type Json = Record<string, unknown>;
export interface Reference {
  join: string;
  scope: 'join' | 'presentation' | 'chapter';
  path: string;
  name: string;
  type: VarType
}

const FIELD_TYPES: Record<string, VarType> = { distance: 'distance', spread: 'spread', face: 'ground', view: 'view', zoom: 'zoom', spacing: 'spacing', mirror: 'plane', angle: 'angle', dir: 'direction' };
const IDENTITY: Quat = [0, 0, 0, 1];
const SQUARE_SLACK_DEG = 0.75;
const CUBE_TURN_DEG = 0.01;
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const warn = (join: string, path: string, problem: string, camera = false): Problem => ({ code: 'VAR_UNRESOLVED', join, warning: true, ...(camera ? { subject: 'camera' } : {}), message: `${join} ${path} ${problem}: it takes the field's default` });

export function referencesOf(graph: Pick<Graph, 'joins' | 'presentation'>): Reference[] {
  const out: Reference[] = [];
  const walk = (value: unknown, path: string, join: string, scope: Reference['scope']): void => {
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, `${path}[${i}]`, join, scope));
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value as Json)) {
      const at = path ? `${path}.${k}` : k, type = FIELD_TYPES[k];
      if (type && isVarRef(v)) {
        out.push({ join, scope, path: at, name: v.var, type });
        if (v.mirror && isVarRef(v.mirror)) out.push({ join, scope, path: `${at}.mirror`, name: v.mirror.var, type: 'plane' });
      } else walk(v, at, join, scope);
    }
  };
  for (const j of graph.joins) walk(j, '', j.id, 'join');
  for (const [id, step] of Object.entries(graph.presentation?.steps ?? {})) walk(step, '', id, 'presentation');
  for (const [name, chapter] of Object.entries(graph.presentation?.chapters ?? {})) walk(chapter.camera, 'camera', name, 'chapter');
  return out;
}

function valueOf(graph: Pick<Graph, 'vars'>, ref: VarRef, type: VarType): { value: number | string; why: string } | { problem: string } {
  const v = graph.vars?.[ref.var];
  if (!v) return { problem: `names ${ref.var}, which graph.vars does not define` };
  if (v.type !== type) return { problem: `names ${ref.var}, a ${v.type}, where a ${type} belongs` };
  return { value: v.value, why: v.why };
}

export function referenceProblems(graph: Graph): Problem[] {
  return referencesOf(graph).flatMap(r => {
    const got = valueOf(graph, { var: r.name }, r.type);
    return 'problem' in got ? [{ code: graph.vars?.[r.name] ? 'VAR_TYPE' : 'UNKNOWN_VAR', join: r.join, message: `${r.join} ${r.path} ${got.problem}`, alternatives: graph.vars?.[r.name] ? [] : ['set-var it first, with why it is shared'] }] : [];
  });
}

const mechanicsMemo = new WeakMap<Graph, { graph: Graph; problems: Problem[] }>();
export const resolveMechanics = (graph: Graph): { graph: Graph; problems: Problem[] } => memoWeak(mechanicsMemo, graph, () => resolvedMechanics(withRest(graph)));

function resolvedMechanics(graph: Graph): { graph: Graph; problems: Problem[] } {
  const refs = referencesOf(graph).filter(r => r.type !== 'view' && r.type !== 'zoom' && r.type !== 'plane');
  if (!refs.length) return { graph, problems: [] };
  const next = structuredClone(graph), problems: Problem[] = [];
  for (const ref of refs) {
    const holder = ref.scope === 'join' ? next.joins.find(j => j.id === ref.join) : ref.scope === 'chapter' ? next.presentation.chapters?.[ref.join] : next.presentation.steps?.[ref.join];
    const keys = ref.path.split(/\.|\[|\]/).filter(Boolean);
    const field = keys.pop() as string;
    let parent: Json | undefined = holder as Json | undefined, grand: Json | undefined;
    for (const k of keys) {
      grand = parent;
      parent = parent?.[k] as Json | undefined;
    }
    if (!parent || !isVarRef(parent[field])) continue;
    const got = valueOf(next, parent[field], ref.type);
    const problem = 'problem' in got ? got.problem : ref.type === 'angle' && parent['coupled'] === true && Math.abs(Number(got.value)) >= 180 ? `names ${ref.path}, a half turn or more, which a coupled rock cannot play` : null;
    if (problem || 'problem' in got) {
      problems.push(ref.type === 'direction' ? { code: 'VAR_UNRESOLVED', join: ref.join, warning: true, message: `${ref.join} ${ref.path} ${problem ?? ''}: a direction has no default, so the approach has none until it names a value` } : warn(ref.join, ref.path, problem ?? ''));
      if (ref.type === 'ground') delete (holder as Json)['rests'];
      else if (ref.type === 'angle' && grand) delete grand['rock'];
      else delete parent[field];
      continue;
    }
    parent[field] = got.value;
    if (ref.type === 'ground' && typeof parent['reason'] === 'string' && !parent['reason'].trim()) parent['reason'] = got.why;
  }
  return { graph: next, problems };
}

function receiverTurn(model: GraphModel, join: string): Quat | null {
  for (const sm of modelsAt(model.samples, model.project.checkSamples.values()).filter(s => s.sample.stored)) {
    const node = sm.nodes.get(join), taught = sm.copies?.classes.get(join)?.[0]?.[0];
    const inst = node?.exists ? node.instances.find(i => i.id === taught) ?? node.instances[0] : undefined;
    const seat = inst?.origin[0] ? sm.sample.seat(inst.origin[0]) : undefined;
    if (!inst || !seat) continue;
    const frame = sm.frames.get(inst.id)?.rotation?.matrix;
    const r = frame ? [0, 1, 2].map(i => [0, 1, 2].map(j => [0, 1, 2].reduce((s, k) => s + (frame[i]?.[k] ?? 0) * (seat.world[k]?.[j] ?? 0), 0))) : seat.world.slice(0, 3).map(row => row.slice(0, 3));
    const P = [[1, 0, 0], [0, 0, 1], [0, -1, 0]];
    const pr = P.map(row => [0, 1, 2].map(j => row.reduce((s, v, k) => s + v * (r[k]?.[j] ?? 0), 0)));
    return matrixQuaternion(pr.map(row => [0, 1, 2].map(j => row.reduce((s, v, k) => s + v * (P[j]?.[k] ?? 0), 0)))) as Quat;
  }
  return null;
}

let squares: { cube: Quat[]; views: { r: Quat; name: string }[] } | null = null;
function turnedViewName(q: Quat, turn: Quat): string | null {
  if (!squares) {
    const quarter = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as [number, number, number][]).map(a => qaxis(a, Math.PI / 2));
    const cube: Quat[] = [IDENTITY];
    for (let i = 0; i < cube.length; i++) for (const g of quarter) {
      const t = qmul(g, cube[i] as Quat);
      if (!cube.some(u => qangle(u, t) < 1e-6)) cube.push(t);
    }
    const front = gizmoView('FRONT') as Quat;
    squares = { cube, views: cube.map(t => qmul(front, t)).map(r => ({ r, name: gizmoViews().find(v => qangle(v.r, r) < SQUARE_SLACK_DEG)?.name ?? '' })) };
  }
  return (squares.cube.some(u => qangle(u, turn) < CUBE_TURN_DEG) ? squares.views.find(s => qangle(s.r, q) < SQUARE_SLACK_DEG)?.name : '') || gizmoViewName({ r: q });
}

function mirrored(q: Quat, plane: MirrorPlane): Quat | null {
  const turn = plane === 'XZ' ? qaxis([0, 1, 0], Math.PI / 2) : plane === 'XY' ? qaxis([0, 0, 1], Math.PI / 2) : IDENTITY;
  const view = mirrorViewAcrossYZ({ r: qmul(q, turn), f: 0, z: 1 });
  return view ? qmul(view.r as Quat, conj(turn)) : null;
}

function plainUserOf(graph: Graph, name: string): string | undefined {
  const plain = (v: unknown): boolean => isVarRef(v) && v.var === name && !(v as VarRef & { mirror?: unknown }).mirror;
  return Object.entries(graph.presentation.steps ?? {}).find(([, { camera }]) => !!camera && (plain(camera.view) || plain(camera.cover?.view) || Object.values(camera.heads ?? {}).some(h => plain(h.view))))?.[0];
}

function planeOf(graph: Pick<Graph, 'vars'>, ref: VarRef): MirrorPlane | null | { problem: string } {
  if (!ref.mirror) return null;
  if (!isVarRef(ref.mirror)) return ref.mirror;
  const got = valueOf(graph, ref.mirror, 'plane');
  return 'problem' in got ? got : got.value as MirrorPlane;
}

export function localView(model: GraphModel, join: string, view: string): { value: string; exact: boolean } | null {
  const q = gizmoView(view), turn = receiverTurn(model, join);
  if (!q || !turn) return null;
  if (qangle(turn, IDENTITY) < 1e-6) return { value: view, exact: true };
  const value = turnedViewName(qmul(q, turn), turn);
  if (!value) return null;
  const back = gizmoView(value);
  const name = back ? turnedViewName(qmul(back, conj(turn)), turn) : null;
  return { value, exact: !!name && JSON.stringify(gizmoView(name)) === JSON.stringify(q) };
}

function resolveChapterCamera(next: Graph, name: string, problems: Problem[]): void {
  const camera = next.presentation.chapters?.[name]?.camera;
  if (!camera) return;
  const leaves: [string, { view?: CameraDirection | VarRef; zoom?: number | VarRef; reason?: string }][] = [['camera', camera], ...Object.entries(camera.heads ?? {}).map(([n, h]): [string, HeadCamera] => [`camera.heads.${n}`, h])];
  let why = '', zoomWhy = '';
  for (const [where, leaf] of leaves) {
    const head = where.startsWith('camera.heads.');
    if (isVarRef(leaf.zoom)) {
      const got = valueOf(next, leaf.zoom, 'zoom');
      if ('problem' in got) {
        problems.push(warn(name, `${where}.zoom`, got.problem, true));
        delete leaf.zoom;
      }
      else {
        leaf.zoom = got.value as number;
        zoomWhy ||= got.why;
        if (head && !leaf.reason) leaf.reason = got.why;
      }
    }
    if (!isVarRef(leaf.view)) continue;
    const ref: VarRef = leaf.view, got = valueOf(next, ref, 'view');
    let plane = planeOf(next, ref);
    delete leaf.view;
    if ('problem' in got) {
      problems.push(warn(name, `${where}.view`, got.problem, true));
      continue;
    }
    if (plane && typeof plane === 'object') {
      problems.push(warn(name, `${where}.view.mirror`, `${plane.problem}, so it is not mirrored`, true));
      plane = null;
    }
    const plain = gizmoView(String(got.value));
    const q = plain && plane ? mirrored(plain, plane) : plain;
    const view = q ? (plane ? gizmoViewName({ r: q }) : String(got.value)) : null;
    if (!view) {
      problems.push(warn(name, `${where}.view`, `(${ref.var}) has no gizmo view`, true));
      continue;
    }
    leaf.view = view;
    why ||= got.why;
    if (head && !leaf.reason) leaf.reason = got.why;
  }
  why ||= zoomWhy;
  if (why && !camera.reason && !camera.protected) camera.reason = why;
}

export function resolveCameras(model: GraphModel, graph: Graph): { graph: Graph; problems: Problem[] } {
  const all = referencesOf(graph).filter(r => r.type === 'view' || r.type === 'zoom');
  const refs = all.filter(r => r.scope === 'presentation');
  if (!all.length) return { graph, problems: [] };
  const next = structuredClone(graph), problems: Problem[] = [];
  for (const name of new Set(all.filter(r => r.scope === 'chapter').map(r => r.join))) resolveChapterCamera(next, name, problems);
  if (!refs.length) return { graph: next, problems };
  const faces = restFaces(graph, model.chapterOf), held = handJoins(graph);
  if (held.size) {
    const ground = groundFacesOf({ ...model, graph });
    for (const id of held) {
      const face = ground.get(id);
      if (face) faces.set(id, face);
    }
  }
  const views = new Map<string, { name: string; key: string }>();
  for (const id of new Set(refs.map(r => r.join))) {
    const camera = next.presentation.steps?.[id]?.camera;
    if (!camera) continue;
    const face: GizmoFace = faces.get(id) ?? 'BOTTOM';
    const leaves: [string, { view?: CameraDirection | VarRef; zoom?: number | VarRef }][] = [['camera', camera], ...(camera.cover ? [['camera.cover', camera.cover] as [string, Camera['cover'] & object]] : []), ...Object.entries(camera.heads ?? {}).map(([n, h]): [string, typeof h] => [`camera.heads.${n}`, h])];
    let why = '', zoomWhy = '';
    for (const [where, leaf] of leaves) {
      if (isVarRef(leaf.zoom)) {
        const got = valueOf(next, leaf.zoom, 'zoom');
        if ('problem' in got) {
          problems.push(warn(id, `${where}.zoom`, got.problem, true));
          delete leaf.zoom;
        }
        else {
          leaf.zoom = got.value as number;
          zoomWhy ||= got.why;
          if (where.startsWith('camera.heads.') && !(leaf as HeadCamera).reason) (leaf as HeadCamera).reason = got.why;
        }
      }
      if (!isVarRef(leaf.view)) continue;
      const ref: VarRef = leaf.view;
      const got = valueOf(next, ref, 'view');
      const turn = receiverTurn(model, id);
      let plane = planeOf(next, ref);
      delete leaf.view;
      if ('problem' in got) {
        problems.push(warn(id, `${where}.view`, got.problem, true));
        continue;
      }
      why ||= got.why;
      if (where.startsWith('camera.heads.') && !(leaf as HeadCamera).reason) (leaf as HeadCamera).reason = got.why;
      if (plane && typeof plane === 'object') {
        problems.push(warn(id, `${where}.view.mirror`, `${plane.problem}, so it is not mirrored`, true));
        plane = null;
      }
      if (!turn) {
        problems.push(warn(id, `${where}.view`, 'has no receiving part at a check sample to read the view in', true));
        continue;
      }
      const plain = gizmoView(String(got.value));
      const rotated = plain && plane ? mirrored(plain, plane) : plain;
      const q = rotated ? qmul(rotated, conj(turn)) : null, still = qangle(turn, IDENTITY) < 1e-6;
      const nameOf = (r: Quat | null): string | null => r ? (still ? gizmoViewName({ r }) : turnedViewName(r, turn)) : null;
      let name = q && !plane && still ? String(got.value) : nameOf(q);
      let level = name ? viewLevel(gizmoView(name) as Quat, face) : null;
      if (plane === 'YZ' && plain && !(name && level?.level)) {
        const from = next.vars?.[ref.var]?.from ?? plainUserOf(graph, ref.var);
        const fromTurn = from ? receiverTurn(model, from) : turn;
        const shown = fromTurn ? mirrorViewAcrossYZ({ r: qmul(plain, conj(fromTurn)), f: 0, z: 1 }) : null;
        const flipped = shown ? nameOf(shown.r as Quat) : null;
        const flippedLevel = flipped ? viewLevel(gizmoView(flipped) as Quat, face) : null;
        if (flipped && flippedLevel?.level) {
          name = flipped;
          level = flippedLevel;
        }
      }
      if (!name || !level) {
        problems.push(warn(id, `${where}.view`, `(${ref.var}) has no gizmo view in this receiver's frame`, true));
        continue;
      }
      if (!level.level) {
        problems.push(warn(id, `${where}.view`, `(${ref.var}) comes out as ${name}, which leans ${level.tiltDeg.toFixed(1)} degrees for work resting on ${face}`, true));
        continue;
      }
      leaf.view = name;
      if (where === 'camera') views.set(id, { name, key: ref.var });
    }
    why ||= zoomWhy;
    if (why && !camera.reason && !camera.protected) camera.reason = why;
  }
  const byId = new Map(next.joins.map(j => [j.id, j]));
  const read = new Set(next.joins.flatMap(j => {
    const l = cameraOf(next, j)?.orientationLink;
    return l ? [l.join] : [];
  }));
  const effective = (id: string) => {
    const j = byId.get(id);
    return j ? resolvedCamera(cameraOf(next, j)) : undefined;
  };
  const first = new Map<string, string>();
  for (const id of new Set(model.steps.map(s => s.join))) {
    const own = views.get(id), camera = next.presentation.steps?.[id]?.camera;
    if (!own || !camera || camera.orientationLink) continue;
    const source = first.get(own.key);
    if (!source) {
      first.set(own.key, id);
      continue;
    }
    if (read.has(id) || camera.protected || Object.keys(effective(id)?.heads ?? {}).length) continue;
    const from = effective(source);
    const mine = effective(id);
    const sourceFace = faces.get(source);
    const face = faces.get(id);
    if (!from?.view || !mine?.view || (from.zoom ?? 1) !== (mine.zoom ?? 1)) continue;
    const same = from.view === mine.view && sourceFace === face;
    const flip = mirrorViewAcrossYZ({ r: gizmoView(from.view) as Quat, f: 0, z: 1, ...(sourceFace ? { ground: { face: sourceFace } } : {}) });
    const view = gizmoView(mine.view);
    if (!same && !(flip && view && gizmoViewName(flip) === gizmoViewName({ r: view }) && flip.ground?.face === face)) continue;
    delete camera.view;
    delete camera.zoom;
    camera.orientationLink = { join: source, transform: same ? 'identity' : 'mirror-yz' };
    read.add(source);
  }
  return { graph: next, problems };
}
