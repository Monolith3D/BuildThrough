import { bundleLacksData, fetchData, runtimeResourceURL } from './data-transport.js';
import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE, setSequence } from './state-sequence.js';
import { currentAssemblySource } from './assembly-source.js';
import { SURFACES_STATE } from './state-surfaces.js';
import { EXTRUSION_BODY_FINISH, meshDataToBufferGeometry } from './generated-members.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { at } from './checked.js';
import { reapplyLookMaterials } from './appearance.js';
import { FRAME_FINISH_GANTRY_ROLES, frameInputFromConfig, gantryIncludeField } from './frame-config.js';
import { sizingDocument } from './configure-sizing.js';
import { extrusionMesh, frameProfileFiles, frameRailProfileFiles, gasketMesh, gasketStripMesh, isSectionProfile, panelMesh, profileFilePath, railMesh, type MeshData, type SectionProfile } from './frame-geometry.js';
import { HARDWARE_APPEARANCE, HARDWARE_PARTS, type HardwareInstance, type HardwarePart } from './frame-hardware.js';
import { printerGantrySelection, printerRearShiftMm } from './printer-config.js';
import { placementsBox, type FramePlacement, type PlacementBox } from './frame-placement.js';
import { FRAME_GROUP_INCLUDE, FRAME_KEY_PREFIX, FRAME_LAYER, carriesOwnGantry, frameBuild, frameGenerated, hardwareGroup, instanceName, placementGroup } from './frame-build.js';
import { invalidate } from './instance.js';
import { collectMaterials } from './materials.js';
import { refreshTransparentEdges } from './transparent-material.js';
import { registerFrameScene } from './boot.js';
import { DEFAULT_EXTRUSION_FINISH, FRAME_CATALOG_FILE, hardwareLabel, isFrameCatalog, resolveHardwarePart, setFrameCatalog, type ExtrusionFinish } from './frame-model.js';
import type { BuilderRegistryEntry } from './state.js';

const FRAME_HARDWARE_KEY_PREFIX = FRAME_KEY_PREFIX + 'hardware|';
const FRAME_HARDWARE_FILE = 'hardware.glb';
export const FRAME_CLEAR_ANODIZED_APPEARANCE = 'Aluminum - Clear Anodized';
export const FRAME_GASKET_APPEARANCE = 'Gasket (2mm)';
const FRAME_RAIL_APPEARANCE = 'Steel - Satin';
const SECTION_GROUPS: Readonly<Record<string, number>> = Object.freeze({ body: 0, cutEnd: 1 });

export { frameProfileDir, frameProfileFiles, frameRailProfileFiles, profileFilePath } from './frame-geometry.js';
export {
  FRAME_BRACKETS_BY_CODE, FRAME_COVERAGE_BY_CODE, FRAME_DOOR_BY_CODE, FRAME_FAMILY_BY_CODE, FRAME_GASKET_BY_CODE,
  FRAME_PANEL_BY_CODE, FRAME_SPACING_BY_CODE, FRAME_TIER_BY_PROFILE, frameDoorFromCodes, frameInputFromConfig, frameTierFromProfiles
} from './frame-config.js';

export const frameInstanceKey = (item: Pick<FramePlacement, 'kind' | 'role' | 'pos'>) => FRAME_KEY_PREFIX + item.kind + '|' + item.role + '|' + item.pos;

export function frameGeometryKey(item: Pick<FramePlacement, 'profile' | 'panel' | 'rail' | 'lengthMm'>) {
  if (item.profile) return 'section|' + item.profile + '|' + item.lengthMm;
  if (item.panel) return 'plate|' + item.panel.key;
  if (item.rail) return item.rail.key;
  throw new RangeError('frame-scene: a placement is neither an extrusion, a plate nor a rail');
}

export function frameCellMatrix(matrix: readonly number[]): number[] {
  if (!Array.isArray(matrix) || matrix.length !== 16) throw new RangeError('frame-scene: a placement matrix is 16 numbers');
  return (matrix as readonly number[]).slice();
}

const sections = new Map<string, SectionProfile>();
export function setFrameSections(loaded: Partial<Record<string, SectionProfile>>) {
  for (const [id, section] of Object.entries(loaded)) if (section) sections.set(id, section);
}
export const frameSection = (id: string): SectionProfile | undefined => sections.get(id);

