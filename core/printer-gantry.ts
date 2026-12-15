import { fetchData, runtimeResourceURL } from './data-transport.js';
import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE, setSequence } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { DATASETS } from './datasets.js';
import { generatedMemberProjects, meshDataToBufferGeometry } from './generated-members.js';
import { isRecord } from './doc-check.js';
import { must } from './checked.js';
import { frameInputFromConfig, loadFrameCatalog } from './frame-scene.js';
import { assemblyPlacementMm, geometryRowOf, isPlacementOnlyStation, printerGantrySelection, sharedGeometryRows, zCornerMatrix } from './printer-config.js';
import { extrusionMesh, frameProfileFiles, frameRailProfileFiles, isSectionProfile, profileFilePath, railMesh, type SectionProfile } from './frame-geometry.js';
import { validBeltReference } from './configure-sizing.js';
import { activeFrameRules, railHoles } from './frame-model.js';
import { collectMaterials } from './materials.js';
import { materialSigFromName } from './material-identity.js';
import { reapplyLookMaterials } from './appearance.js';
import { registerPrinterGantry } from './boot.js';
import { createInstalledXYBelt } from './belt-driver/xy_belt_model.js';
import { createInstalledZBelt } from './belt-driver/z_belt_model.js';
import { buildPath, type BeltPath, type PathNode, type Topology } from './belt-driver/path_solver.js';

interface BeltReference { nodes: PathNode[]; topology: Topology }
interface Placement {
  name: string;
  mesh: string;
  matrix: number[];
  occId: string;
  geomId: string;
  componentId: string
}
interface ZBeltSeat { xMm: number; yMm: number }
interface Preview {
  schema: number;
  importer: string;
  stations: Record<string, Record<string, { version: number; parts: Placement[] }>>;
  belts: Record<'awd' | '2wd', BeltReference>;
  zBeltSeat?: ZBeltSeat
}
interface SmartBeltDescriptors { descriptors: Record<string, { model?: string; modelOverrides?: unknown; appearance?: { teeth?: unknown } }> }

const text = (value: unknown): value is string => typeof value === 'string';

function isPlacement(value: unknown): value is Placement {
  return isRecord(value) && text(value.name) && text(value.mesh) && text(value.occId) && text(value.geomId) && text(value.componentId)
    && Array.isArray(value.matrix) && value.matrix.every(n => typeof n === 'number');
}

function isPreview(value: unknown): value is Preview {
  if (!isRecord(value) || typeof value.schema !== 'number' || !text(value.importer) || !isRecord(value.stations) || !isRecord(value.belts)) return false;
  const stationsOk = Object.values(value.stations).every(rows => isRecord(rows) && Object.values(rows).every(row =>
    isRecord(row) && typeof row.version === 'number' && Array.isArray(row.parts) && row.parts.every(isPlacement)));
  return stationsOk && validBeltReference(value.belts.awd) && validBeltReference(value.belts['2wd']);
}

function isSmartBeltDescriptors(value: unknown): value is SmartBeltDescriptors {
  return isRecord(value) && isRecord(value.descriptors) && Object.values(value.descriptors).every(isRecord);
}

function numberRecord(value: unknown): Record<string, number> | null {
  return isRecord(value) && Object.values(value).every(n => typeof n === 'number') ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number')) : null;
}
interface Loaded {
  parts: Map<string, THREE.Mesh[]>;
  preview: Preview;
  beam: SectionProfile;
  beamLabel: string;
  rail: SectionProfile;
  railLabel: string;
  zBeltSpec: Record<string, number>;
  zBeltSeat: ZBeltSeat | null;
  zIdlerSeat: THREE.Vector3;
  xyToothMaterialId: string | undefined;
  zToothMaterialId: string | undefined
}
interface Loader { loadAsync: (path: string) => Promise<{ scene: THREE.Object3D }> }
const PREFIX = 'printer|gantry|';
const live = new Map<string, THREE.Mesh[]>();
const generatedMeshes = new WeakSet<THREE.Mesh>();
let loaded: Loaded | null = null;
let lastKey = '';
let lastCell: THREE.Object3D | null = null;

const isPrinter = () => PROJECT_STATE.DS?.generated === 'frame' && !PROJECT_STATE.DS?.printer?.source;

