import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { LOOK_STATE, ST, beginLookLoad, setLook } from './state.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { SETTINGS_STATE, setSettings } from './state-settings.js';
import { at } from './checked.js';
import { runtimeResourceURL } from './data-transport.js';
import { readableTransparentMaterial, syncTransparentEdges } from './transparent-material.js';
import { invalidate } from './instance.js';
import { materialSigFromName } from './material-identity.js';
import { clone, geometryKeyOfEntry } from './util.js';
import { errorMessage, fetchApiOrStaticDoc } from './doc-loader.js';
import { checkRecordEntries, childPath, isRecord, problemAt, requireFiniteNumber, requireNumberTuple, requireRecord, requireStringMap } from './doc-check.js';
import { DEFAULT_LIGHT_SETTINGS, BUILDER_BOUNCE_ELEVATION_DEG, BUILDER_ENVIRONMENT_HEIGHT, BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE, BUILDER_ENVIRONMENT_URL, BUILDER_ENVIRONMENT_WIDTH, BUILDER_LOOK_PROFILE, BUILDER_LOOK_VERSION, buildBuilderEnvironment, environmentNeutralizationGain, environmentTintKey, environmentTintRGB, fallbackEnvironmentScale, kelvinRGB, normalizeLightSettings, builderEnvironmentLuminance, tintEnvironmentData, type LightSettings, type NormalizedLightSettings } from './environment.js';
import type { MaterialBucket, MaterialValues } from './materials.js';
import type { LoadedProject } from './build-projects.js';
import type { BuilderMaterial } from '../types/studio-three-userdata.js';
import { leaseOf } from './state-lease.js';

interface AppearanceLightSettings extends LightSettings {
  az?: number;
  el?: number;
  shadow?: number;
  blur?: number
}
export interface LookDocument {
  version: number;
  _rev?: number;
  exposure?: number;
  env?: number;
  mats?: Record<string, Partial<MaterialValues>>;
  materialNames?: Record<string, string>;
  light?: AppearanceLightSettings;
  lightV?: number;
  matV?: number;
}
export type MaterialReferenceDocument = LookDocument;
const _hlTint: HighlightRGB = [0, 0, 0], _ldir = new THREE.Vector3();
export const LIGHT0 = { ...DEFAULT_LIGHT_SETTINGS, az: 325, el: 40, shadow: 0.30, blur: 4 };
const GLOBAL_LOOK_DATASET = '_global';
export const ENVIRONMENT_FAILED_NOTICE = 'The lighting could not load, so the model is shown in neutral light. Reload the page to try again.';

export function setupLight() {
  const b = new THREE.Box3().setFromObject(ST.spreadRoot);
  if (b.isEmpty()) {
    applyLight();
    return;
  }
  const sz = b.getSize(new THREE.Vector3());
  const diag = Math.max(sz.length(), 1);
  const sc = ST.keyLight.shadow.camera;
  const h = diag * 0.62;
  ST.lightCenter = b.getCenter(new THREE.Vector3());
  ST.lightRadius = diag;
  Object.assign(sc, { left: -h, right: h, top: h, bottom: -h, near: 0.5, far: diag * 3 });
  sc.updateProjectionMatrix();
  if (!ST.groundMat) {
    ST.groundMat = new THREE.ShadowMaterial({ transparent: true, opacity: ST.L.shadow, depthWrite: false });
    const W = Math.max(sz.x, sz.z) * 3 + 200, ground = new THREE.Mesh(new THREE.PlaneGeometry(W, W), ST.groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(ST.lightCenter.x, b.min.y - 0.5, ST.lightCenter.z);
    ground.receiveShadow = true;
    ground.renderOrder = -1;
    ST.scene.add(ground);
  }
  ST.pivot.traverse(o => {
    if ('isMesh' in o && o.isMesh) {
      Reflect.set(o, 'castShadow', true);
      Reflect.set(o, 'receiveShadow', true);
    }
  });
  applyLight();
}

function placeLight(light: THREE.DirectionalLight, azDeg: number, elDeg: number, intensity: number) {
  const az = azDeg * Math.PI / 180, el = elDeg * Math.PI / 180;
  _ldir.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).applyQuaternion(ST.camera.quaternion);
  light.position.copy(ST.lightCenter).addScaledVector(_ldir, ST.lightRadius);
  light.target.position.copy(ST.lightCenter);
  light.target.updateMatrixWorld();
  light.intensity = intensity;
}

