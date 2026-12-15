import * as THREE from 'three';
import { ST } from '../core/state.js';
import { CURSOR_STATE, setCursor } from '../core/state-cursor.js';
import { setSurfaces } from '../core/state-surfaces.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE, setModel } from '../core/state-model.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { SETTINGS_STATE } from '../core/state-settings.js';
import { at, must } from '../core/checked.js';
import type { BuilderRegistryEntry } from '../core/state.js';
import { applyCanonicalConfigureState } from '../core/configure-state.js';
import { applyConsumerState } from '../core/consumer-player.js';
import { activeBuild } from '../core/sequence.js';
import { buildSpecFromMatrix } from '../core/build-resolve.js';
import { defCfg } from '../core/config-resolve.js';
import { axisValueLabel, configCode, matrixAxes, optionExclusions, parseConfigCode } from '../core/build-lanes.js';
import { compoundAxis, compoundCodeOf, copyState, emptyState, expandChoice, introductionDocValid, nextOffered, pageSelectors, pageSkipped, pageState, sequentialSlot, type IntroGroup, type IntroState, type IntroductionDocument, type IntroductionPage } from '../core/introduction.js';
import { captureThumbs, positionThumbs } from '../core/config-ui.js';
import { applySmartObjectDrivenRotations, smartObjectConfigureState, type SmartObjectInstance } from '../core/smart-objects.js';
import { markSceneForeign } from '../core/scene-epoch.js';