export function gantrySeat(station: string, x: number, y: number): [number, number, number] {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 150 || x > 600 || y < 150 || y > 600) throw new RangeError('Printer build dimensions must be 150–600 mm');
  const dx = (x - 250) / 2, dy = (y - 250) / 2;
  switch (station) {
    case 'front_right': return [dx, -dy, 0];
    case 'front_left': return [-dx, -dy, 0];
    case 'rear_right': return [dx, dy, 0];
    case 'rear_left': return [-dx, dy, 0];
    case 'xy_right': return [dx, 0, 0];
    case 'xy_left':
    case 'x_endstop': return [-dx, 0, 0];
    case 'y_endstop':
    case 'rear_brace': return [0, dy, 0];
    case 'x_carriage': return [0, 0, 0];
    default: throw new Error('Unknown gantry station ' + station);
  }
}

type Row16 = [number, number, number, number, number, number, number, number, number, number, number, number, number, number, number, number];
export function printerXBeam(x: number): { lengthMm: number; matrix: Row16 } {
  const lengthMm = x + 80;
  return { lengthMm, matrix: [0, 0, 1, -lengthMm / 2, 1, 0, 0, 23.5, 0, 1, 0, 0, 0, 0, 0, 1] };
}
export function printerXRail(x: number): { lengthMm: number; matrix: Row16; holesMm: number[] } {
  const lengthMm = x + 50;
  return { lengthMm, matrix: [0, 0, 1, -lengthMm / 2, 0, -1, 0, 9.5, 1, 0, 0, 0, 0, 0, 0, 1], holesMm: railHoles(lengthMm, 25) };
}
export function printerXRailHoleSeats(x: number): number[] {
  const rail = printerXRail(x);
  return rail.holesMm.map(hole => hole - rail.lengthMm / 2);
}

export function printerBeltPath(reference: BeltReference, x: number, y: number, frontFit = 0, rearFit = 0): BeltPath {
  gantrySeat('x_carriage', x, y);
  const nodes = reference.nodes.map((node): PathNode => {
    const [nx, ny] = node.center_mm;
    const clamp = node.id.includes('clamp');
    return {
...node, center_mm: [nx + (clamp ? 0 : Math.sign(nx) * (x - 250) / 2),
      ny + (node.id.includes('front') ? -(y - 250) / 2 + frontFit : node.id.includes('rear') ? (y - 250) / 2 - rearFit : 0)]
};
  });
  return buildPath(nodes, reference.topology);
}

async function json<T>(path: string, valid: (value: unknown) => value is T): Promise<T> {
  const response = await fetchData(path);
  if (!response.ok) throw new Error('Printer gantry ' + path + ' HTTP ' + response.status);
  const value = await response.json();
  if (!valid(value)) throw new Error('Printer gantry ' + path + ' has an invalid shape');
  return value;
}

export async function loadPrinterGantry(loader: Loader): Promise<void> {
  try { await readPrinterGantry(loader); }
  catch (error) {
    console.error('Printer model loading failed', error);
    throw new Error('The printer model could not load. Please reload the page.');
  }
}