let environmentExhausted = false;

function makeEnvTexture(data: ArrayBufferView, width: number, height: number, type: THREE.TextureDataType, flipY: boolean) {
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, type);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  if (flipY) texture.flipY = true;
  texture.needsUpdate = true;
  return texture;
}

function createBuilderEnvironmentTexture(settings: LightSettings) {
  const source = ST.environmentSource;
  const tint = environmentTintRGB(settings, source ? source.neutralization : null);
  const tr = at(tint, 0);
  const tg = at(tint, 1);
  const tb = at(tint, 2);
  if (source) return makeEnvTexture(tintEnvironmentData(source.data, [tr, tg, tb]), source.width, source.height, THREE.HalfFloatType, true);
  const data = new Uint8Array(BUILDER_ENVIRONMENT_WIDTH * BUILDER_ENVIRONMENT_HEIGHT * 4);
  const fit = fallbackEnvironmentScale([tr, tg, tb]);
  for (let y = 0; y < BUILDER_ENVIRONMENT_HEIGHT; y++) for (let x = 0; x < BUILDER_ENVIRONMENT_WIDTH; x++) {
    const lum = (environmentExhausted ? BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE : builderEnvironmentLuminance((x + 0.5) / BUILDER_ENVIRONMENT_WIDTH, (y + 0.5) / BUILDER_ENVIRONMENT_HEIGHT)) * fit;
    const i = (y * BUILDER_ENVIRONMENT_WIDTH + x) * 4;
    data[i] = Math.round(Math.min(1, lum * tr) * 255);
    data[i + 1] = Math.round(Math.min(1, lum * tg) * 255);
    data[i + 2] = Math.round(Math.min(1, lum * tb) * 255);
    data[i + 3] = 255;
  }
  return makeEnvTexture(data, BUILDER_ENVIRONMENT_WIDTH, BUILDER_ENVIRONMENT_HEIGHT, THREE.UnsignedByteType, false);
}

function commitEnvironmentTint(settings: NormalizedLightSettings, key: string) {
  const previous = ST.environmentTarget;
  ST.environmentTarget = buildBuilderEnvironment<THREE.WebGLRenderTarget>(ST.pmrem, createBuilderEnvironmentTexture(settings));
  ST.scene.environment = ST.environmentTarget.texture;
  ST._environmentTintKey = key;
  ST._environmentPendingTintKey = null;
  if (previous && previous !== ST.environmentTarget && typeof previous.dispose === 'function') previous.dispose();
  if (Number.isFinite(ST.needsRender)) invalidate();
  return true;
}

export function applyEnvironmentTint(force = false) {
  normalizeLightSettings(ST.L);
  const settings = { ...ST.L };
  const key = environmentTintKey(settings, ST.environmentSource ? ST.environmentSource.neutralization : null);
  if (!force && (ST._environmentTintKey === key || ST._environmentPendingTintKey === key)) return false;
  if (ST._environmentTintTimer) {
    clearTimeout(ST._environmentTintTimer);
    ST._environmentTintTimer = null;
  }
  if (force || typeof setTimeout !== 'function') return commitEnvironmentTint(settings, key);
  ST._environmentPendingTintKey = key;
  ST._environmentTintTimer = setTimeout(() => {
    ST._environmentTintTimer = null;
    commitEnvironmentTint(settings, key);
  }, 90);
  return true;
}

