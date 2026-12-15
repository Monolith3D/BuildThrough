import * as THREE from 'three';
import { ST } from './state.js';
import { PLAYER_STATE } from './state-player.js';
import { at } from './checked.js';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

interface SpaceMouseAxes { x: number; y: number; z: number }
interface SpaceMouseRotation { pitch: number; roll: number; yaw: number }
interface SpaceMouseMotion { translation: SpaceMouseAxes; rotation: SpaceMouseRotation }
interface SpaceMouseCollection { usagePage: number; usage: number }
interface SpaceMouseInputReportEvent { reportId: number; data: DataView }
interface DecodedSpaceMouseReport { translation?: SpaceMouseAxes; rotation?: SpaceMouseRotation }
interface SpaceMouseDevice {
  vendorId: number;
  productId: number;
  productName: string;
  collections: SpaceMouseCollection[];
  opened: boolean;
  open: () => Promise<void>;
  close: () => Promise<void>;
  addEventListener: (type: 'inputreport', listener: (event: SpaceMouseInputReportEvent) => void) => void;
  removeEventListener: (type: 'inputreport', listener: (event: SpaceMouseInputReportEvent) => void) => void;
}
interface HidConnectionEvent { device: SpaceMouseDevice }
interface HidApi {
  getDevices: () => Promise<SpaceMouseDevice[]>; requestDevice: (options: { filters: Array<{ vendorId: number; usagePage: number; usage: number }> }) => Promise<SpaceMouseDevice[]>;
  addEventListener: (type: 'connect' | 'disconnect', listener: (event: HidConnectionEvent) => void) => void;
}
interface SpaceMouseStatus {
  supported: boolean;
  connected: boolean;
  productName: string;
  vendorId: number | null;
  productId: number | null;
  speedGain: number;
  rotationGain: number;
  motionSeen: boolean;
  reportCount: number;
  motionReportCount: number;
  lastReportId: number | null;
  lastReportBytes: number;
  error: string;
}
interface SpaceMouseRuntime {
  initialized: boolean;
  device: SpaceMouseDevice | null;
  connected: boolean;
  error: string;
  connecting: Promise<SpaceMouseStatus> | null;
  ownershipEpoch: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
  suspended: boolean;
  translation: SpaceMouseAxes;
  rotation: SpaceMouseRotation;
  translationAt: number;
  rotationAt: number;
  tickAt: number;
  reportAt: number;
  reportId: number | null;
  reportBytes: number;
  reportCount: number;
  motionReportCount: number;
  onReport: ((event: SpaceMouseInputReportEvent) => void) | null;
  onConnect: ((event: HidConnectionEvent) => void) | null;
  onDisconnect: ((event: HidConnectionEvent) => void) | null;
  onWheel: ((event: WheelEvent) => void) | null;
  onFocus: (() => void) | null;
  onPageShow: (() => void) | null;
  onPageHide: (() => void) | null;
  onVisibility: (() => unknown) | null;
}

export const SPACEMOUSE_VENDOR_IDS = [0x046d, 0x256f];
export const SPACEMOUSE_USAGE_PAGE = 0x01;
export const SPACEMOUSE_USAGE = 0x08;
export const SPACEMOUSE_SPEED_GAIN = 2;
export const SPACEMOUSE_ROTATION_GAIN = 5;
export const SPACEMOUSE_HID_FILTERS = SPACEMOUSE_VENDOR_IDS.map(vendorId => ({ vendorId, usagePage: SPACEMOUSE_USAGE_PAGE, usage: SPACEMOUSE_USAGE }));

