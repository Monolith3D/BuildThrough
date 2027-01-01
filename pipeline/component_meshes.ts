import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { f64At, i32At } from '../server/checked.ts';
import { errorText, InputError, OperationError } from '../server/errors.ts';
import { formatSignificant, toFixedHalfEven } from '../server/rounding.ts';
import { sani } from '../server/text.ts';

export type Rgb = [number, number, number];
export interface ComponentMesh { appearance: string; rgb: Rgb; vertices: Float64Array; normals: Float64Array | null; faces: Int32Array }
export type ComponentMeshes = Map<string, ComponentMesh[]>;
export interface NamedBody { verts: Float64Array; normals: Float64Array; tris: Int32Array; looks: string[] }

export const MESHES_FILE = 'component_meshes.bin';
const FORMAT = 'component-meshes-v1';

export function nineDigits(value: number): number {
  if (value === 0 || !Number.isFinite(value)) return value;
  return Math.fround(value) === value || !(Math.abs(value) < 1e6) ? Number(formatSignificant(value, 9)) : Number(value.toPrecision(9));
}

const hasNormals = (body: NamedBody): boolean => body.normals.length === body.verts.length && body.normals.length > 0;

export function componentMeshes(bodies: readonly NamedBody[], colours: ReadonlyMap<string, Rgb>): ComponentMesh[] {
  const length = bodies.reduce((sum, body) => sum + body.verts.length, 0);
  const vertices = new Float64Array(length), normals = new Float64Array(length);
  const groups = new Map<string, { corners: number[]; normals: boolean }>();
  let offset = 0;
  for (const body of bodies) {
    const withNormals = hasNormals(body), first = offset / 3;
    vertices.set(body.verts.map(nineDigits), offset);
    if (withNormals) normals.set(body.normals.map(nineDigits), offset);
    body.looks.forEach((look, face) => {
      let group = groups.get(look);
      if (!group) groups.set(look, group = { corners: [], normals: true });
      group.normals &&= withNormals;
      for (let corner = face * 3; corner < face * 3 + 3; corner += 1) group.corners.push(i32At(body.tris, corner) + first);
    });
    offset += body.verts.length;
  }
  return [...groups].reverse().map(([appearance, group]) => {
    const place = new Int32Array(length / 3).fill(-1);
    for (const vertex of group.corners) place[vertex] = 0;
    let count = 0;
    place.forEach((used, vertex) => { if (used === 0) place[vertex] = count++; });
    const gather = (rows: Float64Array): Float64Array => {
      const out = new Float64Array(count * 3);
      place.forEach((to, vertex) => { if (to >= 0) out.set(rows.subarray(vertex * 3, vertex * 3 + 3), to * 3); });
      return out;
    };
    const rgb = (colours.get(appearance) ?? [0.5, 0.5, 0.5]).map(value => Number(toFixedHalfEven(value, 6))) as Rgb;
    return { appearance, rgb, vertices: gather(vertices), normals: group.normals ? gather(normals) : null, faces: Int32Array.from(group.corners, vertex => i32At(place, vertex)) };
  });
}

export function objTextHash(bodies: readonly NamedBody[], component: string, file: string): string {
  const hash = crypto.createHash('sha256').update(`mtllib ${file}.mtl\no ${sani(component) || 'step_mesh'}\n`);
  let vertex = 1, normal = 1;
  bodies.forEach((body, index) => {
    const lines = [`g ${sani(component) || 'body'}__b${index}`], withNormals = hasNormals(body);
    const rows = (prefix: string, values: Float64Array): void => {
      for (let i = 0; i < values.length; i += 3) lines.push(`${prefix} ${[0, 1, 2].map(axis => formatSignificant(f64At(values, i + axis), 9)).join(' ')}`);
    };
    rows('v', body.verts);
    if (withNormals) rows('vn', body.normals);
    body.looks.forEach((look, face) => {
      if (look !== body.looks[face - 1]) lines.push(`usemtl ${look}`);
      lines.push(`f ${[0, 1, 2].map(k => i32At(body.tris, face * 3 + k)).map(corner => withNormals ? `${corner + vertex}//${corner + normal}` : String(corner + vertex)).join(' ')}`);
    });
    vertex += body.verts.length / 3;
    if (withNormals) normal += body.normals.length / 3;
    hash.update(lines.join('\n') + '\n');
  });
  return hash.digest('hex');
}

export function joinedMesh(meshes: readonly ComponentMesh[]): { vertices: Float64Array; faces: Int32Array } {
  const vertices = new Float64Array(meshes.reduce((sum, mesh) => sum + mesh.vertices.length, 0));
  const faces = new Int32Array(meshes.reduce((sum, mesh) => sum + mesh.faces.length, 0));
  let offset = 0, face = 0;
  for (const mesh of meshes) {
    vertices.set(mesh.vertices, offset);
    faces.set(mesh.faces.map(vertex => vertex + offset / 3), face);
    offset += mesh.vertices.length;
    face += mesh.faces.length;
  }
  return { vertices, faces };
}

export function writeComponentMeshes(dir: string, meshes: ComponentMeshes): void {
  fs.writeFileSync(path.join(dir, MESHES_FILE), v8.serialize({ format: FORMAT, meshes }));
}

export function readComponentMeshes(dir: string): ComponentMeshes {
  const file = path.join(dir, MESHES_FILE);
  if (!fs.existsSync(file)) throw new OperationError(`missing component meshes: ${file}`);
  let stored: { format?: unknown; meshes?: unknown } | null;
  try { stored = v8.deserialize(fs.readFileSync(file)) as typeof stored; } catch (error) { throw new InputError(`${file}: cannot be read: ${errorText(error)}`); }
  if (stored?.format !== FORMAT || !(stored.meshes instanceof Map)) throw new InputError(`${file}: format must be ${FORMAT}`);
  return stored.meshes as ComponentMeshes;
}
