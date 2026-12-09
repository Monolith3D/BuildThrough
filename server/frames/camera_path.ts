import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { builderThreeUrl } from './studio_checkout.ts';
import { projectFolder } from '../dataset_documents.ts';
import { DERIVED_DIR, folderName } from '../project_files.ts';
import { at as itemAt, numAt } from '../checked.ts';
import { FOV_DEGREES, ISO, REFERENCE_TAN_HALF_V, dot, norm, sub, unit } from './camera_frame.ts';
import type { Vec3 } from './camera_frame.ts';
import type { BufferGeometry } from 'three';
import type { TimelineState, TimelineStep } from '../../core/stage-timeline.ts';
import type { CameraView } from '../../core/view-link.ts';
export { ISO, dot, norm, sub, unit };
export type { Vec3 };

type Json = Record<string, unknown>;
export type Quat = [number, number, number, number];
export type CameraProjection = 'perspective' | 'orthographic';

type MoveKind =
  | 'bridge'
  /** the first step of a stage: no bridge, the new stage opens on its own camera */
  | 'stage-cut'
  /** a chain follower that keys its own camera: re-framed at once, no bridge */
  | 'chain-cut';

export interface CameraStop {
  index: number; key: string; title: string; stageId: string;
  arrival: MoveKind;
  bridgeMs: number;
  world: Quat;
  view: { r: Quat; z: number; f: boolean } | null;
  projection?: CameraProjection;
  target: Vec3; eye: Vec3; distance: number;
  frameHeight: number;
  focus: readonly string[]; unmeasured: readonly string[];
  visibleStart: readonly string[]; visibleFinish: readonly string[];
}

