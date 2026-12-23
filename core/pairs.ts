import { MEMBER_LIMIT } from './member-ids.js';
import { cellsSelected, cellSelected, type MatrixRow } from './matrix-selection-domain.js';
import { configCode, parseConfigCode, type BuildConfig, type MatrixDimension } from './build-lanes.js';
import { dimensionCode, dimensionTail } from './dimensions.js';
import type { MatrixDocument } from './matrix-document.js';

type When = Record<string, string[]>;
type Coordinate = number | { size: string; times?: number; plus?: number };
export interface Place {
  at: [Coordinate, Coordinate, Coordinate];
  rotate?: [number, number, number];
  when?: When;
}
export interface Alignment {
  project: string;
  when?: When;
  points?: Place[];
  origins?: Place[];
  paths?: string[];
  matchBounds?: boolean;
  datum?: { occurrences: string[]; min: number[]; max: number[]; span?: 'x' | 'y' | 'z' };
}
interface PairRow {
  target?: { project: string; occurrences: string[] };
  cells: Record<string, Record<string, 'need' | 'out'>>;
  when?: When;
  reason?: string;
  replaces?: boolean;
}
export interface AssembleContext {
  project: string;
  partner: string;
  alone?: string;
}
export interface PairMatrix {
  projects: [string, string];
  rows: PairRow[];
  sizes?: { dim: string; min: number; max: number; step?: number; snap?: boolean; when?: When }[];
  align?: Alignment[];
  assemble?: AssembleContext[];
}
export const matches = (when: When | undefined, cfg: BuildConfig) =>
  Object.entries(when ?? {}).every(([axis, codes]) => codes.includes(cfg[axis] ?? ''));

export const activePairs = (ids: string[], pairs: PairMatrix[]) =>
  pairs.filter(p => p.projects.every(id => ids.includes(id))).sort((a,b) => a.projects.join('+').localeCompare(b.projects.join('+')));

export function evaluateSelection(picked: string[], pairs: PairMatrix[], label: (id: string) => string = id => id): string {
  const ids = [...new Set(picked)].sort();
  if (ids.length > MEMBER_LIMIT) return 'Too many projects selected.';
  if (ids.length < 2) return '';
  const active = activePairs(ids, pairs);
  const reached = new Set(ids.slice(0,1));
  for (let n = 0; n < ids.length; n++) for (const { projects } of active)
    if (projects.some(id => reached.has(id))) projects.forEach(id => reached.add(id));
  const missing = ids.find(id => !reached.has(id));
  if (missing) {
    const links = pairs.filter(p => p.projects.includes(missing)).flatMap(p => p.projects).filter(id => !ids.includes(id));
    const via = links.find(id => pairs.some(p => p.projects.includes(id) && p.projects.some(other => reached.has(other)))) ?? links.sort()[0];
    return via ? label(missing) + ' needs ' + label(via) + ' to connect.' : label(missing) + ' cannot connect to this selection.';
  }
  const limits = new Map<string, [number, number]>();
  const rules = active.flatMap(p => p.rows).filter(row => !row.target && !row.when);
  for (const p of active) for (const s of p.sizes ?? []) if (!s.when) {
    const [min,max] = limits.get(s.dim) ?? [-Infinity, Infinity];
    if (Math.max(min,s.min) > Math.min(max,s.max)) return 'These projects have no common size.';
    limits.set(s.dim,[Math.max(min,s.min),Math.min(max,s.max)]);
  }
  for (const row of rules) for (const [axis, marks] of Object.entries(row.cells)) {
    const need = Object.keys(marks).filter(code => marks[code] === 'need');
    if ((axis === 'pair' && marks.both === 'out') || (need.length && !need.some(code => rules.every(r => cellSelected(r.cells[axis], code)))))
      return row.reason || 'These projects have no common option.';
  }
  try { pairEffects(active.map(p => ({...p, rows:p.rows.filter(r => !r.when && r.cells.pair?.both === 'out')})), {}); }
  catch (error) { return (error as Error).message; }
  return '';
}

export function pairEffects(pairs: PairMatrix[], cfg: BuildConfig) {
  const hidden = new Map<string,Set<string>>(), replaced = new Map<string,string>();
  for (const {projects,rows} of pairs) for (const {target, cells, replaces, when} of rows) {
    if (!target || !matches(when,cfg) || cellsSelected(cells,{ ...cfg, pair:'both' })) continue;
    const ids = hidden.get(target.project) ?? new Set<string>();
    for (const id of target.occurrences) {
      ids.add(id);
      if (!replaces) continue;
      const key = target.project + '/' + id, by = projects.find(p => p !== target.project) ?? '';
      if (replaced.has(key) && replaced.get(key) !== by) throw new Error(replaced.get(key) + ' and ' + by + ' both replace the same part in ' + target.project + '.');
      replaced.set(key,by);
    }
    hidden.set(target.project,ids);
  }
  return hidden;
}

export interface MemberMatrix { id: string; label: string; matrix: MatrixDocument }
export interface Combination {
  members: MemberMatrix[];
  field: (name: string) => string;
}
const remap = <T>(record: Record<string,T>, key: (name: string) => string) =>
  Object.fromEntries(Object.entries(record).map(([name,value]) => [key(name),value]));

