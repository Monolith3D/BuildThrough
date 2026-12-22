import * as THREE from 'three';
import { effPose, effRotationChain } from './instance.js';
import { playbackSpatialOrder, type OrderingBox } from './playback-ordering.js';
import { magazineFeed, magazineFeedDistance, magazineQueuePose } from './magazine-motion.js';
import { initSpin } from './meshlib.js';
import { activeBuild, meshInBuild } from './sequence.js';
import { narrationDuplicateRegistryRevision } from './narration-duplicates.js';
import { ST, type BuilderSequenceStep } from './state.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { screwProgress, screwTurn, type ScrewThread } from './motion-progress.js';
import type { TimelineState, TimelineTrack } from './stage-timeline.js';
import { buildOverrides, clamp, ease, groupMembers, inVar } from './util.js';
import { at, must } from './checked.js';
import { rotationChangesPlacement } from './stagger-slots.js';

type PlaybackVector3 = readonly [number, number, number];
interface ScrewMotionTransform {
  progress: number;
  threadProgress: number;
  angle: number;
  axisX: number;
  axisY: number;
  axisZ: number
}
export interface PlaybackMagazinePlan {
  groupStart: number;
  feed?: number;
  order: number;
  gap: number;
  stagedOffset: number
}
export interface PlaybackRuntimeRow {
  mesh: THREE.Mesh;
  key: string;
  cv: number;
  seat: { x: number; y: number; z: number };
  p0: PlaybackVector3;
  p1: PlaybackVector3;
  dx: number;
  dy: number;
  dz: number;
  dist: number;
  start: number;
  duration: number;
  stagger: number;
  slotOffset?: number;
  scheduled: boolean;
  rotates: boolean;
  screw: boolean;
  thread?: ScrewThread | undefined;
  threadPivot?: (() => readonly number[]) | undefined;
  screwPhases?: { startMs: number; durationMs: number; from: PlaybackVector3; to: PlaybackVector3; thread?: ScrewThread | undefined }[] | undefined;
  magazine: PlaybackMagazinePlan | null;
}
interface PlaybackFrame {
  tt: number;
  timelineState: Partial<TimelineState> | null;
  poses?: (key: string) => string | null;
  rotations?: (key: string) => string | null;
  entranceDistance?: number;
  entranceRight?: THREE.Vector3;
  unison?: number | null
}
interface PlaybackRowResult { progress: number; spinAngle: number; position: PlaybackVector3 }
export interface PlaybackOrderingStep extends BuilderSequenceStep {
  id: string;
  start: TimelineState;
  finish: TimelineState
}

export function rightHandScrewMotion(ptime: number, dx: number, dy: number, dz: number, dist: number, out: ScrewMotionTransform = { progress: 0, threadProgress: 0, angle: 0, axisX: 0, axisY: 0, axisZ: 0 }, thread?: ScrewThread) {
  const safeDist = Number.isFinite(dist) && dist > 1e-9 ? dist : Math.hypot(dx, dy, dz);
  out.progress = screwProgress(clamp(ptime, 0, 1), safeDist, thread);
  Object.assign(out, screwTurn(out.progress, safeDist, thread));
  out.axisX = safeDist > 1e-9 ? dx / safeDist : 0;
  out.axisY = safeDist > 1e-9 ? dy / safeDist : 0;
  out.axisZ = safeDist > 1e-9 ? dz / safeDist : 0;
  return out;
}

const orderVector = new THREE.Vector3();
const orderBoxScratch = new THREE.Box3();
const orderMatrix = new THREE.Matrix4();
const screwMotion: ScrewMotionTransform = { progress: 0, threadProgress: 0, angle: 0, axisX: 0, axisY: 0, axisZ: 0 };
const screwQuat = new THREE.Quaternion();
const screwAxis = new THREE.Vector3();
const screwOffset = new THREE.Vector3();
const entranceOffset = new THREE.Vector3(), entranceQuat = new THREE.Quaternion();
const timelinePoint = new THREE.Vector3();
const timelineQuat = new THREE.Quaternion();
const timelineBaseQuat = new THREE.Quaternion();

