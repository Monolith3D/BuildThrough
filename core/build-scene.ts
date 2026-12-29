import * as THREE from 'three';
import type { BuildConfig } from './build-lanes.js';
import { alignmentOf, allPartners, chosenParts, contextOf, currentBuild, guideOf, leftOut, stageBuild, type Build, type BuildProject } from './build-projects.js';
import { must } from './checked.js';
import { configureHides } from './configure-hidden.js';
import { syncCopies } from './copies.js';
import { selectedOccurrenceIds } from './matrix-selection-domain.js';
import { putBack, seatMatrix } from './meshlib.js';
import { guideOfPartner } from './open-guide.js';
import { matches, pairEffects, type Alignment, type Place } from './pairs.js';
import { generatorPlugin, generatorReferenceBox } from './project-plugins.js';
import type { Box3 } from './size-recipe.js';
import { atSize, boxAround, boxAsLoaded, drawSizes, type View } from './sizing.js';
import { applySmartObjectsConfigureState } from './smart-objects.js';
import type { BuilderRegistryEntry } from './state.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { occurrenceRegistryKey } from './util.js';

type Axis = 'x' | 'y' | 'z';
interface Span { readonly axis: Axis; readonly mid: number; readonly delta: number }
export interface DatumSpanShift extends Span { readonly offsets: ReadonlyMap<string, number> }
interface Stand { readonly frame: THREE.Matrix4; readonly poses: readonly THREE.Matrix4[] | null; readonly span: DatumSpanShift | null; readonly seat?: { project: string; part: string } }
interface Placed extends Stand { readonly world: THREE.Matrix4 }
interface Stands { readonly stands: ReadonlyMap<string, Stand>; readonly lost: ReadonlyMap<string, Error>; readonly refused: ReadonlySet<string> }
const TOLERANCE_MM = 0.05;

function transform(place: Place, size: Record<string, number>) {
  const xyz = place.at.map(v => typeof v === 'number' ? v : (v.plus ?? 0) + (v.times ?? 1) * must(size[v.size], 'the size ' + v.size));
  const angles = (place.rotate ?? [0, 0, 0]).map(THREE.MathUtils.degToRad);
  return new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...angles)).setPosition(new THREE.Vector3(...xyz));
}
export function placements(align: Alignment, choices: BuildConfig, size: Record<string, number>) {
  const origin = align.origins?.find(p => matches(p.when, choices));
  if (align.origins && !origin) throw new Error('No matching origin for this choice.');
  const inverse = origin ? transform(origin, size).invert() : new THREE.Matrix4();
  return (align.points ?? []).filter(p => matches(p.when, choices)).map(p => transform(p, size).multiply(inverse));
}

const seatedBox = (meshes: readonly THREE.Mesh[]): Box3 | null =>
  boxAround(meshes.map(mesh => [mesh.geometry, seatMatrix(mesh)]));
function endMove({ min, max }: Box3, { axis, mid, delta }: Span): number | null {
  const low = min['xyz'.indexOf(axis)] as number, high = max['xyz'.indexOf(axis)] as number;
  return low < mid - TOLERANCE_MM && high > mid + TOLERANCE_MM ? null : (high <= mid + TOLERANCE_MM ? -1 : 1) * delta / 2;
}

function shownParts(build: Build, project: BuildProject): (key: string, entry: BuilderRegistryEntry) => boolean {
  const out = leftOut(build, project), hides = configureHides(project.matrix);
  return (key, entry) => !entry.narrationOnly && !out.has(key) && !hides(key);
}