const AXIS_MAX = 350;
const DEADZONE = 0.055;
const RESPONSE_CURVE = 1.7;
const REPORT_STALE_MS = 180;
const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000];
const PAN_SPEED = 0.85;
const DOLLY_SPEED = 1.35;
const ROTATE_SPEED = 1.25;
const ORBIT_UP = new THREE.Vector3(0, 1, 0);
const ZERO_TRANSLATION: SpaceMouseAxes = { x: 0, y: 0, z: 0 };
const ZERO_ROTATION: SpaceMouseRotation = { pitch: 0, roll: 0, yaw: 0 };
const RUNTIME: SpaceMouseRuntime = {
  initialized: false, device: null, connected: false, error: '', connecting: null, ownershipEpoch: 0, reconnectTimer: null, reconnectAttempt: 0, suspended: false,
  translation: { ...ZERO_TRANSLATION }, rotation: { ...ZERO_ROTATION }, translationAt: 0, rotationAt: 0, tickAt: 0,
  reportAt: 0, reportId: null, reportBytes: 0, reportCount: 0, motionReportCount: 0,
  onReport: null, onConnect: null, onDisconnect: null, onWheel: null, onFocus: null, onPageShow: null, onPageHide: null, onVisibility: null
};

function webHid(): HidApi | null {
  if (typeof navigator === 'undefined' || !('hid' in navigator) || !navigator.hid || typeof navigator.hid !== 'object') return null;
  const hid = navigator.hid as Partial<HidApi>;
  return typeof hid.getDevices === 'function' && typeof hid.requestDevice === 'function' && typeof hid.addEventListener === 'function' ? hid as HidApi : null;
}

function int16Triplet(data: DataView, offset = 0): [number, number, number] | null {
  return data instanceof DataView && data.byteLength >= offset + 6 ? [data.getInt16(offset, true), data.getInt16(offset + 2, true), data.getInt16(offset + 4, true)] : null;
}
const toRotation = (t: [number, number, number]): SpaceMouseRotation => ({ pitch: t[0], roll: t[1], yaw: t[2] });

export function decodeSpaceMouseReport(reportId: number, data: DataView): DecodedSpaceMouseReport | null {
  const first = int16Triplet(data, 0);
  if (!first) return null;
  if (reportId === 1) {
    const combined = int16Triplet(data, 6);
    return { translation: { x: first[0], y: first[1], z: first[2] }, ...(combined ? { rotation: toRotation(combined) } : {}) };
  }
  return reportId === 2 ? { rotation: toRotation(first) } : null;
}

export function normalizeSpaceMouseAxis(value: unknown) {
  const raw = Math.max(-1, Math.min(1, (Number(value) || 0) / AXIS_MAX));
  const magnitude = Math.abs(raw);
  return magnitude <= DEADZONE ? 0 : Math.sign(raw) * Math.pow((magnitude - DEADZONE) / (1 - DEADZONE), RESPONSE_CURVE);
}

const motionPresent = (motion: SpaceMouseMotion) => Object.values(motion.translation).some(Boolean) || Object.values(motion.rotation).some(Boolean);
const errMsg = (error: unknown) => error instanceof Error ? error.message : String(error);
const closeDevice = async (device: SpaceMouseDevice | null) => {
  if (device?.opened && typeof device.close === 'function') await device.close();
};

