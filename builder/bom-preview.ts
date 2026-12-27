import { flagHTML } from '../core/flags.js';
import * as THREE from 'three';
import { ST } from '../core/state.js';
import { MODEL_STATE } from '../core/state-model.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { projectLease } from '../core/state-project.js';
import { createThumbCaptureTarget, type ThumbCaptureTarget } from '../core/thumb-target.js';
import { effectiveMatrixMm } from '../core/placement.js';
import { configureIso } from '../core/camera-fit.js';
import { applyEnvironment, setPartHighlight } from '../core/appearance.js';
import { occurrenceRegistryKey } from '../core/util.js';
import { builderPixelRatio } from '../core/scene.js';
import { bomItemLinks, bomRowNames, configuredBom, itemDisplayName, type BomItem } from '../core/bom.js';
import { categoryDisplayName } from '../core/part-names.js';
import { dialogFrameHTML, dialogShell } from '../core/chrome.js';
import { loadCatalogue } from '../core/catalogue-client.js';
import { bomDetail, bomDetailHtml, bomDetailLinks, bomRowDetails, bomRowForItem, bomRowKey, catalogueRecordFor, linkFlag, ownerProjectId, rowSubject, safeBomPreviews, type BomRowFound } from './bom-details.js';
import type { CatalogueSnapshot } from '../core/catalogue.js';
import type { Lease } from '../core/state-lease.js';
import type { BuilderRegistryEntry } from '../core/state.js';

const CSS_SIZE = 128;
const FRAME_MS = 1000 / 30;
const MAX_STEP_MS = 100;
const FOV = 24;
const COVER = 0.9;
const ASPECT = 4 / 3;
const PREVIEW_ENVIRONMENT = 0.4;
const RIG = ['keyLight', 'fillLight', 'rimLight', 'bounceLight'] as const;
const PREVIEW_LIGHT = { keyLight: 1.2, fillLight: 0.4, rimLight: 1, bounceLight: 0.25 } as const;
const KEY_VIEW_DIRECTION = new THREE.Vector3(-0.55, 0.75, 0.45).normalize();
const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const _tilt = new THREE.Quaternion(), _roll = new THREE.Quaternion();
const _pivotInverse = new THREE.Matrix4();
const _toView = new THREE.Quaternion();
const _direction = new THREE.Vector3();
const _environment = new THREE.Quaternion();
const _clear = new THREE.Color();

export function bomPreviewOrientation(elapsedMs: number, out: THREE.Quaternion): THREE.Quaternion {
  const turn = elapsedMs * Math.PI * 2 / 10000;
  return out.setFromAxisAngle(AXIS_Y, turn / Math.SQRT2)
    .multiply(_tilt.setFromAxisAngle(AXIS_X, turn))
    .multiply(_roll.setFromAxisAngle(AXIS_Z, turn / Math.sqrt(6)));
}

interface PreviewRig { scene: THREE.Scene; camera: THREE.PerspectiveCamera; lights: THREE.DirectionalLight[] }
interface Bodies {
  holder: THREE.Group;
  materials: THREE.Material[];
  geometries: THREE.BufferGeometry[];
  instanced: THREE.InstancedMesh[];
  radius: number
}
interface Slot {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  renderer: THREE.WebGLRenderer;
  holder: THREE.Group;
  materials: THREE.Material[];
  geometries: THREE.BufferGeometry[];
  instanced: THREE.InstancedMesh[];
  target: ThumbCaptureTarget | null;
  image: ImageData | null;
  size: number;
  elapsed: number;
  last: number;
  raf: number;
  visible: boolean;
  lease: Lease;
  registry: unknown;
  observer: IntersectionObserver | null;
  motion: MediaQueryList | null;
  shown: () => boolean;
  onVisibility: () => void;
  onMotion: () => void;
}

let rig: PreviewRig | null = null;
let slot: Slot | null = null;
let partCatalogue: CatalogueSnapshot | null = null;

function previewRig(): PreviewRig {
  if (rig) return rig;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 1000);
  const lights = RIG.map(() => {
    const l = new THREE.DirectionalLight(0xffffff, 0);
    scene.add(l, l.target);
    return l;
  });
  return (rig = { scene, camera, lights });
}

function assembledPose(entry: BuilderRegistryEntry, mesh: THREE.Mesh, out: THREE.Matrix4): THREE.Matrix4 {
  try { return out.fromArray(effectiveMatrixMm(entry)).transpose(); }
  catch {
    ST.pivot.updateWorldMatrix(true, false);
    mesh.updateWorldMatrix(true, false);
    return out.copy(_pivotInverse.copy(ST.pivot.matrixWorld).invert()).multiply(mesh.matrixWorld);
  }
}

