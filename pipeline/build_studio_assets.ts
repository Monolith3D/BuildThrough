import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as appearance from './fusion_appearance_source.ts';
import { uniqueName } from '../server/glb.ts';
import { FileNotFoundError, InputError, MissingKeyError, OperationError } from '../server/errors.ts';
import { compareCodePoints, numberFrom } from '../server/json_value.ts';
import { splitLines, splitWords, trimText } from '../server/text.ts';
import { JsonFloat, dumps, isNumber, numberValue, objectFrom, parse } from '../server/storage_json.ts';
import { WINDOWS, isDir, isFile, pathKey, readBytes, writeBytes } from '../server/files.ts';
import { at, f64At, got, must, numAt, u32At } from '../server/checked.ts';

type Dict = Record<string, unknown>;

function rowAt(rows: readonly number[][], index: number): number[] {
  const row = rows[index];
  if (row === undefined) throw new RangeError(`index ${index} out of range (length ${rows.length})`);
  return row;
}

export const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REBUILD = path.join(HERE, 'pipeline', '_work');

class NotSupportedError extends OperationError {}

function notSupported(what: string): never {
  throw new NotSupportedError(`build_studio_assets.ts does not support ${what}`);
}

export function sani(value: string): string {
  return value.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function joinPath(directory: string, name: string): string {
  if (!directory) return name;
  const seps = WINDOWS ? '\\/' : '/';
  if (path.isAbsolute(name)) return name;
  return seps.includes(directory.charAt(directory.length - 1)) ? directory + name : directory + path.sep + name;
}

const DEFAULT_COLOR: readonly number[] = [102, 102, 102, 255];

function rint(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

type ColorInput = null | number | JsonFloat | readonly unknown[] | Uint8Array;

function toRgba(colors: ColorInput): Uint8Array {
  if (colors === null) return Uint8Array.from(DEFAULT_COLOR);
  if (colors instanceof Uint8Array) {
    if (colors.length === 3) return Uint8Array.from([...colors, 255]);
    if (colors.length === 4) return Uint8Array.from(colors);
    throw new InputError('Colors not of appropriate shape!');
  }
  if (typeof colors === 'number' || colors instanceof JsonFloat) {
    if (numberValue(colors) === 0) return Uint8Array.from(DEFAULT_COLOR);
    throw new InputError('Colors not of appropriate shape!');
  }
  const values = colors.map(value => {
    if (typeof value === 'boolean') return { value: value ? 1 : 0, float: false };
    if (!isNumber(value)) notSupported('a non-numeric colour value');
    return { value: numberValue(value), float: value instanceof JsonFloat || !Number.isInteger(numberValue(value)) };
  });
  if (values.length !== 3 && values.length !== 4) throw new InputError('Colors not of appropriate shape!');
  const floating = values.some(item => item.float);
  let out: number[];
  if (floating) {
    out = values.map(({ value }) => rint(Math.min(Math.max((Number.isFinite(value) ? value : 0) * 255, 0), 255)));
    if (out.length === 3) out.push(255);
  } else {
    out = values.map(({ value }) => value);
    if (out.length === 3) out.push(255);
  }
  return Uint8Array.from(out.map(value => ((value % 256) + 256) % 256));
}

class SimpleMaterial {
  readonly kind = 'simple';
  name: string | null;
  ambient: Uint8Array;
  diffuse: Uint8Array;
  specular: Uint8Array;
  glossiness: number;
  constructor(entry: { name: string | null; ambient?: ColorInput; diffuse?: ColorInput; specular?: ColorInput; glossiness?: unknown }) {
    this.name = entry.name;
    this.ambient = toRgba(entry.ambient ?? null);
    this.diffuse = toRgba(entry.diffuse ?? null);
    this.specular = toRgba(entry.specular ?? null);
    const gloss = entry.glossiness;
    if (gloss === undefined || gloss === null) this.glossiness = 1.0;
    else if (Array.isArray(gloss)) throw new TypeError('float() argument must be a string or a real number, not \'list\'');
    else this.glossiness = numberFrom(gloss);
  }

  toPbr(): PbrMaterial {
    const roughness = Math.pow(2 / (this.glossiness + 2), 1.0 / 4.0);
    return new PbrMaterial({ roughnessFactor: roughness, baseColorFactor: this.diffuse });
  }

  hashKey(): string {
    const parts = [hex(this.ambient), hex(this.diffuse), hex(this.specular)];
    const counted = new Map<string, number>();
    for (const part of parts) counted.set(part, (counted.get(part) ?? 0) + 1);
    const kept = [...counted].filter(([, count]) => count % 2 === 1).map(([part]) => 'b:' + part).sort();
    const gloss = Math.trunc(this.glossiness * 1000);
    if (gloss !== 0) kept.push('g:' + gloss);
    return 'simple|' + kept.join(',');
  }
}

function hex(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('hex');
}

class PbrMaterial {
  readonly kind = 'pbr';
  readonly data = new Map<string, Uint8Array | number | boolean | string>();
  constructor(options: { name?: string | null; baseColorFactor?: ColorInput; metallicFactor?: unknown; roughnessFactor?: unknown }) {
    if (options.baseColorFactor !== undefined && options.baseColorFactor !== null) this.data.set('baseColorFactor', toRgba(options.baseColorFactor));
    if (options.metallicFactor !== undefined && options.metallicFactor !== null) this.data.set('metallicFactor', numberFrom(options.metallicFactor));
    if (options.roughnessFactor !== undefined && options.roughnessFactor !== null) this.data.set('roughnessFactor', numberFrom(options.roughnessFactor));
    this.data.set('doubleSided', false);
    if (options.name !== undefined && options.name !== null) this.data.set('name', options.name);
  }

  get name(): string | null {
    const value = this.data.get('name');
    return typeof value === 'string' ? value : null;
  }

  set name(value: string | null) {
    if (value === null) this.data.delete('name');
    else this.data.set('name', value);
  }

  hashKey(): string {
    const chunks: Buffer[] = [];
    for (const value of this.data.values()) {
      if (value instanceof Uint8Array) chunks.push(Buffer.from(value));
      else if (typeof value === 'number') {
        const buffer = Buffer.alloc(8);
        buffer.writeDoubleLE(value);
        chunks.push(buffer);
      } else if (typeof value === 'boolean') chunks.push(Buffer.from([value ? 1 : 0]));
      else {
        const points = Array.from(value, char => must(char.codePointAt(0), 'code point'));
        const buffer = Buffer.alloc(points.length * 4);
        points.forEach((point, index) => buffer.writeUInt32LE(point, index * 4));
        chunks.push(buffer);
      }
    }
    return 'pbr|' + Buffer.concat(chunks).toString('hex');
  }
}

export type Material = SimpleMaterial | PbrMaterial;

export interface BuilderMesh {
  vertices: Float64Array;
  faces: Uint32Array;
  vertexNormals: Float64Array | null;
  uv: Float64Array | null;
  material: Material | null;
  textured: boolean;
}

export function faceCount(mesh: BuilderMesh): number {
  return mesh.faces.length / 3;
}

function applyScale(mesh: BuilderMesh, factor: number): BuilderMesh {
  if (Math.abs(factor - 1) < 1e-8) return mesh;
  const vertices = mesh.vertices;
  for (let index = 0; index < vertices.length; index += 1) vertices[index] = f64At(vertices, index) * factor + 0;
  if (mesh.vertexNormals !== null) mesh.vertexNormals = unitizeRows(scaleRows(mesh.vertexNormals, factor));
  return mesh;
}

function scaleRows(rows: Float64Array, factor: number): Float64Array {
  const out = new Float64Array(rows.length);
  for (let index = 0; index < rows.length; index += 1) out[index] = f64At(rows, index) * factor + 0;
  return out;
}

function find(text: string, sub: string, start = 0, end = text.length): number {
  const index = text.indexOf(sub, start);
  return index >= 0 && index + sub.length <= end ? index : -1;
}

const FLOAT_TOKEN = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const INT_TOKEN = /^[+-]?\d+$/;

function parseFloats(text: string): number[] {
  return splitWords(text).map(token => {
    if (FLOAT_TOKEN.test(token)) return Number(token);
    const lower = token.toLowerCase();
    if (/^[+-]?(inf|infinity)$/.test(lower)) return lower.startsWith('-') ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(lower)) return NaN;
    return notSupported(`the OBJ number ${JSON.stringify(token)}`);
  });
}

function parseInts(text: string): number[] {
  return splitWords(text).map(token => {
    if (!INT_TOKEN.test(token)) notSupported(`the OBJ face index ${JSON.stringify(token)}`);
    return Number(token);
  });
}

function integerToken(token: string): number | null {
  const text = trimText(token).replace(/(?<=\d)_(?=\d)/g, '');
  return INT_TOKEN.test(text) ? Number(text) : null;
}

interface Rows { data: Float64Array; width: number; count: number }

function parseVertices(text: string): { v: Rows | null; vn: Rows | null; vt: Rows | null } {
  const keys = ['v', 'vt', 'vn'] as const;
  const starts = new Map(keys.map(key => [key, text.indexOf(`\n${key} `)] as const));
  if (![...starts.values()].some(value => value >= 0)) return { v: null, vn: null, vt: null };
  const ends: number[] = [];
  for (const key of keys) {
    if (got(starts, key) < 0) continue;
    ends.push(text.indexOf('\n', text.lastIndexOf(`\n${key} `) + 2 + key.length));
  }
  const start = Math.min(...[...starts.values()].filter(value => value >= 0));
  const end = Math.max(...ends.filter(value => value >= 0));
  const chunk = text.slice(start, end).split('+e').join('e').split('-e').join('e');
  const result = new Map<string, Rows>();
  for (const key of keys) {
    if (got(starts, key) < 0) continue;
    const values = chunk.split(`\n${key} `).slice(1).map(item => {
      const cut = item.indexOf('\n');
      return cut >= 0 ? item.slice(0, cut) : item;
    });
    const perRow = splitWords(at(values, 0)).length;
    const flat = parseFloats(values.join(' '));
    if (flat.length === values.length * perRow) {
      result.set(key, { data: Float64Array.from(flat), width: perRow, count: values.length });
    } else {
      const lines: string[][] = [];
      for (const value of values) for (const line of splitLines(value)) lines.push(splitWords(trimText(line)));
      const count = Math.min(...lines.map(line => line.length));
      const data = new Float64Array(lines.length * count);
      lines.forEach((line, row) => line.slice(0, count).forEach((token, column) => { data[row * count + column] = numberFrom(token); }));
      result.set(key, { data, width: count, count: lines.length });
    }
  }
  let v = result.get('v') ?? null;
  if (v && v.width >= 6) notSupported('OBJ vertex colours');
  if (v && v.width > 3) v = columns(v, 3);
  let vt = result.get('vt') ?? null;
  if (vt) vt = columns(vt, 2);
  return { v, vn: result.get('vn') ?? null, vt };
}

function columns(rows: Rows, width: number): Rows {
  if (rows.width === width) return rows;
  const kept = Math.min(width, rows.width);
  const data = new Float64Array(rows.count * kept);
  for (let row = 0; row < rows.count; row += 1) for (let column = 0; column < kept; column += 1) data[row * kept + column] = f64At(rows.data, row * rows.width + column);
  return { data, width: kept, count: rows.count };
}

interface FaceTuple { material: string | null; object: string | null; group: string | null; chunk: string }

function preprocessFaces(text: string): FaceTuple[] {
  const starters = ['\nusemtl ', '\no ', '\nf ', '\ng ', '\ns '];
  let fStart = text.length;
  for (const starter of starters) {
    const search = find(text, starter, 0, fStart);
    if (search >= 0 && search < fStart) fStart = search;
  }
  const fEnd = text.indexOf('\n', text.lastIndexOf('\nf ') + 3);
  const fChunk = fEnd >= 0 ? text.slice(fStart, Math.max(fStart, fEnd)) : text.slice(fStart);
  const splits = new Set<number>([0, fChunk.length]);
  for (let index = fChunk.indexOf('usemtl '); index >= 0; index = fChunk.indexOf('usemtl ', index + 7)) splits.add(index);
  const ordered = [...splits].sort((a, b) => a - b);
  let currentObject: string | null = null;
  let currentMaterial: string | null = null;
  let currentGroup: string | null = null;
  const tuples: FaceTuple[] = [];
  for (let index = 0; index + 1 < ordered.length; index += 1) {
    let chunk = trimText(fChunk.slice(ordered[index], ordered[index + 1])) + '\n';
    const head = (): string => {
      const cut = chunk.indexOf('\n');
      const line = chunk.slice(0, cut);
      chunk = chunk.slice(cut + 1);
      return line;
    };
    if (chunk.startsWith('o ')) currentObject = trimText(head().slice(2));
    else if (chunk.startsWith('usemtl')) currentMaterial = trimText(head().slice(6));
    else if (chunk.startsWith('g ')) currentGroup = trimText(head().slice(2));
    if (chunk.startsWith('f ') || chunk.includes('\nf')) tuples.push({ material: currentMaterial, object: currentObject, group: currentGroup, chunk });
  }
  return tuples;
}

function groupByMaterial(tuples: FaceTuple[]): FaceTuple[] {
  const grouped = new Map<string, { material: string | null; object: string | null; group: string | null; chunks: string[] }>();
  for (const tuple of tuples) {
    const key = tuple.material === null ? '\u0000none' : 'm:' + tuple.material;
    const entry = grouped.get(key) ?? { material: null, object: null, group: null, chunks: [] };
    entry.material = tuple.material;
    entry.object = tuple.object;
    entry.group = tuple.group;
    entry.chunks.push(tuple.chunk);
    grouped.set(key, entry);
  }
  return [...grouped.values()].map(entry => ({ material: entry.material, object: entry.object, group: entry.group, chunk: entry.chunks.join('\n') }));
}

function faceLines(chunk: string): string[] {
  const starts: number[] = [];
  for (let index = 0; index < chunk.length; index += 1) {
    if (chunk[index] === 'f' && (index === 0 || chunk[index - 1] === '\n')) starts.push(index);
  }
  return starts.map((start, position) => {
    const piece = chunk.slice(start + 1, starts[position + 1] ?? chunk.length);
    const cut = piece.indexOf('\n');
    return trimText(cut >= 0 ? piece.slice(0, cut) : piece);
  });
}

interface ParsedFaces { faces: number[]; tex: number[] | null; norm: number[] | null }

function parseFacesVectorized(array: number[], columnCount: number, sampleLine: string): ParsedFaces {
  const groupCount = splitWords(trimText(sampleLine)).length;
  if (groupCount !== 3) notSupported('OBJ faces that are not triangles');
  if (array.length % columnCount !== 0) notSupported('ragged OBJ face data');
  const perRef = Math.trunc(columnCount / groupCount);
  const rows = array.length / columnCount;
  const take = (offset: number): number[] => {
    const out = new Array<number>(rows * 3);
    for (let row = 0; row < rows; row += 1) for (let corner = 0; corner < 3; corner += 1) out[row * 3 + corner] = numAt(array, row * columnCount + corner * perRef + offset);
    return out;
  };
  const faces = take(0);
  let tex: number[] | null = null, norm: number[] | null = null;
  if (columnCount === groupCount * 2) {
    const count = splitWords(sampleLine).map(part => part.replace(/^\/+|\/+$/g, '')).join('').split('/').length - 1;
    if (count === columnCount) norm = take(1);
    else if (count === Math.trunc(columnCount / 2)) tex = take(1);
  } else if (columnCount === groupCount * 3) {
    tex = take(1);
    norm = take(2);
  }
  return { faces, tex, norm };
}

function parseFacesFallback(lines: string[]): ParsedFaces {
  const v: number[] = [], vt: number[] = [], vn: number[] = [];
  for (const line of lines) {
    const first = at(trimText(line).split('\n'), 0);
    let split = splitWords(first);
    if (split.length === 3) {
    } else if (split.length === 4) {
      split = [at(split, 0), at(split, 1), at(split, 2), at(split, 2), at(split, 3), at(split, 0)];
    } else if (split.length > 4) {
      const collect: string[] = [];
      for (let index = 0; index < split.length - 2; index += 1) collect.push(at(split, 0), at(split, index + 1), at(split, index + 2));
      split = collect;
    } else {
      continue;
    }
    for (const reference of split) {
      const parts = reference.split('/');
      const vertex = integerToken(at(parts, 0));
      if (vertex === null) throw new InputError(`not an integer vertex index: ${JSON.stringify(parts[0])}`);
      v.push(vertex);
      const texture = parts.length > 1 ? integerToken(at(parts, 1)) : null;
      if (texture !== null) vt.push(texture);
      const normal = parts.length > 2 ? integerToken(at(parts, 2)) : null;
      if (normal !== null) vn.push(normal);
    }
  }
  if (v.length % 3 !== 0) throw new InputError('cannot reshape face indices');
  const oneBased = (values: number[]): number[] => values.map(value => (value > 0 ? value - 1 : value));
  return {
    faces: oneBased(v),
    tex: vt.length === v.length ? oneBased(vt) : null,
    norm: vn.length === v.length ? oneBased(vn) : null,
  };
}

function argsortStable(values: number[]): number[] {
  return values.map((_, index) => index).sort((a, b) => (numAt(values, a) - numAt(values, b)) || a - b);
}

function unmergeFaces(faces: number[], args: number[][]): { faces: number[]; masks: number[][] } {
  const stack = [faces, ...args];
  const width = stack.length;
  const precision = Math.floor(64 / width);
  const threshold = 2 ** (precision - 1) - 1;
  let low = Infinity, high = -Infinity;
  for (const column of stack) for (const value of column) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  if (!(width <= 4 && high < threshold && low > -threshold)) notSupported('OBJ indices too large for trimesh\'s packed row hashing');
  const first = new Map<string, number>();
  const rowId = new Array<number>(faces.length);
  const uniqueRows: number[][] = [];
  for (let index = 0; index < faces.length; index += 1) {
    const row = stack.map(column => numAt(column, index));
    const key = row.join(',');
    let id = first.get(key);
    if (id === undefined) {
      id = uniqueRows.length;
      first.set(key, id);
      uniqueRows.push(row);
    }
    rowId[index] = id;
  }
  const byKey = uniqueRows.map((_, index) => index).sort((a, b) => {
    const left = rowAt(uniqueRows, a), right = rowAt(uniqueRows, b);
    for (let column = width - 1; column >= 0; column -= 1) {
      const diff = numAt(left, column) - numAt(right, column);
      if (diff) return diff;
    }
    return 0;
  });
  const sortedPosition = new Array<number>(uniqueRows.length);
  byKey.forEach((id, position) => { sortedPosition[id] = position; });
  const pairs = byKey.map(id => rowAt(uniqueRows, id));
  const order = argsortStable(pairs.map(row => numAt(row, 0)));
  const remap = new Array<number>(order.length);
  order.forEach((source, position) => { remap[source] = position; });
  const newFaces = rowId.map(id => numAt(remap, numAt(sortedPosition, id)));
  const masks = stack.map((_, column) => order.map(source => numAt(rowAt(pairs, source), column)));
  return { faces: newFaces, masks };
}

function gatherRows(rows: Rows, indices: readonly number[]): Float64Array | null {
  const out = new Float64Array(indices.length * rows.width);
  for (let index = 0; index < indices.length; index += 1) {
    let source = numAt(indices, index);
    if (source < 0) source += rows.count;
    if (source < 0 || source >= rows.count) return null;
    for (let column = 0; column < rows.width; column += 1) out[index * rows.width + column] = f64At(rows.data, source * rows.width + column);
  }
  return out;
}

const RESERVED_MTL_KEYS = new Set(['name', 'image', 'diffuse', 'ambient', 'specular', 'glossiness']);

function loadMaterials(text: string, parent: string): Map<string, SimpleMaterial> {
  const position = text.indexOf('mtllib');
  if (position < 0) return new Map();
  const mtlPath = trimText(text.slice(position + 6, text.indexOf('\n', position)));
  const candidates = [
    path.resolve(parent, trimText(mtlPath)),
    path.resolve(parent, trimText(mtlPath).replace(/^\/+/, '')),
    path.resolve(parent, path.basename(mtlPath)),
  ];
  const chosen = candidates.find(candidate => fs.existsSync(candidate));
  if (chosen === undefined || !isFile(chosen)) return new Map();
  const mtl = decodeText(readBytes(chosen));
  const mapped: Record<string, 'diffuse' | 'ambient' | 'specular' | 'glossiness'> = { kd: 'diffuse', ka: 'ambient', ks: 'specular', ns: 'glossiness' };
  const entries = new Map<string, Dict>();
  let material: Dict | null = null;
  for (const line of splitLines(trimText(mtl))) {
    const split = splitWords(trimText(line));
    if (split.length <= 1) continue;
    const key = at(split, 0).toLowerCase();
    if (key === 'newmtl') {
      if (material !== null) entries.set(material.name as string, material);
      material = { name: split.slice(1).join(' ') };
    } else if (key === 'map_kd') {
      const index = line.toLowerCase().indexOf('map_kd') + 6;
      const fileName = trimText(line.slice(index));
      const texture = [path.resolve(chosen, '..', fileName), path.resolve(chosen, '..', fileName.replace(/^\/+/, '')), path.resolve(chosen, '..', path.basename(fileName))];
      if (texture.some(candidate => fs.existsSync(candidate))) notSupported('MTL texture images (map_Kd)');
    } else if (RESERVED_MTL_KEYS.has(key)) {
      notSupported(`the MTL key ${JSON.stringify(key)} (trimesh passes it as a material argument)`);
    } else if (key in mapped) {
      const values: number[] = [];
      let ok = true;
      for (const token of split.slice(1)) {
        try {
          values.push(numberFrom(token));
        } catch {
          ok = false;
          break;
        }
      }
      if (ok && material !== null) {
        const value: number | number[] = values.length === 1 ? numAt(values, 0) : values;
        material[mapped[key] as string] = value;
      }
    }
  }
  if (material !== null) entries.set(material.name as string, material);
  const out = new Map<string, SimpleMaterial>();
  try {
    for (const [name, entry] of entries) {
      out.set(name, new SimpleMaterial({
        name: entry.name as string,
        ambient: asColor(entry.ambient),
        diffuse: asColor(entry.diffuse),
        specular: asColor(entry.specular),
        glossiness: entry.glossiness,
      }));
    }
  } catch {
    return new Map();
  }
  return out;
}

function asColor(value: unknown): ColorInput {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return Number.isInteger(value) ? new JsonFloat(value) : value;
  if (Array.isArray(value)) return value.map(item => new JsonFloat(item as number));
  return null;
}

function decodeText(data: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return notSupported('OBJ or MTL text that is not UTF-8');
  }
}