function unionPartBounds(box: THREE.Box3, key: string, stage: Partial<TimelineState> | undefined, cv: number | undefined, poses: ReturnType<typeof buildOverrides>, worldSpace: boolean) {
  const entry = MODEL_STATE.registry.get(key);
  if (!entry) return;
  const pose = effPose(stage, key, cv, poses);
  for (const mesh of entry.meshes) {
    const meshCv = mesh.userData.cellVi ?? entry.vi;
    if ((cv != null && meshCv != null && meshCv !== cv) || !mesh.geometry || !meshInBuild(key, mesh) || !inVar(entry, cv)) continue;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const bounds = mesh.geometry.boundingBox;
    if (!bounds) continue;
    const seat = mesh.userData.seat || { x: 0, y: 0, z: 0 };
    orderMatrix.compose(orderVector.set((seat.x || 0) + pose[0], (seat.y || 0) + pose[1], (seat.z || 0) + pose[2]), mesh.userData.baseQuat || mesh.quaternion, mesh.scale);
    if (worldSpace && mesh.parent) orderMatrix.premultiply(mesh.parent.matrixWorld);
    box.union(orderBoxScratch.copy(bounds).applyMatrix4(orderMatrix));
  }
}

function playbackUnitWorldBox(keys: string[], stage: Partial<TimelineState> | undefined, cv?: number): OrderingBox | null {
  const box = new THREE.Box3(), poses = buildOverrides(stage?.pose);
  keys.forEach(key => unionPartBounds(box, key, stage, cv, poses, true));
  return box.isEmpty() ? null : [box.min.toArray(), box.max.toArray()];
}

