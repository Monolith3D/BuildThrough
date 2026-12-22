import * as THREE from 'three';
import { PANELS_STATE, ST, type BuilderRegistryEntry } from './state.js';
import { PLAYER_STATE, setPlayer } from './state-player.js';
import { CURSOR_STATE } from './state-cursor.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { narrationDuplicateRegistryRevision } from './narration-duplicates.js';
import { at, must } from './checked.js';
import { slots, type MemberSlot } from './member-slots.js';
import { applyCanonicalConfigureState } from './configure-state.js';
import { restoreGuideBaseline } from './configure-sizing.js';
import { framesMesh, framesStage, memberRevision, onStage, partnerMesh, syncStageMembers } from './members.js';
import { effZoom, effectiveViewAt, explicitFitAspect, fitAspect, fitCover, homeIso, orthographicAt, rectFit, revolvedSamples, useCam, type FitToOptions } from './camera-fit.js';
import { applyReferenceFov } from './reference-frame.js';
import { applyViewComposition, matchOrthographic, refreshViewComposition } from './viewport-safe.js';
import { CONFIGURE_FRAMES_THE_TURN, FIT_M, FLIPY, HOME_FIT_COVER, ISO, STATIC_FACE_FIT_M } from './constants.js';
import type { CapturedVariantPart } from './config-resolve.js';
import { groupsOf, invalidate } from './instance.js';
import { cellMeshes, srcPts, type FitSource } from './meshlib.js';
import { applyVariantOrient } from './orient-apply.js';
import { applyConsumerState, showStepMembers } from './consumer-player.js';
import { markSceneForeign } from './scene-epoch.js';
import { activeBuild, affectingSteps, meshInBuild, nextAffecting, playbackVariant, stepAffectsVariant } from './sequence.js';
import { stepHasResolvedFaceHighlights } from './scoped-operations.js';
import { clamp, ease, inVar, meshOpacity, normVi } from './util.js';
import { resolvedFocusSet } from './view-link.js';
import { MIN_INTER_STEP_BRIDGE_MS, continuedMagazineEntryTargets, timelineBridgeDuration } from './stage-timeline.js';

type FitFilter = (entry: BuilderRegistryEntry, key: string) => boolean;
type CapturedVariantState = Map<string, CapturedVariantPart>;
interface FitSamplesResult { pts: number[]; box: THREE.Box3 }
interface CameraPose { pos: THREE.Vector3; target: THREE.Vector3 }
interface SceneSnapshot {
  seq: typeof SEQUENCE_STATE.SEQ;
  registry: typeof MODEL_STATE.registry;
  registryRevision: number;
  matrix: typeof MATRIX_STATE.MAT;
  build: ReturnType<typeof activeBuild>;
  seqRev: number;
  placed: number;
}
interface PreviewFrameCacheEntry extends CameraPose, SceneSnapshot {
  step: number;
  vi: number;
  aspect: number;
  fov: number;
  cover: boolean
}
interface RunFitCacheEntry extends FitSamplesResult, SceneSnapshot {
  frame: THREE.Matrix4 | null;
  members: string;
  memberBuilds: ReadonlyArray<unknown>
}
interface CameraRelativeAnchor { x: number; y: number; depth: number }
interface TransitionRow {
  key: string;
  meshes: THREE.Mesh[];
  from: CapturedVariantPart | undefined;
  to: CapturedVariantPart | undefined
}
interface UnionFrameMeasurement {
  pose: CameraPose;
  distFrom: number;
  distTo: number;
  distUnion: number;
  ratio: number
}
export interface ConsumerPreviewTransition {
  vi: number;
  fromStep: number;
  toStep: number;
  dur: number;
  camFrom: CameraPose;
  camTo: CameraPose;
  qFrom: THREE.Quaternion;
  qTo: THREE.Quaternion;
  fromState: CapturedVariantState;
  toStartState: CapturedVariantState;
  slideD: number;
  crossSlide: boolean;
  pivotW: THREE.Vector3;
  Rw: THREE.Quaternion;
  cellBasePosition: THREE.Vector3;
  sharedCenterFrom: THREE.Vector3 | null;
  sharedCenterTo: THREE.Vector3 | null;
  pivotFramingDiffers: boolean;
  pivotSettle?: number | undefined;
  union?: UnionFrameMeasurement | null;
  unionActive?: boolean;
  inPlaceEntry?: ReadonlySet<string>;
  _consumerRows?: TransitionRow[];
  _consumerRowsRegistry?: typeof MODEL_STATE.registry;
  _consumerRowsRegistryRevision?: number;
  _consumerRowsFrom?: CapturedVariantState;
  _consumerRowsTo?: CapturedVariantState;
  _consumerRowsFromSize?: number;
  _consumerRowsToSize?: number;
}
interface ActiveConsumerPreviewTransition extends ConsumerPreviewTransition {
  t0: number;
  mode: 'fwd' | 'back';
  commit: () => void
}
interface HoldPreviewTransition {
  t0: number;
  dur: number;
  mode: 'hold';
  commit: () => void;
  fromStep?: number;
  toStep?: number
}
export type PreviewTransition = ActiveConsumerPreviewTransition | HoldPreviewTransition;
export interface CameraTween {
  fromP: THREE.Vector3;
  toP: THREE.Vector3;
  fromT: THREE.Vector3;
  toT: THREE.Vector3;
  t0: number;
  dur: number;
  then: () => void
}

const previewFrameCache = new Map<string, PreviewFrameCacheEntry>();
const runFitCache = new Map<string, RunFitCacheEntry>();
const RUN_FIT_CACHE_LIMIT = 6;
const PIVOT_TRACKS_CELL_FRAME = false;
const PIVOT_COINCIDENT_WORLD_HOLD = true;
const PIVOT_COINCIDENT_MM = 1;
export const CAMERA_UNION_TRANSITION = false, CAMERA_UNION_GROWTH = 1.42;
const CAMERA_UNION_FLAT = 0.02, UNION_APEX = 0.5;
const _cFc = new THREE.Vector3();
const _cellFrame = new THREE.Matrix4();
const _cellMesh = new THREE.Matrix4();
const _unionBasePos = new THREE.Vector3();
const _unionBaseTarget = new THREE.Vector3();
const _unionBasePose: CameraPose = { pos: _unionBasePos, target: _unionBaseTarget };
const _consumerTransitionRight = new THREE.Vector3();
const _consumerTransitionLocalRight = new THREE.Vector3();
const _consumerTransitionParentQ = new THREE.Quaternion();

