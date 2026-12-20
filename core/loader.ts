import * as THREE from 'three';
import { ST, type BuilderRegistryEntry, type BuilderVariant } from './state.js';
import { MODEL_STATE, modelSlotTarget } from './state-model.js';
import { at } from './checked.js';
import { indexOccurrenceSlots, occPosKey } from './instance.js';
import { inBuild, inBuildFor } from './sequence.js';
import { fGroupOf, sani, occurrenceRegistryKey, secOf } from './util.js';
import type { BuildConfig } from './build-lanes.js';
import type { MeshLibrary } from './meshlib.js';
import type { VariantIndexRow } from './build-resolve.js';
import { effectiveMatrixMm, type MeshFrame } from './placement.js';
import { cartStationResolverFromManifest, setCartStationResolver } from './carts.js';

interface LoaderPart {
  narrationOnly?: boolean;
  sceneAsset?: BuilderRegistryEntry['sceneAsset'];
  occId?: string;
  comp?: string;
  componentId?: string;
  geomId?: string;
  name?: string;
  rel?: string[];
  sec?: string;
  path?: string;
  sourcePath?: string;
  cfg?: BuildConfig;
  fgroup?: string;
  ungrouped?: boolean;
  c?: number[];
  m?: number[];
  meshFrame?: MeshFrame;
}
interface ShareTarget {
  registry: Map<string, BuilderRegistryEntry>;
  variants: Array<BuilderVariant | null>;
  cells: Array<{ group: THREE.Object3D; root: THREE.Object3D }>;
  VARIANT_INDEX: VariantIndexRow[] | null;
  nVar: number;
  OCCURRENCE_SLOTS: Map<string, readonly string[]>;
  OCCURRENCE_SLOT_REP: Map<string, string>;
  BUILD?: { keep?: Set<string>; exclude?: Set<string> } | null;
  playing?: boolean;
  id?: string;
}

const _mpos = new THREE.Vector3();
const _mq = new THREE.Quaternion();
const _msc = new THREE.Vector3();

export function buildShared(entries: Array<[string, { parts?: LoaderPart[] }]>, library: MeshLibrary, target: ShareTarget = modelSlotTarget()) {
  const playing = target === modelSlotTarget() || target.playing === true;
  if (playing) {
    ST._symAxis = new Map();
    setCartStationResolver(cartStationResolverFromManifest(Object.fromEntries(entries)));
  }
  const pool = new Map<string, { part: LoaderPart; members: Set<number>; registryKey: string }>();
  entries.forEach(([, info], vi) => {
    for (const part of Array.isArray(info?.parts) ? info.parts : []) {
      const occId = String(part.occId || occPosKey(part));
      const registryKey = occurrenceRegistryKey(occId);
      if (!part.narrationOnly && (playing ? (MODEL_STATE.BUILD && !inBuild(registryKey)) : (target.BUILD && !inBuildFor(registryKey, target.BUILD)))) continue;
      let record = pool.get(occId);
      if (!record) {
        record = { part, members: new Set(), registryKey };
        pool.set(occId, record);
      }
      record.members.add(vi);
    }
  });
  pool.forEach(record => {
    const { part, members, registryKey } = record, rep = members.values().next().value;
    if (rep === undefined) return;
    const name = part.name || part.rel?.[part.rel.length - 1] || part.comp || part.componentId || part.geomId || registryKey;
    const sec = part.sec || secOf(part.path || part.sourcePath || '');
    target.registry.set(registryKey, {
      meshes: [], name, comp: part.comp || part.componentId || part.geomId || name, occId: part.occId || '', geomId: part.geomId || '', componentId: part.componentId || '',
      vi: rep, members, cfgVars: null, vkey: at(entries, rep)[0], label: '', cfg: part.cfg || {}, sec, fgroup: part.fgroup || fGroupOf(sec), ungrouped: !!part.ungrouped,
      c: part.c, m: part.m, path: part.path || '', sourcePath: part.sourcePath || part.path || '',
      ...(part.meshFrame ? { meshFrame: part.meshFrame } : {}), ...(part.narrationOnly ? { narrationOnly: true } : {}), ...(part.sceneAsset ? { sceneAsset: part.sceneAsset } : {}),
    });
  });
  indexOccurrenceSlots(target.registry, target);
  const warned = new Set<string>();
  entries.forEach(([vkey], vi) => {
    const cell = new THREE.Group(), keys: string[] = [];
    ST.spreadRoot.add(cell);
    target.cells[vi] = { group: cell, root: cell };
    pool.forEach(record => {
      if (!record.members.has(vi)) return;
      keys.push(record.registryKey);
      const part = record.part;
      if (!Array.isArray(part.m) || part.m.length !== 16) {
        if (Object.prototype.hasOwnProperty.call(part, 'meshFrame')) throw new Error('mesh frame requires a source occurrence matrix');
        return;
      }
      const m = effectiveMatrixMm(part);
      ST._m4.set(at(m, 0), at(m, 1), at(m, 2), at(m, 3), at(m, 4), at(m, 5), at(m, 6), at(m, 7), at(m, 8), at(m, 9), at(m, 10), at(m, 11), at(m, 12), at(m, 13), at(m, 14), at(m, 15));
      ST._m4.decompose(_mpos, _mq, _msc);
      const compKey = sani(part.comp || part.componentId || part.geomId || '');
      const meshes = library.get(compKey);
      if (!meshes) {
        if (!warned.has(compKey)) {
          warned.add(compKey);
          console.warn('no library mesh for', compKey);
        }
        return;
      }
      const entry = target.registry.get(record.registryKey);
      for (const source of meshes) {
        const mesh = new THREE.Mesh(source.geom, source.mat.clone());
        if (part.narrationOnly) mesh.visible = false;
        mesh.position.copy(_mpos);
        mesh.quaternion.copy(_mq);
        mesh.scale.copy(_msc);
        Object.assign(mesh.userData, { partKey: record.registryKey, cellVi: vi, geometryMeshIndex: Number.isInteger(source.meshIndex) ? source.meshIndex : 0, seat: mesh.position.clone() }, playing ? {} : { slotId: target.id });
        cell.add(mesh);
        entry?.meshes.push(mesh);
      }
    });
    target.variants[vi] = { vi, vkey, label: String(vkey).replace(/:\d+$/, '').replace(/[_-]+/g, ' '), keys };
  });
  target.VARIANT_INDEX = entries.map(([vkey], vi) => ({ vi, vkey, cfg: {} }));
  target.nVar = entries.length;
  if (playing) Object.assign(window, { __pool: { occurrences: pool.size, variants: entries.length, rendered: [...target.registry.values()].reduce((s, e) => s + e.meshes.length, 0) } });
}