let catalogBase: string | null = null;
export async function loadFrameCatalog(): Promise<void> {
  const base = String(PROJECT_STATE.DS?.base || '').replace(/\/?$/, '/');
  if (!base || base === '/') {
    setFrameCatalog(null);
    catalogBase = null;
    return;
  }
  if (catalogBase === base) return;
  const path = base + FRAME_CATALOG_FILE;
  if (bundleLacksData(path)) {
    setFrameCatalog(null);
    catalogBase = base;
    return;
  }
  try {
    const response = await fetchData(path);
    const doc = response.ok ? await response.json() : null;
    setFrameCatalog(isFrameCatalog(doc) ? doc : null);
  } catch { setFrameCatalog(null); }
  catalogBase = base;
}

let sectionsLoading: Promise<void> | null = null;
export function loadFrameSections(forContext = false): Promise<void> {
  if (!forContext && !frameGenerated()) return Promise.resolve();
  sectionsLoading ??= (async () => {
    await loadFrameCatalog();
    const files: [string, string][] = [...Object.entries(frameProfileFiles()), ...Object.entries(frameRailProfileFiles()).map(([id, f]): [string, string] => [id, f ?? id])];
    await Promise.all(files.filter(([id]) => !sections.has(id)).map(async ([id, file]) => {
      const path = profileFilePath(file), response = await fetchData(path);
      if (!response.ok) throw new Error('Frame section ' + path + ' HTTP ' + response.status);
      const profile = await response.json();
      if (!isSectionProfile(profile)) throw new Error('Frame section ' + path + ' is not a section profile');
      sections.set(id, profile);
    }));
  })().finally(() => { sectionsLoading = null; });
  return sectionsLoading;
}

interface FrameHardwareGroup { geometry: THREE.BufferGeometry; appearance: string }
interface HardwareLoader { loadAsync: (path: string) => Promise<{ scene: THREE.Object3D }> }
const hardwareParts = new Map<HardwarePart, FrameHardwareGroup[]>();

export function setFrameHardwareParts(loaded: Partial<Record<HardwarePart, FrameHardwareGroup[]>>) {
  for (const [part, groups] of Object.entries(loaded) as [HardwarePart, FrameHardwareGroup[] | undefined][]) if (groups?.length) hardwareParts.set(part, groups);
}

export async function loadFrameHardware(loader: HardwareLoader): Promise<void> {
  if (!frameGenerated() || hardwareParts.size) return;
  await loadFrameCatalog();
  const path = String(PROJECT_STATE.DS.lib || '').replace(/[^/]*$/, '') + FRAME_HARDWARE_FILE;
  try {
    const asset = await loader.loadAsync(runtimeResourceURL(path));
    const found = new Map<HardwarePart, FrameHardwareGroup[]>();
    asset.scene.traverse(node => {
      if (!('isMesh' in node) || node.isMesh !== true) return;
      const mesh = node as THREE.Mesh;
      let owner: THREE.Object3D | null = mesh, rawPart = '';
      while (owner && !rawPart) {
        rawPart = String(owner.userData?.part || '');
        owner = owner.parent;
      }
      const part = resolveHardwarePart(rawPart);
      if (!(HARDWARE_PARTS as readonly string[]).includes(part)) return;
      const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      mesh.geometry.computeBoundingBox();
      mesh.geometry.computeBoundingSphere();
      const key = part as HardwarePart, groups = found.get(key) || [];
      groups.push({ geometry: mesh.geometry, appearance: String(material?.name || HARDWARE_APPEARANCE[key]) });
      found.set(key, groups);
    });
    found.forEach((groups, part) => hardwareParts.set(part, groups));
    const missing = HARDWARE_PARTS.filter(part => !hardwareParts.has(part)).map(part => hardwareLabel(part));
    if (missing.length) console.warn('[frame] ' + path + ' carries no mesh for: ' + missing.join(', '));
  } catch (error) {
    console.warn('[frame] the fixed hardware could not be loaded, so the frame is drawn without it', error);
  }
}

