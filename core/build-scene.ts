import * as THREE from 'three';
import type { BuildConfig } from './build-lanes.js';
import { alignmentOf, allPartners, chosenParts, currentBuild, guideOf, onPath, pairKeeps, stageBuild, type Build, type BuildProject } from './build-projects.js';
import { configureHides } from './configure-hidden.js';
import { sizedDatumBounds, sizedProject, sizingDocument, syncSizing } from './configure-sizing.js';
import { copiesRevision } from './copies.js';
import { matrixExclusion, selectedOccurrenceIds } from './matrix-selection-domain.js';
import { matches, pairEffects, type Alignment, type Place } from './pairs.js';
import { sizeMemberScene } from './parametric-scene.js';
import { effectiveMatrixMm } from './placement.js';
import { generatorReferenceBox } from './project-plugins.js';
import { PROJECTS } from './projects.js';
import { sizedScene, type Box3 } from './size-recipe.js';
import type { BuilderRegistryEntry } from './state.js';
import { GUIDE_STATE } from './state-guide.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { occurrenceRegistryKey } from './util.js';

type Axis = 'x' | 'y' | 'z';
interface Span { readonly axis: Axis; readonly mid: number; readonly delta: number }
interface Link { partner: string; shift: THREE.Matrix4; poses: THREE.Matrix4[] | null; span: Span | null }
export interface DatumSpanShift extends Span { readonly offsets: ReadonlyMap<string, number> }
interface Stand { readonly frame: THREE.Matrix4; readonly poses: readonly THREE.Matrix4[] | null; readonly span: DatumSpanShift | null }
interface Stands { readonly stands: ReadonlyMap<string, Stand>; readonly refused: ReadonlySet<string>; readonly problems: readonly { id: string; message: string }[] }
const TOLERANCE_MM = 0.05;

function transform(place: Place, size: Record<string, number>) {
  const xyz = place.at.map(v => typeof v === 'number' ? v : (v.plus ?? 0) + (v.times ?? 1) * (size[v.size] ?? 0));
  const angles = (place.rotate ?? [0, 0, 0]).map(THREE.MathUtils.degToRad);
  return new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...angles)).setPosition(new THREE.Vector3(...xyz));
}
export function placements(align: Alignment, choices: BuildConfig, size: Record<string, number>) {
  const origin = align.origins?.find(p => matches(p.when, choices));
  if (align.origins && !origin) throw new Error('No matching origin for this choice.');
  const inverse = origin ? transform(origin, size).invert() : new THREE.Matrix4();
  return (align.points ?? []).filter(p => matches(p.when, choices)).map(p => transform(p, size).multiply(inverse));
}

function boxAround(shapes: readonly (readonly [THREE.BufferGeometry, THREE.Matrix4])[]): Box3 | null {
  const box = new THREE.Box3();
  for (const [shape, at] of shapes) {
    if (!shape.boundingBox) shape.computeBoundingBox();
    if (shape.boundingBox) box.union(shape.boundingBox.clone().applyMatrix4(at));
  }
  return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
}
function boxAsLoaded(entry: BuilderRegistryEntry): Box3 | null {
  if (!entry.shapes?.length) return null;
  const at = new THREE.Matrix4().fromArray(effectiveMatrixMm(entry)).transpose();
  return boxAround(entry.shapes.map(shape => [shape, at]));
}
const seatedBox = (meshes: readonly THREE.Mesh[]): Box3 | null =>
  boxAround(meshes.map(({ geometry, position, quaternion, scale, userData }) => [geometry, new THREE.Matrix4().compose(userData.seat ?? position, userData.baseQuat ?? quaternion, scale)]));
function endMove({ min, max }: Box3, { axis, mid, delta }: Span): number | null {
  const low = min['xyz'.indexOf(axis)] as number, high = max['xyz'.indexOf(axis)] as number;
  return low < mid - TOLERANCE_MM && high > mid + TOLERANCE_MM ? null : (high <= mid + TOLERANCE_MM ? -1 : 1) * delta / 2;
}

function shownParts(build: Build, project: BuildProject): (key: string, entry: BuilderRegistryEntry) => boolean {
  const keeps = pairKeeps(build, project.id), hides = configureHides(project), { excludedOccurrenceIds: excluded } = matrixExclusion(project.matrix, project.config);
  return (key, entry) => { const part = entry.occId || key.replace(/^occ\|/, ''); return !entry.narrationOnly && keeps(part, entry) && !excluded.has(part) && !hides(key); };
}