interface IntroPart {
  mesh: THREE.Mesh;
  group: IntroGroup;
  seat: THREE.Vector3;
  baseQuat: THREE.Quaternion;
  belt: boolean
}
interface IntroBelt {
  instance: SmartObjectInstance;
  meshes: THREE.Mesh[];
  rail: string[];
  final: string;
  order: number;
  posed: number
}
interface ListenerRec {
  target: EventTarget;
  type: string;
  fn: EventListener;
  opts?: AddEventListenerOptions | undefined
}
export interface IntroductionSurfaceOptions {
  panel: () => HTMLElement | null;
  column: () => HTMLElement | null;
  pages: () => HTMLElement[];
  nav: () => HTMLElement | null;
  cta: () => HTMLElement | null;
  choiceButtons: () => HTMLElement[];
  reducedMotion?: () => boolean;
  presentationCode?: () => string;
  onState?: () => void;
}
interface IntroductionStart { page?: number; code?: string }
export interface IntroductionSurface {
  enter: (document: IntroductionDocument, start?: IntroductionStart) => { errors: string[] };
  state: () => { page: number; code: string };
  exit: () => void;
  tick: (now?: number) => boolean;
  active: () => boolean;
  page: () => number;
  goTo: (index: number) => void;
  configuration: () => Record<string, string>;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const QUARTER_TURN = Math.PI / 2;
const DRIFT_RAD_PER_MS = 0.05 / 1000;
const FRAME_MARGIN = 1.12;
const FRAME_BAND_WIDE: readonly [number, number] = [0.38, 0.9];
const FRAME_BAND_NARROW: readonly [number, number] = [0.46, 1.06];
const FRAME_END_AT_BAR = 0.93;
const FLAT_ELEVATION = 0.22;
const INTRO_FOV_WIDE = 28;
const INTRO_FOV_NARROW = 32;
const CLOSE_FRAME_MM = 190;
const CLOSE_ELEVATION = 0.12;
const WAYIN_GAP_MM = 12;
const CTA_DISC_MM = 40;
const CTA_FADE_AT = 0.7;
const PAGE_INPUT_MS = 650;
const MAX_FRAME_MS = 50;
const WHEEL_MIN = 6;
const SWIPE_MIN = 40;
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _target = new THREE.Vector3();
const _closeDir = new THREE.Vector3();
const _corner = new THREE.Vector3();
const _carriage = new THREE.Vector3();
const _wayIn = new THREE.Vector3();
const _box = new THREE.Box3();
const _meshBox = new THREE.Box3();
const _carriageBox = new THREE.Box3();
const introDebug = (): boolean => typeof location !== 'undefined' && /introdebug/.test(location.search);
const columnBoxNow = (r: DOMRect): string => [r.left, r.top, r.width, r.height].map(Math.round).join(',');
const typing = (t: EventTarget | null): boolean => !!(t && (['INPUT', 'TEXTAREA', 'SELECT'].includes((t as HTMLElement).tagName) || (t as HTMLElement).isContentEditable));

function finiteBox(mesh: THREE.Mesh, into: THREE.Box3): void {
  _meshBox.makeEmpty().expandByObject(mesh);
  if (Number.isFinite(_meshBox.min.x) && Number.isFinite(_meshBox.max.x) && _meshBox.max.x - _meshBox.min.x < 1e5) into.union(_meshBox);
}
const presentationSpec = (code: string, choice: Record<string, string>) =>
  MATRIX_STATE.MAT ? buildSpecFromMatrix({ ...defCfg(), ...((code ? parseConfigCode(MATRIX_STATE.MAT, code) : null) || {}), ...expandChoice(choice) }) : null;
const axisValues = (id: string): { code: string; default?: boolean }[] => {
  const c = compoundAxis(id);
  return c ? c.values.map(v => ({ code: v.code })) : (matrixAxes(MATRIX_STATE.MAT).find(a => a.id === id)?.values || []).map(v => ({ code: String(v.code), default: !!v.default }));
};
function configExclusions(config: Record<string, string | undefined>): Set<string> {
  const m = MATRIX_STATE.MAT;
  if (!m) return new Set();
  const rows = m.rows.map(r => r.kind === 'option' && r.optAxis && r.cells && r.optAxis in r.cells
    ? { ...r, cells: Object.fromEntries(Object.entries(r.cells).filter(([t]) => t !== r.optAxis)) } : r);
  return optionExclusions({ ...m, rows }, config as Record<string, string>);
}
function valueOut(ex: ReadonlySet<string>, axis: string, code: string): boolean {
  const c = compoundAxis(axis);
  if (!c) return ex.has(axis + '|' + code);
  const v = c.values.find(x => x.code === code);
  return !v || c.fields.some((f, i) => ex.has(f + '|' + at(v.parts, i)));
}
function poseBelt(belt: IntroBelt, u: number): void {
  if (belt.posed === u) return;
  belt.posed = u;
  const rail = belt.rail;
  if (rail.length >= 2) {
    const f = u * (rail.length - 1);
    const i0 = Math.min(rail.length - 2, Math.floor(f));
    belt.instance.apply(at(rail, i0), at(rail, i0 + 1), f - i0);
  }
  else belt.instance.apply(belt.final, belt.final, 1);
  applySmartObjectDrivenRotations(belt.instance);
}
const placePart = (p: IntroPart, state: IntroState): void => {
  if (!p.belt) {
    p.mesh.position.copy(p.seat);
    p.mesh.quaternion.copy(p.baseQuat);
  }
  p.mesh.visible = state[p.group].reveal > 0;
};
function releaseIntroParts(parts: IntroPart[], belts: IntroBelt[]): void {
  parts.forEach(p => {
    if (!p.belt) {
      p.mesh.position.copy(p.seat);
      p.mesh.quaternion.copy(p.baseQuat);
    }
    p.mesh.visible = false;
  });
  belts.forEach(b => {
    b.instance.apply(b.final, b.final, 1);
    applySmartObjectDrivenRotations(b.instance);
    b.meshes.forEach(m => {
      m.visible = false;
    });
  });
}
function readHomeDirection(frontDir: THREE.Vector3): { elevation: number; baseTheta: number } {
  const settings = SETTINGS_STATE.BUILDER_SETTINGS as { cfgCameraDir?: number[] | null; projectPresentation?: Record<string, { cameraDir?: number[] | null }> } | null | undefined;
  const projectDir = PROJECT_STATE.projKey ? settings?.projectPresentation?.[PROJECT_STATE.projKey]?.cameraDir : null;
  const raw = (projectDir?.length === 3 ? projectDir : settings?.cfgCameraDir) || [0.45, 0.5, 0.74];
  _dir.set(Number(raw[0]) || 0, Number(raw[1]) || 0, Number(raw[2]) || 0);
  if (_dir.lengthSq() < 1e-9) _dir.set(0.45, 0.5, 0.74);
  _dir.normalize();
  frontDir.set(_dir.x, 0, _dir.z);
  if (frontDir.lengthSq() < 1e-9) frontDir.set(0, 0, 1);
  frontDir.normalize();
  return { elevation: Math.asin(Math.max(-0.95, Math.min(0.95, _dir.y))), baseTheta: Math.atan2(_dir.z, _dir.x) };
}

let anchorPattern: RegExp | null = null;
let groupSections: Partial<Record<string, string[]>> = {};
let rowGroups = new Map<string, IntroGroup>();
let unboundKeys: string[] = [];
let offPage = new Set<string>();

function indexRowGroups(): void {
  rowGroups = new Map();
  unboundKeys = [];
  offPage = new Set();
  const matrix = MATRIX_STATE.MAT as ({ rows?: { kind?: string; section?: string; occurrences?: unknown[] }[]; sections?: { id?: string; label?: string; sourcePath?: string }[] } | null);
  const sectionGroup = new Map<string, IntroGroup>(), named = new Map<string, IntroGroup>();
  Object.keys(groupSections).forEach(g => (groupSections[g] || []).forEach(s => named.set(String(s).trim().toLowerCase(), g as IntroGroup)));
  (Array.isArray(matrix?.sections) ? matrix.sections : []).forEach(s => {
    if (!s?.id) return;
    const g = [s.label, s.id, s.sourcePath].map(n => named.get(String(n || '').trim().toLowerCase())).find(Boolean);
    if (g) sectionGroup.set(String(s.id), g);
  });
  (Array.isArray(matrix?.rows) ? matrix.rows : []).forEach(row => {
    if (!row || row.kind === 'option' || !Array.isArray(row.occurrences)) return;
    const g = sectionGroup.get(String(row.section || ''));
    row.occurrences.forEach(occ => {
      const key = 'occ|' + String(occ);
      if (g) {
        rowGroups.set(key, g);
        offPage.delete(key);
      } else if (!rowGroups.has(key)) offPage.add(key);
    });
  });
}

function groupOfEntry(entry: BuilderRegistryEntry, key = ''): IntroGroup {
  if (entry.smartObject) return 'belts';
  const byRow = key ? rowGroups.get(key) : undefined;
  if (byRow) return byRow;
  if (key) unboundKeys.push(key);
  return 'hardware';
}

function collectIntroParts(choice: Record<string, string>, pageCount: number, center: THREE.Vector3, frameBox: THREE.Box3): { parts: IntroPart[]; belts: IntroBelt[]; carriage: THREE.Mesh | null; errors: string[] } {
  const sequence = SEQUENCE_STATE.SEQ;
  indexRowGroups();
  applyCanonicalConfigureState();
  ST.scene.updateMatrixWorld(true);
  const visible = new Map<string, { entry: BuilderRegistryEntry; meshes: THREE.Mesh[] }>();
  MODEL_STATE.registry.forEach((entry, key) => {
    if (!entry || !Array.isArray(entry.meshes) || entry.replacedBySmartObject || offPage.has(key)) return;
    const meshes = entry.meshes.filter(m => m.visible && !!m.geometry && !!m.parent && !m.userData.beltEnd && !(m.material && !Array.isArray(m.material) && m.material.visible === false));
    if (meshes.length) visible.set(key, { entry, meshes });
  });
  _box.makeEmpty();
  visible.forEach(r => r.meshes.forEach(m => finiteBox(m, _box)));
  if (!visible.size || _box.isEmpty()) return { parts: [], belts: [], carriage: null, errors: ['the presentation build has no visible geometry'] };
  _box.getCenter(center);
  frameBox.copy(_box);
  const beltInstances = new Map<SmartObjectInstance, IntroBelt>();
  let order = 0;
  visible.forEach(r => r.entry.smartObject?.instances.forEach((registered, instanceVi) => {
    const smart = must(r.entry.smartObject, 'smartObject');
    const instance = registered as unknown as SmartObjectInstance;
    const meshes = r.meshes.filter(m => instance.meshes.includes(m));
    if (!meshes.length) return;
    let belt = beltInstances.get(instance);
    if (!belt) {
      const final = sequence ? smartObjectConfigureState(sequence, smart.stageId, smart.record, instance, instanceVi) : '';
      const order0 = instance.stateOrder ? [...instance.stateOrder()] : [];
      const cut = order0.indexOf(final);
      belt = { instance, meshes: [], rail: cut >= 0 ? order0.slice(0, cut + 1) : order0.length ? order0 : [final], final, order: order++, posed: -2 };
      beltInstances.set(instance, belt);
    }
    belt.meshes.push(...meshes);
  }));
  const belts = [...beltInstances.values()].sort((a, b) => a.order - b.order);
  belts.forEach(b => poseBelt(b, 0));
  const parts: IntroPart[] = [];
  const counts = { rails: 0, hardware: 0, belts: 0, endstops: 0, zjoints: 0, cta: 0 };
  let carriage: THREE.Mesh | null = null;
  visible.forEach((r, key) => {
    const group = groupOfEntry(r.entry, key), belt = group === 'belts';
    if (!carriage && anchorPattern?.test(String(r.entry.comp || r.entry.name || ''))) carriage = r.meshes[0] ?? null;
    r.meshes.forEach(mesh => {
      if (!mesh.geometry?.getAttribute('position')) return;
      const seat = (!belt && mesh.userData.seat ? mesh.userData.seat : mesh.position).clone();
      const baseQuat = (!belt && mesh.userData.baseQuat ? mesh.userData.baseQuat : mesh.quaternion).clone();
      mesh.visible = false;
      parts.push({ mesh, group, seat, baseQuat, belt });
      counts[group]++;
    });
  });
  if (introDebug()) (globalThis as unknown as { __introParts?: string[] }).__introParts = [...visible].map(([key, r]) => [groupOfEntry(r.entry, key), key, r.entry.name || '', r.entry.sec || '', r.entry.vkey || ''].join('\t'));
  if (unboundKeys.length) console.warn('[Builder] introduction: ' + unboundKeys.length + ' occurrences bound to no row of any section the document names, shown as hardware: ' + unboundKeys.slice(0, 8).join(', '));
  console.debug('[Builder] introduction: ' + parts.length + ' parts (' + counts.rails + ' rails, ' + counts.hardware + ' hardware, ' + counts.belts + ' belt, ' + counts.endstops + ' endstop, ' + counts.zjoints + ' Z joint) in ' + pageCount + ' pages, ' + belts.length + ' belts routed in sequence, ' + JSON.stringify(choice) + (carriage ? '' : anchorPattern ? ', no part matches the anchor: the way in stands on the front face of the build' : ', no anchor: the way in stands on the front face of the build'));
  return { parts, belts, carriage, errors: [] };
}

interface IntroCameraState {
  options: IntroductionSurfaceOptions;
  frameBox: THREE.Box3;
  center: THREE.Vector3;
  frontDir: THREE.Vector3;
  carriage: THREE.Mesh | null;
  state: IntroState;
  elevation: number;
  theta: number;
  closeNow: number;
  lastColumnBox: string;
  onColumnResize: () => void;
}
function placeIntroCamera(s: IntroCameraState): string {
  const camera = ST.camera as THREE.PerspectiveCamera, canvas = ST.canvas;
  if (!camera || !canvas) return s.lastColumnBox;
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  let clearY = 0;
  let clearW = width;
  let clearH = height;
  let under = 0;
  let columnBox = s.lastColumnBox;
  const column = s.options.column();
  const bottombar = typeof document !== 'undefined' && document.documentElement.dataset.islandPlacement === 'bottombar';
  const narrow = bottombar || Math.min(width, height) < 520;
  const canvasRect = canvas.getBoundingClientRect();
  if (column) {
    const rect = column.getBoundingClientRect(), box = columnBoxNow(rect);
    if (box !== columnBox) {
      columnBox = box;
      s.onColumnResize();
    }
    if (!bottombar) clearW = Math.max(1, Math.max(0, Math.min(width, rect.left - canvasRect.left)));
    else {
      const head = typeof document !== 'undefined' ? document.getElementById('introTop') : null;
      const headBottom = head ? Math.max(0, Math.min(height * 0.3, head.getBoundingClientRect().bottom - canvasRect.top)) : 0;
      clearY = headBottom;
      clearH = Math.max(1, Math.max(headBottom + 1, Math.min(height, rect.top - canvasRect.top)) - headBottom);
      under = rect.top < canvasRect.bottom - 2 ? 1 : 0;
    }
  }
  const band = bottombar ? FRAME_BAND_NARROW : FRAME_BAND_WIDE;
  const frameY = clearY + clearH * band[0];
  const frameH = Math.max(1, clearY + clearH * (bottombar && !under ? FRAME_END_AT_BAR : band[1]) - frameY);
  const fovDeg = narrow ? INTRO_FOV_NARROW : INTRO_FOV_WIDE, aspect = width / height;
  if (camera.view?.enabled) camera.clearViewOffset();
  if (Math.abs(camera.fov - fovDeg) > 1e-6 || Math.abs(camera.aspect - aspect) > 1e-6) {
    camera.fov = fovDeg;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
  }
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2);
  const fracH = frameH / height;
  const fracW = clearW / width;
  const pitch = Math.min(s.elevation, FLAT_ELEVATION);
  const k = s.closeNow * s.closeNow * (3 - 2 * s.closeNow);
  _dir.set(Math.cos(pitch) * Math.cos(s.theta), Math.sin(pitch), Math.cos(pitch) * Math.sin(s.theta));
  _closeDir.set(Math.cos(CLOSE_ELEVATION) * s.frontDir.x, Math.sin(CLOSE_ELEVATION), Math.cos(CLOSE_ELEVATION) * s.frontDir.z);
  _dir.lerp(_closeDir, k).normalize();
  _right.crossVectors(_dir, WORLD_UP);
  if (_right.lengthSq() < 1e-9) _right.set(1, 0, 0);
  _right.normalize().negate();
  _up.crossVectors(_right, _dir).negate().normalize();
  let dist = 1;
  for (let i = 0; i < 8; i++) {
    _corner.set(i & 1 ? s.frameBox.max.x : s.frameBox.min.x, i & 2 ? s.frameBox.max.y : s.frameBox.min.y, i & 4 ? s.frameBox.max.z : s.frameBox.min.z).sub(s.center);
    const along = _corner.dot(_dir);
    dist = Math.max(dist, Math.abs(_corner.dot(_up)) * FRAME_MARGIN / (tanHalf * fracH) + along, Math.abs(_corner.dot(_right)) * FRAME_MARGIN / (tanHalf * aspect * fracW) + along);
  }
  if (s.carriage) {
    _carriageBox.setFromObject(s.carriage).getCenter(_carriage);
    _carriageBox.getSize(_v);
    _carriage.addScaledVector(s.frontDir, 0.5 * Math.abs(_v.x * s.frontDir.x + _v.z * s.frontDir.z));
    _wayIn.copy(_carriage);
  } else {
    _wayIn.set(s.center.x, s.frameBox.max.y + CTA_DISC_MM / 2 + WAYIN_GAP_MM, s.center.z);
    _carriage.set(s.center.x, (s.frameBox.min.y + _wayIn.y + CTA_DISC_MM / 2) / 2, s.center.z);
  }
  const closeFrame = s.carriage ? CLOSE_FRAME_MM : Math.max(CLOSE_FRAME_MM, (_wayIn.y + CTA_DISC_MM / 2 - s.frameBox.min.y) * FRAME_MARGIN);
  dist = dist * (1 - k) + ((closeFrame / 2) / (tanHalf * Math.min(fracH, fracW * aspect))) * k;
  const perPx = (2 * dist * tanHalf) / height;
  _target.copy(s.center).lerp(_carriage, k).addScaledVector(_right, -(clearW / 2 - width / 2) * perPx).addScaledVector(_up, (frameY + frameH / 2 - height / 2) * perPx);
  camera.position.copy(_target).addScaledVector(_dir, dist);
  camera.up.copy(WORLD_UP);
  camera.lookAt(_target);
  camera.updateMatrixWorld();
  ST.controls?.target?.copy(_target);
  const cta = s.options.cta();
  if (cta) {
    cta.classList.toggle('on', s.closeNow > 0.55 && s.state.cta.flight >= CTA_FADE_AT);
    _v.copy(_wayIn).project(camera);
    const panelRect = s.options.panel()?.getBoundingClientRect() ?? canvasRect;
    cta.style.transform = 'translate(' + (canvasRect.left - panelRect.left + (_v.x * 0.5 + 0.5) * width).toFixed(1) + 'px, ' + (canvasRect.top - panelRect.top + (0.5 - _v.y * 0.5) * height).toFixed(1) + 'px) translate(-50%, -50%)';
  }
  return columnBox;
}

