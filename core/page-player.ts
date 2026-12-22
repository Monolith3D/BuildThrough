import * as THREE from 'three';
import { ST, type BuilderRegistryEntry } from './state.js';
import { PLAYER_STATE } from './state-player.js';
import { CURSOR_STATE } from './state-cursor.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { GUIDE_STATE, pages } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { must } from './checked.js';
import { applyCanonicalConfigureState } from './configure-state.js';
import { baselineRevision, restoreGuideBaseline } from './configure-sizing.js';
import { publishedParts } from './guide-load.js';
import { memberRevision, partnerMesh, showStageMembers, stageContext, syncStageMembers, type StageContext } from './members.js';
import { SEATED, type BuildPage, type PartState, type Vec } from './guide.js';
import { claimOccurrenceSlot } from './instance.js';
import { applyBuildVisibility } from './in-build.js';
import { magazineFeed, magazineQueuePose } from './magazine-motion.js';
import { initSpin } from './meshlib.js';
import { followsLegs, matters, placeAt, planPage, runMs, turns, type PagePlan, type PartPlan } from './motion.js';
import { ease, screwProgress, screwTurn, type ScrewThread } from './motion-progress.js';
import { copiesRevision, syncCopies } from './copies.js';
import type { OrderingBox } from './playback-ordering.js';
import { sceneEpoch } from './scene-epoch.js';
import { applySmartObjectRuntimeRow, entranceOffset, type SmartObjectRuntimeRow } from './smart-objects.js';
import { clamp, meshOpacity } from './util.js';

export interface PlayUnit { keys: string[]; win: [number, number] }
export interface PlayJob { step?: number; win?: [number, number]; q?: number; keys?: string[] }
interface ScrewLeg { start: number; ms: number; from: Vec; to: Vec; thread: ScrewThread | undefined }
interface Row {
  key: string;
  mesh: THREE.Mesh;
  seat: THREE.Vector3;
  p0: Vec;
  p1: Vec;
  far: number;
  plan: PartPlan;
  legs: boolean;
  turns: boolean;
  screw: boolean;
  screwLegs: ScrewLeg[] | null;
  thread?: ScrewThread | undefined;
  about?: Vec | undefined;
  moves: boolean;
  smart?: SmartObjectRuntimeRow;
  driven?: boolean;
}
interface Scene { page: BuildPage; plan: PagePlan; revision: string; registry: typeof MODEL_STATE.registry; context: StageContext; rows: Row[]; moving: Row[] }

const sceneRevision = (): string => [copiesRevision(), memberRevision(), GUIDE_STATE.guideRev, baselineRevision()].join('|');
const seatBoxes = new WeakMap<BuilderRegistryEntry, { revision: string; box: THREE.Box3 }>(), matrix = new THREE.Matrix4(), meshBox = new THREE.Box3();

function boxOf(part: string, { at }: PartState): OrderingBox | null {
  const entry = MODEL_STATE.registry.get(part);
  if (!entry) return null;
  let known = seatBoxes.get(entry);
  if (known?.revision !== sceneRevision()) {
    const box = new THREE.Box3();
    for (const mesh of entry.meshes) {
      if (!mesh.geometry) continue;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) box.union(meshBox.copy(mesh.geometry.boundingBox).applyMatrix4(matrix.compose(mesh.userData.seat ?? mesh.position, mesh.userData.baseQuat || mesh.quaternion, mesh.scale)));
    }
    seatBoxes.set(entry, known = { revision: sceneRevision(), box });
  }
  const { min, max } = known.box;
  return known.box.isEmpty() ? null : [[min.x + at[0], min.y + at[1], min.z + at[2]], [max.x + at[0], max.y + at[1], max.z + at[2]]];
}

const plans = new WeakMap<BuildPage, { revision: string; registry: typeof MODEL_STATE.registry; plan: PagePlan }>();
export function planOf(page: BuildPage): PagePlan {
  const known = plans.get(page), revision = sceneRevision();
  if (known && known.revision === revision && known.registry === MODEL_STATE.registry) return known.plan;
  const plan = planPage(page, boxOf);
  plans.set(page, { revision, registry: MODEL_STATE.registry, plan });
  return plan;
}
export const spanOf = (page: BuildPage | null | undefined): number => page ? planOf(page).span : 1;

export function readyForPages(): void {
  restoreGuideBaseline();
  syncCopies();
  syncStageMembers();
}
function contextOf(page: BuildPage): StageContext {
  const { guide } = page.guide, seen = new Set([page.page.shows, page.page.opens ?? page.page.shows].flatMap(list => publishedParts(guide, list)));
  return stageContext(key => seen.has(key));
}
export const showPageMembers = (index: number): void => { const page = pages()[index]; if (page) showStageMembers(contextOf(page)); };

