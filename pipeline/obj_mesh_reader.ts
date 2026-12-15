import fs from 'node:fs';
import path from 'node:path';
import { at, f64At, got, i32At, numAt } from '../server/checked.ts';
import { InputError } from '../server/errors.ts';
import { readBytes } from '../server/files.ts';
import { compareCodePoints, numberFrom } from '../server/json_value.ts';
import { splitLines, splitWords, trimText } from '../server/text.ts';

export interface ObjMesh { name: string; vertices: Float64Array; faces: Int32Array }
export interface ParsedObjGroup {
  material: string | null;
  object: string | null;
  group: string | null
  vertices: Float64Array;
  faces: number[];
  vertexNormals: Float64Array | null;
  uv: Float64Array | null;
  vtWidth: number;
  vertexCount: number
}
export interface ObjParseOptions { extractUv?: boolean; strict?: boolean; onUnsupported?: (what: string) => never }
interface Rows { data: Float64Array; width: number; count: number }
interface FaceTuple {
  material: string | null;
  object: string | null;
  group: string | null;
  chunk: string
}
interface ParsedFaces { faces: number[]; tex: number[] | null; norm: number[] | null }

const FLOAT_TOKEN = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i, INT_TOKEN = /^[+-]?\d+$/;
const firstLine = (text: string): string => {
  const cut = text.indexOf('\n');
  return cut < 0 ? text : text.slice(0, cut);
};
const integerToken = (token: string): number | null => {
  const t = trimText(token).replace(/(?<=\d)_(?=\d)/g, '');
  return INT_TOKEN.test(t) ? Number(t) : null;
};

export function decodeObjText(bytes: Uint8Array, onUnsupported?: (what: string) => never): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: Boolean(onUnsupported) }).decode(bytes); }
  catch {
    return onUnsupported ? onUnsupported('OBJ or MTL text that is not UTF-8') : Buffer.from(bytes).toString('latin1');
  }
}

function parseFloats(text: string, onUnsupported?: (what: string) => never): number[] {
  return splitWords(text).map(token => {
    if (!onUnsupported || FLOAT_TOKEN.test(token)) return Number(token);
    const lower = token.toLowerCase();
    if (/^[+-]?(inf|infinity)$/.test(lower)) return lower.startsWith('-') ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(lower)) return NaN;
    return onUnsupported(`the OBJ number ${JSON.stringify(token)}`);
  });
}

function parseInts(text: string, onUnsupported?: (what: string) => never): number[] {
  return splitWords(text).map(token => {
    if (onUnsupported && !INT_TOKEN.test(token)) onUnsupported(`the OBJ face index ${JSON.stringify(token)}`);
    return Number(token);
  });
}

function columns(rows: Rows, width: number): Rows {
  if (rows.width === width) return rows;
  const kept = Math.min(width, rows.width);
  const data = new Float64Array(rows.count * kept);
  for (let row = 0; row < rows.count; row += 1) for (let col = 0; col < kept; col += 1) data[row * kept + col] = f64At(rows.data, row * rows.width + col);
  return { data, width: kept, count: rows.count };
}

