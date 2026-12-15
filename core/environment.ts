import { at } from './checked.js';

export const BUILDER_ENVIRONMENT_SIGMA = 0;
export const BUILDER_ENVIRONMENT_WIDTH = 512;
export const BUILDER_ENVIRONMENT_HEIGHT = 256;
export const BUILDER_ENVIRONMENT_URL = 'assets/environments/studio_small_08_1k.hdr';
export const BUILDER_LOOK_VERSION = 10;
export const BUILDER_LOOK_PROFILE = Object.freeze({ exposure: 1, environment: 1, rig: 0.35 });
export const BUILDER_ENVIRONMENT_LIGHT_CEILING = 5;
export const BUILDER_CAMERA_LIGHT_CEILING = 10;
export const BUILDER_BOUNCE_CEILING = BUILDER_CAMERA_LIGHT_CEILING;
export const BUILDER_BOUNCE_ELEVATION_DEG = -78;
export const BUILDER_CAMERA_KELVIN_MIN = 1800;
export const BUILDER_CAMERA_KELVIN_MAX = 9000;
const SHOWROOM_GLOW = ((): number[] => {
  const root = typeof document === 'undefined' ? null : document.documentElement;
  const channels = root && typeof getComputedStyle === 'function' ? String(getComputedStyle(root).getPropertyValue?.('--glow-rgb')).split(',').map(Number) : [];
  return channels.length === 3 && channels.every(value => Number.isInteger(value) && value >= 0 && value <= 255) ? channels : [255, 255, 255];
})();
export const BUILDER_ENVIRONMENT_TINT_HEX = '#' + SHOWROOM_GLOW.map(value => value.toString(16).padStart(2, '0')).join('');

export const LOOK_INTENSITY_STEP = 0.1;
export const LOOK_TEMPERATURE_STEP = 100;
export function roundLookIntensity(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 10) / 10 : 0;
}
export function formatLookIntensity(value: unknown) {
  return roundLookIntensity(value).toFixed(1);
}
export function roundLookDocIntensities<T extends { exposure?: unknown; env?: unknown; light?: LightSettings }>(doc: T): T {
  if (!doc || typeof doc !== 'object') return doc;
  if (Number.isFinite(Number(doc.exposure))) (doc as { exposure?: number }).exposure = roundLookIntensity(doc.exposure);
  if (Number.isFinite(Number(doc.env))) (doc as { env?: number }).env = roundLookIntensity(doc.env);
  const light = doc.light;
  if (light && typeof light === 'object') {
    if (Number.isFinite(Number(light.ambientTint))) light.ambientTint = roundLookIntensity(light.ambientTint);
    if (Number.isFinite(Number(light.cameraStrength))) light.cameraStrength = roundLookIntensity(light.cameraStrength);
    if (Number.isFinite(Number(light.bounce))) light.bounce = roundLookIntensity(light.bounce);
  }
  return doc;
}

export interface LightSettings {
  ambientR?: number;
  ambientG?: number;
  ambientB?: number;
  ambientTint?: number;
  cameraStrength?: number;
  cameraTemperature?: number;
  bounce?: number;
  warmth?: number;
  cameraWarmth?: number;
  keyWarmth?: number;
  fillWarmth?: number;
  rimWarmth?: number;
  ambientWarmth?: number;
  harsh?: number;
}
export type NormalizedLightSettings = Required<Pick<LightSettings, 'ambientR' | 'ambientG' | 'ambientB' | 'ambientTint' | 'cameraStrength' | 'cameraTemperature'>> & LightSettings;

export function srgbToLinear(value: number): number {
  const channel = Math.max(0, Math.min(1, Number(value) || 0));
  return channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
}

export const DEFAULT_LIGHT_SETTINGS = Object.freeze({
  ambientR: srgbToLinear(at(SHOWROOM_GLOW, 0) / 255),
  ambientG: srgbToLinear(at(SHOWROOM_GLOW, 1) / 255),
  ambientB: srgbToLinear(at(SHOWROOM_GLOW, 2) / 255),
  ambientTint: 0.18,
  cameraStrength: BUILDER_LOOK_PROFILE.rig,
  cameraTemperature: 6000,
});