function loadObj(file: string): [string, BuilderMesh][] {
  if (path.extname(file).toLowerCase() !== '.obj') notSupported(`a component file that is not OBJ: ${file}`);
  let text = decodeText(readBytes(file));
  text = `\n${trimText(text).split('\r\n').join('\n')}\n`;
  text = text.split('\\\n').join('');
  const materials = loadMaterials(text, path.dirname(path.resolve(file)));
  const { v, vn, vt } = parseVertices(text);
  let tuples = preprocessFaces(text);
  tuples = groupByMaterial(tuples);
  if (!tuples.length && v !== null) notSupported('OBJ point clouds');
  const geometry = new Map<string, BuilderMesh>();
  for (;;) {
    const tuple = tuples.pop();
    if (tuple === undefined) break;
    const { material, object, chunk } = tuple;
    const lines = faceLines(chunk);
    const columnCount = splitWords(at(lines, 0).replace(/\//g, ' ')).length;
    const flat = lines.every(line => splitWords(line.replace(/\//g, ' ')).length === columnCount);
    let parsed: ParsedFaces;
    if (flat) {
      const array = parseInts(lines.join(' ').replace(/\//g, ' ')).map(value => (value > 0 ? value - 1 : value));
      parsed = parseFacesVectorized(array, columnCount, at(lines, 0));
    } else {
      parsed = parseFacesFallback(lines);
    }
    if (v === null) throw new TypeError('OBJ faces without vertices');
    const { faces, tex, norm } = parsed;
    if (faces.some(value => value < 0) || (tex ?? []).some(value => value < 0) || (norm ?? []).some(value => value < 0)) {
      notSupported('relative (negative) OBJ indices');
    }

    let name: string;
    if (materials.size > 1 && material !== null) name = material;
    else if (object !== null) name = object;
    else name = path.basename(file);
    name = uniqueName(name, geometry, new Map());

    let vertexIndex: number[];
    let newFaces: number[];
    let uv: Float64Array | null = null;
    let normalIndex: number[] | null = null;
    if (tex !== null) {
      let masks: number[][];
      if (norm !== null && norm.length === faces.length) {
        ({ faces: newFaces, masks } = unmergeFaces(faces, [tex, norm]));
        normalIndex = at(masks, 2);
      } else {
        ({ faces: newFaces, masks } = unmergeFaces(faces, [tex]));
      }
      vertexIndex = at(masks, 0);
      uv = vt === null ? null : gatherRows(vt, at(masks, 1));
    } else if (vn !== null && norm !== null && norm.length === faces.length) {
      let masks: number[][];
      ({ faces: newFaces, masks } = unmergeFaces(faces, [norm]));
      vertexIndex = at(masks, 0);
      normalIndex = at(masks, 1);
    } else {
      const used = new Uint8Array(v.count);
      for (const value of faces) {
        if (value >= v.count) throw new RangeError('OBJ face index out of bounds');
        used[value] = 1;
      }
      const inverse = new Array<number>(v.count).fill(0);
      vertexIndex = [];
      for (let index = 0; index < v.count; index += 1) if (used[index]) { inverse[index] = vertexIndex.length; vertexIndex.push(index); }
      newFaces = faces.map(value => numAt(inverse, value));
    }
    const vertices = gatherRows(v, vertexIndex);
    if (vertices === null) throw new RangeError('OBJ face index out of bounds');
    let vertexNormals: Float64Array | null = null;
    if (normalIndex !== null && vn !== null) {
      const normals = gatherRows(vn, normalIndex);
      if (normals !== null && vn.width === 3) vertexNormals = normals;
    }
    let meshMaterial: SimpleMaterial | null = null;
    let textured = false;
    const namedMaterial = material !== null ? materials.get(material) : undefined;
    if (namedMaterial !== undefined) {
      meshMaterial = namedMaterial;
      textured = true;
    } else if (uv !== null && uv.length / 2 === vertexIndex.length) {
      notSupported('OBJ texture coordinates without a material (trimesh adds an image)');
    }
    if (uv !== null && vt !== null && vt.width !== 2) notSupported('one-column OBJ texture coordinates');
    geometry.set(name, {
      vertices,
      faces: Uint32Array.from(newFaces),
      vertexNormals,
      uv: textured ? uv : null,
      material: meshMaterial,
      textured,
    });
  }
  const loaded = [...geometry];
  if (loaded.length === 1) return [['component', at(loaded, 0)[1]]];
  return loaded;
}

export function loadComponent(component: string, objName: string, options: { root?: string | null } = {}): [string, BuilderMesh][] {
  const directory = options.root ?? REBUILD;
  const target = joinPath(joinPath(directory, 'components'), objName);
  if (fs.existsSync(target)) return loadObj(target);
  const componentsDir = joinPath(directory, 'components');
  const prefix = sani(component) + '__b';
  const matches = (name: string): boolean => {
    const text = WINDOWS ? pathKey(name) : name;
    const want = WINDOWS ? pathKey(prefix) : prefix;
    return !name.startsWith('.') && text.startsWith(want) && text.endsWith('.obj') && text.length >= want.length + 4;
  };
  const bodyPaths = isDir(componentsDir)
    ? fs.readdirSync(componentsDir).filter(matches).map(name => joinPath(componentsDir, name)).sort(compareCodePoints)
    : [];
  if (!bodyPaths.length) throw new FileNotFoundError(`missing component OBJ: ${objName}`);
  const geometries: [string, BuilderMesh][] = [];
  for (const bodyPath of bodyPaths) geometries.push(...loadObj(bodyPath));
  return geometries;
}

function preserveMaterialIdentity(geometry: BuilderMesh, appearanceSource: Dict | null = null): string {
  let material = geometry.material;
  const name = appearance.resolveName(material ? material.name : null, appearanceSource);
  if (!name) return '';
  const pbr = appearance.pbrForName(name, appearanceSource);
  if (pbr && Object.keys(pbr).length) {
    for (const key of ['baseColorFactor', 'metallicFactor', 'roughnessFactor']) {
      if (!Object.prototype.hasOwnProperty.call(pbr, key)) throw new MissingKeyError(key);
    }
    material = new PbrMaterial({
      name,
      baseColorFactor: pbr.baseColorFactor as ColorInput,
      metallicFactor: pbr.metallicFactor,
      roughnessFactor: pbr.roughnessFactor,
    });
    geometry.material = material;
  } else if (material instanceof SimpleMaterial) {
    material = material.toPbr();
    geometry.material = material;
  } else if (material === null) {
    throw new TypeError('the mesh has no material to name');
  }
  geometry.textured = true;
  material.name = name;
  return name;
}

function faceNormals(mesh: BuilderMesh): Float64Array {
  const { vertices, faces } = mesh;
  const count = faces.length / 3;
  const normals = new Float64Array(count * 3);
  for (let face = 0; face < count; face += 1) {
    const a = u32At(faces, face * 3) * 3, b = u32At(faces, face * 3 + 1) * 3, c = u32At(faces, face * 3 + 2) * 3;
    const ax = f64At(vertices, a), ay = f64At(vertices, a + 1), az = f64At(vertices, a + 2);
    const bx = f64At(vertices, b), by = f64At(vertices, b + 1), bz = f64At(vertices, b + 2);
    const cx = f64At(vertices, c), cy = f64At(vertices, c + 1), cz = f64At(vertices, c + 2);
    const a0 = bx - ax;
    const a1 = by - ay;
    const a2 = bz - az;
    const b0 = cx - bx;
    const b1 = cy - by;
    const b2 = cz - bz;
    const x = a1 * b2 - a2 * b1;
    const y = a2 * b0 - a0 * b2;
    const z = a0 * b1 - a1 * b0;
    const norm = Math.sqrt((x * x + y * y) + z * z);
    if (norm > 1e-13) {
      const inverse = 1 / norm;
      normals[face * 3] = x * inverse;
      normals[face * 3 + 1] = y * inverse;
      normals[face * 3 + 2] = z * inverse;
    }
  }
  return normals;
}

export function surfaceFaceGroups(geometry: BuilderMesh, maxAngleDegrees = 12.0): number[][] {
  const faceTotal = geometry.faces.length / 3;
  if (faceTotal <= 0) return [];
  const parent = Array.from({ length: faceTotal }, (_, index) => index);
  const findRoot = (start: number): number => {
    let value = start;
    for (;;) {
      const up = numAt(parent, value);
      if (up === value) return value;
      const grand = numAt(parent, up);
      parent[value] = grand;
      value = grand;
    }
  };
  const faces = geometry.faces;
  const edgeFaces = new Map<number, number[]>();
  const stride = geometry.vertices.length / 3 + 1;
  for (let face = 0; face < faceTotal; face += 1) {
    for (const [p, q] of [[0, 1], [1, 2], [2, 0]] as const) {
      const u = u32At(faces, face * 3 + p), w = u32At(faces, face * 3 + q);
      const key = Math.min(u, w) * stride + Math.max(u, w);
      const list = edgeFaces.get(key);
      if (list) list.push(face);
      else edgeFaces.set(key, [face]);
    }
  }
  const normals = faceNormals(geometry);
  const limit = maxAngleDegrees * (Math.PI / 180.0);
  for (const list of edgeFaces.values()) {
    if (list.length !== 2) continue;
    const left = numAt(list, 0), right = numAt(list, 1);
    if (left === right) continue;
    const dot = (f64At(normals, left * 3) * f64At(normals, right * 3) + f64At(normals, left * 3 + 1) * f64At(normals, right * 3 + 1))
      + f64At(normals, left * 3 + 2) * f64At(normals, right * 3 + 2);
    const angle = Math.abs(Math.acos(Math.min(Math.max(dot, -1.0), 1.0)));
    if (Number.isFinite(angle) && angle <= limit) {
      const a = findRoot(left), b = findRoot(right);
      if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    }
  }
  const buckets = new Map<number, number[]>();
  for (let face = 0; face < faceTotal; face += 1) {
    const root = findRoot(face);
    const bucket = buckets.get(root);
    if (bucket) bucket.push(face);
    else buckets.set(root, [face]);
  }
  return [...buckets.values()].sort((a, b) => (numAt(a, 0) - numAt(b, 0)) || a.length - b.length);
}

interface SceneGeometry { name: string; mesh: BuilderMesh }

class Scene {
  readonly geometry = new Map<string, BuilderMesh>();
  readonly nodes = new Map<string, string>();

  addGeometry(mesh: BuilderMesh, nodeName: string, geomName: string): void {
    const name = uniqueName(geomName, this.geometry, new Map());
    this.geometry.set(name, mesh);
    if (nodeName === 'world') notSupported('a component whose node name is "world"');
    this.nodes.set(nodeName, name);
  }

  entries(): SceneGeometry[] {
    return [...this.geometry].map(([name, mesh]) => ({ name, mesh }));
  }
}

function float32Bytes(values: Float64Array): Buffer {
  const out = Buffer.alloc(values.length * 4);
  for (let index = 0; index < values.length; index += 1) out.writeFloatLE(f64At(values, index), index * 4);
  return out;
}

function uint32Bytes(values: Uint32Array): Buffer {
  const out = Buffer.alloc(values.length * 4);
  for (let index = 0; index < values.length; index += 1) out.writeUInt32LE(u32At(values, index), index * 4);
  return out;
}

function bytePad(data: Buffer): Buffer {
  const remainder = data.length % 4;
  return remainder ? Buffer.concat([data, Buffer.alloc(4 - remainder, 0x20)]) : data;
}

class GltfWriter {
  readonly accessors: Dict[] = [];
  readonly accessorKeys = new Map<string, number>();
  readonly buffers: Buffer[] = [];
  readonly bufferKeys = new Map<string, number>();
  readonly materials: Dict[] = [];
  readonly materialKeys = new Map<string, number>();
  readonly meshes: Dict[] = [];

  dataAppend(blob: Dict, data: Buffer, kind: 'uint32' | 'float32', width: number, source: Float64Array | Uint32Array): number {
    const hashed = crypto.createHash('sha256').update(data).digest('hex');
    let view = this.bufferKeys.get(hashed);
    if (view === undefined) {
      view = this.buffers.length;
      this.buffers.push(bytePad(data));
      this.bufferKeys.set(hashed, view);
    }
    blob.bufferView = view;
    const key = JSON.stringify(Object.entries(blob)) + '|' + hashed;
    const known = this.accessorKeys.get(key);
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
      const high: number[] = [], low: number[] = [];
      for (let column = 0; column < width; column += 1) {
        let top = Math.fround(f64At(floats, column)), bottom = top;
        for (let row = 1; row < rows; row += 1) {
          const value = Math.fround(f64At(floats, row * width + column));
          if (value > top || Number.isNaN(value)) top = value;
          if (value < bottom || Number.isNaN(value)) bottom = value;
        }
        high.push(top);
        low.push(bottom);
      }
      blob.max = high.map(value => new JsonFloat(value));
      blob.min = low.map(value => new JsonFloat(value));
    }
    const index = this.accessors.length;
    this.accessors.push(blob);
    this.accessorKeys.set(key, index);
    return index;
  }

  appendMaterial(material: Material): number {
    const hashed = material.hashKey();
    const known = this.materialKeys.get(hashed);
    if (known !== undefined) return known;
    const asPbr = material instanceof SimpleMaterial ? material.toPbr() : material;
    const pbr: Dict = {};
    const result: Dict = { pbrMetallicRoughness: pbr };
    const color = asPbr.data.get('baseColorFactor');
    const name = asPbr.data.get('name');
    const metallic = asPbr.data.get('metallicFactor');
    const roughness = asPbr.data.get('roughnessFactor');
    if (typeof name === 'string') result.name = name;
    result.doubleSided = asPbr.data.get('doubleSided');
    if (color instanceof Uint8Array) pbr.baseColorFactor = Array.from(color, value => new JsonFloat(value / 255));
    if (typeof roughness === 'number') pbr.roughnessFactor = new JsonFloat(roughness);
    if (typeof metallic === 'number') pbr.metallicFactor = new JsonFloat(metallic);
    if (!Object.keys(pbr).length) delete result.pbrMetallicRoughness;
    const index = this.materials.length;
    this.materials.push(result);
    this.materialKeys.set(hashed, index);
    return index;
  }

  appendMesh(mesh: BuilderMesh, name: string): boolean {
    if (!mesh.faces.length || !mesh.vertices.length) return false;
    const accFace = this.dataAppend({ componentType: 5125, type: 'SCALAR' }, uint32Bytes(mesh.faces), 'uint32', 1, mesh.faces);
    const accVertex = this.dataAppend({ componentType: 5126, type: 'VEC3', byteOffset: 0 }, float32Bytes(mesh.vertices), 'float32', 3, mesh.vertices);
    const attributes: Dict = { POSITION: accVertex };
    const primitive: Dict = { attributes, indices: accFace, mode: 4 };
    const current: Dict = { name, extras: {}, primitives: [primitive] };
    if (mesh.textured && mesh.material) {
      const materialIndex = this.appendMaterial(mesh.material);
      const vertexCount = mesh.vertices.length / 3;
      if (mesh.uv !== null && mesh.uv.length / 2 === vertexCount) {
        const uv = Float64Array.from(mesh.uv);
        for (let index = 1; index < uv.length; index += 2) uv[index] = 1.0 - f64At(uv, index);
        attributes.TEXCOORD_0 = this.dataAppend({ componentType: 5126, type: 'VEC2', byteOffset: 0 }, float32Bytes(uv), 'float32', 2, uv);
      }
      primitive.material = materialIndex;
    }
    if (mesh.vertexNormals !== null) {
      const normals = unitizeRows(mesh.vertexNormals);
      attributes.NORMAL = this.dataAppend(
        { componentType: 5126, count: mesh.vertices.length / 3, type: 'VEC3', byteOffset: 0 },
        float32Bytes(normals), 'float32', 3, normals,
      );
    }
    this.meshes.push(current);
    return true;
  }
}

function unitizeRows(vectors: Float64Array): Float64Array {
  const out = new Float64Array(vectors.length);
  for (let index = 0; index < vectors.length; index += 3) {
    const x = f64At(vectors, index), y = f64At(vectors, index + 1), z = f64At(vectors, index + 2);
    let norm = Math.sqrt((x * x + y * y) + z * z);
    if (norm > 1e-13) norm = 1 / norm;
    out[index] = x * norm;
    out[index + 1] = y * norm;
    out[index + 2] = z * norm;
  }
  return out;
}

function exportGlb(scene: Scene): Buffer {
  const writer = new GltfWriter();
  const meshIndex = new Map<string, number>();
  for (const { name, mesh } of scene.entries()) {
    if (writer.appendMesh(mesh, name)) meshIndex.set(name, writer.meshes.length - 1);
  }
  const world: Dict = { name: 'world' };
  const nodes: Dict[] = [world];
  if (scene.nodes.size) world.children = [...scene.nodes.keys()].map((_, index) => index + 1);
  for (const [node, geometryName] of scene.nodes) {
    const info: Dict = { name: node };
    const index = meshIndex.get(geometryName);
    if (index !== undefined) info.mesh = index;
    nodes.push(info);
  }
  const tree: Dict = {
    scene: 0,
    scenes: [{ nodes: [0] }],
    asset: { version: '2.0', generator: 'https://github.com/mikedh/trimesh' },
    accessors: writer.accessors,
    meshes: writer.meshes,
    images: [],
    textures: [],
    materials: writer.materials,
  };
  tree.nodes = nodes;
  for (const key of ['textures', 'materials', 'images', 'accessors', 'meshes']) {
    if (!(tree[key] as unknown[]).length) delete tree[key];
  }
  const bufferData = Buffer.concat(writer.buffers);
  if (bufferData.length > 0) {
    tree.buffers = [{ byteLength: bufferData.length }];
    let position = 0;
    tree.bufferViews = writer.buffers.map(item => {
      const view = { buffer: 0, byteOffset: position, byteLength: item.length };
      position += item.length;
      return view;
    });
  }
  let content = dumps(tree, { separators: [',', ':'] });
  content += ' '.repeat(4 - ((content.length + 20) % 4));
  const json = Buffer.from(content, 'utf-8');
  const header = Buffer.alloc(20);
  header.writeUInt32LE(1179937895, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(json.length + bufferData.length + 28, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(1313821514, 16);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bufferData.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, json, binHeader, bufferData]);
}

interface GeometryReport {
  nodes: number;
  components: number;
  normalizedMaterials: number;
  materials: number;
  unknownMaterials: number;
  fusionAppearances: boolean;
  output: string;
}

export function buildGeometry(
  objMap: Record<string, string>,
  appearanceSource: string | Dict | null = null,
  options: { root?: string | null; log?: (line: string) => void } = {},
): GeometryReport {
  const directory = options.root ?? REBUILD;
  const scene = new Scene();
  const sourceData = appearance.loadSource(appearanceSource);
  let nodes = 0;
  const materialNames = new Set<string>();
  const componentFaceGroups = new Map<string, Dict[]>();

  for (const component of Object.keys(objMap).sort(compareCodePoints)) {
    const geometries = loadComponent(component, must(objMap[component], `OBJ name of ${component}`), { root: directory });
    const base = sani(component);
    geometries.forEach(([, loaded], index) => {
      const geometry = applyScale(loaded, 10.0);
      const materialName = preserveMaterialIdentity(geometry, sourceData);
      if (materialName) materialNames.add(materialName);
      const node = geometries.length === 1 ? base : `${base}--${index}`;
      scene.addGeometry(geometry, node, node);
      const list = componentFaceGroups.get(component) ?? [];
      list.push({ mesh: index, triangles: faceCount(geometry), groups: surfaceFaceGroups(geometry) });
      componentFaceGroups.set(component, list);
      nodes += 1;
    });
  }

  const output = joinPath(directory, 'shared.glb');
  writeBytes(output, exportGlb(scene));
  const document = { format: 'monolith-face-group-components-v1', components: objectFrom(componentFaceGroups) };
  writeBytes(joinPath(directory, 'face_groups.components.json'), Buffer.from(dumps(document, { indent: 2, ensureAscii: false }) + '\n', 'utf-8'));
  const report: GeometryReport = {
    nodes,
    components: Object.keys(objMap).length,
    normalizedMaterials: 0,
    materials: materialNames.size,
    unknownMaterials: 0,
    fusionAppearances: Boolean(sourceData),
    output,
  };
  (options.log ?? (line => process.stdout.write(line + '\n')))(
    `geometry: ${report.nodes} nodes, ${report.components} components -> ${report.output}`,
  );
  return report;
}

export function main(): number {
  const mappingPath = path.join(REBUILD, 'comp_obj_map.json');
  if (!fs.existsSync(mappingPath)) {
    process.stderr.write(`missing ${mappingPath}\n`);
    return 1;
  }
  const objMap = parse(fs.readFileSync(mappingPath, 'utf-8')) as Record<string, string>;
  const appearances = path.join(REBUILD, 'appearances.json');
  buildGeometry(objMap, fs.existsSync(appearances) ? appearances : null);
  return 0;
}

if (import.meta.main) process.exitCode = main();
