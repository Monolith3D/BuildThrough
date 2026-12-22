import * as THREE from 'three';
import type { BuildConfig } from './build-lanes.js';
import { alignmentOf, allPartners, chosenParts, currentBuild, guideOf, onPath, stageBuild, type Build, type BuildProject } from './build-projects.js';
import { configureHides } from './configure-hidden.js';
import { drawnAtChosenSize, sizedDatumBounds, sizedProject, sizingDocument, syncSizing } from './configure-sizing.js';
import { copiesRevision } from './copies.js';
import { matrixExclusion, selectedOccurrenceIds } from './matrix-selection-domain.js';
import { matches, pairEffects, type Alignment, type Place } from './pairs.js';
import { sizeMemberScene } from './parametric-scene.js';
import { generatorReferenceBox } from './project-plugins.js';
import { PROJECTS } from './projects.js';
import { sizedScene } from './size-recipe.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { occurrenceRegistryKey } from './util.js';

type Axis = 'x' | 'y' | 'z';
type Limits = { min: readonly number[]; max: readonly number[] };
interface Span { axis: Axis; mid: number; delta: number }
interface Stand { partner: string; shift: THREE.Matrix4; poses: THREE.Matrix4[] | null; span: Span | null }
type BoxOf = (project: BuildProject, id: string, meshes: readonly THREE.Mesh[]) => Limits | null;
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

function boundsOf(meshes: readonly THREE.Mesh[], seated: boolean) {
  const box = new THREE.Box3(), at = new THREE.Matrix4();
  for (const { geometry, position, quaternion, scale, userData } of meshes) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (geometry.boundingBox) box.union(geometry.boundingBox.clone().applyMatrix4(at.compose(seated && userData.seat || position, seated && userData.baseQuat || quaternion, scale)));
  }
  return box;
}
function limitsOf(meshes: readonly THREE.Mesh[], seated: boolean): Limits | null {
  const box = boundsOf(meshes, seated);
  return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
}
function endMove(meshes: readonly THREE.Mesh[], { axis, mid, delta }: Span): number | null {
  const box = boundsOf(meshes, true);
  if (box.isEmpty()) return null;
  if (box.min[axis] < mid - TOLERANCE_MM && box.max[axis] > mid + TOLERANCE_MM) throw new Error('A part crosses both ends.');
  return (box.max[axis] <= mid + TOLERANCE_MM ? -1 : 1) * delta / 2;
}

