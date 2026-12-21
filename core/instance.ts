import * as THREE from 'three';
import { buildOverrides, filterBuildScopedTargets, groupById, sani } from './util.js';
import { ST, type BuilderRegistryEntry } from './state.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE, modelSlotTarget } from './state-model.js';
import { at, must } from './checked.js';
import { sequenceUsesStageTimelines, timelineStepMovingTargets, type TimelineState, type TimelineStep } from './stage-timeline.js';
import { currentAssemblySource, type AssemblyGroups } from './assembly-source.js';
import { occurrenceSlotIndex, functionalParticipantRepresentative, type OccurrencePart } from './playback-ordering.js';
export { occurrenceSlotSignature } from './playback-ordering.js';

interface HierarchyCache {
  sequence: AssemblyGroups | null;
  registry: Map<string, BuilderRegistryEntry>;
  revision: number;
  occurrenceSlots: Map<string, readonly string[]> | null;
  groups: Map<string, { parent?: string | null }>;
  ancestors: Map<string, string[]>;
  descendants: Map<string, string[]> | null;
  atomGroups: Map<string, string[]> | null;
  memberships: Map<string, string[]>
}
let _pathGroupCache: { sequence: AssemblyGroups | null; registry: Map<string, BuilderRegistryEntry>; revision: number; index: Map<string, string> } | null = null;
let _hierarchyCache: HierarchyCache | null = null;

export const prep = (r: THREE.Object3D) => r.traverse(o => {
  if (o instanceof THREE.Mesh && o.material) {
    const mat = o.material as THREE.Material | THREE.Material[];
    o.material = Array.isArray(mat) ? mat.map(m => m.clone()) : mat.clone();
  }
});
export function addCell(vi: number, root: THREE.Object3D, target: { cells: Array<{ group: THREE.Object3D; root: THREE.Object3D }> } = MODEL_STATE) {
  prep(root);
  const cell = new THREE.Group();
  cell.add(root);
  ST.spreadRoot.add(cell);
  target.cells[vi] = { group: cell, root };
}

export const occPosKey = (part: OccurrencePart) => {
  if (part?.occId) return String(part.occId);
  const c = Array.isArray(part.c) ? part.c : [0, 0, 0], m = Array.isArray(part.m) ? part.m : [];
  const rot = [m[0], m[1], m[2], m[4], m[5], m[6]].map(v => Math.round((v || 0) * 100)).join(',');
  return sani(part?.comp || part?.componentId || part?.geomId || 'part') + '@' + c.map(v => Math.round((v || 0) * 10)).join(',') + '@' + rot;
};

export function indexOccurrenceSlots(registry: Map<string, BuilderRegistryEntry> = MODEL_STATE.registry, into: { OCCURRENCE_SLOTS: Map<string, readonly string[]>; OCCURRENCE_SLOT_REP: Map<string, string> } = modelSlotTarget()) {
  const index = occurrenceSlotIndex(registry || new Map());
  into.OCCURRENCE_SLOTS = index.slots;
  into.OCCURRENCE_SLOT_REP = index.representatives;
  return into.OCCURRENCE_SLOTS;
}

export const occurrenceSlotMembers = (key: string): string[] => {
  const m = MODEL_STATE.OCCURRENCE_SLOTS?.get(key);
  return m ? [...m] : [key];
};
export const occurrenceSlotRepresentative = (key: string) => MODEL_STATE.OCCURRENCE_SLOT_REP?.get(key) || key;
export function functionalParticipantKey(target: string, key: string) {
  const root = String(target || '').split('#')[0];
  return !root || MODEL_STATE.registry.has(root) ? occurrenceSlotRepresentative(key) : functionalParticipantRepresentative(root, occurrenceSlotRepresentative(key), ancestorsOf(key));
}
export function uniqueOccurrenceSlots(keys: string[] | null | undefined) {
  const seen = new Set<string>();
  return (keys || []).filter(k => {
    const rep = occurrenceSlotRepresentative(k);
    if (seen.has(rep)) return false;
    seen.add(rep);
    return true;
  });
}
export function claimOccurrenceSlot(owners: Map<string, string>, key: string, cellVi: number | null | undefined) {
  const token = occurrenceSlotRepresentative(key) + '@' + String(cellVi ?? '');
  const owner = owners.get(token);
  if (owner == null) {
    owners.set(token, key);
    return true;
  }
  return owner === key;
}

