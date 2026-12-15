import * as THREE from 'three';
import { at, must } from './checked.js';
import { FRAME_CONTEXT_KIND, frameContextInputFor, frameContextParts, type FrameContextSpec } from './frame-context.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { activeBuild } from './sequence.js';
import { effectiveDimensionValues } from './dimensions.js';
import { descendantParts, effPose, effRotationChain } from './instance.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { setEntryAtoms } from './carts.js';
import { narrationCopyOffset, narrationDuplicateTarget, sampleTimelineState, stepTimelineKey, timelineRecord, sequenceSmartObjects, smartObjectTarget, type NarrationDuplicatePattern, type TimelineSequence, type TimelineState } from './stage-timeline.js';
import type { BuilderRegistryEntry } from './state.js';
import { joinSourceMaterialBuckets, leaveMaterialBuckets } from './materials.js';

interface GeometryWindow { min: readonly number[]; max: readonly number[] }
const WINDOW_EPS = 1e-7, MAX_NARRATION_DUPLICATE_MESHES = 2048;

export function geometryWindow(source: THREE.BufferGeometry, placement: THREE.Matrix4, box: GeometryWindow): THREE.BufferGeometry {
  if (!source.hasAttribute('position')) return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  const attributes = Object.entries(source.attributes);
  const position = source.getAttribute('position');
  const index = source.getIndex();
  const output = new Map(attributes.map(([name]) => [name, [] as number[]]));
  type Vertex = { point: number[]; values: number[][] };
  const vertex = (i: number): Vertex => ({
    point: new THREE.Vector3(position.getX(i), position.getY(i), position.getZ(i)).applyMatrix4(placement).toArray(),
    values: attributes.map(([, a]) => Array.from({ length: a.itemSize }, (_, c) => a.getComponent(i, c))),
  });
  const mix = (a: Vertex, b: Vertex, t: number): Vertex => ({ point: a.point.map((n, i) => n + ((b.point[i] ?? 0) - n) * t), values: a.values.map((v, k) => v.map((n, i) => n + ((b.values[k]?.[i] ?? 0) - n) * t)) });
  const geometry = new THREE.BufferGeometry(), triangles: { points: THREE.Vector3[]; material: number }[] = [];
  let count = 0;
  for (const group of source.groups.length ? source.groups : [{ start: 0, count: index?.count ?? position.count, materialIndex: 0 }]) {
    const start = count;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      let polygon = [0, 1, 2].map(k => vertex(index ? index.getX(i + k) : i + k));
      triangles.push({ points: polygon.map(v => new THREE.Vector3().fromArray(v.point)), material: group.materialIndex ?? 0 });
      for (let axis = 0; axis < 3 && polygon.length; axis++) for (const side of [0, 1]) {
        const plane = (side ? box.max : box.min)[axis] ?? 0;
        const inside = (p: Vertex) => side ? (p.point[axis] ?? 0) <= plane : (p.point[axis] ?? 0) >= plane;
        const clipped: Vertex[] = [];
        for (let k = 0; k < polygon.length; k++) {
          const a = must(polygon[k], 'required scene asset value');
          const b = must(polygon[(k + 1) % polygon.length], 'required scene asset value');
          const aIn = inside(a);
          const bIn = inside(b);
          if (aIn) clipped.push(a);
          if (aIn !== bIn) clipped.push(mix(a, b, (plane - (a.point[axis] ?? 0)) / ((b.point[axis] ?? 0) - (a.point[axis] ?? 0))));
        }
        polygon = clipped;
      }
      for (let k = 1; k < polygon.length - 1; k++) for (const v of [must(polygon[0], 'v'), must(polygon[k], 'v'), must(polygon[k + 1], 'v')]) {
        attributes.forEach(([name], idx) => must(output.get(name), 'v').push(...must(v.values[idx], 'v')));
        count++;
      }
    }
    if (count > start) geometry.addGroup(start, count - start, group.materialIndex);
  }
  const inverse = placement.clone().invert();
  const normalMatrix = new THREE.Matrix3().setFromMatrix4(placement).transpose();
  const bounds = new THREE.Box3();
  for (const t of triangles) for (const p of t.points) bounds.expandByPoint(p);
  type SectionEdge = { a: THREE.Vector3; b: THREE.Vector3; material: number };
  for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
    const plane = at(side ? box.max : box.min, axis);
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const normal = new THREE.Vector3().setComponent(axis, 1);
    if (plane <= bounds.min.getComponent(axis) + WINDOW_EPS || plane >= bounds.max.getComponent(axis) - WINDOW_EPS) continue;
    const edges: SectionEdge[] = [], splits = [at(box.min, u), at(box.max, u)];
    for (const triangle of triangles) {
      const hits: THREE.Vector3[] = [];
      for (let k = 0; k < 3; k++) {
        const a = at(triangle.points, k);
        const b = at(triangle.points, (k + 1) % 3);
        const da = a.getComponent(axis) - plane;
        const db = b.getComponent(axis) - plane;
        if (Math.abs(da) <= WINDOW_EPS && !hits.some(p => p.distanceToSquared(a) < WINDOW_EPS ** 2)) hits.push(a.clone());
        if (da * db < 0) {
          const p = a.clone().lerp(b, da / (da - db));
          if (!hits.some(q => q.distanceToSquared(p) < WINDOW_EPS ** 2)) hits.push(p);
        }
      }
      if (hits.length !== 2) continue;
      const n = at(triangle.points, 1).clone().sub(at(triangle.points, 0)).cross(at(triangle.points, 2).clone().sub(at(triangle.points, 0)));
      const tangent = normal.clone().cross(n);
      let [a, b] = [at(hits, 0), at(hits, 1)];
      if (b.clone().sub(a).dot(tangent) < 0) [a, b] = [b, a];
      const du = b.getComponent(u) - a.getComponent(u);
      if (Math.abs(du) < WINDOW_EPS) continue;
      edges.push({ a, b, material: triangle.material });
      splits.push(a.getComponent(u), b.getComponent(u));
      const dv = b.getComponent(v) - a.getComponent(v);
      if (Math.abs(dv) > WINDOW_EPS) for (const limit of [at(box.min, v), at(box.max, v)]) {
        const t = (limit - a.getComponent(v)) / dv;
        if (t > 0 && t < 1) splits.push(a.getComponent(u) + du * t);
      }
    }
    const us = [...new Set(splits.filter(x => x >= at(box.min, u) && x <= at(box.max, u)))].sort((a, b) => a - b);
    const val = (e: SectionEdge, x: number) => e.a.getComponent(v) + (e.b.getComponent(v) - e.a.getComponent(v)) * (x - e.a.getComponent(u)) / (e.b.getComponent(u) - e.a.getComponent(u));
    for (let i = 1; i < us.length; i++) {
      const lo = at(us, i - 1), hi = at(us, i);
      if (hi - lo < WINDOW_EPS) continue;
      const mid = (lo + hi) / 2;
      const cross = edges.filter(e => mid > Math.min(e.a.getComponent(u), e.b.getComponent(u)) && mid < Math.max(e.a.getComponent(u), e.b.getComponent(u))).sort((a, b) => val(a, mid) - val(b, mid));
      if (cross.reduce((s, e) => s + Math.sign(e.b.getComponent(u) - e.a.getComponent(u)), 0)) continue;
      let winding = 0, lower: SectionEdge | undefined;
      for (const edge of cross) {
        const was = winding;
        winding += Math.sign(edge.b.getComponent(u) - edge.a.getComponent(u));
        if (!was && winding) lower = edge;
        if (!was || winding || !lower || Math.min(val(edge, mid), at(box.max, v)) - Math.max(val(lower, mid), at(box.min, v)) < WINDOW_EPS) continue;
        const pt = (x: number, y: number) => new THREE.Vector3().setComponent(axis, plane).setComponent(u, x).setComponent(v, y);
        const a = pt(lo, Math.max(val(lower, lo), at(box.min, v)));
        const b = pt(hi, Math.max(val(lower, hi), at(box.min, v)));
        const c = pt(hi, Math.min(val(edge, hi), at(box.max, v)));
        const d = pt(lo, Math.min(val(edge, lo), at(box.max, v)));
        const start = count;
        const localNormal = normal.clone().multiplyScalar(side ? 1 : -1).applyMatrix3(normalMatrix).normalize();
        for (const point of side ? [a, b, c, a, c, d] : [a, c, b, a, d, c]) {
          const local = point.clone().applyMatrix4(inverse);
          for (const [name, attr] of attributes) {
            let values: number[];
            if (name === 'position') values = local.toArray();
            else if (name === 'normal') values = localNormal.toArray();
            else values = Array.from({ length: attr.itemSize }, (_, k) => attr.getComponent(0, k));
            must(output.get(name), 'window attribute').push(...values);
          }
          count++;
        }
        geometry.addGroup(start, count - start, lower.material);
      }
    }
  }
  attributes.forEach(([name, a]) => geometry.setAttribute(name, new THREE.Float32BufferAttribute(must(output.get(name), 'v'), a.itemSize)));
  if (geometry.hasAttribute('normal')) geometry.normalizeNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

