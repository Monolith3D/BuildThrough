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
import { axisValueLabel, configCode, matrixAxes as buildMatrixAxes, parseConfigCode } from '../core/build-lanes.js';
import { compoundAxis, compoundCodeOf, copyState, emptyState, expandChoice, introductionDocValid, nextOffered, pageSelectors, pageSkipped, pageState, sequentialSlot } from '../core/introduction.js';
import type { IntroGroup, IntroState, IntroductionDocument, IntroductionPage } from '../core/introduction.js';
import { matrixAxes } from '../core/build-lanes.js';
import { captureThumbs, positionThumbs } from '../core/config-ui.js';
import type { MatrixRow } from '../core/matrix-selection.js';
import { applySmartObjectDrivenRotations, smartObjectConfigureState } from '../core/smart-objects.js';
import type { SmartObjectInstance } from '../core/smart-objects.js';
import { markSceneForeign } from '../core/scene-epoch.js';

interface IntroPart {
  mesh: THREE.Mesh;
  group: IntroGroup;
  seat: THREE.Vector3;
  baseQuat: THREE.Quaternion;
  belt: boolean;
}

interface IntroBelt {
  instance: SmartObjectInstance;
  meshes: THREE.Mesh[];
  rail: string[];
  final: string;
  order: number;
  posed: number;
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

export interface IntroductionStart { page?: number; code?: string }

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
const _box = new THREE.Box3(), _meshBox = new THREE.Box3();
const _dir = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3(), _target = new THREE.Vector3();

function finiteBox(mesh: THREE.Mesh, into: THREE.Box3): void {
  _meshBox.makeEmpty();
  _meshBox.expandByObject(mesh);
  if (Number.isFinite(_meshBox.min.x) && Number.isFinite(_meshBox.max.x) && _meshBox.max.x - _meshBox.min.x < 1e5) into.union(_meshBox);
}

function presentationSpec(code: string, choice: Record<string, string>) {
  if (!MATRIX_STATE.MAT) return null;
  const parsed = (code ? parseConfigCode(MATRIX_STATE.MAT, code) : null) || {};
  return buildSpecFromMatrix({ ...defCfg(), ...parsed, ...expandChoice(choice) });
}

function axisValues(id: string): { code: string; default?: boolean }[] {
  const compound = compoundAxis(id);
  if (compound) return compound.values.map(v => ({ code: v.code }));
  return ((matrixAxes(MATRIX_STATE.MAT).find(a => a.id === id) || { values: [] }).values || []).map(v => ({ code: String(v.code), default: !!v.default }));
}

function valueOut(config: Record<string, string | undefined>, axis: string, code: string): boolean {
  const compound = compoundAxis(axis);
  if (!compound) return ruledOut(config, axis, code);
  const value = compound.values.find(v => v.code === code);
  return !value || compound.fields.some((field, i) => ruledOut(config, field, at(value.parts, i)));
}

function optionRows(): Map<string, MatrixRow> {
  const rows = new Map<string, MatrixRow>();
  if (MATRIX_STATE.MAT) MATRIX_STATE.MAT.rows.forEach(row => { if (row.kind === 'option' && row.optAxis && row.optCode) rows.set(row.optAxis + '|' + row.optCode, row); });
  return rows;
}

function ruledOut(config: Record<string, string | undefined>, axis: string, code: string): boolean {
  const rows = optionRows();
  for (const other in config) {
    if (other === axis) continue;
    const row = rows.get(other + '|' + config[other]);
    const cells = row && row.cells;
    if (cells && cells[axis] && cells[axis][code] === 'out') return true;
  }
  return false;
}

let anchorPattern: RegExp | null = null;
function anchorPatternOf(anchor: string | undefined): RegExp | null {
  const name = String(anchor || '').trim();
  return name ? new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i') : null;
}

let groupSections: Partial<Record<string, string[]>> = {};
let rowGroups = new Map<string, IntroGroup>();
let unboundKeys: string[] = [];
let offPage = new Set<string>();
function indexRowGroups(): void {
  rowGroups = new Map();
  unboundKeys = [];
  offPage = new Set();
  const matrix = MATRIX_STATE.MAT as ({ rows?: { kind?: string; section?: string; occurrences?: unknown[] }[]; sections?: { id?: string; label?: string; sourcePath?: string }[] } | null);
  const sectionGroup = new Map<string, IntroGroup>();
  const named = new Map<string, IntroGroup>();
  Object.keys(groupSections).forEach(group => (groupSections[group] || []).forEach(section => named.set(String(section).trim().toLowerCase(), group as IntroGroup)));
  (matrix && Array.isArray(matrix.sections) ? matrix.sections : []).forEach(section => {
    if (!section || !section.id) return;
    const group = [section.label, section.id, section.sourcePath].map(name => named.get(String(name || '').trim().toLowerCase())).find(Boolean);
    if (group) sectionGroup.set(String(section.id), group);
  });
  (matrix && Array.isArray(matrix.rows) ? matrix.rows : []).forEach(row => {
    if (!row || row.kind === 'option' || !Array.isArray(row.occurrences)) return;
    const group = sectionGroup.get(String(row.section || ''));
    if (!group) return;
    row.occurrences.forEach(occ => { rowGroups.set('occ|' + String(occ), group); });
  });
  (matrix && Array.isArray(matrix.rows) ? matrix.rows : []).forEach(row => {
    if (!row || row.kind === 'option' || !Array.isArray(row.occurrences) || sectionGroup.has(String(row.section || ''))) return;
    row.occurrences.forEach(occ => { const key = 'occ|' + String(occ); if (!rowGroups.has(key)) offPage.add(key); });
  });
}

function groupOfEntry(entry: BuilderRegistryEntry, key = ''): IntroGroup {
  if (entry.smartObject) return 'belts';
  const byRow = key ? rowGroups.get(key) : undefined;
  if (byRow) return byRow;
  if (key) unboundKeys.push(key);
  return 'hardware';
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
  let clock = 0, clockAt = 0;
  let closeNow = 0;
  let thetaNow = 0;
  let driftNow = 0, lastNow = 0;
  const frontDir = new THREE.Vector3(0, 0, 1);
  const _carriageBox = new THREE.Box3(), _closeDir = new THREE.Vector3();
  let t0 = 0;
  const center = new THREE.Vector3();
  const frameBox = new THREE.Box3();
  const _corner = new THREE.Vector3(), _carriage = new THREE.Vector3(), _wayIn = new THREE.Vector3();
  let baseTheta = 0;
  let elevation = 0.42;
  let controlsWere = true;
  let groundWroteDepth: boolean | null = null;
  let viewBuildWas: typeof MODEL_STATE.VIEW_BUILD = null;
  let previewVariantWas: number | null = null;
  let heldViewBuild = false;
  let inputAt = 0;
  let debugFrames = 0;
  let touchY: number | null = null;
  let listeners: { target: EventTarget; type: string; fn: EventListener; opts?: AddEventListenerOptions | undefined }[] = [];

  function wayInAbove(into: THREE.Vector3): THREE.Vector3 { return into.set(center.x, frameBox.max.y + CTA_DISC_MM / 2 + WAYIN_GAP_MM, center.z); }

  function reduced(): boolean { try { return !!(options.reducedMotion && options.reducedMotion()); } catch (_) { return false; } }

  function readHomeDirection(): void {
    const settings = SETTINGS_STATE.BUILDER_SETTINGS as { cfgCameraDir?: number[] | null; projectPresentation?: Record<string, { cameraDir?: number[] | null }> } | null | undefined;
    const projectDir = settings && settings.projectPresentation && PROJECT_STATE.projKey && settings.projectPresentation[PROJECT_STATE.projKey]?.cameraDir;
    const raw = (projectDir && projectDir.length === 3 ? projectDir : settings && settings.cfgCameraDir) || [0.45, 0.5, 0.74];
    _dir.set(Number(raw[0]) || 0, Number(raw[1]) || 0, Number(raw[2]) || 0);
    if (_dir.lengthSq() < 1e-9) _dir.set(0.45, 0.5, 0.74);
    _dir.normalize();
    elevation = Math.asin(Math.max(-0.95, Math.min(0.95, _dir.y)));
    baseTheta = Math.atan2(_dir.z, _dir.x);
    frontDir.set(_dir.x, 0, _dir.z);
    if (frontDir.lengthSq() < 1e-9) frontDir.set(0, 0, 1);
    frontDir.normalize();
  }

  function collectParts(): string[] {
    const sequence = SEQUENCE_STATE.SEQ;
    releaseParts();
    indexRowGroups();
    applyCanonicalConfigureState();
    ST.scene.updateMatrixWorld(true);
    const visible = new Map<string, { entry: BuilderRegistryEntry; meshes: THREE.Mesh[] }>();
    MODEL_STATE.registry.forEach((entry, key) => {
      if (!entry || !Array.isArray(entry.meshes)) return;
      if (entry.replacedBySmartObject) return;
      if (offPage.has(key)) return;
      const meshes = entry.meshes.filter(mesh => mesh.visible && !!mesh.geometry && !!mesh.parent && !mesh.userData.beltEnd && !(mesh.material && !Array.isArray(mesh.material) && mesh.material.visible === false));
      if (meshes.length) visible.set(key, { entry, meshes });
    });
    if (!visible.size) return ['the presentation build has no visible geometry'];

    _box.makeEmpty();
    visible.forEach(record => record.meshes.forEach(mesh => finiteBox(mesh, _box)));
    if (_box.isEmpty()) return ['the presentation build has no visible geometry'];
    _box.getCenter(center);
    frameBox.copy(_box);

    const beltInstances = new Map<SmartObjectInstance, IntroBelt>();
    let order = 0;
    visible.forEach(record => {
      const smart = record.entry.smartObject;
      if (!smart) return;
      smart.instances.forEach((registered, instanceVi) => {
        const instance = registered as unknown as SmartObjectInstance;
        const meshes = record.meshes.filter(mesh => instance.meshes.includes(mesh));
        if (!meshes.length) return;
        let belt = beltInstances.get(instance);
        if (!belt) {
          const final = sequence ? smartObjectConfigureState(sequence, smart.stageId, smart.record, instance, instanceVi) : '';
          const order0 = instance.stateOrder ? [...instance.stateOrder()] : [];
          const cut = order0.indexOf(final);
          const rail = cut >= 0 ? order0.slice(0, cut + 1) : order0.length ? order0 : [final];
          belt = { instance, meshes: [], rail, final, order: order++, posed: -2 };
          beltInstances.set(instance, belt);
        }
        belt.meshes.push(...meshes);
      });
    });
    belts = [...beltInstances.values()].sort((a, b) => a.order - b.order);
    belts.forEach(belt => { poseBelt(belt, 0); });

    carriage = null;
    visible.forEach((record, key) => {
      const group = groupOfEntry(record.entry, key);
      const belt = group === 'belts';
      if (!carriage && anchorPattern && anchorPattern.test(String(record.entry.comp || record.entry.name || ''))) carriage = record.meshes[0] ?? null;
      record.meshes.forEach(mesh => {
        if (!mesh.geometry || !mesh.geometry.getAttribute('position')) return;
        const seatData = belt ? null : mesh.userData.seat;
        const seat = seatData ? seatData.clone() : mesh.position.clone();
        const baseQuat = belt ? mesh.quaternion.clone() : (mesh.userData.baseQuat?.clone() || mesh.quaternion.clone());
        parts.push({ mesh, group, seat, baseQuat, belt });
      });
    });
    parts.forEach(part => { part.mesh.visible = false; });
    const counts = { rails: 0, hardware: 0, belts: 0, endstops: 0, zjoints: 0, cta: 0 };
    parts.forEach(part => { counts[part.group]++; });
    if (typeof location !== 'undefined' && /introdebug/.test(location.search)) {
      const dump: string[] = [];
      visible.forEach((record, key) => { dump.push([groupOfEntry(record.entry, key), key, record.entry.name || '', record.entry.sec || '', record.entry.vkey || ''].join('	')); });
      (globalThis as unknown as { __introParts?: string[] }).__introParts = dump;
    }
    if (unboundKeys.length) console.warn('[Builder] introduction: ' + unboundKeys.length + ' occurrences bound to no row of any section the document names, shown as hardware: ' + unboundKeys.slice(0, 8).join(', '));
    console.debug('[Builder] introduction: ' + parts.length + ' parts (' + counts.rails + ' rails, ' + counts.hardware + ' hardware, ' + counts.belts + ' belt, ' + counts.endstops + ' endstop, ' + counts.zjoints + ' Z joint) in ' + pages.length + ' pages, ' + belts.length + ' belts routed in sequence, ' + JSON.stringify(choice) + (carriage ? '' : anchorPattern ? ', no part matches the anchor: the way in stands on the front face of the build' : ', no anchor: the way in stands on the front face of the build'));
    return [];
  }

  function releaseParts(): void {
    parts.forEach(part => { if (!part.belt) { part.mesh.position.copy(part.seat); part.mesh.quaternion.copy(part.baseQuat); } part.mesh.visible = false; });
    belts.forEach(belt => { belt.instance.apply(belt.final, belt.final, 1); applySmartObjectDrivenRotations(belt.instance); belt.meshes.forEach(mesh => { mesh.visible = false; }); });
    parts = []; belts = []; carriage = null;
  }

  function placePart(part: IntroPart): void {
    const mesh = part.mesh;
    if (!part.belt) { mesh.position.copy(part.seat); mesh.quaternion.copy(part.baseQuat); }
    mesh.visible = state[part.group].reveal > 0;
  }

  function poseBelt(belt: IntroBelt, u: number): void {
    if (belt.posed === u) return;
    belt.posed = u;
    const rail = belt.rail;
    if (rail.length >= 2) {
      const f = u * (rail.length - 1), i0 = Math.min(rail.length - 2, Math.floor(f)), i1 = i0 + 1;
      belt.instance.apply(at(rail, i0), at(rail, i1), f - i0);
    } else belt.instance.apply(belt.final, belt.final, 1);
    applySmartObjectDrivenRotations(belt.instance);
  }

  function placeBelt(belt: IntroBelt, index: number): void {
    poseBelt(belt, sequentialSlot(state.belts.tail, index, belts.length));
  }

  function placeCamera(now: number): void {
    const camera = ST.camera as THREE.PerspectiveCamera;
    const canvas = ST.canvas;
    if (!camera || !canvas) return;
    const width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight);
    const clearX = 0;
    let clearY = 0, clearW = width, clearH = height;
    const column = options.column();
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    const bottombar = !!root && root.dataset.islandPlacement === 'bottombar';
    const narrow = bottombar || Math.min(width, height) < 520;
    const canvasRect = canvas.getBoundingClientRect();
    let under = 0;
    if (column) {
      const rect = column.getBoundingClientRect();
      const box = columnBoxNow(rect);
      if (box !== lastColumnBox) { lastColumnBox = box; showChoices(); syncOverflow(); }
      if (!bottombar) {
        const columnLeft = Math.max(0, Math.min(width, rect.left - canvasRect.left));
        clearW = Math.max(1, columnLeft);
      } else {
        const head = typeof document !== 'undefined' ? document.getElementById('introTop') : null;
        const headBottom = head ? Math.max(0, Math.min(height * 0.3, head.getBoundingClientRect().bottom - canvasRect.top)) : 0;
        const columnTop = Math.max(headBottom + 1, Math.min(height, rect.top - canvasRect.top));
        clearY = headBottom; clearH = Math.max(1, columnTop - headBottom);
        under = rect.top < canvasRect.bottom - 2 ? 1 : 0;
      }
    }
    const band = bottombar ? FRAME_BAND_NARROW : FRAME_BAND_WIDE;
    const frameY = clearY + clearH * band[0];
    const bandEnd = bottombar && !under ? FRAME_END_AT_BAR : band[1];
    const frameH = Math.max(1, clearY + clearH * bandEnd - frameY);
    const fovDeg = narrow ? INTRO_FOV_NARROW : INTRO_FOV_WIDE;
    if (camera.view && camera.view.enabled) camera.clearViewOffset();
    if (Math.abs(camera.fov - fovDeg) > 1e-6 || Math.abs(camera.aspect - width / height) > 1e-6) { camera.fov = fovDeg; camera.aspect = width / height; camera.updateProjectionMatrix(); }
    const fov = THREE.MathUtils.degToRad(fovDeg);
    const tanHalf = Math.tan(fov / 2);
    const aspect = width / height;
    const fracH = frameH / height, fracW = clearW / width;
    if (!reduced()) driftNow += Math.max(0, now - lastNow) * DRIFT_RAD_PER_MS * (1 - closeNow);
    lastNow = now;
    const theta = baseTheta + thetaNow + driftNow;
    const pitch = Math.min(elevation, FLAT_ELEVATION);
    _dir.set(Math.cos(pitch) * Math.cos(theta), Math.sin(pitch), Math.cos(pitch) * Math.sin(theta));
    const k = closeNow * closeNow * (3 - 2 * closeNow);
    _closeDir.set(Math.cos(CLOSE_ELEVATION) * frontDir.x, Math.sin(CLOSE_ELEVATION), Math.cos(CLOSE_ELEVATION) * frontDir.z);
    _dir.lerp(_closeDir, k).normalize();
    _right.crossVectors(_dir, WORLD_UP);
    if (_right.lengthSq() < 1e-9) _right.set(1, 0, 0);
    _right.normalize().negate();
    _up.crossVectors(_right, _dir).negate().normalize();
    let dist = 1;
    for (let i = 0; i < 8; i++) {
      _corner.set(i & 1 ? frameBox.max.x : frameBox.min.x, i & 2 ? frameBox.max.y : frameBox.min.y, i & 4 ? frameBox.max.z : frameBox.min.z).sub(center);
      const along = _corner.dot(_dir);
      dist = Math.max(dist, Math.abs(_corner.dot(_up)) * FRAME_MARGIN / (tanHalf * fracH) + along, Math.abs(_corner.dot(_right)) * FRAME_MARGIN / (tanHalf * aspect * fracW) + along);
    }
    if (carriage) {
      _carriageBox.setFromObject(carriage);
      _carriageBox.getCenter(_carriage);
      _carriageBox.getSize(_v);
      _carriage.addScaledVector(frontDir, 0.5 * Math.abs(_v.x * frontDir.x + _v.z * frontDir.z));
      _wayIn.copy(_carriage);
    } else {
      wayInAbove(_wayIn);
      _carriage.set(center.x, (frameBox.min.y + _wayIn.y + CTA_DISC_MM / 2) / 2, center.z);
    }
    const closeFrame = carriage ? CLOSE_FRAME_MM : Math.max(CLOSE_FRAME_MM, (_wayIn.y + CTA_DISC_MM / 2 - frameBox.min.y) * FRAME_MARGIN);
    const closeDist = (closeFrame / 2) / (tanHalf * Math.min(fracH, fracW * aspect));
    dist = dist * (1 - k) + closeDist * k;
    const perPx = (2 * dist * tanHalf) / height;
    const dx = (clearX + clearW / 2) - width / 2;
    const dy = (frameY + frameH / 2) - height / 2;
    _target.copy(center).lerp(_carriage, k).addScaledVector(_right, -dx * perPx).addScaledVector(_up, dy * perPx);
    camera.position.copy(_target).addScaledVector(_dir, dist);
    camera.up.copy(WORLD_UP);
    camera.lookAt(_target);
    camera.updateMatrixWorld();
    if (ST.controls && ST.controls.target) ST.controls.target.copy(_target);
    placeCta(camera, canvas, width, height);
  }

