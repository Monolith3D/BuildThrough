import fs from 'node:fs';
import path from 'node:path';
import { builderImport, builderThreeUrl, loadCore } from './studio_checkout.ts';
import { ensureNodePluginsLoaded } from '../plugin_runtime.ts';
import { projectFolder } from '../dataset_documents.ts';
import { manifestParts as listManifestParts } from '../json_value.ts';
import { DERIVED_DIR, folderName } from '../project_files.ts';
import { at as itemAt, numAt } from '../checked.ts';
import { FOV_DEGREES, ISO, REFERENCE_TAN_HALF_V, boundsOfPoints, dot, norm, rotate, sub, unit, unrotate, type Vec3 } from './camera_frame.ts';
import type { BufferGeometry } from 'three';
import type { TimelineState, TimelineStep } from '../../core/stage-timeline.ts';
import type { CameraView } from '../../core/view-link.ts';
export { ISO, dot, norm, rotate, sub, unit, unrotate };
export type { Vec3 };

type Json = Record<string, unknown>;
export type Quat = [number, number, number, number];
export type CameraProjection = 'perspective' | 'orthographic';
type MoveKind = 'bridge' | 'stage-cut' | 'chain-cut';
export interface CameraStop {
  index: number;
  key: string;
  title: string;
  stageId: string;
  arrival: MoveKind;
  bridgeMs: number;
  world: Quat;
  view: { r: Quat; z: number; f: boolean } | null;
  projection?: CameraProjection;
  target: Vec3;
  eye: Vec3;
  distance: number;
  frameHeight: number;
  focus: readonly string[];
  unmeasured: readonly string[];
  visibleStart: readonly string[];
  visibleFinish: readonly string[];
}
export interface MeshPlacements {
  box: [Vec3, Vec3];
  meshes: { geomId: string; matrix: number[]; inverse: number[] }[];
  solids: Vec3[][]
}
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
  moving(code: string, index: number): string[];
  motionKey(code: string, index: number, keys?: readonly string[]): string | null;
  boxes(code: string, index: number, at: 0 | 1, keys?: readonly string[]): Map<string, [Vec3, Vec3]>;
  placements(code: string, index: number, at: number, keys?: readonly string[]): Map<string, MeshPlacements>;
  close(): void;
}

