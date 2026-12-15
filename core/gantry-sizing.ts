import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import type { BuildMatrix } from './build-lanes.js';
import { at, must } from './checked.js';
import { buildFrameModel, type FrameFamily, type FrameTier } from './frame-model.js';
import { combinedFrameTier } from './frame-config.js';
import { framePlacements, type FramePlacement } from './frame-placement.js';
import { frameSection } from './frame-scene.js';
import { assemblySizeDeltaMm, isPlacementOnlyStation, printerGantrySelection } from './printer-config.js';
import { gantrySeat, printerBeltMesh, printerBeltPath, printerXBeam, printerXRail, printerXRailHoleSeats } from './printer-gantry.js';
import { generatedMembersFor, memberDatumMatrix, memberDrawingSources, memberLibraryEntries, type MemberSpec } from './generated-members.js';
import { beltDescriptor } from './belt-driver/index.js';
import type { BuilderRegistryEntry } from './state.js';
import { setExactBeltLength } from './bom.js';
import { gantryBeltAnswer, registerSizingEngine, sizingBaselineMm, type DatumBounds, type GantryBeltLengths, type GantrySize, type SizingDocument, type SizingMember, type SizingRule } from './configure-sizing.js';
import { sourceProjectOf } from './datasets.js';

export const BELT_END_ALLOWANCE_MM = 70;

export const sizingRuleFor = (doc: SizingDocument, occId: string, path: string): SizingRule | null =>
  doc.parts[occId] || doc.containers[at(String(path || '').split('+'), 0).replace(/:\d+$/, '')] || null;

export function stationDelta(rule: SizingRule, x: number, y: number): [number, number, number] {
  const station = rule.station || '';
  if (station === 'z_joint' || station === 'z_idler_spacer') {
    if (!rule.corner) throw new Error('A ' + station + ' part needs its corner');
    return gantrySeat(rule.corner, x, y);
  }
  return isPlacementOnlyStation(station) ? assemblySizeDeltaMm(station, x, y) : gantrySeat(station, x, y);
}

export function printerConfigFor(config: Record<string, unknown> | null | undefined): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(config || {})) if (value != null) out[key] = String(value);
  out.family = out.family ?? out.type;
  return out;
}

export function rearVariantShift(variant: string, matrix: BuildMatrix | null | undefined = MATRIX_STATE.MAT): number {
  const token = String(variant || '').split(/\s+/)[0] || '';
  const hit = matrix?.axes?.find(a => a.id === 'type' || a.id === 'family')?.values?.find(v => v.code === token || v.label === token || v.codeParts?.[0] === token)?.code;
  return 4 - printerGantrySelection({ family: hit === 'FL' || token === 'FL' ? 'FL' : 'FI', protrusion: variant === 'FT' ? 'AL' : 'NO' }, matrix).rearFit;
}

const frameModels = new Map<string, FramePlacement[]>();
function framePlacementsAt(family: FrameFamily, x: number, y: number, withFixedRear: boolean, tier: FrameTier): FramePlacement[] {
  const key = [family, x, y, withFixedRear, tier].join('|');
  let placements = frameModels.get(key);
  if (!placements) {
    const input = { build_x: x, build_y: y, build_z: sizingBaselineMm(), top_hat_extra: 0, family, tier, door: 'overlap' as const };
    const model = buildFrameModel(input);
    if (withFixedRear) model.members.push(must(buildFrameModel({ ...input, family: 'FI' }).members.find(part => part.role === 'rear'), 'fixed frame rear crossbar'));
    placements = framePlacements(model);
    if (frameModels.size > 32) frameModels.clear();
    frameModels.set(key, placements);
  }
  return placements;
}

const memberKind = (member: SizingMember) => member.role.endsWith('-rail') ? 'rail' : 'member';
function memberFramePlacement(member: SizingMember, x: number, y: number, configFamily: string, tier: FrameTier): FramePlacement | undefined {
  const rear = member.role === 'rear', kind = memberKind(member);
  const family: FrameFamily = rear ? (configFamily === 'FL' ? 'FL' : 'FI') : (member.family === 'FL' ? 'FL' : 'FI');
  return framePlacementsAt(family, x, y, rear && family === 'FL', member.role === 'gantry-y' ? tier : '2020')
    .find(entry => entry.kind === kind && entry.role === member.role && (member.pos == null || entry.pos === member.pos));
}
const memberRearShift = (member: SizingMember) => member.role === 'rear' && member.variant ? rearVariantShift(member.variant) : 0;