let registryRevision = 0;
export const narrationDuplicateRegistryRevision = () => registryRevision;
export const narrationDuplicateVisibleInStage = (entry: Pick<BuilderRegistryEntry, 'narrationOnly' | 'narrationStageId' | 'sceneAsset'> | null | undefined, stageId: string | null | undefined) =>
  !entry?.narrationOnly || (!!stageId && (!!entry.sceneAsset || entry.narrationStageId === stageId));

const disposeMaterial = (m: THREE.Material | THREE.Material[]) => (Array.isArray(m) ? m : [m]).forEach(i => i.dispose());

function removeNarrationRegistryEntries() {
  const targets = [...MODEL_STATE.registry.entries()].filter(([, e]) => e.narrationPatternId).map(([k]) => k);
  if (targets.length) registryRevision++;
  for (const key of targets) {
    MODEL_STATE.registry.get(key)?.meshes.forEach(mesh => {
      mesh.parent?.remove(mesh);
      leaveMaterialBuckets(mesh);
      if (mesh.material) disposeMaterial(mesh.material);
      if (mesh.userData.narrationOwnedGeometry) mesh.geometry.dispose();
    });
    MODEL_STATE.registry.delete(key);
  }
}

export function sourceKeys(seq: TimelineSequence, stageId: string, pattern: NarrationDuplicatePattern) {
  const addReal = (out: Set<string>, key: string) => {
    if (MODEL_STATE.registry.has(key) && !MODEL_STATE.registry.get(key)?.narrationPatternId) out.add(key);
  };
  const addTarget = (out: Set<string>, target: string, atoms?: Map<string, { members?: string[] }>) => {
    const base = String(target || '').split('#')[0];
    if (!base) return;
    if (MODEL_STATE.registry.has(base)) {
      addReal(out, base);
      return;
    }
    const atom = atoms?.get(base);
    if (atom) {
      (atom.members || []).forEach(k => addReal(out, k));
      return;
    }
    descendantParts(base).forEach(k => addReal(out, k));
  };
  if (pattern.sourceTarget.startsWith('set|')) {
    const setId = pattern.sourceTarget.slice(4);
    const out = new Set<string>();
    const segments = seq.stageTimelines?.[stageId]?.segments || [];
    const created = segments.filter(s => s.stepKey === pattern.createdAtStepKey);
    const atoms = new Map((seq.groups || []).map(g => [g.id, g]));
    for (const seg of created.length ? created : segments) for (const set of (seg as unknown as { sets?: { id?: string; members?: string[] }[] }).sets || [])
      if (String(set.id || '') === setId) (Array.isArray(set.members) ? set.members : setEntryAtoms(seq, set, seg.stepKey)).forEach(m => addTarget(out, m, atoms));
    return [...out].sort();
  }
  if (pattern.sourceTarget === 'stage-built') {
    let last = -1;
    seq.steps.forEach((s, i) => { if (String(s.stageId || '') === stageId) last = i; });
    if (last < 0) return [];
    const out = new Set<string>();
    (sampleTimelineState(seq, last, 1)?.visible || []).forEach(t => addTarget(out, t));
    return [...out].sort();
  }
  const direct = MODEL_STATE.registry.get(pattern.sourceTarget);
  return direct && !direct.narrationPatternId ? [pattern.sourceTarget] : descendantParts(pattern.sourceTarget).filter(k => !MODEL_STATE.registry.get(k)?.narrationPatternId);
}