function hierarchyCache() {
  const sequence = currentAssemblySource();
  const registry = MODEL_STATE.registry;
  const revision = SEQUENCE_STATE.seqRev || 0;
  const occurrenceSlots = MODEL_STATE.OCCURRENCE_SLOTS || null;
  if (!_hierarchyCache || _hierarchyCache.sequence !== sequence || _hierarchyCache.registry !== registry || _hierarchyCache.revision !== revision || _hierarchyCache.occurrenceSlots !== occurrenceSlots)
    _hierarchyCache = { sequence, registry, revision, occurrenceSlots, groups: new Map((sequence?.groups || []).map(g => [g.id, g])), ancestors: new Map(), descendants: null, atomGroups: null, memberships: new Map() };
  return _hierarchyCache;
}

function sourceParentPrefixes(entry: BuilderRegistryEntry) {
  const parts = String(entry && (entry.sourcePath || entry.path) || '').split('+').map(v => v.trim()).filter(Boolean);
  const out: string[] = [];
  while (parts.length > 1) {
    parts.pop();
    out.push(parts.join('+'));
  }
  return out;
}

function groupChain(groupId: string) {
  const out: string[] = [];
  for (let cur: string | null = groupId, g = 0; cur && g++ < 32; cur = groupById(cur)?.parent || null) out.push(cur);
  return out;
}

function inferredPathGroup(key: string) {
  const registry = MODEL_STATE.registry;
  const entry = registry?.get?.(key);
  if (!entry) return null;
  const sequence = currentAssemblySource(), revision = SEQUENCE_STATE.seqRev || 0;
  if (!_pathGroupCache || _pathGroupCache.sequence !== sequence || _pathGroupCache.registry !== registry || _pathGroupCache.revision !== revision) {
    const candidates = new Map<string, string[]>();
    Object.entries(sequence?.roleGroup || {}).forEach(([k, group]) => {
      const e = registry.get(k);
      if (!e || !group) return;
      sourceParentPrefixes(e).forEach(p => {
        const b = candidates.get(p) || [];
        if (!candidates.has(p)) candidates.set(p, b);
        b.push(group);
      });
    });
    const index = new Map<string, string>();
    candidates.forEach((groups, prefix) => {
      const unique = [...new Set(groups)].filter(Boolean);
      if (!unique.length) return;
      const rest = unique.slice(1).map(g => new Set(groupChain(g)));
      const common = groupChain(at(unique, 0)).find(g => rest.every(c => c.has(g))) || null;
      if (common) index.set(prefix, common);
    });
    _pathGroupCache = { sequence, registry, revision, index };
  }
  for (const prefix of sourceParentPrefixes(entry)) {
    const g = _pathGroupCache.index.get(prefix);
    if (g) return g;
  }
  return null;
}

export const partMaterial = (_key?: string): string | null => null;

export function effPose(stage: Partial<TimelineState> | null | undefined, r: string, vi?: number | null, overrides = buildOverrides(stage?.pose)): [number, number, number] {
  const pose = stage?.pose, token = overrides(r);
  const own = (token && pose?.[r + '#' + token]) || (vi != null && pose?.[r + '#' + vi]) || pose?.[r] || [0, 0, 0];
  const o: [number, number, number] = [at(own, 0), at(own, 1), at(own, 2)];
  ancestorsOf(r).forEach(g => {
    const gp = pose?.[g] || [0, 0, 0];
    o[0] += at(gp, 0);
    o[1] += at(gp, 1);
    o[2] += at(gp, 2);
  });
  return o;
}

export function effRotationChain(stage: Partial<TimelineState> | null | undefined, r: string, vi?: number | null, overrides = buildOverrides(stage?.rotation)) {
  const rotation = stage?.rotation || {};
  const pivots = stage?.rotationPivot || {};
  const token = overrides(r);
  const out: { target: string; quaternion: THREE.Quaternion; pivot: THREE.Vector3 }[] = [];
  const push = (key: string) => {
    const v = rotation[key];
    if (Array.isArray(v) && v.length === 4) out.push({ target: at(key.split('#'), 0), quaternion: new THREE.Quaternion(at(v, 0), at(v, 1), at(v, 2), at(v, 3)).normalize(), pivot: new THREE.Vector3(...(pivots[key] || [0, 0, 0]) as [number, number, number]) });
  };
  [...ancestorsOf(r)].reverse().forEach(push);
  push((token && rotation[r + '#' + token]) ? r + '#' + token : (vi != null && rotation[r + '#' + vi]) ? r + '#' + vi : r);
  return out;
}