function disposeOwned(materials: readonly THREE.Material[], geometries: readonly THREE.BufferGeometry[], instanced: readonly THREE.InstancedMesh[]): void {
  materials.forEach(m => { m.dispose(); });
  geometries.forEach(g => { g.dispose(); });
  instanced.forEach(mesh => { mesh.dispose(); });
}

function newHolder(): { holder: THREE.Group; pivot: THREE.Group } {
  const holder = new THREE.Group(), pivot = new THREE.Group();
  pivot.rotation.x = -Math.PI / 2;
  holder.add(pivot);
  return { holder, pivot };
}

function heldBodies(holder: THREE.Group, pivot: THREE.Group, materials: THREE.Material[], geometries: THREE.BufferGeometry[], instanced: THREE.InstancedMesh[] = []): Bodies | null {
  const drop = (): null => {
    disposeOwned(materials, geometries, instanced);
    return null;
  };
  if (!pivot.children.length) return drop();
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(pivot);
  if (box.isEmpty()) return drop();
  pivot.position.copy(box.getCenter(new THREE.Vector3())).negate();
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  return radius > 0 ? { holder, materials, geometries, instanced, radius } : drop();
}

function buildSmartBodies(key: string): Bodies | null {
  const entry = MODEL_STATE.registry.get(key);
  const made = entry?.narrationOnly ? undefined : entry?.smartObject?.instance.previewObject?.();
  if (!made) return null;
  const { holder, pivot } = newHolder(), instanced: THREE.InstancedMesh[] = [];
  pivot.add(made.object);
  made.object.traverse(child => {
    if (child instanceof THREE.InstancedMesh) instanced.push(child as THREE.InstancedMesh);
  });
  return heldBodies(holder, pivot, made.materials, made.geometries, instanced);
}

function buildBodies(occurrenceIds: readonly string[]): Bodies | null {
  const { holder, pivot } = newHolder();
  const materials: THREE.Material[] = [];
  const pose = new THREE.Matrix4();
  const restMat = (src: THREE.Material): THREE.Material => {
    const m = src.clone();
    if (m instanceof THREE.MeshStandardMaterial) setPartHighlight(m, 0);
    materials.push(m);
    return m;
  };
  const rest = (m: THREE.Material | THREE.Material[]) => Array.isArray(m) ? m.map(restMat) : restMat(m);
  for (const raw of occurrenceIds) {
    const id = String(raw || '');
    const entry = MODEL_STATE.registry.get(id) || MODEL_STATE.registry.get(occurrenceRegistryKey(id.replace(/^occ\|/, '')));
    const first = entry && !entry.narrationOnly ? entry.meshes[0] : undefined;
    if (!entry || !first) continue;
    if (entry.meshes.some(({ geometry }) => geometry.index?.count === 0)) return null;
    assembledPose(entry, first, pose);
    for (const source of entry.meshes) {
      const mesh = new THREE.Mesh(source.geometry, rest(source.material));
      pose.decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.userData.faceAppearanceOverlays = (source.userData.faceAppearanceOverlays || []).map(ov => {
        const copy = new THREE.Mesh(ov.geometry, rest(ov.material));
        copy.position.copy(ov.position);
        copy.quaternion.copy(ov.quaternion);
        copy.scale.copy(ov.scale);
        copy.renderOrder = ov.renderOrder;
        mesh.add(copy);
        return copy;
      });
      pivot.add(mesh);
    }
  }
  return heldBodies(holder, pivot, materials, []);
}

