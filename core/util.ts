import { combinedCode } from './pairs.js';
import { dimensionCode, effectiveDimensionValues } from './dimensions.js';
import type { BuilderRegistryEntry } from './state.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { must } from './checked.js';
import type * as THREE from 'three';
import { returnToSharedFinish, takeOwnFinish } from './part-mesh.js';
import { fadeTransparentEdges } from './transparent-material.js';
import { configCode } from './build-lanes.js';

export const clone = <T>(o: T): T => structuredClone(o);
export { ease } from './motion-progress.js';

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
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
type OpacityMaterial = THREE.Material & { opacity: number; transparent: boolean; depthWrite: boolean; userData: { baseOpacity?: number } };
export function meshOpacity(m: THREE.Mesh, v: number) {
  if (v < 1) takeOwnFinish(m);
  const list = (x: THREE.Material | THREE.Material[]) => (Array.isArray(x) ? x : [x]) as OpacityMaterial[];
  const ms = list(m.material);
  if (Array.isArray(m.userData?.faceAppearanceOverlays)) for (const ov of m.userData.faceAppearanceOverlays) ms.push(...list(ov.material));
  for (const mt of ms) {
    const o = v * (mt.userData?.baseOpacity ?? 1);
    const transparent = o < 0.999;
    if (mt.transparent !== transparent) mt.needsUpdate = true;
    mt.transparent = transparent;
    mt.opacity = o;
    mt.depthWrite = o >= 0.999;
  }
  fadeTransparentEdges(m, v);
  returnToSharedFinish(m);
}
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
export const esc = (s: unknown) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