export async function cameraRig(codeRoot: string, dataRoot: string, project: string, document: Json, onRead?: (file: string) => void): Promise<CameraRig> {
  const [{ bootHeadlessBuilder }, THREE, core] = await Promise.all([
    builderImport<typeof import('./headless_builder.ts')>('server/frames/headless_builder.ts', codeRoot),
    import(builderThreeUrl(codeRoot)) as Promise<typeof import('three')>,
    loadCore(codeRoot, [
      'state.js', 'state-model.js', 'state-sequence.js', 'state-cursor.js', 'state-surfaces.js', 'state-player.js',
      'stage-timeline.js', 'view-link.js', 'sequence.js', 'consumer-fit.js', 'camera-fit.js', 'orient-apply.js',
      'consumer-player.js', 'constants.js', 'scoped-operations.js', 'step-chain.js', 'placement.js', 'phase-surfaces.js',
      'narration-duplicates.js', 'matrix-selection-domain.js', 'state-matrix.js', 'util.js', 'build-lanes.js',
    ]),
  ]);
  const [
    { ST }, { MODEL_STATE }, { SEQUENCE_STATE, setSequence }, { setCursor }, { setSurfaces }, { setPlayer },
    { timelineRecord, timelineBridgeDuration, narrationDuplicateTarget, timelineRecordTracks, sequenceSmartObjects, smartObjectTarget, smartStepStateTiming }, { resolveStepView },
    { stepAffectsVariant, consumerPreviewVariant, variantInBuild, meshInBuild, stepMotionInvolved }, { inFocus, focusFitSamples, stepFraming }, { orthographicAt },
    { applyVariantOrient }, { applyConsumerState }, { FIT_M, STATIC_FACE_FIT_M }, { stepHasResolvedFaceHighlights }, { chainPredecessorIndex }, { effectiveMatrixMm },
    { surfacePathWithheld }, { syncNarrationDuplicateRegistry, sourceKeys }, { cellsSelected }, { MATRIX_STATE }, { inVar, visIn, buildOverrides }, { buildOverrideTokenMatches },
  ] = core;

  Object.assign(globalThis, { location: (globalThis as { location?: unknown }).location ?? { search: '?builder=1', pathname: '/builder.html' } });
  await ensureNodePluginsLoaded({ builderRoot: codeRoot });
  const boot = bootHeadlessBuilder(project, { sequenceDoc: document, root: dataRoot, projectDir: projectFolder(dataRoot, project), ...(onRead ? { onRead } : {}) });
  const seq = SEQUENCE_STATE.SEQ;
  if (!seq) throw new Error('the ' + project + ' sequence did not load');
  const steps = seq.steps, camera = new THREE.PerspectiveCamera(FOV_DEGREES, 4 / 3, 0.1, 8000);
  const saved = { camera: ST.camera, cameraP: ST.cameraP, pivot: ST.pivot, spreadRoot: ST.spreadRoot, fitAspect: ST.fitAspect, coverRender: ST.coverRender, controls: ST.controls, canvas: ST.canvas, fitPass: ST.fitPass };
  const pivot = new THREE.Group(), spreadRoot = new THREE.Group();
  pivot.rotation.x = -Math.PI / 2;
  pivot.add(spreadRoot);
  Object.assign(ST, {
    camera, cameraP: camera, fitAspect: 4 / 3, coverRender: false, pivot, spreadRoot, fitPass: false, canvas: { clientWidth: 960, clientHeight: 720 }, controls: {
      target: new THREE.Vector3(), update() {
        return;
      }
    }
  });
  setSurfaces('configOn', false);
  setPlayer('unison', null);

  const bboxFile = path.join(projectFolder(dataRoot, project), DERIVED_DIR, folderName('boundingBoxes'));
  const boxGeometry = new Map<string, BufferGeometry>(), geometryIds = new Map<unknown, string>();
  onRead?.(bboxFile);
  if (fs.existsSync(bboxFile)) {
    const parsed = JSON.parse(fs.readFileSync(bboxFile, 'utf8')) as { geometries?: Record<string, { bounds?: number[][] }> };
    for (const [id, row] of Object.entries(parsed.geometries ?? {})) {
      const b = row.bounds;
      const coords = Array.isArray(b) && b.length === 2 ? [...(b[0] ?? []).slice(0, 3), ...(b[1] ?? []).slice(0, 3)] : [];
      if (coords.length !== 6 || !coords.every(v => typeof v === 'number' && Number.isFinite(v))) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
      geometry.computeBoundingBox();
      boxGeometry.set(id, geometry);
      if (geometry.boundingBox) geometryIds.set(geometry.boundingBox, id);
    }
  }
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  type ManifestPartEntry = NonNullable<typeof boot.manifest[string]['parts']>[number];
  const manifestParts = new Map<string, ManifestPartEntry>();
  for (const part of listManifestParts(boot.manifest) as unknown as ManifestPartEntry[]) if (part.occId && !manifestParts.has(String(part.occId))) manifestParts.set(String(part.occId), part);
  MODEL_STATE.registry.forEach(entry => {
    const part = manifestParts.get(String(entry.occId || ''));
    const geometry = boxGeometry.get(String(entry.geomId || ''));
    if (!part || !geometry || !Array.isArray(part.m) || part.m.length !== 16) return;
    matrix.fromArray(effectiveMatrixMm(part)).transpose().decompose(position, quaternion, scale);
    for (const mesh of entry.meshes) {
      mesh.geometry = geometry;
      mesh.position.copy(position);
      mesh.quaternion.copy(quaternion);
      mesh.scale.copy(scale);
      mesh.userData['seat'] = mesh.position.clone();
    }
  });
  MODEL_STATE.cells.forEach(cell => { if (cell.group) spreadRoot.add(cell.group); });
  syncNarrationDuplicateRegistry(seq);
  pivot.updateMatrixWorld(true);

  const codes = boot.configs.map(config => boot.codeOf(config));
  let applied: string | null = null;
  const enter = (code: string): number => {
    if (applied !== code) {
      setCursor('previewVariant', null);
      boot.applyCode(code);
      applied = code;
    }
    const vi = consumerPreviewVariant();
    setCursor('previewVariant', vi);
    return vi;
  };
  const bare = (key: unknown): string => String(key).split('#')[0] || '';
  const partOfBuild = (key: string, vi: number): boolean => !!MODEL_STATE.registry.get(key) && variantInBuild(key, vi);
  const inVariant = (key: string, vi: number): boolean => {
    const e = MODEL_STATE.registry.get(key);
    return !!e && variantInBuild(key, vi) && inVar(e, vi);
  };
  const visibleOf = (state: TimelineState | undefined, vi: number): string[] => [...new Set((state?.visible ?? []).map(bare))].filter(key => partOfBuild(key, vi)).sort();
  const once = <T>(kept: Map<string, T>, id: string, read: () => T): T => {
    let known = kept.get(id);
    if (known === undefined) kept.set(id, known = read());
    return known;
  };
  const played = new Map<string, boolean>();
  const scenes = new Map<string, { start: readonly string[]; finish: readonly string[]; moving?: readonly string[] }>();
  const framedParts = new Map<string, { focus: readonly string[]; unmeasured: readonly string[] }>();
  const boxesAt = new Map<string, Map<string, [Vec3, Vec3]>>();
  const plays = (code: string, index: number): boolean => once(played, `${code}|${index}`, () => !!steps[index] && stepAffectsVariant(steps[index], enter(code)));
  const shownOf = (code: string, index: number) => once(scenes, `${code}|${index}`, () => {
    const vi = enter(code);
    const record = timelineRecord(seq, index);
    return { start: visibleOf(record?.start, vi), finish: visibleOf(record?.finish, vi) };
  });
  const hasFinite = (pts: ArrayLike<number>): boolean => {
    for (let i = 0; i + 2 < pts.length; i += 3) if (Number.isFinite(itemAt(pts, i)) && Number.isFinite(itemAt(pts, i + 1)) && Number.isFinite(itemAt(pts, i + 2))) return true;
    return false;
  };
  const measurable = (key: string): boolean => !!MODEL_STATE.registry.get(key)?.meshes.some(mesh => !!mesh.geometry.getAttribute('position'));

  const copies = Object.entries(seq.stageTimelines ?? {}).flatMap(([stageId, stage]) => (stage.narrationDuplicates ?? []).map(pattern => ({ id: String(pattern.id), target: narrationDuplicateTarget(pattern.id), cells: pattern.buildCells, stageId, pattern })));
  const copySources = new Map<string, string[]>(), copiesShown = new Map<string, typeof copies>();
  const unmeasuredCopies = (code: string, index: number): string[] => {
    const shown = once(copiesShown, String(index), () => {
      const record = timelineRecord(seq, index);
      const vis = new Set([...(record?.start.visible ?? []), ...(record?.finish.visible ?? [])].map(bare));
      return copies.filter(c => vis.has(c.target));
    });
    if (!shown.length) return [];
    const vi = enter(code), config = boot.byCode.get(code) ?? {};
    return shown.filter(copy => cellsSelected(copy.cells, config) && once(copySources, copy.id, () => sourceKeys(seq, copy.stageId, copy.pattern)).some(key => partOfBuild(key, vi))
      && !MODEL_STATE.registry.get(copy.target)?.meshes.some(mesh => (mesh.userData['cellVi'] == null || mesh.userData['cellVi'] === vi) && meshInBuild(copy.target, mesh) && mesh.geometry.hasAttribute('position'))).map(c => c.id);
  };

  const framings = new Map<string, Pick<CameraStop, 'world' | 'view' | 'projection' | 'target' | 'eye' | 'distance'>>();
  const sampled = new Map<string, { pts: number[]; frame: InstanceType<typeof THREE.Matrix4> }>();
  const patch = <K extends keyof TimelineStep>(step: TimelineStep, key: K, restore: (() => void)[], next: TimelineStep[K] | undefined): void => {
    const had = Object.hasOwn(step, key), prev = step[key];
    if (next === undefined) delete step[key]; else step[key] = next;
    restore.push(() => { if (had && prev !== undefined) step[key] = prev; else delete step[key]; });
  };
  const stopAt = (code: string, index: number, previousPlayed: number | null, override?: StopOverride): CameraStop | null => {
    const vi = enter(code), step = steps[index];
    if (!step) return null;
    const record = timelineRecord(seq, index);
    const { start, finish } = shownOf(code, index);
    const restore: (() => void)[] = [];
    if (override && 'view' in override) {
      patch(step, 'views', restore, override.view === null ? undefined : { ...(step.views ?? {}), [String(vi)]: override.view as unknown as CameraView });
      if (override.view !== null) patch(step, 'orientationLink', restore, undefined);
    }
    if (override && 'focus' in override) patch(step, 'focus', restore, override.focus ?? undefined);
    if (restore.length) setSequence('seqRev', (SEQUENCE_STATE.seqRev || 0) + 1);
    try {
      const focused = !!override && 'focus' in override;
      const sampleKey = JSON.stringify([code, index, focused ? override.focus : step.focus]);
      const { focus, unmeasured } = once(framedParts, `${sampleKey}${focused}`, () => {
        const f = [...new Set([...start, ...finish])].filter(key => inFocus(key, index)).sort();
        return { focus: f, unmeasured: f.filter(key => !measurable(key)) };
      });
      const arrival: MoveKind = chainPredecessorIndex(steps, index, at => plays(code, at)) !== null ? 'chain-cut' : (!record || record.stageIndex === 0 || previousPlayed === null || String(steps[previousPlayed]?.stageId) !== String(step.stageId)) ? 'stage-cut' : 'bridge';
      const bridgeMs = arrival === 'bridge' ? timelineBridgeDuration(seq, index) : 0;
      const memoKey = restore.length ? null : JSON.stringify([index, code, focus.filter(key => start.includes(key)), focus.filter(key => finish.includes(key))]);
      const framed = (memoKey !== null ? framings.get(memoKey) : undefined) ?? (() => {
        setCursor('cur', index);
        setCursor('t', 0);
        applyVariantOrient(vi);
        const cell = MODEL_STATE.cells[vi]?.group;
        if (!cell) {
          pivot.updateMatrixWorld(true);
          return null;
        }
        const known = sampled.get(sampleKey);
        if (known) cell.updateWorldMatrix(true, false); else pivot.updateMatrixWorld(true);
        const frame = cell.matrixWorld.clone();
        let pts: ArrayLike<number>;
        if (known) {
          const delta = frame.clone().multiply(known.frame.clone().invert());
          const carried = [...known.pts];
          const v = new THREE.Vector3();
          for (let i = 0; i + 2 < carried.length; i += 3) v.fromArray(carried, i).applyMatrix4(delta).toArray(carried, i);
          pts = carried;
        } else {
          const arr = Array.from(focusFitSamples(index, vi).pts);
          sampled.set(sampleKey, { pts: arr, frame });
          pts = arr;
        }
        const view = resolveStepView(steps, index, vi);
        const r = Array.isArray(view) ? view : view?.r;
        const projection: CameraProjection = orthographicAt(index, vi) ? 'orthographic' : 'perspective';
        const resolved = r && r.length === 4 ? { r: r as Quat, z: !Array.isArray(view) && typeof view?.z === 'number' && view.z > 0 ? view.z : 1, f: !Array.isArray(view) && !!view?.f } : null;
        cell.updateWorldMatrix(true, false);
        const wq = cell.getWorldQuaternion(new THREE.Quaternion());
        const world: Quat = [wq.x, wq.y, wq.z, wq.w];
        let target: Vec3 = [0, 0, 0];
        let eye: Vec3 = [0, 0, 0];
        let distance = 0;
        if (hasFinite(pts)) {
          const framing = stepFraming(index, vi, stepHasResolvedFaceHighlights(step, MODEL_STATE.BUILD) ? STATIC_FACE_FIT_M : FIT_M);
          const toModel = cell.matrixWorld.clone().invert();
          const t = framing.target.clone().applyMatrix4(toModel);
          const e = framing.pos.clone().applyMatrix4(toModel);
          target = [t.x, t.y, t.z];
          eye = [e.x, e.y, e.z];
          distance = framing.pos.distanceTo(framing.target);
        }
        const value = { world, view: resolved, projection, target, eye, distance };
        if (memoKey !== null) framings.set(memoKey, value);
        return value;
      })();
      return framed ? { index, key: String(step.key), title: String(step.title ?? ''), stageId: String(step.stageId ?? ''), arrival, bridgeMs, ...framed, frameHeight: 2 * framed.distance * REFERENCE_TAN_HALF_V, focus, unmeasured, visibleStart: start, visibleFinish: finish } : null;
    } finally {
      for (const undo of restore.reverse()) undo();
      if (restore.length) setSequence('seqRev', (SEQUENCE_STATE.seqRev || 0) + 1);
    }
  };

  const keyed = (step: TimelineStep | undefined): boolean => !!step && (Object.hasOwn(step, 'focus') || !!step.views);
  const held = (stop: CameraStop, prev: CameraStop | undefined): CameraStop => stop.arrival === 'chain-cut' && prev && !keyed(steps[stop.index])
    ? { ...stop, world: prev.world, view: prev.view, ...(prev.projection !== undefined ? { projection: prev.projection } : {}), target: prev.target, eye: prev.eye, distance: prev.distance, frameHeight: prev.frameHeight } : stop;
  const neighbours = (code: string, index: number): { prev: number | null; next: number | null } => {
    let prev: number | null = null, next: number | null = null;
    for (let at = index - 1; at >= 0; at--) if (plays(code, at)) {
      prev = at;
      break;
    }
    for (let at = index + 1; at < steps.length; at++) if (plays(code, at)) {
      next = at;
      break;
    }
    return { prev, next };
  };
  const landed = (code: string, index: number, override?: StopOverride): CameraStop | null => {
    const { prev } = neighbours(code, index);
    const stop = stopAt(code, index, prev, override);
    if (!stop || stop.arrival !== 'chain-cut' || prev === null || (override && ('view' in override || 'focus' in override)) || keyed(steps[index])) return stop;
    const before = landed(code, prev);
    return before ? held(stop, before) : stop;
  };
  const stepMotionCache = new Map<number, { rev: number; tokens: Map<string, string[]>; visF: Set<string>; hasBCell: boolean; smartTimed: string[]; hasDrivenSmart: boolean; authoredCells: Record<string, { parts?: Record<string, unknown> }> | null }>();
  const stepMotionInfo = (index: number) => {
    const rev = SEQUENCE_STATE.seqRev || 0, cached = stepMotionCache.get(index);
    if (cached && cached.rev === rev) return cached;
    const step = steps[index];
    const record = timelineRecord(seq, index);
    const tokenSets = new Map<string, Set<string>>();
    const addTokens = (keys: Iterable<string>): void => {
      for (const raw of keys) for (let h = raw.indexOf('#build:'); h >= 0; h = raw.indexOf('#build:', h + 1)) {
        const base = raw.slice(0, h);
        let set = tokenSets.get(base);
        if (!set) tokenSets.set(base, set = new Set());
        set.add(raw.slice(h + 1));
      }
    };
    for (const obj of [step?.bCell, step?.start?.pose, step?.finish?.pose, record?.start.pose, record?.start.rotation, record?.finish.pose, record?.finish.rotation]) if (obj) addTokens(Object.keys(obj));
    if (record) addTokens(timelineRecordTracks(record).map(t => t.target));
    const smartTimed: string[] = [];
    let hasDrivenSmart = false;
    if (record) for (const item of sequenceSmartObjects(seq)) {
      if (item.stageId !== record.stageId) continue;
      const target = smartObjectTarget(item.record);
      const timing = smartStepStateTiming(item.record.stepStates[record.segment.stepKey]);
      if (timing && timing.durationMs > 0) smartTimed.push(target);
      const instances = MODEL_STATE.registry.get(target)?.smartObject?.instances;
      if (instances) for (const inst of instances.values()) if ('drivenRotations' in inst && typeof (inst as { drivenRotations?: unknown }).drivenRotations === 'function') hasDrivenSmart = true;
    }
    const motion = step?.motion && typeof step.motion === 'object' ? step.motion as { v?: unknown; cells?: Record<string, { parts?: Record<string, unknown> }> } : null;
    const info = { rev, tokens: new Map([...tokenSets].map(([k, s]) => [k, [...s].sort()])), visF: new Set(step?.finish?.visible ?? []), hasBCell: !!step?.bCell && Object.keys(step.bCell).length > 0, smartTimed, hasDrivenSmart, authoredCells: motion && (motion.v === 1 || motion.v === 2) && motion.cells ? motion.cells : null };
    stepMotionCache.set(index, info);
    return info;
  };
  const meshMaskOf = (entry: NonNullable<ReturnType<typeof MODEL_STATE.registry.get>>, key: string, vi: number): string => {
    const out: number[] = [];
    for (let i = 0; i < entry.meshes.length; i++) {
      const mesh = entry.meshes[i];
      const cellVi = mesh?.userData['cellVi'] as unknown;
      if (mesh?.parent && (cellVi == null || cellVi === vi) && meshInBuild(key, mesh)) out.push(i);
    }
    return out.join(',');
  };
  let lastMoving: { code: string; index: number; rev: number; keys: string[] } | null = null;
  const movingOf = (code: string, index: number): string[] => {
    const rev = SEQUENCE_STATE.seqRev || 0;
    if (lastMoving && lastMoving.code === code && lastMoving.index === index && lastMoving.rev === rev) return lastMoving.keys;
    const vi = enter(code);
    const step = steps[index];
    const keys = step ? [...new Set(stepMotionInvolved(step, vi).map(bare).filter(key => partOfBuild(key, vi)))].sort() : [];
    return (lastMoving = { code, index, rev, keys }).keys;
  };
  const motionKey = (code: string, index: number, wantedKeys?: readonly string[]): string | null => {
    const step = steps[index];
    if (!step) return null;
    const vi = enter(code);
    const info = stepMotionInfo(index);
    const config = MODEL_STATE.BUILD?.config;
    const matrix = MATRIX_STATE.MAT;
    if (info.hasDrivenSmart || !config || !matrix) return null;
    const allMovers = movingOf(code, index), parts: string[] = [String(vi)];
    const activeSmart = info.smartTimed.filter(t => inVariant(t, vi));
    if (activeSmart.length) parts.push('s:' + activeSmart.join(','));
    const authored = info.authoredCells?.[String(vi)]?.parts;
    if (authored) parts.push('a:' + Object.keys(authored).filter(k => inVariant(k, vi)).join(','));
    const cells = info.hasBCell ? buildOverrides(step.bCell) : undefined;
    const moverSet = wantedKeys ? new Set(allMovers) : null;
    const checkedKeys = wantedKeys?.some(k => !moverSet?.has(k)) ? [...new Set([...allMovers, ...wantedKeys])].sort() : allMovers;
    for (const k of checkedKeys) {
      const entry = MODEL_STATE.registry.get(k);
      if (entry?.smartObject) return null;
      const mask = entry ? meshMaskOf(entry, k, vi) : '';
      const vis = visIn(step, info.visF, k, vi, cells) ? '1' : '0';
      const matched = (info.tokens.get(k) ?? []).filter(tok => buildOverrideTokenMatches(matrix, tok, config));
      const slot = MODEL_STATE.OCCURRENCE_SLOTS.get(k);
      const peers = slot && slot.length > 1 ? slot.filter(peer => {
        if (peer === k) return false;
        const pe = MODEL_STATE.registry.get(peer);
        return !!pe && inVar(pe, vi) && visIn(step, info.visF, peer, vi, cells) && meshMaskOf(pe, peer, vi).length > 0;
      }).join('&') : '';
      parts.push(`${k}:${mask}:${vis}${matched.length ? ':' + matched.join('&') : ''}${peers ? '~' + peers : ''}`);
    }
    if (wantedKeys) parts.push('w:' + [...wantedKeys].sort().join(','));
    return parts.join('|');
  };
  const placementsAt = (code: string, index: number, at: number, keys?: readonly string[]): Map<string, MeshPlacements> => {
    const vi = enter(code);
    const out = new Map<string, MeshPlacements>();
    const cell = MODEL_STATE.cells[vi]?.group;
    setCursor('cur', index);
    if (!cell) return out;
    const was = ST.fitPass;
    ST.fitPass = true;
    try {
      applyConsumerState(index, at);
      if (keys) cell.updateWorldMatrix(true, false); else pivot.updateMatrixWorld(true);
      const toModel = cell.matrixWorld.clone().invert();
      const p = new THREE.Vector3();
      const m = new THREE.Matrix4();
      const inv = new THREE.Matrix4();
      const readEntry = (entry: NonNullable<ReturnType<typeof MODEL_STATE.registry.get>>, key: string): void => {
        if (!partOfBuild(key, vi)) return;
        const meshes: MeshPlacements['meshes'] = [], solids: Vec3[][] = [];
        for (const mesh of entry.meshes) {
          const bb = mesh.geometry.boundingBox, cellVi = mesh.userData['cellVi'] as unknown;
          if (!mesh.visible || !mesh.parent || !bb || (cellVi != null && cellVi !== vi)) continue;
          if (keys) mesh.updateWorldMatrix(true, false);
          m.copy(mesh.matrixWorld).premultiply(toModel);
          const geomId = geometryIds.get(bb);
          if (geomId !== undefined) meshes.push({ geomId, matrix: m.toArray(), inverse: inv.copy(m).invert().toArray() });
          const solid: Vec3[] = [];
          for (let c = 0; c < 8; c++) {
            p.set(c & 1 ? bb.max.x : bb.min.x, c & 2 ? bb.max.y : bb.min.y, c & 4 ? bb.max.z : bb.min.z).applyMatrix4(m);
            if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) solid.push([p.x, p.y, p.z]);
          }
          if (solid.length) solids.push(solid);
        }
        const box = boundsOfPoints(solids.flat());
        if (box) out.set(key, { box, meshes, solids });
      };
      if (keys) for (const key of new Set(keys)) {
        const entry = MODEL_STATE.registry.get(key);
        if (entry) readEntry(entry, key);
      }
      else MODEL_STATE.registry.forEach(readEntry);
    } finally { ST.fitPass = was; }
    return out;
  };

  return {
    codes: () => [...codes], steps: () => steps as unknown as Json[], admits: plays, variant: enter, measurable, unmeasuredCopies, neighbours,
    stop: landed, placements: placementsAt, moving: (code, index) => [...movingOf(code, index)], motionKey,
    path(code) {
      const playedList = steps.map((_, i) => i).filter(i => plays(code, i));
      const out: CameraStop[] = [];
      playedList.forEach((index, pos) => {
        const stop = stopAt(code, index, pos ? numAt(playedList, pos - 1) : null);
        if (stop && stop.distance > 0) out.push(held(stop, out[out.length - 1]));
      });
      return out;
    },
    shipping(code) {
      const config = boot.byCode.get(code);
      return !!config && !surfacePathWithheld(boot.settings, 'builder.stage-preview', project, config);
    },
    scene(code, index) {
      const known = shownOf(code, index);
      known.moving ??= movingOf(code, index);
      return { start: [...known.start], finish: [...known.finish], moving: [...known.moving] };
    },
    boxes(code, index, at, keys) {
      const all = once(boxesAt, `${code}|${index}|${at}`, () => new Map([...placementsAt(code, index, at)].map(([key, placed]) => [key, placed.box])));
      const wanted = keys && new Set(keys);
      return new Map(wanted ? [...all].filter(([key]) => wanted.has(key)) : all);
    },
    close() {
      boot.clearBuild();
      applied = null;
      lastMoving = null;
      setCursor('previewVariant', null);
      for (const kept of [played, scenes, framedParts, boxesAt, framings, sampled, stepMotionCache]) kept.clear();
      Object.assign(ST, saved);
    },
  };
}
