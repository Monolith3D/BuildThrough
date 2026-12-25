import * as THREE from 'three';
import { ST, type BuilderRegistryEntry } from './state.js';
import { PLAYER_STATE, setPlayer } from './state-player.js';
import { CURSOR_STATE } from './state-cursor.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { GUIDE_STATE, pages } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { copiesRevision } from './copies.js';
import { at, must } from './checked.js';
import { allPartners, openProject } from './build-projects.js';
import { applyCanonicalConfigureState } from './configure-state.js';
import { arrangePages, copiesIn, stageRevision } from './build-scene.js';
import { effZoom, explicitFitAspect, fitAspect, fitCover, homeIso, orthographicAt, rectFit, revolvedSamples, useCam, viewAt, type FitToOptions } from './camera-fit.js';
import { applyReferenceFov } from './reference-frame.js';
import { applyViewComposition, matchOrthographic, refreshViewComposition } from './viewport-safe.js';
import { CONFIGURE_FRAMES_THE_TURN, FIT_M, FLIPY, HOME_FIT_COVER, ISO, STATIC_FACE_FIT_M } from './constants.js';
import type { BuildPage } from './guide.js';
import { beforePage } from './guide-past.js';
import { inBuild } from './in-build.js';
import { invalidate } from './instance.js';
import { geometryBox, srcPts, type FitSource } from './meshlib.js';
import { applyPageView } from './orient-apply.js';
import { showPage, showPagePartners } from './page-player.js';
import { markSceneForeign } from './scene-epoch.js';
import { clamp, ease, meshOpacity } from './util.js';

type FitFilter = (entry: BuilderRegistryEntry, key: string) => boolean;
interface FitSamplesResult { pts: number[]; box: THREE.Box3 }
interface CameraPose { pos: THREE.Vector3; target: THREE.Vector3 }
type Placed = Map<string, THREE.Vector3[]>;
interface TransitionRow { key: string; meshes: THREE.Mesh[]; from: THREE.Vector3[] | undefined; to: THREE.Vector3[] | undefined }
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
  sharedCenterFrom: THREE.Vector3 | null;
  sharedCenterTo: THREE.Vector3 | null;
  framingDiffers: boolean;
  settle: number;
  inPlace: ReadonlySet<string>;
}
export type PreviewTransition = { t0: number; dur: number; commit: () => void } & ({ mode: 'hold' } | ({ mode: 'fwd' | 'back' } & PageTransition));
export interface CameraTween { fromP: THREE.Vector3; toP: THREE.Vector3; fromT: THREE.Vector3; toT: THREE.Vector3; t0: number; dur: number; then: () => void }

const frameCache = new Map<string, CameraPose>(), sampleCache = new Map<string, FitSamplesResult & { frame: THREE.Matrix4 }>();
const FRAME_LIMIT = 256, SAMPLE_LIMIT = 6, COINCIDENT_MM = 1;
const corner = new THREE.Vector3(), scratch = new THREE.Box3(), screenRight = new THREE.Vector3(), localRight = new THREE.Vector3(), parentTurn = new THREE.Quaternion();

const cellGroup = (): THREE.Object3D | undefined => MODEL_STATE.cells[0]?.group;
const sceneKey = (): string => [GUIDE_STATE.guideRev, copiesRevision(), stageRevision()].join('|');
function lruSet<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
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
const transitionMeshes = (entry: BuilderRegistryEntry): THREE.Mesh[] => entry.meshes.filter(mesh => !!mesh.parent);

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
const inFocus = (key: string, index: number): boolean => { const focus = pages()[index]?.focus(!!ST.coverRender); return !focus || focus.has(key); };
function framingDiffers(from: number, to: number, camFrom: CameraPose, camTo: CameraPose): boolean {
  const near = Math.max(1, 0.005 * camFrom.pos.distanceTo(camFrom.target)), cover = !!ST.coverRender;
  if (camFrom.pos.distanceTo(camTo.pos) > near || camFrom.target.distanceTo(camTo.target) > near) return true;
  const a = pages()[from]?.focus(cover), b = pages()[to]?.focus(cover);
  return from !== to && (a?.size !== b?.size || [...a ?? []].some(key => !b?.has(key)));
}