export function partsFromMotionTargets(targets: Iterable<string>) {
  const out = new Set<string>();
  filterBuildScopedTargets(targets).forEach(t => {
    const base = at(String(t).split('#'), 0);
    if (MODEL_STATE.registry.has(base)) out.add(base);
    else descendantParts(base).forEach(k => out.add(k));
  });
  return [...out];
}

export function movingParts(step: TimelineStep) {
  if (sequenceUsesStageTimelines(SEQUENCE_STATE.SEQ)) return partsFromMotionTargets(timelineStepMovingTargets(SEQUENCE_STATE.SEQ, SEQUENCE_STATE.SEQ.steps.indexOf(step)));
  const v0 = new Set(step.start?.visible || []);
  const v1 = new Set(step.finish?.visible || []);
  const out: string[] = [];
  const poses0 = buildOverrides(step.start?.pose);
  const poses1 = buildOverrides(step.finish?.pose);
  const cellMoved = new Set<string>();
  for (const p of [step.start?.pose, step.finish?.pose]) if (p) for (const k in p) {
    const h = k.indexOf('#');
    if (h > 0) cellMoved.add(k.slice(0, h));
  }
  MODEL_STATE.registry.forEach((e, k) => {
    if (!e.meshes.length) return;
    const a = v0.has(k), b = v1.has(k);
    if ((a || b) && (a !== b || cellMoved.has(k) || JSON.stringify(effPose(step.start, k, undefined, poses0)) !== JSON.stringify(effPose(step.finish, k, undefined, poses1)))) out.push(k);
  });
  return out;
}

export function resetCells() {
  MODEL_STATE.cells.forEach(c => { c?.group?.quaternion.identity(); });
  invalidate();
}

function cachedAncestorsOf(k: string, cache: HierarchyCache) {
  const known = cache.ancestors.get(k);
  if (known) return known;
  let g = cache.sequence?.roleGroup[k] || cache.registry.get(k)?.generatedGroup || null;
  if (!g) {
    const alt = occurrenceSlotMembers(k).find(m => cache.sequence?.roleGroup[m]);
    g = alt && cache.sequence ? must(cache.sequence.roleGroup[alt], 'role group of ' + alt) : inferredPathGroup(k);
  }
  const out: string[] = [];
  for (let guard = 0; g && guard++ < 32; g = cache.groups.get(g)?.parent || null) out.push(g);
  cache.ancestors.set(k, out);
  return out;
}

export const ancestorsOf = (k: string) => cachedAncestorsOf(k, hierarchyCache());

export function groupsOf(k: string) {
  const cache = hierarchyCache();
  const known = cache.memberships.get(k);
  if (known) return known;
  if (!cache.atomGroups) {
    const index = new Map<string, string[]>();
    for (const group of cache.sequence?.groups || []) {
      if (!Array.isArray(group.members) || !group.members.length) continue;
      const chain: string[] = [], seen = new Set<string>();
      for (let cur: string | null | undefined = group.id; cur && cache.groups.has(cur) && !seen.has(cur); cur = cache.groups.get(cur)?.parent || null) {
        seen.add(cur);
        chain.push(cur);
      }
      for (const member of group.members) {
        const mk = String(member), list = index.get(mk);
        if (list) chain.forEach(id => { if (!list.includes(id)) list.push(id); }); else index.set(mk, [...chain]);
      }
    }
    cache.atomGroups = index;
  }
  const out = [...cachedAncestorsOf(k, cache)];
  (cache.atomGroups.get(k) || []).forEach(id => { if (!out.includes(id)) out.push(id); });
  cache.memberships.set(k, out);
  return out;
}

export function descendantParts(gid: string) {
  const cache = hierarchyCache();
  if (!cache.descendants) {
    const d = new Map<string, string[]>();
    for (const key of cache.registry.keys()) groupsOf(key).forEach(g => {
      const m = d.get(g) || [];
      m.push(key);
      d.set(g, m);
    });
    cache.descendants = d;
  }
  return cache.descendants.get(gid) || [];
}

export function authoredParts(targets: Iterable<string>): string[] {
  const out = new Set<string>();
  for (const target of targets) {
    const root = at(String(target).split('#'), 0);
    if (MODEL_STATE.registry.has(root)) out.add(root);
    else {
      const members = descendantParts(root);
      if (members.length) members.forEach(k => out.add(k)); else out.add(root);
    }
  }
  return [...out];
}
export const namesOnlyState = (declared: ReadonlySet<string>, target: string): boolean => declared.size > 0 && authoredParts([target]).every(k => declared.has(k));
export function invalidate(n?: number) {
  ST.needsRender = Math.max(ST.needsRender, n || 2);
  ST.hooks?.requestFrame?.();
}
