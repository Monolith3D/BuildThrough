import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface Parsed { text: string; start: Int32Array; end: Int32Array; id: Map<number, number>; header: string }

function parse(file: string): Parsed {
  const text = fs.readFileSync(file, 'latin1');
  const data = text.indexOf('DATA;');
  if (data < 0) throw new Error(`${path.basename(file)} has no DATA section`);
  const header = text.slice(0, data);
  const starts: number[] = [], ends: number[] = [];
  const id = new Map<number, number>();
  let i = data + 5;
  const endsec = text.lastIndexOf('ENDSEC;');
  const n = endsec > data ? endsec : text.length;
  while (i < n) {
    const hash = text.indexOf('#', i);
    if (hash < 0 || hash >= n) break;
    let j = hash, quoted = false;
    for (; j < n; j++) {
      const c = text.charCodeAt(j);
      if (c === 39) quoted = !quoted;
      else if (c === 59 && !quoted) break;
    }
    const eq = text.indexOf('=', hash);
    const num = Number(text.slice(hash + 1, eq));
    if (Number.isFinite(num) && eq > 0 && eq < j) { id.set(num, starts.length); starts.push(hash); ends.push(j + 1); }
    i = j + 1;
  }
  return { text, start: Int32Array.from(starts), end: Int32Array.from(ends), id, header };
}

const entityText = (p: Parsed, num: number): string => { const k = p.id.get(num); return k === undefined ? '' : p.text.slice(p.start[k], p.end[k]); };
function refsOf(entity: string): number[] {
  const out: number[] = [];
  const eq = entity.indexOf('=');
  let quoted = false;
  for (let i = eq + 1; i < entity.length; i++) {
    const c = entity.charCodeAt(i);
    if (c === 39) { quoted = !quoted; continue; }
    if (quoted || c !== 35) continue;
    let j = i + 1, v = 0;
    while (j < entity.length) { const d = entity.charCodeAt(j) - 48; if (d < 0 || d > 9) break; v = v * 10 + d; j++; }
    if (j > i + 1) out.push(v);
    i = j - 1;
  }
  return out;
}
const typeOf = (entity: string): string => { const m = /^#\d+\s*=\s*\(?\s*([A-Z0-9_]+)/.exec(entity); return m ? m[1] as string : ''; };
const nameOf = (entity: string): string => { const m = /^#\d+\s*=\s*[A-Z0-9_]+\('((?:[^']|'')*)'/.exec(entity); return m ? (m[1] as string).replace(/''/g, "'") : ''; };

function closure(p: Parsed, roots: number[]): number[] {
  const seen = new Set<number>(), order: number[] = [], stack = [...roots].reverse();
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
    const eq = entity.indexOf('=');
    h.update(`#${renumber.get(num)}=` + entity.slice(eq + 1).replace(/#(\d+)/g, (_m, d: string) => `#${renumber.get(Number(d)) ?? 'x'}`) + '\n');
  }
  return h.digest('hex').slice(0, 40);
}

const SPLIT_FORMAT = 'monolith-join-step-split-v2';
export const STEP_SLICE_FORMAT = `${SPLIT_FORMAT}|slice-v2`;

export interface SplitIndex {
  format: typeof SPLIT_FORMAT
  source: string
  stamp: string
  solids: Record<string, { file: string; identity: string }>
}

const BODY = /^([A-Za-z0-9]+_\d+)_/;
const splitStamp = (file: string): string => { const st = fs.statSync(file); return `${st.size}:${st.mtimeMs}`; };

export function splitStep(file: string, dir: string): SplitIndex {
  const indexFile = path.join(dir, 'index.json');
  const stamp = splitStamp(file);
  if (fs.existsSync(indexFile)) {
    const known = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as SplitIndex;
    if (known.format === SPLIT_FORMAT && known.stamp === stamp && known.source === file) return known;
  }
  const p = parse(file);
  const solids = new Map<string, number>();
  const reps = new Map<number, number[]>();
  const defs = new Map<number, number[]>();
  const rels = new Map<number, number[]>();
  const push = (map: Map<number, number[]>, key: number, value: number): void => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };
  for (const [num, k] of p.id) {
    const entity = p.text.slice(p.start[k], p.end[k]);
    const type = typeOf(entity);
    if (type === 'MANIFOLD_SOLID_BREP' || type === 'BREP_WITH_VOIDS') { const name = nameOf(entity); if (name) solids.set(name, num); }
    else if (type === 'SHAPE_DEFINITION_REPRESENTATION') for (const r of refsOf(entity)) push(defs, r, num);
    else if (entity.includes('REPRESENTATION_RELATIONSHIP')) { if (!entity.includes('TRANSFORMATION')) for (const r of refsOf(entity)) push(rels, r, num); }
    else if (type.endsWith('SHAPE_REPRESENTATION')) for (const r of refsOf(entity)) push(reps, r, num);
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
    const part = BODY.exec(name)?.[1] ?? name;
    const entry = byPart.get(part) ?? { roots: new Set<number>(), names: [] };
    for (const root of rootsOf(num)) entry.roots.add(root);
    entry.names.push(name);
    byPart.set(part, entry);
  }
  fs.mkdirSync(dir, { recursive: true });
  const index: SplitIndex = { format: SPLIT_FORMAT, source: file, stamp, solids: {} };
  for (const [part, entry] of byPart) {
    const ids = closure(p, [...entry.roots]).sort((a, b) => a - b);
    const out = path.join(dir, `${part}.step`);
    const body = ids.map(num => entityText(p, num)).join('\n');
    fs.writeFileSync(out, `${p.header}DATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`, 'latin1');
    for (const name of entry.names) index.solids[name] = { file: path.basename(out), identity: identityOf(p, solids.get(name) as number) };
  }
  const tmp = `${indexFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index));
  fs.renameSync(tmp, indexFile);
  return index;
}

export function sliceStep(index: SplitIndex, splitDir: string, names: Iterable<string>, dir: string): string {
  const files = [...new Set([...names].map(n => index.solids[n]?.file).filter((f): f is string => !!f))].sort();
  if (!files.length) throw new Error('none of the asked solids is in the evaluation');
  const key = crypto.createHash('sha256').update(STEP_SLICE_FORMAT + '|' + index.stamp + '|' + files.join(';')).digest('hex').slice(0, 32);
  const out = path.join(dir, `slice-${key}.step`);
  if (fs.existsSync(out)) return out;
  const entities = new Map<number, string>();
  let header = '';
  for (const f of files) {
    const p = parse(path.join(splitDir, f));
    if (!header) header = p.header;
    for (const num of p.id.keys()) entities.set(num, entityText(p, num));
  }
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${out}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${header}DATA;\n${[...entities.keys()].sort((a, b) => a - b).map(k => entities.get(k)).join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`, 'latin1');
  fs.renameSync(tmp, out);
  return out;
}
