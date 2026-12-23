import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { LOOK_STATE, ST, beginLookLoad, setLook } from './state.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { SETTINGS_STATE, setSettings } from './state-settings.js';
import { at } from './checked.js';
import { bundleLacksData, fetchData, runtimeResourceURL, staticBundleId } from './data-transport.js';
import { BUILDER_DEPLOY, LSLOOK, LSLOOK_GLOBAL, LSLOOK_LOCK } from './constants.js';
import { readableTransparentMaterial, syncTransparentEdges } from './transparent-material.js';
import { invalidate } from './instance.js';
import { materialSigFromName } from './material-identity.js';
import { clone, geometryKeyOfEntry } from './util.js';
import { loadResponse } from './save-response.js';
import { errorMessage } from './doc-loader.js';
import { checkRecordEntries, childPath, documentRefusal, isRecord, problemAt, requireFiniteNumber, requireNumberTuple, requireRecord, requireString, requireStringMap } from './doc-check.js';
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
export interface LookLoadStatus {
  reason: string;
  detail: string;
  recoveryAvailable: boolean;
  blocksSave?: boolean
}
export type AppearanceMap = Record<string, string>;
export interface AppearanceCatalog {
  schema: number;
  source?: Record<string, unknown>;
  materials: Record<string, unknown>;
  aliases?: Record<string, string>;
  map?: AppearanceMap
}
export type AppearanceDocument = AppearanceMap | AppearanceCatalog;

const _hlTint: HighlightRGB = [0, 0, 0], _ldir = new THREE.Vector3();
export const LIGHT0 = { ...DEFAULT_LIGHT_SETTINGS, az: 325, el: 40, shadow: 0.30, blur: 4 };
const GLOBAL_LOOK_DATASET = '_global';
export const APPEARANCE_DOCUMENT_LABEL = 'Project appearances';
const LOOK_DOCUMENT_LABEL = 'Look';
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
    ST.groundMat = new THREE.ShadowMaterial({ transparent: true, opacity: ST.L.shadow, depthWrite: !BUILDER_DEPLOY });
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
export const builderEnvironmentFailed = () => environmentExhausted;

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
  if (BUILDER_DEPLOY) ST.pivot.traverse(object => {
    if (object instanceof THREE.Mesh) syncTransparentEdges(object as THREE.Mesh);
  });
  ST.scene.environmentIntensity = ST.envIntensity;
  invalidate();
}