function workOut(build: Build, sized: boolean): Stands {
  const point = (v: readonly number[]) => new THREE.Vector3().fromArray(v), links = new Map<string, Link | null>(), guide = guideOf(build), stretched = sized ? sizedProject(build)?.id : undefined;
  const boxOf = ({ id, registry, sizes, config }: BuildProject, part: string): Box3 | null => {
    const entry = registry.get(occurrenceRegistryKey(part)), box = entry ? boxAsLoaded(entry) : null;
    if (!entry || !box) return null;
    return (sizes && sizedScene(sizes.recipe, config, build.size, other => other === part ? box : null)?.parts.get(part)?.box) ?? (id === stretched ? sizedDatumBounds(build, part, entry.path || '', box) : box);
  };
  const read = (id: string): Link | null => {
    const found = alignmentOf(build, id), project = build.projects.find(item => item.id === id);
    if (!found || !project) return null;
    const { align, partner } = found, { datum } = align;
    let shift = new THREE.Vector3(), span: Span | null = null;
    if (datum) {
      const chosen = selectedOccurrenceIds(partner.matrix, partner.config), at = datum.occurrences.find(part => chosen.has(part));
      if (!at || !partner.registry.has(occurrenceRegistryKey(at))) throw new Error('The matching part is missing.');
      const box = boxOf(partner, at);
      if (!box) throw new Error('The matching part has no geometry.');
      const from = new THREE.Box3(point(datum.min), point(datum.max)), to = new THREE.Box3(point(box.min), point(box.max)), mid = from.getCenter(new THREE.Vector3()), delta = to.getSize(new THREE.Vector3()).sub(from.getSize(new THREE.Vector3()));
      shift = to.getCenter(new THREE.Vector3()).sub(mid);
      for (const axis of ['x', 'y', 'z'] as const) if (Math.abs(delta[axis]) > TOLERANCE_MM) {
        if (axis !== datum.span) throw new Error('The matching parts differ in size.');
        span = { axis, mid: mid[axis], delta: delta[axis] };
      }
    }
    if (align.matchBounds) {
      const box = generatorReferenceBox({ dataset: partner.ds, matrix: partner.matrix, config: partner.config, cfgSize: build.size }), own = project.sizes && sizedScene(project.sizes.recipe, project.config, build.size, () => null)?.bounds;
      if (!box || !own) throw new Error('The matching outlines are unavailable.');
      shift = point(box.min).sub(point(own.min));
      if (box.max.some((v, i) => Math.abs(v - shift.getComponent(i) - Number(own.max[i])) > TOLERANCE_MM)) throw new Error('The outlines do not match at this size.');
    }
    const poses = align.points ? placements(align, build.choices, build.size) : null;
    if (poses && !poses.length) throw new Error('No matching placement for this choice.');
    return { partner: partner.id, shift: new THREE.Matrix4().setPosition(shift), poses, span };
  };
  const linkOf = (id: string): Link | null => {
    if (!links.has(id)) links.set(id, read(id));
    return links.get(id) ?? null;
  };
  const frameOf = (id: string, trail: readonly string[] = []): THREE.Matrix4 => {
    if (trail.includes(id)) throw new Error('Circular alignment between projects.');
    const link = linkOf(id);
    return link ? worldOf(link.partner, [...trail, id]).multiply(link.shift) : new THREE.Matrix4();
  };
  const worldOf = (id: string, trail: readonly string[] = []): THREE.Matrix4 => {
    const frame = frameOf(id, trail), pose = linkOf(id)?.poses?.[0];
    return pose ? frame.multiply(pose) : frame;
  };
  const standOf = (project: BuildProject): Stand => {
    const { id, registry } = project, frame = worldOf(guide.id).invert().multiply(frameOf(id)), { poses = null, span = null } = linkOf(id) ?? {}, shows = poses && shownParts(build, project);
    if (shows && ![...registry].some(([key, entry]) => entry.meshes.length && shows(key, entry))) throw new Error('No matching parts for this placement.');
    return { frame, poses, span: span && { ...span, offsets: new Map(chosenParts(build, project).flatMap(part => {
      const box = boxOf(project, part), move = box && endMove(box, span);
      if (box && move === null) throw new Error('A part crosses both ends.');
      return move === null ? [] : [[part, move] as const];
    })) } };
  };
  const stands = new Map<string, Stand>(), refused = new Set<string>(), problems: { id: string; message: string }[] = [], partners = build.projects.filter(({ role, cell }) => role !== 'guide' && cell);
  const settle = (project: BuildProject, dropped: readonly BuildProject[]) => {
    try { stands.set(project.id, standOf(project)); }
    catch (error) {
      problems.push({ id: project.id, message: (error as Error).message });
      for (const { id } of dropped) refused.add(id);
    }
  };
  if (guide.cell && partners.length) settle(guide, partners);
  if (stands.size) for (const project of partners) settle(project, [project]);
  return { stands, refused, problems };
}