function bakedSourceTransform(mesh: THREE.Mesh, key: string, state: TimelineState) {
  const cellVi = mesh.userData.cellVi != null ? Number(mesh.userData.cellVi) : null;
  const pose = effPose(state, key, cellVi), seat = mesh.userData.seat || mesh.position;
  const position = new THREE.Vector3(Number(seat.x || 0), Number(seat.y || 0), Number(seat.z || 0));
  const rotation = new THREE.Quaternion();
  effRotationChain(state, key, cellVi).forEach(item => {
    position.sub(item.pivot).applyQuaternion(item.quaternion).add(item.pivot);
    rotation.multiply(item.quaternion);
  });
  position.add(new THREE.Vector3(...pose));
  return { position, quaternion: rotation.multiply(mesh.userData.baseQuat instanceof THREE.Quaternion ? mesh.userData.baseQuat : mesh.quaternion) };
}

function patternLabel(seq: TimelineSequence, stageId: string, pattern: NarrationDuplicatePattern, keys: string[]) {
  if (pattern.sourceTarget === 'stage-built') return 'Temporary duplicate · ' + (seq.stageTimelines?.[stageId]?.label || 'stage build') + ' ×' + pattern.copies;
  const group = seq.groups?.find(i => i.id === pattern.sourceTarget);
  const first = keys[0] !== undefined ? MODEL_STATE.registry.get(keys[0]) : undefined;
  const subject = String(group?.name || first?.name || first?.comp || pattern.sourceTarget);
  return pattern.kind === 'context' ? 'Context · ' + subject : 'Temporary duplicate · ' + subject + ' ×' + pattern.copies;
}
function clonePatternMeshes(seq: TimelineSequence, stageId: string, pattern: NarrationDuplicatePattern, state: TimelineState, keys: string[], window?: GeometryWindow) {
  const target = narrationDuplicateTarget(pattern.id);
  const meshes: THREE.Mesh[] = [];
  const members = new Set<number>();
  for (const sourceKey of keys) {
    const entry = MODEL_STATE.registry.get(sourceKey);
    if (!entry) continue;
    for (const source of entry.meshes) {
      const cellVi = source.userData.cellVi != null ? Number(source.userData.cellVi) : entry.vi;
      if (cellVi != null) members.add(cellVi);
      const destinations = pattern.destinations?.filter(p => p.source === sourceKey);
      const placements = destinations?.map(p => {
        const t = MODEL_STATE.registry.get(p.target);
        const m = t?.meshes.find(m => (m.userData.cellVi ?? t.vi) === cellVi) ?? (t?.meshes.length === 1 ? t.meshes[0] : undefined);
        return m ? bakedSourceTransform(m, sourceKey, state) : null;
      }) ?? Array.from({ length: pattern.copies }, (_, i) => {
        const b = bakedSourceTransform(source, sourceKey, state);
        b.position.add(new THREE.Vector3(...narrationCopyOffset(pattern, i + 1)));
        return b;
      });
      for (const baked of placements) {
        if (!baked) continue;
        const mesh = source.clone(false);
        mesh.material = Array.isArray(source.material) ? source.material.map(m => m.clone()) : source.material.clone();
        mesh.position.copy(baked.position);
        mesh.quaternion.copy(baked.quaternion);
        if (window) {
          mesh.geometry = geometryWindow(source.geometry, new THREE.Matrix4().compose(mesh.position, mesh.quaternion, mesh.scale), window);
          if (!mesh.geometry.getAttribute('position').count) {
            mesh.geometry.dispose();
            disposeMaterial(mesh.material);
            continue;
          }
        }
        const srcs = Array.isArray(source.material) ? source.material : [source.material];
        const copies = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        joinSourceMaterialBuckets(srcs.map((m, k) => [m, copies[k] as THREE.Material]));
        mesh.visible = false;
        mesh.userData = { ...source.userData, partKey: target, narrationSourceKey: sourceKey, ...(window ? { narrationOwnedGeometry: true } : {}), narrationPatternId: pattern.id, seat: mesh.position.clone(), baseQuat: mesh.quaternion.clone(), faceHighlightOverlays: [], faceAppearanceOverlays: [], spun: false, timelineRotated: false };
        source.parent?.add(mesh);
        meshes.push(mesh);
      }
    }
  }
  const name = patternLabel(seq, stageId, pattern, keys);
  MODEL_STATE.registry.set(target, { meshes, members: members.size ? members : undefined, name, narrationOnly: true, ...(pattern.buildCells ? { buildCells: pattern.buildCells } : {}), narrationStageId: stageId, narrationPatternId: pattern.id, narrationSourceKeys: keys.slice() });
  registryRevision++;
  return meshes.length;
}