const markEnvironmentSource = (value: string) => {
  if (typeof document !== 'undefined') document.documentElement.dataset.environmentSource = value;
};

function environmentLoadFailed() {
  environmentExhausted = true;
  markEnvironmentSource('hdr-failed');
  console.error('[builder] HDR environment unavailable after retry: ' + (ST.environmentLoadError || 'unknown error'));
  if (ST.pmrem && ST.scene) applyEnvironmentTint(true);
  if (typeof document !== 'undefined' && document.body && !document.getElementById('environmentNotice')) {
    const notice = document.createElement('div');
    notice.id = 'environmentNotice';
    notice.className = 'm-ui-status environment-notice';
    notice.dataset.mUiState = 'warning';
    notice.setAttribute('role', 'status');
    notice.textContent = ENVIRONMENT_FAILED_NOTICE;
    document.body.appendChild(notice);
    if (typeof setTimeout === 'function') setTimeout(() => notice.remove(), 12000);
  }
  return false;
}

export function loadBuilderEnvironment(url: string = BUILDER_ENVIRONMENT_URL): Promise<boolean> {
  if (ST._environmentLoad) return ST._environmentLoad;
  const attempt = (source: string, retry: boolean): Promise<boolean> => new Promise<boolean>(resolve => {
    const fail = (error: unknown, fallback: string, mark?: string) => {
      ST.environmentLoadError = errorMessage(error) || fallback;
      if (mark) markEnvironmentSource(mark);
      console.warn('[builder] ' + ST.environmentLoadError);
      resolve(retry ? attempt(source + (source.includes('?') ? '&' : '?') + 'retry=1', false) : environmentLoadFailed());
    };
    new RGBELoader().setDataType(THREE.HalfFloatType).load(runtimeResourceURL(source), texture => {
      try {
        const image = texture.image || {};
        if (!image.data || !image.width || !image.height) throw new Error('HDR environment contained no pixel data');
        const pixels = { data: new Uint16Array(image.data as unknown as ArrayLike<number>), width: image.width, height: image.height };
        ST.environmentSource = { ...pixels, neutralization: environmentNeutralizationGain(pixels) };
        ST.environmentSourceKind = `studio-small-08-hdr:${image.width}x${image.height}`;
        markEnvironmentSource(ST.environmentSourceKind);
        texture.dispose();
        applyEnvironmentTint(true);
        resolve(true);
      } catch (error) {
        texture.dispose();
        fail(error, 'HDR environment failed to initialize');
      }
    }, undefined, error => fail(error, 'HDR environment failed to load', 'loading-fallback'));
  });
  return ST._environmentLoad = attempt(url, true);
}

export function applyLight() {
  normalizeLightSettings(ST.L);
  const rgb = kelvinRGB(ST.L.cameraTemperature);
  for (const light of [ST.keyLight, ST.fillLight, ST.rimLight, ST.bounceLight]) if (light) light.color.setRGB(at(rgb, 0), at(rgb, 1), at(rgb, 2));
  applyEnvironmentTint();
  placeLight(ST.keyLight, ST.L.az, ST.L.el, ST.L.cameraStrength);
  placeLight(ST.fillLight, -ST.L.az, Math.max(10, ST.L.el - 25), 0.22 * ST.L.cameraStrength);
  placeLight(ST.rimLight, 180, 60, 0.28 * ST.L.cameraStrength);
  if (ST.bounceLight) placeLight(ST.bounceLight, ST.L.az, BUILDER_BOUNCE_ELEVATION_DEG, ST.L.bounce || 0);
  ST.keyLight.castShadow = false;
  ST.keyLight.shadow.radius = ST.L.blur;
  if (ST.groundMat) ST.groundMat.opacity = ST.L.shadow;
  ST._envQ.copy(ST.camera.quaternion);
  if (ST.envSign < 0) ST._envQ.invert();
  ST.scene.environmentRotation.setFromQuaternion(ST._envQ);
}