const ALONE: Stands = { stands: new Map(), refused: new Set(), problems: [] };
let known: { of: readonly unknown[]; answer: Stands }[] = [];
export function standsOf(build: Build, sized = true): Stands {
  if (build.projects.length < 2) return ALONE;
  const of = [JSON.stringify([build.choices, build.size, sized]), sizingDocument(), ...build.projects.flatMap(({ registry, matrix, sizes, cell }) => [registry, registry.size, matrix, sizes, cell])];
  const kept = known.find(entry => entry.of.length === of.length && entry.of.every((value, i) => value === of[i])), answer = kept?.answer ?? workOut(build, sized);
  if (!kept) known = [{ of, answer }, ...known.slice(0, 3)];
  return answer;
}
export const placementProblems = (): string[] => standsOf(currentBuild()).problems.map(({ id, message }) => (PROJECTS[id]?.label || id) + ': ' + message);

let copies: THREE.Group[] = [], pushed: THREE.Mesh[] = [], revision = 0, accompanied = false, arranged: readonly unknown[] | null = null;
export const stageRevision = (): number => revision;

function drawCopy(meshes: readonly THREE.Mesh[], pose: THREE.Matrix4, parent: THREE.Object3D): void {
  const group = Object.assign(new THREE.Group(), { matrixAutoUpdate: false });
  group.matrix.copy(pose);
  meshes.forEach(mesh => group.add(mesh.clone()));
  parent.add(group);
  copies.push(group);
}
function seatParts(build: Build, project: BuildProject, onPages: boolean): void {
  const { id, registry, sizes, config, drawnByGuide } = project, shows = shownParts(build, project);
  if (sizes) sizeMemberScene(id, registry, sizes.recipe, config, build.size);
  registry.forEach((entry, key) => {
    const visible = shows(key, entry) && !(onPages && drawnByGuide?.has(entry.occId ?? ''));
    for (const mesh of entry.meshes) {
      if (mesh.userData.seat) mesh.position.copy(mesh.userData.seat);
      mesh.visible = visible;
    }
  });
}
function seatGuide({ registry }: BuildProject, { span }: Stand): void {
  if (!span) return;
  const push = (meshes: readonly THREE.Mesh[], move: number | null) => {
    if (move) for (const mesh of meshes) {
      (mesh.userData.placedSeat = (mesh.userData.seat ?? mesh.position).clone())[span.axis] += move;
      pushed.push(mesh);
    }
  };
  span.offsets.forEach((move, part) => push(registry.get(occurrenceRegistryKey(part))?.meshes ?? [], move));
  registry.forEach((entry, key) => {
    if ((entry.sceneAsset || entry.narrationOnly) && GUIDE_STATE.OPEN?.holds(key)) for (const meshes of entry.sceneAsset ? [entry.meshes] : entry.meshes.map(mesh => [mesh])) {
      const box = seatedBox(meshes);
      push(meshes, box && endMove(box, span));
    }
  });
}
const pushParts = ({ registry }: BuildProject, { span }: Stand): void => span?.offsets.forEach((move, part) => { for (const { position } of registry.get(occurrenceRegistryKey(part))?.meshes ?? []) position[span.axis] += move; });
function arrangeGuide(build: Build, guide: BuildProject, stand: Stand): void {
  const { id, registry, cell } = guide, { frame, poses } = stand, paths = alignmentOf(build, id)?.align.paths;
  pushParts(guide, stand);
  if (paths) registry.forEach(entry => { if (!onPath(entry, paths)) for (const mesh of entry.meshes) mesh.visible = false; });
  if (!poses || poses.length < 2) return;
  const meshes = [...registry.values()].flatMap(entry => entry.narrationOnly ? [] : entry.meshes).filter(mesh => mesh.visible);
  for (const pose of poses.slice(1)) drawCopy(meshes, frame.clone().multiply(pose), cell as THREE.Object3D);
}
function arrangePartner(partner: BuildProject, stand: Stand, frame: THREE.Matrix4): void {
  const cell = partner.cell as THREE.Object3D, { poses } = stand;
  pushParts(partner, stand);
  frame.decompose(cell.position, cell.quaternion, cell.scale);
  if (!poses) return;
  const meshes = [...partner.registry.values()].flatMap(entry => entry.meshes).filter(mesh => mesh.visible);
  for (const pose of poses) drawCopy(meshes, pose, cell);
  for (const mesh of meshes) mesh.visible = false;
}