function clampLegacyWarmth(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, number)) : 50;
}

function legacyKelvinFromWarmth(value: unknown) {
  return 3000 + clampLegacyWarmth(value) * 60;
}

export function clampCameraTemperature(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(BUILDER_CAMERA_KELVIN_MIN, Math.min(BUILDER_CAMERA_KELVIN_MAX, number)) : DEFAULT_LIGHT_SETTINGS.cameraTemperature;
}

function clampUnit(value: unknown, fallback: number) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback;
}

export function normalizeLightSettings(light: LightSettings | null | undefined): NormalizedLightSettings {
  const target: LightSettings = light && typeof light === 'object' ? light : {};
  const legacyWarmth = Number.isFinite(target.keyWarmth) ? target.keyWarmth : target.warmth;
  const legacyTemperature = Number.isFinite(target.cameraWarmth) ? legacyKelvinFromWarmth(target.cameraWarmth) : (Number.isFinite(legacyWarmth) ? legacyKelvinFromWarmth(legacyWarmth) : DEFAULT_LIGHT_SETTINGS.cameraTemperature);
  if (!Number.isFinite(target.cameraTemperature)) target.cameraTemperature = legacyTemperature;
  target.cameraTemperature = clampCameraTemperature(target.cameraTemperature);
  if (!Number.isFinite(target.cameraStrength)) target.cameraStrength = typeof target.harsh === 'number' && Number.isFinite(target.harsh) ? target.harsh : DEFAULT_LIGHT_SETTINGS.cameraStrength;
  target.cameraStrength = Math.max(0, Math.min(BUILDER_CAMERA_LIGHT_CEILING, Number(target.cameraStrength)));
  target.bounce = Number.isFinite(Number(target.bounce)) ? Math.max(0, Math.min(BUILDER_BOUNCE_CEILING, Number(target.bounce))) : 0;
  target.ambientR = clampUnit(target.ambientR, DEFAULT_LIGHT_SETTINGS.ambientR);
  target.ambientG = clampUnit(target.ambientG, DEFAULT_LIGHT_SETTINGS.ambientG);
  target.ambientB = clampUnit(target.ambientB, DEFAULT_LIGHT_SETTINGS.ambientB);
  target.ambientTint = clampUnit(target.ambientTint, DEFAULT_LIGHT_SETTINGS.ambientTint);
  delete target.warmth;
  delete target.cameraWarmth;
  delete target.keyWarmth;
  delete target.fillWarmth;
  delete target.rimWarmth;
  delete target.ambientWarmth;
  delete target.harsh;
  return target as NormalizedLightSettings;
}

