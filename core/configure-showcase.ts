import * as THREE from 'three';
import { ST } from './state.js';
import { PLAYER_STATE } from './state-player.js';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export const CONFIG_SHOWCASE_STORAGE_KEY = 'monolith_builder_showcase_spin_v1';
export const CONFIG_SHOWCASE_RADIANS_PER_MS = Math.PI * 2 / 60_000;
const CAD_Z_AXIS = new THREE.Vector3(0, 1, 0);
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'input', 'change', 'wheel'] as const;

interface ConfigureShowcaseView { position: THREE.Vector3; target: THREE.Vector3; up: THREE.Vector3 }
interface ConfigureShowcaseStatus {
  enabled: boolean;
  active: boolean;
  manual: boolean;
  suspended: boolean;
  returning: boolean;
  state: string;
  lastActivityAt: number
}
interface ConfigureShowcase {
  enter: (at?: number) => ConfigureShowcaseStatus;
  exit: () => ConfigureShowcaseStatus;
  setEnabled: (value: unknown, at?: number) => ConfigureShowcaseStatus;
  noteActivity: (at?: number) => ConfigureShowcaseStatus;
  noteViewportInput: (at?: number) => ConfigureShowcaseStatus;
  resume: (at?: number) => ConfigureShowcaseStatus;
  preserveSpinningView: <T>(run: (() => T) | null | undefined) => T | undefined;
  tick: (at?: number) => boolean;
  status: () => ConfigureShowcaseStatus;
}

const finiteTime = (v: unknown) => Number.isFinite(v) ? Number(v) : performance.now();
const viewSnapshot = (): ConfigureShowcaseView | null => ST.camera && ST.controls ? { position: ST.camera.position.clone(), target: ST.controls.target.clone(), up: ST.camera.up.clone() } : null;
function applyView(view: ConfigureShowcaseView | null | undefined) {
  if (!view || !ST.camera || !ST.controls) return false;
  ST.camera.position.copy(view.position);
  ST.controls.target.copy(view.target);
  ST.camera.up.copy(view.up).normalize();
  ST.camera.lookAt(ST.controls.target);
  ST.controls.update();
  return true;
}

export function measureConfigureHomeView(fit: (() => unknown) | null | undefined) {
  if (typeof fit !== 'function') return viewSnapshot();
  const live = viewSnapshot();
  if (!live) return null;
  fit();
  const home = viewSnapshot();
  applyView(live);
  return home;
}

export function readConfigureShowcaseEnabled(storage?: Pick<Storage, 'getItem'> | null, media: ((q: string) => MediaQueryList) | undefined = globalThis.matchMedia) {
  try {
    if (storage === undefined) storage = globalThis.localStorage;
    const raw = storage?.getItem(CONFIG_SHOWCASE_STORAGE_KEY);
    if (raw === '0' || raw === '1') return raw === '1';
  } catch (_) {}
  try { if (typeof media === 'function' && media('(prefers-reduced-motion: reduce)').matches) return false; } catch (_) {}
  return true;
}

export function persistConfigureShowcaseEnabled(enabled: boolean, storage?: Pick<Storage, 'setItem'> | null) {
  try {
    if (storage === undefined) storage = globalThis.localStorage;
    storage?.setItem(CONFIG_SHOWCASE_STORAGE_KEY, enabled ? '1' : '0');
    return true;
  } catch (_) { return false; }
}

export function syncConfigureShowcaseButton(button: HTMLElement | null | undefined, showcase: ConfigureShowcase | null | undefined) {
  if (!button || !showcase) return;
  const { enabled } = showcase.status();
  button.classList.toggle('on', enabled);
  button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  button.title = enabled ? 'Turn showcase rotation off' : 'Turn showcase rotation on';
}

export function bindConfigureShowcaseActivity(showcase: ConfigureShowcase | null | undefined, options: { root?: Document | HTMLElement; controls?: OrbitControls } = {}) {
  const root = options.root || globalThis.document, controls = options.controls || ST.controls;
  if (!showcase || !root || typeof root.addEventListener !== 'function') return () => {};
  const activity = () => showcase.noteActivity();
  const viewport = () => showcase.noteViewportInput();
  ACTIVITY_EVENTS.forEach(t => root.addEventListener(t, activity, { capture: true, passive: t === 'wheel' }));
  controls?.addEventListener?.('start', viewport);
  return () => {
    ACTIVITY_EVENTS.forEach(t => root.removeEventListener(t, activity, { capture: true }));
    controls?.removeEventListener?.('start', viewport);
  };
}

