import * as THREE from 'three';
import { ST, type BuilderRegistryEntry } from './state.js';
import { PLAYER_STATE, setPlayer } from './state-player.js';
import { CURSOR_STATE } from './state-cursor.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { GUIDE_STATE, pages } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { copiesRevision } from './copies.js';
import { at, must } from './checked.js';
import type { Arriving } from './arrival-fade.js';
import { allPartners, openProject } from './build-projects.js';
import { applyCanonicalConfigureState } from './configure-state.js';
import { arrangePages, copiesIn, stageRevision } from './build-scene.js';
import { cameraTravel, type CameraTravel } from './camera-travel.js';
import { effZoom, explicitFitAspect, fitAspect, fitCover, homeIso, orthographicAt, rectFit, revolvedSamples, useCam, viewAt, type FitToOptions } from './camera-fit.js';
import { applyReferenceFov } from './reference-frame.js';
import { applyViewComposition, matchOrthographic, refreshViewComposition } from './viewport-safe.js';
import { CONFIGURE_FRAMES_THE_TURN, FIT_M, FLIPY, HOME_FIT_COVER, ISO, STATIC_FACE_FIT_M } from './constants.js';
import type { BuildPage } from './guide.js';
import { inBuild } from './in-build.js';
import { invalidate } from './instance.js';
import { geometryBox, srcPts, type FitSource } from './meshlib.js';
import { applyPageView } from './orient-apply.js';
import { showPage } from './page-player.js';
import { markSceneForeign } from './scene-epoch.js';
import { clamp, ease } from './util.js';

type FitFilter = (entry: BuilderRegistryEntry, key: string) => boolean;
interface FitSamplesResult { pts: number[]; box: THREE.Box3 }
interface CameraPose { pos: THREE.Vector3; target: THREE.Vector3 }
interface TransitionRow { key: string; mesh: THREE.Object3D; from?: THREE.Vector3 | undefined; to?: THREE.Vector3 | undefined }
export interface PageTransition {
  fromPage: number;
  toPage: number;
  dur: number;
  camFrom: CameraPose;
  camTo: CameraPose;
  qFrom: THREE.Quaternion;
  qTo: THREE.Quaternion;
  rows: TransitionRow[];
  slideD: number;
  crossSlide: boolean;
  cellBasePosition: THREE.Vector3;
  aimFrom: THREE.Vector3;
  aimTo: THREE.Vector3;
  travel: CameraTravel;
  turns: readonly [number, number];
  arriving?: Arriving;
}
export type PreviewTransition = { t0: number; dur: number; commit: () => void } & ({ mode: 'hold' } | ({ mode: 'fwd' | 'back' } & PageTransition));
export interface CameraTween { fromP: THREE.Vector3; toP: THREE.Vector3; fromT: THREE.Vector3; toT: THREE.Vector3; t0: number; dur: number; then: () => void }

const frameCache = new Map<string, CameraPose>(), sampleCache = new Map<string, FitSamplesResult & { frame: THREE.Matrix4 }>();
const FRAME_LIMIT = 256, SAMPLE_LIMIT = 6, COINCIDENT_MM = 1, COINCIDENT_RAD = 0.02;
const corner = new THREE.Vector3(), scratch = new THREE.Box3(), screenRight = new THREE.Vector3(), localRight = new THREE.Vector3(), parentTurn = new THREE.Quaternion(), placed = new THREE.Matrix4();

const cellGroup = (): THREE.Object3D | undefined => MODEL_STATE.cells[0]?.group;
const sceneKey = (): string => [GUIDE_STATE.guideRev, copiesRevision(), stageRevision()].join('|');
export function lruSet<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value as string);
}
const restoreLiveState = (): void => {
  showPage(CURSOR_STATE.cur, CURSOR_STATE.t);
  ST.spreadRoot.updateMatrixWorld(true);
};
const applyCameraPose = (pose: CameraPose): void => {
  ST.camera.up.set(0, 1, 0);
  ST.controls.target.copy(pose.target);
  ST.camera.position.copy(pose.pos);
  ST.controls.update();
};
const pauseAndRequestFrame = (): void => {
  setPlayer('playing', false);
  ST.hooks?.requestFrame?.();
};