function standsIn(build: Build, boxOf: BoxOf) {
  const known = new Map<string, Stand | null>(), point = (v: readonly number[]) => new THREE.Vector3().fromArray(v);
  const read = (id: string): Stand | null => {
    const found = alignmentOf(build, id), project = build.projects.find(item => item.id === id);
    if (!found || !project) return null;
    const { align, partner } = found, { datum } = align;
    let shift = new THREE.Vector3(), span: Span | null = null;
    if (datum) {
      const chosen = selectedOccurrenceIds(partner.matrix, partner.config), at = datum.occurrences.find(part => chosen.has(part)), part = at && partner.registry.get(occurrenceRegistryKey(at));
      if (!part) throw new Error('The matching part is missing.');
      const drawn = boxOf(partner, at, part.meshes);
      if (!drawn) throw new Error('The matching part has no geometry.');
      const from = new THREE.Box3(point(datum.min), point(datum.max)), to = new THREE.Box3(point(drawn.min), point(drawn.max)), mid = from.getCenter(new THREE.Vector3()), delta = to.getSize(new THREE.Vector3()).sub(from.getSize(new THREE.Vector3()));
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
  const standOf = (id: string): Stand | null => {
    if (!known.has(id)) known.set(id, read(id));
    return known.get(id) ?? null;
  };
  const frameOf = (id: string, trail: readonly string[] = []): THREE.Matrix4 => {
    if (trail.includes(id)) throw new Error('Circular alignment between projects.');
    const stand = standOf(id);
    return stand ? worldOf(stand.partner, [...trail, id]).multiply(stand.shift) : new THREE.Matrix4();
  };
  const worldOf = (id: string, trail: readonly string[] = []): THREE.Matrix4 => {
    const frame = frameOf(id, trail), pose = standOf(id)?.poses?.[0];
    return pose ? frame.multiply(pose) : frame;
  };
  const home = worldOf(guideOf(build).id).invert();
  return { standOf, frameOf: (id: string) => home.clone().multiply(frameOf(id)) };
}

export interface DatumSpanShift {
  readonly axis: Axis;
  readonly mid: number;
  readonly delta: number;
  readonly offsets: ReadonlyMap<string, number>;
}
export function stepStands(build: Build) {
  const sized = sizedProject(build), { standOf, frameOf } = standsIn(build, (project, id, meshes) => {
    const live = () => limitsOf(meshes, project.role === 'guide') as { min: [number, number, number]; max: [number, number, number] } | null;
    return project.id === sized?.id ? sizedDatumBounds(build, id, project.registry.get(occurrenceRegistryKey(id))?.path || '', live) : live();
  });
  return new Map(build.projects.map(project => {
    const { id, registry } = project, stand = standOf(id), frame = frameOf(id), offsets = new Map<string, number>();
    if (stand?.span) for (const part of chosenParts(build, project)) {
      const move = endMove(registry.get(occurrenceRegistryKey(part))?.meshes ?? [], stand.span);
      if (move !== null) offsets.set(part, move);
    }
    return [id, { poses: stand?.poses?.map(pose => frame.clone().multiply(pose)) ?? [frame], ...(stand?.span ? { datumSpan: { ...stand.span, offsets } } : {}) }] as const;
  }));
}

const problems: string[] = [], refused = new Set<string>(), placed = new Set<string>();
let copies: THREE.Group[] = [], revision = 0, arranged: readonly unknown[] | null = null;
export const placementProblems = (): string[] => [...problems];
export const placementRefused = (id: string): boolean => refused.has(id);
export const stageRevision = (): number => revision;

function drawCopy(meshes: readonly THREE.Mesh[], pose: THREE.Matrix4, parent: THREE.Object3D): void {
  const group = Object.assign(new THREE.Group(), { matrixAutoUpdate: false });
  group.matrix.copy(pose);
  meshes.forEach(mesh => group.add(mesh.clone()));
  parent.add(group);
  copies.push(group);
}
function seatParts(build: Build, project: BuildProject, attached: boolean): void {
  const { id, registry, sizes, matrix, config } = project, hidden = build.hidden.get(id), hides = configureHides(project), paths = alignmentOf(build, id)?.align.paths, { excludedOccurrenceIds: excluded } = matrixExclusion(matrix, config);
  if (sizes) sizeMemberScene(id, registry, sizes.recipe, config, build.size);
  registry.forEach((entry, key) => {
    const part = entry.occId || key.replace(/^occ\|/, ''), visible = !entry.narrationOnly && onPath(entry, paths) && !excluded.has(part) && !hidden?.has(part) && !hides(key) && !(attached && project.drawnByGuide?.has(part));
    for (const mesh of entry.meshes) {
      if (mesh.userData.seat) mesh.position.copy(mesh.userData.seat);
      mesh.visible = visible;
    }
  });
}
function* freeStanding({ registry }: BuildProject, { axis, mid }: Span) {
  for (const [key, entry] of registry) if ((entry.sceneAsset || entry.narrationOnly) && GUIDE_STATE.OPEN?.holds(key)) for (const meshes of entry.sceneAsset ? [entry.meshes] : entry.meshes.map(mesh => [mesh])) {
    const box = boundsOf(meshes, true);
    if (box.min[axis] >= mid - TOLERANCE_MM || box.max[axis] <= mid + TOLERANCE_MM) yield meshes;
  }
}
function arrangeGuide(build: Build, guide: BuildProject, stand: Stand, attached: boolean): void {
  const { registry, cell } = guide, { span, poses } = stand, paths = alignmentOf(build, guide.id)?.align.paths;
  if (span) for (const meshes of [...chosenParts(build, guide).map(part => registry.get(occurrenceRegistryKey(part))?.meshes ?? []), ...attached ? freeStanding(guide, span) : []]) {
    const move = endMove(meshes, span) ?? 0;
    for (const mesh of meshes) if (attached) mesh.userData.placedSeat = (mesh.userData.seat as THREE.Vector3).clone().setComponent('xyz'.indexOf(span.axis), (mesh.userData.seat as THREE.Vector3)[span.axis] + move); else mesh.position[span.axis] += move;
  }
  if (attached) return;
  if (paths) registry.forEach(entry => { if (!onPath(entry, paths)) for (const mesh of entry.meshes) mesh.visible = false; });
  if (!poses || poses.length < 2) return;
  const meshes = [...registry.values()].flatMap(entry => entry.narrationOnly ? [] : entry.meshes).filter(mesh => mesh.visible), [first, ...rest] = poses as [THREE.Matrix4, ...THREE.Matrix4[]], back = first.clone().invert();
  if (!meshes.length) throw new Error('No matching parts for this placement.');
  for (const pose of rest) drawCopy(meshes, back.clone().multiply(pose), cell as THREE.Object3D);
}
function arrangePartner(build: Build, project: BuildProject, stand: Stand | null, frame: THREE.Matrix4): void {
  const { registry } = project, cell = project.cell as THREE.Object3D;
  if (stand?.span) for (const part of chosenParts(build, project)) {
    const meshes = registry.get(occurrenceRegistryKey(part))?.meshes ?? [], move = endMove(meshes, stand.span) ?? 0;
    for (const mesh of meshes) mesh.position[stand.span.axis] += move;
  }
  frame.decompose(cell.position, cell.quaternion, cell.scale);
  if (!stand?.poses) return;
  const meshes = [...registry.values()].flatMap(entry => entry.meshes).filter(mesh => mesh.visible);
  if (!meshes.length) throw new Error('No matching parts for this placement.');
  for (const pose of stand.poses) drawCopy(meshes, pose, cell);
  for (const mesh of meshes) mesh.visible = false;
}

type Refuse = (project: BuildProject, error: unknown, dropped: readonly BuildProject[]) => void;
function arrange(build: Build, attached: boolean, sized: boolean, refuse: Refuse = () => undefined): void {
  const guide = guideOf(build), root = guide.cell, partners = build.projects.filter(project => project !== guide && project.cell), shown = new Set(partners.filter(({ cell }) => cell?.visible));
  placed.clear();
  for (const group of copies) group.removeFromParent();
  copies = [];
  for (const project of partners) {
    (project.cell as THREE.Object3D).visible = false;
    seatParts(build, project, attached);
  }
  syncSizing(build, sized);
  if (!root || !partners.length) return;
  guide.registry.forEach(entry => { for (const mesh of entry.meshes) delete mesh.userData.placedSeat; });
  let stands: ReturnType<typeof standsIn>;
  try {
    stands = standsIn(build, (project, _, meshes) => limitsOf(meshes, project === guide && (attached || !sized)));
    const stand = stands.standOf(guide.id);
    if (stand) arrangeGuide(build, guide, stand, attached);
  } catch (error) {
    guide.registry.forEach(entry => { for (const mesh of entry.meshes) delete mesh.userData.placedSeat; });
    refuse(guide, error, partners);
    return;
  }
  const base = attached ? new THREE.Matrix4() : new THREE.Matrix4().compose(root.position, new THREE.Quaternion(), root.scale);
  for (const project of partners) if (!attached || project.role !== 'out') {
    const cell = project.cell as THREE.Object3D;
    (attached ? root : root.parent)?.add(cell);
    try {
      arrangePartner(build, project, stands.standOf(project.id), base.clone().multiply(stands.frameOf(project.id)));
      placed.add(project.id);
      cell.visible = !attached || project.role === 'view' || shown.has(project);
    } catch (error) { refuse(project, error, [project]); }
  }
}

export function rearrange(): void {
  arranged = null;
  problems.length = 0;
  refused.clear();
}
export function arrangeConfigure(sized: boolean): void {
  const build = currentBuild();
  rearrange();
  for (const { fixed, cell } of allPartners()) if (fixed) cell?.removeFromParent();
  arrange(build, false, sized, ({ id }, error, dropped) => {
    if (!drawnAtChosenSize(build)) return;
    for (const project of dropped) refused.add(project.id);
    problems.push((PROJECTS[id]?.label || id) + ': ' + (error as Error).message);
  });
}
export function arrangePages(): void {
  const inputs = [MODEL_STATE.cells?.[0]?.group, sizingDocument(), copiesRevision()];
  if (!allPartners().length || arranged?.every((input, i) => input === inputs[i])) return;
  const build = stageBuild(), attached = build.pairs.some(({ assemble }) => assemble?.length);
  revision++;
  arrange(build, attached, sizedProject(build)?.role === 'context');
  arranged = inputs;
}

export interface PageContext { readonly partners: ReadonlySet<string>; readonly replaced: ReadonlySet<string>; readonly seated: boolean }
export function pageContext(shows: (key: string) => boolean): PageContext {
  const partners = new Set<string>(), replaced = new Set<string>();
  if (!allPartners().some(({ role }) => role === 'context')) return { partners, replaced, seated: false };
  const build = stageBuild(), guide = guideOf(build).id;
  for (const { id, role } of build.projects) if (role === 'context' && placed.has(id)) {
    const standIns = [...pairEffects(build.pairs.filter(({ projects }) => projects.includes(id)), build.choices).get(guide) ?? []].map(occurrenceRegistryKey);
    if (standIns.length && !standIns.some(shows)) continue;
    partners.add(id);
    for (const key of standIns) replaced.add(key);
  }
  return { partners, replaced, seated: partners.has(alignmentOf(build, guide)?.partner.id ?? '') };
}
export function showPartners({ partners }: PageContext): void {
  for (const { id, role, cell } of allPartners()) if (cell) cell.visible = placed.has(id) && (role === 'view' || partners.has(id));
}