export function kelvinRGB(k: number) {
  k /= 100;
  let r: number;
  let g: number;
  let b: number;
  if (k <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(k) - 161.1195681661;
  }
  else {
    r = 329.698727446 * Math.pow(k - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(k - 60, -0.0755148492);
  }
  if (k >= 66) b = 255; else if (k <= 19) b = 0; else b = 138.5177312231 * Math.log(k - 10) - 305.0447927307;
  const c = (v: number) => Math.max(0, Math.min(255, v)) / 255;
  return [c(r), c(g), c(b)];
}

export interface EnvironmentPixels { data: ArrayLike<number>; width: number; height: number }

export const NEUTRAL_ENVIRONMENT_GAIN = Object.freeze([1, 1, 1]);

function gainTriplet(gain: ArrayLike<number> | null | undefined) {
  if (!gain || gain.length !== 3) return NEUTRAL_ENVIRONMENT_GAIN as unknown as number[];
  const values = [0, 1, 2].map(index => Number(gain[index]));
  return values.every(value => Number.isFinite(value) && value > 0) ? values : (NEUTRAL_ENVIRONMENT_GAIN as unknown as number[]);
}

export function environmentSourceWhite(source: EnvironmentPixels | null | undefined): number[] {
  const data = source && source.data;
  const width = Math.trunc(Number(source && source.width) || 0);
  const height = Math.trunc(Number(source && source.height) || 0);
  if (!data || typeof data.length !== 'number' || width <= 0 || height <= 0 || data.length < width * height * 4) throw new TypeError('environment source must contain width x height RGBA pixels');
  const half = data instanceof Uint16Array;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumY = 0;
  for (let y = 0; y < height; y++) {
    const solid = Math.sin(Math.PI * (y + 0.5) / height);
    if (solid <= 0) continue;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = half ? halfToFloat(at(data, i)) : Number(data[i]);
      const g = half ? halfToFloat(at(data, i + 1)) : Number(data[i + 1]);
      const b = half ? halfToFloat(at(data, i + 2)) : Number(data[i + 2]);
      if (!(Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b))) continue;
      const cr = Math.max(0, r);
      const cg = Math.max(0, g);
      const cb = Math.max(0, b);
      sumR += solid * cr;
      sumG += solid * cg;
      sumB += solid * cb;
      sumY += solid * (0.2126 * cr + 0.7152 * cg + 0.0722 * cb);
    }
  }
  if (!(sumY > 0)) return NEUTRAL_ENVIRONMENT_GAIN as unknown as number[];
  return [sumR / sumY, sumG / sumY, sumB / sumY];
}

export function environmentNeutralizationGain(source: EnvironmentPixels | null | undefined): number[] {
  const white = environmentSourceWhite(source);
  return normalizedEnvironmentTint(white.map(value => value > 0 ? 1 / value : 1));
}

export function environmentTintRGB(light: LightSettings | null | undefined, neutralization?: ArrayLike<number> | null) {
  const settings = normalizeLightSettings(Object.assign({}, light));
  const amount = settings.ambientTint;
  const gain = gainTriplet(neutralization);
  const kelvin = kelvinRGB(settings.cameraTemperature);
  return normalizedEnvironmentTint([
    at(gain, 0) * at(kelvin, 0) * (1 + (settings.ambientR - 1) * amount),
    at(gain, 1) * at(kelvin, 1) * (1 + (settings.ambientG - 1) * amount),
    at(gain, 2) * at(kelvin, 2) * (1 + (settings.ambientB - 1) * amount),
  ]);
}

export function environmentTintKey(settings: NormalizedLightSettings, neutralization?: ArrayLike<number> | null) {
  const gain = gainTriplet(neutralization);
  return [settings.ambientR, settings.ambientG, settings.ambientB, settings.ambientTint, settings.cameraTemperature, at(gain, 0), at(gain, 1), at(gain, 2)]
    .map(value => (+value).toFixed(5)).join(':');
}

export function builderEnvironmentLuminance(u: unknown, v: unknown) {
  const longitude = (Number(u) || 0) * Math.PI * 2 - Math.PI;
  const latitude = (0.5 - (Number(v) || 0)) * Math.PI;
  const y = Math.sin(latitude);
  const base = 0.37 + 0.18 * ((y + 1) * 0.5);
  const horizon = 0.07 * Math.exp(-Math.pow(y / 0.52, 2));
  const wrap = 0.035 * (0.5 + 0.5 * Math.cos(longitude - 0.7));
  return Math.min(0.70, base + horizon + wrap);
}

export const BUILDER_ENVIRONMENT_FALLBACK_PEAK = 0.70;

export const BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE = 0.5;

export function fallbackEnvironmentScale(tint: ArrayLike<number> | null | undefined, peak: number = BUILDER_ENVIRONMENT_FALLBACK_PEAK) {
  if (!tint || tint.length !== 3) return 1;
  const top = Math.max(Number(tint[0]) || 0, Number(tint[1]) || 0, Number(tint[2]) || 0) * (Number(peak) || 0);
  return top > 1 ? 1 / top : 1;
}

