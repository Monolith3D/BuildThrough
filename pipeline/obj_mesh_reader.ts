import fs from 'node:fs';
import path from 'node:path';
import { WHITESPACE, trimText } from '../server/text.ts';
import { at, i32At, must, numAt } from '../server/checked.ts';

interface ObjMesh {
  name: string;
  vertices: Float64Array;
  faces: Int32Array;
}

function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return Buffer.from(bytes).toString('latin1');
  }
}

const WHITE = new RegExp(WHITESPACE + '+');

function splitWhite(text: string): string[] {
  const trimmed = trimText(text);
  return trimmed ? trimmed.split(WHITE) : [];
}

function firstLine(text: string): string {
  const cut = text.indexOf('\n');
  return cut < 0 ? text : text.slice(0, cut);
}

function strAt(list: readonly string[], index: number): string {
  const value = list[index];
  if (value === undefined) throw new RangeError(`index ${index} out of range (length ${list.length})`);
  return value;
}

function numbers(text: string): number[] {
  return splitWhite(text).map(token => Number(token));
}

interface Vertices { v: number[][] | null; vn: number[][] | null }

function parseVertices(text: string): Vertices {
  const keys = ['v', 'vt', 'vn'];
  const starts = new Map(keys.map(key => [key, text.indexOf(`\n${key} `)]));
  if (![...starts.values()].some(value => value >= 0)) return { v: null, vn: null };
  const ends = new Map<string, number>();
  for (const [key, start] of starts) {
    if (start >= 0) ends.set(key, text.indexOf('\n', text.lastIndexOf(`\n${key} `) + 2 + key.length));
  }
  const start = Math.min(...[...starts.values()].filter(value => value >= 0));
  const end = Math.max(...[...ends.values()].filter(value => value >= 0));
  const chunk = text.slice(start, end < 0 ? undefined : end).split('+e').join('e').split('-e').join('e');
  const result = new Map<string, number[][]>();
  for (const [key, begin] of starts) {
    if (begin < 0) continue;
    const values = chunk.split(`\n${key} `).slice(1).map(firstLine);
    const perRow = splitWhite(at(values, 0)).length;
    const flat = numbers(values.join(' '));
    if (flat.length === values.length * perRow) {
      const rows: number[][] = [];
      for (let index = 0; index < values.length; index += 1) rows.push(flat.slice(index * perRow, index * perRow + perRow));
      result.set(key, rows);
    } else {
      const lines = values.flatMap(item => item.split(/\r\n|\r|\n/).map(line => splitWhite(line)));
      const count = lines.reduce((low, line) => Math.min(low, line.length), Infinity);
      result.set(key, lines.map(line => line.slice(0, count).map(Number)));
    }
  }
  let v = result.get('v') ?? null;
  if (v && v[0] && v[0].length > 3) v = v.map(row => row.slice(0, 3));
  return { v, vn: result.get('vn') ?? null };
}

interface FaceTuple { material: string | null; chunk: string }

