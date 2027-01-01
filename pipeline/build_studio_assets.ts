import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as appearance from './fusion_appearance_source.ts';
import { toRgbaBytes } from './glb_materials.ts';
import { MESHES_FILE, readComponentMeshes, type ComponentMesh, type ComponentMeshes } from './component_meshes.ts';
import { encodeGlb, pad4, uniqueName } from '../server/glb.ts';
import { MissingKeyError, OperationError } from '../server/errors.ts';
import { compareCodePoints, numberFrom } from '../server/json_value.ts';
import { sani } from '../server/text.ts';
import { JsonFloat, dumps, objectFrom, parse } from '../server/storage_json.ts';
import { WINDOWS, isFile, writeBytes } from '../server/files.ts';
import { f64At, got, must, numAt, u32At } from '../server/checked.ts';

export { sani };

type Dict = Record<string, unknown>;
type ColorInput = null | number | JsonFloat | readonly unknown[] | Uint8Array;

const REBUILD = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'pipeline', '_work');
const PLAIN_ROUGHNESS = Math.pow(2 / (64 + 2), 0.25);

class NotSupportedError extends OperationError {}
const notSupported = (what: string): never => {
  throw new NotSupportedError(`build_studio_assets.ts does not support ${what}`);
};
const toRgba = (colors: ColorInput, alwaysFloat = false): Uint8Array => toRgbaBytes(colors, { alwaysFloat, onNonNumeric: () => notSupported('a non-numeric colour value') });
const joinPath = (directory: string, name: string): string => !directory || path.isAbsolute(name) ? name
  : (WINDOWS ? '\\/' : '/').includes(directory.charAt(directory.length - 1)) ? directory + name : directory + path.sep + name;
const pushNum = (map: Map<number, number[]>, key: number, value: number): void => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

class PbrMaterial {
  readonly data = new Map<string, Uint8Array | number | boolean | string>();
  constructor(options: { name?: string | null; baseColorFactor?: ColorInput; metallicFactor?: unknown; roughnessFactor?: unknown }) {
    if (options.baseColorFactor !== undefined && options.baseColorFactor !== null) this.data.set('baseColorFactor', toRgba(options.baseColorFactor, true));
    if (options.metallicFactor !== undefined && options.metallicFactor !== null) this.data.set('metallicFactor', numberFrom(options.metallicFactor));
    if (options.roughnessFactor !== undefined && options.roughnessFactor !== null) this.data.set('roughnessFactor', numberFrom(options.roughnessFactor));
    this.data.set('doubleSided', false);
    if (options.name !== undefined && options.name !== null) this.data.set('name', options.name);
  }
  hashKey(): string {
    return 'pbr|' + Buffer.concat([...this.data.values()].map(value => {
      if (value instanceof Uint8Array) return Buffer.from(value);
      if (typeof value === 'number') {
        const b = Buffer.alloc(8);
        b.writeDoubleLE(value);
        return b;
      }
      if (typeof value === 'boolean') return Buffer.from([value ? 1 : 0]);
      const points = Array.from(value, char => must(char.codePointAt(0), 'code point'));
      const b = Buffer.alloc(points.length * 4);
      points.forEach((point, i) => b.writeUInt32LE(point, i * 4));
      return b;
    })).toString('hex');
  }
}

export interface BuilderMesh {
  vertices: Float64Array;
  faces: Uint32Array;
  vertexNormals: Float64Array | null;
  material: PbrMaterial
}
const faceCount = (mesh: BuilderMesh): number => mesh.faces.length / 3;

function unitizeRows(vectors: Float64Array): Float64Array {
  const out = new Float64Array(vectors.length);
  for (let i = 0; i < vectors.length; i += 3) {
    const x = f64At(vectors, i);
    const y = f64At(vectors, i + 1);
    const z = f64At(vectors, i + 2);
    const norm = Math.sqrt((x * x + y * y) + z * z);
    const inv = norm > 1e-13 ? 1 / norm : norm;
    out[i] = x * inv;
    out[i + 1] = y * inv;
    out[i + 2] = z * inv;
  }
  return out;
}