export function unrotate(q: readonly number[], v: readonly number[]): Vec3 {
  const [x, y, z, w] = [-(q[0] ?? 0), -(q[1] ?? 0), -(q[2] ?? 0), q[3] ?? 1];
  const [vx, vy, vz] = [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}
export function rotate(q: readonly number[], v: readonly number[]): Vec3 { return unrotate([-(q[0] ?? 0), -(q[1] ?? 0), -(q[2] ?? 0), q[3] ?? 1], v); }

export interface MeshPlacements { box: [Vec3, Vec3]; meshes: { geomId: string; matrix: number[]; inverse: number[] }[]; solids: Vec3[][] }

interface StopOverride { view?: Json | null; focus?: string[] | null }

export interface CameraRig {
  codes(): string[];
  path(code: string): CameraStop[];
  stop(code: string, index: number, override?: StopOverride): CameraStop | null;
  admits(code: string, index: number): boolean;
  neighbours(code: string, index: number): { prev: number | null; next: number | null };
  shipping(code: string): boolean;
  variant(code: string): number;
  measurable(key: string): boolean;
  unmeasuredCopies(code: string, index: number): string[];
  steps(): Json[];
  scene(code: string, index: number): { start: string[]; finish: string[]; moving: string[] };
  boxes(code: string, index: number, at: 0 | 1, keys?: readonly string[]): Map<string, [Vec3, Vec3]>;
  placements(code: string, index: number, at: number, keys?: readonly string[]): Map<string, MeshPlacements>;
  close(): void;
}

export async function cameraRig(codeRoot: string, dataRoot: string, project: string, document: Json, onRead?: (file: string) => void): Promise<CameraRig> {
  const load = <T>(relative: string): Promise<T> => import(pathToFileURL(path.join(codeRoot, relative)).href) as Promise<T>;
  type Headless = typeof import('./headless_builder.ts');
  const { bootHeadlessBuilder } = await load<Headless>('server/frames/headless_builder.ts');
  const THREE = await import(builderThreeUrl(codeRoot)) as typeof import('three');
  const { ST } = await load<typeof import('../../core/state.ts')>('core/state.js');
  const { MODEL_STATE } = await load<typeof import('../../core/state-model.ts')>('core/state-model.js');
  const { SEQUENCE_STATE, setSequence } = await load<typeof import('../../core/state-sequence.ts')>('core/state-sequence.js');
  const { setCursor } = await load<typeof import('../../core/state-cursor.ts')>('core/state-cursor.js');
  const { setSurfaces } = await load<typeof import('../../core/state-surfaces.ts')>('core/state-surfaces.js');
  const { setPlayer } = await load<typeof import('../../core/state-player.ts')>('core/state-player.js');
  const { timelineRecord, timelineBridgeDuration, narrationDuplicateTarget } = await load<typeof import('../../core/stage-timeline.ts')>('core/stage-timeline.js');
  const { resolveStepView } = await load<typeof import('../../core/view-link.ts')>('core/view-link.js');
  const { stepAffectsVariant, consumerPreviewVariant, variantInBuild, meshInBuild, stepMotionInvolved } = await load<typeof import('../../core/sequence.ts')>('core/sequence.js');
  const { inFocus, focusFitSamples, stepFraming } = await load<typeof import('../../core/consumer-fit.ts')>('core/consumer-fit.js');
  const { orthographicAt } = await load<typeof import('../../core/camera-fit.ts')>('core/camera-fit.js');
  const { applyVariantOrient } = await load<typeof import('../../core/orient-apply.ts')>('core/orient-apply.js');
  const { applyConsumerState } = await load<typeof import('../../core/consumer-player.ts')>('core/consumer-player.js');
  const { FIT_M, STATIC_FACE_FIT_M } = await load<typeof import('../../core/constants.ts')>('core/constants.js');
  const { stepHasResolvedFaceHighlights } = await load<typeof import('../../core/scoped-operations.ts')>('core/scoped-operations.js');
  const { chainPredecessorIndex } = await load<typeof import('../../core/step-chain.ts')>('core/step-chain.js');
  const { effectiveMatrixMm } = await load<typeof import('../../core/placement.ts')>('core/placement.js');
  const { surfacePathWithheld } = await load<typeof import('../../core/phase-surfaces.ts')>('core/phase-surfaces.js');
  const { syncNarrationDuplicateRegistry, sourceKeys } = await load<typeof import('../../core/narration-duplicates.ts')>('core/narration-duplicates.js');
  const { cellsSelected } = await load<typeof import('../../core/matrix-selection-domain.ts')>('core/matrix-selection-domain.js');

  Object.assign(globalThis, { location: (globalThis as { location?: unknown }).location ?? { search: '?builder=1', pathname: '/builder.html' } });
  const boot = bootHeadlessBuilder(project, { sequenceDoc: document, root: dataRoot, projectDir: projectFolder(dataRoot, project), ...(onRead ? { onRead } : {}) });
  const seq = SEQUENCE_STATE.SEQ;
  if (!seq) throw new Error('the ' + project + ' sequence did not load');
  const steps = seq.steps;

  const camera = new THREE.PerspectiveCamera(FOV_DEGREES, 4 / 3, 0.1, 8000);
  const saved = { camera: ST.camera, cameraP: ST.cameraP, pivot: ST.pivot, spreadRoot: ST.spreadRoot, fitAspect: ST.fitAspect, coverRender: ST.coverRender,
    controls: ST.controls, canvas: ST.canvas, fitPass: ST.fitPass };
  const pivot = new THREE.Group(); pivot.rotation.x = -Math.PI / 2;
  const spreadRoot = new THREE.Group(); pivot.add(spreadRoot);
  Object.assign(ST, { camera, cameraP: camera, fitAspect: 4 / 3, coverRender: false, pivot, spreadRoot, fitPass: false,
    canvas: { clientWidth: 960, clientHeight: 720 }, controls: { target: new THREE.Vector3(), update() { /* never rendered */ } } });
  setSurfaces('configOn', false);
  setPlayer('unison', null);

  const bboxFile = path.join(projectFolder(dataRoot, project), DERIVED_DIR, folderName('boundingBoxes'));
  const boxGeometry = new Map<string, BufferGeometry>();
  const geometryIds = new Map<unknown, string>();
  onRead?.(bboxFile);
  if (fs.existsSync(bboxFile)) {
    const parsed = JSON.parse(fs.readFileSync(bboxFile, 'utf8')) as { geometries?: Record<string, { bounds?: number[][] }> };
    for (const [id, row] of Object.entries(parsed.geometries ?? {})) {
      const b = row.bounds;
      if (!Array.isArray(b) || b.length !== 2) continue;
      const [lo, hi] = b;
      if (!lo || !hi || lo.length < 3 || hi.length < 3) continue;
      const coords = [lo[0], lo[1], lo[2], hi[0], hi[1], hi[2]];
      if (!coords.every((v): v is number => typeof v === 'number' && Number.isFinite(v))) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
      geometry.computeBoundingBox();
      boxGeometry.set(id, geometry);
      if (geometry.boundingBox) geometryIds.set(geometry.boundingBox, id);
    }
  }
  const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), quaternion = new THREE.Quaternion(), scale = new THREE.Vector3();
  type ManifestPartEntry = NonNullable<typeof boot.manifest[string]['parts']>[number];
  const manifestParts = new Map<string, ManifestPartEntry>();
  for (const info of Object.values(boot.manifest)) for (const part of info.parts ?? []) if (part.occId && !manifestParts.has(String(part.occId))) manifestParts.set(String(part.occId), part);
  MODEL_STATE.registry.forEach(entry => {
    const part = manifestParts.get(String(entry.occId || ''));
    const geometry = boxGeometry.get(String(entry.geomId || ''));
    if (!part || !geometry || !Array.isArray(part.m) || part.m.length !== 16) return;
    const m = effectiveMatrixMm(part);
    matrix.set(numAt(m, 0), numAt(m, 1), numAt(m, 2), numAt(m, 3), numAt(m, 4), numAt(m, 5), numAt(m, 6), numAt(m, 7), numAt(m, 8), numAt(m, 9), numAt(m, 10), numAt(m, 11), numAt(m, 12), numAt(m, 13), numAt(m, 14), numAt(m, 15));
    matrix.decompose(position, quaternion, scale);
    for (const mesh of entry.meshes) {
      mesh.geometry = geometry; mesh.position.copy(position); mesh.quaternion.copy(quaternion); mesh.scale.copy(scale);
      mesh.userData['seat'] = mesh.position.clone();
    }
  });
  MODEL_STATE.cells.forEach(cell => { if (cell.group) spreadRoot.add(cell.group); });
  syncNarrationDuplicateRegistry(seq);
  pivot.updateMatrixWorld(true);

  const codes = boot.configs.map(config => boot.codeOf(config));
  let applied: string | null = null;
  const enter = (code: string): number => {
    if (applied !== code) { setCursor('previewVariant', null); boot.applyCode(code); applied = code; }
    const vi = consumerPreviewVariant();
    setCursor('previewVariant', vi);
    return vi;
  };
  const bare = (key: unknown): string => String(key).split('#')[0] || '';
  const partOfBuild = (key: string, vi: number): boolean => !!MODEL_STATE.registry.get(key) && variantInBuild(key, vi);
  const visibleOf = (state: TimelineState | undefined, vi: number): string[] => [...new Set((state?.visible ?? []).map(bare))].filter(key => partOfBuild(key, vi)).sort();
  const once = <T>(kept: Map<string, T>, id: string, read: () => T): T => { let known = kept.get(id); if (known === undefined) kept.set(id, known = read()); return known; };
  const played = new Map<string, boolean>(), scenes = new Map<string, { start: readonly string[]; finish: readonly string[]; moving?: readonly string[] }>();
  const framedParts = new Map<string, { focus: readonly string[]; unmeasured: readonly string[] }>(), boxesAt = new Map<string, Map<string, [Vec3, Vec3]>>();
  const plays = (code: string, index: number): boolean => once(played, `${code}|${index}`, () => { const step = steps[index]; return !!step && stepAffectsVariant(step, enter(code)); });
  const shownOf = (code: string, index: number) => once(scenes, `${code}|${index}`, () => {
    const vi = enter(code), record = timelineRecord(seq, index);
    return { start: visibleOf(record?.start, vi), finish: visibleOf(record?.finish, vi) };
  });
  const finite = (pts: ArrayLike<number>): number[] => {
    const out: number[] = [];
    for (let i = 0; i + 2 < pts.length; i += 3) {
      const x = itemAt(pts, i), y = itemAt(pts, i + 1), z = itemAt(pts, i + 2);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) out.push(x, y, z);
    }
    return out;
  };
  const measurable = (key: string): boolean => {
    const entry = MODEL_STATE.registry.get(key);
    return !!entry && entry.meshes.some(mesh => !!mesh.geometry.getAttribute('position'));
  };

  const copies = Object.entries(seq.stageTimelines ?? {}).flatMap(([stageId, stage]) => (stage.narrationDuplicates ?? [])
    .map(pattern => ({ id: String(pattern.id), target: narrationDuplicateTarget(pattern.id), cells: pattern.buildCells, stageId, pattern })));
  const copySources = new Map<string, string[]>(), copiesShown = new Map<string, typeof copies>();
  const unmeasuredCopies = (code: string, index: number): string[] => {
    const shown = once(copiesShown, String(index), () => {
      const record = timelineRecord(seq, index), visible = new Set([...(record?.start.visible ?? []), ...(record?.finish.visible ?? [])].map(bare));
      return copies.filter(copy => visible.has(copy.target));
    });
    if (!shown.length) return [];
    const vi = enter(code), config = boot.byCode.get(code) ?? {};
    return shown.filter(copy => cellsSelected(copy.cells, config)
      && once(copySources, copy.id, () => sourceKeys(seq, copy.stageId, copy.pattern)).some(key => partOfBuild(key, vi))
      && !MODEL_STATE.registry.get(copy.target)?.meshes.some(mesh => (mesh.userData['cellVi'] == null || mesh.userData['cellVi'] === vi) && meshInBuild(copy.target, mesh) && mesh.geometry.hasAttribute('position'))).map(copy => copy.id);
  };

  const framings = new Map<string, Pick<CameraStop, 'world' | 'view' | 'projection' | 'target' | 'eye' | 'distance'>>();
  const sampled = new Map<string, { pts: ArrayLike<number>; frame: InstanceType<typeof THREE.Matrix4> }>();
  const stopAt = (code: string, index: number, previousPlayed: number | null, override?: StopOverride): CameraStop | null => {
    const vi = enter(code);
    const step = steps[index];
    if (!step) return null;
    const record = timelineRecord(seq, index);
    const { start, finish } = shownOf(code, index);
    const restore: (() => void)[] = [];
    if (override && 'view' in override) {
      const hadViews = Object.hasOwn(step, 'views'), views = step.views, hadLink = Object.hasOwn(step, 'orientationLink'), link = step.orientationLink;
      if (override.view === null) delete step.views; else { step.views = { ...(step.views ?? {}), [String(vi)]: override.view as unknown as CameraView }; delete step.orientationLink; }
      restore.push(() => { if (hadViews && views !== undefined) step.views = views; else delete step.views; if (hadLink && link !== undefined) step.orientationLink = link; else delete step.orientationLink; });
    }
    if (override && 'focus' in override) {
      const had = Object.hasOwn(step, 'focus'), before = step.focus;
      if (override.focus === null || override.focus === undefined) delete step.focus; else step.focus = override.focus;
      restore.push(() => { if (had && before !== undefined) step.focus = before; else delete step.focus; });
    }
    if (restore.length) setSequence('seqRev', (SEQUENCE_STATE.seqRev || 0) + 1);
    try {
      const focused = !!override && 'focus' in override, sampleKey = JSON.stringify([code, index, focused ? override.focus : step.focus]);
      const { focus, unmeasured } = once(framedParts, `${sampleKey}${focused}`, () => {
        const focus = [...new Set([...start, ...finish])].filter(key => inFocus(key, index)).sort();
        return { focus, unmeasured: focus.filter(key => !measurable(key)) };
      });
      const firstInStage = !record || record.stageIndex === 0;
      const chained = chainPredecessorIndex(steps, index, at => plays(code, at)) !== null;
      const arrival: MoveKind = chained ? 'chain-cut' : firstInStage || previousPlayed === null || String(steps[previousPlayed]?.stageId) !== String(step.stageId) ? 'stage-cut' : 'bridge';
      const bridgeMs = arrival === 'bridge' ? timelineBridgeDuration(seq, index) : 0;
      const memoKey = restore.length ? null : JSON.stringify([index, code, focus.filter(key => start.includes(key)), focus.filter(key => finish.includes(key))]);
      const framed = (memoKey !== null ? framings.get(memoKey) : undefined) ?? (() => {
        setCursor('cur', index); setCursor('t', 0);
        applyVariantOrient(vi);
        const cell = MODEL_STATE.cells[vi]?.group;
        if (!cell) { pivot.updateMatrixWorld(true); return null; }
        const known = sampled.get(sampleKey);
        if (known) cell.updateWorldMatrix(true, false); else pivot.updateMatrixWorld(true);
        const frame = cell.matrixWorld.clone();
        let samples: { pts: ArrayLike<number>; box: InstanceType<typeof THREE.Box3> };
        if (known) {
          const delta = frame.clone().multiply(known.frame.clone().invert()), carried = Array.from(known.pts), v = new THREE.Vector3();
          for (let i = 0; i + 2 < carried.length; i += 3) v.fromArray(carried, i).applyMatrix4(delta).toArray(carried, i);
          const box = new THREE.Box3();
          if (carried.length) box.setFromArray(carried);
          samples = { pts: carried, box };
        } else {
          samples = focusFitSamples(index, vi);
          sampled.set(sampleKey, { pts: Array.from(samples.pts), frame });
        }
        const pts = finite(samples.pts);
        const view = resolveStepView(steps, index, vi);
        const r = Array.isArray(view) ? view : view?.r;
        const projection: CameraProjection = orthographicAt(index, vi) ? 'orthographic' : 'perspective';
        const resolved = r && r.length === 4 ? { r: r as Quat, z: !Array.isArray(view) && typeof view?.z === 'number' && view.z > 0 ? view.z : 1, f: !Array.isArray(view) && !!view?.f } : null;
        cell.updateWorldMatrix(true, false);
        const worldQ = cell.getWorldQuaternion(new THREE.Quaternion());
        const world: Quat = [worldQ.x, worldQ.y, worldQ.z, worldQ.w];
        let target: Vec3 = [0, 0, 0], eye: Vec3 = [0, 0, 0], distance = 0;
        if (pts.length) {
          const margin = stepHasResolvedFaceHighlights(step, MODEL_STATE.BUILD) ? STATIC_FACE_FIT_M : FIT_M;
          const framing = stepFraming(index, vi, margin);
          const toModel = cell.matrixWorld.clone().invert();
          const t = framing.target.clone().applyMatrix4(toModel), e = framing.pos.clone().applyMatrix4(toModel);
          target = [t.x, t.y, t.z]; eye = [e.x, e.y, e.z]; distance = framing.pos.distanceTo(framing.target);
        }
        const value = { world, view: resolved, projection, target, eye, distance };
        if (memoKey !== null) framings.set(memoKey, value);
        return value;
      })();
      if (!framed) return null;
      return { index, key: String(step.key), title: String(step.title ?? ''), stageId: String(step.stageId ?? ''), arrival, bridgeMs, ...framed,
        frameHeight: 2 * framed.distance * REFERENCE_TAN_HALF_V, focus, unmeasured, visibleStart: start, visibleFinish: finish };
    } finally {
      for (const undo of restore.reverse()) undo();
      if (restore.length) setSequence('seqRev', (SEQUENCE_STATE.seqRev || 0) + 1);
    }
  };

  const playedOf = (code: string): number[] => steps.map((_step, index) => index).filter(index => plays(code, index));
  const keyed = (step: TimelineStep | undefined): boolean => !!step && (Object.hasOwn(step, 'focus') || !!step.views);
  const held = (stop: CameraStop, previous: CameraStop | undefined): CameraStop => stop.arrival === 'chain-cut' && previous && !keyed(steps[stop.index])
    ? { ...stop, world: previous.world, view: previous.view, ...(previous.projection !== undefined ? { projection: previous.projection } : {}), target: previous.target, eye: previous.eye, distance: previous.distance, frameHeight: previous.frameHeight }
    : stop;

  const neighbours = (code: string, index: number): { prev: number | null; next: number | null } => {
    let prev: number | null = null, next: number | null = null;
    for (let at = index - 1; at >= 0; at--) if (plays(code, at)) { prev = at; break; }
    for (let at = index + 1; at < steps.length; at++) if (plays(code, at)) { next = at; break; }
    return { prev, next };
  };
  const landed = (code: string, index: number, override?: StopOverride): CameraStop | null => {
    const { prev } = neighbours(code, index);
    const stop = stopAt(code, index, prev, override);
    if (!stop || stop.arrival !== 'chain-cut' || prev === null || (override && ('view' in override || 'focus' in override)) || keyed(steps[index])) return stop;
    const before = landed(code, prev);
    return before ? held(stop, before) : stop;
  };

  const placementsAt = (code: string, index: number, at: number, keys?: readonly string[]): Map<string, MeshPlacements> => {
    const vi = enter(code);
    setCursor('cur', index);
    const out = new Map<string, MeshPlacements>();
    const cell = MODEL_STATE.cells[vi]?.group;
    if (!cell) return out;
    const wanted = keys ? new Set(keys) : null;
    const was = ST.fitPass;
    ST.fitPass = true;
    try {
      applyConsumerState(index, at);
      pivot.updateMatrixWorld(true);
      const toModel = cell.matrixWorld.clone().invert(), p = new THREE.Vector3();
      MODEL_STATE.registry.forEach((entry, key) => {
        if (wanted && !wanted.has(key)) return;
        if (!partOfBuild(key, vi)) return;
        let low: Vec3 | null = null, high: Vec3 | null = null;
        const meshes: MeshPlacements['meshes'] = [], solids: Vec3[][] = [];
        for (const mesh of entry.meshes) {
          const bb = mesh.geometry.boundingBox, cellVi = mesh.userData['cellVi'] as unknown;
          if (!mesh.visible || !mesh.parent || !bb || (cellVi != null && cellVi !== vi)) continue;
          const m = mesh.matrixWorld.clone().premultiply(toModel);
          const geomId = geometryIds.get(bb);
          if (geomId !== undefined) meshes.push({ geomId, matrix: m.toArray(), inverse: m.clone().invert().toArray() });
          const solid: Vec3[] = [];
          for (let c = 0; c < 8; c++) {
            p.set(c & 1 ? bb.max.x : bb.min.x, c & 2 ? bb.max.y : bb.min.y, c & 4 ? bb.max.z : bb.min.z).applyMatrix4(m);
            if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
            solid.push([p.x, p.y, p.z]);
            low = low ? [Math.min(low[0], p.x), Math.min(low[1], p.y), Math.min(low[2], p.z)] : [p.x, p.y, p.z];
            high = high ? [Math.max(high[0], p.x), Math.max(high[1], p.y), Math.max(high[2], p.z)] : [p.x, p.y, p.z];
          }
          if (solid.length) solids.push(solid);
        }
        if (low && high) out.set(key, { box: [low, high], meshes, solids });
      });
    } finally { ST.fitPass = was; }
    return out;
  };

  return {
    codes: () => [...codes],
    steps: () => steps as unknown as Json[],
    path(code) {
      const played = playedOf(code);
      const out: CameraStop[] = [];
      played.forEach((index, pos) => {
        const stop = stopAt(code, index, pos ? numAt(played, pos - 1) : null);
        if (stop && stop.distance > 0) out.push(held(stop, out[out.length - 1]));
      });
      return out;
    },
    stop(code, index, override) { return landed(code, index, override); },
    admits: plays,
    variant(code) { return enter(code); },
    measurable,
    unmeasuredCopies,
    neighbours,
    shipping(code) {
      const config = boot.byCode.get(code);
      return !!config && !surfacePathWithheld(boot.settings, 'builder.stage-preview', project, config);
    },
    scene(code, index) {
      const known = shownOf(code, index);
      if (!known.moving) { const vi = enter(code), step = steps[index]; known.moving = step ? [...new Set(stepMotionInvolved(step, vi).map(bare).filter(key => partOfBuild(key, vi)))].sort() : []; }
      return { start: [...known.start], finish: [...known.finish], moving: [...known.moving] };
    },
    boxes(code, index, at, keys) {
      const all = once(boxesAt, `${code}|${index}|${at}`, () => new Map([...placementsAt(code, index, at)].map(([key, placed]) => [key, placed.box]))), wanted = keys && new Set(keys);
      return new Map(wanted ? [...all].filter(([key]) => wanted.has(key)) : all);
    },
    placements: placementsAt,
    close() {
      boot.clearBuild(); applied = null; setCursor('previewVariant', null);
      for (const kept of [played, scenes, framedParts, boxesAt, framings, sampled]) kept.clear();
      Object.assign(ST, saved);
    },
  };
}