const memberIds = () => slots().map(s => s.id).join('+');
const memberBuilds = (): unknown[] => slots().map(s => s.BUILD);
const sameMemberBuilds = (was: ReadonlyArray<unknown>) => {
  const now = memberBuilds();
  return was.length === now.length && now.every((b, i) => b === was[i]);
};
const currentFov = () => ST.cameraP?.fov || 35;
const cellGroupOf = (vi: number) => MODEL_STATE.cells[vi]?.group;
const sceneSnapshot = (): SceneSnapshot => ({ seq: SEQUENCE_STATE.SEQ, registry: MODEL_STATE.registry, registryRevision: narrationDuplicateRegistryRevision(), matrix: MATRIX_STATE.MAT, build: activeBuild(), seqRev: SEQUENCE_STATE.seqRev || 0, placed: memberRevision() });
const sameSceneSnapshot = (hit: Partial<SceneSnapshot>) =>
  hit.seq === SEQUENCE_STATE.SEQ && hit.registryRevision === narrationDuplicateRegistryRevision() && (!('registry' in hit) || hit.registry === MODEL_STATE.registry)
  && (!('matrix' in hit) || hit.matrix === MATRIX_STATE.MAT) && hit.build === activeBuild() && hit.seqRev === (SEQUENCE_STATE.seqRev || 0) && hit.placed === memberRevision();
function lruSet<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest == null) break;
    map.delete(oldest);
  }
}
const restoreLiveState = () => {
  applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
  ST.spreadRoot.updateMatrixWorld(true);
};
const applyCameraPose = (pose: CameraPose) => {
  ST.camera.up.set(0, 1, 0);
  ST.controls.target.copy(pose.target);
  ST.camera.position.copy(pose.pos);
  ST.controls.update();
};
const pauseAndRequestFrame = () => {
  setPlayer('playing', false);
  ST.hooks?.requestFrame?.();
};
const runFitFrame = (frame: THREE.Object3D | null | undefined) => frame ? (frame.updateWorldMatrix(true, false), frame.matrixWorld.clone()) : null;
const consumerTransitionMeshes = (entry: BuilderRegistryEntry, key: string, vi: number) => cellMeshes(entry, vi).filter(mesh => !!mesh.parent && meshInBuild(key, mesh) && !partnerMesh(mesh));

function carrySamples(hit: RunFitCacheEntry, frame: THREE.Object3D | null | undefined): FitSamplesResult {
  const now = runFitFrame(frame);
  if (!now || !hit.frame || now.equals(hit.frame)) return { pts: hit.pts, box: hit.box };
  const delta = now.clone().multiply(hit.frame.clone().invert());
  const pts = hit.pts.slice();
  const v = new THREE.Vector3();
  for (let i = 0; i + 2 < pts.length; i += 3) {
    v.set(at(pts, i), at(pts, i + 1), at(pts, i + 2)).applyMatrix4(delta);
    pts[i] = v.x;
    pts[i + 1] = v.y;
    pts[i + 2] = v.z;
  }
  const box = new THREE.Box3();
  if (pts.length) box.setFromArray(pts);
  hit.pts = pts;
  hit.box = box;
  hit.frame = now;
  return { pts, box };
}
export function forgetFits(): void {
  runFitCache.clear();
  previewFrameCache.clear();
  ST._ndCache = { key: null, d: 1 };
}
export function cachedRunFitSamples(key: string, compute: () => FitSamplesResult, frame?: THREE.Object3D | null): FitSamplesResult {
  const hit = runFitCache.get(key);
  if (hit) {
    if (sameSceneSnapshot(hit) && hit.members === memberIds() && sameMemberBuilds(hit.memberBuilds)) {
      lruSet(runFitCache, key, hit, RUN_FIT_CACHE_LIMIT);
      return carrySamples(hit, frame);
    }
    runFitCache.delete(key);
  }
  const result = compute();
  lruSet(runFitCache, key, { pts: result.pts, box: result.box, ...sceneSnapshot(), frame: runFitFrame(frame), members: memberIds(), memberBuilds: memberBuilds() }, RUN_FIT_CACHE_LIMIT);
  return result;
}
function captureConsumerTransitionState(vi: number, visibleOnly = false): CapturedVariantState {
  const state: CapturedVariantState = new Map();
  MODEL_STATE.registry.forEach((entry, key) => {
    if (!inVar(entry, vi)) return;
    const meshes = consumerTransitionMeshes(entry, key, vi);
    const vis = meshes.some(m => m.visible);
    if (meshes.length && (!visibleOnly || vis)) state.set(key, { vis, pos: meshes.map(m => m.position.clone()) });
  });
  return state;
}

export function layout() {
  const n = MODEL_STATE.cells.length, spread = PANELS_STATE.spread;
  for (let i = 0; i < n; i++) {
    const c = MODEL_STATE.cells[i];
    if (c?.group) c.group.position.x = (i - (n - 1) / 2) * spread;
  }
  if (typeof invalidate === 'function') invalidate();
}
export function fitAll(options: FitToOptions = {}) {
  fitTo(fitSamples(), homeIso(), 1, { cover: HOME_FIT_COVER, normalized: false, revolve: CONFIGURE_FRAMES_THE_TURN && !!SURFACES_STATE.configOn, ...options });
}

function slotMeshInBuild(slot: MemberSlot, key: string, mesh: THREE.Mesh): boolean {
  const build = slot.BUILD;
  if (!build) return true;
  if (build.exclude) return !build.exclude.has(key);
  if (build.keep) return build.keep.has(key);
  const cell = mesh.userData?.cellVi;
  return cell == null || !build.variants?.size || build.variants.has(cell);
}
const slotVariant = (slot: MemberSlot): number | null =>
  (slot.BUILD?.variants && [...slot.BUILD.variants].find(Number.isInteger)) ?? slot.variants.find(v => v && Number.isInteger(v.vi))?.vi ?? null;
const frames = (mesh: THREE.Mesh): boolean => mesh.visible && !!mesh.geometry && !mesh.userData.noFrame && (!ST.camera || mesh.layers.test(ST.camera.layers));