async function readPrinterGantry(loader: Loader): Promise<void> {
  if (!isPrinter() || loaded) return;
  const base = PROJECT_STATE.DS.base;
  const gantryProject = generatedMemberProjects().find(id => !!DATASETS[id]) || generatedMemberProjects()[0] || '';
  const smartObjects = PROJECT_STATE.DS.smartObjects || (DATASETS[gantryProject] || Object.values(DATASETS).find(row => row.project === gantryProject))?.smartObjects;
  if (!smartObjects) throw new Error('Missing smart-objects document');
  await loadFrameCatalog();
  const beamLabel = frameProfileFiles()['2020'], railLabel = activeFrameRules().rail.gantryRail.profile;
  const railFile = frameRailProfileFiles()[railLabel] ?? railLabel;
  const [asset, preview, beam, rail, smartBelts] = await Promise.all([
    loader.loadAsync(runtimeResourceURL(base + 'gantry-preview.glb')), json(base + 'gantry-preview.json', isPreview),
    json(profileFilePath(beamLabel), isSectionProfile), json(profileFilePath(railFile), isSectionProfile),
    json(smartObjects, isSmartBeltDescriptors)]);
  if (preview.schema !== 2) throw new Error('The printer model could not load. Please reload the page.');
  const parts = new Map<string, THREE.Mesh[]>();
  asset.scene.updateMatrixWorld(true);
  asset.scene.traverse(child => {
    if (!(child instanceof THREE.Mesh)) return;
    const node = child as THREE.Mesh;
    let owner: THREE.Object3D | null = node;
    while (owner && !owner.userData.meshId) owner = owner.parent;
    if (!owner) throw new Error('Printer gantry mesh has no identity');
    const materialId = (node.userData as Record<string, unknown>).materialId;
    if (typeof materialId === 'string') {
      node.material = Array.isArray(node.material) ? node.material.map(m => m.clone()) : node.material.clone();
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) material.userData.materialId = materialId;
    }
    node.geometry = node.geometry.clone().applyMatrix4(node.matrixWorld);
    const key = owner.userData.meshId as string, list = parts.get(key) || [];
    list.push(node);
    parts.set(key, list);
  });
  if (parts.size === 0) throw new Error('Printer gantry asset is empty');
  for (const rows of Object.values(preview.stations)) for (const row of Object.values(rows)) for (const part of row.parts) {
    if (!parts.has(part.mesh) || part.matrix.length !== 16 || !part.matrix.every(Number.isFinite)) throw new Error('The printer model could not load. Please reload the page.');
  }
  const zBeltSpec = numberRecord(Object.values(smartBelts.descriptors).find(entry => entry.model === 'z-belt' && numberRecord(entry.modelOverrides))?.modelOverrides);
  if (!zBeltSpec || !Number.isFinite(zBeltSpec.lowerY) || !Number.isFinite(zBeltSpec.upperY)) throw new Error('Missing Z belt installation dimensions');
  const rawSeat = preview.zBeltSeat;
  const zBeltSeat = rawSeat && Number.isFinite(rawSeat.xMm) && Number.isFinite(rawSeat.yMm) ? rawSeat
    : Number.isFinite(zBeltSpec.seatX) && Number.isFinite(zBeltSpec.seatY) ? { xMm: must(zBeltSpec.seatX, 'zBeltSpec.seatX'), yMm: must(zBeltSpec.seatY, 'zBeltSpec.seatY') } : null;
  const spacerBounds = new THREE.Box3();
  const spacers = preview.stations.z_idler_spacer?.Shared?.parts;
  if (spacers?.length !== 1) throw new Error('Missing Z idler spacer source');
  for (const part of spacers) for (const mesh of must(parts.get(part.mesh), 'spacer mesh ' + part.mesh)) {
    mesh.geometry.computeBoundingBox();
    spacerBounds.union(must(mesh.geometry.boundingBox, 'spacer bounding box').clone().applyMatrix4(new THREE.Matrix4().fromArray(part.matrix).transpose()));
  }
  const zIdlerSeat = new THREE.Vector3(spacerBounds.max.x, spacerBounds.max.y - 5, (spacerBounds.min.z + spacerBounds.max.z) / 2);
  const toothMaterialId = (model: string): string | undefined => {
    const teeth = Object.values(smartBelts.descriptors).find(entry => entry.model === model && isRecord(entry.appearance) && text(entry.appearance.teeth))?.appearance?.teeth;
    return text(teeth) ? materialSigFromName(teeth) || undefined : undefined;
  };
  loaded = { parts, preview, beam, beamLabel, rail, railLabel, zBeltSpec, zBeltSeat, zIdlerSeat, xyToothMaterialId: toothMaterialId('xy-belt'), zToothMaterialId: toothMaterialId('z-belt') };
}

function printerZBeltMatrix(corner: string, x: number, y: number, fit: number, seat: ZBeltSeat): THREE.Matrix4 {
  const [dx, dy] = gantrySeat(corner, x, y);
  const sx = corner.endsWith('right') ? 1 : -1, sy = corner.startsWith('front') ? -1 : 1;
  return new THREE.Matrix4().set(-sx, 0, 0, sx * seat.xMm + dx, 0, 0, sx, sy * (seat.yMm - fit) + dy, 0, 1, 0, 0, 0, 0, 0, 1);
}

export function printerBeltMesh(path: BeltPath, upper: boolean, width = 9, drive: 'awd' | '2wd' = 'awd', toothMaterialId?: string): THREE.Mesh {
  const mesh = createInstalledXYBelt(path, width, toothMaterialId);
  if (upper !== (drive === 'awd')) mesh.rotation.y = Math.PI;
  mesh.position.z = (upper ? 1 : -1) * (2 + width / 2);
  return mesh;
}

function finish(name: string, color: number, metalness: number): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ color, metalness, roughness: 0.4 });
  material.name = name;
  return material;
}