function arrange(build: Build, onPages: boolean, sized: boolean): void {
  const guide = guideOf(build), root = guide.cell, partners = build.projects.filter(project => project !== guide && project.cell), attached = onPages && build.pairs.some(({ assemble }) => assemble?.length), { stands } = standsOf(build, sized), own = stands.get(guide.id);
  for (const group of copies) group.removeFromParent();
  for (const { userData } of pushed) delete userData.placedSeat;
  copies = [];
  pushed = [];
  for (const project of partners) seatParts(build, project, onPages);
  syncSizing(build, sized);
  if (!root) return;
  if (own && onPages) seatGuide(guide, own);
  else if (own) arrangeGuide(build, guide, own);
  const base = attached ? new THREE.Matrix4() : new THREE.Matrix4().compose(root.position, new THREE.Quaternion(), root.scale);
  for (const project of partners) {
    const cell = project.cell as THREE.Object3D, stand = stands.get(project.id);
    if (!onPages) cell.visible = !!stand;
    if (!stand || (onPages && project.role === 'out')) continue;
    (attached ? root : root.parent)?.add(cell);
    arrangePartner(project, stand, base.clone().multiply(stand.frame));
  }
}

export const rearrange = (): void => { arranged = null; };
export function arrangeConfigure(sized: boolean): void {
  rearrange();
  for (const { fixed, cell } of allPartners()) if (fixed) cell?.removeFromParent();
  arrange(currentBuild(), false, sized);
}
const drawnSized = (build: Build): boolean => sizedProject(build)?.role === 'context';
export function arrangePages(): void {
  const partners = allPartners(), inputs = [MODEL_STATE.cells?.[0]?.group, MATRIX_STATE.MAT, partners, sizingDocument(), copiesRevision()];
  if (arranged?.every((input, i) => input === inputs[i])) return;
  const build = stageBuild();
  if (partners.length || accompanied) revision++;
  arrange(build, true, drawnSized(build));
  arranged = inputs;
  accompanied = partners.length > 0;
}

export interface PageContext { readonly partners: ReadonlySet<string>; readonly replaced: ReadonlySet<string>; readonly seated: boolean }
export function pageContext(shows: (key: string) => boolean): PageContext {
  const partners = new Set<string>(), replaced = new Set<string>();
  if (!allPartners().length) return { partners, replaced, seated: false };
  const build = stageBuild(), guide = guideOf(build).id, { stands } = standsOf(build, drawnSized(build)), beside = alignmentOf(build, guide)?.partner;
  for (const { id, role } of build.projects) if (stands.has(id) && (role === 'view' || role === 'context')) {
    const standIns = role === 'view' ? [] : [...pairEffects(build.pairs.filter(({ projects }) => projects.includes(id)), build.choices).get(guide) ?? []].map(occurrenceRegistryKey);
    if (standIns.length && !standIns.some(shows)) continue;
    partners.add(id);
    for (const key of standIns) replaced.add(key);
  }
  return { partners, replaced, seated: beside?.role === 'context' && partners.has(beside.id) };
}
export function showPartners({ partners }: PageContext): void {
  for (const { id, cell } of allPartners()) if (cell) cell.visible = partners.has(id);
}
