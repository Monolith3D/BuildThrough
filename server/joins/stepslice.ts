import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, into, pushTo, sha256 } from './util.ts';

function writeStepSection(file: string, header: string, body: string, atomic = false): void {
  const text = `${header}DATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
  if (atomic) atomicWriteFile(file, text, { encoding: 'latin1' }); else fs.writeFileSync(file, text, 'latin1');
}

interface Parsed {
  text: string;
  start: Int32Array;
  end: Int32Array;
  id: Map<number, number>;
  header: string
}

function parse(file: string): Parsed {
  const text = fs.readFileSync(file, 'latin1'), data = text.indexOf('DATA;');
  if (data < 0) throw new Error(`${path.basename(file)} has no DATA section`);
  const starts: number[] = [];
  const ends: number[] = [];
  const id = new Map<number, number>();
  const endsec = text.lastIndexOf('ENDSEC;');
  const n = endsec > data ? endsec : text.length;
  for (let i = data + 5; i < n;) {
    const hash = text.indexOf('#', i);
    if (hash < 0 || hash >= n) break;
    let j = hash, quoted = false;
    for (; j < n; j++) {
      const c = text.charCodeAt(j);
      if (c === 39) quoted = !quoted;
      else if (c === 59 && !quoted) break;
    }
    const eq = text.indexOf('=', hash), num = Number(text.slice(hash + 1, eq));
    if (Number.isFinite(num) && eq > 0 && eq < j) {
      id.set(num, starts.length);
      starts.push(hash);
      ends.push(j + 1);
    }
    i = j + 1;
  }
  return { text, start: Int32Array.from(starts), end: Int32Array.from(ends), id, header: text.slice(0, data) };
}

const entityText = (p: Parsed, num: number): string => {
  const k = p.id.get(num);
  return k === undefined ? '' : p.text.slice(p.start[k], p.end[k]);
};
function refsOf(entity: string): number[] {
  const out: number[] = [];
  let quoted = false;
  for (let i = entity.indexOf('=') + 1; i < entity.length; i++) {
    const c = entity.charCodeAt(i);
    if (c === 39) {
      quoted = !quoted;
      continue;
    }
    if (quoted || c !== 35) continue;
    let j = i + 1, v = 0;
    while (j < entity.length) {
      const d = entity.charCodeAt(j) - 48;
      if (d < 0 || d > 9) break;
      v = v * 10 + d;
      j++;
    }
    if (j > i + 1) out.push(v);
    i = j - 1;
  }
  return out;
}
const typeOf = (entity: string): string => /^#\d+\s*=\s*\(?\s*([A-Z0-9_]+)/.exec(entity)?.[1] ?? '';
const nameOf = (entity: string): string => (/^#\d+\s*=\s*[A-Z0-9_]+\('((?:[^']|'')*)'/.exec(entity)?.[1] ?? '').replace(/''/g, "'");

function closure(p: Parsed, roots: number[]): number[] {
  const seen = new Set<number>();
  const order: number[] = [];
  const stack = [...roots].reverse();
  while (stack.length) {
    const num = stack.pop() as number;
    if (seen.has(num)) continue;
    seen.add(num);
    order.push(num);
    const refs = refsOf(entityText(p, num));
    for (let k = refs.length - 1; k >= 0; k--) if (!seen.has(refs[k] as number)) stack.push(refs[k] as number);
  }
  return order;
}

function identityOf(p: Parsed, solid: number): string {
  const order = closure(p, [solid]);
  const renumber = new Map(order.map((num, k) => [num, k + 1]));
  const h = crypto.createHash('sha256');
  for (const num of order) {
    const text = entityText(p, num);
    const entity = num === solid ? text.replace(/^(#\d+\s*=\s*[A-Z0-9_]+\()'(?:[^']|'')*'/, "$1''") : text;
    h.update(`#${renumber.get(num)}=` + entity.slice(entity.indexOf('=') + 1).replace(/#(\d+)/g, (_m, d: string) => `#${renumber.get(Number(d)) ?? 'x'}`) + '\n');
  }
  return h.digest('hex').slice(0, 40);
}