function wireIntroEvents(panel: HTMLElement, h: { step: (d: number) => void; goTo: (i: number) => void; lastPage: () => number; pick: (a: string, v: string) => void; resize: () => void }): ListenerRec[] {
  const list: ListenerRec[] = [];
  const listen = (target: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions): void => {
    target.addEventListener(type, fn, opts);
    list.push({ target, type, fn, opts });
  };
  const bodyOf = (t: EventTarget | null): HTMLElement | null => (t as HTMLElement | null)?.closest?.('.intro-slide.on .intro-body') as HTMLElement | null;
  const scrolls = (t: EventTarget | null, dy: number): boolean => {
    const b = bodyOf(t);
    return !!b && (dy > 0 ? b.scrollTop + b.clientHeight < b.scrollHeight - 1 : b.scrollTop > 0);
  };
  let touchY: number | null = null;
  let touchBody: HTMLElement | null = null;
  let touchScrollTop = 0;
  listen(panel, 'wheel', e => {
    const dy = (e as WheelEvent).deltaY;
    if (scrolls(e.target, dy)) return;
    e.preventDefault();
    if (Math.abs(dy) >= WHEEL_MIN) h.step(dy > 0 ? 1 : -1);
  }, { passive: false });
  listen(panel, 'touchstart', e => {
    const t = (e as TouchEvent).touches[0];
    touchY = t ? t.clientY : null;
    touchBody = bodyOf(e.target);
    touchScrollTop = touchBody ? touchBody.scrollTop : 0;
  }, { passive: true });
  listen(panel, 'touchend', e => {
    const t = (e as TouchEvent).changedTouches[0];
    if (touchY == null || !t) return;
    const dy = touchY - t.clientY;
    touchY = null;
    if (touchBody && (Math.abs(touchBody.scrollTop - touchScrollTop) > 1 || scrolls(touchBody, dy))) return;
    if (Math.abs(dy) >= SWIPE_MIN) h.step(dy > 0 ? 1 : -1);
  }, { passive: true });
  listen(window, 'keydown', e => {
    const k = e as KeyboardEvent;
    if (k.defaultPrevented || k.altKey || k.ctrlKey || k.metaKey || typing(k.target)) return;
    if (['ArrowDown', 'PageDown', ' ', 'ArrowRight'].includes(k.key)) {
      e.preventDefault();
      h.step(1);
    }
    else if (['ArrowUp', 'PageUp', 'ArrowLeft'].includes(k.key)) {
      e.preventDefault();
      h.step(-1);
    }
    else if (k.key === 'Home') {
      e.preventDefault();
      h.goTo(0);
    }
    else if (k.key === 'End') {
      e.preventDefault();
      h.goTo(h.lastPage());
    }
  });
  listen(panel, 'click', e => {
    const el = (e.target as HTMLElement | null)?.closest('.intro-nav [data-page]');
    if (el) h.goTo(Number(el.getAttribute('data-page')));
  });
  listen(panel, 'intro-pick', e => {
    const d = (e as CustomEvent<{ axis?: string; value?: string }>).detail || {};
    h.pick(String(d.axis || ''), String(d.value || ''));
  });
  listen(window, 'resize', h.resize, { passive: true });
  return list;
}