function workOut(build: Build, view: View): Stands {
  const point = (v: readonly number[]) => new THREE.Vector3().fromArray(v), guide = guideOf(build), sized = new Map(build.projects.map(project => [project.id, atSize(build, project, view)]));
  const placed = new Map<string, Placed | Error>(), placing = new Set<string>();
  const boxOf = ({ id, registry }: BuildProject, part: string): Box3 | null => {
    const entry = registry.get(occurrenceRegistryKey(part)), box = entry ? boxAsLoaded(entry) : null;
    return box && (sized.get(id)?.boxOf(part, box) ?? box);
  };
  const place = (project: BuildProject): Placed => {
    const found = alignmentOf(build, project.id), still = new THREE.Matrix4();
    if (!found) return { frame: still, world: still, poses: null, span: null };
    const { align, partner } = found, { datum } = align, base = placeOf(partner);
    if (base instanceof Error) throw base;
    let shift = new THREE.Vector3(), span: DatumSpanShift | null = null, seat: Stand['seat'];
    if (datum) {
      const chosen = selectedOccurrenceIds(partner.matrix, partner.config), at = datum.occurrences.find(part => chosen.has(part));
      if (!at || !partner.registry.has(occurrenceRegistryKey(at))) throw new Error('The matching part is missing.');
      seat = { project: partner.id, part: at };
      const box = boxOf(partner, at);
      if (!box) throw new Error('The matching part has no geometry.');
      const pushed = new THREE.Vector3();
      if (base.span) pushed[base.span.axis] = endMove(box, base.span) ?? 0;
      const from = new THREE.Box3(point(datum.min), point(datum.max)), to = new THREE.Box3(point(box.min), point(box.max)).translate(pushed), mid = from.getCenter(new THREE.Vector3()), delta = to.getSize(new THREE.Vector3()).sub(from.getSize(new THREE.Vector3()));
      shift = to.getCenter(new THREE.Vector3()).sub(mid);
      for (const axis of ['x', 'y', 'z'] as const) if (Math.abs(delta[axis]) > TOLERANCE_MM) {
        if (axis !== datum.span) throw new Error('The matching parts differ in size.');
        const apart: Span = { axis, mid: mid[axis], delta: delta[axis] };
        span = { ...apart, offsets: new Map(chosenParts(build, project).flatMap(part => {
          const own = boxOf(project, part), move = own && endMove(own, apart);
          if (own && move === null) throw new Error('A part crosses both ends.');
          return move === null ? [] : [[part, move] as const];
        })) };
      }
    }
    if (align.matchBounds) {
      const box = generatorReferenceBox({ build, project: partner }), own = sized.get(project.id)?.outline;
      if (!box || !own) throw new Error('The matching outlines are unavailable.');
      shift = point(box.min).sub(point(own.min));
      if (box.max.some((v, i) => Math.abs(v - shift.getComponent(i) - Number(own.max[i])) > TOLERANCE_MM)) throw new Error('The outlines do not match at this size.');
    }
    const poses = align.points ? placements(align, build.choices, build.size) : null, shows = poses && shownParts(build, project);
    if (poses && !poses.length) throw new Error('No matching placement for this choice.');
    if (shows && ![...project.registry].some(([key, entry]) => entry.meshes.length && shows(key, entry))) throw new Error('No matching parts for this placement.');
    const frame = base.world.clone().multiply(new THREE.Matrix4().setPosition(shift));
    return { frame, world: poses?.[0] ? frame.clone().multiply(poses[0]) : frame, poses, span, ...(seat && { seat }) };
  };
  const placeOf = (project: BuildProject): Placed | Error => {
    const { id } = project, was = placed.get(id);
    if (placing.has(id)) throw new Error('Circular alignment between projects.');
    if (was) return was;
    placing.add(id);
    let found: Placed | Error;
    try { found = place(project); } catch (error) { found = error as Error; }
    placing.delete(id);
    placed.set(id, found);
    return found;
  };
  const partners = guide.cell ? build.projects.filter(({ role, cell }) => role !== 'guide' && cell) : [], stands = new Map<string, Stand>();
  const lost = new Map((partners.length ? [guide, ...partners.filter(({ role }) => view !== 'pages' || role !== 'out')] : []).flatMap(project => { const at = placeOf(project); return at instanceof Error ? [[project.id, at] as const] : []; })), home = placed.get(guide.id), stays = home && !(home instanceof Error);
  if (stays) {
    const back = home.world.clone().invert();
    for (const [id, at] of placed) if (!(at instanceof Error)) stands.set(id, { ...at, frame: back.clone().multiply(at.frame) });
  }
  if (lost.size) console.warn('[builder] projects without a place', lost);
  return { stands, lost, refused: new Set(stays ? lost.keys() : partners.map(({ id }) => id)) };
}

const ALONE: Stands = { stands: new Map(), lost: new Map(), refused: new Set() };
let known: { of: readonly unknown[]; answer: Stands }[] = [];
export function standsOf(build: Build, view: View = 'configure'): Stands {
  if (build.projects.length < 2) return ALONE;
  const of = [build, view, MODEL_STATE.arrivals, ...build.projects.flatMap(({ ds, registry }) => [generatorPlugin(ds.generated), registry.size])];
  const kept = known.find(entry => entry.of.length === of.length && entry.of.every((value, i) => value === of[i])), answer = kept?.answer ?? workOut(build, view);
  if (!kept) known = [{ of, answer }, ...known.slice(0, 3)];
  return answer;
}

let copies: THREE.Group[] = [], pushed: THREE.Mesh[] = [], revision = 0, accompanied = false, arranged: readonly unknown[] | null = null;
export const stageRevision = (): string => [revision, MODEL_STATE.arrivals].join('/');