export function combineMatrices(members: MemberMatrix[], pairs: PairMatrix[], guide: string): MatrixDocument {
  members = [...members].sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const first = members.find(m => m.id === guide);
  if (!first) throw new Error('No matching project for this guide.');
  const reason = evaluateSelection(members.map(m => m.id),pairs);
  if (reason) throw new Error(reason);
  const fields = new Map<string,string>(), used = new Set<string>();
  for (const m of [first,...members.filter(m => m !== first)]) for (const axis of m.matrix.axes) {
    const name = m.id + '.' + axis.id, key = used.has(axis.id) ? name : axis.id;
    fields.set(name,key);
    used.add(key);
  }
  const field = (name: string) => {
    const key = fields.get(name);
    if (!key) throw new Error('Unknown pair field ' + name);
    return key;
  };
  const doc: MatrixDocument = {...first.matrix, axes:[], rows:[], tabs:[], dimensions:[], codeOrder:[], combination:{members,field}, constraints:[]};
  const dims = new Map<string,MatrixDimension>();
  for (const {id,label,matrix} of members) {
    const key = (name: string) => field(id + '.' + name);
    doc.tabs?.push({id,label,guide:id === guide});
    for (const axis of matrix.axes) doc.axes.push({...axis, id:key(axis.id), tab:id,
      ...(axis.labelsWhen ? {labelsWhen:remap(axis.labelsWhen,key)} : {}),
      ...(axis.codeFields ? {codeFields:axis.codeFields.map(c => id + '.' + c)} : {})});
    for (const row of matrix.rows) {
      if (row.kind !== 'option' && id !== guide) continue;
      doc.rows.push({...row,...(row.optAxis ? {optAxis:key(row.optAxis)} : {}),
        ...(row.when ? {when:remap(row.when,key)} : {}), ...(row.cells ? {cells:remap(row.cells,key)} : {})});
    }
    for (const d of matrix.dimensions ?? []) {
      const current = dims.get(d.id);
      if (current) {
        current.min = Math.max(current.min,d.min);
        current.max = Math.min(current.max,d.max);
        current.step = Math.max(current.step,d.step);
        current.tabs?.push(id);
        if (d.snap) current.snap = true;
        if (d.surface !== current.surface) delete current.surface;
        for (const bound of d.bounds ?? []) current.bounds?.push({...bound,when:remap(bound.when,key)});
      } else dims.set(d.id,{...d,tabs:[id],...(d.when ? {when:remap(d.when,key)} : {}),bounds:(d.bounds ?? []).map(b => ({...b,when:remap(b.when,key)}))});
    }
  }
  for (const pair of pairs) {
    for (const row of pair.rows) {
      if (row.target) continue;
      const cells: NonNullable<MatrixRow['cells']> = {};
      for (const [name,marks] of Object.entries(row.cells)) {
        if (name === 'pair') continue;
        const axis = doc.axes.find(a => a.id === field(name));
        if (!axis || Object.keys(marks).some(c => !axis.values.some(v => v.code === c))) throw new Error('Unknown option in ' + name);
        cells[axis.id] = Object.fromEntries(axis.values.filter(v => !cellSelected(marks,v.code)).map(v => [v.code,'out']));
      }
      doc.constraints?.push({cells,when:remap(row.when ?? {},field),reason:row.reason || 'Unavailable with these projects.'});
    }
    for (const s of pair.sizes ?? []) {
      const d = dims.get(s.dim);
      if (!d) throw new Error('Unknown shared dimension ' + s.dim);
      if (s.when) (d.bounds ??= []).push({...s,when:remap(s.when,field)});
      else {
        d.min = Math.max(d.min,s.min);
        d.max = Math.min(d.max,s.max);
        d.step = Math.max(d.step,s.step ?? 0);
        if (s.snap) d.snap = true;
      }
    }
  }
  doc.dimensions = [...dims.values()];
  if (doc.dimensions.some(d => d.min > d.max)) throw new Error('These projects have no common size.');
  return doc;
}

type Member = Pick<MemberMatrix,'id'> & { matrix: MatrixDocument | null };
export function memberConfig(c: Combination, m: Member, cfg: BuildConfig): BuildConfig {
  return Object.fromEntries((m.matrix?.axes ?? []).map(a => [a.id,cfg[c.field(m.id + '.' + a.id)] ?? '']));
}
export function memberView(c: Combination, m: Member, cfg: BuildConfig): BuildConfig {
  const own = (m.matrix?.axes ?? []).map(a => [a.id,cfg[c.field(m.id + '.' + a.id)]] as const), ids = new Set(own.map(([id]) => id));
  return Object.fromEntries([...Object.entries(cfg).filter(([id]) => !ids.has(id)), ...own.filter((e): e is [string, string] => e[1] !== undefined)]);
}
export function combinedCode(c: Combination, cfg: BuildConfig, size: Record<string,number> | null | undefined) {
  return c.members.map(m => {
    const local = memberConfig(c,m,cfg);
    return [configCode(m.matrix,local),dimensionCode(m.matrix,size,local,m.matrix.dimensions)].filter(Boolean).join('-');
  }).join('+');
}
export function readBuildCode(matrix: MatrixDocument, code: string) {
  const config = parseConfigCode(matrix,code), dims = matrix.dimensions ?? [], tail = dimensionTail(matrix,code,dims);
  if (!config || matrix.axes.some(a => !a.fromDimensions && !config[a.id])) return null;
  const size: Record<string,number> = Object.fromEntries(dims.flatMap((d,i) => tail[i] === undefined ? [] : [[d.id,Number(tail[i])]]));
  return Object.values(size).every(Number.isFinite) ? {config,size} : null;
}
export function readCombinedCode(c: Combination, code: string) {
  const codes = code.split('+'), config: BuildConfig = {}, size: Record<string,number> = {};
  if (codes.length !== c.members.length) return null;
  for (const [i,m] of c.members.entries()) {
    const own = readBuildCode(m.matrix,codes[i] ?? '');
    if (!own || Object.entries(own.size).some(([dim,mm]) => (size[dim] ??= mm) !== mm)) return null;
    Object.assign(config,remap(own.config,k => c.field(m.id + '.' + k)));
  }
  return {config,size};
}
