import { MEMBER_LIMIT } from './member-ids.js';
import { cellsSelected, cellSelected, selectedOccurrenceIds, type MatrixRow } from './matrix-selection-domain.js';
import { configCode, optionExclusions, readCode, withDefaults, type BuildConfig, type MatrixAxis, type MatrixDimension } from './build-lanes.js';
import { effectiveDimensionValues, matrixDimensions } from './dimensions.js';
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
  fallback?: boolean;
  points?: Place[];
  origins?: Place[];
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
  assembly?: string;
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
  const ids = [...new Set(picked)];
  if (ids.length > MEMBER_LIMIT) return 'Too many projects selected.';
  if (ids.length < 2) return '';
  const active = activePairs(ids, pairs);
  const reached = new Set(ids.slice(0,1));
  for (let n = 0; n < ids.length; n++) for (const { projects } of active)
    if (projects.some(id => reached.has(id))) projects.forEach(id => reached.add(id));
  const missing = ids.find(id => !reached.has(id));
  if (missing) {
    const met = new Set([missing]), ways = [[missing]], joins = pairs.filter(p => !p.rows.some(row => !row.target && !row.when && row.cells.pair?.both === 'out'));
    for (const way of ways) for (const { projects } of joins) {
      const next = projects.includes(way.at(-1) ?? '') ? projects.find(id => !met.has(id)) : undefined;
      if (next) { met.add(next); ways.push([...way, next]); }
    }
    const via = ways.find(way => reached.has(way.at(-1) ?? ''))?.find(id => !ids.includes(id));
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

const followerOf = ({projects,rows,align}: PairMatrix): string | undefined => {
  const decided = projects.filter(id => rows.some(({target,cells}) => !target && Object.entries(cells).some(([name,marks]) => name.startsWith(id + '.') && Object.values(marks).includes('need'))));
  return align?.[0]?.project ?? (decided.length === 1 ? decided[0] : undefined);
};
function rankMembers(members: MemberMatrix[], pairs: PairMatrix[]): MemberMatrix[] {
  const below = (id: string, met = new Set<string>()): Set<string> => {
    for (const pair of pairs) {
      const next = pair.projects.includes(id) ? followerOf(pair) : undefined;
      if (next && next !== id && !met.has(next)) below(next,met.add(next));
    }
    return met;
  };
  const parts = (matrix: MatrixDocument) => selectedOccurrenceIds(matrix,withDefaults(matrix,{},matrix.axes.map(({id}) => id))).size;
  return members.map(member => ({member, below:below(member.id).size, parts:parts(member.matrix)})).sort((a,b) => b.below - a.below || b.parts - a.parts).map(({member}) => member);
}
type Constraints = NonNullable<MatrixDocument['constraints']>;
function settled({axes,rows}: MatrixDocument, axis: MatrixAxis, constraints: Constraints): boolean {
  const choice = {axes,rows:rows.filter(row => row.kind === 'option' && row.cells?.[axis.id]),constraints};
  const open = (config: BuildConfig) => {
    const out = optionExclusions(choice,config);
    return axis.values.filter(({code}) => !out.has(axis.id + '|' + code)).length > 1;
  };
  return !open({}) || axes.some(by => by !== axis && (by.tab === axis.tab || constraints.some(({when}) => when[by.id])) && !by.values.some(({code}) => open({[by.id]:code})));
}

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
  const order = rankMembers(members,pairs), tabs = order.map(({id,label}) => ({id,label,guide:id === guide})), constraints: Constraints = [], above: {by: string; follower: string; rules: Constraints}[] = [];
  const doc: MatrixDocument = {...first.matrix, axes:[], rows:[], tabs, dimensions:[], codeOrder:[], combination:{members,field}, constraints};
  const dims = new Map<string,MatrixDimension>();
  for (const {id,matrix} of members) {
    const key = (name: string) => field(id + '.' + name);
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
        for (const bound of d.bounds ?? []) current.bounds?.push({...bound,when:remap(bound.when,key)});
      } else dims.set(d.id,{...d,tabs:[id],...(d.when ? {when:remap(d.when,key)} : {}),bounds:(d.bounds ?? []).map(b => ({...b,when:remap(b.when,key)}))});
    }
  }
  for (const pair of activePairs(members.map(m => m.id),pairs)) {
    const follower = followerOf(pair), rules: Constraints = [];
    for (const row of pair.rows) {
      if (row.target) continue;
      const cells: NonNullable<MatrixRow['cells']> = {};
      for (const [name,marks] of Object.entries(row.cells)) {
        if (name === 'pair') continue;
        const axis = doc.axes.find(a => a.id === field(name));
        if (!axis || Object.keys(marks).some(c => !axis.values.some(v => v.code === c))) throw new Error('Unknown option in ' + name);
        cells[axis.id] = Object.fromEntries(axis.values.filter(v => !cellSelected(marks,v.code)).map(v => [v.code,'out']));
      }
      rules.push({cells,when:remap(row.when ?? {},field),reason:row.reason || 'Unavailable with these projects.'});
    }
    constraints.push(...rules);
    if (follower) above.push({by:pair.projects.find(id => id !== follower) ?? '',follower,rules});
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
  for (const axis of doc.axes) {
    const asked = above.filter(({follower}) => follower === axis.tab).map(({by,rules}) => ({by,rules:rules.filter(rule => rule.cells[axis.id])})).filter(({rules}) => rules.length);
    if (asked.length && settled(doc,axis,asked.flatMap(({rules}) => rules))) axis.inherited = asked.filter(({rules}) => settled(doc,axis,rules)).map(({by}) => by);
  }
  doc.dimensions = [...dims.values()].map(d => ({...d,tabs:order.flatMap(({id}) => d.tabs?.includes(id) ? [id] : [])}));
  if (doc.dimensions.some(d => d.min > d.max)) throw new Error('These projects have no common size.');
  return doc;
}

type Member = Pick<MemberMatrix,'id'> & { matrix: MatrixDocument | null };
export function memberConfig(c: Combination, m: Member, cfg: BuildConfig): BuildConfig {
  return Object.fromEntries((m.matrix?.axes ?? []).map(a => [a.id,cfg[c.field(m.id + '.' + a.id)] ?? '']));
}
export function buildCode(matrix: MatrixDocument, cfg: BuildConfig, size: Record<string,number> | null | undefined) {
  const c = matrix.combination, shared = effectiveDimensionValues(matrix,size,cfg);
  const codes = (c?.members ?? [{id:'',matrix}]).map(m => {
    const letters = configCode(m.matrix,c ? memberConfig(c,m,cfg) : cfg);
    return letters && [letters,...matrixDimensions(m.matrix).map(({id}) => String(shared[id]))].join('-');
  });
  return codes.every(Boolean) ? codes.join('+') : '';
}
export function readBuildCode(matrix: MatrixDocument, code: string) {
  const c = matrix.combination, members = c?.members ?? [{id:'',matrix}], codes = c ? code.split('+') : [code];
  const config: BuildConfig = {}, size: Record<string,number> = {}, missing: string[] = [];
  let exact = true;
  if (codes.length !== members.length) return null;
  for (const [i,m] of members.entries()) {
    const own = readCode(m.matrix,codes[i]), key = (axis: string) => c ? c.field(m.id + '.' + axis) : axis;
    if (!own || Object.entries(own.size).some(([id,mm]) => (size[id] ??= mm) !== mm)) return null;
    exact &&= own.exact;
    missing.push(...own.missing.map(key));
    Object.assign(config,remap(own.config,key));
  }
  return {config:withDefaults(matrix,config,missing),size,exact};
}