export function authoredAppearance({ registry, geometryAppearances }: Pick<LoadedProject, 'registry' | 'geometryAppearances'>, key: string, sig: string, legacySigs: string[] = []) {
  const rec = geometryAppearances[geometryKeyOfEntry(registry.get(key), key)];
  const slots = rec?.slots && typeof rec.slots === 'object' ? rec.slots : null;
  if (!slots) return '';
  for (const candidate of [sig, ...legacySigs]) if (candidate && slots[candidate]) return slots[candidate];
  return '';
}

export function applyMaterials() {
  MODEL_STATE.matBuckets.forEach((b: MaterialBucket) => {
    b.mats.forEach((m: BuilderMaterial<THREE.MeshStandardMaterial>) => writeBucketValues(b, m));
  });
  ST.pivot.traverse(object => {
    if (object instanceof THREE.Mesh) syncTransparentEdges(object as THREE.Mesh);
  });
  ST.scene.environmentIntensity = ST.envIntensity;
  invalidate();
}

export function asLoaded(m: BuilderMaterial<THREE.MeshStandardMaterial>): MaterialValues {
  const { r, g, b } = m.color;
  return m.userData.asLoaded ??= { color: [r, g, b], metal: m.metalness, rough: m.roughness, opacity: Number.isFinite(m.opacity) ? m.opacity : 1 };
}

export function writeBucketValues(b: MaterialBucket, m: BuilderMaterial<THREE.MeshStandardMaterial>) {
  asLoaded(m);
  const op = b.cur.opacity == null ? 1 : b.cur.opacity;
  m.color.setRGB(at(b.cur.color, 0), at(b.cur.color, 1), at(b.cur.color, 2));
  m.metalness = b.cur.metal;
  m.roughness = b.cur.rough;
  m.opacity = op;
  m.transparent = op < 0.999;
  m.depthWrite = op >= 0.999;
  readableTransparentMaterial(m);
  m.userData.baseColor = [m.color.r, m.color.g, m.color.b];
  m.userData.baseOpacity = m.opacity;
  m.needsUpdate = true;
}

export function selEmissive() {
  const a = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || 'rgb(150, 150, 150)';
  if (a !== ST._selEmSrc) {
    ST._selEmSrc = a;
    ST._selEm.setStyle(a);
    const t = { h: 0, s: 0, l: 0 };
    ST._selEm.getHSL(t, THREE.SRGBColorSpace);
    ST._selEm.setHSL(t.h, Math.min(t.s, 0.75), highlightLightness(t.s), THREE.SRGBColorSpace);
  }
  return ST._selEm;
}

export function setPartHighlight(material: BuilderMaterial<THREE.MeshStandardMaterial>, k: number) {
  const data = material.userData;
  const base = data.baseColor || (data.baseColor = [material.color.r, material.color.g, material.color.b]);
  if (k <= 0) {
    if (!data.hlTint) return;
    material.color.setRGB(base[0], base[1], base[2]);
    material.emissive.setRGB(0, 0, 0);
    data.hlTint = 0;
    return;
  }
  const accent = selEmissive();
  _hlTint[0] = accent.r;
  _hlTint[1] = accent.g;
  _hlTint[2] = accent.b;
  const paint = highlightBlend(base, _hlTint, k);
  material.color.setRGB(paint.color[0], paint.color[1], paint.color[2]);
  material.emissive.setRGB(paint.emissive[0], paint.emissive[1], paint.emissive[2]);
  data.hlTint = k;
}

function migrateLookDocMats(j: LookDocument): Record<string, Partial<MaterialValues>> {
  if (!j?.mats || typeof j.mats !== 'object') return {};
  if (Number(j.matV) >= 7) return j.mats;
  const next: Record<string, Partial<MaterialValues>> = {}, collisions: string[] = [];
  for (const [sig, values] of Object.entries(j.mats)) {
    const text = String(sig || '');
    const ns = text.startsWith('n:') ? materialSigFromName(text.slice(2)) || text : text;
    if (next[ns] && ns !== sig) collisions.push(ns);
    next[ns] = values;
  }
  if (collisions.length) console.info('[builder] migrated look material key collisions:', [...new Set(collisions)]);
  j.mats = next;
  j.matV = 7;
  return next;
}