export function forgetFits(): void {
  sampleCache.clear();
  frameCache.clear();
}

export function fitAll(options: FitToOptions = {}): void {
  fitTo(fitSamples(), homeIso(), 1, { cover: HOME_FIT_COVER, revolve: CONFIGURE_FRAMES_THE_TURN && !!SURFACES_STATE.configOn, ...options });
}

const frames = (mesh: THREE.Mesh): boolean => mesh.visible && !!mesh.geometry && !mesh.userData.noFrame && (!ST.camera || mesh.layers.test(ST.camera.layers));

function collectSamples(pts: number[], box: THREE.Box3, filter?: FitFilter, asIs = false): void {
  const guide = openProject(), onPage = !asIs && !SURFACES_STATE.configOn && pages().length > 0;
  for (const { id, cell, registry } of onPage ? [guide] : [guide, ...allPartners().filter(project => !project.fixed && project.cell?.visible)]) {
    const count = (mesh: THREE.Mesh, key: string, entry: BuilderRegistryEntry | undefined): void => {
      if (!entry || !frames(mesh) || (id === guide.id && !inBuild(key)) || (filter && !filter(entry, key))) return;
      const bounds = geometryBox(mesh.geometry);
      if (!bounds) return;
      box.union(scratch.copy(bounds).applyMatrix4(mesh.matrixWorld));
      for (let i = 0; i < 8; i++) {
        corner.set(i & 1 ? bounds.max.x : bounds.min.x, i & 2 ? bounds.max.y : bounds.min.y, i & 4 ? bounds.max.z : bounds.min.z).applyMatrix4(mesh.matrixWorld);
        pts.push(corner.x, corner.y, corner.z);
      }
    };
    registry.forEach((entry, key) => { for (const mesh of entry.meshes) count(mesh, key, entry); });
    for (const mesh of copiesIn(cell)) count(mesh, mesh.userData.partKey ?? '', registry.get(mesh.userData.partKey ?? ''));
  }
}
export function fitSamples(filter?: FitFilter, options: { asIs?: boolean } = {}): FitSamplesResult {
  const pts: number[] = [], box = new THREE.Box3(), ready = !options.asIs && !!pages()[CURSOR_STATE.cur];
  ST.fitPass = true;
  for (const t of ready ? (SURFACES_STATE.configOn ? [CURSOR_STATE.t] : [0, 1]) : [null]) {
    if (t != null) showPage(CURSOR_STATE.cur, t);
    ST.spreadRoot.updateWorldMatrix(true, true);
    collectSamples(pts, box, filter, options.asIs);
  }
  ST.fitPass = false;
  if (ready && !SURFACES_STATE.configOn) restoreLiveState();
  return { pts, box };
}
function pageSamples(page: BuildPage): FitSamplesResult {
  const pts: number[] = [], box = new THREE.Box3(), held = ST.fitPass, focus = page.focus(!!ST.coverRender);
  ST.fitPass = true;
  try {
    for (const t of [0, 1]) {
      showPage(page.index, t);
      ST.spreadRoot.updateMatrixWorld(true);
      collectSamples(pts, box, (_, key) => !focus || focus.has(key));
    }
  } finally { ST.fitPass = held; }
  return { pts, box };
}
export function focusFitSamples(index: number): FitSamplesResult {
  const page = pages()[index], cell = cellGroup();
  if (!page || !cell) return { pts: [], box: new THREE.Box3() };
  const key = sceneKey() + '|' + page.id + (ST.coverRender ? '|cover' : '');
  cell.updateWorldMatrix(true, false);
  try {
    const known = sampleCache.get(key);
    if (!known) {
      const result = pageSamples(page);
      lruSet(sampleCache, key, { ...result, frame: cell.matrixWorld.clone() }, SAMPLE_LIMIT);
      return result;
    }
    if (!known.frame.equals(cell.matrixWorld)) {
      const moved = cell.matrixWorld.clone().multiply(known.frame.clone().invert());
      known.pts = known.pts.slice();
      for (let i = 0; i + 2 < known.pts.length; i += 3) corner.set(at(known.pts, i), at(known.pts, i + 1), at(known.pts, i + 2)).applyMatrix4(moved).toArray(known.pts, i);
      known.box = known.pts.length ? new THREE.Box3().setFromArray(known.pts) : new THREE.Box3();
      known.frame.copy(cell.matrixWorld);
    }
    lruSet(sampleCache, key, known, SAMPLE_LIMIT);
    return { pts: known.pts, box: known.box };
  } finally { if (!ST.fitPass) restoreLiveState(); }
}