function componentMaterial(mesh: ComponentMesh, name: string, appearanceSource: Dict | null): PbrMaterial {
  const pbr = name ? appearance.pbrForName(name, appearanceSource) : null;
  if (!pbr || !Object.keys(pbr).length) return new PbrMaterial({ name: name || null, roughnessFactor: PLAIN_ROUGHNESS, baseColorFactor: mesh.rgb });
  for (const key of ['baseColorFactor', 'metallicFactor', 'roughnessFactor']) if (!Object.hasOwn(pbr, key)) throw new MissingKeyError(key);
  return new PbrMaterial({ name, baseColorFactor: pbr.baseColorFactor as ColorInput, metallicFactor: pbr.metallicFactor, roughnessFactor: pbr.roughnessFactor });
}

const builderMesh = (mesh: ComponentMesh, material: PbrMaterial): BuilderMesh => ({
  vertices: mesh.vertices.map(v => v * 10 + 0), faces: Uint32Array.from(mesh.faces), material,
  vertexNormals: mesh.normals === null ? null : unitizeRows(mesh.normals.map(v => v * 10 + 0)),
});

type Surface = Pick<BuilderMesh, 'vertices' | 'faces'>;
function faceNormals(mesh: Surface): Float64Array {
  const { vertices, faces } = mesh;
  const count = faces.length / 3;
  const normals = new Float64Array(count * 3);
  for (let face = 0; face < count; face += 1) {
    const a = u32At(faces, face * 3) * 3;
    const b = u32At(faces, face * 3 + 1) * 3;
    const c = u32At(faces, face * 3 + 2) * 3;
    const bx = f64At(vertices, b);
    const by = f64At(vertices, b + 1);
    const bz = f64At(vertices, b + 2);
    const a0 = bx - f64At(vertices, a);
    const a1 = by - f64At(vertices, a + 1);
    const a2 = bz - f64At(vertices, a + 2);
    const b0 = f64At(vertices, c) - bx;
    const b1 = f64At(vertices, c + 1) - by;
    const b2 = f64At(vertices, c + 2) - bz;
    const x = a1 * b2 - a2 * b1;
    const y = a2 * b0 - a0 * b2;
    const z = a0 * b1 - a1 * b0;
    const norm = Math.sqrt((x * x + y * y) + z * z);
    if (norm > 1e-13) {
      const inv = 1 / norm;
      normals[face * 3] = x * inv;
      normals[face * 3 + 1] = y * inv;
      normals[face * 3 + 2] = z * inv;
    }
  }
  return normals;
}

export function surfaceFaceGroups(geometry: Surface, maxAngleDegrees = 12.0): number[][] {
  const faceTotal = geometry.faces.length / 3;
  if (faceTotal <= 0) return [];
  const parent = Array.from({ length: faceTotal }, (_, i) => i);
  const findRoot = (v: number): number => {
    while (numAt(parent, v) !== v) v = parent[v] = numAt(parent, numAt(parent, v));
    return v;
  };
  const faces = geometry.faces;
  const edgeFaces = new Map<number, number[]>();
  const stride = geometry.vertices.length / 3 + 1;
  for (let face = 0; face < faceTotal; face += 1) {
    for (const [p, q] of [[0, 1], [1, 2], [2, 0]] as const) {
      const u = u32At(faces, face * 3 + p), w = u32At(faces, face * 3 + q);
      pushNum(edgeFaces, Math.min(u, w) * stride + Math.max(u, w), face);
    }
  }
  const normals = faceNormals(geometry), limit = maxAngleDegrees * (Math.PI / 180.0);
  for (const list of edgeFaces.values()) {
    if (list.length !== 2) continue;
    const left = numAt(list, 0), right = numAt(list, 1);
    if (left === right) continue;
    const dot = (f64At(normals, left * 3) * f64At(normals, right * 3) + f64At(normals, left * 3 + 1) * f64At(normals, right * 3 + 1))
      + f64At(normals, left * 3 + 2) * f64At(normals, right * 3 + 2);
    const angle = Math.abs(Math.acos(Math.min(Math.max(dot, -1.0), 1.0)));
    if (Number.isFinite(angle) && angle <= limit) {
      const a = findRoot(left);
      const b = findRoot(right);
      if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    }
  }
  const buckets = new Map<number, number[]>();
  for (let face = 0; face < faceTotal; face += 1) pushNum(buckets, findRoot(face), face);
  return [...buckets.values()].sort((a, b) => (numAt(a, 0) - numAt(b, 0)) || a.length - b.length);
}

