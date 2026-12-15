import * as THREE from 'three';
import { at } from './checked.js';
import { extrusionMesh, profileDir, profileFilePath, railHoles, railMesh, round4 } from './profile-sweep.js';
import { sani } from './util.js';
import type { MeshData, SectionProfile } from './profile-sweep.js';
import type { MeshLibrary, MeshLibraryEntry } from './meshlib.js';
import type { MemberFastenerPart, MemberRotation, MemberSpec } from './generated-member-specs.js';
import { memberProfileIds } from './generated-member-specs.js';

export type { MemberFastenerPart, MemberRotation, MemberSpec } from './generated-member-specs.js';
export {
  EXTRUSION_BODY_FINISH, EXTRUSION_CUT_END_FINISH, MEMBERS_FILE, RAIL_FINISH_NAME,
  RAIL_SCREW, RAIL_TNUT, X_RAIL_TNUT, generatedMemberProjects, generatedMembersFor, memberProfileIds, parseMemberSpecs, setGeneratedMembers,
} from './generated-member-specs.js';

export function memberLibraryKey(spec: MemberSpec) { return sani(spec.comp); }

type Row3 = readonly [number, number, number];

function memberRotation(rotation: MemberRotation): readonly [Row3, Row3, Row3] {
  const rows = (rotation || []);
  if (rows.length !== 3 || rows.some(row => !Array.isArray(row) || row.length !== 3 || row.some(value => !Number.isFinite(value))))
    throw new RangeError('generated-members: a rotation is three rows of three numbers');
  const row = (i: number): Row3 => {
    const r = at(rows, i);
    return [at(r, 0), at(r, 1), at(r, 2)];
  };
  const m = [row(0), row(1), row(2)] as const;
  const det = m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  if (Math.abs(det - 1) > 1e-9) throw new RangeError('generated-members: a datum rotation must be proper (determinant 1), got ' + det);
  return m;
}

function memberMeshData(spec: MemberSpec, section: SectionProfile): MeshData {
  if (spec.kind === 'rail') {
    const holes = spec.holes;
    if (!holes) throw new RangeError('generated-members: the rail ' + spec.comp + ' carries no hole law');
    return railMesh({
section, lengthMm: spec.lengthMm, holes: {
        zMm: railHoles(spec.lengthMm, holes.pitchMm), throughDiaMm: holes.throughDiaMm,
        counterboreDiaMm: holes.counterboreDiaMm, counterboreDepthMm: holes.counterboreDepthMm, leadInChamferMm: holes.leadInChamferMm
      }
});
  }
  return extrusionMesh(section, spec.lengthMm);
}

export function memberDatumMatrix(spec: MemberSpec): THREE.Matrix4 {
  const m = memberRotation(spec.rotation), t = spec.translationMm;
  const tx = Number(t && t[0]);
  const ty = Number(t && t[1]);
  const tz = Number(t && t[2]);
  if (!Array.isArray(t) || t.length !== 3 || ![tx, ty, tz].every(Number.isFinite))
    throw new RangeError('generated-members: a datum translation is three numbers');
  return new THREE.Matrix4().set(
    m[0][0], m[0][1], m[0][2], tx,
    m[1][0], m[1][1], m[1][2], ty,
    m[2][0], m[2][1], m[2][2], tz,
    0, 0, 0, 1
  );
}

export function meshDataToBufferGeometry(
  data: { positions: ArrayLike<number>; normals: ArrayLike<number>; indices: Uint32Array | number[] },
  groups?: readonly { start: number; count: number; materialIndex: number }[] | null,
  transform?: THREE.Matrix4 | null
): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', data.positions instanceof Float32Array ? new THREE.BufferAttribute(data.positions, 3) : new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', data.normals instanceof Float32Array ? new THREE.BufferAttribute(data.normals, 3) : new THREE.Float32BufferAttribute(data.normals, 3));
  geometry.setIndex(data.indices instanceof Uint32Array ? new THREE.BufferAttribute(data.indices, 1) : data.indices);
  if (groups) groups.forEach(group => geometry.addGroup(group.start, group.count, group.materialIndex));
  if (transform) geometry.applyMatrix4(transform);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function groupGeometry(data: MeshData, material: string, matrix: THREE.Matrix4): THREE.BufferGeometry | null {
  const group = data.groups.find(item => item.material === material);
  if (!group || group.count <= 0) return null;
  const used = new Map<number, number>();
  const indices: number[] = [];
  for (let i = group.start; i < group.start + group.count; i++) {
    const source = at(data.indices, i);
    let mapped = used.get(source);
    if (mapped === undefined) {
      mapped = used.size;
      used.set(source, mapped);
    }
    indices.push(mapped);
  }
  const positions = new Float32Array(used.size * 3), normals = new Float32Array(used.size * 3);
  used.forEach((mapped, source) => {
    for (let axis = 0; axis < 3; axis++) {
      positions[mapped * 3 + axis] = at(data.positions, source * 3 + axis);
      normals[mapped * 3 + axis] = at(data.normals, source * 3 + axis);
    }
  });
  return meshDataToBufferGeometry({ positions, normals, indices: Uint32Array.from(indices) }, null, matrix);
}

function memberMaterial(name: string): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ metalness: 1, roughness: 0.6 });
  material.name = name;
  return material;
}

const RAIL_NUT_ALONG_MM = 8.5, RAIL_NUT_ACROSS_MM = 2.517, RAIL_SLOT_LIP_MM = 2, RAIL_NUT_SHOULDER_MM = 2.05235;