function collectSamples(pts: number[], box: THREE.Box3, tb: THREE.Box3, filterFn?: FitFilter, asIs = false) {
  const vi = playbackVariant(), working = !asIs && !SURFACES_STATE.configOn;
  for (const slot of SURFACES_STATE.configOn && !asIs ? onStage(slots) : slots()) {
    const playing = slot.registry === MODEL_STATE.registry, vIdx = playing ? vi : slotVariant(slot);
    if (!playing && working && !framesStage(slot)) continue;
    slot.registry.forEach((e, k) => {
      for (const m of vIdx == null ? e.meshes : cellMeshes(e, vIdx)) {
        if (!frames(m) || !(playing ? meshInBuild(k, m) : slotMeshInBuild(slot, k, m)) || (filterFn && !filterFn(e, k)) || (playing && working && !framesMesh(m))) continue;
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        const bb = must(m.geometry.boundingBox, 'mesh bounding box');
        tb.copy(bb).applyMatrix4(m.matrixWorld);
        box.union(tb);
        for (let ci = 0; ci < 8; ci++) {
          _cFc.set(ci & 1 ? bb.max.x : bb.min.x, ci & 2 ? bb.max.y : bb.min.y, ci & 4 ? bb.max.z : bb.min.z).applyMatrix4(m.matrixWorld);
          pts.push(_cFc.x, _cFc.y, _cFc.z);
        }
      }
    });
  }
}
export function fitSamples(filterFn?: FitFilter, options: { asIs?: boolean } = {}): FitSamplesResult {
  const pts: number[] = [];
  const box = new THREE.Box3();
  const tb = new THREE.Box3();
  const ready = !options.asIs && SEQUENCE_STATE.SEQ?.steps?.[CURSOR_STATE.cur];
  ST.fitPass = true;
  for (const tt of ready ? (SURFACES_STATE.configOn ? [CURSOR_STATE.t] : [0, 1]) : [null]) {
    if (tt != null) applyConsumerState(CURSOR_STATE.cur, tt);
    ST.spreadRoot.updateWorldMatrix(true, true);
    collectSamples(pts, box, tb, filterFn, options.asIs);
  }
  ST.fitPass = false;
  if (ready && !SURFACES_STATE.configOn) restoreLiveState();
  return { pts, box };
}
export function authoredFitSamples(stepIdx: number, filterFn?: FitFilter, options: { restore?: boolean } = {}): FitSamplesResult {
  const pts: number[] = [];
  const box = new THREE.Box3();
  const tb = new THREE.Box3();
  if (!SEQUENCE_STATE.SEQ?.steps?.[stepIdx]) return { pts, box };
  const restoreFitPass = ST.fitPass;
  ST.fitPass = true;
  try {
    for (const t of [0, 1]) {
      applyConsumerState(stepIdx, t);
      ST.spreadRoot.updateMatrixWorld(true);
      collectSamples(pts, box, tb, filterFn);
    }
  }
  finally {
    ST.fitPass = restoreFitPass;
    if (options.restore !== false) restoreLiveState();
  }
  return { pts, box };
}

function normalizedDist(vi: number) {
  const key = vi + '|' + SEQUENCE_STATE.seqRev + '|' + narrationDuplicateRegistryRevision() + '|' + memberRevision() + '|' + fitAspect().toFixed(4) + '|' + currentFov();
  if (ST._ndCache.key === key) return ST._ndCache.d;
  const cell = cellGroupOf(vi);
  if (!cell) return 1;
  const qLive = cell.quaternion.clone();
  let dmax = 1;
  for (const i of affectingSteps(vi)) {
    cell.quaternion.copy(cellQuatAt(i, vi));
    const pts = focusFitSamples(i, vi).pts;
    if (pts.length) {
      const R = rectFit(pts, ISO, FIT_M);
      if (R.dist > dmax) dmax = R.dist;
    }
  }
  cell.quaternion.copy(qLive);
  restoreLiveState();
  ST._ndCache = { key, d: dmax };
  return dmax;
}

export function fitTo(src: FitSource, dir: THREE.Vector3, margin?: number, options: FitToOptions = {}) {
  const raw = srcPts(src);
  if (!raw.length) return;
  const pts = options.revolve ? revolvedSamples(raw) : raw, nv = options.normalized === false ? null : normVi();
  const R = rectFit(pts, dir, margin || FIT_M, fitCover(options));
  const dist = nv != null ? Math.max(R.dist, normalizedDist(nv)) / effZoom(CURSOR_STATE.cur, nv) : R.dist;
  applyCameraPose({ target: R.target, pos: R.target.clone().addScaledVector(R.f, dist) });
}
export function motionFramingOf(src: FitSource, dir: THREE.Vector3, margin?: number, zStep = CURSOR_STATE.cur, zVi = normVi()) {
  const pts = srcPts(src);
  if (!pts.length) return { target: new THREE.Vector3(), pos: dir.clone(), R: null, zoom: 1 };
  const R = rectFit(pts, dir, margin || FIT_M), zoom = zVi == null ? 1 : effZoom(zStep, zVi);
  const dist = (zVi != null && orthographicAt(zStep, zVi) ? R.flat : R.dist) / zoom;
  return { target: R.target, pos: R.target.clone().addScaledVector(R.f, dist), R, zoom };
}
export function stepFraming(stepIdx: number, vi: number, margin?: number) {
  const step = SEQUENCE_STATE.SEQ?.steps[stepIdx];
  return motionFramingOf(focusFitSamples(stepIdx, vi), ISO, margin ?? (step && stepHasResolvedFaceHighlights(step, activeBuild()) ? STATIC_FACE_FIT_M : undefined), stepIdx, vi);
}