  let lastColumnBox = '';
  function columnBoxNow(rect: DOMRect): string { return Math.round(rect.left) + ',' + Math.round(rect.top) + ',' + Math.round(rect.width) + ',' + Math.round(rect.height); }

  function placeCta(camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement, width: number, height: number): void {
    const cta = options.cta();
    if (!cta) return;
    const shown = closeNow > 0.55 && state.cta.flight >= CTA_FADE_AT;
    cta.classList.toggle('on', shown);
    _v.copy(_wayIn).project(camera);
    const panel = options.panel();
    const canvasRect = canvas.getBoundingClientRect(), panelRect = panel ? panel.getBoundingClientRect() : canvasRect;
    const x = canvasRect.left - panelRect.left + (_v.x * 0.5 + 0.5) * width;
    const y = canvasRect.top - panelRect.top + (0.5 - _v.y * 0.5) * height;
    cta.style.transform = 'translate(' + x.toFixed(1) + 'px, ' + y.toFixed(1) + 'px) translate(-50%, -50%)';
  }

  function currentTarget(): IntroState { return pageState(pages, pageIndex); }

  function isClosing(index: number): boolean { return !!(pages[index] && pages[index].cta); }

  function syncOverflow(): void {
    options.pages().forEach(el => {
      const body = el.querySelector<HTMLElement>('.intro-body');
      if (body && !el.classList.contains('on')) body.scrollTop = 0;
    });
  }