export function applySpaceMouseCameraMotion(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, controls: OrbitControls, motion: SpaceMouseMotion, dt: number) {
  if (!camera || !controls?.target || !motionPresent(motion) || !(dt > 0)) return false;
  const target = controls.target, offset = camera.position.clone().sub(target);
  let distance = offset.length(), changed = false;
  if (!(distance > 0)) return false;
  const basis = () => {
    camera.updateMatrixWorld(true);
    return {
      right: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0).normalize(),
      up: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1).normalize(),
      forward: target.clone().sub(camera.position).normalize()
    };
  };
  let { right, up, forward } = basis();
  if (controls.enableRotate !== false) {
    const angular = right.clone().multiplyScalar(-motion.rotation.pitch).addScaledVector(forward, motion.rotation.roll).addScaledVector(up, motion.rotation.yaw);
    const angularLength = angular.length();
    if (angularLength > 0) {
      const q = new THREE.Quaternion().setFromAxisAngle(angular.multiplyScalar(1 / angularLength), angularLength * ROTATE_SPEED * SPACEMOUSE_ROTATION_GAIN * dt);
      offset.applyQuaternion(q);
      camera.up.applyQuaternion(q).normalize();
      camera.position.copy(target).add(offset);
      camera.lookAt(target);
      changed = true;
      ({ right, up, forward } = basis());
    }
  }
  if (controls.enablePan !== false) {
    const pan = right.multiplyScalar(-motion.translation.x).addScaledVector(up, motion.translation.z).multiplyScalar(distance * PAN_SPEED * SPACEMOUSE_SPEED_GAIN * dt);
    camera.position.add(pan);
    target.add(pan);
    changed = true;
  }
  if (controls.enableZoom !== false && motion.translation.y) {
    if (camera instanceof THREE.OrthographicCamera) {
      camera.zoom = Math.max(0.01, Math.min(1000, camera.zoom * Math.exp(motion.translation.y * DOLLY_SPEED * SPACEMOUSE_SPEED_GAIN * dt)));
      camera.updateProjectionMatrix();
    } else {
      const min = Number(controls.minDistance) || 0.001;
      const max = Number(controls.maxDistance) || Infinity;
      const dir = camera.position.clone().sub(target).normalize();
      distance = Math.max(min, Math.min(max, distance * Math.exp(-motion.translation.y * DOLLY_SPEED * SPACEMOUSE_SPEED_GAIN * dt)));
      camera.position.copy(target).addScaledVector(dir, distance);
    }
    changed = true;
  }
  if (!changed) return false;
  controls.update();
  return true;
}

export function restoreMouseOrbitUp(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, controls: OrbitControls) {
  if (!camera || !controls?.target || camera.up.distanceToSquared(ORBIT_UP) < 1e-12) return false;
  camera.up.copy(ORBIT_UP);
  camera.lookAt(controls.target);
  camera.updateMatrixWorld(true);
  controls.update();
  return true;
}

export const spaceMouseDeviceMatches = (device: Pick<SpaceMouseDevice, 'vendorId' | 'collections'> | null | undefined) =>
  !!device && SPACEMOUSE_VENDOR_IDS.includes(Number(device.vendorId)) && Array.isArray(device.collections)
  && device.collections.some(c => Number(c.usagePage) === SPACEMOUSE_USAGE_PAGE && Number(c.usage) === SPACEMOUSE_USAGE);

function stateEvent(notify = true) {
  const status = spaceMouseStatus();
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.spacemouseState = status.supported ? (status.connected ? 'connected' : 'disconnected') : 'unsupported';
    document.documentElement.dataset.spacemouseMotion = status.motionSeen ? 'active' : 'idle';
  }
  if (notify && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('builder-spacemouse-state', { detail: status }));
  }
}

function detachDevice() {
  const device = RUNTIME.device;
  if (device && RUNTIME.onReport) device.removeEventListener('inputreport', RUNTIME.onReport);
  Object.assign(RUNTIME, {
    device: null, connected: false, onReport: null, translation: { ...ZERO_TRANSLATION }, rotation: { ...ZERO_ROTATION },
    translationAt: 0, rotationAt: 0, tickAt: 0, reportAt: 0, reportId: null, reportBytes: 0, reportCount: 0, motionReportCount: 0
  });
  return device;
}

const pageCanOwnDevice = () => !RUNTIME.suspended && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
function clearReconnectRetry() {
  if (RUNTIME.reconnectTimer != null && typeof clearTimeout === 'function') clearTimeout(RUNTIME.reconnectTimer);
  RUNTIME.reconnectTimer = null;
  RUNTIME.reconnectAttempt = 0;
}
function scheduleReconnect() {
  if (RUNTIME.connected || RUNTIME.reconnectTimer != null || !pageCanOwnDevice() || typeof setTimeout !== 'function') return;
  const delay = RECONNECT_DELAYS_MS[RUNTIME.reconnectAttempt];
  if (delay == null) return;
  RUNTIME.reconnectAttempt++;
  RUNTIME.reconnectTimer = setTimeout(() => {
    RUNTIME.reconnectTimer = null;
    void reconnectSpaceMouse();
  }, delay);
}