const centerOf = (rows: readonly TransitionRow[], index: number): THREE.Vector3 | null => {
  const box = new THREE.Box3();
  for (const { key, meshes, from, to } of rows) if (from && to && inFocus(key, index)) for (const mesh of meshes) if (mesh.geometry && !mesh.userData.noFrame) {
    const shape = geometryBox(mesh.geometry);
    if (shape) box.union(scratch.copy(shape).applyMatrix4(mesh.matrixWorld));
  }
  return box.isEmpty() ? null : box.getCenter(new THREE.Vector3());
};
function sharedCenters(cell: THREE.Object3D, qFrom: THREE.Quaternion, qTo: THREE.Quaternion, rows: readonly TransitionRow[], fromPage: number, toPage: number) {
  const basePosition = cell.position.clone(), turn = cell.quaternion.clone(), held = rows.flatMap(({ meshes, from, to }) => from && to ? meshes.map((mesh, i) => ({ mesh, from: from[i], to: to[i], position: mesh.position.clone() })) : []);
  const pose = (quaternion: THREE.Quaternion, edge: 'from' | 'to' | 'position'): void => {
    for (const item of held) { const spot = item[edge]; if (spot) item.mesh.position.copy(spot); }
    cell.quaternion.copy(quaternion);
    ST.spreadRoot.updateMatrixWorld(true);
  };
  pose(qFrom, 'from');
  const fromCenter = centerOf(rows, fromPage);
  pose(qTo, 'to');
  const toCenter = centerOf(rows, toPage) ?? centerOf(rows, fromPage);
  pose(turn, 'position');
  return { basePosition, fromCenter, toCenter };
}
function pinSharedCenter(T: PageTransition, cell: THREE.Object3D, wanted: THREE.Vector3): void {
  cell.updateMatrixWorld(true);
  const from = centerOf(T.rows, T.fromPage), to = T.framingDiffers ? centerOf(T.rows, T.toPage) : null, now = from && to ? from.lerp(to, clamp(T.settle, 0, 1)) : from ?? to;
  if (!now) return;
  cell.position.add(cell.parent ? cell.parent.worldToLocal(wanted.clone()).sub(cell.parent.worldToLocal(now)) : wanted.clone().sub(now));
  cell.updateMatrixWorld(true);
}

function cameraBasis({ pos, target }: CameraPose) {
  const forward = target.clone().sub(pos);
  if (forward.lengthSq() < 1e-12) return null;
  forward.normalize();
  let right = forward.clone().cross(new THREE.Vector3(0, 1, 0));
  if (right.lengthSq() < 1e-12) right = forward.clone().cross(new THREE.Vector3(0, 0, 1));
  if (right.lengthSq() < 1e-12) return null;
  right.normalize();
  return { forward, right, up: right.clone().cross(forward).normalize() };
}
function onScreen(center: THREE.Vector3, pose: CameraPose): { x: number; y: number; depth: number } | null {
  const basis = cameraBasis(pose);
  if (!basis) return null;
  const delta = center.clone().sub(pose.pos), depth = delta.dot(basis.forward);
  return Math.abs(depth) < 1e-9 ? null : { x: delta.dot(basis.right) / depth, y: delta.dot(basis.up) / depth, depth };
}
function wantedCenter(T: PageTransition, fromCenter: THREE.Vector3, toCenter: THREE.Vector3, pose: CameraPose): THREE.Vector3 {
  if (fromCenter.distanceTo(toCenter) <= COINCIDENT_MM) return fromCenter.clone();
  const from = onScreen(fromCenter, T.camFrom), to = onScreen(toCenter, T.camTo), basis = from && to ? cameraBasis(pose) : null;
  if (!from || !to) return fromCenter.clone().lerp(toCenter, T.settle);
  if (!basis) return pose.pos.clone();
  const depth = THREE.MathUtils.lerp(from.depth, to.depth, T.settle);
  return pose.pos.clone().addScaledVector(basis.forward, depth).addScaledVector(basis.right, THREE.MathUtils.lerp(from.x, to.x, T.settle) * depth).addScaledVector(basis.up, THREE.MathUtils.lerp(from.y, to.y, T.settle) * depth);
}

