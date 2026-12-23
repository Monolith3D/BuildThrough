import { ST } from './state.js';
import { MODEL_STATE } from './state-model.js';
import { openProject, partnerOf, type LoadedProject } from './build-projects.js';
import { authoredAppearance, reapplyLookMaterials, writeBucketValues } from './appearance.js';
import { displayMaterialName, legacyMaterialSigs, materialSigFromName } from './material-identity.js';
import { clone } from './util.js';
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
  const [r = NaN, g = NaN, bl = NaN] = b.def.color, L = (Math.max(r, g, bl) + Math.min(r, g, bl)) / 2;
  return (r - bl) > 0.10 && r >= g && g >= bl ? 'Brass' : L > 0.55 ? 'Aluminum bead-blasted' : 'Steel satin';
}

function materialBucketSig(m: THREE.MeshStandardMaterial, pk: string, project: LoadedProject | null) {
  const c = m.color;
  const namedSig = m.name ? materialSigFromName(m.name) : '';
  const legacySigs = m.name ? legacyMaterialSigs(m.name) : [];
  const authoredSig = pk && namedSig && project ? authoredAppearance(project, pk, namedSig, legacySigs) : '';
  const mappedValue = namedSig && project?.materialBindings?.[namedSig];
  const importedId: unknown = m.userData?.materialId;
  const sig = (MATERIAL_ID_RE.test(authoredSig) ? authoredSig : '') || (typeof importedId === 'string' && MATERIAL_ID_RE.test(importedId) ? importedId : '')
    || (typeof mappedValue === 'string' ? mappedValue : '') || namedSig || [Math.round(c.r * 50), Math.round(c.g * 50), Math.round(c.b * 50)].join(',');
  return { sig, namedSig, legacySigs };
}

function forEachMeshMaterial(root: THREE.Object3D, visit: (m: THREE.MeshStandardMaterial, pk: string, look: string, project: LoadedProject | null) => void) {
  const open = openProject();
  root.traverse(o => {
    if (!('isMesh' in o) || o.isMesh !== true || !('material' in o) || !o.material) return;
    const mesh = o as THREE.Mesh;
    const pk = String(mesh.userData.partKey || '');
    const look = String(mesh.userData.narrationSourceKey || pk);
    const project = mesh.userData.project ? partnerOf(mesh.userData.project) : open;
    (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(m => visit(m as THREE.MeshStandardMaterial, pk, look, project));
  });
}

export function collectMaterials() {
  const known = new Map(MODEL_STATE.matBuckets.flatMap(({ mats, def, sourceDef }) => mats.map(m => [m, sourceDef ?? def] as const)));
  MODEL_STATE.matBuckets.length = 0;
  const by = new Map<string, MaterialBucket>();
  forEachMeshMaterial(ST.pivot, (m, pk, look, project) => {
    const c = m.color, { sig, namedSig, legacySigs } = materialBucketSig(m, look, project);
    let b = by.get(sig);
    if (!b) {
      const def = clone<MaterialValues>(known.get(m) ?? { color: [c.r, c.g, c.b], metal: m.metalness, rough: m.roughness, opacity: Number.isFinite(m.opacity) ? m.opacity : 1 });
      b = { sig, def, cur: clone(def), mats: [], keys: new Set(), label: '', legacySigs: new Set(), sourceSigs: new Set(), materialNames: new Map() };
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
    if (pk) b.keys.add(pk);
  });
  const sum = (c: number[]) => (c[0] ?? NaN) + (c[1] ?? NaN) + (c[2] ?? NaN);
  MODEL_STATE.matBuckets.sort((a, b) => sum(b.def.color) - sum(a.def.color));
  MODEL_STATE.matBuckets.forEach(b => { b.label = bucketLabel(b); });
}

export function joinOrCollectMaterials(roots: THREE.Object3D[]) {
  const by = new Map(MODEL_STATE.matBuckets.map(b => [b.sig, b]));
  const rows: { m: THREE.MeshStandardMaterial; pk: string; b: MaterialBucket }[] = [];
  let missing = false;
  roots.forEach(root => forEachMeshMaterial(root, (m, pk, look, project) => {
    const b = by.get(materialBucketSig(m, look, project).sig);
    if (b) rows.push({ m, pk, b });
    else missing = true;
  }));
  if (missing) {
    collectMaterials();
    reapplyLookMaterials();
    return;
  }
  rows.forEach(({ m, pk, b }) => {
    if (!b.mats.includes(m)) b.mats.push(m);
    if (pk) b.keys.add(pk);
    writeBucketValues(b, m);
  });
}

export function joinSourceMaterialBuckets(pairs: readonly (readonly [source: THREE.Material, copy: THREE.Material])[]) {
  const copies = new Map<THREE.Material, THREE.MeshStandardMaterial[]>();
  for (const [source, copy] of pairs) copies.set(source, [...copies.get(source) ?? [], copy as THREE.MeshStandardMaterial]);
  if (copies.size) for (const b of MODEL_STATE.matBuckets ?? []) for (const copy of b.mats.flatMap(m => copies.get(m) ?? [])) {
    b.mats.push(copy);
    writeBucketValues(b, copy);
  }
}

export function leaveMaterialBuckets(roots: readonly THREE.Object3D[]) {
  const leaving = new Set<THREE.Material>();
  for (const root of roots) forEachMeshMaterial(root, m => leaving.add(m));
  if (leaving.size) for (const b of MODEL_STATE.matBuckets ?? []) b.mats = b.mats.filter(m => !leaving.has(m));
}