async function attachDevice(device: SpaceMouseDevice): Promise<SpaceMouseStatus> {
  if (!spaceMouseDeviceMatches(device)) throw new Error('The selected device is not a 3Dconnexion SpaceMouse.');
  if (RUNTIME.device === device && RUNTIME.connected) return spaceMouseStatus();
  const epoch = RUNTIME.ownershipEpoch, previous = detachDevice();
  if (previous !== device) await closeDevice(previous);
  if (!device.opened) await device.open();
  if (epoch !== RUNTIME.ownershipEpoch || !pageCanOwnDevice()) {
    await closeDevice(device);
    return spaceMouseStatus();
  }
  RUNTIME.device = device;
  RUNTIME.onReport = event => {
    const firstMotion = RUNTIME.motionReportCount === 0, now = performance.now();
    RUNTIME.reportAt = now;
    RUNTIME.reportId = event.reportId;
    RUNTIME.reportBytes = event.data?.byteLength || 0;
    RUNTIME.reportCount++;
    const decoded = decodeSpaceMouseReport(event.reportId, event.data);
    if (!decoded) return;
    RUNTIME.motionReportCount++;
    if (decoded.translation) {
      RUNTIME.translation = decoded.translation;
      RUNTIME.translationAt = now;
    }
    if (decoded.rotation) {
      RUNTIME.rotation = decoded.rotation;
      RUNTIME.rotationAt = now;
    }
    if (spaceMouseMotionActive(now) && typeof ST.hooks?.requestFrame === 'function') ST.hooks.requestFrame();
    if (firstMotion) stateEvent();
  };
  device.addEventListener('inputreport', RUNTIME.onReport);
  RUNTIME.connected = true;
  RUNTIME.error = '';
  RUNTIME.tickAt = performance.now();
  clearReconnectRetry();
  stateEvent();
  return spaceMouseStatus();
}

export const spaceMouseSupported = () => webHid() != null;
export const spaceMouseStatus = (): SpaceMouseStatus => ({
  supported: spaceMouseSupported(), connected: RUNTIME.connected,
  productName: RUNTIME.device?.productName || '', vendorId: RUNTIME.device?.vendorId || null, productId: RUNTIME.device?.productId || null,
  speedGain: SPACEMOUSE_SPEED_GAIN, rotationGain: SPACEMOUSE_ROTATION_GAIN, motionSeen: RUNTIME.motionReportCount > 0,
  reportCount: RUNTIME.reportCount, motionReportCount: RUNTIME.motionReportCount,
  lastReportId: RUNTIME.reportId, lastReportBytes: RUNTIME.reportBytes, error: RUNTIME.error
});

function currentSpaceMouseMotion(now = performance.now()): SpaceMouseMotion {
  const t = now - RUNTIME.translationAt <= REPORT_STALE_MS ? RUNTIME.translation : ZERO_TRANSLATION;
  const r = now - RUNTIME.rotationAt <= REPORT_STALE_MS ? RUNTIME.rotation : ZERO_ROTATION;
  return {
    translation: { x: normalizeSpaceMouseAxis(t.x), y: normalizeSpaceMouseAxis(t.y), z: normalizeSpaceMouseAxis(t.z) },
    rotation: { pitch: normalizeSpaceMouseAxis(r.pitch), roll: normalizeSpaceMouseAxis(r.roll), yaw: normalizeSpaceMouseAxis(r.yaw) }
  };
}
export const spaceMouseMotionActive = (now = performance.now()) => RUNTIME.connected && motionPresent(currentSpaceMouseMotion(now));