export function createIntroductionSurface(options: IntroductionSurfaceOptions): IntroductionSurface {
  let on = false;
  let parts: IntroPart[] = [];
  let belts: IntroBelt[] = [];
  let carriage: THREE.Mesh | null = null;
  let pages: IntroductionPage[] = [];
  let pageIndex = 0;
  let choice: Record<string, string> = {};
  let base: Record<string, string> = {};
  let state: IntroState = emptyState();
  let clock = 0;
  let clockAt = 0;
  let closeNow = 0;
  let thetaNow = 0;
  let driftNow = 0;
  let lastNow = 0;
  let baseTheta = 0;
  let elevation = 0.42;
  let controlsWere = true;
  let groundWroteDepth: boolean | null = null;
  let viewBuildWas: typeof MODEL_STATE.VIEW_BUILD = null;
  let previewVariantWas: number | null = null;
  let heldViewBuild = false;
  let inputAt = 0;
  let debugFrames = 0;
  let lastColumnBox = '';
  let listeners: ListenerRec[] = [];
  const frontDir = new THREE.Vector3(0, 0, 1);
  const center = new THREE.Vector3();
  const frameBox = new THREE.Box3();

  const reduced = (): boolean => { try { return !!options.reducedMotion?.(); } catch (_) { return false; } };
  const chosenConfig = (): Record<string, string | undefined> => ({ ...base, ...expandChoice(choice) });
  const groupEmpty = (group: IntroGroup): boolean => (group === 'belts' ? !belts.length : true) && !parts.some(p => p.group === group);
  const settled = (axis: string): boolean => {
    const ex = configExclusions(chosenConfig());
    return axisValues(axis).filter(v => !valueOut(ex, axis, v.code)).length <= 1;
  };
  const skipped = (index: number): boolean => {
    const p = pages[index];
    return !!p && !p.cta && pageSkipped(p, settled, groupEmpty);
  };
  const syncOverflow = (): void => {
    options.pages().forEach(el => {
      const b = el.querySelector<HTMLElement>('.intro-body');
      if (b && !el.classList.contains('on')) b.scrollTop = 0;
    });
  };
  const applyViewBuild = (code: string): void => {
    const spec = presentationSpec(code, choice);
    if (spec) {
      setModel('VIEW_BUILD', spec);
      heldViewBuild = true;
    }
  };
  const restoreBuild = (): void => {
    if (heldViewBuild) setModel('VIEW_BUILD', viewBuildWas);
    heldViewBuild = false;
    setCursor('previewVariant', previewVariantWas);
  };
  const poseScene = (): void => {
    parts.forEach(p => placePart(p, state));
    belts.forEach((b, i) => poseBelt(b, sequentialSlot(state.belts.tail, i, belts.length)));
  };

  function collect(): string[] {
    releaseIntroParts(parts, belts);
    const built = collectIntroParts(choice, pages.length, center, frameBox);
    parts = built.parts;
    belts = built.belts;
    carriage = built.carriage;
    return built.errors;
  }

  function showChoices(): void {
    const config = chosenConfig();
    const ex = configExclusions(config);
    const rows = new Set<HTMLElement>();
    options.choiceButtons().forEach(el => {
      const row = el.closest<HTMLElement>('.intro-paths');
      if (row) rows.add(row);
    });
    rows.forEach(row => {
      const axis = String(row.dataset.axis || '');
      const matrixAxis = matrixAxes(MATRIX_STATE.MAT).find(a => a.id === axis) || null;
      const compound = compoundAxis(axis);
      captureThumbs(row);
      let allowed = 0;
      row.querySelectorAll<HTMLElement>('.stab').forEach(el => {
        const code = String(el.dataset.val || '');
        if (matrixAxis) {
          const label = axisValueLabel(matrixAxis, (matrixAxis.values || []).find(v => v.code === code) || null, config as Record<string, string>);
          if (label && el.textContent !== label) el.textContent = label;
        }
        const cur = compound ? compoundCodeOf(compound, config) === code : config[axis] === code;
        const out = valueOut(ex, axis, code);
        el.classList.toggle('on', cur);
        el.setAttribute('aria-pressed', cur ? 'true' : 'false');
        el.classList.toggle('bcollapsed', out);
        el.setAttribute('aria-hidden', out ? 'true' : 'false');
        (el as HTMLButtonElement).tabIndex = out ? -1 : 0;
        if (!out) allowed++;
      });
      row.hidden = allowed <= 1;
      if (!row.hidden) positionThumbs(row);
    });
    options.nav()?.querySelectorAll<HTMLElement>('[data-page]').forEach(el => {
      el.hidden = skipped(Number(el.getAttribute('data-page')));
    });
  }

  function settleChoices(): void {
    for (const axis in choice) {
      const ex = configExclusions(chosenConfig());
      if (!valueOut(ex, axis, must(choice[axis], 'introduction choice'))) continue;
      const values = axisValues(axis);
      const fallback = values.find(v => v.default && !valueOut(ex, axis, v.code)) || values.find(v => !valueOut(ex, axis, v.code));
      if (fallback) choice[axis] = fallback.code;
    }
  }

  function showPage(index: number): void {
    options.pages().forEach((el, i) => {
      el.classList.toggle('on', i === index);
      el.setAttribute('aria-hidden', i === index ? 'false' : 'true');
    });
    syncOverflow();
    options.nav()?.querySelectorAll<HTMLElement>('[data-page]').forEach(el => {
      const cur = Number(el.getAttribute('data-page')) === index;
      el.classList.toggle('on', cur);
      el.setAttribute('aria-current', cur ? 'page' : 'false');
    });
    thetaNow = pages.length > 1 ? (index / (pages.length - 1)) * QUARTER_TURN : 0;
    showChoices();
    options.onState?.();
  }

  function applyScene(): void {
    state = pageState(pages, pageIndex);
    closeNow = pages[pageIndex]?.cta ? 1 : 0;
    poseScene();
    ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
  }

  function goTo(index: number): void {
    if (!on || !pages.length) return;
    const next = Math.max(0, Math.min(pages.length - 1, Math.round(index)));
    if (next === pageIndex) return;
    pageIndex = next;
    showPage(next);
    applyScene();
  }

  function selectOption(axis: string, code: string): void {
    if (!on || !axis || !code || choice[axis] === code || valueOut(configExclusions(chosenConfig()), axis, code)) return;
    choice[axis] = code;
    settleChoices();
    choice = { ...choice };
    if (heldViewBuild || !MODEL_STATE.BUILD) applyViewBuild(options.presentationCode?.() || '');
    const errors = collect();
    if (errors.length) console.warn('[Builder] introduction: ' + errors.join('; '));
    applyScene();
    showChoices();
    options.onState?.();
  }

  function step(delta: number): void {
    const now = performance.now();
    if (now - inputAt < PAGE_INPUT_MS) return;
    inputAt = now;
    goTo(nextOffered(pages, pageIndex, delta, skipped));
  }

  function enter(document: IntroductionDocument, start?: IntroductionStart): { errors: string[] } {
    if (on) exit();
    if (!introductionDocValid(document)) return { errors: ['introduction document is invalid'] };
    pages = document.pages;
    groupSections = document.groups;
    const anchor = String(document.anchor || '').trim();
    anchorPattern = anchor ? new RegExp(anchor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i') : null;
    pageIndex = 0;
    state = emptyState();
    closeNow = 0;
    thetaNow = 0;
    driftNow = 0;
    heldViewBuild = false;
    viewBuildWas = MODEL_STATE.VIEW_BUILD;
    previewVariantWas = CURSOR_STATE.previewVariant;
    const code = options.presentationCode?.() || '';
    base = { ...(defCfg() as Record<string, string>), ...((MATRIX_STATE.MAT && code ? parseConfigCode(MATRIX_STATE.MAT, code) : null) || {}) };
    choice = {};
    const from = { ...base, ...((start?.code && MATRIX_STATE.MAT ? parseConfigCode(MATRIX_STATE.MAT, start.code) : null) || {}) } as Record<string, string>;
    pages.forEach(page => pageSelectors(page).forEach(axis => {
      const c = compoundAxis(axis);
      if (c) choice[axis] = compoundCodeOf(c, from);
      else if (from[axis] != null) choice[axis] = String(from[axis]);
    }));
    settleChoices();
    applyViewBuild(code);
    setCursor('previewVariant', null);
    const errors = collect();
    if (errors.length) {
      restoreBuild();
      return { errors };
    }
    ({ elevation, baseTheta } = readHomeDirection(frontDir));
    controlsWere = ST.controls ? ST.controls.enabled !== false : true;
    if (ST.controls) ST.controls.enabled = false;
    if (ST.groundMat) {
      groundWroteDepth = ST.groundMat.depthWrite;
      ST.groundMat.depthWrite = false;
    }
    on = true;
    setSurfaces('introScene', true);
    clock = 0;
    clockAt = 0;
    lastNow = 0;
    inputAt = 0;
    const panel = options.panel();
    if (panel) listeners = wireIntroEvents(panel, {
      step, goTo, lastPage: () => pages.length - 1, pick: selectOption, resize: () => {
        showChoices();
        syncOverflow();
      }
    });
    showPage(0);
    applyScene();
    tick();
    const startPage = start?.page ? Math.max(0, Math.min(pages.length - 1, Math.floor(start.page))) : 0;
    if (startPage > 0) goTo(startPage);
    return { errors: [] };
  }

  function exit(): void {
    if (!on) {
      restoreBuild();
      return;
    }
    markSceneForeign();
    on = false;
    setSurfaces('introScene', false);
    listeners.forEach(({ target, type, fn, opts }) => target.removeEventListener(type, fn, opts));
    listeners = [];
    releaseIntroParts(parts, belts);
    parts = [];
    belts = [];
    carriage = null;
    options.cta()?.classList.remove('on');
    restoreBuild();
    if (ST.controls) ST.controls.enabled = controlsWere;
    if (ST.groundMat && groundWroteDepth != null) {
      ST.groundMat.depthWrite = groundWroteDepth;
      groundWroteDepth = null;
    }
    try {
      if (activeBuild() && SEQUENCE_STATE.SEQ?.steps?.length) applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
    } catch (_) {}
    ST._resizeDirty = true;
    ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
  }

  function tick(now = performance.now()): boolean {
    if (!on) return false;
    if (clockAt > 0) clock += Math.max(0, Math.min(MAX_FRAME_MS, now - clockAt));
    clockAt = now;
    if (introDebug()) (globalThis as unknown as { __introNow?: unknown }).__introNow = { page: pageIndex, choice: { ...choice }, state: copyState(state), close: closeNow, parts: parts.length, frames: ++debugFrames, at: clock };
    poseScene();
    const calm = reduced();
    if (!calm) driftNow += Math.max(0, clock - lastNow) * DRIFT_RAD_PER_MS * (1 - closeNow);
    lastNow = clock;
    lastColumnBox = placeIntroCamera({
      options, frameBox, center, frontDir, carriage, state, elevation, theta: baseTheta + thetaNow + driftNow, closeNow, lastColumnBox, onColumnResize: () => {
        showChoices();
        syncOverflow();
      }
    });
    return !calm;
  }

  const configuration = (): Record<string, string> => Object.fromEntries(Object.entries(chosenConfig()).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
  return { enter, exit, tick, active: () => on, page: () => pageIndex, goTo, configuration, state: () => ({ page: pageIndex, code: on && MATRIX_STATE.MAT ? configCode(MATRIX_STATE.MAT, configuration()) : '' }) };
}