type FrameFinish = 'body' | 'cutEnd' | 'sheet' | 'clear' | 'gasket' | 'steel';
function makeMat(name: string, r: number, g: number, b: number, metalness: number, roughness: number) {
  const m = new THREE.MeshStandardMaterial({ metalness, roughness });
  m.name = name;
  m.color.setRGB(r, g, b);
  return m;
}
export function frameFinish(kind: FrameFinish, extrusion: ExtrusionFinish = DEFAULT_EXTRUSION_FINISH): THREE.MeshStandardMaterial {
  if (kind === 'body' && extrusion === 'natural') return makeMat(FRAME_CLEAR_ANODIZED_APPEARANCE, 0.5652, 0.5652, 0.5652, 1, 0.7);
  if (kind === 'body') return makeMat(carriesOwnGantry() ? EXTRUSION_BODY_FINISH : 'Aluminum - Bead Blasted', 0.0127, 0.0127, 0.0127, 1, 0.6);
  if (kind === 'steel') return makeMat(FRAME_RAIL_APPEARANCE, 0.3529, 0.3529, 0.3529, 1, 0.1);
  if (kind === 'gasket') return makeMat(FRAME_GASKET_APPEARANCE, 0.4621, 0.2542, 0.1022, 0, 0.9);
  if (kind === 'clear') {
    const m = makeMat('Acrylic (Clear)', 1, 1, 1, 0, 0);
    Object.assign(m, { transparent: true, opacity: 0.05, depthWrite: false, side: THREE.DoubleSide });
    m.userData.baseOpacity = 0.05;
    return m;
  }
  return makeMat('Aluminum - Satin', 0.5776, 0.5776, 0.5776, 0.8, 0.25);
}
function hardwareFinish(appearance: string): THREE.MeshStandardMaterial {
  if (appearance === 'Aluminum - Bead Blasted') return frameFinish('body');
  return appearance === 'Steel - Satin' ? makeMat(appearance, 0.3529, 0.3529, 0.3529, 1, 0.1) : makeMat(appearance, 0.62, 0.62, 0.64, 1, 0.3);
}
function materialsFor(item: FramePlacement, extrusion: ExtrusionFinish): THREE.MeshStandardMaterial[] {
  if (item.rail) return [frameFinish('steel'), frameFinish('steel')];
  if (item.profile) return [frameFinish('body', extrusion), frameFinish('cutEnd')];
  if (item.kind === 'gasket' || item.kind === 'gasket-strip') return [frameFinish('gasket')];
  return [frameFinish(item.kind === 'door-panel' ? 'clear' : 'sheet')];
}
function joinLook() {
  try {
    collectMaterials();
    reapplyLookMaterials();
  }
  catch (error) { console.warn('[frame] generated materials could not join the look', error); }
}

const geometries = new Map<string, { geometry: THREE.BufferGeometry; seen: boolean }>();
function geometryFor(item: FramePlacement): THREE.BufferGeometry {
  const key = frameGeometryKey(item);
  let cached = geometries.get(key);
  if (!cached) {
    const requireSection = (id: string) => {
      const s = sections.get(id);
      if (!s) throw new Error('frame-scene: the ' + id + ' section is not loaded');
      return s;
    };
    let data: MeshData;
    if (item.profile) data = extrusionMesh(requireSection(item.profile), item.lengthMm);
    else if (item.rail) data = railMesh({
section: requireSection(item.rail.profile), lengthMm: item.lengthMm, holes: {
        zMm: item.rail.holes, throughDiaMm: item.rail.throughDiaMm, counterboreDiaMm: item.rail.counterboreDiaMm,
        counterboreDepthMm: item.rail.counterboreDepthMm, leadInChamferMm: item.rail.leadInChamferMm
      }
});
    else if (item.kind === 'gasket' && item.panel?.ringWidthMm) data = gasketMesh({ ...item.panel, ringWidthMm: item.panel.ringWidthMm });
    else if (item.kind === 'gasket-strip' && item.panel) data = gasketStripMesh(item.panel);
    else if (item.panel) data = panelMesh(item.panel);
    else throw new RangeError('frame-scene: a placement is neither an extrusion, a plate nor a rail');
    const groups = item.profile || item.rail ? SECTION_GROUPS : null;
    cached = { geometry: meshDataToBufferGeometry(data, data.groups.map(g => ({ start: g.start, count: g.count, materialIndex: groups ? (groups[g.material] || 0) : 0 }))), seen: true };
    geometries.set(key, cached);
  }
  cached.seen = true;
  return cached.geometry;
}
function sweepGeometries() {
  geometries.forEach((cached, key) => {
    if (cached.seen) cached.seen = false;
    else {
      cached.geometry.dispose();
      geometries.delete(key);
    }
  });
}

interface LiveInstance { mesh: THREE.Mesh; materials: THREE.MeshStandardMaterial[]; geometryKey: string }
interface LiveHardware { meshes: THREE.InstancedMesh[]; materials: THREE.MeshStandardMaterial[]; capacity: number }
interface FrameSceneSync {
  instances: number;
  created: number;
  removed: number;
  regenerated: number;
  hardware: number;
  hardwareAdded: number;
  hardwareRemoved: number;
  boxChanged: boolean;
  box: PlacementBox | null
}