export function fitTo(source: FitSource, dir: THREE.Vector3, margin?: number, options: FitToOptions = {}): void {
  const raw = srcPts(source);
  if (!raw.length) return;
  const { target, f, dist } = rectFit(options.revolve ? revolvedSamples(raw) : raw, dir, margin || FIT_M, fitCover(options));
  applyCameraPose({ target, pos: target.clone().addScaledVector(f, dist) });
}
export function aimedPage(index: number): number {
  let aimed = index;
  while (aimed > 0 && pages()[aimed]?.focus(!!ST.coverRender)?.size === 0) aimed--;
  return aimed;
}
export function pageFraming(index: number): CameraPose | null {
  const { pts } = focusFitSamples(aimedPage(index));
  if (!pts.length) return null;
  const { target, f, dist, flat } = rectFit(pts, ISO, pages()[index]?.marks.some(mark => mark.faces.length) ? STATIC_FACE_FIT_M : FIT_M);
  return { target, pos: target.clone().addScaledVector(f, (orthographicAt(index) ? flat : dist) / effZoom(index)) };
}

const frameKey = (index: number): string => [sceneKey(), pages()[index]?.id, fitAspect().toFixed(6), ST.cameraP?.fov || 35, ST.coverRender ? 'cover' : ''].join('|');
const rememberFrame = (index: number, { pos, target }: CameraPose): void => { lruSet(frameCache, frameKey(index), { pos: pos.clone(), target: target.clone() }, FRAME_LIMIT); };

export function fitStagePreview(): boolean {
  if (!pages()[CURSOR_STATE.cur]) return false;
  useCam(orthographicAt(CURSOR_STATE.cur) ? ST.cameraO : ST.cameraP);
  const captureAspect = explicitFitAspect();
  if (captureAspect != null) {
    ST.cameraP.clearViewOffset();
    ST.cameraP.aspect = captureAspect;
    applyReferenceFov(ST.cameraP, captureAspect);
    ST.cameraP.updateProjectionMatrix();
  } else {
    ST.camera?.clearViewOffset?.();
    refreshViewComposition();
    applyViewComposition(ST.camera);
  }
  applyPageView();
  const known = frameCache.get(frameKey(CURSOR_STATE.cur)), framing = known ?? pageFraming(CURSOR_STATE.cur);
  if (framing) applyCameraPose(framing);
  if (ST.camera instanceof THREE.OrthographicCamera) matchOrthographic(ST.camera);
  if (known) invalidate(); else rememberFrame(CURSOR_STATE.cur, { pos: ST.camera.position, target: ST.controls.target });
  return true;
}

export function cellQuatAt(index: number): THREE.Quaternion {
  const view = viewAt(index), pivot = ST.pivot.quaternion, turn = view ? new THREE.Quaternion().fromArray(view.r) : new THREE.Quaternion(), q = pivot.clone().invert().multiply(turn).multiply(pivot);
  return view?.f ? q.multiply(FLIPY) : q;
}

