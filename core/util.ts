import { combinedCode } from './pairs.js';
import { effectiveDimensionValues } from './dimensions.js';
import { ORIENT_STATE, type BuilderRegistryEntry, type BuilderSequenceStep } from './state.js';
import { CURSOR_STATE } from './state-cursor.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { must } from './checked.js';
import { currentAssemblySource } from './assembly-source.js';
import type * as THREE from 'three';
import { fadeTransparentEdges } from './transparent-material.js';
import { buildConfigKey, buildOverrideToken, configCode, selectBuildOverrideToken } from './build-lanes.js';
import { dimensionCode } from './dimensions.js';

export const clone = <T>(o: T): T => structuredClone(o);
export { kelvinRGB } from './environment.js';
export { ease, screwProgress, screwTimeSplit } from './motion-progress.js';

export const sani3 = (s: unknown) => String(s || '').replace(/\s/g, '_').replace(/[\[\]\.:\/]/g, '');
const occurrenceKeys = new Map<string, string>();
const OCCURRENCE_KEY_ENTRIES = 16384, OCCURRENCE_KEY_CHARACTERS = 1 << 20;
let occurrenceKeyCharacters = 0;
export function occurrenceRegistryKey(value: unknown): string {
  const raw = String(value || ''), cached = occurrenceKeys.get(raw);
  if (cached !== undefined) return cached;
  const key = 'occ|' + sani3(raw), characters = raw.length + key.length;
  if (characters <= OCCURRENCE_KEY_CHARACTERS) {
    while (occurrenceKeys.size >= OCCURRENCE_KEY_ENTRIES || occurrenceKeyCharacters + characters > OCCURRENCE_KEY_CHARACTERS) {
      const [oldest, oldestKey] = must(occurrenceKeys.entries().next().value, 'oldest occurrence key');
      occurrenceKeyCharacters -= oldest.length + oldestKey.length;
      occurrenceKeys.delete(oldest);
    }
    occurrenceKeys.set(raw, key);
    occurrenceKeyCharacters += characters;
  }
  return key;
}
export const sani = (s: unknown) => String(s || '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
export const inVar = (e: BuilderRegistryEntry | null | undefined, vi: number | null | undefined) => vi == null || (e?.members ? e.members.has(vi) : e?.vi === vi);
export function secOf(path: unknown) {
  const parts = String(path || '').split('+').filter(Boolean);
  return sani(String(parts[1] || parts[0] || 'assembly').replace(/:\d+$/, '')).toLowerCase() || 'assembly';
}
export const fGroupOf = (sec: string | null | undefined) => sec || 'assembly';
export const inCell = (m: THREE.Object3D) => CURSOR_STATE.previewVariant == null || m.userData.cellVi == null || m.userData.cellVi === CURSOR_STATE.previewVariant;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export function activeBuildOverrideToken() {
  const config = (MODEL_STATE.BUILD || MODEL_STATE.VIEW_BUILD)?.config;
  return config && MATRIX_STATE.MAT ? buildOverrideToken(MATRIX_STATE.MAT, buildConfigKey(MATRIX_STATE.MAT, config)) : null;
}
function overrideLookup(keys: () => Iterable<unknown>): (key: string) => string | null {
  const config = (MODEL_STATE.BUILD || MODEL_STATE.VIEW_BUILD)?.config, matrix = MATRIX_STATE.MAT;
  if (!config || !matrix) return () => null;
  const tokens = new Map<string, string[]>();
  for (const value of keys()) for (let text = String(value || ''), h = text.indexOf('#build:'); h >= 0; h = text.indexOf('#build:', h + 1)) {
    const key = text.slice(0, h), list = tokens.get(key);
    if (list) list.push(text.slice(h + 1)); else tokens.set(key, [text.slice(h + 1)]);
  }
  if (!tokens.size) return () => null;
  const exact = activeBuildOverrideToken();
  return key => {
    const list = tokens.get(String(key));
    return !list ? null : exact && list.includes(exact) ? exact : selectBuildOverrideToken(matrix, config, list) as string | null;
  };
}
export const activeBuildOverrideTarget = (key: string, targets: unknown[] | null | undefined) => {
  const token = overrideLookup(() => targets || [])(key);
  return token ? key + '#' + token : null;
};
export const buildOverrides = (record: object | null | undefined) => overrideLookup(() => record && typeof record === 'object' ? Object.keys(record) : []);
interface VisibilityStep extends BuilderSequenceStep {
  bCell?: Record<string, boolean | 0 | 1>;
  vCell?: Record<string, boolean | 0 | 1>
}
export function visIn(step: VisibilityStep | null | undefined, visSet: Set<string>, r: string, vi: number | null | undefined, cells = buildOverrides(step?.bCell)) {
  const bc = step?.bCell, token = bc && cells(r);
  if (bc && token && bc[r + '#' + token] != null) return !!bc[r + '#' + token];
  const vc = step?.vCell;
  if (vc && vc[r + '#' + vi] != null) return !!vc[r + '#' + vi];
  return visSet.has(r);
}
export function filterBuildScopedTargets(targets: Iterable<unknown>): string[] {
  const list = [...targets].map(t => String(t || '')), at = (t: string) => t.indexOf('#build:');
  if (!list.some(t => at(t) > 0) || !activeBuildOverrideToken()) return list;
  const chosen = overrideLookup(() => list);
  return list.filter(t => {
    const h = at(t);
    return h < 0 || (h > 0 && t === t.slice(0, h) + '#' + chosen(t.slice(0, h)));
  });
}
type OpacityMaterial = THREE.Material & { opacity: number; transparent: boolean; depthWrite: boolean; userData: { baseOpacity?: number } };
export function meshOpacity(m: THREE.Mesh, v: number) {
  const list = (x: THREE.Material | THREE.Material[]) => (Array.isArray(x) ? x : [x]) as OpacityMaterial[];
  const ms = list(m.material);
  if (Array.isArray(m.userData?.faceAppearanceOverlays)) for (const ov of m.userData.faceAppearanceOverlays) ms.push(...list(ov.material));
  for (const mt of ms) {
    const o = v * (mt.userData?.baseOpacity ?? 1);
    mt.transparent = o < 0.999;
    mt.opacity = o;
    mt.depthWrite = o >= 0.999;
  }
  fadeTransparentEdges(m, v);
}
export const normVi = () => CURSOR_STATE.previewVariant != null ? CURSOR_STATE.previewVariant : ORIENT_STATE.orienting;
export const prettyBuildId = (id: unknown) => String(id || '').replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
export function cfgCode() {
  if (MATRIX_STATE.MAT?.combination) return combinedCode(MATRIX_STATE.MAT.combination,CONFIGURATION_STATE.treeCfg,effectiveDimensionValues(MATRIX_STATE.MAT,CONFIGURATION_STATE.cfgSize,CONFIGURATION_STATE.treeCfg));
  const letters = CONFIGURATION_STATE.treeCfg ? configCode(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg) : '';
  if (!letters) return '';
  const tail = dimensionCode(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg);
  return tail ? letters + '-' + tail : letters;
}
export const partTypeName = (key: string) => (MODEL_STATE.registry.get(key)?.name || key).replace(/--\d+$/, '').replace(/:\d+$/, '').trim();
export const geometryKeyOfEntry = (e: BuilderRegistryEntry | null | undefined, fallback = '') => e?.geomId ? String(e.geomId) : sani(String(e?.comp || e?.name || fallback || '')).toLowerCase();
export const listPhrase = (a: readonly string[]) => a.length <= 1 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
export const groupById = (id: string) => currentAssemblySource()?.groups.find(group => group.id === id);
export const groupMembers = (gid: string) => {
  const source = currentAssemblySource();
  return [...MODEL_STATE.registry.keys()].filter(key => (source?.roleGroup[key] || null) === gid);
};
export const esc = (s: unknown) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