const live = new Map<string, LiveInstance>(), liveHardware = new Map<string, LiveHardware>();
let liveBox: PlacementBox | null = null;
let liveInputKey = '';
let liveFinish: ExtrusionFinish = DEFAULT_EXTRUSION_FINISH;
let liveHardwareCount = 0;
const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();

function seatMesh(mesh: THREE.Mesh, item: FramePlacement) {
  _matrix.fromArray(frameCellMatrix(item.matrix)).decompose(_position, _quaternion, _scale);
  mesh.position.copy(_position);
  mesh.quaternion.copy(_quaternion);
  mesh.userData.seat = _position.clone();
  mesh.userData.baseQuat = _quaternion.clone();
}
function removeInstance(key: string, instance: LiveInstance) {
  instance.mesh.removeFromParent();
  instance.materials.forEach(m => m.dispose());
  if (MODEL_STATE.registry.get(key)?.meshes.includes(instance.mesh)) MODEL_STATE.registry.delete(key);
  live.delete(key);
}
const hardwareCapacity = (count: number) => {
  let c = 16;
  while (c < count) c *= 2;
  return c;
};
function instancedMeshes(part: HardwarePart, materials: THREE.MeshStandardMaterial[], capacity: number, cell: THREE.Object3D, vi: number, key: string) {
  return (hardwareParts.get(part) || []).map((group, index) => {
    const mesh = new THREE.InstancedMesh(group.geometry, materials[index], capacity);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { partKey: key, cellVi: vi, seat: new THREE.Vector3(), baseQuat: new THREE.Quaternion(), noFrame: true };
    cell.add(mesh);
    return mesh;
  });
}
const releaseHardwareMeshes = (meshes: THREE.InstancedMesh[]) => meshes.forEach(mesh => {
  mesh.removeFromParent();
  mesh.dispose();
});
function removeHardware(key: string, item: LiveHardware) {
  releaseHardwareMeshes(item.meshes);
  item.materials.forEach(m => m.dispose());
  const entry = MODEL_STATE.registry.get(key);
  if (entry && item.meshes.some(mesh => entry.meshes.includes(mesh))) MODEL_STATE.registry.delete(key);
  liveHardware.delete(key);
}

function syncHardware(instances: readonly HardwareInstance[], cell: THREE.Object3D, vi: number) {
  const activeGroups = new Set((currentAssemblySource()?.groups || []).map(item => item.id));
  const byPart = new Map<string, { part: HardwarePart; group: string; list: HardwareInstance[] }>();
  for (const item of instances) {
    const rawGroup = hardwareGroup(item.owner);
    const group = activeGroups.has(rawGroup) ? rawGroup : '';
    const key = FRAME_HARDWARE_KEY_PREFIX + item.part + (group ? '|' + group : '');
    const batch = byPart.get(key);
    if (batch) batch.list.push(item); else byPart.set(key, { part: item.part, group, list: [item] });
  }
  let drawn = 0;
  let minted = false;
  let added = 0;
  let dropped = 0;
  [...liveHardware].forEach(([key, item]) => {
    if (!byPart.has(key)) {
      removeHardware(key, item);
      dropped++;
    }
  });
  byPart.forEach(({ part, group, list }, key) => {
    const groups = hardwareParts.get(part);
    let item = liveHardware.get(key);
    if (!groups) {
      if (item) {
        removeHardware(key, item);
        dropped++;
      }
      return;
    }
    if (!item) {
      if (MODEL_STATE.registry.has(key)) throw new Error('frame-scene: ' + key + ' collides with an existing registry key');
      const materials = groups.map(g => hardwareFinish(g.appearance));
      const capacity = hardwareCapacity(list.length);
      item = { meshes: instancedMeshes(part, materials, capacity, cell, vi, key), materials, capacity };
      liveHardware.set(key, item);
      const label = hardwareLabel(part);
      MODEL_STATE.registry.set(key, { meshes: item.meshes, members: new Set([vi]), vi, name: label, comp: label, generatedGroup: group });
      minted = true;
      added++;
    } else if (list.length > item.capacity) {
      const visible = item.meshes.length ? at(item.meshes, 0).visible : true;
      releaseHardwareMeshes(item.meshes);
      item.capacity = hardwareCapacity(list.length);
      item.meshes = instancedMeshes(part, item.materials, item.capacity, cell, vi, key);
      item.meshes.forEach(mesh => { mesh.visible = visible; });
      const entry = MODEL_STATE.registry.get(key);
      if (entry) entry.meshes = item.meshes;
    }
    item.meshes.forEach(mesh => {
      list.forEach((instance, index) => {
        _matrix.fromArray(frameCellMatrix(instance.matrix));
        mesh.setMatrixAt(index, _matrix);
      });
      mesh.count = list.length;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingBox = null;
      mesh.boundingSphere = null;
    });
    drawn += list.length;
  });
  return { drawn, minted, added, dropped };
}