function applyLookMaterials(j: LookDocument) {
  const mats = migrateLookDocMats(j);
  const references = SETTINGS_STATE.MATERIAL_REFERENCES || {};
  if (mats && Number(j.matV) >= 7) MODEL_STATE.matBuckets.forEach((b: MaterialBucket) => {
    if (mats[b.sig] && !references[b.sig]) b.cur = Object.assign(clone(b.def), mats[b.sig]);
  });
}

function applyLookLighting(doc: LookDocument) {
  const global = SETTINGS_STATE.MATERIAL_REFERENCE_DOC;
  const j = global && Number(global.lightV) >= 9 && global.light ? global : doc;
  if (!j || Number(j.lightV) < 4) return;
  if (Number(j.lightV) >= 9) {
    if (typeof j.exposure === 'number') ST.renderer.toneMappingExposure = j.exposure;
    if (typeof j.env === 'number') ST.envIntensity = j.env;
    if (j.light && typeof j.light === 'object') {
      Object.assign(ST.L, normalizeLightSettings({ ...j.light }));
      normalizeLightSettings(ST.L);
    }
    return;
  }
  ST.renderer.toneMappingExposure = BUILDER_LOOK_PROFILE.exposure;
  ST.envIntensity = BUILDER_LOOK_PROFILE.environment;
  Object.assign(ST.L, LIGHT0);
}

function materialReferenceValues(base: MaterialValues, ref: Partial<MaterialValues> | null | undefined): MaterialValues {
  const next: MaterialValues = clone(base);
  if (!ref || typeof ref !== 'object') return next;
  if (Array.isArray(ref.color) && ref.color.length === 3 && ref.color.every(Number.isFinite)) next.color = ref.color.slice();
  for (const key of ['metal', 'rough', 'opacity'] as const) {
    const v = ref[key];
    if (typeof v === 'number' && Number.isFinite(v)) next[key] = v;
  }
  return next;
}

export function applyMaterialReferences(doc: MaterialReferenceDocument | null | undefined) {
  const mats = doc ? migrateLookDocMats(doc) : {};
  setSettings('MATERIAL_REFERENCES', mats || {});
  setSettings('MATERIAL_LIBRARY_NAMES', doc?.materialNames && typeof doc.materialNames === 'object' ? { ...doc.materialNames } : {});
  MODEL_STATE.matBuckets.forEach((b: MaterialBucket) => {
    b.sourceDef ??= clone(b.def);
    b.def = materialReferenceValues(b.sourceDef, mats[b.sig]);
    b.cur = clone(b.def);
    const label = SETTINGS_STATE.MATERIAL_LIBRARY_NAMES[b.sig];
    if (label) b.label = label;
  });
}

const lookSkeleton = (): LookDocument => ({ version: 2, _rev: 0, exposure: BUILDER_LOOK_PROFILE.exposure, env: BUILDER_LOOK_PROFILE.environment, mats: {}, materialNames: {}, light: {}, lightV: BUILDER_LOOK_VERSION, matV: 7 });
const lookDocValid = (doc: unknown): doc is LookDocument => validateLookDocument(doc).length === 0;

export function reapplyLookMaterials() {
  applyMaterialReferences(SETTINGS_STATE.MATERIAL_REFERENCE_DOC);
  const doc = LOOK_STATE.LOOKDOC;
  if (doc?.mats && Number(doc.matV) >= 6) applyLookMaterials(doc);
  applyMaterials();
}