function preprocessFaces(text: string): FaceTuple[] {
  let fStart = text.length;
  for (const starter of ['\nusemtl ', '\no ', '\nf ', '\ng ', '\ns ']) {
    const search = text.slice(0, fStart).indexOf(starter);
    if (search >= 0 && search < fStart) fStart = search;
  }
  const fEnd = text.indexOf('\n', text.lastIndexOf('\nf ') + 3);
  const fChunk = fEnd >= 0 ? text.slice(fStart, fEnd) : text.slice(fStart);
  const splits = new Set<number>([0, fChunk.length]);
  for (let at = fChunk.indexOf('usemtl '); at >= 0; at = fChunk.indexOf('usemtl ', at + 1)) splits.add(at);
  const sorted = [...splits].sort((a, b) => a - b);
  let material: string | null = null;
  const tuples: FaceTuple[] = [];
  for (let index = 0; index + 1 < sorted.length; index += 1) {
    let chunk = trimText(fChunk.slice(sorted[index], sorted[index + 1])) + '\n';
    if (chunk.startsWith('o ')) {
      chunk = chunk.slice(chunk.indexOf('\n') + 1);
    } else if (chunk.startsWith('usemtl')) {
      const newline = chunk.indexOf('\n');
      material = trimText(chunk.slice(6, newline));
      chunk = chunk.slice(newline + 1);
    } else if (chunk.startsWith('g ')) {
      chunk = chunk.slice(chunk.indexOf('\n') + 1);
    }
    if (chunk.startsWith('f ') || chunk.includes('\nf')) tuples.push({ material, chunk });
  }
  const grouped = new Map<string, { material: string | null; chunks: string[] }>();
  for (const tuple of tuples) {
    const key = JSON.stringify(tuple.material);
    let group = grouped.get(key);
    if (!group) {
      group = { material: tuple.material, chunks: [] };
      grouped.set(key, group);
    }
    group.material = tuple.material;
    group.chunks.push(tuple.chunk);
  }
  return [...grouped.values()].map(group => ({ material: group.material, chunk: group.chunks.join('\n') }));
}

interface Faces { faces: number[]; norms: number[] | null; width: number }

function parseFaces(lines: string[]): Faces {
  const columnsOf = (line: string): number => splitWhite(line.split('/').join(' ')).length;
  const sample = at(lines, 0);
  const columns = columnsOf(sample);
  if (lines.every(line => columnsOf(line) === columns)) {
    const array = numbers(lines.join(' ').split('/').join(' ')).map(value => (value > 0 ? value - 1 : value));
    const groupCount = splitWhite(sample).length;
    const perRef = Math.trunc(columns / groupCount);
    const rows = array.length / columns;
    const faces: number[] = [];
    let norms: number[] | null = null;
    const slashCount = splitWhite(sample).map(token => token.replace(/^\/+|\/+$/g, '')).join('').split('/').length - 1;
    const normOffset = columns === groupCount * 2 ? (slashCount === columns ? 1 : -1) : columns === groupCount * 3 ? 2 : -1;
    if (normOffset > 0) norms = [];
    for (let row = 0; row < rows; row += 1) {
      for (let k = 0; k < groupCount; k += 1) {
        faces.push(numAt(array, row * columns + k * perRef));
        if (norms) norms.push(numAt(array, row * columns + k * perRef + normOffset));
      }
    }
    return { faces, norms, width: groupCount };
  }
  const v: number[] = [], vn: number[] = [];
  for (const line of lines) {
    let split = splitWhite(firstLine(trimText(line)));
    if (split.length === 4) split = [strAt(split, 0), strAt(split, 1), strAt(split, 2), strAt(split, 2), strAt(split, 3), strAt(split, 0)];
    else if (split.length > 4) {
      const collect: string[] = [];
      for (let i = 0; i < split.length - 2; i += 1) collect.push(strAt(split, 0), strAt(split, i + 1), strAt(split, i + 2));
      split = collect;
    } else if (split.length < 3) continue;
    for (const token of split) {
      const parts = token.split('/');
      v.push(Number.parseInt(strAt(parts, 0), 10));
      if (parts.length > 2 && /^[+-]?\d+$/.test(strAt(parts, 2).trim())) vn.push(Number.parseInt(strAt(parts, 2), 10));
    }
  }
  return {
    faces: v.map(value => (value > 0 ? value - 1 : value)),
    norms: vn.length === v.length ? vn.map(value => (value > 0 ? value - 1 : value)) : null,
    width: 3,
  };
}