function parseVertices(text: string, onUnsupported?: (what: string) => never): { v: Rows | null; vn: Rows | null; vt: Rows | null } {
  const keys = ['v', 'vt', 'vn'] as const;
  const starts = new Map(keys.map(k => [k, text.indexOf(`\n${k} `)] as const));
  const present = [...starts.values()].filter(v => v >= 0);
  if (!present.length) return { v: null, vn: null, vt: null };
  const ends = keys.filter(k => got(starts, k) >= 0).map(k => text.indexOf('\n', text.lastIndexOf(`\n${k} `) + 2 + k.length)).filter(v => v >= 0);
  const start = Math.min(...present), end = ends.length ? Math.max(...ends) : -1;
  const chunk = text.slice(start, end < 0 ? undefined : end).split('+e').join('e').split('-e').join('e');
  const result = new Map<string, Rows>();
  for (const key of keys) {
    if (got(starts, key) < 0) continue;
    const values = chunk.split(`\n${key} `).slice(1).map(firstLine);
    const perRow = splitWords(at(values, 0)).length;
    const flat = parseFloats(values.join(' '), onUnsupported);
    if (flat.length === values.length * perRow) result.set(key, { data: Float64Array.from(flat), width: perRow, count: values.length });
    else {
      const lines = values.flatMap(val => splitLines(val).map(l => splitWords(trimText(l))));
      const count = lines.reduce((low, l) => Math.min(low, l.length), Infinity);
      const data = new Float64Array(lines.length * count);
      lines.forEach((line, row) => line.slice(0, count).forEach((tok, col) => {
        data[row * count + col] = onUnsupported ? numberFrom(tok) : Number(tok);
      }));
      result.set(key, { data, width: count, count: lines.length });
    }
  }
  let v = result.get('v') ?? null, vt = result.get('vt') ?? null;
  if (v && v.width >= 6 && onUnsupported) onUnsupported('OBJ vertex colours');
  if (v && v.width > 3) v = columns(v, 3);
  if (vt) vt = columns(vt, 2);
  return { v, vn: result.get('vn') ?? null, vt };
}

function preprocessFaces(text: string): FaceTuple[] {
  let fStart = text.length;
  for (const starter of ['\nusemtl ', '\no ', '\nf ', '\ng ', '\ns ']) {
    const s = text.indexOf(starter);
    if (s >= 0 && s < fStart) fStart = s;
  }
  const fEnd = text.indexOf('\n', text.lastIndexOf('\nf ') + 3);
  const fChunk = fEnd >= 0 ? text.slice(fStart, Math.max(fStart, fEnd)) : text.slice(fStart);
  const splits = new Set<number>([0, fChunk.length]);
  for (let i = fChunk.indexOf('usemtl '); i >= 0; i = fChunk.indexOf('usemtl ', i + 7)) splits.add(i);
  const ordered = [...splits].sort((a, b) => a - b);
  let currentObject: string | null = null;
  let currentMaterial: string | null = null;
  let currentGroup: string | null = null;
  const grouped = new Map<string, { material: string | null; object: string | null; group: string | null; chunks: string[] }>();
  for (let i = 0; i + 1 < ordered.length; i += 1) {
    let chunk = trimText(fChunk.slice(ordered[i], ordered[i + 1])) + '\n';
    const takeHead = (): string => {
      const cut = chunk.indexOf('\n');
      const line = chunk.slice(0, cut);
      chunk = chunk.slice(cut + 1);
      return line;
    };
    if (chunk.startsWith('o ')) currentObject = trimText(takeHead().slice(2));
    else if (chunk.startsWith('usemtl')) currentMaterial = trimText(takeHead().slice(6));
    else if (chunk.startsWith('g ')) currentGroup = trimText(takeHead().slice(2));
    if (!chunk.startsWith('f ') && !chunk.includes('\nf')) continue;
    const key = currentMaterial === null ? '\u0000none' : 'm:' + currentMaterial;
    const entry = grouped.get(key) ?? { material: null, object: null, group: null, chunks: [] };
    entry.material = currentMaterial;
    entry.object = currentObject;
    entry.group = currentGroup;
    entry.chunks.push(chunk);
    grouped.set(key, entry);
  }
  return [...grouped.values()].map(e => ({ material: e.material, object: e.object, group: e.group, chunk: e.chunks.join('\n') }));
}

function faceLines(chunk: string): string[] {
  const starts: number[] = [];
  for (let i = 0; i < chunk.length; i += 1) if (chunk[i] === 'f' && (i === 0 || chunk[i - 1] === '\n')) starts.push(i);
  return starts.map((s, p) => trimText(firstLine(chunk.slice(s + 1, starts[p + 1] ?? chunk.length))));
}