const visiblePlaces = (): Placed => {
  const placed: Placed = new Map();
  MODEL_STATE.registry.forEach((entry, key) => { const meshes = transitionMeshes(entry); if (meshes.some(mesh => mesh.visible)) placed.set(key, meshes.map(mesh => mesh.position.clone())); });
  return placed;
};
function waitingParts(index: number): Set<string> {
  const page = pages()[index], out = new Set<string>();
  if (!page || page.follows || !page.stage.graph || !pages()[index + 1]?.follows) return out;
  for (let i = index; i === index || pages()[i]?.follows; i++) { const own = pages()[i]; if (own) for (const part of own.moving) if (!beforePage(own).there.has(part)) out.add(part); }
  return out;
}
function captureTransition(fromPage: number, toPage: number, rewind: boolean): PageTransition | null {
  const cell = cellGroup(), other = rewind ? fromPage : toPage, page = pages()[other];
  if (!cell || !page) return null;
  ST.camera.updateMatrixWorld();
  const camNow: CameraPose = { pos: ST.camera.position.clone(), target: ST.controls.target.clone() }, qNow = cell.quaternion.clone(), now = visiblePlaces(), qOther = cellQuatAt(other);
  cell.quaternion.copy(qOther);
  const size = Math.max(focusFitSamples(other).box.getSize(new THREE.Vector3()).length() / 2, 1), camOther = pageFraming(other) ?? { target: new THREE.Vector3(), pos: ISO.clone() };
  showPage(other, rewind ? 1 : 0);
  ST.spreadRoot.updateMatrixWorld(true);
  const there = visiblePlaces();
  cell.quaternion.copy(qNow);
  restoreLiveState();
  const [camFrom, camTo, qFrom, qTo, from, to] = rewind ? [camOther, camNow, qOther, qNow, there, now] : [camNow, camOther, qNow, qOther, now, there];
  const rows = [...new Set([...from.keys(), ...to.keys()])].flatMap(key => { const entry = MODEL_STATE.registry.get(key); return entry ? [{ key, meshes: transitionMeshes(entry), from: from.get(key), to: to.get(key) }] : []; });
  const { basePosition, fromCenter, toCenter } = sharedCenters(cell, qFrom, qTo, rows, fromPage, toPage), canvas = must(ST.canvas, 'canvas');
  return {
    fromPage, toPage, dur: Math.max(1, pages()[toPage]?.lead ?? 0), camFrom, camTo, qFrom, qTo, rows, slideD: size * 3 * Math.max(2.5, canvas.clientWidth / Math.max(1, canvas.clientHeight)),
    crossSlide: !rows.some(row => row.from && row.to), cellBasePosition: basePosition, sharedCenterFrom: fromCenter, sharedCenterTo: toCenter, framingDiffers: framingDiffers(fromPage, toPage, camFrom, camTo), settle: 0, inPlace: waitingParts(toPage),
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
  const transition = captureTransition(CURSOR_STATE.cur, toPage, false);
  runTransition(transition && { ...transition, crossSlide: transition.crossSlide || wrap, dur: Math.max(transition.dur, delay) }, 'fwd', then);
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
  if (SURFACES_STATE.configOn) { applyCanonicalConfigureState(); return; }
  const flatFrom = orthographicAt(T.fromPage), flatTo = orthographicAt(T.toPage);
  useCam((p >= 1 ? flatTo : p <= 0 ? flatFrom : flatFrom && flatTo) ? ST.cameraO : ST.cameraP);
  markSceneForeign();
  arrangePages();
  showPagePartners(p < 2 / 3 ? T.fromPage : T.toPage);
  const cell = must(cellGroup(), 'model'), first = p < 1 / 3, last = p >= 2 / 3, leaving = ease(clamp(p * 3, 0, 1)), turning = ease(clamp(p * 3 - 1, 0, 1)), arriving = ease(clamp(p * 3 - 2, 0, 1)), whole = ease(clamp(p, 0, 1));
  const together = !T.crossSlide && T.framingDiffers && !!T.sharedCenterFrom && !!T.sharedCenterTo;
  ST.camera.position.lerpVectors(T.camFrom.pos, T.camTo.pos, whole);
  ST.controls.target.lerpVectors(T.camFrom.target, T.camTo.target, whole);
  ST.camera.up.set(0, 1, 0);
  cell.position.copy(T.cellBasePosition);
  if (T.crossSlide) cell.quaternion.copy(first ? T.qFrom : T.qTo); else cell.quaternion.slerpQuaternions(T.qFrom, T.qTo, together ? whole * whole : turning);
  ST.camera.lookAt(ST.controls.target);
  if (ST.camera instanceof THREE.OrthographicCamera) matchOrthographic(ST.camera);
  ST.camera.updateMatrixWorld();
  screenRight.setFromMatrixColumn(ST.camera.matrixWorld, 0).normalize();
  const place = (meshes: readonly THREE.Mesh[], spots: readonly THREE.Vector3[], slide: number): void => meshes.forEach((mesh, i) => {
    localRight.copy(screenRight);
    if (mesh.parent) localRight.applyQuaternion(mesh.parent.getWorldQuaternion(parentTurn).invert());
    mesh.visible = true;
    mesh.position.copy(at(spots, i)).addScaledVector(localRight, slide);
    meshOpacity(mesh, 1);
  });
  for (const { key, meshes, from, to } of T.rows) {
    if (from && first && (T.crossSlide || !to)) place(meshes, from, -T.slideD * leaving);
    else if (to && !from && !T.crossSlide && T.inPlace.has(key)) meshes.forEach((mesh, i) => { mesh.visible = last; mesh.position.copy(at(to, i)); meshOpacity(mesh, last ? arriving : 1); });
    else if (to && last && (T.crossSlide || !from)) place(meshes, to, T.slideD * (1 - arriving));
    else if (from && to && !T.crossSlide) meshes.forEach((mesh, i) => { mesh.visible = true; mesh.position.lerpVectors(at(from, i), at(to, i), last ? arriving : 0); meshOpacity(mesh, 1); });
    else for (const mesh of meshes) mesh.visible = false;
  }
  if (!T.crossSlide && T.sharedCenterFrom && T.sharedCenterTo) {
    T.settle = together ? whole : last ? arriving : 0;
    pinSharedCenter(T, cell, wantedCenter(T, T.sharedCenterFrom, T.sharedCenterTo, { pos: ST.camera.position.clone(), target: ST.controls.target.clone() }));
  }
  if (p >= 1) rememberFrame(T.toPage, T.camTo);
}