const previewFrameKey = (step: number, vi: number, cover: boolean) => step + '|' + vi + (cover ? '|cover' : '');
function rememberPreviewDefaultFrame(step: number, vi: number | null, frame: CameraPose | null | undefined) {
  if (!Number.isInteger(step) || vi == null || !frame?.pos || !frame.target) return;
  const cover = !!ST.coverRender;
  const snap = sceneSnapshot();
  const aspect = fitAspect();
  const fov = currentFov();
  lruSet(previewFrameCache, previewFrameKey(step, vi, cover), { step, vi, ...snap, aspect, fov, cover, pos: frame.pos.clone(), target: frame.target.clone() }, 256);
  if (!cover) ST._previewDefaultFrame = { step, vi, seq: snap.seq, build: snap.build, seqRev: snap.seqRev, registryRevision: snap.registryRevision, placed: snap.placed, aspect, fov, pos: frame.pos.clone(), target: frame.target.clone() };
}
function previewDefaultFrame(step: number, vi: number | null): CameraPose | null {
  if (vi == null) return null;
  const cover = !!ST.coverRender, key = previewFrameKey(step, vi, cover);
  const frame = previewFrameCache.get(key) || (cover ? null : ST._previewDefaultFrame);
  if (!frame || frame.step !== step || frame.vi !== vi || !sameSceneSnapshot(frame)) {
    previewFrameCache.delete(key);
    return null;
  }
  if (Math.abs(frame.aspect - fitAspect()) > 1e-6 || frame.fov !== currentFov()) return null;
  if (previewFrameCache.has(key)) lruSet(previewFrameCache, key, frame as PreviewFrameCacheEntry, 256);
  return { pos: frame.pos.clone(), target: frame.target.clone() };
}

export function fitStagePreview(vi: number | null) {
  if (vi == null || !SEQUENCE_STATE.SEQ?.steps?.[CURSOR_STATE.cur]) return false;
  useCam(orthographicAt(CURSOR_STATE.cur, vi) ? ST.cameraO : ST.cameraP);
  const captureAspect = explicitFitAspect();
  if (captureAspect != null) {
    ST.cameraP.clearViewOffset();
    ST.cameraP.aspect = captureAspect;
    applyReferenceFov(ST.cameraP, captureAspect);
    ST.cameraP.updateProjectionMatrix();
  }
  else {
    ST.camera?.clearViewOffset?.();
    refreshViewComposition();
    applyViewComposition(ST.camera);
  }
  applyVariantOrient(vi);
  const cached = previewDefaultFrame(CURSOR_STATE.cur, vi);
  const framing = cached ?? stepFraming(CURSOR_STATE.cur, vi);
  if (cached || ('R' in framing && framing.R)) applyCameraPose(framing);
  if (ST.camera instanceof THREE.OrthographicCamera) matchOrthographic(ST.camera);
  if (cached) {
    invalidate();
    return true;
  }
  rememberPreviewDefaultFrame(CURSOR_STATE.cur, vi, { pos: ST.camera.position, target: ST.controls.target });
  return true;
}

export function cellQuatAt(stepIdx: number, vi: number) {
  const q = effectiveViewAt(stepIdx, vi);
  const oR = q && !Array.isArray(q) && Array.isArray(q.r) ? new THREE.Quaternion().fromArray(q.r) : Array.isArray(q) && q.length === 4 ? new THREE.Quaternion().fromArray(q) : new THREE.Quaternion();
  const pq = ST.pivot.quaternion, cq = pq.clone().invert().multiply(oR).multiply(pq);
  if (q && !Array.isArray(q) && Array.isArray(q.r) && q.f) cq.multiply(FLIPY);
  return cq;
}
export function inFocus(k: string, si?: number) {
  const fx = resolvedFocusSet(SEQUENCE_STATE.SEQ, si == null ? CURSOR_STATE.cur : si, SEQUENCE_STATE.seqRev, !!ST.coverRender, MODEL_STATE.smartObjectDescriptors);
  return !fx.size || fx.has(k) || groupsOf(k).some(g => fx.has(g));
}
function framingDiffersAt(fromStep: number, toStep: number, camFrom: CameraPose, camTo: CameraPose) {
  const tol = Math.max(1, 0.005 * camFrom.pos.distanceTo(camFrom.target));
  if (camFrom.pos.distanceTo(camTo.pos) > tol || camFrom.target.distanceTo(camTo.target) > tol) return true;
  if (!Number.isInteger(fromStep) || !Number.isInteger(toStep) || fromStep === toStep) return false;
  const cover = !!ST.coverRender;
  const from = resolvedFocusSet(SEQUENCE_STATE.SEQ, fromStep, SEQUENCE_STATE.seqRev, cover, MODEL_STATE.smartObjectDescriptors);
  const to = resolvedFocusSet(SEQUENCE_STATE.SEQ, toStep, SEQUENCE_STATE.seqRev, cover, MODEL_STATE.smartObjectDescriptors);
  return from.size !== to.size || [...from].some(k => !to.has(k));
}
export function focusFitSamples(stepIdx: number, vi: number): FitSamplesResult {
  try {
    return cachedRunFitSamples('consumer|' + stepIdx + '|' + vi + (ST.coverRender ? '|cover' : ''), () => authoredFitSamples(stepIdx, (e, k) => inVar(e, vi) && inFocus(k, stepIdx), { restore: false }), cellGroupOf(vi));
  }
  finally { restoreLiveState(); }
}

function orientDelta(cell: THREE.Object3D, qFrom: THREE.Quaternion, qTo: THREE.Quaternion) {
  const pwq = cell.parent ? cell.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
  const Rw = pwq.clone().multiply(qFrom).multiply(qTo.clone().invert()).multiply(pwq.clone().invert());
  if (Rw.w < 0) {
    Rw.x *= -1;
    Rw.y *= -1;
    Rw.z *= -1;
    Rw.w *= -1;
  }
  return { pivotW: cell.getWorldPosition(new THREE.Vector3()), Rw };
}
export function pivotTracksCellFrame() {
  try { if ((globalThis as { MONOLITH_PIVOT_WORLD_AXIS?: unknown }).MONOLITH_PIVOT_WORLD_AXIS) return false; } catch (_) {}
  return PIVOT_TRACKS_CELL_FRAME;
}
const pivotBoxSpace = (cell: THREE.Object3D | null | undefined) => pivotTracksCellFrame() && cell ? _cellFrame.copy(cell.matrixWorld).invert() : null;
function unionPivotMesh(box: THREE.Box3, scratch: THREE.Box3, mesh: THREE.Mesh, toCell: THREE.Matrix4 | null, secondBox?: THREE.Box3) {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const bounds = mesh.geometry.boundingBox;
  if (!bounds) return;
  scratch.copy(bounds).applyMatrix4(toCell ? _cellMesh.multiplyMatrices(toCell, mesh.matrixWorld) : mesh.matrixWorld);
  box.union(scratch);
  if (secondBox) secondBox.union(scratch);
}
const pivotBoxCenter = (box: THREE.Box3, cell: THREE.Object3D | null | undefined, toCell: THREE.Matrix4 | null) =>
  box.isEmpty() ? null : (toCell && cell ? box.getCenter(new THREE.Vector3()).applyMatrix4(cell.matrixWorld) : box.getCenter(new THREE.Vector3()));