const SPLIT_FORMAT = 'monolith-join-step-split-v2', BODY = /^([A-Za-z0-9]+_\d+)_/;
export const STEP_SLICE_FORMAT = `${SPLIT_FORMAT}|slice-v2`;
export interface SplitIndex {
  format: typeof SPLIT_FORMAT;
  source: string;
  stamp: string;
  solids: Record<string, { file: string; identity: string }>
}
const splitStamp = (file: string): string => {
  const st = fs.statSync(file);
  return `${st.size}:${st.mtimeMs}`;
};

export function splitStep(file: string, dir: string): SplitIndex {
  const indexFile = path.join(dir, 'index.json'), stamp = splitStamp(file);
  if (fs.existsSync(indexFile)) {
    const known = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as SplitIndex;
    if (known.format === SPLIT_FORMAT && known.stamp === stamp && known.source === file) return known;
  }
  const p = parse(file);
  const solids = new Map<string, number>();
  const reps = new Map<number, number[]>();
  const defs = new Map<number, number[]>();
  const rels = new Map<number, number[]>();
  for (const [num, k] of p.id) {
    const entity = p.text.slice(p.start[k], p.end[k]), type = typeOf(entity);
    if (type === 'MANIFOLD_SOLID_BREP' || type === 'BREP_WITH_VOIDS') {
      const name = nameOf(entity);
      if (name) solids.set(name, num);
    }
    else if (type === 'SHAPE_DEFINITION_REPRESENTATION') for (const r of refsOf(entity)) pushTo(defs, r, num);
    else if (entity.includes('REPRESENTATION_RELATIONSHIP')) {
      if (!entity.includes('TRANSFORMATION')) for (const r of refsOf(entity)) pushTo(rels, r, num);
    }
    else if (type.endsWith('SHAPE_REPRESENTATION')) for (const r of refsOf(entity)) pushTo(reps, r, num);
  }
  const rootsOf = (solid: number): number[] => {
    const out: number[] = [];
    for (const rep of reps.get(solid) ?? []) {
      out.push(...(defs.get(rep) ?? []));
      for (const rel of rels.get(rep) ?? []) {
        out.push(rel);
        for (const other of refsOf(entityText(p, rel))) if (other !== rep) out.push(...(defs.get(other) ?? []));
      }
      if (!(defs.get(rep) ?? []).length && !(rels.get(rep) ?? []).length) out.push(rep);
    }
    return out.length ? out : [solid];
  };
  const byPart = new Map<string, { roots: Set<number>; names: string[] }>();
  for (const [name, num] of solids) {
    const entry = into(byPart, BODY.exec(name)?.[1] ?? name, () => ({ roots: new Set<number>(), names: [] }));
    for (const root of rootsOf(num)) entry.roots.add(root);
    entry.names.push(name);
  }
  fs.mkdirSync(dir, { recursive: true });
  const index: SplitIndex = { format: SPLIT_FORMAT, source: file, stamp, solids: {} };
  for (const [part, entry] of byPart) {
    const ids = closure(p, [...entry.roots]).sort((a, b) => a - b);
    const out = path.join(dir, `${part}.step`);
    writeStepSection(out, p.header, ids.map(num => entityText(p, num)).join('\n'));
    for (const name of entry.names) index.solids[name] = { file: path.basename(out), identity: identityOf(p, solids.get(name) as number) };
  }
  atomicWriteFile(indexFile, JSON.stringify(index));
  return index;
}

export function sliceStep(index: SplitIndex, splitDir: string, names: Iterable<string>, dir: string): string {
  const files = [...new Set([...names].map(n => index.solids[n]?.file).filter((f): f is string => !!f))].sort();
  if (!files.length) throw new Error('none of the asked solids is in the evaluation');
  const out = path.join(dir, `slice-${sha256(`${STEP_SLICE_FORMAT}|${index.stamp}|${files.join(';')}`).slice(0, 32)}.step`);
  if (fs.existsSync(out)) return out;
  const entities = new Map<number, string>();
  let header = '';
  for (const f of files) {
    const p = parse(path.join(splitDir, f));
    header ||= p.header;
    for (const num of p.id.keys()) entities.set(num, entityText(p, num));
  }
  writeStepSection(out, header, [...entities.keys()].sort((a, b) => a - b).map(k => entities.get(k)).join('\n'), true);
  return out;
}