export function createConfigureShowcase(options: { enabled?: boolean; manualIdleMs?: number; sessionIdleMs?: number; returnMs?: number; homeView?: () => ConfigureShowcaseView | null } = {}): ConfigureShowcase {
  let enabled = options.enabled !== false;
  let active = false;
  let manual = false;
  let suspended = false;
  let lastActivityAt = 0;
  let lastTickAt = 0;
  let returning: { at: number; from: ConfigureShowcaseView; home: ConfigureShowcaseView; fromDir: THREE.Vector3; fromRadius: number; toRadius: number; turn: THREE.Quaternion } | null = null;
  const manualIdleMs = Number(options.manualIdleMs) || 60_000;
  const sessionIdleMs = Number(options.sessionIdleMs) || 300_000;
  const returnMs = Number(options.returnMs) || 900;

  const status = (): ConfigureShowcaseStatus => ({ enabled, active, manual, suspended, returning: !!returning, state: !enabled ? 'disabled' : !active ? 'inactive' : suspended ? 'suspended' : manual ? 'manual' : returning ? 'returning' : 'spinning', lastActivityAt });
  const publish = () => {
    const v = status();
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.dataset.configureShowcase = v.state;
      document.documentElement.dataset.configureShowcaseEnabled = v.enabled ? 'true' : 'false';
    }
    return v;
  };
  const reset = (at: number) => {
    manual = false;
    suspended = false;
    returning = null;
    lastActivityAt = at;
    lastTickAt = at;
    return publish();
  };
  const noteActivity = (at = performance.now()) => {
    if (!active) return status();
    const was = suspended;
    lastActivityAt = lastTickAt = finiteTime(at);
    suspended = false;
    return was ? publish() : status();
  };
  const enter = (at = performance.now()) => {
    active = true;
    return reset(finiteTime(at));
  };
  const exit = () => {
    active = false;
    manual = false;
    suspended = false;
    returning = null;
    lastTickAt = 0;
    return publish();
  };
  const setEnabled = (value: unknown, at = performance.now()) => {
    enabled = !!value;
    return reset(finiteTime(at));
  };
  const noteViewportInput = (at = performance.now()) => {
    noteActivity(at);
    if (active && enabled) {
      manual = true;
      returning = null;
    }
    return publish();
  };
  const resume = (at = performance.now()) => {
    noteActivity(at);
    manual = false;
    returning = null;
    return publish();
  };

  function preserveSpinningView<T>(run: (() => T) | null | undefined): T | undefined {
    if (typeof run !== 'function') return undefined;
    const preserved = status().state === 'spinning' ? viewSnapshot() : null;
    try { return run(); } finally {
      if (preserved && ST.camera && ST.controls) {
        const dir = preserved.position.clone().sub(preserved.target);
        const radius = ST.camera.position.distanceTo(ST.controls.target);
        if (dir.lengthSq() > 0 && radius > 0) {
          ST.camera.position.copy(ST.controls.target).addScaledVector(dir.normalize(), radius);
          ST.camera.up.copy(CAD_Z_AXIS);
          ST.camera.lookAt(ST.controls.target);
          ST.controls.update();
        }
      }
    }
  }

  function beginReturn(at: number) {
    const home = options.homeView?.() ?? null, from = viewSnapshot();
    const fromOff = from?.position.clone().sub(from.target);
    const toOff = home?.position.clone().sub(home.target);
    const fromRadius = fromOff?.length() || 0, toRadius = toOff?.length() || 0;
    if (!home || !from || !fromOff || !toOff || !(fromRadius > 0) || !(toRadius > 0)) {
      manual = false;
      returning = null;
      lastTickAt = at;
      return;
    }
    const fromDir = fromOff.multiplyScalar(1 / fromRadius);
    const toDir = toOff.multiplyScalar(1 / toRadius);
    returning = { at, from, home, fromDir, fromRadius, toRadius, turn: new THREE.Quaternion().setFromUnitVectors(fromDir, toDir) };
    manual = false;
    publish();
  }

  function tick(at = performance.now()) {
    at = finiteTime(at);
    if (!active || !enabled || !ST.camera || !ST.controls || PLAYER_STATE.camTween || PLAYER_STATE.pvTrans) return false;
    if (at - lastActivityAt >= sessionIdleMs) {
      if (!suspended) {
        suspended = true;
        returning = null;
        publish();
      }
      lastTickAt = at;
      return false;
    }
    if (suspended) return false;
    if (manual) {
      lastTickAt = at;
      if (at - lastActivityAt < manualIdleMs) return false;
      beginReturn(at);
    }
    if (returning) {
      const q = Math.max(0, Math.min(1, (at - returning.at) / returnMs));
      const k = 1 - Math.pow(1 - q, 4);
      const target = returning.from.target.clone().lerp(returning.home.target, k);
      const dir = returning.fromDir.clone().applyQuaternion(new THREE.Quaternion().identity().slerp(returning.turn, k)).normalize();
      ST.controls.target.copy(target);
      ST.camera.position.copy(target).addScaledVector(dir, returning.fromRadius + (returning.toRadius - returning.fromRadius) * k);
      ST.camera.up.copy(returning.from.up).lerp(returning.home.up, k).normalize();
      ST.camera.lookAt(ST.controls.target);
      ST.controls.update();
      if (q >= 1) {
        applyView(returning.home);
        returning = null;
        lastTickAt = at;
        publish();
      }
      return true;
    }
    const dt = Math.max(0, Math.min(100, at - lastTickAt));
    lastTickAt = at;
    if (!(dt > 0)) return false;
    const offset = ST.camera.position.clone().sub(ST.controls.target);
    if (!(offset.lengthSq() > 0)) return false;
    ST.camera.position.copy(ST.controls.target).add(offset.applyAxisAngle(CAD_Z_AXIS, CONFIG_SHOWCASE_RADIANS_PER_MS * dt));
    ST.camera.up.copy(CAD_Z_AXIS);
    ST.camera.lookAt(ST.controls.target);
    ST.controls.update();
    return true;
  }

  publish();
  return { enter, exit, setEnabled, noteActivity, noteViewportInput, resume, preserveSpinningView, tick, status };
}