function sharedTransitionBoundsCenter(vi: number, fromState: CapturedVariantState, toStartState: CapturedVariantState, pivotStep: number) {
  const box = new THREE.Box3();
  const meshBox = new THREE.Box3();
  const cell = cellGroupOf(vi);
  const toCell = pivotBoxSpace(cell);
  fromState.forEach((from, key) => {
    if (!(from.vis && toStartState.get(key)?.vis) || !inFocus(key, pivotStep)) return;
    const entry = MODEL_STATE.registry.get(key);
    if (!entry) return;
    for (const mesh of cellMeshes(entry, vi)) if (mesh.geometry && !mesh.userData.noFrame) unionPivotMesh(box, meshBox, mesh, toCell);
  });
  return pivotBoxCenter(box, cell, toCell);
}
function captureSharedOrientationCenters(cell: THREE.Object3D, vi: number, qFrom: THREE.Quaternion, qTo: THREE.Quaternion, fromState: CapturedVariantState, toStartState: CapturedVariantState, fromPivotStep: number, toPivotStep: number) {
  const basePosition = cell.position.clone(), baseQuaternion = cell.quaternion.clone();
  const saved: { mesh: THREE.Mesh; toPos: THREE.Vector3 | undefined; position: THREE.Vector3; visible: boolean }[] = [];
  fromState.forEach((from, key) => {
    const to = toStartState.get(key);
    if (!(from.vis && to?.vis)) return;
    const entry = MODEL_STATE.registry.get(key);
    if (!entry) return;
    cellMeshes(entry, vi).forEach((mesh, i) => {
      saved.push({ mesh, toPos: to.pos[i], position: mesh.position.clone(), visible: mesh.visible });
      if (from.pos[i]) mesh.position.copy(from.pos[i]);
      mesh.visible = true;
    });
  });
  cell.position.copy(basePosition);
  cell.quaternion.copy(qFrom);
  ST.spreadRoot.updateMatrixWorld(true);
  const fromCenter = sharedTransitionBoundsCenter(vi, fromState, toStartState, fromPivotStep);
  saved.forEach(item => { if (item.toPos) item.mesh.position.copy(item.toPos); });
  cell.quaternion.copy(qTo);
  ST.spreadRoot.updateMatrixWorld(true);
  const toCenter = sharedTransitionBoundsCenter(vi, fromState, toStartState, toPivotStep) || (toPivotStep !== fromPivotStep ? sharedTransitionBoundsCenter(vi, fromState, toStartState, fromPivotStep) : null);
  saved.forEach(item => {
    item.mesh.position.copy(item.position);
    item.mesh.visible = item.visible;
  });
  cell.position.copy(basePosition);
  cell.quaternion.copy(baseQuaternion);
  ST.spreadRoot.updateMatrixWorld(true);
  return { basePosition, fromCenter, toCenter };
}
function pinSharedTransitionCenter(T: ConsumerPreviewTransition, cell: THREE.Object3D, desiredCenter: THREE.Vector3) {
  if (!T.sharedCenterFrom || !T.sharedCenterTo || !T.cellBasePosition) return;
  cell.updateMatrixWorld(true);
  const split = !!T.pivotFramingDiffers;
  const fromBox = new THREE.Box3();
  const toBox = new THREE.Box3();
  const meshBox = new THREE.Box3();
  const toCell = pivotBoxSpace(cell);
  for (const row of consumerTransitionRows(T)) {
    if (!(row.from?.vis && row.to?.vis)) continue;
    const inFrom = inFocus(row.key, T.fromStep);
    const inTo = split ? inFocus(row.key, T.toStep) : inFrom;
    if (!inFrom && !inTo) continue;
    for (const mesh of row.meshes) if (mesh.geometry && !mesh.userData.noFrame) unionPivotMesh(inFrom ? fromBox : toBox, meshBox, mesh, toCell, inFrom && inTo ? toBox : undefined);
  }
  const liveFrom = pivotBoxCenter(fromBox, cell, toCell);
  const liveTo = split ? pivotBoxCenter(toBox, cell, toCell) : null;
  const actual = split ? (liveFrom && liveTo ? liveFrom.lerp(liveTo, clamp(T.pivotSettle || 0, 0, 1)) : (liveFrom || liveTo)) : liveFrom;
  if (!actual) return;
  cell.position.add(cell.parent ? cell.parent.worldToLocal(desiredCenter.clone()).sub(cell.parent.worldToLocal(actual.clone())) : desiredCenter.clone().sub(actual));
  cell.updateMatrixWorld(true);
}

function cameraBasis(pose: CameraPose) {
  const forward = pose.target.clone().sub(pose.pos);
  if (forward.lengthSq() < 1e-12) return null;
  forward.normalize();
  let right = forward.clone().cross(new THREE.Vector3(0, 1, 0));
  if (right.lengthSq() < 1e-12) right = forward.clone().cross(new THREE.Vector3(0, 0, 1));
  if (right.lengthSq() < 1e-12) return null;
  right.normalize();
  return { forward, right, up: right.clone().cross(forward).normalize() };
}
function cameraRelativeCenter(center: THREE.Vector3 | null, pose: CameraPose): CameraRelativeAnchor | null {
  if (!center || !pose?.pos || !pose.target) return null;
  const basis = cameraBasis(pose);
  if (!basis) return null;
  const delta = center.clone().sub(pose.pos), depth = delta.dot(basis.forward);
  return Math.abs(depth) < 1e-9 ? null : { x: delta.dot(basis.right) / depth, y: delta.dot(basis.up) / depth, depth };
}
function sharedTransitionDesiredCenter(T: ConsumerPreviewTransition, settle: number, pose: CameraPose) {
  const fromCenter = must(T.sharedCenterFrom, 'shared center from');
  const toCenter = must(T.sharedCenterTo, 'shared center to');
  let holdCoincident = PIVOT_COINCIDENT_WORLD_HOLD;
  try {
    if ((globalThis as { MONOLITH_PIVOT_DESCRIBE_COINCIDENT?: unknown }).MONOLITH_PIVOT_DESCRIBE_COINCIDENT) holdCoincident = false;
  } catch (_) {}
  if (holdCoincident && fromCenter.distanceTo(toCenter) <= PIVOT_COINCIDENT_MM) return fromCenter.clone();
  const from = cameraRelativeCenter(fromCenter, T.camFrom);
  const to = cameraRelativeCenter(toCenter, T.camTo);
  const basis = from && to ? cameraBasis(pose) : null;
  if (!from || !to) return fromCenter.clone().lerp(toCenter, settle);
  if (!basis) return pose.pos.clone();
  const depth = THREE.MathUtils.lerp(from.depth, to.depth, settle);
  return pose.pos.clone().addScaledVector(basis.forward, depth)
    .addScaledVector(basis.right, THREE.MathUtils.lerp(from.x, to.x, settle) * depth)
    .addScaledVector(basis.up, THREE.MathUtils.lerp(from.y, to.y, settle) * depth);
}