function parseFacesVectorized(array: number[], columnCount: number, sampleLine: string, strict: boolean, onUnsupported?: (what: string) => never): ParsedFaces {
  const groupCount = splitWords(trimText(sampleLine)).length;
  if (strict && groupCount !== 3 && onUnsupported) onUnsupported('OBJ faces that are not triangles');
  if (strict && array.length % columnCount !== 0 && onUnsupported) onUnsupported('ragged OBJ face data');
  const perRef = Math.trunc(columnCount / groupCount);
  const rows = array.length / columnCount;
  const take = (offset: number): number[] => {
    const out = new Array<number>(rows * groupCount);
    for (let r = 0; r < rows; r += 1) for (let c = 0; c < groupCount; c += 1) out[r * groupCount + c] = numAt(array, r * columnCount + c * perRef + offset);
    return out;
  };
  let tex: number[] | null = null, norm: number[] | null = null;
  if (columnCount === groupCount * 2) {
    const slashCount = splitWords(sampleLine).map(p => p.replace(/^\/+|\/+$/g, '')).join('').split('/').length - 1;
    if (slashCount === columnCount) norm = take(1); else if (slashCount === Math.trunc(columnCount / 2)) tex = take(1);
  } else if (columnCount === groupCount * 3) {
    tex = take(1);
    norm = take(2);
  }
  return { faces: take(0), tex, norm };
}

function parseFacesFallback(lines: string[], strict: boolean): ParsedFaces {
  const v: number[] = [];
  const vt: number[] = [];
  const vn: number[] = [];
  for (const line of lines) {
    let split = splitWords(firstLine(trimText(line)));
    if (split.length === 4) split = [at(split, 0), at(split, 1), at(split, 2), at(split, 2), at(split, 3), at(split, 0)];
    else if (split.length > 4) split = Array.from({ length: split.length - 2 }, (_, i) => [at(split, 0), at(split, i + 1), at(split, i + 2)]).flat();
    else if (split.length < 3) continue;
    for (const ref of split) {
      const parts = ref.split('/');
      if (strict) {
        const vertex = integerToken(at(parts, 0));
        if (vertex === null) throw new InputError(`not an integer vertex index: ${JSON.stringify(parts[0])}`);
        v.push(vertex);
        const texture = parts.length > 1 ? integerToken(at(parts, 1)) : null;
        const normal = parts.length > 2 ? integerToken(at(parts, 2)) : null;
        if (texture !== null) vt.push(texture);
        if (normal !== null) vn.push(normal);
      } else {
        v.push(Number.parseInt(at(parts, 0), 10));
        if (parts.length > 2 && /^[+-]?\d+$/.test(at(parts, 2).trim())) vn.push(Number.parseInt(at(parts, 2), 10));
      }
    }
  }
  if (strict && v.length % 3 !== 0) throw new InputError('cannot reshape face indices');
  const oneBased = (values: number[]): number[] => values.map(value => (value > 0 ? value - 1 : value));
  return { faces: oneBased(v), tex: vt.length === v.length ? oneBased(vt) : null, norm: vn.length === v.length ? oneBased(vn) : null };
}