function frameCamera(camera: THREE.PerspectiveCamera, radius: number): void {
  const distance = radius / Math.sin(THREE.MathUtils.degToRad(FOV / 2)) / COVER;
  camera.fov = FOV;
  camera.aspect = ASPECT;
  camera.near = Math.max(distance - radius * 1.5, distance * 0.01);
  camera.far = distance + radius * 1.5;
  camera.up.set(0, 1, 0);
  camera.position.copy(configureIso()).normalize().multiplyScalar(distance);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

function syncRig(r: PreviewRig): void {
  _toView.copy(ST.camera.quaternion).invert();
  RIG.forEach((name, index) => {
    const light = r.lights[index], source = ST[name];
    if (!light) return;
    if (!source) {
      light.intensity = 0;
      return;
    }
    if (name === 'keyLight') _direction.copy(KEY_VIEW_DIRECTION).applyQuaternion(r.camera.quaternion);
    else {
      _direction.subVectors(source.position, source.target.position);
      if (_direction.lengthSq() < 1e-12) _direction.set(0, 1, 0);
      _direction.normalize().applyQuaternion(_toView).applyQuaternion(r.camera.quaternion);
    }
    light.position.copy(_direction).multiplyScalar(100);
    light.color.copy(source.color);
    light.intensity = source.intensity * PREVIEW_LIGHT[name];
  });
  applyEnvironment();
  r.scene.environment = ST.scene.environment;
  r.scene.environmentIntensity = ST.scene.environmentIntensity * PREVIEW_ENVIRONMENT;
  _environment.copy(r.camera.quaternion);
  if (ST.envSign < 0) _environment.invert();
  r.scene.environmentRotation.setFromQuaternion(_environment);
}

function draw(s: Slot): void {
  const size = Math.max(32, Math.round((s.canvas.clientWidth || CSS_SIZE) * builderPixelRatio()));
  if (!s.target || s.size !== size) {
    const height = Math.max(24, Math.round(size / ASPECT));
    s.target?.dispose();
    s.target = createThumbCaptureTarget(s.renderer, size, height);
    s.size = size;
    s.canvas.width = size;
    s.canvas.height = height;
    s.image = s.ctx.createImageData(size, height);
  }
  const target = s.target, image = s.image;
  if (!target || !image) return;
  const r = previewRig();
  bomPreviewOrientation(s.elapsed, s.holder.quaternion);
  syncRig(r);
  s.renderer.getClearColor(_clear);
  const alpha = s.renderer.getClearAlpha();
  s.renderer.setClearColor(0x000000, 0);
  let pixels: Uint8Array;
  try { pixels = target.capture(r.scene, r.camera); }
  finally { s.renderer.setClearColor(_clear, alpha); }
  const row = target.width * 4;
  const rows = target.height;
  const data = image.data;
  for (let y = 0; y < rows; y++) data.set(pixels.subarray((rows - 1 - y) * row, (rows - y) * row), y * row);
  s.ctx.putImageData(image, 0, 0);
}

const alive = (s: Slot): boolean => slot === s && s.canvas.isConnected && s.lease.current() && s.renderer === ST.renderer && s.registry === MODEL_STATE.registry;
const running = (s: Slot): boolean => s.visible && document.visibilityState === 'visible' && !s.motion?.matches && s.shown();
const schedule = (s: Slot): void => { if (!s.raf) s.raf = requestAnimationFrame(now => { tick(s, now); }); };
const wake = (s: Slot): void => { if (alive(s) && running(s)) schedule(s); };
function fail(s: Slot, error: unknown): void {
  console.warn('[bom preview]', error);
  const box = s.canvas.parentElement;
  if (slot === s) closeBomPreview();
  if (box) box.hidden = true;
}

function tick(s: Slot, now: number): void {
  s.raf = 0;
  if (slot !== s) return;
  if (!alive(s)) {
    closeBomPreview();
    return;
  }
  if (!running(s)) {
    s.last = 0;
    return;
  }
  if (s.last && now - s.last < FRAME_MS) {
    schedule(s);
    return;
  }
  s.elapsed += s.last ? Math.min(now - s.last, MAX_STEP_MS) : 0;
  s.last = now;
  try { draw(s); } catch (error) {
    fail(s, error);
    return;
  }
  schedule(s);
}

function openBomPreview(canvas: HTMLCanvasElement, occurrenceIds: readonly string[], shown: () => boolean = () => !!SURFACES_STATE.delivOn): boolean {
  closeBomPreview();
  const renderer = ST.renderer;
  const ctx = renderer && ST.scene && ST.camera && occurrenceIds.length ? canvas.getContext('2d') : null;
  if (!renderer || !ctx) return false;
  let bodies: Bodies | null = null;
  const smartKey = occurrenceIds.length === 1 && MODEL_STATE.registry.get(String(occurrenceIds[0]))?.smartObject ? String(occurrenceIds[0]) : '';
  try {
    bodies = smartKey ? buildSmartBodies(smartKey) : buildBodies(occurrenceIds);
  } catch (error) {
    console.warn('[bom preview]', error);
  }
  if (!bodies) return false;
  const r = previewRig();
  r.scene.add(bodies.holder);
  frameCamera(r.camera, bodies.radius);
  let motion: MediaQueryList | null = null;
  try {
    motion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  } catch {}
  const s: Slot = {
    canvas, ctx, renderer, holder: bodies.holder, materials: bodies.materials, geometries: bodies.geometries, instanced: bodies.instanced,
    target: null, image: null, size: 0, elapsed: 0, last: 0, raf: 0, visible: true, lease: projectLease(), registry: MODEL_STATE.registry,
    observer: null, motion, shown,
    onVisibility: () => { if (document.visibilityState === 'visible') wake(s); }, onMotion: () => { wake(s); },
  };
  slot = s;
  if (typeof IntersectionObserver === 'function') {
    s.observer = new IntersectionObserver(entries => {
      const last = entries[entries.length - 1];
      if (!last || slot !== s) return;
      s.visible = last.isIntersecting;
      if (s.visible) wake(s); else if (!s.shown()) closeBomPreview();
    }, { threshold: 0 });
    s.observer.observe(canvas);
  }
  document.addEventListener('visibilitychange', s.onVisibility);
  motion?.addEventListener('change', s.onMotion);
  try { draw(s); } catch (error) {
    fail(s, error);
    return false;
  }
  wake(s);
  return true;
}

export function mountBomPreview(host: ParentNode | null | undefined, occurrenceIds: readonly string[], shown?: () => boolean): void {
  const canvas = host?.querySelector('canvas.bomdrawer-canvas');
  if (canvas instanceof HTMLCanvasElement && !openBomPreview(canvas, occurrenceIds, shown) && canvas.parentElement) canvas.parentElement.hidden = true;
}

export function closeBomPreview(): void {
  const s = slot;
  if (!s) return;
  slot = null;
  if (s.raf) cancelAnimationFrame(s.raf);
  s.raf = 0;
  s.observer?.disconnect();
  document.removeEventListener('visibilitychange', s.onVisibility);
  s.motion?.removeEventListener('change', s.onMotion);
  s.holder.removeFromParent();
  disposeOwned(s.materials, s.geometries, s.instanced);
  s.target?.dispose();
}

export function catalogueToPaint(painted: CatalogueSnapshot | null, arrived: CatalogueSnapshot | null): CatalogueSnapshot | null {
  return !arrived || (painted && JSON.stringify(painted) === JSON.stringify(arrived)) ? null : arrived;
}

function partQuantityText(found: BomRowFound): string {
  const row = found.row;
  if (row.unit) return String(row.quantity ?? '') + ' ' + row.unit + ' in this build';
  const total = found.total || Number(row.quantity) || 0;
  const perKit = found.kitName && row.perKit && String(row.perKit) !== String(total) ? ' · ' + row.perKit + ' in the kit' : '';
  return total ? total + ' in this build' + perKit : '';
}

export function openPartDialog(request: { item: string; category: string; name: string; step?: string }): boolean {
  let found: BomRowFound | null = null;
  try {
    found = bomRowForItem(configuredBom(), request.item, request.category);
  } catch (error) {
    console.warn('[part dialog]', error);
  }
  if (!found) return false;
  const row: BomItem = found.row, name = request.name || itemDisplayName(found.category, String(row.name || ''), bomRowNames(row));
  const units = safeBomPreviews('[part dialog]').unitFor(row);
  const links = bomDetailLinks(bomItemLinks(row));
  const origin = categoryDisplayName(found.category);
  const { notes: rowNote, offer, order } = bomRowDetails(row);
  const { section = found.category, kitId } = found, key = bomRowKey(section, row, kitId, ownerProjectId()), flag = linkFlag(key, row, name, section, kitId);
  const own = flagHTML({ surface: 'assemble_part', spot: 'part:' + JSON.stringify([request.step || '', request.item, request.category, name]), label: name, everyBuild: true, about: { ...rowSubject(key, row, name, section, kitId).about, stepId: request.step || '' } }, { room: '.flagline', worded: true });
  const sh = dialogShell(dialogFrameHTML({ title: name, subtitle: partQuantityText(found), bodyHTML: '<div class="bomdrawer-in partdlg-in"></div>' + (own && '<div class="flagline">' + own + '</div>') }), 'partdlg');
  const host = sh.q('.partdlg-in');
  let open = true, painted = partCatalogue;
  const shown = (): boolean => open && sh.back.isConnected;
  sh.onClose(() => {
    open = false;
    closeBomPreview();
  });
  const paint = (snapshot: CatalogueSnapshot | null, first: boolean): void => {
    if (!host) return;
    const html = bomDetailHtml({ name, detail: bomDetail(catalogueRecordFor(snapshot, ownerProjectId(), row), name), preview: units.length > 0, inKit: !!found.kitName, origin, kitName: found.kitName, links, rowNote, offers: bomDetailLinks(offer), order, flag });
    if (first) {
      host.innerHTML = html;
      return;
    }
    const template = Object.assign(document.createElement('div'), { innerHTML: html });
    const keep = host.querySelector('.bomdrawer-id')?.querySelector('.bomdrawer-preview');
    template.querySelector('.bomdrawer-id')?.querySelector('.bomdrawer-preview')?.replaceWith(...(keep ? [keep] : []));
    host.replaceChildren(...template.childNodes);
  };
  paint(partCatalogue, true);
  sh.show();
  mountBomPreview(host, units, shown);
  void loadCatalogue().then(snapshot => {
    if (snapshot) partCatalogue = snapshot;
    const next = catalogueToPaint(painted, snapshot);
    if (next && shown()) {
      painted = next;
      paint(next, false);
    }
  }).catch(() => {});
  return true;
}