function readUnionSwitch(mode: 'ON' | 'OFF'): boolean {
  const lower = mode.toLowerCase();
  try { if ((globalThis as Record<string, unknown>)['MONOLITH_CAMERA_UNION_' + mode]) return true; } catch (_) {}
  try {
    if (new RegExp('(^|[?&])cameraunion=' + lower + '(&|$)', 'i').test(String(location.search || ''))) return true;
  } catch (_) {}
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem('monolith.cameraUnion') === lower) return true;
  } catch (_) {}
  return false;
}
export const cameraUnionTransitionOn = () => readUnionSwitch('ON') || (CAMERA_UNION_TRANSITION && !readUnionSwitch('OFF'));
export const unionTransitionTriggers = (distFrom: number, distTo: number, distUnion: number) => {
  const w = Math.max(distFrom, distTo);
  return w > 0 && distUnion > 0 && distUnion >= w * CAMERA_UNION_GROWTH;
};
export const unionBlendWeight = (progress: number) => {
  const s = Math.sin(Math.PI * clamp(progress, 0, 1));
  return s * s;
};

function unionTransitionFrame(T: ConsumerPreviewTransition, cell: THREE.Object3D): UnionFrameMeasurement | null {
  const { vi, fromStep, toStep } = T;
  const distFrom = T.camFrom.pos.distanceTo(T.camFrom.target);
  const distTo = T.camTo.pos.distanceTo(T.camTo.target);
  const wider = Math.max(distFrom, distTo);
  if (!(wider > 0) || (T.camFrom.target.distanceTo(T.camTo.target) <= CAMERA_UNION_FLAT * wider && Math.abs(distFrom - distTo) <= CAMERA_UNION_FLAT * wider)) return null;
  const camPos = ST.camera.position.clone();
  const camTarget = ST.controls.target.clone();
  const cellPos = cell.position.clone();
  const cellQuat = cell.quaternion.clone();
  const settle = T.pivotSettle;
  let apexPos: THREE.Vector3, apexQuat: THREE.Quaternion;
  try {
    renderTransition(T, UNION_APEX);
    cell.updateMatrixWorld(true);
    apexPos = cell.position.clone();
    apexQuat = cell.quaternion.clone();
  }
  finally {
    T.pivotSettle = settle;
    cell.position.copy(cellPos);
    cell.quaternion.copy(cellQuat);
    ST.camera.position.copy(camPos);
    ST.controls.target.copy(camTarget);
    ST.camera.up.set(0, 1, 0);
    ST.camera.lookAt(ST.controls.target);
    ST.camera.updateMatrixWorld();
    restoreLiveState();
  }
  const union: FitSamplesResult = { pts: [], box: new THREE.Box3() };
  try {
    cell.position.copy(apexPos);
    cell.quaternion.copy(apexQuat);
    for (const step of [fromStep, toStep]) {
      const part = authoredFitSamples(step, (e, k) => inVar(e, vi) && inFocus(k, step), { restore: false });
      for (let i = 0; i < part.pts.length; i++) union.pts.push(at(part.pts, i));
      if (!part.box.isEmpty()) union.box.union(part.box);
    }
  } finally {
    cell.position.copy(cellPos);
    cell.quaternion.copy(cellQuat);
    restoreLiveState();
  }
  if (!union.pts.length) return null;
  const framing = motionFramingOf(union, ISO, undefined, toStep, null);
  const distUnion = framing.pos.distanceTo(framing.target);
  return { pose: { pos: framing.pos, target: framing.target }, distFrom, distTo, distUnion, ratio: distUnion / wider };
}
function attachUnionTransition(T: ConsumerPreviewTransition) {
  T.union = null;
  T.unionActive = false;
  const cell = cellGroupOf(T.vi);
  if (SURFACES_STATE.configOn || !cameraUnionTransitionOn() || !T.pivotFramingDiffers || T.crossSlide || !cell) return T;
  const saved: { mesh: THREE.Mesh; position: THREE.Vector3; quaternion: THREE.Quaternion; scale: THREE.Vector3; visible: boolean; spun: boolean | undefined }[] = [];
  MODEL_STATE.registry.forEach(entry => cellMeshes(entry, T.vi).forEach(mesh => saved.push({ mesh, position: mesh.position.clone(), quaternion: mesh.quaternion.clone(), scale: mesh.scale.clone(), visible: mesh.visible, spun: mesh.userData.spun })));
  try {
    T.union = unionTransitionFrame(T, cell);
    T.unionActive = !!T.union && unionTransitionTriggers(T.union.distFrom, T.union.distTo, T.union.distUnion);
  } finally {
    saved.forEach(i => {
      i.mesh.position.copy(i.position);
      i.mesh.quaternion.copy(i.quaternion);
      i.mesh.scale.copy(i.scale);
      i.mesh.visible = i.visible;
      i.mesh.userData.spun = i.spun;
    });
    ST.spreadRoot.updateMatrixWorld(true);
  }
  return T;
}