function unmerge(faces: number[], norms: number[]): { faces: number[]; maskV: number[] } {
  const LIMIT = 67108864;
  if (faces.some(value => value < 0 || value >= LIMIT) || norms.some(value => value < 0 || value >= LIMIT)) {
    throw new Error('OBJ indices out of the supported range');
  }
  const pairKey = (index: number): number => numAt(norms, index) * LIMIT + numAt(faces, index);
  const firstOf = new Map<number, number>();
  for (let index = 0; index < faces.length; index += 1) {
    const key = pairKey(index);
    if (!firstOf.has(key)) firstOf.set(key, index);
  }
  const entries = [...firstOf].sort((a, b) => a[0] - b[0]);
  const rank = new Map(entries.map((entry, index) => [entry[0], index]));
  const pairV = entries.map(entry => numAt(faces, entry[1])), pairN = entries.map(entry => numAt(norms, entry[1]));
  const order = pairV.map((_, index) => index).sort((a, b) => numAt(pairV, a) - numAt(pairV, b) || numAt(pairN, a) - numAt(pairN, b));
  const remap = new Array<number>(order.length);
  order.forEach((position, index) => { remap[position] = index; });
  const newFaces = faces.map((_, index) => {
    const slot = rank.get(pairKey(index));
    if (slot === undefined) throw new RangeError('OBJ vertex/normal pair has no rank');
    return numAt(remap, slot);
  });
  return { faces: newFaces, maskV: order.map(position => numAt(pairV, position)) };
}

function buildMesh(name: string, v: number[][], faceData: Faces, vn: number[][] | null): ObjMesh {
  let faces: number[], mask: number[];
  if (vn !== null && faceData.norms !== null && faceData.norms.length === faceData.faces.length) {
    const result = unmerge(faceData.faces, faceData.norms);
    faces = result.faces;
    mask = result.maskV;
  } else {
    const used = new Uint8Array(v.length);
    for (const index of faceData.faces) used[index < 0 ? v.length + index : index] = 1;
    const inverse = new Int32Array(v.length);
    mask = [];
    for (let index = 0; index < v.length; index += 1) {
      if (!used[index]) continue;
      inverse[index] = mask.length;
      mask.push(index);
    }
    faces = faceData.faces.map(index => inverse[index < 0 ? v.length + index : index] ?? 0);
  }
  const vertices = new Float64Array(mask.length * 3);
  mask.forEach((index, row) => {
    const source = must(v[index], 'OBJ vertex');
    vertices[row * 3] = source[0] ?? NaN;
    vertices[row * 3 + 1] = source[1] ?? NaN;
    vertices[row * 3 + 2] = source[2] ?? NaN;
  });
  return { name, vertices, faces: Int32Array.from(faces) };
}

export function loadObjMeshes(target: string): ObjMesh[] {
  let text = decode(fs.readFileSync(target));
  text = `\n${trimText(text).split('\r\n').join('\n')}\n`.split('\\\n').join('');
  const { v, vn } = parseVertices(text);
  const tuples = preprocessFaces(text);
  if (!tuples.length || v === null) return [];
  const meshes: ObjMesh[] = [];
  for (let tuple = tuples.pop(); tuple !== undefined; tuple = tuples.pop()) {
    const lines = tuple.chunk.split(/^f/m).slice(1).map(item => trimText(firstLine(item)));
    const faceData = parseFaces(lines);
    meshes.push(buildMesh(tuple.material ?? path.basename(target), v, faceData, vn));
  }
  return meshes;
}

export function loadObjMesh(target: string): ObjMesh {
  const meshes = loadObjMeshes(target);
  const total = meshes.reduce((sum, mesh) => sum + mesh.vertices.length, 0);
  const faceTotal = meshes.reduce((sum, mesh) => sum + mesh.faces.length, 0);
  const vertices = new Float64Array(total);
  const faces = new Int32Array(faceTotal);
  let at = 0, faceAt = 0;
  for (const mesh of meshes) {
    vertices.set(mesh.vertices, at);
    const base = at / 3;
    for (let index = 0; index < mesh.faces.length; index += 1) faces[faceAt + index] = i32At(mesh.faces, index) + base;
    at += mesh.vertices.length;
    faceAt += mesh.faces.length;
  }
  return { name: path.basename(target), vertices, faces };
}