const scenes = new WeakMap<BuildPage, Scene>();
let shown: Scene | null = null, shownFit: boolean | null = null, shownEpoch = -1, meshes: { registry: typeof MODEL_STATE.registry; revision: string; list: THREE.Mesh[] } | null = null;

function sceneOf(page: BuildPage): Scene {
  const known = scenes.get(page), revision = sceneRevision(), registry = MODEL_STATE.registry;
  if (known && known.revision === revision && known.registry === registry) return known;
  const plan = planOf(page), context = contextOf(page), rows: Row[] = [], smart: Row[] = [], owners = new Map<string, string>(), drawn = new Map(page.drawn.map(object => [object.key, object]));
  const still: PartPlan = { slot: 0, start: 0, ms: page.ms, stagger: 0, offset: 0, begin: 0, end: page.ms, screw: false, queue: null }, shows = new Set(page.shows);
  registry.forEach((entry, key) => {
    if (!shows.has(key)) return;
    for (const mesh of entry.meshes) {
      const part = plan.parts.get(key) ?? still;
      if (entry.smartObject) {
        const { instance } = entry.smartObject, state = drawn.get(key), primary = instance.meshes[0] === mesh;
        const from = state?.from ?? entry.smartObject.record.initialState, to = state?.to ?? from;
        smart.push({ key, mesh, seat: mesh.userData.seat as THREE.Vector3, p0: SEATED.at, p1: SEATED.at, far: 0, plan: part, legs: false, turns: false, screw: false, screwLegs: null, moves: primary && (from !== to || !!instance.followsCarriers?.()), driven: !primary,
          ...(primary ? { smart: { instance, startState: from, endState: to, start: part.start, duration: part.ms } } : {}) });
        continue;
      }
      if (context.replaced.has(key) || !claimOccurrenceSlot(owners, key)) continue;
      const p0 = page.start(key).at, p1 = page.end(key).at, far = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]), moves = page.movesOf(key), legs = followsLegs(page, key), turned = moves.some(turns);
      const lines = moves.filter(move => !turns(move)), origin = part.start - Math.min(...lines.map(move => move.start)), threaded = lines.find(move => move.how.thread);
      rows.push({ key, mesh, seat: (context.seated && mesh.userData.placedSeat || mesh.userData.seat) as THREE.Vector3, p0, p1, far, plan: part, legs, turns: turned, screw: part.screw && far > 1e-3, moves: far > 1e-3 || legs || turned,
        screwLegs: legs ? lines.filter(move => move.how.screw).map(move => ({ start: origin + move.start, ms: runMs(move), from: move.from as Vec, to: move.to as Vec, thread: move.how.thread })) : null, thread: threaded?.how.thread, about: threaded?.about });
    }
  });
  rows.push(...smart);
  const scene: Scene = { page, plan, revision, registry, context, rows, moving: rows.filter(row => row.moves) };
  scenes.set(page, scene);
  return scene;
}

function allMeshes(): THREE.Mesh[] {
  const revision = sceneRevision();
  if (meshes?.registry !== MODEL_STATE.registry || meshes.revision !== revision) {
    const list: THREE.Mesh[] = [];
    MODEL_STATE.registry.forEach(entry => { for (const mesh of entry.meshes) if (!partnerMesh(mesh)) list.push(mesh); });
    meshes = { registry: MODEL_STATE.registry, revision, list };
  }
  return meshes.list;
}

const spin = new THREE.Quaternion(), axis = new THREE.Vector3(), offset = new THREE.Vector3(), slide = new THREE.Vector3(), point = new THREE.Vector3(), turn = new THREE.Quaternion(), about = new THREE.Vector3(), screenRight = new THREE.Vector3();
interface Frame { page: BuildPage; tt: number; slideBy: number }

function screwed(time: number, from: Vec, to: Vec, thread?: ScrewThread): { progress: number; angle: number } {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  if (far <= 1e-9) return { progress: 1, angle: 0 };
  const progress = screwProgress(clamp(time, 0, 1), far, thread), { angle } = screwTurn(progress, far, thread);
  if (angle) axis.set((to[0] - from[0]) / far, (to[1] - from[1]) / far, (to[2] - from[2]) / far);
  return { progress, angle };
}