function captureTransition(fromStep: number, toStep: number, rewind: boolean): ConsumerPreviewTransition | null {
  const vi = playbackVariant();
  const cell = vi == null ? null : cellGroupOf(vi);
  const sequence = SEQUENCE_STATE.SEQ;
  if (vi == null || !cell || !sequence) return null;
  ST.camera.updateMatrixWorld();
  const curCam: CameraPose = { pos: ST.camera.position.clone(), target: ST.controls.target.clone() };
  const curQ = cell.quaternion.clone();
  const curState = captureConsumerTransitionState(vi, true);
  const otherStep = rewind ? fromStep : toStep;
  const otherQ = cellQuatAt(otherStep, vi);
  const qFrom = rewind ? otherQ : curQ;
  const qTo = rewind ? curQ : otherQ;
  const delta = orientDelta(cell, qFrom, qTo);
  cell.quaternion.copy(otherQ);
  const authored = focusFitSamples(otherStep, vi);
  const otherCam = stepFraming(otherStep, vi);
  const R = Math.max(authored.box.getSize(new THREE.Vector3()).length() / 2, 1);
  applyConsumerState(otherStep, rewind ? 1 : 0);
  ST.spreadRoot.updateMatrixWorld(true);
  const otherState = captureConsumerTransitionState(vi, true);
  cell.quaternion.copy(curQ);
  restoreLiveState();
  const camFrom = rewind ? otherCam : curCam;
  const camTo = rewind ? curCam : otherCam;
  const fromState = rewind ? otherState : curState;
  const toStartState = rewind ? curState : otherState;
  const sharedCenters = captureSharedOrientationCenters(cell, vi, qFrom, qTo, fromState, toStartState, fromStep, toStep);
  let overlap = false;
  fromState.forEach((f, k) => { if (f.vis && toStartState.get(k)?.vis) overlap = true; });
  const dur = Math.max(1, timelineBridgeDuration(sequence, toStep));
  const canvas = must(ST.canvas, 'canvas');
  const slideD = R * 3 * Math.max(2.5, canvas.clientWidth / Math.max(1, canvas.clientHeight));
  const steps = sequence.steps;
  return attachUnionTransition({
    vi, fromStep, toStep, dur, camFrom, camTo, qFrom, qTo, fromState, toStartState, slideD,
    inPlaceEntry: continuedMagazineEntryTargets(sequence, toStep, idx => !!steps?.[idx] && stepAffectsVariant(steps[idx], vi)),
    crossSlide: !overlap, pivotW: delta.pivotW, Rw: delta.Rw, cellBasePosition: sharedCenters.basePosition,
    sharedCenterFrom: sharedCenters.fromCenter, sharedCenterTo: sharedCenters.toCenter, pivotFramingDiffers: framingDiffersAt(fromStep, toStep, camFrom, camTo)
  });
}

export const captureTransitionParams = (toStep: number): ConsumerPreviewTransition | null => captureTransition(CURSOR_STATE.cur, toStep, false);
export function captureRewind(previousStep?: number | null): ConsumerPreviewTransition | null {
  const vi = playbackVariant();
  if (vi == null) return null;
  const prev = previousStep ?? nextAffecting(vi, -1);
  return prev == null ? null : captureTransition(prev, CURSOR_STATE.cur, true);
}
export function runTransition(P: ConsumerPreviewTransition | null, mode: 'fwd' | 'back' | 'hold', commit: () => void) {
  if (!P) {
    commit?.();
    return;
  }
  setPlayer('pvTrans', Object.assign({}, P, { t0: performance.now(), mode, commit }));
  pauseAndRequestFrame();
}
export function returnToDefaultThen(then: () => void) {
  const vi = playbackVariant(), sequence = SEQUENCE_STATE.SEQ;
  if (vi == null || !PLAYER_STATE.animOn || !sequence) {
    then();
    return;
  }
  let def = previewDefaultFrame(CURSOR_STATE.cur, vi);
  if (!def) {
    const framing = stepFraming(CURSOR_STATE.cur, vi);
    if (!framing.R) {
      then();
      return;
    }
    def = framing;
    rememberPreviewDefaultFrame(CURSOR_STATE.cur, vi, def);
  }
  const curP = ST.camera.position.clone(), curT = ST.controls.target.clone();
  if (curP.distanceTo(def.pos) < 2 && curT.distanceTo(def.target) < 2) {
    then();
    return;
  }
  setPlayer('camTween', { fromP: curP, toP: def.pos.clone(), fromT: curT, toT: def.target.clone(), t0: performance.now(), dur: 300, then });
  pauseAndRequestFrame();
}
export function tickCamTween() {
  const T = PLAYER_STATE.camTween;
  if (!T) return;
  const k = ease(Math.min(1, (performance.now() - T.t0) / T.dur));
  ST.camera.position.lerpVectors(T.fromP, T.toP, k);
  ST.controls.target.lerpVectors(T.fromT, T.toT, k);
  ST.camera.lookAt(ST.controls.target);
  if (k >= 1) {
    const then = T.then;
    setPlayer('camTween', null);
    then();
  }
}
export function startPreviewTransition(toStep: number, then: () => void, wrap: boolean) {
  const vi = playbackVariant(), sequence = SEQUENCE_STATE.SEQ;
  if (vi == null || !sequence) {
    then();
    return;
  }
  let delay = timelineBridgeDuration(sequence, toStep);
  if (wrap) delay = (delay <= 0 ? MIN_INTER_STEP_BRIDGE_MS : delay) * 3;
  if (delay <= 0) {
    then();
    return;
  }
  if (!PLAYER_STATE.animOn) {
    setPlayer('pvTrans', { t0: performance.now(), dur: delay, mode: 'hold', commit: then });
    pauseAndRequestFrame();
    return;
  }
  const P = captureTransitionParams(toStep);
  if (!P) {
    then();
    return;
  }
  if (wrap) P.crossSlide = true;
  P.dur = Math.max(P.dur, delay);
  runTransition(P, 'fwd', then);
}
export function tickPreviewTransition() {
  const T = PLAYER_STATE.pvTrans;
  if (!T || T.mode === 'builder-fwd') return;
  const p = (performance.now() - T.t0) / T.dur;
  const finish = () => {
    const c = T.commit;
    setPlayer('pvTrans', null);
    c();
  };
  if (T.mode === 'hold') {
    if (p >= 1) finish();
    return;
  }
  renderTransition(T, T.mode === 'back' ? 1 - Math.min(1, p) : Math.min(1, p));
  if (p >= 1) finish();
}