function bindWheelGuard() {
  if (RUNTIME.onWheel || !ST.canvas || typeof ST.canvas.addEventListener !== 'function') return;
  RUNTIME.onWheel = event => {
    if (spaceMouseMotionActive()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  ST.canvas.addEventListener('wheel', RUNTIME.onWheel, { capture: true, passive: false });
}

function bindLifecycle() {
  const resume = () => {
    bindWheelGuard();
    clearReconnectRetry();
    return reconnectSpaceMouse();
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !RUNTIME.onFocus) {
    const reactivate = () => {
      RUNTIME.suspended = false;
      if (pageCanOwnDevice()) void resume();
    };
    RUNTIME.onFocus = reactivate;
    RUNTIME.onPageShow = reactivate;
    RUNTIME.onPageHide = () => {
      RUNTIME.suspended = true;
      void releaseSpaceMouse();
    };
    window.addEventListener('focus', RUNTIME.onFocus);
    window.addEventListener('pageshow', RUNTIME.onPageShow);
    window.addEventListener('pagehide', RUNTIME.onPageHide);
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function' && !RUNTIME.onVisibility) {
    RUNTIME.onVisibility = () => {
      RUNTIME.suspended = document.visibilityState === 'hidden';
      return pageCanOwnDevice() ? resume() : releaseSpaceMouse();
    };
    document.addEventListener('visibilitychange', RUNTIME.onVisibility);
  }
}

export async function releaseSpaceMouse() {
  RUNTIME.ownershipEpoch++;
  clearReconnectRetry();
  try { await closeDevice(detachDevice()); } catch (error) { RUNTIME.error = errMsg(error); }
  stateEvent();
  return spaceMouseStatus();
}

export async function reconnectSpaceMouse() {
  bindWheelGuard();
  const hid = webHid();
  if (!hid) {
    stateEvent(false);
    return spaceMouseStatus();
  }
  if (!pageCanOwnDevice() || RUNTIME.connected) return spaceMouseStatus();
  if (RUNTIME.connecting) return RUNTIME.connecting;
  const attempt = (async () => {
    try {
      const devices = (await hid.getDevices()).filter(spaceMouseDeviceMatches);
      if (!devices.length || !pageCanOwnDevice()) {
        stateEvent(false);
        return spaceMouseStatus();
      }
      return await attachDevice(at(devices, 0));
    } catch (error) {
      RUNTIME.error = errMsg(error);
      stateEvent();
      scheduleReconnect();
      return spaceMouseStatus();
    }
  })();
  RUNTIME.connecting = attempt;
  try { return await attempt; }
  finally { if (RUNTIME.connecting === attempt) RUNTIME.connecting = null; }
}

export async function initSpaceMouse() {
  bindWheelGuard();
  const hid = webHid();
  if (!hid) return spaceMouseStatus();
  if (!RUNTIME.initialized) {
    RUNTIME.initialized = true;
    bindLifecycle();
    RUNTIME.onConnect = event => {
      if (spaceMouseDeviceMatches(event.device) && pageCanOwnDevice()) {
        clearReconnectRetry();
        void reconnectSpaceMouse();
      }
    };
    RUNTIME.onDisconnect = event => {
      if (event.device === RUNTIME.device) {
        detachDevice();
        stateEvent();
      }
    };
    hid.addEventListener('connect', RUNTIME.onConnect);
    hid.addEventListener('disconnect', RUNTIME.onDisconnect);
  }
  return reconnectSpaceMouse();
}

export function tickSpaceMouse(now = performance.now()) {
  if (!RUNTIME.connected || !ST.camera || !ST.controls || PLAYER_STATE.camTween || PLAYER_STATE.pvTrans) return false;
  const dt = RUNTIME.tickAt ? Math.max(0.001, Math.min(0.04, (now - RUNTIME.tickAt) / 1000)) : 1 / 60;
  RUNTIME.tickAt = now;
  const moved = applySpaceMouseCameraMotion(ST.camera, ST.controls, currentSpaceMouseMotion(now), dt);
  if (moved) ST.needsRender = Math.max(Number(ST.needsRender) || 0, 3);
  return moved;
}