function unmergeFaces(faces: number[], args: number[][], onUnsupported?: (what: string) => never): { faces: number[]; masks: number[][] } {
  const stack = [faces, ...args];
  const width = stack.length;
  const threshold = 2 ** (Math.floor(64 / width) - 1) - 1;
  let low = Infinity, high = -Infinity;
  for (const col of stack) for (const val of col) {
    if (val < low) low = val;
    if (val > high) high = val;
  }
  if (!(width <= 4 && high < threshold && low > -threshold)) {
    if (onUnsupported) onUnsupported("OBJ indices too large for trimesh's packed row hashing");
    throw new Error('OBJ indices out of the supported range');
  }
  if (width === 2 && low >= 0 && high < 67108864) {
    const LIMIT = 67108864;
    const second = at(args, 0);
    const firstOf = new Map<number, number>();
    for (let i = 0; i < faces.length; i += 1) {
      const key = numAt(second, i) * LIMIT + numAt(faces, i);
      if (!firstOf.has(key)) firstOf.set(key, i);
    }
    const entries = [...firstOf].sort((a, b) => a[0] - b[0]);
    const rank = new Map(entries.map((e, i) => [e[0], i]));
    const pairV = entries.map(e => numAt(faces, e[1]));
    const pairS = entries.map(e => numAt(second, e[1]));
    const order = pairV.map((_, i) => i).sort((a, b) => (numAt(pairV, a) - numAt(pairV, b)) || a - b);
    const remap = new Array<number>(order.length);
    order.forEach((pos, idx) => { remap[pos] = idx; });
    return { faces: faces.map((f, i) => numAt(remap, got(rank, numAt(second, i) * LIMIT + f))), masks: [order.map(p => numAt(pairV, p)), order.map(p => numAt(pairS, p))] };
  }
  const first = new Map<string, number>();
  const rowId = new Array<number>(faces.length);
  const uniqueRows: number[][] = [];
  for (let i = 0; i < faces.length; i += 1) {
    const row = stack.map(c => numAt(c, i)), key = row.join(',');
    let id = first.get(key);
    if (id === undefined) {
      id = uniqueRows.length;
      first.set(key, id);
      uniqueRows.push(row);
    }
    rowId[i] = id;
  }
  const byKey = uniqueRows.map((_, i) => i).sort((a, b) => {
    const l = at(uniqueRows, a), r = at(uniqueRows, b);
    for (let c = width - 1; c >= 0; c -= 1) {
      const d = numAt(l, c) - numAt(r, c);
      if (d) return d;
    }
    return 0;
  });
  const sortedPos = new Array<number>(uniqueRows.length);
  byKey.forEach((id, pos) => { sortedPos[id] = pos; });
  const pairs = byKey.map(id => at(uniqueRows, id));
  const order = pairs.map((_, i) => i).sort((a, b) => (numAt(at(pairs, a), 0) - numAt(at(pairs, b), 0)) || a - b);
  const remap = new Array<number>(order.length);
  order.forEach((src, pos) => { remap[src] = pos; });
  return { faces: rowId.map(id => numAt(remap, numAt(sortedPos, id))), masks: stack.map((_, col) => order.map(src => numAt(at(pairs, src), col))) };
}

function gatherRows(rows: Rows, indices: readonly number[]): Float64Array | null {
  const out = new Float64Array(indices.length * rows.width);
  for (let i = 0; i < indices.length; i += 1) {
    let source = numAt(indices, i);
    if (source < 0) source += rows.count;
    if (source < 0 || source >= rows.count) return null;
    for (let c = 0; c < rows.width; c += 1) out[i * rows.width + c] = f64At(rows.data, source * rows.width + c);
  }
  return out;
}