function consumerTransitionRows(T: ConsumerPreviewTransition): TransitionRow[] {
  if (T._consumerRows && T._consumerRowsRegistry === MODEL_STATE.registry && T._consumerRowsRegistryRevision === narrationDuplicateRegistryRevision()
    && T._consumerRowsFrom === T.fromState && T._consumerRowsTo === T.toStartState && T._consumerRowsFromSize === T.fromState.size && T._consumerRowsToSize === T.toStartState.size)
    return T._consumerRows;
  const rows: TransitionRow[] = [];
  for (const key of new Set([...T.fromState.keys(), ...T.toStartState.keys()])) {
    const from = T.fromState.get(key);
    const to = T.toStartState.get(key);
    const entry = MODEL_STATE.registry.get(key);
    if ((!from?.vis && !to?.vis) || !entry || !inVar(entry, T.vi)) continue;
    const meshes = consumerTransitionMeshes(entry, key, T.vi);
    if (meshes.length) rows.push({ key, meshes, from, to });
  }
  Object.assign(T, {
_consumerRows: rows, _consumerRowsRegistry: MODEL_STATE.registry, _consumerRowsRegistryRevision: narrationDuplicateRegistryRevision(),
    _consumerRowsFrom: T.fromState, _consumerRowsTo: T.toStartState, _consumerRowsFromSize: T.fromState.size, _consumerRowsToSize: T.toStartState.size
});
  return rows;
}
const slideMeshes = (meshes: THREE.Mesh[], positions: THREE.Vector3[], offset: number, rightIn: (m: THREE.Mesh) => THREE.Vector3) => {
  meshes.forEach((m, i) => {
    m.visible = true;
    m.position.copy(at(positions, i)).addScaledVector(rightIn(m), offset);
    meshOpacity(m, 1);
  });
};

export function renderTransition(T: ConsumerPreviewTransition, fp: number) {
  if (SURFACES_STATE.configOn) {
    applyCanonicalConfigureState();
    return;
  }
  const flatFrom = orthographicAt(T.fromStep, T.vi);
  const flatTo = orthographicAt(T.toStep, T.vi);
  useCam((fp >= 1 ? flatTo : fp <= 0 ? flatFrom : flatFrom && flatTo) ? ST.cameraO : ST.cameraP);
  markSceneForeign();
  restoreGuideBaseline();
  syncStageMembers();
  showStepMembers(fp < 2 / 3 ? T.fromStep : T.toStep);
  const cw = must(MODEL_STATE.cells[T.vi], 'cell ' + T.vi).group;
  const inA = fp < 1 / 3;
  const inC = fp >= 2 / 3;
  const aProg = ease(clamp(fp * 3, 0, 1));
  const turnProg = ease(clamp(fp * 3 - 1, 0, 1));
  const cProg = ease(clamp(fp * 3 - 2, 0, 1));
  const cp = ease(clamp(fp, 0, 1));
  const oneProgressLaw = !T.crossSlide && !!T.pivotFramingDiffers && !!T.sharedCenterFrom && !!T.sharedCenterTo;
  ST.camera.position.lerpVectors(T.camFrom.pos, T.camTo.pos, cp);
  ST.controls.target.lerpVectors(T.camFrom.target, T.camTo.target, cp);
  _unionBasePos.copy(ST.camera.position);
  _unionBaseTarget.copy(ST.controls.target);
  const unionPose = !T.crossSlide && T.unionActive && T.union ? T.union.pose : null;
  if (unionPose) {
    const w = unionBlendWeight(cp);
    if (w > 1e-9) {
      ST.camera.position.lerp(unionPose.pos, w);
      ST.controls.target.lerp(unionPose.target, w);
    }
  }
  ST.camera.up.set(0, 1, 0);
  if (T.cellBasePosition) cw.position.copy(T.cellBasePosition);
  if (T.crossSlide) cw.quaternion.copy(inA ? T.qFrom : T.qTo);
  else cw.quaternion.slerpQuaternions(T.qFrom, T.qTo, oneProgressLaw ? cp * cp : turnProg);
  ST.camera.lookAt(ST.controls.target);
  if (ST.camera instanceof THREE.OrthographicCamera) matchOrthographic(ST.camera);
  ST.camera.updateMatrixWorld();
  const ce = ST.camera.matrixWorld.elements;
  _consumerTransitionRight.set(ce[0], ce[1], ce[2]).normalize();
  const rightIn = (m: THREE.Mesh) => m.parent
    ? _consumerTransitionLocalRight.copy(_consumerTransitionRight).applyQuaternion(m.parent.getWorldQuaternion(_consumerTransitionParentQ).invert())
    : _consumerTransitionLocalRight.copy(_consumerTransitionRight);
  const hide = (ms: THREE.Mesh[]) => ms.forEach(m => { m.visible = false; });
  for (const row of consumerTransitionRows(T)) {
    const ms = row.meshes;
    const f = row.from;
    const s = row.to;
    const fv = f?.vis;
    const sv = s?.vis;
    if (T.crossSlide) {
      if (inA && fv) slideMeshes(ms, f.pos, -T.slideD * aProg, rightIn);
      else if (inC && sv) slideMeshes(ms, s.pos, T.slideD * (1 - cProg), rightIn);
      else hide(ms);
    }
    else if (!sv) { if (fv && inA) slideMeshes(ms, f.pos, -T.slideD * aProg, rightIn); else hide(ms); }
    else if (!fv) {
      if (T.inPlaceEntry?.has(row.key)) ms.forEach((m, i) => {
        m.visible = inC;
        m.position.copy(at(s.pos, i));
        meshOpacity(m, inC ? cProg : 1);
      });
      else if (!inC) hide(ms); else slideMeshes(ms, s.pos, T.slideD * (1 - cProg), rightIn);
    } else ms.forEach((m, i) => {
      m.visible = true;
      m.position.lerpVectors(at(f.pos, i), at(s.pos, i), inC ? cProg : 0);
      meshOpacity(m, 1);
    });
  }
  if (!T.crossSlide && T.sharedCenterFrom && T.sharedCenterTo) {
    const settle = oneProgressLaw ? cp : (inC ? cProg : 0);
    T.pivotSettle = settle;
    pinSharedTransitionCenter(T, cw, sharedTransitionDesiredCenter(T, settle, _unionBasePose));
  }
  if (fp >= 1) rememberPreviewDefaultFrame(T.toStep, T.vi, T.camTo);
}