  function showPage(index: number): void {
    options.pages().forEach((el, i) => { el.classList.toggle('on', i === index); el.setAttribute('aria-hidden', i === index ? 'false' : 'true'); });
    syncOverflow();
    const nav = options.nav();
    if (nav) Array.from(nav.querySelectorAll<HTMLElement>('[data-page]')).forEach(el => { const on = Number(el.getAttribute('data-page')) === index; el.classList.toggle('on', on); el.setAttribute('aria-current', on ? 'page' : 'false'); });
    showDots();
    thetaNow = pages.length > 1 ? (index / (pages.length - 1)) * QUARTER_TURN : 0;
    showChoices();
    if (options.onState) options.onState();
  }

  function chosenConfig(): Record<string, string | undefined> { return { ...base, ...expandChoice(choice) }; }

  function settled(axis: string): boolean {
    const config = chosenConfig();
    return axisValues(axis).filter(v => !valueOut(config, axis, v.code)).length <= 1;
  }

  function groupEmpty(group: IntroGroup): boolean {
    return group === 'belts' ? !belts.length && !parts.some(part => part.group === group) : !parts.some(part => part.group === group);
  }

  function skipped(index: number): boolean {
    const page = pages[index];
    return !!page && !page.cta && pageSkipped(page, settled, groupEmpty);
  }