export function disposeFrameScene() {
  [...live.entries()].forEach(([key, instance]) => removeInstance(key, instance));
  [...liveHardware.entries()].forEach(([part, item]) => removeHardware(part, item));
  sweepGeometries();
  liveBox = null;
  liveInputKey = '';
  liveHardwareCount = 0;
}

const boxKey = (box: PlacementBox | null) => box ? box.min.join(',') + '|' + box.max.join(',') : '';
export const frameSceneBox = (): PlacementBox | null => liveBox;
export const frameSceneBoxKey = () => boxKey(liveBox);

export function syncFrameLayer(camera: THREE.Camera | null | undefined) {
  if (!camera || !carriesOwnGantry()) return;
  if (SURFACES_STATE.configOn) camera.layers.enable(FRAME_LAYER); else camera.layers.disable(FRAME_LAYER);
}
export function showFrameLayer(camera: THREE.Camera): () => void {
  const mask = camera.layers.mask;
  if (carriesOwnGantry()) camera.layers.enable(FRAME_LAYER);
  return () => { camera.layers.mask = mask; };
}

const blackBodies = new WeakMap<THREE.Mesh, THREE.Material>();
function finishGantryMembers(finish: ExtrusionFinish): boolean {
  const doc = sizingDocument();
  let changed = false;
  if (doc && carriesOwnGantry()) MODEL_STATE.registry.forEach(entry => {
    if (!FRAME_FINISH_GANTRY_ROLES.includes(String(doc.parts[String(entry.occId || '')]?.member?.role))) return;
    entry.meshes.forEach(mesh => {
      const black = blackBodies.get(mesh);
      if (finish === 'natural' && !black && !Array.isArray(mesh.material) && mesh.material.name === EXTRUSION_BODY_FINISH) {
        blackBodies.set(mesh, mesh.material);
        mesh.material = frameFinish('body', 'natural');
        changed = true;
      } else if (finish !== 'natural' && black) {
        (mesh.material as THREE.Material).dispose();
        mesh.material = black;
        blackBodies.delete(mesh);
        changed = true;
      }
    });
  });
  return changed;
}