export function asLoaded(m: THREE.MeshStandardMaterial): MaterialValues {
  const { r, g, b } = m.color;
  return (m.userData.asLoaded ??= { color: [r, g, b], metal: m.metalness, rough: m.roughness, opacity: Number.isFinite(m.opacity) ? m.opacity : 1 }) as MaterialValues;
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
  if (BUILDER_DEPLOY) readableTransparentMaterial(m);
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

function readLookStorageDraft(key: string): { draft: LookDocument | null; error: string } {
  if (typeof localStorage === 'undefined') return { draft: null, error: '' };
  let raw = '';
  try { raw = localStorage.getItem(key) || ''; } catch (e) { return { draft: null, error: 'read failed: ' + errorMessage(e) }; }
  if (!raw) return { draft: null, error: '' };
  let doc: unknown = null;
  try { doc = JSON.parse(raw); } catch (e) { return { draft: null, error: 'parse failed: ' + errorMessage(e) }; }
  const problems = validateLookDocument(doc);
  return problems.length ? { draft: null, error: errorMessage(documentRefusal('Look recovery draft', key, problems)) } : { draft: doc as LookDocument, error: '' };
}

function setLookLoadStatus(reason: string, detail: string, draft: LookDocument | null, blocksSave = false) {
  setLook('_lookRecoveryDraft', draft || null);
  setLook('_lookLoadStatus', { reason, detail: detail || '', recoveryAvailable: !!draft, blocksSave });
}

function isLookLocked() {
  try { return typeof localStorage !== 'undefined' && localStorage.getItem(LSLOOK_LOCK) === '1'; } catch { return false; }
}
export function setLookLocked(locked: boolean) {
  try {
    if (typeof localStorage !== 'undefined') {
      if (locked) localStorage.setItem(LSLOOK_LOCK, '1');
      else localStorage.removeItem(LSLOOK_LOCK);
    }
  } catch {}
}
const writeLookStorage = (key: string, doc: unknown) => { try { localStorage.setItem(key, JSON.stringify(doc)); } catch {} };

export function reapplyLookMaterials() {
  applyMaterialReferences(SETTINGS_STATE.MATERIAL_REFERENCE_DOC);
  const doc = LOOK_STATE.LOOKDOC;
  if (doc?.mats && Number(doc.matV) >= 6) applyLookMaterials(doc);
  applyMaterials();
}

async function loadStaticLook(dataset: string): Promise<{ doc: LookDocument | null; failure: string }> {
  if (!dataset) return { doc: null, failure: 'missing look dataset' };
  try {
    const path = 'variants/_look/' + encodeURIComponent(dataset) + '.json', response = await fetchData(path);
    if (!response.ok) return { doc: null, failure: 'static look HTTP ' + response.status };
    const doc: unknown = await response.json(), problems = validateLookDocument(doc);
    return problems.length ? { doc: null, failure: errorMessage(documentRefusal(LOOK_DOCUMENT_LABEL, path, problems)) } : { doc: doc as LookDocument, failure: '' };
  } catch (error) { return { doc: null, failure: errorMessage(error) || 'static look failed to load' }; }
}

async function fetchLookJson(dataset: string, labels: { notOk: string; httpPrefix: string; failed: string }, validate?: (doc: unknown) => boolean) {
  if (staticBundleId()) return { doc: null as unknown, failure: '', error: null as unknown };
  try {
    const r = await fetch('/load-look?dataset=' + encodeURIComponent(dataset), { cache: 'no-store' });
    if (!r.ok) return { doc: null as unknown, failure: labels.httpPrefix + r.status, error: null as unknown };
    const j = loadResponse(await r.json());
    return j.ok && (!validate || validate(j.doc)) ? { doc: j.doc, failure: '', error: null as unknown } : { doc: null as unknown, failure: j.error || labels.notOk, error: null as unknown };
  } catch (e) { return { doc: null as unknown, failure: errorMessage(e) || labels.failed, error: e }; }
}

export async function loadLook(opts: { requireMaterialReferences?: boolean } = {}) {
  const epoch = beginLookLoad();
  const dataset = PROJECT_STATE.DS;
  const datasetKey = String(PROJECT_STATE.DS?.seq || '');
  const load = leaseOf(() => epoch.current() && dataset === PROJECT_STATE.DS && datasetKey === String(PROJECT_STATE.DS?.seq || ''));
  const locked = isLookLocked();
  const lookDataset = locked ? GLOBAL_LOOK_DATASET : (PROJECT_STATE.DS?.seq || '');
  setLook('lookLocked', locked);
  setLook('_lookLoadStatus', { reason: 'loading', detail: '', recoveryAvailable: !!LOOK_STATE._lookRecoveryDraft, blocksSave: true });
  const primary = await fetchLookJson(lookDataset || '', { notOk: 'load-look returned not ok', httpPrefix: 'load-look HTTP ', failed: 'load-look failed' });
  let doc: unknown = primary.doc;
  let failure = primary.failure;
  let referenceDoc: unknown = null;
  let referenceFailure = '';
  let globalReadError = '';
  let staticFallback = false;
  let globalStorageFallback = false;
  let referenceStaticFallback = false;
  if (!load.current()) return;
  if (!doc && lookDataset && (failure || staticBundleId()) && !bundleLacksData('variants/_look/' + encodeURIComponent(lookDataset) + '.json')) {
    const staticLook = await loadStaticLook(lookDataset);
    if (staticLook.doc) {
      doc = staticLook.doc;
      failure = '';
      staticFallback = true;
    }
    else if (!failure && staticBundleId()) failure = staticLook.failure;
  }
  if (!load.current()) return;
  if (locked && !doc) {
    const globalDraft = readLookStorageDraft(LSLOOK_GLOBAL);
    globalReadError = globalDraft.error || '';
    if (globalDraft.draft) {
      doc = globalDraft.draft;
      failure = '';
      globalStorageFallback = true;
    }
  }
  if (locked) referenceDoc = doc;
  else {
    const ref = await fetchLookJson(GLOBAL_LOOK_DATASET, { notOk: 'Builder material library is missing', httpPrefix: 'Builder material library HTTP ', failed: 'Builder material library failed to load' }, lookDocValid);
    referenceDoc = ref.doc;
    referenceFailure = ref.failure;
    if (!load.current()) return;
    if (!referenceDoc) {
      const staticRef = await loadStaticLook(GLOBAL_LOOK_DATASET);
      if (staticRef.doc) {
        referenceDoc = staticRef.doc;
        referenceFailure = '';
        referenceStaticFallback = true;
      }
      else if (!referenceFailure) referenceFailure = staticRef.failure;
    }
  }
  if (!load.current()) return;
  setLook('lookLoadError', primary.error);
  setLook('_lookStaticFallback', staticFallback);
  setLook('_lookGlobalStorageFallback', globalStorageFallback);
  setSettings('_materialReferenceStaticFallback', referenceStaticFallback);
  setLook('_lookGlobalReadError', !!globalReadError);
  setLook('_lookGlobalReadDetail', globalReadError);
  const recover = (reason: string, detail: string, blocksSave: boolean) => {
    const recovery = readLookStorageDraft(LSLOOK);
    setLook('_lookRecoveryReadError', !!recovery.error);
    setLook('_lookRecoveryReadDetail', recovery.error || '');
    setLookLoadStatus(reason, detail, recovery.draft, blocksSave);
    setLook('LOOKDOC', lookSkeleton());
  };
  if (doc && !lookDocValid(doc)) recover('invalid-durable', errorMessage(documentRefusal(LOOK_DOCUMENT_LABEL, 'variants/_look/' + (lookDataset || GLOBAL_LOOK_DATASET) + '.json', validateLookDocument(doc))), true);
  else if (lookDocValid(doc)) {
    setLook('LOOKDOC', doc);
    writeLookStorage(LSLOOK, doc);
    if (locked) writeLookStorage(LSLOOK_GLOBAL, doc);
    setLook('_lookRecoveryReadError', false);
    setLook('_lookRecoveryReadDetail', '');
    setLookLoadStatus('loaded', '', null);
  } else recover(failure ? 'load-error' : 'missing-durable', failure, !!failure);
  const validRef = referenceDoc && lookDocValid(referenceDoc) ? referenceDoc : null;
  setSettings('materialReferenceLoadError', validRef ? '' : referenceFailure || 'Builder material library is missing');
  if (typeof document !== 'undefined') document.documentElement.dataset.materialLibrary = validRef ? (SETTINGS_STATE._materialReferenceStaticFallback ? 'static' : 'api') : 'error';
  setSettings('MATERIAL_REFERENCE_DOC', validRef);
  applyMaterialReferences(validRef);
  if (validRef) writeLookStorage(LSLOOK_GLOBAL, validRef);
  const active = LOOK_STATE.LOOKDOC || lookSkeleton();
  applyLookLighting(active);
  if (active.mats && Number(active.matV) >= 6) applyLookMaterials(active);
  normalizeLightSettings(ST.L);
  ST.L.az = LIGHT0.az;
  ST.L.el = LIGHT0.el;
  ST.L.blur = LIGHT0.blur;
  if (opts.requireMaterialReferences === true && !SETTINGS_STATE.MATERIAL_REFERENCE_DOC) {
    throw new Error('Builder material library unavailable: ' + SETTINGS_STATE.materialReferenceLoadError);
  }
}

const isAppearanceCatalog = (doc: unknown): doc is AppearanceCatalog => isRecord(doc) && 'schema' in doc;

export function appearanceMap(doc: unknown): AppearanceMap {
  const source = isRecord(doc) ? (isAppearanceCatalog(doc) ? doc.map : doc) : null;
  if (!isRecord(source)) return {};
  const map: AppearanceMap = {};
  for (const [key, value] of Object.entries(source)) if (typeof value === 'string') map[key] = value;
  return map;
}

export function validateAppearanceDocument(doc: unknown): string[] {
  if (!isRecord(doc)) return [problemAt('', 'appearances must be an object')];
  if (!isAppearanceCatalog(doc)) return checkRecordEntries(doc, '', (material, path) => requireString(material, path, { nonEmpty: true }));
  const problems: string[] = [...requireFiniteNumber(doc.schema, 'schema')];
  if (typeof doc.schema === 'number' && doc.schema !== 1) problems.push(problemAt('schema', 'appearance catalog schema must be 1, not ' + doc.schema));
  if (doc.source !== undefined) problems.push(...requireRecord(doc.source, 'source'));
  const materialsShape = requireRecord(doc.materials, 'materials');
  problems.push(...materialsShape);
  if (!materialsShape.length) {
    if (!Object.keys(doc.materials).length) problems.push(problemAt('materials', 'an appearance catalog with no materials describes nothing'));
    problems.push(...checkRecordEntries(doc.materials, 'materials', requireRecord));
  }
  if (doc.aliases !== undefined) problems.push(...requireStringMap(doc.aliases, 'aliases', { nonEmptyValues: true }));
  if (doc.map !== undefined) {
    const mapShape = requireStringMap(doc.map, 'map', { nonEmptyValues: true });
    problems.push(...mapShape);
    if (!mapShape.length && !materialsShape.length) {
      for (const [component, material] of Object.entries(doc.map as Record<string, string>)) {
        if (!(material in doc.materials)) problems.push(problemAt(childPath('map', component), 'names a material the catalog does not define: ' + JSON.stringify(material)));
      }
    }
  }
  return problems;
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