  function showDots(): void {
    const nav = options.nav();
    if (nav) Array.from(nav.querySelectorAll<HTMLElement>('[data-page]')).forEach(el => { el.hidden = skipped(Number(el.getAttribute('data-page'))); });
  }

  function showChoices(): void {
    const config = chosenConfig();
    const rows = new Set<HTMLElement>();
    options.choiceButtons().forEach(el => { const row = el.closest<HTMLElement>('.intro-paths'); if (row) rows.add(row); });
    rows.forEach(row => {
      const axis = String(row.dataset.axis || '');
      captureThumbs(row);
      let allowed = 0;
      const matrixAxis = buildMatrixAxes(MATRIX_STATE.MAT).find(a => a.id === axis) || null;
      Array.from(row.querySelectorAll<HTMLElement>('.stab')).forEach(el => {
        const code = String(el.dataset.val || '');
        if (matrixAxis) { const value = (matrixAxis.values || []).find(v => v.code === code); const label = axisValueLabel(matrixAxis, value || null, config as Record<string, string>); if (label && el.textContent !== label) el.textContent = label; }
        const compound = compoundAxis(axis);
        const on = compound ? compoundCodeOf(compound, config) === code : config[axis] === code;
        const out = valueOut(config, axis, code);
        el.classList.toggle('on', on);
        el.setAttribute('aria-pressed', on ? 'true' : 'false');
        el.classList.toggle('bcollapsed', out);
        el.setAttribute('aria-hidden', out ? 'true' : 'false');
        (el as HTMLButtonElement).tabIndex = out ? -1 : 0;
        if (!out) allowed++;
      });
      row.hidden = allowed <= 1;
      if (!row.hidden) positionThumbs(row);
    });
    showDots();
  }