function drawRow(row: Row, { page, tt, slideBy }: Frame): void {
  if (row.smart) { applySmartObjectRuntimeRow(row.smart, tt, { entranceDistance: slideBy, entranceRight: screenRight }); return; }
  if (row.driven) return;
  const { mesh, seat, plan, p0, p1 } = row, together = PLAYER_STATE.unison, time = clamp((tt - plan.start) / Math.max(1, plan.ms), 0, 1);
  const state = row.legs || row.turns ? placeAt(page, row.key, tt - Math.max(0, plan.offset)) : null;
  let progress = ease(time), angle = 0, from = p0, at: Vec;
  if (plan.queue) from = magazineQueuePose(p0, p1, plan.queue.offset, together != null ? 0 : magazineFeed(tt, plan.queue.ms, plan.queue.ahead) * plan.queue.gap) as Vec;
  if (row.screwLegs) {
    if (row.screw) progress = screwed(time, p0, p1, row.thread).progress;
    for (const leg of row.screwLegs) if (tt > leg.start) angle += screwed((tt - leg.start) / Math.max(1, leg.ms), leg.from, leg.to, leg.thread).angle;
  } else if (row.screw) ({ progress, angle } = screwed(time, plan.queue && together == null ? from : p0, p1, row.thread));
  if (together != null) { progress = together; angle = 0; }
  if (state && row.legs) ({ at } = state);
  else at = [from[0] + (p1[0] - from[0]) * progress, from[1] + (p1[1] - from[1]) * progress, from[2] + (p1[2] - from[2]) * progress];
  mesh.position.set(seat.x + at[0], seat.y + at[1], seat.z + at[2]);
  const held = row.turns ? state?.turn : null;
  if (!angle && slideBy && mesh.parent) { entranceOffset(slide, mesh.parent, slideBy, screenRight, progress); mesh.position.add(slide); }
  if (!angle && !held) {
    if (mesh.userData.spun) { mesh.quaternion.copy(must(mesh.userData.baseQuat, 'rest orientation')); mesh.userData.spun = false; }
    return;
  }
  if (mesh.userData.baseQuat) mesh.quaternion.copy(mesh.userData.baseQuat);
  if (!mesh.userData.spinOffset) initSpin(mesh);
  const rest = mesh.userData.placedSeat === seat ? mesh.userData.seat as THREE.Vector3 : seat;
  if (row.about) offset.set(...row.about).sub(rest); else offset.copy(must(mesh.userData.spinOffset, 'spin offset'));
  if (held) {
    turn.set(...held).normalize();
    about.set(...must(state, 'held state').about);
    mesh.position.sub(rest).add(point.copy(rest).sub(about).applyQuaternion(turn).add(about));
    mesh.quaternion.premultiply(turn);
    offset.applyQuaternion(turn);
    if (!row.thread) axis.applyQuaternion(turn);
  }
  if (angle) {
    spin.setFromAxisAngle(axis, angle);
    mesh.position.add(offset).sub(offset.applyQuaternion(spin));
    mesh.quaternion.premultiply(spin);
  }
  mesh.userData.spun = true;
}

function slideDistance(): number {
  ST.camera.updateMatrixWorld();
  const e = ST.camera.matrixWorld.elements, fov = ST.camera instanceof THREE.PerspectiveCamera ? ST.camera.fov : 35, canvas = must(ST.canvas, 'canvas');
  screenRight.set(e[0], e[1], e[2]).normalize();
  return ST.camera.position.distanceTo(ST.controls.target) * Math.tan(THREE.MathUtils.degToRad((fov || 35) * 0.5)) * Math.max(2.5, canvas.clientWidth / Math.max(1, canvas.clientHeight)) * 3;
}

function lay(scene: Scene): void {
  if (shown && (shown.registry !== scene.registry || shown.revision !== scene.revision || shownEpoch !== sceneEpoch())) shown = null;
  for (const mesh of shown ? shown.rows.map(row => row.mesh) : allMeshes()) mesh.visible = false;
  for (const { mesh } of scene.rows) { mesh.visible = true; meshOpacity(mesh, 1); }
  showStageMembers(scene.context);
  shown = scene;
  shownFit = !!ST.fitPass;
  shownEpoch = sceneEpoch();
}