export function playbackAutoOrder(step: PlaybackOrderingStep, units: string[], movers: Set<string>, fromStart = false, cv?: number) {
  if (units.length < 2) return units;
  const cache = (ST._aoCache ??= new Map<string, string[]>());
  const expanded = units.map(id => ({ id, keys: MODEL_STATE.registry.has(id) ? [id] : groupMembers(id).filter(key => movers.has(key)) }));
  const config = activeBuild()?.config;
  const cacheKey = `${step.id}:${SEQUENCE_STATE.seqRev}:${narrationDuplicateRegistryRevision()}:${cv ?? ''}:${config ? JSON.stringify(config) : ''}:${fromStart ? 'c:' : ''}${expanded.map(u => `${u.id}=${u.keys.join(',')}`).join('¦')}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  ST.spreadRoot.updateMatrixWorld(true);
  const ordered = playbackSpatialOrder(expanded.map(({ id, keys }) => ({ id, b0: playbackUnitWorldBox(keys, step.start, cv), b1: playbackUnitWorldBox(keys, step.finish, cv) })), fromStart);
  if (cache.size > 40) cache.clear();
  cache.set(cacheKey, ordered);
  return ordered;
}

export function playbackPartMotionBox(key: string, stage: Partial<TimelineState> | undefined, cv?: number, poses = buildOverrides(stage?.pose)) {
  const box = new THREE.Box3();
  unionPartBounds(box, key, stage, cv, poses, false);
  return box.isEmpty() ? null : box;
}

export const playbackEntranceOffset = (target: THREE.Vector3, parent: THREE.Object3D, distance: number, right: THREE.Vector3, progress: number) =>
  target.copy(right).applyQuaternion(parent.getWorldQuaternion(entranceQuat).invert()).multiplyScalar(distance * (1 - progress));

function applyTimelineRotation(mesh: THREE.Mesh, state: Partial<TimelineState> | null, rotations: PlaybackFrame['rotations'], key: string, cv: number, bx: number, by: number, bz: number, ox: number, oy: number, oz: number) {
  const chain = state ? effRotationChain(state, key, cv, rotations) : [];
  if (!chain.length) return false;
  if (mesh.userData.baseQuat === undefined) initSpin(mesh);
  timelinePoint.set(bx, by, bz);
  timelineQuat.identity();
  for (const item of chain) {
    timelinePoint.sub(item.pivot).applyQuaternion(item.quaternion).add(item.pivot);
    timelineQuat.multiply(item.quaternion);
  }
  timelineBaseQuat.copy(mesh.userData.spun ? mesh.quaternion : must(mesh.userData.baseQuat, 'rest orientation'));
  mesh.position.set(timelinePoint.x + ox, timelinePoint.y + oy, timelinePoint.z + oz);
  mesh.quaternion.copy(timelineQuat).multiply(timelineBaseQuat);
  mesh.userData.timelineRotated = true;
  return true;
}

function turnInThread(mesh: THREE.Mesh, angle: number, rest: { x: number; y: number; z: number }, pivot: readonly number[] | undefined, held: boolean) {
  if (mesh.userData.baseQuat === undefined) initSpin(mesh);
  if (pivot) screwOffset.set(at(pivot, 0) - rest.x, at(pivot, 1) - rest.y, at(pivot, 2) - rest.z);
  else screwOffset.copy(must(mesh.userData.spinOffset, 'spin offset'));
  if (held) screwOffset.applyQuaternion(timelineQuat);
  screwQuat.setFromAxisAngle(screwAxis, angle);
  mesh.position.add(screwOffset).sub(screwOffset.applyQuaternion(screwQuat));
  mesh.quaternion.premultiply(screwQuat);
  mesh.userData.timelineRotated = true;
}

export function playbackSlotOffset(part: { slot?: number | undefined; stagger?: number | undefined; offset?: number | undefined } | null | undefined) {
  const offset = part?.offset != null ? Number(part.offset) : (Number(part?.slot) || 0) * (Number(part?.stagger) || 0);
  return Number.isFinite(offset) && offset > 0 ? offset : 0;
}

export function playbackFrameState(timelineState: Partial<TimelineState>) {
  let poses: ReturnType<typeof buildOverrides> | undefined, rotations: typeof poses;
  return { timelineState, poses: (key: string) => (poses ??= buildOverrides(timelineState.pose))(key), rotations: (key: string) => (rotations ??= buildOverrides(timelineState.rotation))(key) };
}

export function playbackTimelineFrame<State>(tt: number, duration: number, sample: (timeMs: number) => State) {
  const states = new Map<number, State>();
  return (slotOffset = 0) => {
    const time = Math.min(duration, Math.max(0, tt - slotOffset));
    let state = states.get(time);
    if (state === undefined) {
      state = sample(time);
      states.set(time, state);
    }
    return state;
  };
}

export function playbackUsesTimelineTranslation(tracks: TimelineTrack[], duration: number) {
  const translations = tracks.filter(t => t.channel === 'translation');
  return translations.some(t => t.behaviors?.progress !== undefined) || (translations.length > 0 && rotationChangesPlacement(tracks)) || translations.length > 1 || translations.some(t => (+t.startMs || 0) !== 0 || Math.abs((+t.durationMs || duration) - duration) > 1e-6);
}

const lerp3 = (a: PlaybackVector3, b: PlaybackVector3, t: number): PlaybackVector3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

export function samplePlaybackRuntimeRow(row: Omit<PlaybackRuntimeRow, 'mesh' | 'seat' | 'rotates'>, frame: PlaybackFrame): PlaybackRowResult {
  const { key, cv, p0, p1, dx, dy, dz, dist, start, duration, stagger, scheduled, screw, magazine } = row;
  const ptime = clamp((frame.tt - start) / Math.max(1, duration), 0, 1);
  let progress = ease(ptime), spinAngle = 0;
  if (screw) {
    const m = rightHandScrewMotion(ptime, dx, dy, dz, dist, screwMotion, row.thread);
    progress = m.progress;
    spinAngle = m.angle;
    if (spinAngle) screwAxis.set(m.axisX, m.axisY, m.axisZ);
  }
  if (row.screwPhases) {
    spinAngle = 0;
    for (const phase of row.screwPhases) {
      if (frame.tt <= phase.startMs) continue;
      const pdx = phase.to[0] - phase.from[0];
      const pdy = phase.to[1] - phase.from[1];
      const pdz = phase.to[2] - phase.from[2];
      const pd = Math.hypot(pdx, pdy, pdz);
      if (pd <= 1e-9) continue;
      const m = rightHandScrewMotion((frame.tt - phase.startMs) / Math.max(1, phase.durationMs), pdx, pdy, pdz, pd, screwMotion, phase.thread);
      spinAngle += m.angle;
      if (m.angle) screwAxis.set(m.axisX, m.axisY, m.axisZ);
    }
  }
  const unison = frame.unison;
  if (unison != null) {
    progress = unison;
    spinAngle = 0;
  }
  let startPose: PlaybackVector3 = p0, interpolate = true;
  if (magazine) {
    if (unison != null) {
      startPose = lerp3(magazineQueuePose(p0, p1, magazine.stagedOffset, 0), p1, unison);
      interpolate = false;
    }
    else startPose = magazineQueuePose(p0, p1, magazine.stagedOffset, magazineFeedDistance(magazineFeed(frame.tt - magazine.groupStart, magazine.feed ?? duration, stagger), magazine.order, magazine.gap));
  }
  if (screw && magazine && unison == null && !row.screwPhases) {
    const mx = p1[0] - startPose[0];
    const my = p1[1] - startPose[1];
    const mz = p1[2] - startPose[2];
    const m = rightHandScrewMotion(ptime, mx, my, mz, Math.hypot(mx, my, mz), screwMotion, row.thread);
    progress = m.progress;
    spinAngle = m.angle;
    if (spinAngle) screwAxis.set(m.axisX, m.axisY, m.axisZ);
  }
  const sampled = scheduled && frame.timelineState ? effPose(frame.timelineState, key, cv, frame.poses) : null;
  return { progress, spinAngle, position: sampled || (!interpolate ? startPose : lerp3(startPose, p1, progress)) };
}

export function applyPlaybackRuntimeRow(row: PlaybackRuntimeRow, frame: PlaybackFrame): PlaybackRowResult {
  const { mesh, key, cv, seat } = row;
  const result = samplePlaybackRuntimeRow(row, frame);
  const { progress, spinAngle, position } = result;
  const bx = seat.x + position[0];
  const by = seat.y + position[1];
  const bz = seat.z + position[2];
  if (spinAngle && !row.thread) {
    if (mesh.userData.baseQuat === undefined) initSpin(mesh);
    screwQuat.setFromAxisAngle(screwAxis, spinAngle);
    mesh.quaternion.copy(screwQuat).multiply(must(mesh.userData.baseQuat, 'rest orientation'));
    const offset = must(mesh.userData.spinOffset, 'spin offset');
    screwOffset.copy(offset).applyQuaternion(screwQuat);
    mesh.position.set(bx + offset.x - screwOffset.x, by + offset.y - screwOffset.y, bz + offset.z - screwOffset.z);
    mesh.userData.spun = true;
  } else {
    const dist = frame.entranceDistance || 0, right = frame.entranceRight;
    if (dist && right && mesh.parent) {
      playbackEntranceOffset(entranceOffset, mesh.parent, dist, right, progress);
      mesh.position.set(bx + entranceOffset.x, by + entranceOffset.y, bz + entranceOffset.z);
    }
    else mesh.position.set(bx, by, bz);
    if (mesh.userData.spun || mesh.userData.timelineRotated) {
      mesh.quaternion.copy(must(mesh.userData.baseQuat, 'rest orientation'));
      mesh.userData.spun = false;
      mesh.userData.timelineRotated = false;
    }
  }
  const rest = mesh.userData.placedSeat === seat ? mesh.userData.seat as THREE.Vector3 : seat;
  const held = row.rotates && applyTimelineRotation(mesh, frame.timelineState, frame.rotations, key, cv, rest.x, rest.y, rest.z, mesh.position.x - rest.x, mesh.position.y - rest.y, mesh.position.z - rest.z);
  if (spinAngle && row.thread) turnInThread(mesh, spinAngle, rest, row.threadPivot?.(), held);
  return result;
}
