import * as THREE from 'three';
import { ST } from '../core/state.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { setSurfaces } from '../core/state-surfaces.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { MODEL_STATE } from '../core/state-model.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { SETTINGS_STATE } from '../core/state-settings.js';
import { at } from '../core/checked.js';
import type { BuilderRegistryEntry } from '../core/state.js';
import { applyCanonicalConfigureState } from '../core/configure-state.js';
import { showPage } from '../core/page-player.js';
import { setBuildState } from '../core/boot.js';
import { buildSpecFromMatrix } from '../core/build-resolve.js';
import { codeOfConfig, configOfCode, defCfg, keepWanted } from '../core/config-resolve.js';
import { allPartners } from '../core/build-projects.js';
import { axisValueLabel, matrixAxes, optionExclusions, resolveBuildConfig, type BuildConfig } from '../core/build-lanes.js';
import { choiceOf, codeOfChoice, fieldsOf, introductionDocValid, nextOffered, pageSkipped, shownAt, type IntroductionDocument, type IntroductionPage, type Shown } from '../core/introduction.js';
import { captureThumbs, positionThumbs } from '../core/config-ui.js';
import { applySmartObjectDrivenRotations, smartObjectConfigureState, type SmartObjectInstance } from '../core/smart-objects.js';
import { markSceneForeign } from '../core/scene-epoch.js';

