import { ST } from './state.js';
import { MODEL_STATE } from './state-model.js';
import { authoredAppearanceForKeySlot, reapplyLookMaterials, writeBucketValues } from './appearance.js';
import { BUILDER_DEPLOY } from './constants.js';
import { invalidate, partMaterial } from './instance.js';
import { displayMaterialName, legacyMaterialSigs, materialSigFromName } from './material-identity.js';
import { syncTransparentEdges } from './transparent-material.js';
import { clone, partTypeName } from './util.js';
import * as THREE from 'three';

export interface MaterialValues {
  color: number[];
  metal: number;
  rough: number;
  opacity?: number
}
export interface MaterialBucket {
  sig: string;
  def: MaterialValues;
  cur: MaterialValues;
  mats: THREE.MeshStandardMaterial[];
  parts: Map<string, number>;
  keys: Set<string>;
  label: string;
  legacySigs: Set<string>;
  sourceSigs: Set<string>;
  materialNames: Map<string, number>;
  sourceDef?: MaterialValues;
}

const MATERIAL_ID_RE = /^n:[a-z0-9]+(?:-[a-z0-9]+)*$/;

function bucketLabel(b: MaterialBucket) {
  if (b.sig.startsWith('n:')) {
    const top = [...b.materialNames.entries()].sort((a, b) => b[1] - a[1])[0];
    return top?.[0] || displayMaterialName(b.sig.slice(2));
  }
  const tally = new Map<string, number>();
  b.parts.forEach((c, t) => {
    const m = partMaterial(t);
    if (m) tally.set(m, (tally.get(m) || 0) + c);
  });
  let best: string | null = null, bc = -1;
  tally.forEach((c, m) => {
    if (c > bc) {
      bc = c;
      best = m;
    }
  });
  const [r = NaN, g = NaN, bl = NaN] = b.def.color, L = (Math.max(r, g, bl) + Math.min(r, g, bl)) / 2;
  if (best === 'Printed') return L < 0.20 ? 'Aluminum black anodized' : 'Aluminum bead-blasted';
  if (best) return best;
  return (r - bl) > 0.10 && r >= g && g >= bl ? 'Brass' : L > 0.55 ? 'Aluminum bead-blasted' : 'Steel satin';
}

function materialBucketSig(m: THREE.MeshStandardMaterial, pk: string) {
  const c = m.color;
  const namedSig = m.name ? materialSigFromName(m.name) : '';
  const legacySigs = m.name ? legacyMaterialSigs(m.name) : [];
  const authoredSig = pk && namedSig && !m.userData?.slotBound ? authoredAppearanceForKeySlot(pk, namedSig, legacySigs) : '';
  const mappedValue = namedSig && MODEL_STATE.MATERIAL_BINDINGS?.[namedSig];
  const importedId: unknown = m.userData?.materialId;
  const sig = (MATERIAL_ID_RE.test(authoredSig) ? authoredSig : '') || (typeof importedId === 'string' && MATERIAL_ID_RE.test(importedId) ? importedId : '')
    || (typeof mappedValue === 'string' ? mappedValue : '') || namedSig || [Math.round(c.r * 50), Math.round(c.g * 50), Math.round(c.b * 50)].join(',');
  return { sig, namedSig, legacySigs };
}

export function bindSlotMaterials(roots: THREE.Object3D[], bindings: Readonly<Record<string, string>>) {
  roots.forEach(root => forEachMeshMaterial(root, m => {
    const data = (m.userData ??= {});
    data.slotBound = true;
    const imported: unknown = data.materialId;
    if (typeof imported === 'string' && MATERIAL_ID_RE.test(imported)) return;
    const namedSig = m.name ? materialSigFromName(m.name) : '';
    if (!namedSig) return;
    const mapped = bindings?.[namedSig];
    const resolved = typeof mapped === 'string' && MATERIAL_ID_RE.test(mapped) ? mapped : namedSig;
    if (MATERIAL_ID_RE.test(resolved)) data.materialId = resolved;
  }));
}