  function settleChoices(): void {
    for (const axis in choice) {
      const config = chosenConfig();
      if (!valueOut(config, axis, must(choice[axis], 'introduction choice'))) continue;
      const values = axisValues(axis);
      const fallback = values.find(v => v.default && !valueOut(config, axis, v.code)) || values.find(v => !valueOut(config, axis, v.code));
      if (fallback) choice[axis] = fallback.code;
    }
  }

  function applyScene(): void {
    state = currentTarget();
    closeNow = isClosing(pageIndex) ? 1 : 0;
    parts.forEach(placePart);
    belts.forEach(placeBelt);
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
    if (!on || !axis || !code || choice[axis] === code) return;
    if (valueOut(chosenConfig(), axis, code)) return;
    choice[axis] = code;
    settleChoices();
    swapBuild({ ...choice });
    showChoices();
    showDots();
    if (options.onState) options.onState();
  }

  function swapBuild(picked: Record<string, string>): void {
    choice = { ...picked };
    if (heldViewBuild || !MODEL_STATE.BUILD) {
      const spec = presentationSpec(options.presentationCode ? options.presentationCode() : '', choice);
      if (spec) { setModel('VIEW_BUILD', spec); heldViewBuild = true; }
    }
    const errors = collectParts();
    if (errors.length) console.warn('[Builder] introduction: ' + errors.join('; '));
    applyScene();
  }