export function syncNarrationDuplicateRegistry(seq: TimelineSequence | null | undefined = SEQUENCE_STATE.SEQ) {
  removeNarrationRegistryEntries();
  const result = { patterns: 0, meshes: 0, errors: [] as string[] };
  if (!seq) {
    setModel('narrationDuplicateErrors', []);
    return result;
  }
  for (const stageId of seq.stageOrder || Object.keys(seq.stageTimelines || {})) {
    const stage = seq.stageTimelines?.[stageId];
    if (!stage) continue;
    for (const pattern of stage.narrationDuplicates || []) {
      const stepIndex = seq.steps.findIndex((s, i) => stepTimelineKey(s, i) === pattern.createdAtStepKey);
      const keys = sourceKeys(seq, stageId, pattern);
      const record = stepIndex >= 0 ? timelineRecord(seq, stepIndex) : null;
      if (!keys.length) {
        result.errors.push('Narration duplicate ' + pattern.id + ' cannot resolve ' + pattern.sourceTarget);
        continue;
      }
      if (!record || record.stageId !== stageId) {
        result.errors.push('Narration duplicate ' + pattern.id + ' has no creation step in ' + stageId);
        continue;
      }
      const sources = new Set(keys);
      (pattern.standsFor || []).forEach(token => {
        const entry = MODEL_STATE.registry.get(token);
        if (!entry || entry.narrationOnly) result.errors.push('Narration duplicate ' + pattern.id + ' stands for ' + token + ', which is not a real occurrence');
        else if (sources.has(token)) result.errors.push('Narration duplicate ' + pattern.id + ' stands for ' + token + ', which is one of the parts it is rendered from');
      });
      const projected = keys.reduce((sum, k) => sum + (MODEL_STATE.registry.get(k)?.meshes.length || 0) * pattern.copies, 0);
      if (!projected) {
        result.errors.push('Narration duplicate ' + pattern.id + ' has no renderable source meshes');
        continue;
      }
      if (result.meshes + projected > MAX_NARRATION_DUPLICATE_MESHES) {
        result.errors.push('Narration duplicate ' + pattern.id + ' exceeds the ' + MAX_NARRATION_DUPLICATE_MESHES + ' mesh safety limit');
        continue;
      }
      let window: GeometryWindow | undefined;
      if (pattern.clip) {
        const owner = sequenceSmartObjects(seq).find(o => smartObjectTarget(o.record) === pattern.clip && o.record.kind === FRAME_CONTEXT_KIND);
        if (!owner) {
          result.errors.push('Context ' + pattern.id + ' cannot resolve its window ' + pattern.clip);
          continue;
        }
        const spec = owner.record.context as FrameContextSpec;
        const config = { ...(CONFIGURATION_STATE.treeCfg || {}), ...(activeBuild()?.config || {}) } as Record<string, string>;
        const size = effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, config);
        const input = frameContextInputFor(spec, config);
        if (!input) continue;
        window = frameContextParts({ ...input, build_x: Number(size['build_x'] ?? 250), build_y: Number(size['build_y'] ?? 250) }, spec).region;
      }
      const count = clonePatternMeshes(seq, stageId, pattern, record.bridgeStart, keys, window);
      if (!count) {
        MODEL_STATE.registry.delete(narrationDuplicateTarget(pattern.id));
        result.errors.push(pattern.clip ? 'Context ' + pattern.id + ' has no source triangles in its window' : 'Narration duplicate ' + pattern.id + ' has no renderable source placements');
        continue;
      }
      result.meshes += count;
      result.patterns++;
    }
  }
  setModel('narrationDuplicateErrors', result.errors.slice());
  if (result.errors.length) console.warn('[builder] narration duplicate runtime skipped invalid patterns', result.errors);
  return result;
}