export async function loadLook(opts: { requireMaterialReferences?: boolean } = {}) {
  const dataset = PROJECT_STATE.DS, seq = String(dataset?.seq || ''), begun = beginLookLoad(), load = leaseOf(() => begun.current() && dataset === PROJECT_STATE.DS && seq === String(PROJECT_STATE.DS?.seq || ''));
  const read = (name: string, apiLabel: string, acceptApi?: (doc: unknown) => boolean) => fetchApiOrStaticDoc({
    apiUrl: '/load-look?dataset=' + encodeURIComponent(name), staticPath: name && 'variants/_look/' + encodeURIComponent(name) + '.json', apiLabel, staticLabel: apiLabel + ' file',
    checkBundle: !acceptApi, ...(acceptApi ? { acceptApi } : {}), acceptStatic: lookDocValid, clearFailureOnStatic: true, owns: () => load.current(),
  });
  const [{ doc }, library] = await Promise.all([read(seq, 'load-look'), read(GLOBAL_LOOK_DATASET, 'Builder material library', lookDocValid)]);
  if (!load.current()) return;
  const references = lookDocValid(library.doc) ? library.doc : null, look = lookDocValid(doc) ? doc : lookSkeleton();
  setLook('LOOKDOC', look);
  if (typeof document !== 'undefined') document.documentElement.dataset.materialLibrary = references ? library.source : 'error';
  setSettings('MATERIAL_REFERENCE_DOC', references);
  applyMaterialReferences(references);
  applyLookLighting(look);
  if (look.mats && Number(look.matV) >= 6) applyLookMaterials(look);
  normalizeLightSettings(ST.L);
  ST.L.az = LIGHT0.az;
  ST.L.el = LIGHT0.el;
  ST.L.blur = LIGHT0.blur;
  if (opts.requireMaterialReferences === true && !references) throw new Error('Builder material library unavailable: ' + (library.failure || 'it is missing'));
}

export function validateLookDocument(doc: unknown): string[] {
  if (!isRecord(doc)) return [problemAt('', 'look must be an object')];
  const problems: string[] = [...requireFiniteNumber(doc.version, 'version')];
  if (doc._rev !== undefined && !(Number.isInteger(doc._rev) && (doc._rev as number) >= 0)) problems.push(problemAt('_rev', 'must be a revision count: a non-negative whole number'));
  for (const field of ['exposure', 'env', 'lightV', 'matV'] as const) if (doc[field] != null) problems.push(...requireFiniteNumber(doc[field], field));
  if (doc.materialNames != null) problems.push(...requireStringMap(doc.materialNames, 'materialNames'));
  if (doc.light != null) problems.push(...checkRecordEntries(doc.light, 'light', requireFiniteNumber));
  if (doc.mats != null) {
    problems.push(...checkRecordEntries(doc.mats, 'mats', (values, path) => {
      const shape = requireRecord(values, path);
      if (shape.length) return shape;
      const material = values as Record<string, unknown>, out: string[] = [];
      if (material.color !== undefined) out.push(...requireNumberTuple(material.color, childPath(path, 'color'), 3, 'must be three linear channels'));
      for (const field of ['metal', 'rough', 'opacity'] as const) if (material[field] !== undefined) out.push(...requireFiniteNumber(material[field], childPath(path, field)));
      return out;
    }));
  }
  return problems;
}

export type HighlightRGB = [number, number, number];
export const highlightLightness = (saturation: number): number => saturation > 1e-3 ? 0.28 : 0.72;
export function highlightBlend(base: HighlightRGB, tint: HighlightRGB, k: number): { color: HighlightRGB; emissive: HighlightRGB } {
  const t = k <= 0 ? 0 : k >= 1 ? 1 : k;
  return t <= 0 ? { color: [base[0], base[1], base[2]], emissive: [0, 0, 0] } : {
    color: [base[0] + (tint[0] - base[0]) * t, base[1] + (tint[1] - base[1]) * t, base[2] + (tint[2] - base[2]) * t],
    emissive: [tint[0] * t, tint[1] * t, tint[2] * t]
  };
}