export function memberPlacement(member: SizingMember, x: number, y: number, configFamily: string, tier: FrameTier = '2020') {
  if (member.role === 'x-beam' || member.role === 'x-rail') {
    const part = member.role === 'x-beam' ? printerXBeam(x) : printerXRail(x);
    return { matrix: new THREE.Matrix4().set(...part.matrix), lengthMm: part.lengthMm };
  }
  const item = memberFramePlacement(member, x, y, configFamily, tier);
  if (!item) throw new Error('The Printer frame has no ' + memberKind(member) + ' ' + member.role + ' ' + (member.pos || ''));
  const matrix = new THREE.Matrix4().fromArray(item.matrix);
  matrix.elements[13] += memberRearShift(member);
  return { matrix, lengthMm: item.lengthMm, profile: item.profile };
}

const shifted = (box: DatumBounds, [dx, dy, dz]: readonly number[]): DatumBounds => ({
  min: [box.min[0] + (dx ?? 0), box.min[1] + (dy ?? 0), box.min[2] + (dz ?? 0)],
  max: [box.max[0] + (dx ?? 0), box.max[1] + (dy ?? 0), box.max[2] + (dz ?? 0)],
});

function datumBounds(doc: SizingDocument, occId: string, path: string, size: GantrySize, config: Record<string, unknown>, baseBox: () => DatumBounds | null): DatumBounds | null {
  const rule = sizingRuleFor(doc, occId, path);
  const member = rule?.member;
  if (member) {
    if (member.role === 'x-beam' || member.role === 'x-rail') {
      const box = baseBox();
      if (!box) return null;
      const part = member.role === 'x-beam' ? printerXBeam(size.x) : printerXRail(size.x);
      const cx = (box.min[0] + box.max[0]) / 2, half = part.lengthMm / 2;
      return { min: [cx - half, box.min[1], box.min[2]], max: [cx + half, box.max[1], box.max[2]] };
    }
    const printer = printerConfigFor(config);
    const item = memberFramePlacement(member, size.x, size.y, String(printer.family || 'FI'), combinedFrameTier(printer));
    if (item) return shifted({ min: [item.bbox.min[0], item.bbox.min[1], item.bbox.min[2]], max: [item.bbox.max[0], item.bbox.max[1], item.bbox.max[2]] }, [0, memberRearShift(member), 0]);
  }
  if (!rule?.station) return null;
  const box = baseBox();
  if (!box) return null;
  try { return shifted(box, stationDelta(rule, size.x, size.y)); }
  catch { return box; }
}

export function gantryBeltPathAt(doc: SizingDocument, config: Record<string, unknown> | null | undefined, x: number, y: number) {
  const selection = printerGantrySelection(printerConfigFor(config));
  const path = printerBeltPath(doc.belts[selection.drive], x, y, selection.frontFit, selection.rearFit);
  return { path, selection, perBeltMm: path.totalLength };
}

export function gantryBeltLengths(doc: SizingDocument, config: Record<string, unknown> | null | undefined, x: number, y: number): GantryBeltLengths {
  const { perBeltMm, selection } = gantryBeltPathAt(doc, config, x, y), belts = 2;
  return { drive: selection.drive, widthMm: selection.width, perBeltMm, belts, totalMm: perBeltMm * belts, purchaseM: Math.ceil((perBeltMm + BELT_END_ALLOWANCE_MM) * belts / 1000 - 1e-9) };
}
setExactBeltLength(() => {
  const belt = gantryBeltAnswer();
  return belt && !('unavailable' in belt) ? belt.purchaseM : belt;
});

interface PosedMesh {
  mesh: THREE.Mesh;
  restPosition: THREE.Vector3;
  restQuaternion: THREE.Quaternion | null;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion | null;
  hide: boolean
}
interface SizedState {
  size: GantrySize;
  posed: PosedMesh[];
  swapped: { mesh: THREE.Mesh; geometry: THREE.BufferGeometry }[];
  copies: { mesh: THREE.Mesh; template: THREE.Mesh }[];
  belts: { mesh: THREE.Mesh; source: THREE.Mesh; hidden: THREE.Mesh[] }[];
  geometries: Set<THREE.BufferGeometry>;
  errors: string[];
}

const _world = new THREE.Matrix4();
const _datumInverse = new THREE.Matrix4();
const _scale = new THREE.Vector3();