export function narrationStepStandsFor(seq: TimelineSequence | null | undefined, index: number, include: (key: string) => boolean = () => true): string[] {
  const step = seq?.steps[index];
  if (!seq || !step) return [];
  const key = stepTimelineKey(step, index);
  const stage = seq.stageTimelines?.[String(step.stageId)];
  return [...new Set((stage?.narrationDuplicates ?? []).filter(p => p.createdAtStepKey === key).flatMap(p => p.standsFor ?? []))].filter(include);
}

export function narrationCalloutRows(seq: TimelineSequence | null | undefined, index: number, nameOf: (key: string) => string = () => '', configured: (key: string) => boolean = () => true) {
  const step = seq?.steps?.[index] as { stageId?: string } | undefined;
  if (!seq || !step) return [];
  const key = stepTimelineKey(seq.steps[index], index);
  const stage = step.stageId ? seq.stageTimelines?.[step.stageId] : undefined;
  const segment = (stage?.segments || []).find(i => i.stepKey === key) as unknown as { sets?: { id?: string; name?: string }[] } | undefined;
  const rows: { count: string; name: string; keys: string[] }[] = [];
  for (const pattern of stage?.narrationDuplicates || []) {
    if (pattern.createdAtStepKey !== key) continue;
    const target = narrationDuplicateTarget(pattern.id);
    if (!configured(target)) continue;
    const set = pattern.sourceTarget.startsWith('set|') ? (segment?.sets || []).find(i => String(i.id) === pattern.sourceTarget.slice(4)) : undefined;
    const named = /^(\d+)x\s+(.+)$/.exec(String(set?.name || ''));
    const name = named ? String(named[2]) : (String(set?.name || '') || nameOf(target));
    if (name) rows.push({ count: pattern.copies + 'x', name, keys: [target] });
  }
  return rows;
}