interface Stand { key: string; at: THREE.Vector3; turn: THREE.Quaternion; room: () => THREE.Box3 | null }
const visibleStands = (): Map<THREE.Object3D, Stand> => {
  const drawn: [string, readonly THREE.Object3D[]][] = [...MODEL_STATE.registry].map(([key, { meshes }]) => [key, meshes]);
  for (const { id, cell } of allPartners()) if (cell) drawn.push(['project ' + id, [cell]]);
  return new Map(drawn.flatMap(([key, meshes]) => meshes.filter(mesh => mesh.visible && mesh.parent).map(mesh => {
    const spot = mesh.position.clone(), turn = mesh.quaternion.clone(), shape = mesh instanceof THREE.Mesh ? geometryBox(mesh.geometry as THREE.BufferGeometry) : null;
    return [mesh, { key, at: spot, turn, room: () => shape && new THREE.Box3().copy(shape).applyMatrix4(placed.compose(spot, turn, mesh.scale)) }] as const;
  })));
};
function keepInPlace(rows: readonly TransitionRow[], from: ReadonlyMap<THREE.Object3D, Stand>, to: ReadonlyMap<THREE.Object3D, Stand>): void {
  const shapeOf = ({ mesh }: TransitionRow): unknown => mesh instanceof THREE.Mesh ? mesh.geometry : mesh, came = new Map<unknown, TransitionRow[]>();
  for (const row of rows) if (!row.from) { const alike = came.get(shapeOf(row)); if (alike) alike.push(row); else came.set(shapeOf(row), [row]); }
  for (const row of rows) {
    const next = row.to ? [] : came.get(shapeOf(row)) ?? [], stood = from.get(row.mesh), was = next.length ? stood?.room() : null;
    const same = was && next.find(({ mesh, from: taken }) => { const stands = !taken && mesh.parent === row.mesh.parent ? to.get(mesh) : null, is = stands && stood && stands.turn.angleTo(stood.turn) < COINCIDENT_RAD ? stands.room() : null; return !!is && is.min.distanceTo(was.min) < COINCIDENT_MM && is.max.distanceTo(was.max) < COINCIDENT_MM; });
    if (!same) continue;
    same.from = same.to;
    delete row.from;
  }
}

const FADE_FROM = 0.55, FADE_TO = 0.95, LEFT_BY = 1 / 3;
function turnWindow(rows: readonly TransitionRow[], stands: ReadonlyMap<THREE.Object3D, Stand>, toModel: THREE.Matrix4): readonly [number, number] {
  const span = (some: (row: TransitionRow) => unknown): number => {
    const room = new THREE.Box3();
    for (const row of rows) if (some(row)) room.union(stands.get(row.mesh)?.room() ?? scratch.setFromObject(row.mesh).applyMatrix4(toModel));
    return room.isEmpty() ? 0 : room.getSize(corner).length();
  }, stays = span(row => row.from && row.to);
  return [span(row => !row.to) > stays ? LEFT_BY : 0, span(row => !row.from) > stays ? FADE_FROM : 1];
}

function captureTransition(fromPage: number, toPage: number, rewind: boolean, again = false): PageTransition | null {
  const cell = cellGroup(), other = rewind ? fromPage : toPage, page = pages()[other];
  if (!cell || !page) return null;
  ST.camera.updateMatrixWorld();
  const camNow: CameraPose = { pos: ST.camera.position.clone(), target: ST.controls.target.clone() }, qNow = cell.quaternion.clone(), now = visibleStands(), qOther = cellQuatAt(other);
  cell.quaternion.copy(qOther);
  const size = Math.max(focusFitSamples(other).box.getSize(new THREE.Vector3()).length() / 2, 1), camOther = pageFraming(other) ?? { target: new THREE.Vector3(), pos: ISO.clone() };
  showPage(other, rewind ? 1 : 0);
  const there = visibleStands(), inModel = ({ target }: CameraPose, turn: THREE.Quaternion): THREE.Vector3 => { cell.quaternion.copy(turn); cell.updateWorldMatrix(true, false); return cell.worldToLocal(target.clone()); };
  const [camFrom, camTo, qFrom, qTo, from, to] = rewind ? [camOther, camNow, qOther, qNow, there, now] : [camNow, camOther, qNow, qOther, now, there];
  const aimFrom = inModel(camFrom, qFrom), aimTo = inModel(camTo, qTo);
  cell.quaternion.copy(qNow);
  restoreLiveState();
  const rows = [...new Map([...from, ...to])].map(([mesh, { key }]): TransitionRow => ({ key, mesh, from: from.get(mesh)?.at, to: to.get(mesh)?.at })), canvas = must(ST.canvas, 'canvas');
  if (!again) keepInPlace(rows, from, to);
  const crossSlide = again || !rows.some(row => row.from && row.to), travel = cameraTravel(crossSlide ? 0 : aimFrom.distanceTo(aimTo), camFrom.pos.distanceTo(camFrom.target), camTo.pos.distanceTo(camTo.target)), lead = pages()[toPage]?.lead ?? 0;
  const turn = qFrom.angleTo(qTo), turns = turn > COINCIDENT_RAD ? turnWindow(rows, new Map([...from, ...to]), cell.matrixWorld.clone().invert()) : [0, 1] as const, inTurn = turns[1] - turns[0] < 1;
  return {
    fromPage, toPage, dur: Math.max(1, crossSlide || inTurn ? lead : lead * (1 + Math.max(travel.effort / 2, turn / Math.PI))), camFrom, camTo, qFrom, qTo, rows,
    slideD: size * 3 * Math.max(2.5, canvas.clientWidth / Math.max(1, canvas.clientHeight)), crossSlide, cellBasePosition: cell.position.clone(), aimFrom, aimTo, travel, turns,
  };
}