function undoSizedState(state: SizedState) {
  state.posed.forEach(item => {
    item.mesh.position.copy(item.restPosition);
    if (item.restQuaternion) item.mesh.quaternion.copy(item.restQuaternion);
  });
  state.swapped.forEach(item => { item.mesh.geometry = item.geometry; });
  state.copies.forEach(item => item.mesh.removeFromParent());
  state.belts.forEach(item => {
    item.mesh.removeFromParent();
    item.mesh.traverse(node => {
      if (node instanceof THREE.InstancedMesh) node.dispose();
    });
  });
  state.geometries.forEach(geometry => geometry.dispose());
}

function planSizedState(doc: SizingDocument, size: GantrySize): SizedState {
  const state: SizedState = { size, posed: [], swapped: [], copies: [], belts: [], geometries: new Set(), errors: [] };
  const { x, y } = size;
  const config = printerConfigFor(CONFIGURATION_STATE.treeCfg);
  const configFamily = String(config.family || 'FI');
  const specs = new Map<string, MemberSpec>(generatedMembersFor(sourceProjectOf(PROJECT_STATE.DS)).map(spec => [spec.comp, spec]));
  const sources = memberDrawingSources();
  const drawn = new Map<string, THREE.BufferGeometry[]>();
  const holesNow = printerXRailHoleSeats(x);
  const holesBase = printerXRailHoleSeats(sizingBaselineMm());
  const screwTemplates: BuilderRegistryEntry[] = [];
  const pose = (mesh: THREE.Mesh, position: THREE.Vector3, quaternion: THREE.Quaternion | null, hide = false) =>
    state.posed.push({ mesh, restPosition: mesh.position.clone(), restQuaternion: quaternion ? mesh.quaternion.clone() : null, position, quaternion, hide });
  let belt: ReturnType<typeof gantryBeltPathAt> | null = null;

  MODEL_STATE.registry?.forEach((entry, key) => {
    if (entry.smartObject) {
      try {
        const descriptor = beltDescriptor(entry.smartObject.record.descriptor);
        if (descriptor.model === 'xy-belt') {
          const sized = (belt ??= gantryBeltPathAt(doc, config, x, y));
          const upper = /upper/i.test(entry.smartObject.record.descriptor) || /upper/i.test(String(descriptor.label || ''));
          entry.smartObject.instances.forEach(instance => {
            const [ribbon, ...markers] = instance.meshes, cell = ribbon?.parent?.parent;
            if (!ribbon || !cell) return;
            const overlay = printerBeltMesh(sized.path, upper, sized.selection.width, sized.selection.drive);
            const teeth = overlay.children.find(c => c instanceof THREE.InstancedMesh) as THREE.InstancedMesh | undefined;
            const ribbonTeeth = ribbon.children.find(c => c instanceof THREE.InstancedMesh) as THREE.InstancedMesh | undefined;
            (overlay.material as THREE.Material).dispose();
            overlay.material = ribbon.material;
            if (teeth && ribbonTeeth) {
              (teeth.material as THREE.Material).dispose();
              teeth.material = ribbonTeeth.material;
            }
            overlay.castShadow = ribbon.castShadow;
            overlay.receiveShadow = ribbon.receiveShadow;
            overlay.frustumCulled = false;
            overlay.userData = { partKey: key, cellVi: ribbon.userData.cellVi, configureSizing: true, noFrame: true };
            cell.add(overlay);
            state.geometries.add(overlay.geometry);
            if (teeth) state.geometries.add(teeth.geometry);
            state.belts.push({ mesh: overlay, source: ribbon, hidden: [ribbon, ...markers] });
          });
        } else if (descriptor.model === 'z-belt' && descriptor.placement?.seat?.station) {
          const [dx, dy, dz] = gantrySeat(descriptor.placement.seat.station, x, y);
          entry.smartObject.instances.forEach(instance => instance.meshes.forEach(mesh => {
            const delta = new THREE.Vector3(dx, dy, dz);
            if (mesh.parent) delta.applyQuaternion(mesh.parent.quaternion.clone().invert());
            pose(mesh, mesh.position.clone().add(delta), null);
          }));
        }
      } catch (error) { state.errors.push(key + ': ' + (error instanceof Error ? error.message : String(error))); }
      return;
    }
    if (!key.startsWith('occ|') || !Array.isArray(entry.meshes) || !entry.meshes.length) return;
    const rule = sizingRuleFor(doc, String(entry.occId || ''), String(entry.path || ''));
    if (!rule) return;
    try {
      if (rule.member) {
        const spec = specs.get(String(entry.comp || ''));
        if (!spec) throw new Error('no generated member spec for ' + entry.comp);
        const placement = memberPlacement(rule.member, x, y, configFamily, combinedFrameTier(config));
        const sectionOverride = placement.profile && placement.profile !== '2020' ? placement.profile : null;
        const position = new THREE.Vector3(), quaternion = new THREE.Quaternion();
        _world.copy(placement.matrix).multiply(_datumInverse.copy(memberDatumMatrix(spec)).invert()).decompose(position, quaternion, _scale);
        let geometries: THREE.BufferGeometry[] | undefined;
        if (placement.lengthMm !== spec.lengthMm || sectionOverride) {
          const section = sectionOverride ? frameSection(sectionOverride) : sources?.sections[spec.profile];
          if (!sources || !section) throw new Error('the ' + (sectionOverride || spec.profile) + ' section is not loaded');
          const drawKey = [spec.comp, placement.lengthMm, sectionOverride].join('|');
          geometries = drawn.get(drawKey);
          if (!geometries) {
            const entries = memberLibraryEntries({ ...spec, lengthMm: placement.lengthMm }, section, sources.library);
            geometries = entries.map(item => item.geom);
            entries.forEach((item, index) => { if (index < 2) item.mat.dispose(); });
            geometries.forEach(g => state.geometries.add(g));
            drawn.set(drawKey, geometries);
          }
        }
        entry.meshes.forEach(mesh => {
          pose(mesh, position.clone(), quaternion.clone());
          if (geometries) {
            const index = Number(mesh.userData.geometryMeshIndex) || 0, geometry = geometries[index];
            if (!geometry) throw new Error(spec.comp + ' has no drawn part ' + index);
            state.swapped.push({ mesh, geometry: mesh.geometry });
            mesh.geometry = geometry;
          }
        });
      } else if (rule.station === 'x_rail_hardware') {
        const hole = Number(rule.hole);
        if (!Number.isInteger(hole) || holesBase[hole] == null) throw new Error('X-rail screw with no baseline hole ' + rule.hole);
        if (hole === 0) screwTemplates.push(entry);
        entry.meshes.forEach(mesh => {
          const inRail = holesNow[hole] != null, position = mesh.position.clone();
          if (inRail) position.x += at(holesNow, hole) - at(holesBase, hole);
          pose(mesh, position, null, !inRail);
        });
      } else {
        const [dx, dy, dz] = stationDelta(rule, x, y), shift = new THREE.Vector3(dx, dy, dz);
        entry.meshes.forEach(mesh => pose(mesh, mesh.position.clone().add(shift), null));
      }
    } catch (error) {
      state.errors.push(String(entry.occId || key) + ': ' + (error instanceof Error ? error.message : String(error)));
    }
  });

  for (const entry of screwTemplates) for (let hole = holesBase.length; hole < holesNow.length; hole++) for (const template of entry.meshes) {
    const copy = new THREE.Mesh(template.geometry, template.material);
    copy.position.copy(template.position);
    copy.position.x += at(holesNow, hole) - at(holesBase, 0);
    copy.quaternion.copy(template.quaternion);
    copy.scale.copy(template.scale);
    copy.castShadow = template.castShadow;
    copy.receiveShadow = template.receiveShadow;
    copy.userData = { partKey: template.userData.partKey, cellVi: template.userData.cellVi, configureSizing: true };
    template.parent?.add(copy);
    state.copies.push({ mesh: copy, template });
  }
  return state;
}

function writeSizedState(state: SizedState): string {
  state.posed.forEach(item => {
    item.mesh.position.copy(item.position);
    if (item.quaternion) item.mesh.quaternion.copy(item.quaternion);
    if (item.hide) item.mesh.visible = false;
  });
  state.copies.forEach(item => { item.mesh.visible = item.template.visible; });
  state.belts.forEach(item => {
    item.mesh.visible = item.source.visible;
    item.hidden.forEach(m => {
      m.visible = false;
    });
  });
  const box = new THREE.Box3(), part = new THREE.Box3();
  for (const item of state.posed) {
    if (!item.mesh.visible) continue;
    item.mesh.updateMatrix();
    const geometry = item.mesh.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    box.union(part.copy(must(geometry.boundingBox, 'bounding box')).applyMatrix4(item.mesh.matrix));
  }
  return box.isEmpty() ? '' : [box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z].map(v => v.toFixed(1)).join(',');
}

registerSizingEngine({
  plan: (doc, size) => {
    const state = planSizedState(doc, size);
    return { errors: state.errors, write: () => writeSizedState(state), undo: () => undoSizedState(state) };
  },
  beltLengths: gantryBeltLengths,
  datumBounds
});