const packBytes = (values: Float64Array | Uint32Array, kind: 'uint32' | 'float32'): Buffer => {
  const out = Buffer.alloc(values.length * 4);
  for (let i = 0; i < values.length; i += 1) {
    if (kind === 'uint32') out.writeUInt32LE(u32At(values as Uint32Array, i), i * 4);
    else out.writeFloatLE(f64At(values as Float64Array, i), i * 4);
  }
  return out;
};

function exportGlb(geometry: Map<string, BuilderMesh>, sceneNodes: Map<string, string>): Buffer {
  const accessors: Dict[] = [];
  const accessorKeys = new Map<string, number>();
  const buffers: Buffer[] = [];
  const bufferKeys = new Map<string, number>();
  const materials: Dict[] = [];
  const materialKeys = new Map<string, number>();
  const meshes: Dict[] = [];
  const meshIndex = new Map<string, number>();
  const dataAppend = (blob: Dict, kind: 'uint32' | 'float32', width: number, source: Float64Array | Uint32Array): number => {
    const data = packBytes(source, kind);
    const hashed = crypto.createHash('sha256').update(data).digest('hex');
    let view = bufferKeys.get(hashed);
    if (view === undefined) {
      bufferKeys.set(hashed, view = buffers.length);
      buffers.push(pad4(data, 0x20));
    }
    blob.bufferView = view;
    const key = JSON.stringify(Object.entries(blob)) + '|' + hashed;
    const known = accessorKeys.get(key);
    if (known !== undefined) return known;
    const rows = source.length / width;
    blob.count = kind === 'uint32' && width === 1 ? source.length : rows;
    if (kind === 'uint32') {
      let high = 0, low = Infinity;
      for (const value of source) {
        if (value > high) high = value;
        if (value < low) low = value;
      }
      blob.max = [high];
      blob.min = [low];
    } else {
      const floats = source instanceof Float64Array ? source : Float64Array.from(source);
      const high: JsonFloat[] = [];
      const low: JsonFloat[] = [];
      for (let col = 0; col < width; col += 1) {
        let top = Math.fround(f64At(floats, col)), bottom = top;
        for (let row = 1; row < rows; row += 1) {
          const v = Math.fround(f64At(floats, row * width + col));
          if (v > top || Number.isNaN(v)) top = v;
          if (v < bottom || Number.isNaN(v)) bottom = v;
        }
        high.push(new JsonFloat(top));
        low.push(new JsonFloat(bottom));
      }
      blob.max = high;
      blob.min = low;
    }
    const index = accessors.length;
    accessors.push(blob);
    accessorKeys.set(key, index);
    return index;
  };
  const appendMaterial = (material: PbrMaterial): number => {
    const hashed = material.hashKey(), known = materialKeys.get(hashed);
    if (known !== undefined) return known;
    const pbr: Dict = {}, result: Dict = { pbrMetallicRoughness: pbr };
    const color = material.data.get('baseColorFactor'), name = material.data.get('name');
    const metallic = material.data.get('metallicFactor');
    const roughness = material.data.get('roughnessFactor');
    if (typeof name === 'string') result.name = name;
    result.doubleSided = material.data.get('doubleSided');
    if (color instanceof Uint8Array) pbr.baseColorFactor = Array.from(color, v => new JsonFloat(v / 255));
    if (typeof roughness === 'number') pbr.roughnessFactor = new JsonFloat(roughness);
    if (typeof metallic === 'number') pbr.metallicFactor = new JsonFloat(metallic);
    if (!Object.keys(pbr).length) delete result.pbrMetallicRoughness;
    const index = materials.length;
    materials.push(result);
    materialKeys.set(hashed, index);
    return index;
  };
  for (const [name, mesh] of geometry) {
    if (!mesh.faces.length || !mesh.vertices.length) continue;
    const indices = dataAppend({ componentType: 5125, type: 'SCALAR' }, 'uint32', 1, mesh.faces);
    const attributes: Dict = { POSITION: dataAppend({ componentType: 5126, type: 'VEC3', byteOffset: 0 }, 'float32', 3, mesh.vertices) };
    const primitive: Dict = { attributes, indices, mode: 4, material: appendMaterial(mesh.material) };
    if (mesh.vertexNormals !== null) {
      attributes.NORMAL = dataAppend({ componentType: 5126, count: mesh.vertices.length / 3, type: 'VEC3', byteOffset: 0 }, 'float32', 3, unitizeRows(mesh.vertexNormals));
    }
    meshes.push({ name, extras: {}, primitives: [primitive] });
    meshIndex.set(name, meshes.length - 1);
  }
  const world: Dict = { name: 'world' }, nodes: Dict[] = [world];
  if (sceneNodes.size) world.children = Array.from({ length: sceneNodes.size }, (_, i) => i + 1);
  for (const [node, geometryName] of sceneNodes) {
    const index = meshIndex.get(geometryName);
    nodes.push(index !== undefined ? { name: node, mesh: index } : { name: node });
  }
  const tree: Dict = { scene: 0, scenes: [{ nodes: [0] }], asset: { version: '2.0', generator: 'https://github.com/mikedh/trimesh' }, accessors, meshes, materials, nodes };
  for (const key of ['materials', 'accessors', 'meshes']) if (!(tree[key] as unknown[]).length) delete tree[key];
  const bufferData = Buffer.concat(buffers);
  if (bufferData.length > 0) {
    let position = 0;
    tree.buffers = [{ byteLength: bufferData.length }];
    tree.bufferViews = buffers.map(item => {
      const view = { buffer: 0, byteOffset: position, byteLength: item.length };
      position += item.length;
      return view;
    });
  }
  return encodeGlb(dumps(tree, { separators: [',', ':'] }), bufferData);
}