export const captureRewind = (previous: number): PageTransition | null => captureTransition(previous, CURSOR_STATE.cur, true);
export function runTransition(transition: PageTransition | null, mode: 'fwd' | 'back', commit: () => void): void {
  if (!transition) { commit(); return; }
  setPlayer('pvTrans', { ...transition, t0: performance.now(), mode, commit });
  pauseAndRequestFrame();
}
export function returnToDefaultThen(then: () => void): void {
  const known = PLAYER_STATE.animOn ? frameCache.get(frameKey(CURSOR_STATE.cur)) ?? pageFraming(CURSOR_STATE.cur) : null, fromP = ST.camera.position.clone(), fromT = ST.controls.target.clone();
  if (known) rememberFrame(CURSOR_STATE.cur, known);
  if (!known || (fromP.distanceTo(known.pos) < 2 && fromT.distanceTo(known.target) < 2)) { then(); return; }
  setPlayer('camTween', { fromP, toP: known.pos.clone(), fromT, toT: known.target.clone(), t0: performance.now(), dur: 300, then });
  pauseAndRequestFrame();
}
export function tickCamTween(): void {
  const T = PLAYER_STATE.camTween;
  if (!T) return;
  const k = ease(Math.min(1, (performance.now() - T.t0) / T.dur));
  ST.camera.position.lerpVectors(T.fromP, T.toP, k);
  ST.controls.target.lerpVectors(T.fromT, T.toT, k);
  ST.camera.lookAt(ST.controls.target);
  if (k < 1) return;
  setPlayer('camTween', null);
  T.then();
}
export function startPreviewTransition(toPage: number, then: () => void, wrap: boolean): void {
  const lead = pages()[toPage]?.lead ?? 0, delay = wrap ? (lead || 500) * 3 : lead;
  if (delay <= 0) { then(); return; }
  if (!PLAYER_STATE.animOn) {
    setPlayer('pvTrans', { t0: performance.now(), dur: delay, mode: 'hold', commit: then });
    pauseAndRequestFrame();
    return;
  }
  const transition = captureTransition(CURSOR_STATE.cur, toPage, false, wrap);
  runTransition(transition && { ...transition, dur: Math.max(transition.dur, delay) }, 'fwd', then);
}
export function tickPreviewTransition(): void {
  const T = PLAYER_STATE.pvTrans;
  if (!T) return;
  const p = Math.min(1, (performance.now() - T.t0) / T.dur);
  if (T.mode !== 'hold') renderTransition(T, T.mode === 'back' ? 1 - p : p);
  if (p < 1) return;
  setPlayer('pvTrans', null);
  T.commit();
}