export function normalizedEnvironmentTint(rgb: unknown): number[] {
  if (!Array.isArray(rgb) || rgb.length !== 3) throw new TypeError('environment tint must be an RGB triplet');
  const values = rgb.map(value => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
  const luminance = 0.2126 * at(values, 0) + 0.7152 * at(values, 1) + 0.0722 * at(values, 2) || 1;
  return values.map(value => value / luminance);
}

const _halfF32 = new Float32Array(1), _halfU32 = new Uint32Array(_halfF32.buffer);
export function halfToFloat(half: number) {
  const sign = (half & 0x8000) ? -1 : 1;
  const exponent = (half & 0x7C00) >> 10;
  const fraction = half & 0x03FF;
  if (exponent === 0) return sign * Math.pow(2, -14) * (fraction / 1024);
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * Math.pow(2, exponent - 15) * (1 + fraction / 1024);
}
export function floatToHalf(value: number) {
  _halfF32[0] = value;
  const bits = at(_halfU32, 0);
  const sign = (bits >> 16) & 0x8000;
  const fraction = bits & 0x7FFFFF;
  const exponent = ((bits >> 23) & 0xFF) - 127 + 15;
  if (exponent <= 0) return exponent < -10 ? sign : (sign | ((fraction | 0x800000) >> (1 - exponent + 13)));
  if (exponent >= 31) return sign | 0x7C00;
  return sign | (exponent << 10) | (fraction >> 13);
}

let _tintScratch: Uint16Array | null = null;

export function tintEnvironmentData(source: ArrayLike<number> | null | undefined, rgb: unknown) {
  if (!source || typeof source.length !== 'number' || source.length % 4 !== 0) throw new TypeError('environment data must contain RGBA pixels');
  const tint = normalizedEnvironmentTint(rgb);
  if (source instanceof Uint16Array) {
    if (!_tintScratch || _tintScratch.length !== source.length) _tintScratch = new Uint16Array(source.length);
    const half = _tintScratch;
    for (let i = 0; i < source.length; i += 4) {
      half[i] = floatToHalf(halfToFloat(at(source, i)) * at(tint, 0));
      half[i + 1] = floatToHalf(halfToFloat(at(source, i + 1)) * at(tint, 1));
      half[i + 2] = floatToHalf(halfToFloat(at(source, i + 2)) * at(tint, 2));
      half[i + 3] = at(source, i + 3);
    }
    return half;
  }
  const data = new Float32Array(source.length);
  for (let i = 0; i < source.length; i += 4) {
    data[i] = at(source, i) * at(tint, 0);
    data[i + 1] = at(source, i + 1) * at(tint, 1);
    data[i + 2] = at(source, i + 2) * at(tint, 2);
    data[i + 3] = at(source, i + 3);
  }
  return data;
}

interface EnvironmentSource { isTexture?: boolean; dispose?: () => void }
interface EnvironmentGenerator<T> {
  fromEquirectangular?: (texture: never) => T;
  fromScene?: (scene: never, sigma?: number) => T
}
export function buildBuilderEnvironment<T>(pmrem: EnvironmentGenerator<T> | null | undefined, environment: EnvironmentSource | null | undefined): T {
  if (!pmrem) throw new TypeError('PMREM generator is required');
  if (!environment) throw new TypeError('environment source is required');
  const fromTexture = environment.isTexture && typeof pmrem.fromEquirectangular === 'function';
  if (!fromTexture && typeof pmrem.fromScene !== 'function') throw new TypeError('PMREM generator cannot process the environment source');
  try {
    const factory = fromTexture ? pmrem.fromEquirectangular : pmrem.fromScene;
    return Reflect.apply(factory as (...args: unknown[]) => T, pmrem, fromTexture ? [environment] : [environment, BUILDER_ENVIRONMENT_SIGMA]);
  }
  finally { if (typeof environment.dispose === 'function') environment.dispose(); }
}