function forEachMeshMaterial(root: THREE.Object3D, visit: (m: THREE.MeshStandardMaterial, pk: string, look: string) => void) {
  root.traverse(o => {
    if (!('isMesh' in o) || o.isMesh !== true || !('material' in o) || !o.material) return;
    const mesh = o as THREE.Mesh;
    const pk = String(mesh.userData.partKey || '');
    const look = String(mesh.userData.narrationSourceKey || pk);
    (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(m => visit(m as THREE.MeshStandardMaterial, pk, look));
  });
}

export function collectMaterials() {
  MODEL_STATE.matBuckets.length = 0;
  const by = new Map<string, MaterialBucket>();
  forEachMeshMaterial(ST.pivot, (m, pk, look) => {
    const c = m.color, { sig, namedSig, legacySigs } = materialBucketSig(m, look);
    let b = by.get(sig);
    if (!b) {
      const def: MaterialValues = { color: [c.r, c.g, c.b], metal: m.metalness, rough: m.roughness, opacity: Number.isFinite(m.opacity) ? m.opacity : 1 };
      b = { sig, def, cur: clone(def), mats: [], parts: new Map(), keys: new Set(), label: '', legacySigs: new Set(), sourceSigs: new Set(), materialNames: new Map() };
      by.set(sig, b);
      MODEL_STATE.matBuckets.push(b);
    }
    if (namedSig) b.sourceSigs.add(namedSig);
    if (m.name) {
      legacySigs.forEach(x => b.legacySigs.add(x));
      const dn = displayMaterialName(m.name);
      if (dn) b.materialNames.set(dn, (b.materialNames.get(dn) || 0) + 1);
    }
    b.mats.push(m);
    if (pk) {
      b.keys.add(pk);
      const n = partTypeName(pk);
      b.parts.set(n, (b.parts.get(n) || 0) + 1);
    }
  });
  const sum = (c: number[]) => (c[0] ?? NaN) + (c[1] ?? NaN) + (c[2] ?? NaN);
  MODEL_STATE.matBuckets.sort((a, b) => sum(b.def.color) - sum(a.def.color));
  MODEL_STATE.matBuckets.forEach(b => { b.label = bucketLabel(b); });
}

export function joinOrCollectMaterials(roots: THREE.Object3D[]) {
  if (!ST.pivot || !Array.isArray(MODEL_STATE.matBuckets)) return;
  const by = new Map(MODEL_STATE.matBuckets.map(b => [b.sig, b]));
  const rows: { m: THREE.MeshStandardMaterial; pk: string; b: MaterialBucket }[] = [];
  let missing = false;
  roots.forEach(root => forEachMeshMaterial(root, (m, pk, look) => {
    const b = by.get(materialBucketSig(m, look).sig);
    if (b) rows.push({ m, pk, b });
    else missing = true;
  }));
  if (missing) {
    if (!ST.scene) return;
    collectMaterials();
    reapplyLookMaterials();
    return;
  }
  rows.forEach(({ m, pk, b }) => {
    if (!b.mats.includes(m)) b.mats.push(m);
    if (pk) b.keys.add(pk);
    writeBucketValues(b, m);
  });
  if (rows.length && BUILDER_DEPLOY) roots.forEach(root => root.traverse(object => {
    if (object instanceof THREE.Mesh) syncTransparentEdges(object as THREE.Mesh);
  }));
  if (rows.length) invalidate();
}

export function joinSourceMaterialBuckets(pairs: [THREE.Material, THREE.Material][]) {
  if (!Array.isArray(MODEL_STATE.matBuckets)) return;
  for (const [source, copy] of pairs) for (const b of MODEL_STATE.matBuckets) {
    const m = copy as THREE.MeshStandardMaterial;
    if (!b.mats.includes(source as THREE.MeshStandardMaterial)) continue;
    if (!b.mats.includes(m)) b.mats.push(m);
    writeBucketValues(b, m);
  }
}

export function leaveMaterialBuckets(root: THREE.Object3D) {
  const leaving = new Set<THREE.Material>();
  forEachMeshMaterial(root, m => leaving.add(m));
  if (!leaving.size || !Array.isArray(MODEL_STATE.matBuckets)) return;
  MODEL_STATE.matBuckets.forEach(b => {
    if (b.mats.some(m => leaving.has(m))) b.mats = b.mats.filter(m => !leaving.has(m));
  });
}