export function dropTransition(): void {
  const { pvTrans } = PLAYER_STATE;
  setPlayer('pvTrans', null);
  setPlayer('camTween', null);
  if (!pvTrans || pvTrans.mode === 'hold') return;
  cellGroup()?.position.copy(pvTrans.cellBasePosition);
  fitStagePreview();
  restoreLiveState();
  invalidate();
}

export function renderTransition(T: PageTransition, p: number): void {
  delete T.arriving;
  if (SURFACES_STATE.configOn) { applyCanonicalConfigureState(); return; }
  const flatFrom = orthographicAt(T.fromPage), flatTo = orthographicAt(T.toPage);
  useCam((p >= 1 ? flatTo : p <= 0 ? flatFrom : flatFrom && flatTo) ? ST.cameraO : ST.cameraP);
  markSceneForeign();
  arrangePages();
  const cell = must(cellGroup(), 'model'), first = p < LEFT_BY, last = p >= 2 / 3, leaving = ease(clamp(p * 3, 0, 1)), arriving = ease(clamp(p * 3 - 2, 0, 1)), whole = ease(clamp(p, 0, 1)), faded = ease(clamp((p - FADE_FROM) / (FADE_TO - FADE_FROM), 0, 1)), fresh: THREE.Object3D[] = [], rest: THREE.Object3D[] = [];
  const { moved, distance } = T.travel.at(whole), ends = [T.camFrom, T.camTo] as const;
  const [seenFrom, seenTo] = ends.map(({ pos, target }) => pos.clone().sub(target).normalize()) as [THREE.Vector3, THREE.Vector3];
  ST.controls.target.lerpVectors(T.camFrom.target, T.camTo.target, moved);
  ST.camera.position.copy(ST.controls.target).addScaledVector(seenFrom.lerp(seenTo, whole).normalize(), distance);
  if (p >= 1) ST.camera.position.copy(T.camTo.pos);
  ST.camera.up.set(0, 1, 0);
  cell.position.copy(T.cellBasePosition);
  if (T.crossSlide) cell.quaternion.copy(first ? T.qFrom : T.qTo);
  else {
    cell.quaternion.slerpQuaternions(T.qFrom, T.qTo, ease(clamp((p - T.turns[0]) / (T.turns[1] - T.turns[0]), 0, 1)));
    cell.updateWorldMatrix(true, false);
    const aim = cell.localToWorld(T.aimFrom.clone().lerp(T.aimTo, moved)), to = ST.controls.target.clone();
    if (p < 1) cell.position.add(cell.parent ? cell.parent.worldToLocal(to).sub(cell.parent.worldToLocal(aim)) : to.sub(aim));
  }
  ST.camera.lookAt(ST.controls.target);
  if (ST.camera instanceof THREE.OrthographicCamera) matchOrthographic(ST.camera);
  ST.camera.updateMatrixWorld();
  screenRight.setFromMatrixColumn(ST.camera.matrixWorld, 0).normalize();
  const place = (mesh: THREE.Object3D, spot: THREE.Vector3, slide: number): void => {
    mesh.visible = true;
    mesh.position.copy(spot);
    if (!slide) return;
    localRight.copy(screenRight);
    if (mesh.parent) localRight.applyQuaternion(mesh.parent.getWorldQuaternion(parentTurn).invert());
    mesh.position.addScaledVector(localRight, slide);
  };
  for (const { mesh, from, to } of T.rows) {
    if (from && first && (T.crossSlide || !to)) place(mesh, from, -T.slideD * leaving);
    else if (to && !from && !T.crossSlide && faded > 0) { place(mesh, to, 0); fresh.push(mesh); }
    else if (to && last && T.crossSlide) place(mesh, to, T.slideD * (1 - arriving));
    else if (from && to && !T.crossSlide) { place(mesh, from, 0); mesh.position.lerp(to, moved); rest.push(mesh); }
    else mesh.visible = false;
  }
  if (fresh.length && faded < 1) T.arriving = { parts: fresh, rest, share: faded };
  if (p >= 1) rememberFrame(T.toPage, T.camTo);
}