function disposePrinterGantry(): void {
  live.forEach((meshes, key) => {
    meshes.forEach(mesh => {
      mesh.removeFromParent();
      if (generatedMeshes.has(mesh)) mesh.traverse(node => {
        if (node instanceof THREE.Mesh) {
          const meshNode = node as THREE.Mesh;
          meshNode.geometry.dispose();
          for (const material of Array.isArray(meshNode.material) ? meshNode.material : [meshNode.material]) material.dispose();
          if (node instanceof THREE.InstancedMesh) node.dispose();
        }
      });
      else for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
    });
    if (MODEL_STATE.registry?.get(key)?.meshes === meshes) MODEL_STATE.registry.delete(key);
  });
  live.clear();
  lastKey = '';
  lastCell = null;
}

export function syncPrinterGantry(): boolean {
  if (!isPrinter()) {
    const changed = live.size > 0;
    disposePrinterGantry();
    return changed;
  }
  const cell = MODEL_STATE.cells?.[0]?.group;
  if (!loaded || !cell || !MODEL_STATE.registry) return false;
  const assets = loaded;
  const input = frameInputFromConfig(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize);
  const selection = printerGantrySelection(CONFIGURATION_STATE.treeCfg || {});
  const key = JSON.stringify([input.build_x, input.build_y, input.build_z, input.family, selection]);
  if (key === lastKey && cell === lastCell && [...live.entries()].every(([id, meshes]) => MODEL_STATE.registry.get(id)?.meshes === meshes && meshes.every(m => m.parent === cell))) return false;
  disposePrinterGantry();
  const add = (id: string, name: string, mesh: THREE.Mesh, seat: [number, number, number], generated = false, part?: Placement, group = 'printer-gantry'): void => {
    const partKey = PREFIX + id;
    mesh.position.add(new THREE.Vector3(...seat));
    mesh.userData.partKey = partKey;
    mesh.userData.cellVi = 0;
    mesh.userData.seat = mesh.position.clone();
    mesh.userData.baseQuat = mesh.quaternion.clone();
    if (generated) generatedMeshes.add(mesh);
    mesh.traverse(node => {
      node.userData.partKey = partKey;
      node.userData.cellVi = 0;
      if (node instanceof THREE.Mesh) {
        node.castShadow = true;
        node.receiveShadow = true;
      }
    });
    cell.add(mesh);
    let meshes = live.get(partKey);
    if (!meshes) {
      meshes = [];
      live.set(partKey, meshes);
      MODEL_STATE.registry.set(partKey, {
meshes, members: new Set([0]), vi: 0, name, comp: name, generatedGroup: group,
        ...(part ? { occId: part.occId, geomId: part.geomId, componentId: part.componentId } : {})
});
    }
    meshes.push(mesh);
  };
  for (const choice of [...selection.choices, { station: 'x_rail_hardware', row: 'Shared', corner: undefined }]) {
    const rows = loaded.preview.stations[choice.station] || {};
    const offered = Object.keys(rows);
    const placementOnly = isPlacementOnlyStation(choice.station);
    const sourceRow = !placementOnly || sharedGeometryRows(choice.station).some(name => offered.includes(name)) ? geometryRowOf(choice, offered) : '';
    const row = Object.hasOwn(rows, sourceRow) ? rows[sourceRow] : undefined;
    if (!row) throw new Error('This printer configuration could not load. Please choose another configuration.');
    const seats = choice.station === 'x_rail_hardware' ? printerXRailHoleSeats(input.build_x).map(x => [x, 0, 0] as [number, number, number]) :
      [choice.corner ? [0, 0, 0] as [number, number, number] : placementOnly ? assemblyPlacementMm(choice.station, selection, input.build_x, input.build_y) :
        gantrySeat(choice.station, input.build_x, input.build_y)];
    row.parts.forEach((part, partIndex) => seats.forEach((seat, i) => {
      const transform = new THREE.Matrix4().fromArray(part.matrix).transpose();
      if (choice.corner) transform.premultiply(new THREE.Matrix4().fromArray(zCornerMatrix(choice.corner, input.build_x, input.build_y)).transpose());
      for (const source of must(assets.parts.get(part.mesh), 'station mesh ' + part.mesh)) {
        const mesh = source.clone(false);
        transform.decompose(mesh.position, mesh.quaternion, mesh.scale);
        mesh.material = Array.isArray(source.material) ? source.material.map(m => m.clone()) : source.material.clone();
        Object.assign(mesh.userData, { sourceRow, placementRow: choice.row, station: choice.station });
        add([choice.station, choice.corner || '', part.occId || partIndex, i].join('-'), part.name, mesh, seat, false, part, choice.station === 'rear_brace' ? 'printer-frame' : 'printer-gantry');
      }
    }));
  }
  const xBeam = printerXBeam(input.build_x), xRail = printerXRail(input.build_x);
  const beamLength = xBeam.lengthMm, railLength = xRail.lengthMm;
  const beam = meshDataToBufferGeometry(extrusionMesh(loaded.beam, beamLength), null, new THREE.Matrix4().set(...xBeam.matrix));
  add('x-beam', loaded.beamLabel + ' × ' + beamLength + ' mm', new THREE.Mesh(beam, finish('Aluminum - Bead Blasted', 0x242424, 1)), [0, 0, 0], true);
  const holes = xRail.holesMm;
  const railSection = activeFrameRules().rail.sections[loaded.railLabel];
  const rail = meshDataToBufferGeometry(railMesh({ section: loaded.rail, lengthMm: railLength, holes: { zMm: holes, throughDiaMm: railSection?.hole_dia ?? 3.5, counterboreDiaMm: railSection?.counterbore_dia ?? 6, counterboreDepthMm: railSection?.counterbore_depth ?? 4.5, leadInChamferMm: 0 } }), null, new THREE.Matrix4().set(...xRail.matrix));
  add('x-rail', loaded.railLabel + ' rail × ' + railLength + ' mm', new THREE.Mesh(rail, finish('Steel - Satin', 0xaaaaaa, 1)), [0, 0, 0], true);
  const path = printerBeltPath(loaded.preview.belts[selection.drive], input.build_x, input.build_y, selection.frontFit, selection.rearFit);
  for (const upper of [false, true]) add('belt-' + (upper ? 'upper' : 'lower'), `GT2 ${selection.width} mm belt`,
    printerBeltMesh(path, upper, selection.width, selection.drive, loaded.xyToothMaterialId), [0, 0, 0], true);
  if (input.family === 'FL') for (const corner of ['front_right', 'front_left', 'rear_left', 'rear_right']) {
    const fit = corner.startsWith('front') ? selection.frontFit : selection.rearFit;
    if (loaded.zBeltSeat) {
      const belt = createInstalledZBelt(loaded.zBeltSpec, input.build_z - 250, loaded.zToothMaterialId);
      belt.applyMatrix4(printerZBeltMatrix(corner, input.build_x, input.build_y, fit, loaded.zBeltSeat));
      Object.assign(belt.userData, { station: 'z_belt' });
      add('z-belt-' + corner, 'GT2 9 mm Z belt', belt, [0, 0, 0], true, undefined, 'printer-frame');
    }
    if (fit > 0) {
      const sx = corner.endsWith('right') ? 1 : -1;
      const sy = corner.startsWith('front') ? -1 : 1;
      const sz = sx * sy;
      const seat = loaded.zIdlerSeat;
      const placement = new THREE.Matrix4().set(sx, 0, 0, sx * ((input.build_x + 120) / 2 - seat.x),
        0, sy, 0, sy * ((input.build_y + 120) / 2 - seat.y), 0, 0, sz, input.build_z + 70 - sz * seat.z, 0, 0, 0, 1);
      for (const part of must(loaded.preview.stations.z_idler_spacer?.Shared, 'Z idler spacer source').parts) for (const source of must(loaded.parts.get(part.mesh), 'spacer mesh ' + part.mesh)) {
        const mesh = source.clone(false);
        const transform = placement.clone().multiply(new THREE.Matrix4().fromArray(part.matrix).transpose());
        transform.decompose(mesh.position, mesh.quaternion, mesh.scale);
        mesh.material = Array.isArray(source.material) ? source.material.map(m => m.clone()) : source.material.clone();
        Object.assign(mesh.userData, { station: 'z_idler_spacer', corner });
        add('z-idler-spacer-' + corner, part.name, mesh, [0, 0, 0], false, part, 'printer-frame');
      }
    }
  }
  lastKey = key;
  lastCell = cell;
  setSequence('seqRev', (SEQUENCE_STATE.seqRev || 0) + 1);
  collectMaterials();
  reapplyLookMaterials();
  return true;
}
registerPrinterGantry({ syncPrinterGantry });