export function parseObjFile(target: string, options: ObjParseOptions = {}): { text: string; groups: ParsedObjGroup[] } {
  const strict = Boolean(options.strict), extractUv = Boolean(options.extractUv);
  const text = `\n${trimText(decodeObjText(readBytes(target), options.onUnsupported)).split('\r\n').join('\n')}\n`.split('\\\n').join('');
  const { v, vn, vt } = parseVertices(text, options.onUnsupported);
  const tuples = preprocessFaces(text);
  if (!tuples.length) {
    if (strict && v !== null && options.onUnsupported) options.onUnsupported('OBJ point clouds');
    return { text, groups: [] };
  }
  const groups: ParsedObjGroup[] = [];
  for (let tuple = tuples.pop(); tuple !== undefined; tuple = tuples.pop()) {
    const lines = faceLines(tuple.chunk);
    const columnCount = splitWords(at(lines, 0).replace(/\//g, ' ')).length;
    const flat = lines.every(l => splitWords(l.replace(/\//g, ' ')).length === columnCount);
    const { faces, tex, norm } = flat
      ? parseFacesVectorized(parseInts(lines.join(' ').replace(/\//g, ' '), options.onUnsupported).map(val => (val > 0 ? val - 1 : val)), columnCount, at(lines, 0), strict, options.onUnsupported)
      : parseFacesFallback(lines, strict);
    if (v === null) {
      if (strict) throw new TypeError('OBJ faces without vertices');
      return { text, groups: [] };
    }
    if (strict && options.onUnsupported && (faces.some(x => x < 0) || (tex ?? []).some(x => x < 0) || (norm ?? []).some(x => x < 0))) options.onUnsupported('relative (negative) OBJ indices');
    let vertexIndex: number[];
    let newFaces: number[];
    let uv: Float64Array | null = null;
    let normalIndex: number[] | null = null;
    if (extractUv && tex !== null) {
      const hasNorm = norm !== null && norm.length === faces.length;
      const { faces: merged, masks } = unmergeFaces(faces, hasNorm ? [tex, norm] : [tex], options.onUnsupported);
      newFaces = merged;
      vertexIndex = at(masks, 0);
      uv = vt === null ? null : gatherRows(vt, at(masks, 1));
      if (hasNorm) normalIndex = at(masks, 2);
    } else if (vn !== null && norm !== null && norm.length === faces.length) {
      const { faces: merged, masks } = unmergeFaces(faces, [norm], options.onUnsupported);
      newFaces = merged;
      vertexIndex = at(masks, 0);
      normalIndex = at(masks, 1);
    } else {
      const used = new Uint8Array(v.count), inverse = new Int32Array(v.count);
      for (const value of faces) {
        const idx = value < 0 ? v.count + value : value;
        if (strict && idx >= v.count) throw new RangeError('OBJ face index out of bounds');
        used[idx] = 1;
      }
      vertexIndex = [];
      for (let i = 0; i < v.count; i += 1) if (used[i]) {
        inverse[i] = vertexIndex.length;
        vertexIndex.push(i);
      }
      newFaces = faces.map(value => inverse[value < 0 ? v.count + value : value] ?? 0);
    }
    const vertices = gatherRows(v, vertexIndex);
    if (vertices === null) throw new RangeError('OBJ face index out of bounds');
    const normals = normalIndex !== null && vn !== null && vn.width === 3 ? gatherRows(vn, normalIndex) : null;
    groups.push({ material: tuple.material, object: tuple.object, group: tuple.group, vertices, faces: newFaces, vertexNormals: normals, uv, vtWidth: vt?.width ?? 0, vertexCount: vertexIndex.length });
  }
  return { text, groups };
}

export function loadObjMeshes(target: string): ObjMesh[] {
  const base = path.basename(target);
  return parseObjFile(target).groups.map(g => ({ name: g.material ?? base, vertices: g.vertices, faces: Int32Array.from(g.faces) }));
}

export function concatMeshes(meshes: readonly { vertices: Float64Array; faces: Int32Array }[], name = ''): ObjMesh {
  const vertices = new Float64Array(meshes.reduce((s, m) => s + m.vertices.length, 0));
  const faces = new Int32Array(meshes.reduce((s, m) => s + m.faces.length, 0));
  let offset = 0, faceOffset = 0;
  for (const mesh of meshes) {
    vertices.set(mesh.vertices, offset);
    for (let i = 0, base = offset / 3; i < mesh.faces.length; i += 1) faces[faceOffset + i] = i32At(mesh.faces, i) + base;
    offset += mesh.vertices.length;
    faceOffset += mesh.faces.length;
  }
  return { name, vertices, faces };
}

export const loadObjMesh = (target: string): ObjMesh => concatMeshes(loadObjMeshes(target), path.basename(target));

export function globBodies(directory: string, stem: string, options: { ignoreCase?: boolean; skipHidden?: boolean } = {}): string[] {
  let names: string[];
  try { names = fs.readdirSync(directory); } catch { return []; }
  const ignoreCase = options.ignoreCase ?? true;
  const skipHidden = Boolean(options.skipHidden);
  const rawPrefix = stem + '__b', prefix = ignoreCase ? rawPrefix.toLowerCase() : rawPrefix;
  return names.filter(name => {
    if (skipHidden && name.startsWith('.')) return false;
    const text = ignoreCase ? name.toLowerCase() : name;
    return text.startsWith(prefix) && text.endsWith('.obj') && text.length >= prefix.length + 4;
  }).map(name => path.join(directory, name)).sort(compareCodePoints);
}