export function syncFrameScene(): FrameSceneSync | null {
  if (!frameGenerated()) {
    if (live.size) disposeFrameScene();
    return null;
  }
  const vi = 0, cell = MODEL_STATE.cells?.[vi]?.group;
  if (!cell || !MODEL_STATE.registry) return null;
  const cfg = CONFIGURATION_STATE.treeCfg || {};
  const input = frameInputFromConfig(MATRIX_STATE.MAT, cfg, CONFIGURATION_STATE.cfgSize);
  if (finishGantryMembers(input.finish ?? DEFAULT_EXTRUSION_FINISH)) joinLook();
  const printer = !!MATRIX_STATE.MAT?.axes?.some(axis => axis.id === 'protrusion');
  const rearShift = printer ? printerRearShiftMm(printerGantrySelection(cfg, MATRIX_STATE.MAT)) : 0;
  const groupKey = (currentAssemblySource()?.groups || []).map(group => group.id).sort().join(',');
  const included = Object.values(FRAME_GROUP_INCLUDE).map(field => cfg[field] !== 'N');
  const inputKey = [input.family, input.tier, input.door, input.brackets, input.panelThickness, input.gasket, input.spacing, input.coverage, input.topPanel !== false, input.finish, input.build_x, input.build_y, input.build_z, input.top_hat_extra, hardwareParts.size, printer, rearShift, groupKey, cfg[gantryIncludeField(MATRIX_STATE.MAT)], JSON.stringify(included)].join('|');
  const intact = live.size > 0 && [...live.entries()].every(([key, inst]) => inst.mesh.parent === cell && MODEL_STATE.registry.get(key)?.meshes[0] === inst.mesh)
    && [...liveHardware.entries()].every(([key, item]) => item.meshes.every(mesh => mesh.parent === cell) && MODEL_STATE.registry.get(key)?.meshes === item.meshes);
  if (inputKey === liveInputKey && intact) return { instances: live.size, created: 0, removed: 0, regenerated: 0, hardware: liveHardwareCount, hardwareAdded: 0, hardwareRemoved: 0, boxChanged: false, box: liveBox };
  if ((live.size || liveHardware.size) && !intact) disposeFrameScene();
  else if (input.finish !== liveFinish) [...live.entries()].forEach(([key, instance]) => removeInstance(key, instance));
  liveFinish = input.finish ?? DEFAULT_EXTRUSION_FINISH;

  let placements: FramePlacement[];
  let partNames: Map<string, string>;
  let hardware: HardwareInstance[];
  try {
    ({ placements, hardware, partNames } = frameBuild(MATRIX_STATE.MAT, cfg, CONFIGURATION_STATE.cfgSize, { ownGantry: carriesOwnGantry(), hardware: hardwareParts.size > 0 }));
  }
  catch (error) {
    console.warn('[frame] configuration could not be generated', error);
    return null;
  }
  const missingSections = [...new Set(placements.flatMap(item => item.profile ? [item.profile] : item.rail ? [item.rail.profile] : []))].filter(id => !sections.has(id));
  if (missingSections.length) {
    console.warn('[frame] no section profile loaded for: ' + missingSections.join(', '));
    return null;
  }

  const result: FrameSceneSync = { instances: 0, created: 0, removed: 0, regenerated: 0, hardware: 0, hardwareAdded: 0, hardwareRemoved: 0, boxChanged: false, box: null };
  const wanted = new Set<string>();
  let minted = false;
  for (const item of placements) {
    const key = frameInstanceKey(item);
    const geometryKey = frameGeometryKey(item);
    const geometry = geometryFor(item);
    const name = instanceName(item, partNames);
    wanted.add(key);
    let instance = live.get(key);
    if (!instance) {
      if (MODEL_STATE.registry.has(key)) throw new Error('frame-scene: ' + key + ' collides with an existing registry key');
      const materials = materialsFor(item, liveFinish);
      const mesh = new THREE.Mesh(geometry, materials.length === 1 ? materials[0] : materials);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.partKey = key;
      mesh.userData.cellVi = vi;
      cell.add(mesh);
      instance = { mesh, materials, geometryKey };
      live.set(key, instance);
      const entry: BuilderRegistryEntry = { meshes: [mesh], members: new Set([vi]), vi, name, comp: name, generatedGroup: placementGroup(item) };
      MODEL_STATE.registry.set(key, entry);
      minted = true;
      result.created++;
    } else {
      if (instance.geometryKey !== geometryKey) {
        instance.mesh.geometry = geometry;
        refreshTransparentEdges(instance.mesh);
        instance.geometryKey = geometryKey;
        result.regenerated++;
      }
      const entry = MODEL_STATE.registry.get(key);
      if (entry) {
        entry.name = name;
        entry.comp = name;
      }
    }
    seatMesh(instance.mesh, item);
  }
  [...live.entries()].forEach(([key, instance]) => {
    if (!wanted.has(key)) {
      removeInstance(key, instance);
      result.removed++;
    }
  });
  sweepGeometries();
  const fixed = syncHardware(hardware, cell, vi);
  result.hardware = liveHardwareCount = fixed.drawn;
  result.hardwareAdded = fixed.added;
  result.hardwareRemoved = fixed.dropped;
  if (minted || fixed.minted) joinLook();

  const box = placementsBox(placements);
  result.boxChanged = boxKey(box) !== boxKey(liveBox);
  liveBox = box;
  liveInputKey = inputKey;
  result.instances = live.size;
  result.box = box;
  if (result.created || result.removed || fixed.added || fixed.dropped) setSequence('seqRev', (SEQUENCE_STATE.seqRev || 0) + 1);
  invalidate();
  if (carriesOwnGantry()) {
    const put = (mesh: THREE.Object3D) => mesh.traverse(node => node.layers.set(FRAME_LAYER));
    live.forEach(instance => put(instance.mesh));
    liveHardware.forEach(item => item.meshes.forEach(put));
  }
  return result;
}
registerFrameScene({ syncFrameScene, syncFrameLayer, frameSceneBoxKey, disposeFrameScene });