export function showPage(index: number, progress: number): Scene | undefined {
  if (SURFACES_STATE.configOn || SURFACES_STATE.introScene) {
    shown = null;
    if (SURFACES_STATE.configOn) applyCanonicalConfigureState();
    return undefined;
  }
  readyForPages();
  const page = pages()[index];
  if (!page) {
    shown = null;
    applyBuildVisibility();
    return undefined;
  }
  const scene = sceneOf(page), enters = !ST.fitPass && scene.plan.entrance, frame: Frame = { page, tt: clamp(progress, 0, 1) * scene.plan.span, slideBy: enters ? slideDistance() : 0 };
  const fresh = shown !== scene || shownEpoch !== sceneEpoch() || shownFit !== !!ST.fitPass;
  if (fresh) lay(scene);
  for (const row of fresh || enters ? scene.rows : scene.moving) drawRow(row, frame);
  return scene;
}

export function showJobs(index: number, jobs: readonly PlayJob[] | null | undefined): void {
  if (SURFACES_STATE.configOn) { applyCanonicalConfigureState(); return; }
  readyForPages();
  const page = pages()[index];
  if (!page || !jobs?.length) return;
  const scene = sceneOf(page), slideBy = !ST.fitPass && scene.plan.entrance ? slideDistance() : 0, own = new Map<Row, number>();
  for (const job of jobs) {
    if (job.step != null && job.step !== index) continue;
    const keys = new Set(job.keys), [from, to] = job.win ?? [0, page.ms], tt = from + clamp(Number(job.q) || 0, 0, 1) * (to - from || page.ms);
    for (const row of scene.rows) if (keys.has(row.key) && row.mesh.visible) { drawRow(row, { page, tt, slideBy }); own.set(row, tt); }
  }
  const now = clamp(Number(CURSOR_STATE.t) || 0, 0, 1) * scene.plan.span;
  for (const row of scene.rows) if (row.smart && row.mesh.visible && row.smart.instance.followsCarriers?.()) drawRow(row, { page, tt: own.get(row) ?? now, slideBy });
}

export function unitsOf(page: BuildPage, keys: Iterable<string>): PlayUnit[] {
  const { parts, span } = planOf(page), wanted = new Set(keys), units = new Map<string, PlayUnit>(), timed = new Set<string>();
  const add = (name: unknown[], win: [number, number], list: string[]): void => { const id = JSON.stringify(name), unit = units.get(id); if (unit) unit.keys.push(...list); else units.set(id, { keys: list, win }); };
  for (const [key, part] of parts) {
    if (!wanted.has(key)) continue;
    timed.add(key);
    let { begin } = part;
    const all = page.movesOf(key), moves = all.filter(move => matters(move, all));
    if (moves.some(move => move.how.feed)) {
      const fits = moves.filter(move => !move.how.feed);
      if (!fits.length) continue;
      begin = Math.max(begin, part.start + Math.min(...fits.map(move => move.start)) - Math.min(...moves.map(move => move.start)));
    }
    add([part.start, part.ms, begin, part.end], [begin, part.end], [key]);
  }
  const still = [...wanted].filter(key => !timed.has(key));
  if (still.length) add([0, span], [0, span], still);
  return [...units.values()].sort((a, b) => a.win[0] - b.win[0] || a.win[1] - b.win[1]);
}

export const threadedMs = (page: BuildPage, keys: readonly string[]): number => Math.max(0, ...keys.filter(key => page.movesOf(key).some(move => move.how.thread)).map(key => {
  const plan = planOf(page).parts.get(key);
  return plan ? plan.end - plan.begin : 0;
}));

export function queuePeers(page: BuildPage, keys: Iterable<string>): string[] {
  const { parts } = planOf(page), wanted = new Set(keys), rows = new Set([...wanted].flatMap(key => parts.get(key)?.queue?.group ?? []));
  return [...parts].filter(([key, { queue }]) => wanted.has(key) || (queue && rows.has(queue.group))).map(([key]) => key);
}
export function unitAt<U extends PlayUnit>(units: readonly U[] | null | undefined, tt: number): U | null {
  let now: U | null = null, next: U | null = null;
  for (const unit of units ?? []) {
    if (tt >= unit.win[0] && tt < unit.win[1] && (!now || unit.win[0] > now.win[0])) now = unit;
    if (unit.win[0] > tt && (!next || unit.win[0] < next.win[0])) next = unit;
  }
  return now ?? next;
}
export function heldUnit<U extends PlayUnit>(units: readonly U[] | null | undefined, next: readonly PlayUnit[] | null | undefined, span: number, end: number): U | null {
  const list = units ?? [], last = (span > 0 ? unitAt(list, span * end) : null) ?? list.at(-1) ?? null, opening = last ? unitAt(next, 0) : null;
  if (!last || !opening) return null;
  const goesOn = new Set(opening.keys), keys = last.keys.filter(key => goesOn.has(key));
  return !keys.length ? null : keys.length === last.keys.length ? last : { ...last, keys };
}