export const copiesIn = (cell: THREE.Object3D | undefined): THREE.Mesh[] => copies.filter(({ parent }) => parent === cell).flatMap(({ children }) => children as THREE.Mesh[]);
function drawCopy(meshes: readonly THREE.Mesh[], pose: THREE.Matrix4, parent: THREE.Object3D): void {
  const group = Object.assign(new THREE.Group(), { matrixAutoUpdate: false });
  group.matrix.copy(pose);
  meshes.forEach(mesh => group.add(mesh.clone()));
  parent.add(group);
  copies.push(group);
}
function seatParts(build: Build, project: BuildProject, onPages: boolean): void {
  const { registry, drawnByGuide } = project, shows = shownParts(build, project), beside = contextOf(build, project);
  registry.forEach((entry, key) => {
    const visible = shows(key, entry) && !(onPages && (entry.smartObject || drawnByGuide?.has(entry.occId ?? '') || !beside(entry)));
    for (const mesh of entry.meshes) {
      putBack(mesh);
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
function arrangeGuide(guide: BuildProject, stand: Stand): void {
  const { registry, cell } = guide, { frame, poses } = stand;
  pushParts(guide, stand);
  if (!poses || poses.length < 2) return;
  const meshes = [...registry.values()].flatMap(entry => entry.narrationOnly ? [] : entry.meshes).filter(mesh => mesh.visible);
  for (const pose of poses.slice(1)) drawCopy(meshes, frame.clone().multiply(pose), cell as THREE.Object3D);
}
function arrangePartner(partner: BuildProject, stand: Stand, frame: THREE.Matrix4): void {
  const cell = partner.cell as THREE.Object3D, { poses } = stand;
  pushParts(partner, stand);
  frame.decompose(cell.position, cell.quaternion, cell.scale);
  cell.userData.home = cell.position.clone();
  if (!poses) return;
  const meshes = [...partner.registry.values()].flatMap(entry => entry.meshes).filter(mesh => mesh.visible);
  for (const pose of poses) drawCopy(meshes, pose, cell);
  for (const mesh of meshes) mesh.visible = false;
}

function arrange(build: Build, view: View): void {
  const onPages = view === 'pages', guide = guideOf(build), root = guide.cell, partners = build.projects.filter(project => project !== guide && project.cell), { stands } = standsOf(build, view), own = stands.get(guide.id);
  for (const group of copies) group.removeFromParent();
  for (const { userData } of pushed) delete userData.placedSeat;
  copies = [];
  pushed = [];
  for (const project of partners) {
    seatParts(build, project, onPages);
    if (!onPages && project.guide?.drawn.length) applySmartObjectsConfigureState(configureHides(project.matrix), project.registry, guideOfPartner(build, project));
  }
  drawSizes(build, view);
  if (onPages) syncCopies();
  if (!root) return;
  if (own && onPages) seatGuide(guide, own);
  else if (own) arrangeGuide(guide, own);
  const base = onPages ? new THREE.Matrix4() : new THREE.Matrix4().compose(root.position, new THREE.Quaternion(), root.scale);
  for (const project of partners) {
    const cell = project.cell as THREE.Object3D, stand = stands.get(project.id);
    if (!onPages) cell.visible = !!stand;
    if (!stand || (onPages && project.role === 'out')) continue;
    (onPages ? root : root.parent)?.add(cell);
    arrangePartner(project, stand, base.clone().multiply(stand.frame));
  }
}

export function arrangeConfigure(sized: boolean): void {
  arranged = null;
  for (const { fixed, cell } of allPartners()) if (fixed) cell?.removeFromParent();
  arrange(currentBuild(MODEL_STATE.BUILD?.config), sized ? 'configure' : 'picture');
}
export function arrangePages(): void {
  const build = stageBuild(), inputs = [build, MODEL_STATE.BUILD, GUIDE_STATE.OPEN, MODEL_STATE.arrivals], together = build.projects.length > 1;
  if (arranged?.every((input, i) => input === inputs[i])) return;
  if (together || accompanied) revision++;
  arrange(build, 'pages');
  arranged = inputs;
  accompanied = together;
}

export interface PageContext { readonly partners: ReadonlySet<string>; readonly replaced: ReadonlySet<string>; readonly seated: boolean }
export function pageContext(shows: (key: string) => boolean, inPlace: () => boolean): PageContext {
  const partners = new Set<string>(), replaced = new Set<string>(), away = new Set<string>();
  if (!allPartners().length) return { partners, replaced, seated: false };
  const build = stageBuild(), guide = guideOf(build).id, { stands } = standsOf(build, 'pages'), beside = alignmentOf(build, guide)?.partner;
  for (const { id, role } of build.projects) if (role === 'context' && stands.has(id)) {
    const standIns = [...pairEffects(build.pairs.filter(({ projects }) => projects.includes(id)), build.choices).get(guide) ?? []].map(occurrenceRegistryKey);
    if (standIns.length && !standIns.some(shows)) continue;
    partners.add(id);
    for (const key of standIns) replaced.add(key);
    if (!standIns.length && !inPlace()) away.add(id);
  }
  return { partners: new Set([...partners].filter(id => !away.has(id))), replaced, seated: !!beside && partners.has(beside.id) };
}
export function showPartners({ partners }: PageContext): void {
  for (const { id, cell } of allPartners()) if (cell) {
    cell.visible = partners.has(id);
    if (cell.visible) cell.position.copy(cell.userData.home as THREE.Vector3);
  }
}