interface GeometryReport {
  nodes: number;
  components: number;
  normalizedMaterials: number;
  materials: number;
  unknownMaterials: number;
  fusionAppearances: boolean;
  output: string
}

export function buildGeometry(
  meshes: ComponentMeshes, appearanceSource: string | Dict | null = null,
  options: { root?: string | null; names?: ReadonlyMap<string, string>; log?: (line: string) => void } = {},
): GeometryReport {
  const directory = options.root ?? REBUILD;
  const sourceData = appearance.loadSource(appearanceSource), meta = joinPath(directory, 'export_meta.json');
  const products = isFile(meta) ? (parse(fs.readFileSync(meta, 'utf8')) as { product_materials?: Record<string, Dict> }).product_materials : null;
  const geometryMap = new Map<string, BuilderMesh>(), sceneNodes = new Map<string, string>();
  const materialNames = new Set<string>(), componentFaceGroups = new Map<string, Dict[]>();
  let nodes = 0;
  for (const key of [...meshes.keys()].sort(compareCodePoints)) {
    const parts = got(meshes, key);
    const component = options.names?.get(key) ?? key, base = sani(component), product = products?.[key];
    const finishes = product?.library ? { materials: product.finishes } : sourceData;
    parts.forEach((part, index) => {
      const materialName = appearance.resolveName(part.appearance, finishes), geometry = builderMesh(part, componentMaterial(part, materialName, finishes));
      if (materialName) materialNames.add(materialName);
      const node = parts.length === 1 ? base : `${base}--${index}`;
      if (node === 'world') notSupported('a component whose node name is "world"');
      const geomName = uniqueName(node, geometryMap, new Map());
      geometryMap.set(geomName, geometry);
      sceneNodes.set(node, geomName);
      const list = componentFaceGroups.get(component) ?? [];
      list.push({ mesh: index, triangles: faceCount(geometry), groups: surfaceFaceGroups(geometry) });
      componentFaceGroups.set(component, list);
      nodes += 1;
    });
  }
  const output = joinPath(directory, 'shared.glb');
  writeBytes(output, exportGlb(geometryMap, sceneNodes));
  writeBytes(joinPath(directory, 'face_groups.components.json'),
    Buffer.from(dumps({ format: 'monolith-face-group-components-v1', components: objectFrom(componentFaceGroups) }, { indent: 2, ensureAscii: false }) + '\n', 'utf-8'));
  const report: GeometryReport = {
    nodes, components: meshes.size, normalizedMaterials: 0, materials: materialNames.size,
    unknownMaterials: 0, fusionAppearances: Boolean(sourceData), output,
  };
  (options.log ?? (line => process.stdout.write(line + '\n')))(`geometry: ${report.nodes} nodes, ${report.components} components -> ${report.output}`);
  return report;
}

export function main(): number {
  const meshes = path.join(REBUILD, MESHES_FILE);
  if (!fs.existsSync(meshes)) {
    process.stderr.write(`missing ${meshes}\n`);
    return 1;
  }
  const appearances = path.join(REBUILD, 'appearances.json');
  buildGeometry(readComponentMeshes(REBUILD), fs.existsSync(appearances) ? appearances : null);
  return 0;
}

if (import.meta.main) process.exitCode = main();