interface IntroPart {
  mesh: THREE.Mesh;
  group: string;
  seat: THREE.Vector3;
  baseQuat: THREE.Quaternion;
  belt: boolean
}
interface IntroBelt {
  instance: SmartObjectInstance;
  meshes: THREE.Mesh[];
  first: string;
  final: string;
  routed: boolean | null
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
const _anchor = new THREE.Vector3();
const _wayIn = new THREE.Vector3();
const _box = new THREE.Box3();
const _meshBox = new THREE.Box3();
const _anchorBox = new THREE.Box3();
const introDebug = (): boolean => typeof location !== 'undefined' && /introdebug/.test(location.search);
const columnBoxNow = (r: DOMRect): string => [r.left, r.top, r.width, r.height].map(Math.round).join(',');
const typing = (t: EventTarget | null): boolean => !!(t && (['INPUT', 'TEXTAREA', 'SELECT'].includes((t as HTMLElement).tagName) || (t as HTMLElement).isContentEditable));

function finiteBox(mesh: THREE.Mesh, into: THREE.Box3): void {
  _meshBox.makeEmpty().expandByObject(mesh);
  if (Number.isFinite(_meshBox.min.x) && Number.isFinite(_meshBox.max.x) && _meshBox.max.x - _meshBox.min.x < 1e5) into.union(_meshBox);
}
function poseBelt(belt: IntroBelt, routed: boolean): void {
  if (belt.routed === routed) return;
  belt.routed = routed;
  const state = routed ? belt.final : belt.first;
  belt.instance.apply(state, state, 1);
  applySmartObjectDrivenRotations(belt.instance);
}
function seatPart({ mesh, seat, baseQuat, belt }: IntroPart, visible: boolean): void {
  if (!belt) {
    mesh.position.copy(seat);
    mesh.quaternion.copy(baseQuat);
  }
  mesh.visible = visible;
}
function releaseIntroParts(parts: IntroPart[], belts: IntroBelt[]): void {
  parts.forEach(part => { seatPart(part, false); });
  belts.forEach(belt => {
    belt.routed = null;
    poseBelt(belt, true);
    belt.meshes.forEach(mesh => { mesh.visible = false; });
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

function groupsByPart({ groups }: IntroductionDocument): { groupOf: Map<string, string>; offPage: Set<string> } {
  const matrix = MATRIX_STATE.MAT, key = (name: unknown) => String(name || '').trim().toLowerCase(), groupOf = new Map<string, string>(), offPage = new Set<string>();
  const named = new Map(Object.entries(groups).flatMap(([group, sections]) => sections.map(section => [key(section), group] as const)));
  const bySection = new Map((matrix?.sections ?? []).map(({ id, label, sourcePath }) => [id, [label, id, sourcePath].map(name => named.get(key(name))).find(Boolean)] as const));
  for (const row of matrix?.rows ?? []) if (row.kind !== 'option') for (const part of [...(row.occurrences ?? []).map(occ => 'occ|' + occ), ...row.smartObjects ?? []]) {
    const group = bySection.get(row.section ?? '');
    if (group) groupOf.set(part, group); else offPage.add(part);
  }
  groupOf.forEach((_, part) => offPage.delete(part));
  return { groupOf, offPage };
}

function collectIntroParts(doc: IntroductionDocument, center: THREE.Vector3, frameBox: THREE.Box3): { parts: IntroPart[]; belts: IntroBelt[]; anchor: THREE.Mesh | null; errors: string[] } {
  const { groupOf, offPage } = groupsByPart(doc), fallback = at(Object.keys(doc.groups), 0), name = doc.anchor?.trim();
  const anchorPattern = name ? new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i') : null;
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
  if (!visible.size || _box.isEmpty()) return { parts: [], belts: [], anchor: null, errors: ['the presentation build has no visible geometry'] };
  _box.getCenter(center);
  frameBox.copy(_box);
  const belts: IntroBelt[] = [], parts: IntroPart[] = [], unbound: string[] = [];
  visible.forEach(({ entry: { smartObject: smart }, meshes }) => {
    if (!smart) return;
    const { instance } = smart, final = smartObjectConfigureState(smart.record, instance);
    belts.push({ instance, meshes, first: instance.stateOrder?.()[0] ?? final, final, routed: null });
  });
  belts.forEach(belt => { poseBelt(belt, false); });
  let anchor: THREE.Mesh | null = null;
  visible.forEach(({ entry, meshes }, key) => {
    const belt = !!entry.smartObject, group = groupOf.get(key) ?? fallback;
    if (!groupOf.has(key)) unbound.push(key);
    if (!anchor && anchorPattern?.test(String(entry.comp || entry.name || ''))) anchor = meshes[0] ?? null;
    for (const mesh of meshes) if (mesh.geometry?.getAttribute('position')) {
      const seat = (!belt && mesh.userData.seat ? mesh.userData.seat : mesh.position).clone();
      const baseQuat = (!belt && mesh.userData.baseQuat ? mesh.userData.baseQuat : mesh.quaternion).clone();
      mesh.visible = false;
      parts.push({ mesh, group, seat, baseQuat, belt });
    }
  });
  if (introDebug()) (globalThis as unknown as { __introParts?: string[] }).__introParts = [...visible].map(([key, { entry }]) => [groupOf.get(key) ?? fallback, key, entry.name || ''].join('\t'));
  if (unbound.length) console.warn('[Builder] introduction: ' + unbound.length + ' parts bound to no row of any section the document names, shown with ' + fallback + ': ' + unbound.slice(0, 8).join(', '));
  if (anchorPattern && !anchor) console.debug('[Builder] introduction: no part matches the anchor, the way in stands on the front face of the build');
  return { parts, belts, anchor, errors: [] };
}

interface IntroCameraState {
  options: IntroductionSurfaceOptions;
  frameBox: THREE.Box3;
  center: THREE.Vector3;
  frontDir: THREE.Vector3;
  anchor: THREE.Mesh | null;
  elevation: number;
  theta: number;
  close: boolean;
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
  const k = s.close ? 1 : 0;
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
  if (s.anchor) {
    _anchorBox.setFromObject(s.anchor).getCenter(_anchor);
    _anchorBox.getSize(_v);
    _anchor.addScaledVector(s.frontDir, 0.5 * Math.abs(_v.x * s.frontDir.x + _v.z * s.frontDir.z));
    _wayIn.copy(_anchor);
  } else {
    _wayIn.set(s.center.x, s.frameBox.max.y + CTA_DISC_MM / 2 + WAYIN_GAP_MM, s.center.z);
    _anchor.set(s.center.x, (s.frameBox.min.y + _wayIn.y + CTA_DISC_MM / 2) / 2, s.center.z);
  }
  const closeFrame = s.anchor ? CLOSE_FRAME_MM : Math.max(CLOSE_FRAME_MM, (_wayIn.y + CTA_DISC_MM / 2 - s.frameBox.min.y) * FRAME_MARGIN);
  dist = dist * (1 - k) + ((closeFrame / 2) / (tanHalf * Math.min(fracH, fracW * aspect))) * k;
  const perPx = (2 * dist * tanHalf) / height;
  _target.copy(s.center).lerp(_anchor, k).addScaledVector(_right, -(clearW / 2 - width / 2) * perPx).addScaledVector(_up, (frameY + frameH / 2 - height / 2) * perPx);
  camera.position.copy(_target).addScaledVector(_dir, dist);
  camera.up.copy(WORLD_UP);
  camera.lookAt(_target);
  camera.updateMatrixWorld();
  ST.controls?.target?.copy(_target);
  const cta = s.options.cta();
  if (cta) {
    cta.classList.toggle('on', s.close);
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
  let anchor: THREE.Mesh | null = null;
  let doc: IntroductionDocument | null = null;
  let pages: IntroductionPage[] = [];
  let pageIndex = 0;
  let config: BuildConfig = {};
  let wanted: BuildConfig = {};
  let shown: Shown = shownAt([], 0);
  let clock = 0;
  let clockAt = 0;
  let close = false;
  let thetaNow = 0;
  let driftNow = 0;
  let lastNow = 0;
  let baseTheta = 0;
  let elevation = 0.42;
  let controlsWere = true;
  let groundWroteDepth: boolean | null = null;
  let buildWas: typeof MODEL_STATE.BUILD = null;
  let shownBuild: typeof MODEL_STATE.BUILD = null;
  let inputAt = 0;
  let debugFrames = 0;
  let lastColumnBox = '';
  let listeners: ListenerRec[] = [];
  const frontDir = new THREE.Vector3(0, 0, 1);
  const center = new THREE.Vector3();
  const frameBox = new THREE.Box3();

  const reduced = (): boolean => { try { return !!options.reducedMotion?.(); } catch (_) { return false; } };
  const axisOf = (id: string) => matrixAxes(MATRIX_STATE.MAT).find(axis => axis.id === id);
  const chosen = (id: string): string | undefined => { const joined = choiceOf(doc, id); return joined ? codeOfChoice(joined, config) : config[id]; };
  const possible = (id: string, code: string): boolean => {
    const own = fieldsOf(doc, id, code), out = optionExclusions(MATRIX_STATE.MAT, { ...config, ...own });
    return Object.entries(own).every(([field, value]) => !out.has(field + '|' + value));
  };
  const groupEmpty = (group: string): boolean => !parts.some(p => p.group === group);
  const settled = (id: string): boolean => ((choiceOf(doc, id) ?? axisOf(id))?.values ?? []).filter(({ code }) => possible(id, code)).length <= 1;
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
  const presentBuild = (): void => {
    if (!MATRIX_STATE.MAT) return;
    if (MODEL_STATE.BUILD !== shownBuild) buildWas = MODEL_STATE.BUILD;
    setBuildState(buildSpecFromMatrix(config));
    shownBuild = MODEL_STATE.BUILD;
  };
  const restoreBuild = (): void => {
    if (shownBuild && MODEL_STATE.BUILD === shownBuild) setBuildState(buildWas);
    shownBuild = buildWas = null;
  };
  const poseScene = (): void => {
    parts.forEach(part => { seatPart(part, shown.groups.has(part.group)); });
    belts.forEach(belt => { poseBelt(belt, shown.routed); });
  };

  function collect(document: IntroductionDocument): string[] {
    releaseIntroParts(parts, belts);
    let errors: string[];
    ({ parts, belts, anchor, errors } = collectIntroParts(document, center, frameBox));
    for (const { cell } of allPartners()) if (cell) cell.visible = false;
    return errors;
  }

  function showChoices(): void {
    const rows = new Set<HTMLElement>();
    options.choiceButtons().forEach(el => {
      const row = el.closest<HTMLElement>('.intro-paths');
      if (row) rows.add(row);
    });
    rows.forEach(row => {
      const id = String(row.dataset.axis || ''), axis = choiceOf(doc, id) ? undefined : axisOf(id), now = chosen(id);
      captureThumbs(row);
      let allowed = 0;
      row.querySelectorAll<HTMLElement>('.stab').forEach(el => {
        const code = String(el.dataset.val || '');
        const label = axisValueLabel(axis, axis?.values?.find(v => v.code === code), config);
        if (label && el.textContent !== label) el.textContent = label;
        const cur = code === now, out = !possible(id, code);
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

  function turnTo(index: number): void {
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
    shown = shownAt(pages, pageIndex);
    close = !!pages[pageIndex]?.cta;
    poseScene();
    ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
  }

  function goTo(index: number): void {
    if (!on || !pages.length) return;
    const asked = Math.max(0, Math.min(pages.length - 1, Math.round(index))), ahead = skipped(asked) ? nextOffered(pages, asked, 1, skipped) : asked;
    const next = skipped(ahead) ? nextOffered(pages, asked, -1, skipped) : ahead;
    if (next === pageIndex) return;
    pageIndex = next;
    turnTo(next);
    applyScene();
  }

  function selectOption(id: string, code: string): void {
    const { MAT } = MATRIX_STATE;
    if (!on || !doc || !MAT || !id || !code || chosen(id) === code || !possible(id, code)) return;
    const own = fieldsOf(doc, id, code), fields = Object.keys(own);
    wanted = { ...wanted, ...own };
    config = keepWanted(MAT, resolveBuildConfig(MAT, { ...config, ...own }, fields[0]), wanted, fields);
    if (shownBuild || !MODEL_STATE.BUILD) presentBuild();
    const errors = collect(doc);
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
    doc = document;
    pages = document.pages;
    pageIndex = 0;
    thetaNow = 0;
    driftNow = 0;
    wanted = { ...defCfg(), ...configOfCode(options.presentationCode?.()), ...configOfCode(start?.code) };
    config = resolveBuildConfig(MATRIX_STATE.MAT, wanted);
    presentBuild();
    const errors = collect(document);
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
    turnTo(0);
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
    anchor = null;
    options.cta()?.classList.remove('on');
    restoreBuild();
    if (ST.controls) ST.controls.enabled = controlsWere;
    if (ST.groundMat && groundWroteDepth != null) {
      ST.groundMat.depthWrite = groundWroteDepth;
      groundWroteDepth = null;
    }
    try {
      if (MODEL_STATE.BUILD) showPage(CURSOR_STATE.cur, CURSOR_STATE.t);
    } catch (_) {}
    ST._resizeDirty = true;
    ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
  }

  function tick(now = performance.now()): boolean {
    if (!on) return false;
    if (clockAt > 0) clock += Math.max(0, Math.min(MAX_FRAME_MS, now - clockAt));
    clockAt = now;
    if (introDebug()) (globalThis as unknown as { __introNow?: unknown }).__introNow = { page: pageIndex, config, shown: [...shown.groups], routed: shown.routed, close, parts: parts.length, frames: ++debugFrames, at: clock };
    poseScene();
    const calm = reduced();
    if (!calm) driftNow += Math.max(0, clock - lastNow) * DRIFT_RAD_PER_MS * (close ? 0 : 1);
    lastNow = clock;
    lastColumnBox = placeIntroCamera({
      options, frameBox, center, frontDir, anchor, elevation, theta: baseTheta + thetaNow + driftNow, close, lastColumnBox, onColumnResize: () => {
        showChoices();
        syncOverflow();
      }
    });
    return !calm;
  }

  return { enter, exit, tick, active: () => on, page: () => pageIndex, goTo, configuration: () => ({ ...config }), state: () => ({ page: pageIndex, code: on ? codeOfConfig(config) : '' }) };
}