function memberRailHeightMm(spec: MemberSpec, section?: SectionProfile | null): number | null {
  const bounds = spec.cadBoundsMm, face = spec.counterboreFace;
  if (bounds && face) {
    const heightMm = round4(at(bounds.max, face.axis) - at(bounds.min, face.axis));
    if (heightMm > 0) return heightMm;
  }
  const activeSection = section ?? drawnWith?.sections[spec.profile];
  if (activeSection && typeof activeSection.widthV_mm === 'number' && activeSection.widthV_mm > 0) return activeSection.widthV_mm;
  if (bounds && spec.rotation) {
    const m = memberRotation(spec.rotation);
    for (let i = 0; i < 3; i++) {
      if (Math.abs(at(at(m, i), 1)) > 1 - 1e-6) {
        const heightMm = round4(at(bounds.max, i) - at(bounds.min, i));
        if (heightMm > 0) return heightMm;
      }
    }
  }
  return null;
}

export function memberFastenerMatrices(spec: MemberSpec, part: MemberFastenerPart, section?: SectionProfile | null): THREE.Matrix4[] {
  const holes = spec.holes;
  const heightMm = memberRailHeightMm(spec, section);
  if (spec.kind !== 'rail' || !holes || heightMm === null) throw new RangeError('generated-members: ' + spec.comp + ' is not a rail with known section dimensions');
  const datum = memberDatumMatrix(spec);
  const seat = round4(heightMm / 2 - holes.counterboreDepthMm);
  const nutY = round4(-heightMm / 2 - RAIL_SLOT_LIP_MM + RAIL_NUT_SHOULDER_MM);
  return railHoles(spec.lengthMm, holes.pitchMm).map(z => {
    const local = part === 'M3x8 SHCS'
      ? [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, seat, z, 1]
      : [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, RAIL_NUT_ACROSS_MM, nutY, round4(z + RAIL_NUT_ALONG_MM), 1];
    return datum.clone().multiply(new THREE.Matrix4().fromArray(local));
  });
}

function copiesGeometry(source: THREE.BufferGeometry, matrices: readonly THREE.Matrix4[]): THREE.BufferGeometry {
  const position = source.getAttribute('position');
  const normal = source.getAttribute('normal');
  const index = source.getIndex();
  const count = position.count, corners = index ? index.count : count;
  const positions = new Float32Array(count * 3 * matrices.length);
  const normals = normal ? new Float32Array(count * 3 * matrices.length) : null;
  const indices = new Uint32Array(corners * matrices.length);
  const vector = new THREE.Vector3(), normalMatrix = new THREE.Matrix3();
  matrices.forEach((matrix, copy) => {
    normalMatrix.getNormalMatrix(matrix);
    for (let i = 0; i < count; i++) {
      vector.fromBufferAttribute(position, i).applyMatrix4(matrix).toArray(positions, (copy * count + i) * 3);
      if (normal && normals) vector.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize().toArray(normals, (copy * count + i) * 3);
    }
    for (let i = 0; i < corners; i++) indices[copy * corners + i] = (index ? index.getX(i) : i) + copy * count;
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (normals) geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export function memberLibraryEntries(spec: MemberSpec, section: SectionProfile, library?: MeshLibrary, missing: string[] = []): MeshLibraryEntry[] {
  const data = memberMeshData(spec, section);
  const matrix = memberDatumMatrix(spec);
  const entries: MeshLibraryEntry[] = [];
  ([[spec.finish.body, 'body'], [spec.finish.cutEnd, 'cutEnd']] as [string, string][]).forEach(([name, group]) => {
    const geometry = groupGeometry(data, group, matrix);
    if (!geometry) return;
    geometry.name = memberLibraryKey(spec) + '--' + entries.length;
    entries.push({ geom: geometry, mat: memberMaterial(name), meshIndex: entries.length });
  });
  if (!entries.length) throw new RangeError('generated-members: ' + spec.comp + ' produced no geometry');
  (spec.fasteners || []).forEach(fastener => {
    const sources = library && library.get(fastener.library);
    if (!sources || !sources.length) {
      missing.push(spec.comp + ': ' + fastener.part);
      return;
    }
    const matrices = memberFastenerMatrices(spec, fastener.part, section);
    sources.forEach(source => {
      const geometry = copiesGeometry(source.geom, matrices);
      geometry.name = memberLibraryKey(spec) + '--' + entries.length;
      entries.push({ geom: geometry, mat: source.mat, meshIndex: entries.length });
    });
  });
  return entries;
}

interface MemberOverlayReport {
  drawn: string[];
  missing: string[];
  fastenersMissing: string[];
  replaced: string[]
}

let drawnWith: { library: MeshLibrary; sections: Readonly<Record<string, SectionProfile>> } | null = null;
export function memberDrawingSources() { return drawnWith; }

export function overlayGeneratedMembers(library: MeshLibrary, specs: readonly MemberSpec[], sections: Readonly<Record<string, SectionProfile>>): MemberOverlayReport {
  const report: MemberOverlayReport = { drawn: [], missing: [], fastenersMissing: [], replaced: [] };
  drawnWith = { library, sections };
  specs.forEach(spec => {
    const section = sections[spec.profile];
    if (!section) {
      report.missing.push(spec.comp);
      return;
    }
    const key = memberLibraryKey(spec);
    if (library.has(key)) report.replaced.push(spec.comp);
    library.set(key, memberLibraryEntries(spec, section, library, report.fastenersMissing));
    report.drawn.push(spec.comp);
  });
  return report;
}

export async function loadMemberSections(specs: readonly MemberSpec[], read: (path: string) => Promise<SectionProfile>, dir: string = profileDir()): Promise<Record<string, SectionProfile>> {
  const sections: Record<string, SectionProfile> = {};
  await Promise.all(memberProfileIds(specs).map(async id => {
    sections[id] = await read(profileFilePath(id, dir));
  }));
  return sections;
}