  function listen(target: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions): void {
    target.addEventListener(type, fn, opts);
    listeners.push({ target, type, fn, opts });
  }

  function unlisten(): void {
    listeners.forEach(({ target, type, fn, opts }) => target.removeEventListener(type, fn, opts));
    listeners = [];
  }

  function step(delta: number): void {
    const now = performance.now();
    if (now - inputAt < PAGE_INPUT_MS) return;
    inputAt = now;
    goTo(nextOffered(pages, pageIndex, delta, skipped));
  }

  function typing(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    return !!(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable));
  }

  function wire(): void {
    const panel = options.panel();
    if (!panel) return;
    const bodyOf = (target: EventTarget | null): HTMLElement | null => (target as HTMLElement | null)?.closest?.('.intro-slide.on .intro-body') as HTMLElement | null;
    const scrolls = (target: EventTarget | null, dy: number): boolean => {
      const box = bodyOf(target);
      if (!box) return false;
      return dy > 0 ? box.scrollTop + box.clientHeight < box.scrollHeight - 1 : box.scrollTop > 0;
    };
    listen(panel, 'wheel', (e: Event) => {
      const wheel = e as WheelEvent;
      if (scrolls(e.target, wheel.deltaY)) return;
      e.preventDefault();
      if (Math.abs(wheel.deltaY) < WHEEL_MIN) return;
      step(wheel.deltaY > 0 ? 1 : -1);
    }, { passive: false });
    let touchBody: HTMLElement | null = null, touchScrollTop = 0;
    listen(panel, 'touchstart', (e: Event) => { const touch = (e as TouchEvent).touches[0]; touchY = touch ? touch.clientY : null; touchBody = bodyOf(e.target); touchScrollTop = touchBody ? touchBody.scrollTop : 0; }, { passive: true });
    listen(panel, 'touchend', (e: Event) => {
      const touch = (e as TouchEvent).changedTouches[0];
      if (touchY == null || !touch) return;
      const dy = touchY - touch.clientY;
      touchY = null;
      if (touchBody && (Math.abs(touchBody.scrollTop - touchScrollTop) > 1 || scrolls(touchBody, dy))) return;
      if (Math.abs(dy) >= SWIPE_MIN) step(dy > 0 ? 1 : -1);
    }, { passive: true });
    listen(window, 'keydown', (e: Event) => {
      const key = e as KeyboardEvent;
      if (key.defaultPrevented || key.altKey || key.ctrlKey || key.metaKey || typing(key.target)) return;
      if (key.key === 'ArrowDown' || key.key === 'PageDown' || key.key === ' ' || key.key === 'ArrowRight') { e.preventDefault(); step(1); }
      else if (key.key === 'ArrowUp' || key.key === 'PageUp' || key.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      else if (key.key === 'Home') { e.preventDefault(); goTo(0); }
      else if (key.key === 'End') { e.preventDefault(); goTo(pages.length - 1); }
    });
    listen(panel, 'click', (e: Event) => {
      const el = (e.target as HTMLElement | null)?.closest('.intro-nav [data-page]') as HTMLElement | null;
      if (el) goTo(Number(el.getAttribute('data-page')));
    });
    listen(panel, 'intro-pick', (e: Event) => {
      const detail = (e as CustomEvent<{ axis?: string; value?: string }>).detail || {};
      selectOption(String(detail.axis || ''), String(detail.value || ''));
    });
    listen(window, 'resize', () => { showChoices(); syncOverflow(); }, { passive: true });
  }

  function enter(document: IntroductionDocument, start?: IntroductionStart): { errors: string[] } {
    if (on) exit();
    if (!introductionDocValid(document)) return { errors: ['introduction document is invalid'] };
    pages = document.pages;
    groupSections = document.groups;
    anchorPattern = anchorPatternOf(document.anchor);
    pageIndex = 0;
    state = emptyState();
    closeNow = 0;
    thetaNow = 0;
    driftNow = 0;
    heldViewBuild = false;
    viewBuildWas = MODEL_STATE.VIEW_BUILD;
    previewVariantWas = CURSOR_STATE.previewVariant;
    const code = options.presentationCode ? options.presentationCode() : '';
    base = { ...(defCfg() as Record<string, string>), ...((MATRIX_STATE.MAT && code ? parseConfigCode(MATRIX_STATE.MAT, code) : null) || {}) };
    choice = {};
    const carried = start && start.code && MATRIX_STATE.MAT ? parseConfigCode(MATRIX_STATE.MAT, start.code) : null;
    const from = { ...base, ...(carried || {}) } as Record<string, string>;
    pages.forEach(page => pageSelectors(page).forEach(axis => {
      const compound = compoundAxis(axis);
      if (compound) choice[axis] = compoundCodeOf(compound, from);
      else if (from[axis] != null) choice[axis] = String(from[axis]);
    }));
    settleChoices();
    {
      const spec = presentationSpec(code, choice);
      if (spec) { setModel('VIEW_BUILD', spec); heldViewBuild = true; }
    }
    setCursor('previewVariant', null);
    const errors = collectParts();
    if (errors.length) { restoreBuild(); return { errors }; }
    readHomeDirection();
    controlsWere = ST.controls ? ST.controls.enabled !== false : true;
    if (ST.controls) ST.controls.enabled = false;
    if (ST.groundMat) { groundWroteDepth = ST.groundMat.depthWrite; ST.groundMat.depthWrite = false; }
    on = true;
    setSurfaces('introScene', true);
    t0 = performance.now();
    clock = 0; clockAt = 0; lastNow = 0;
    inputAt = 0;
    wire();
    showPage(0);
    applyScene();
    showChoices();
    tick(t0);
    const startPage = start && start.page ? Math.max(0, Math.min(pages.length - 1, Math.floor(start.page))) : 0;
    if (startPage > 0) goTo(startPage);
    return { errors: [] };
  }

  function routeState(): { page: number; code: string } {
    return { page: pageIndex, code: on && MATRIX_STATE.MAT ? configCode(MATRIX_STATE.MAT, configuration()) : '' };
  }

  function restoreBuild(): void {
    if (heldViewBuild) setModel('VIEW_BUILD', viewBuildWas);
    heldViewBuild = false;
    setCursor('previewVariant', previewVariantWas);
  }

  function exit(): void {
    if (!on) { restoreBuild(); return; }
    markSceneForeign();
    on = false;
    setSurfaces('introScene', false);
    unlisten();
    releaseParts();
    const cta = options.cta();
    if (cta) cta.classList.remove('on');
    restoreBuild();
    if (ST.controls) ST.controls.enabled = controlsWere;
    if (ST.groundMat && groundWroteDepth != null) { ST.groundMat.depthWrite = groundWroteDepth; groundWroteDepth = null; }
    try { if (activeBuild() && SEQUENCE_STATE.SEQ && SEQUENCE_STATE.SEQ.steps && SEQUENCE_STATE.SEQ.steps.length) applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t); } catch (_) { }
    ST._resizeDirty = true;
    ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
  }

  function tick(now = performance.now()): boolean {
    if (!on) return false;
    if (clockAt > 0) clock += Math.max(0, Math.min(MAX_FRAME_MS, now - clockAt));
    clockAt = now;
    const at = clock;
    const calm = reduced();
    if (typeof location !== 'undefined' && /introdebug/.test(location.search)) (globalThis as unknown as {__introNow?: unknown}).__introNow = { page: pageIndex, choice: { ...choice }, state: copyState(state), close: closeNow, parts: parts.length, frames: ++debugFrames, at };
    parts.forEach(placePart);
    belts.forEach(placeBelt);
    placeCamera(at);
    return !calm;
  }

  function configuration(): Record<string, string> {
    const out: Record<string, string> = {};
    const config = chosenConfig();
    for (const axis in config) if (config[axis] != null) out[axis] = String(config[axis]);
    return out;
  }

  return { enter, exit, tick, active: () => on, page: () => pageIndex, goTo, configuration, state: routeState };
}
