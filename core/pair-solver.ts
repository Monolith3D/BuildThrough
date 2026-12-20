import { buildConfigState, coupledAxisComponents, matrixAxes, type BuildMatrix } from './build-lanes.js';
import { at, must } from './checked.js';
import { effectiveDimension } from './dimensions.js';
import { resolveMatrixPlace, type MatrixDocument, type MatrixPlace, type SeatCoordinate } from './matrix-document.js';
import { cellSelected, cellsSelected } from './matrix-selection-domain.js';
import { canonicalMemberIds, MEMBER_LIMIT } from './member-ids.js';
import {
  PAIR_CYCLE_TOLERANCE_MM,
  pairKey,
  pairTargetKey,
  splitQualifiedRef,
  summarizePairMatrix,
  type PairAlignBounds,
  type PairAlignEndpoint,
  type PairCells,
  type PairExtraPart,
  type PairFollowRule,
  type PairMatrixDocument,
  type PairPartTarget,
  type PairRule,
  type PairSizeRule,
  type PairSummary,
  type PairWhen,
} from './pair-matrix.js';

export type SelectionCode = 'ok' | 'empty' | 'limit' | 'unknown' | 'standalone' | 'incompatible' | 'disconnected' | 'options' | 'sizes' | 'competing-replacement';

export interface SelectionProjectInfo {
  label?: string;
  standalone?: boolean;
  matrix?: BuildMatrix | null;
}

export interface SelectionEvaluation {
  ok: boolean;
  members: string[];
  activePairs: string[];
  code: SelectionCode;
  reason: string;
  reasons: string[];
  bridgeIds?: string[];
  partnerIds?: string[];
}

export interface UntickEvaluation {
  ok: boolean;
  remaining: string[];
  code: SelectionCode;
  reason: string;
}

export interface PairSolverMemberInput {
  id: string;
  label?: string;
  matrix: MatrixDocument | null | undefined;
  config: Record<string, string>;
  size?: Record<string, number>;
}

export interface SolvePairOptionsInput {
  members: readonly PairSolverMemberInput[];
  pairs: readonly PairMatrixDocument[];
  changed?: { project: string; axis?: string; dim?: string; value?: string | number };
  preserveExplicit?: boolean;
}

export interface PairOptionLock {
  project: string;
  axis: string;
  code: string;
  reasons: string[];
  pairs: string[];
}

export interface PairFollowCaption {
  project: string;
  axis: string;
  fromProject: string;
  fromAxis: string;
  label: string;
}

export interface PairSizeConstraint {
  project: string;
  dim: string;
  min: number;
  max: number;
  step: number;
  snap: boolean;
  linkedTo: string[];
  reasons: string[];
}

export interface PairNotice {
  kind: 'narrowed' | 'followed' | 'size-adjusted';
  project: string;
  field: string;
  from: string | number;
  to: string | number;
  reason: string;
}

export interface PairClash {
  kind: 'incompatible' | 'option' | 'size' | 'competing-replacement';
  project?: string;
  field?: string;
  reason: string;
  pairs: string[];
}

export interface PairPartEffect {
  excludedRows: Set<string>;
  excludedGroups: Set<string>;
  excludedOccurrences: Set<string>;
}

export interface PairSolveResult {
  ok: boolean;
  configs: Record<string, Record<string, string>>;
  sizes: Record<string, Record<string, number>>;
  optionLocks: Map<string, PairOptionLock>;
  followCaptions: Map<string, PairFollowCaption>;
  sizeConstraints: Map<string, PairSizeConstraint>;
  partEffects: Record<string, PairPartEffect>;
  extraParts: PairExtraPart[];
  notices: PairNotice[];
  clashes: PairClash[];
}

export type Mat4 = readonly number[];

export interface AlignMemberInput {
  id: string;
  matrix?: MatrixDocument | null;
  config?: Record<string, string>;
  size?: Record<string, number>;
  bounds?: PairAlignBounds | null;
  resolveDatum?: (name: string, axis: 'x' | 'y' | 'z') => number | null;
  resolveOccurrenceBounds?: (occurrenceId: string) => PairAlignBounds | null;
}

export interface SolveAlignInput {
  members: readonly AlignMemberInput[];
  pairs: readonly PairMatrixDocument[];
  centerOnFloor?: boolean;
}

export interface SolveAlignResult {
  ok: boolean;
  placements: Record<string, Mat4[]>;
  repeatCounts: Record<string, number>;
  bounds: PairAlignBounds | null;
  floorOffset: [number, number, number];
  reason: string;
}

const byCodePoint = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const MICRON_SCALE = 1000;
const UNLISTED_SENTINEL = '\u0000*';
const MAX_SEARCH_STATES = 4096;

function joinList(items: readonly string[], conjunction: 'and' | 'or'): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} ${conjunction} ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} ${conjunction} ${items[items.length - 1]}`;
}

function asSummary(entry: PairSummary | PairMatrixDocument): PairSummary {
  return 'format' in entry ? summarizePairMatrix(entry) : entry;
}

function normalizePairIndex(index: Readonly<Record<string, PairSummary | PairMatrixDocument>>): Map<string, PairSummary> {
  const out = new Map<string, PairSummary>();
  for (const key of Object.keys(index).sort(byCodePoint)) {
    const raw = index[key];
    if (!raw) continue;
    const summary = asSummary(raw);
    out.set(pairKey(summary.projects[0], summary.projects[1]), summary);
  }
  return out;
}

function uniqueReasons(reasons: readonly string[]): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const r of reasons) {
    const trimmed = r.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function extGcd(a: bigint, b: bigint): [bigint, bigint, bigint] {
  let oldR = a, r = b;
  let oldS = 1n, s = 0n;
  let oldT = 0n, t = 1n;
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
    [oldT, t] = [t, oldT - q * t];
  }
  return [oldR, oldS, oldT];
}

interface SnapGrid {
  origin: number;
  step: number;
}

interface IntersectedSizeRange {
  ok: boolean;
  min: number;
  max: number;
  step: number;
  snap: boolean;
  origin: number;
}

function intersectSizeRange(
  low: number,
  high: number,
  maxStep: number,
  grids: readonly SnapGrid[],
): IntersectedSizeRange {
  if (low > high + 1e-9) return { ok: false, min: low, max: high, step: maxStep, snap: grids.length > 0, origin: low };
  if (!grids.length) return { ok: true, min: low, max: high, step: maxStep, snap: false, origin: Number.isFinite(low) ? low : 0 };

  let curRem = 0n;
  let curMod = 1n;
  let initialized = false;
  for (const grid of grids) {
    const s = BigInt(Math.round(grid.step * MICRON_SCALE));
    if (s <= 0n) continue;
    const o = BigInt(Math.round(grid.origin * MICRON_SCALE));
    const rem = ((o % s) + s) % s;
    if (!initialized) {
      curRem = rem;
      curMod = s;
      initialized = true;
      continue;
    }
    const [g, x] = extGcd(curMod, s);
    const diff = rem - curRem;
    if (diff % g !== 0n) return { ok: false, min: low, max: high, step: maxStep, snap: true, origin: low };
    const stepMod = s / g;
    const lcm = (curMod / g) * s;
    const k = ((((diff / g) * x) % stepMod) + stepMod) % stepMod;
    curRem = (curRem + curMod * k) % lcm;
    curMod = lcm;
  }

  const combOrigin = Number(curRem) / MICRON_SCALE;
  const combStep = Number(curMod) / MICRON_SCALE;
  const firstValid = Number.isFinite(low) ? combOrigin + Math.ceil((low - combOrigin - 1e-9) / combStep) * combStep : low;
  const lastValid = Number.isFinite(high) ? combOrigin + Math.floor((high - combOrigin + 1e-9) / combStep) * combStep : high;
  if (Number.isFinite(firstValid) && Number.isFinite(lastValid) && firstValid > lastValid + 1e-9) {
    return { ok: false, min: firstValid, max: lastValid, step: combStep, snap: true, origin: combOrigin };
  }
  return {
    ok: true,
    min: firstValid,
    max: lastValid,
    step: combStep,
    snap: true,
    origin: Number.isFinite(firstValid) ? firstValid : combOrigin,
  };
}

function onSizeGrid(value: number, range: IntersectedSizeRange): boolean {
  if (value < range.min - 1e-9 || value > range.max + 1e-9) return false;
  if (!range.snap || !(range.step > 0)) return true;
  const steps = (value - range.origin) / range.step;
  return Math.abs(steps - Math.round(steps)) <= 1e-6;
}

class DisjointSet {
  private readonly parent = new Map<string, string>();
  add(key: string): void {
    if (!this.parent.has(key)) this.parent.set(key, key);
  }
  find(key: string): string {
    this.add(key);
    let cur = key;
    while (this.parent.get(cur) !== cur) cur = this.parent.get(cur) as string;
    let node = key;
    while (node !== cur) {
      const next = this.parent.get(node) as string;
      this.parent.set(node, cur);
      node = next;
    }
    return cur;
  }
  union(a: string, b: string): void {
    const ra = this.find(a), rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) this.parent.set(rb, ra);
    else this.parent.set(ra, rb);
  }
  groups(): string[][] {
    const byRoot = new Map<string, string[]>();
    for (const key of [...this.parent.keys()].sort(byCodePoint)) {
      const root = this.find(key);
      const list = byRoot.get(root) ?? [];
      list.push(key);
      byRoot.set(root, list);
    }
    return [...byRoot.values()];
  }
}

function flattenConfigs(configs: Readonly<Record<string, Readonly<Record<string, string>>>>): Record<string, string> {
  const flat: Record<string, string> = { pair: 'both' };
  for (const [proj, cfg] of Object.entries(configs)) {
    for (const [axis, code] of Object.entries(cfg)) flat[`${proj}.${axis}`] = code;
  }
  return flat;
}

function whenMatchesFlat(when: PairWhen | undefined, flat: Readonly<Record<string, string>>): boolean {
  if (!when) return true;
  return Object.entries(when).every(([col, codes]) => codes.includes(flat[col] ?? ''));
}

function ruleAllowsFlat(rule: Pick<PairRule, 'when' | 'cells'>, flat: Readonly<Record<string, string>>): boolean {
  if (rule.when && !whenMatchesFlat(rule.when, flat)) return true;
  return cellsSelected(rule.cells, flat);
}

function isConnectedUnder(
  members: readonly string[],
  pairMap: ReadonlyMap<string, PairSummary>,
  flat: Readonly<Record<string, string>> | null,
): boolean {
  if (members.length <= 1) return true;
  const start = at(members, 0);
  const seen = new Set<string>([start]);
  const queue: string[] = [start];
  while (queue.length) {
    const cur = queue.shift() as string;
    for (const next of members) {
      if (seen.has(next)) continue;
      const summary = pairMap.get(pairKey(cur, next));
      if (!summary || summary.incompatible || !summary.connects) continue;
      const active = flat === null || !summary.aligns
        ? summary.connects
        : summary.aligns.some(a => whenMatchesFlat(a.when, flat));
      if (active) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen.size === members.length;
}

const DEFAULT_OUT_CELLS: PairCells = { pair: { both: 'out' } };

function checkSizesUnderFlat(
  members: readonly string[],
  activeEntries: readonly (readonly [string, PairSummary])[],
  projects: Readonly<Record<string, SelectionProjectInfo>>,
  flat: Readonly<Record<string, string>>,
): { ok: boolean; reasons: string[] } {
  const dsu = new DisjointSet();
  const dimInfo = new Map<string, { min: number; max: number; step: number; grids: SnapGrid[]; reasons: string[] }>();
  const touchDim = (key: string) => {
    dsu.add(key);
    let b = dimInfo.get(key);
    if (!b) {
      b = { min: -Infinity, max: Infinity, step: 1, grids: [], reasons: [] };
      dimInfo.set(key, b);
    }
    return b;
  };
  for (const id of members) {
    const memberCfg: Record<string, string> = {};
    for (const [k, v] of Object.entries(flat)) {
      if (k.startsWith(`${id}.`)) memberCfg[k.slice(id.length + 1)] = v;
    }
    for (const dim of projects[id]?.matrix?.dimensions ?? []) {
      const eff = effectiveDimension(dim, memberCfg);
      const b = touchDim(`${id}.${dim.id}`);
      b.min = Math.max(b.min, eff.min);
      b.max = Math.min(b.max, eff.max);
      b.step = Math.max(b.step, eff.step);
      if (eff.snap) b.grids.push({ origin: eff.min, step: eff.step });
    }
  }
  const applySizeEntry = (key: string, entry: PairSizeRule): void => {
    const b = touchDim(key);
    if (entry.min !== undefined) b.min = Math.max(b.min, entry.min);
    if (entry.max !== undefined) b.max = Math.min(b.max, entry.max);
    if (entry.step !== undefined) b.step = Math.max(b.step, entry.step);
    if (entry.snap && (entry.step ?? 0) > 0) b.grids.push({ origin: entry.min ?? 0, step: entry.step as number });
    if (entry.reason) b.reasons.push(entry.reason);
  };
  for (const [, summary] of activeEntries) {
    for (const entry of summary.sizes ?? []) {
      if (entry.when && !whenMatchesFlat(entry.when, flat)) continue;
      if (entry.equal) {
        dsu.union(entry.equal[0], entry.equal[1]);
        applySizeEntry(entry.equal[0], entry);
        applySizeEntry(entry.equal[1], entry);
      } else if (entry.dim) {
        if (entry.dim.includes('.')) applySizeEntry(entry.dim, entry);
        else {
          const targets = summary.projects.map(p => `${p}.${entry.dim}`).filter(k => dimInfo.has(k));
          for (const target of targets.length ? targets : [entry.dim]) applySizeEntry(target, entry);
        }
      }
    }
  }
  const failReasons: string[] = [];
  for (const group of dsu.groups()) {
    let low = -Infinity, high = Infinity, step = 1;
    const grids: SnapGrid[] = [];
    const reasons: string[] = [];
    for (const key of group) {
      const b = dimInfo.get(key);
      if (!b) continue;
      low = Math.max(low, b.min);
      high = Math.min(high, b.max);
      step = Math.max(step, b.step);
      grids.push(...b.grids);
      reasons.push(...b.reasons);
    }
    const range = intersectSizeRange(low, high, step, grids);
    if (!range.ok) {
      const rs = uniqueReasons(reasons);
      failReasons.push(...(rs.length ? rs : [`No shared size fits ${group.join(', ')}.`]));
    }
  }
  return { ok: failReasons.length === 0, reasons: uniqueReasons(failReasons) };
}

function checkCompetingReplacementsUnderFlat(
  activeEntries: readonly (readonly [string, PairSummary])[],
  labelOf: (id: string) => string,
  flat: Readonly<Record<string, string>>,
): { ok: boolean; reasons: string[] } {
  const claimsByTarget = new Map<string, { pair: string; pairLabel: string; reason: string }[]>();
  for (const [key, summary] of activeEntries) {
    const pairLabel = `${labelOf(summary.projects[0])} and ${labelOf(summary.projects[1])}`;
    for (const rep of summary.replaces ?? []) {
      if (rep.when && !whenMatchesFlat(rep.when, flat)) continue;
      if (cellsSelected(rep.cells ?? DEFAULT_OUT_CELLS, flat)) continue;
      const list = claimsByTarget.get(rep.target) ?? [];
      list.push({ pair: key, pairLabel, reason: rep.reason ?? '' });
      claimsByTarget.set(rep.target, list);
    }
  }
  const reasons: string[] = [];
  for (const claims of claimsByTarget.values()) {
    const byPair = new Map(claims.map(c => [c.pair, c]));
    if (byPair.size > 1) {
      const items = [...byPair.values()];
      const pairNames = joinList(items.map(c => c.pairLabel), 'and');
      const detail = uniqueReasons(items.map(c => c.reason));
      reasons.push(detail.length ? `Competing replacements between ${pairNames}: ${detail.join(' ')}` : `Competing replacements between ${pairNames}.`);
    }
  }
  return { ok: reasons.length === 0, reasons: uniqueReasons(reasons) };
}

function findBridges(
  members: readonly string[],
  allProjectIds: readonly string[],
  pairMap: ReadonlyMap<string, PairSummary>,
): string[] {
  return allProjectIds.filter(cand => {
    if (members.includes(cand)) return false;
    const expanded = [...members, cand].sort(byCodePoint);
    for (const existing of members) {
      if (pairMap.get(pairKey(existing, cand))?.incompatible) return false;
    }
    return isConnectedUnder(expanded, pairMap, null);
  });
}

export function evaluateSelection(
  ids: Iterable<string>,
  pairIndex: Readonly<Record<string, PairSummary | PairMatrixDocument>>,
  projects: Readonly<Record<string, SelectionProjectInfo>>,
): SelectionEvaluation {
  const members = canonicalMemberIds(ids);
  if (!members.length) {
    const reason = 'Select at least one project.';
    return { ok: false, members: [], activePairs: [], code: 'empty', reason, reasons: [reason] };
  }
  if (members.length > MEMBER_LIMIT) {
    const reason = `At most ${MEMBER_LIMIT} projects can be combined at once.`;
    return { ok: false, members, activePairs: [], code: 'limit', reason, reasons: [reason] };
  }
  const missing = members.filter(id => !Object.prototype.hasOwnProperty.call(projects, id));
  if (missing.length) {
    const reason = `Unknown project: ${missing.join(', ')}.`;
    return { ok: false, members, activePairs: [], code: 'unknown', reason, reasons: [reason] };
  }

  const pairMap = normalizePairIndex(pairIndex);
  const labelOf = (id: string): string => projects[id]?.label || id;
  const allProjectIds = Object.keys(projects).sort(byCodePoint);

  if (members.length === 1) {
    const only = at(members, 0);
    if (projects[only]?.standalone === false) {
      const partnerIds = allProjectIds.filter(other => {
        if (other === only) return false;
        const summary = pairMap.get(pairKey(only, other));
        return Boolean(summary && !summary.incompatible && summary.connects);
      });
      const reason = partnerIds.length
        ? `${labelOf(only)} needs ${joinList(partnerIds.map(labelOf), 'or')} to open.`
        : `${labelOf(only)} cannot be opened alone.`;
      return { ok: false, members, activePairs: [], code: 'standalone', reason, reasons: [reason], partnerIds };
    }
    return { ok: true, members, activePairs: [], code: 'ok', reason: '', reasons: [] };
  }

  const activeEntries: [string, PairSummary][] = [];
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const key = pairKey(at(members, i), at(members, j));
      const summary = pairMap.get(key);
      if (summary) activeEntries.push([key, summary]);
    }
  }
  const activePairs = activeEntries.map(([key]) => key);

  const incompatibleReasons = uniqueReasons(activeEntries.flatMap(([, s]) => s.incompatible ? [s.incompatible] : []));
  if (incompatibleReasons.length) {
    return { ok: false, members, activePairs, code: 'incompatible', reason: at(incompatibleReasons, 0), reasons: incompatibleReasons };
  }

  if (!isConnectedUnder(members, pairMap, null)) {
    const bridgeIds = findBridges(members, allProjectIds, pairMap);
    const names = joinList(members.map(labelOf), 'and');
    const reason = bridgeIds.length
      ? `Requires ${joinList(bridgeIds.map(labelOf), 'or')} to connect ${names}.`
      : `${names} have no connecting combination.`;
    return {
      ok: false,
      members,
      activePairs,
      code: 'disconnected',
      reason,
      reasons: [reason],
      ...(bridgeIds.length ? { bridgeIds } : {}),
    };
  }

  const mentionedCodes = new Map<string, Set<string>>();
  const noteCol = (col: string, codes: Iterable<string>): void => {
    if (col === 'pair') return;
    let set = mentionedCodes.get(col);
    if (!set) {
      set = new Set<string>();
      mentionedCodes.set(col, set);
    }
    for (const c of codes) set.add(c);
  };
  for (const [, summary] of activeEntries) {
    for (const rule of summary.rules ?? []) {
      for (const [col, codes] of Object.entries(rule.when ?? {})) noteCol(col, codes);
      for (const [col, marks] of Object.entries(rule.cells)) noteCol(col, Object.keys(marks));
    }
    for (const rep of summary.replaces ?? []) {
      for (const [col, codes] of Object.entries(rep.when ?? {})) noteCol(col, codes);
      for (const [col, marks] of Object.entries(rep.cells ?? {})) noteCol(col, Object.keys(marks));
    }
    for (const size of summary.sizes ?? []) {
      for (const [col, codes] of Object.entries(size.when ?? {})) noteCol(col, codes);
    }
    for (const align of summary.aligns ?? []) {
      for (const [col, codes] of Object.entries(align.when ?? {})) noteCol(col, codes);
    }
  }
  for (const id of members) {
    const mat = projects[id]?.matrix;
    if (!mat) continue;
    for (const dim of mat.dimensions ?? []) {
      for (const b of dim.bounds ?? []) {
        for (const [axisId, codes] of Object.entries(b.when ?? {})) noteCol(`${id}.${axisId}`, codes);
      }
    }
    const components = coupledAxisComponents(mat) ?? [];
    for (const comp of components) {
      if (comp.some(a => mentionedCodes.has(`${id}.${a.id}`))) {
        for (const a of comp) noteCol(`${id}.${a.id}`, a.values.map(v => v.code));
      }
    }
  }

  const axisList = [...mentionedCodes.keys()].sort(byCodePoint);
  const domains = new Map<string, string[]>();
  for (const col of axisList) {
    const ref = splitQualifiedRef(col);
    if (!ref) continue;
    const [proj, axisId] = ref;
    const axis = matrixAxes(projects[proj]?.matrix).find(a => a.id === axisId);
    if (axis) domains.set(col, axis.values.map(v => v.code));
    else domains.set(col, [...(mentionedCodes.get(col) ?? [])].sort(byCodePoint).concat(UNLISTED_SENTINEL));
  }

  const allOptionRules = activeEntries.flatMap(([, s]) => s.rules ?? []);
  const flat: Record<string, string> = { pair: 'both' };
  const assigned = new Set<string>(['pair']);
  let states = 0;
  let foundWitness = false;
  let optionPass = false;
  let alignPass = false;
  let replacePass = false;
  const optionReasons: string[] = [];
  const replaceReasons: string[] = [];
  const sizeReasons: string[] = [];

  const partialWhenState = (when: PairWhen | undefined): 'true' | 'false' | 'unknown' => {
    if (!when) return 'true';
    let unknown = false;
    for (const [col, codes] of Object.entries(when)) {
      if (!assigned.has(col)) unknown = true;
      else if (!codes.includes(flat[col] ?? '')) return 'false';
    }
    return unknown ? 'unknown' : 'true';
  };

  const partialOptionsOk = (): boolean => {
    for (const rule of allOptionRules) {
      if (partialWhenState(rule.when) !== 'true') continue;
      for (const [col, marks] of Object.entries(rule.cells)) {
        if (!assigned.has(col)) continue;
        if (!cellSelected(marks, flat[col])) {
          if (rule.reason) optionReasons.push(rule.reason);
          return false;
        }
      }
    }
    return true;
  };

  const evaluateLeaf = (): void => {
    for (const id of members) {
      const mat = projects[id]?.matrix;
      if (!mat) continue;
      const memberCfg: Record<string, string> = {};
      for (const col of axisList) {
        if (col.startsWith(`${id}.`)) memberCfg[col.slice(id.length + 1)] = flat[col] ?? '';
      }
      if (!buildConfigState(mat, memberCfg).valid) return;
    }
    for (const rule of allOptionRules) {
      if (!ruleAllowsFlat(rule, flat)) {
        if (rule.reason) optionReasons.push(rule.reason);
        return;
      }
    }
    optionPass = true;
    if (!isConnectedUnder(members, pairMap, flat)) return;
    alignPass = true;
    const rep = checkCompetingReplacementsUnderFlat(activeEntries, labelOf, flat);
    if (!rep.ok) {
      replaceReasons.push(...rep.reasons);
      return;
    }
    replacePass = true;
    const sz = checkSizesUnderFlat(members, activeEntries, projects, flat);
    if (!sz.ok) {
      sizeReasons.push(...sz.reasons);
      return;
    }
    foundWitness = true;
  };

  const search = (index: number): void => {
    if (foundWitness || states >= MAX_SEARCH_STATES) return;
    if (index === axisList.length) {
      states++;
      evaluateLeaf();
      return;
    }
    const col = at(axisList, index);
    const vals = domains.get(col) ?? [];
    for (const code of vals) {
      flat[col] = code;
      assigned.add(col);
      if (partialOptionsOk()) search(index + 1);
      if (foundWitness) return;
    }
    delete flat[col];
    assigned.delete(col);
  };

  if (partialOptionsOk()) search(0);
  if (foundWitness) return { ok: true, members, activePairs, code: 'ok', reason: '', reasons: [] };

  if (!optionPass) {
    const rs = uniqueReasons(optionReasons.length ? optionReasons : allOptionRules.flatMap(r => r.reason ? [r.reason] : []));
    const reasons = rs.length ? rs : ['No valid combination of options satisfies all selected projects.'];
    return { ok: false, members, activePairs, code: 'options', reason: reasons.join(' '), reasons };
  }
  if (!alignPass) {
    const bridgeIds = findBridges(members, allProjectIds, pairMap);
    const names = joinList(members.map(labelOf), 'and');
    const reason = bridgeIds.length
      ? `Requires ${joinList(bridgeIds.map(labelOf), 'or')} to connect ${names}.`
      : `No alignment connects ${names} under valid option choices.`;
    return {
      ok: false,
      members,
      activePairs,
      code: 'disconnected',
      reason,
      reasons: [reason],
      ...(bridgeIds.length ? { bridgeIds } : {}),
    };
  }
  if (!replacePass) {
    const reasons = uniqueReasons(replaceReasons);
    return { ok: false, members, activePairs, code: 'competing-replacement', reason: reasons[0] ?? 'Competing part replacements between selected projects.', reasons };
  }
  const reasons = uniqueReasons(sizeReasons.length ? sizeReasons : ['No shared size fits all selected projects.']);
  return { ok: false, members, activePairs, code: 'sizes', reason: reasons.join(' '), reasons };
}

export function canUntickMember(
  ids: Iterable<string>,
  removeId: string,
  pairIndex: Readonly<Record<string, PairSummary | PairMatrixDocument>>,
  projects: Readonly<Record<string, SelectionProjectInfo>>,
): UntickEvaluation {
  const members = canonicalMemberIds(ids);
  const remaining = members.filter(id => id !== removeId);
  if (!remaining.length) return { ok: true, remaining: [], code: 'ok', reason: '' };
  const result = evaluateSelection(remaining, pairIndex, projects);
  if (result.ok) return { ok: true, remaining: result.members, code: 'ok', reason: '' };
  const labelOf = (id: string): string => projects[id]?.label || id;
  let reason = result.reason;
  if (result.code === 'standalone' && remaining.length === 1) {
    const dep = at(remaining, 0);
    reason = `${labelOf(dep)} needs ${labelOf(removeId)}. Untick ${labelOf(dep)} first.`;
  } else if (result.code === 'disconnected') {
    reason = `${labelOf(removeId)} connects ${joinList(remaining.map(labelOf), 'and')}. Untick one of them first.`;
  }
  return { ok: false, remaining: result.members, code: result.code, reason };
}

function cloneNested<T>(map: Readonly<Record<string, Readonly<Record<string, T>>>>): Record<string, Record<string, T>> {
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, { ...v }]));
}

function snapValueToRange(value: number, range: IntersectedSizeRange): number {
  const clamped = Math.max(range.min, Math.min(range.max, Math.round(value)));
  if (!range.snap || !(range.step > 0)) return clamped;
  const steps = Math.max(0, Math.floor((range.max - range.origin + 1e-9) / range.step));
  return range.origin + Math.max(0, Math.min(steps, Math.round((clamped - range.origin) / range.step))) * range.step;
}

function expandTargetOccurrences(matrix: MatrixDocument | null | undefined, target: PairPartTarget): string[] {
  if (target.occurrences) return [...target.occurrences];
  if (target.group) return [...(matrix?.partGroups?.[target.group] ?? [])];
  if (target.row) {
    const row = (matrix?.rows ?? []).find(r => r.kind !== 'option' && r.id === target.row);
    return [...(row?.occurrences ?? [])];
  }
  return [];
}

function findMinimalValidConfigs(
  members: readonly PairSolverMemberInput[],
  configs: Readonly<Record<string, Readonly<Record<string, string>>>>,
  optionRules: readonly { pairKey: string; rule: PairRule }[],
): Record<string, Record<string, string>> | null {
  const constrainedCols = new Set<string>();
  for (const { rule } of optionRules) {
    for (const col of Object.keys(rule.when ?? {})) constrainedCols.add(col);
    for (const col of Object.keys(rule.cells)) if (col !== 'pair') constrainedCols.add(col);
  }
  for (const m of members) {
    for (const comp of coupledAxisComponents(m.matrix) ?? []) {
      if (comp.some(a => constrainedCols.has(`${m.id}.${a.id}`))) {
        for (const a of comp) constrainedCols.add(`${m.id}.${a.id}`);
      }
    }
  }
  const cols = [...constrainedCols].sort(byCodePoint);
  const memberMap = new Map(members.map(m => [m.id, m]));
  const axisList = cols.flatMap(col => {
    const ref = splitQualifiedRef(col);
    if (!ref) return [];
    const m = memberMap.get(ref[0]);
    const axis = matrixAxes(m?.matrix).find(a => a.id === ref[1]);
    if (!m || !axis) return [];
    const current = configs[m.id]?.[axis.id];
    const ordered = [...axis.values.map(v => v.code)].sort((a, b) => (a === current ? -1 : b === current ? 1 : 0));
    return [{ col, project: m.id, axisId: axis.id, current, values: ordered }];
  });

  const trial = cloneNested(configs);
  const assigned = new Set<string>(['pair']);
  const fixedCols = new Set(cols);
  for (const [p, cfg] of Object.entries(trial)) {
    for (const a of Object.keys(cfg)) {
      const col = `${p}.${a}`;
      if (!fixedCols.has(col)) assigned.add(col);
    }
  }

  let best: Record<string, Record<string, string>> | null = null;
  let bestDiff = Infinity;
  let visited = 0;

  const partialOk = (): boolean => {
    const flat = flattenConfigs(trial);
    for (const { rule } of optionRules) {
      if (rule.when) {
        let ready = true, matched = true;
        for (const [col, codes] of Object.entries(rule.when)) {
          if (!assigned.has(col)) {
            ready = false;
            break;
          }
          if (!codes.includes(flat[col] ?? '')) {
            matched = false;
            break;
          }
        }
        if (!ready || !matched) continue;
      }
      for (const [col, marks] of Object.entries(rule.cells)) {
        if (!assigned.has(col)) continue;
        if (!cellSelected(marks, flat[col])) return false;
      }
    }
    return true;
  };

  const search = (index: number, diff: number): void => {
    if (diff >= bestDiff || visited >= MAX_SEARCH_STATES) return;
    if (index === axisList.length) {
      visited++;
      const flat = flattenConfigs(trial);
      if (!members.every(m => buildConfigState(m.matrix, trial[m.id]).valid)) return;
      if (!optionRules.every(({ rule }) => ruleAllowsFlat(rule, flat))) return;
      bestDiff = diff;
      best = cloneNested(trial);
      return;
    }
    const item = at(axisList, index);
    for (const code of item.values) {
      must(trial[item.project], `trial config for ${item.project}`)[item.axisId] = code;
      assigned.add(item.col);
      const nextDiff = diff + (code === item.current ? 0 : 1);
      if (nextDiff < bestDiff && partialOk()) search(index + 1, nextDiff);
    }
    assigned.delete(item.col);
  };

  search(0, 0);
  return best;
}

export function solvePairOptions(input: SolvePairOptionsInput): PairSolveResult {
  const members = [...input.members].sort((a, b) => byCodePoint(a.id, b.id));
  const memberMap = new Map(members.map(m => [m.id, m]));
  const preserveExplicit = Boolean(input.preserveExplicit);

  const configs: Record<string, Record<string, string>> = {};
  const sizes: Record<string, Record<string, number>> = {};
  for (const m of members) {
    configs[m.id] = { ...m.config };
    const mSizes: Record<string, number> = { ...(m.size ?? {}) };
    if (!preserveExplicit) {
      for (const dim of m.matrix?.dimensions ?? []) {
        if (mSizes[dim.id] === undefined) mSizes[dim.id] = dim.default;
      }
    }
    sizes[m.id] = mSizes;
  }

  const activePairs = input.pairs
    .filter(p => memberMap.has(p.projects[0]) && memberMap.has(p.projects[1]))
    .map(doc => ({ key: pairKey(doc.projects[0], doc.projects[1]), doc }))
    .sort((a, b) => byCodePoint(a.key, b.key));

  const optionRules: { pairKey: string; rule: PairRule }[] = [];
  const followByTarget = new Map<string, PairFollowRule & { pairKey: string }>();
  const followsFrom = new Map<string, (PairFollowRule & { pairKey: string })[]>();
  const clashes: PairClash[] = [];
  const notices: PairNotice[] = [];

  for (const { key, doc } of activePairs) {
    for (const rule of doc.rules ?? []) {
      if (rule.target) continue;
      if (!rule.when && rule.cells.pair?.both === 'out') {
        clashes.push({ kind: 'incompatible', reason: rule.reason ?? `${doc.projects[0]} and ${doc.projects[1]} cannot be combined.`, pairs: [key] });
        continue;
      }
      optionRules.push({ pairKey: key, rule });
    }
    for (const follow of doc.follow ?? []) {
      const entry = { ...follow, pairKey: key };
      followByTarget.set(follow.target, entry);
      const list = followsFrom.get(follow.from) ?? [];
      list.push(entry);
      followsFrom.set(follow.from, list);
    }
  }

  const applyFollowersOnTrial = (trial: Record<string, Record<string, string>>, seedCol: string): void => {
    const queue = [seedCol];
    const visited = new Set<string>([seedCol]);
    while (queue.length) {
      const cur = queue.shift() as string;
      for (const follow of followsFrom.get(cur) ?? []) {
        if (visited.has(follow.target)) continue;
        visited.add(follow.target);
        const ref = splitQualifiedRef(follow.target);
        if (!ref) continue;
        const [pT, axisT] = ref;
        const member = memberMap.get(pT);
        const axis = matrixAxes(member?.matrix).find(a => a.id === axisT);
        if (!axis) continue;
        const flat = flattenConfigs(trial);
        const matching = axis.values.filter(v => {
          const nextFlat = { ...flat, [follow.target]: v.code };
          const ownValid = buildConfigState(member?.matrix, { ...trial[pT], [axisT]: v.code }).valid;
          return ownValid && optionRules.every(({ rule }) => {
            if (!rule.cells[follow.target]) return true;
            if (rule.when && !whenMatchesFlat(rule.when, nextFlat)) return true;
            return cellSelected(rule.cells[follow.target], v.code);
          });
        });
        const chosen = matching.find(v => v.code === trial[pT]?.[axisT]) ?? matching[0];
        if (chosen) {
          must(trial[pT], `trial config for ${pT}`)[axisT] = chosen.code;
          queue.push(follow.target);
        }
      }
    }
  };

  if (!preserveExplicit) {
    for (let pass = 0; pass < 16; pass++) {
      let changedAny = false;
      for (const follow of followByTarget.values()) {
        const ref = splitQualifiedRef(follow.target);
        if (!ref) continue;
        const [pT, axisT] = ref;
        const member = memberMap.get(pT);
        const axis = matrixAxes(member?.matrix).find(a => a.id === axisT);
        if (!axis) continue;
        const flat = flattenConfigs(configs);
        const valid = axis.values.filter(v => {
          const nextFlat = { ...flat, [follow.target]: v.code };
          const ownValid = buildConfigState(member?.matrix, { ...configs[pT], [axisT]: v.code }).valid;
          return ownValid && optionRules.every(({ rule }) => {
            if (!rule.cells[follow.target]) return true;
            if (rule.when && !whenMatchesFlat(rule.when, nextFlat)) return true;
            return cellSelected(rule.cells[follow.target], v.code);
          });
        });
        const cur = configs[pT]?.[axisT] ?? '';
        const firstValid = valid[0];
        if (firstValid && !valid.some(v => v.code === cur)) {
          const next = firstValid.code;
          must(configs[pT], `config for ${pT}`)[axisT] = next;
          notices.push({ kind: 'followed', project: pT, field: axisT, from: cur, to: next, reason: follow.label ?? `Follows ${follow.from}` });
          changedAny = true;
        }
      }
      for (const m of members) {
        for (const axis of matrixAxes(m.matrix)) {
          const col = `${m.id}.${axis.id}`;
          const cur = configs[m.id]?.[axis.id] ?? '';
          const flat = flattenConfigs(configs);
          const failing = optionRules.filter(({ rule }) => {
            if (rule.when && !whenMatchesFlat(rule.when, flat)) return false;
            if (rule.cells[col] && !cellSelected(rule.cells[col], cur)) return true;
            return Boolean(rule.when?.[col]) && !ruleAllowsFlat(rule, flat);
          });
          if (!failing.length) continue;
          const alternate = axis.values.find(v => {
            const trial = cloneNested(configs);
            must(trial[m.id], `trial config for ${m.id}`)[axis.id] = v.code;
            applyFollowersOnTrial(trial, col);
            const trialFlat = flattenConfigs(trial);
            if (!buildConfigState(m.matrix, trial[m.id]).valid) return false;
            return optionRules.every(({ rule }) => {
              if (rule.when && !whenMatchesFlat(rule.when, trialFlat)) return true;
              if (rule.cells[col]) return cellSelected(rule.cells[col], v.code);
              return !rule.when?.[col] || ruleAllowsFlat(rule, trialFlat);
            });
          });
          if (alternate && alternate.code !== cur) {
            must(configs[m.id], `config for ${m.id}`)[axis.id] = alternate.code;
            notices.push({
              kind: 'narrowed',
              project: m.id,
              field: axis.id,
              from: cur,
              to: alternate.code,
              reason: failing.find(f => f.rule.reason)?.rule.reason ?? `Adjusted ${axis.label || axis.id} for compatibility.`,
            });
            changedAny = true;
          }
        }
      }
      if (!changedAny) break;
    }

    const postFlat = flattenConfigs(configs);
    if (optionRules.some(({ rule }) => !ruleAllowsFlat(rule, postFlat))) {
      const solved = findMinimalValidConfigs(members, configs, optionRules);
      if (solved) {
        for (const m of members) {
          for (const axis of matrixAxes(m.matrix)) {
            const prev = configs[m.id]?.[axis.id] ?? '';
            const next = solved[m.id]?.[axis.id] ?? prev;
            if (next !== prev) {
              must(configs[m.id], `config for ${m.id}`)[axis.id] = next;
              const col = `${m.id}.${axis.id}`;
              const reason = optionRules.find(({ rule }) => rule.cells[col] || rule.when?.[col])?.rule.reason
                ?? `Adjusted ${axis.label || axis.id} for compatibility.`;
              notices.push({ kind: 'narrowed', project: m.id, field: axis.id, from: prev, to: next, reason });
            }
          }
        }
      }
    }
  }

  const finalFlat = flattenConfigs(configs);
  for (const { pairKey: pk, rule } of optionRules) {
    if (!ruleAllowsFlat(rule, finalFlat)) {
      const firstCol = Object.keys(rule.cells).find(c => c !== 'pair');
      const ref = firstCol ? splitQualifiedRef(firstCol) : null;
      clashes.push({
        kind: 'option',
        ...(ref ? { project: ref[0], field: ref[1] } : {}),
        reason: rule.reason ?? `Current option choices conflict with pair ${pk}.`,
        pairs: [pk],
      });
    }
  }

  const followCaptions = new Map<string, PairFollowCaption>();
  for (const follow of followByTarget.values()) {
    const targetRef = splitQualifiedRef(follow.target);
    const fromRef = splitQualifiedRef(follow.from);
    if (!targetRef || !fromRef) continue;
    followCaptions.set(follow.target, {
      project: targetRef[0],
      axis: targetRef[1],
      fromProject: fromRef[0],
      fromAxis: fromRef[1],
      label: follow.label ?? `Follows ${follow.from}`,
    });
  }

  const optionLocks = new Map<string, PairOptionLock>();
  for (const m of members) {
    for (const axis of matrixAxes(m.matrix)) {
      const col = `${m.id}.${axis.id}`;
      for (const val of axis.values) {
        const trial = cloneNested(configs);
        must(trial[m.id], `trial config for ${m.id}`)[axis.id] = val.code;
        applyFollowersOnTrial(trial, col);
        const trialFlat = flattenConfigs(trial);
        const reasons: string[] = [];
        const pairs: string[] = [];
        for (const { pairKey: pk, rule } of optionRules) {
          if (!ruleAllowsFlat(rule, trialFlat)) {
            if (rule.reason) reasons.push(rule.reason);
            if (!pairs.includes(pk)) pairs.push(pk);
          }
        }
        if (pairs.length) {
          optionLocks.set(`${col}|${val.code}`, {
            project: m.id,
            axis: axis.id,
            code: val.code,
            reasons: uniqueReasons(reasons.length ? reasons : [`Locked out by ${pairs.join(', ')}.`]),
            pairs,
          });
        }
      }
    }
  }

  const dsu = new DisjointSet();
  const dimInfo = new Map<string, { project: string; dim: string; min: number; max: number; step: number; grids: SnapGrid[]; fallback: number; reasons: string[]; pairs: string[] }>();
  for (const m of members) {
    for (const dim of m.matrix?.dimensions ?? []) {
      const eff = effectiveDimension(dim, configs[m.id]);
      const key = `${m.id}.${dim.id}`;
      dsu.add(key);
      dimInfo.set(key, {
        project: m.id,
        dim: dim.id,
        min: eff.min,
        max: eff.max,
        step: eff.step,
        grids: eff.snap ? [{ origin: eff.min, step: eff.step }] : [],
        fallback: eff.default,
        reasons: [],
        pairs: [],
      });
    }
  }

  const applyPairSize = (key: string, rule: PairSizeRule, pk: string): void => {
    const info = dimInfo.get(key);
    if (!info) return;
    if (rule.min !== undefined) info.min = Math.max(info.min, rule.min);
    if (rule.max !== undefined) info.max = Math.min(info.max, rule.max);
    if (rule.step !== undefined) info.step = Math.max(info.step, rule.step);
    if (rule.snap && (rule.step ?? info.step) > 0) {
      info.grids.push({ origin: rule.min ?? info.min, step: rule.step ?? info.step });
    }
    if (rule.reason) info.reasons.push(rule.reason);
    if (!info.pairs.includes(pk)) info.pairs.push(pk);
  };

  for (const { key: pk, doc } of activePairs) {
    for (const rule of doc.sizes ?? []) {
      if (rule.when && !whenMatchesFlat(rule.when, finalFlat)) continue;
      if (rule.equal) {
        const [aRef, bRef] = rule.equal;
        if (dimInfo.has(aRef) && dimInfo.has(bRef)) {
          dsu.union(aRef, bRef);
          applyPairSize(aRef, rule, pk);
          applyPairSize(bRef, rule, pk);
        }
      } else if (rule.dim) {
        if (rule.dim.includes('.')) applyPairSize(rule.dim, rule, pk);
        else {
          for (const proj of doc.projects) applyPairSize(`${proj}.${rule.dim}`, rule, pk);
        }
      }
    }
  }

  const sizeConstraints = new Map<string, PairSizeConstraint>();
  const changedDimKey = input.changed?.dim ? `${input.changed.project}.${input.changed.dim}` : null;

  for (const group of dsu.groups()) {
    const entries = group.map(k => [k, dimInfo.get(k)] as const).filter((e): e is readonly [string, NonNullable<typeof e[1]>] => Boolean(e[1]));
    if (!entries.length) continue;
    let low = -Infinity, high = Infinity, maxStep = 1;
    const grids: SnapGrid[] = [];
    const reasons: string[] = [];
    const pairs: string[] = [];
    for (const [, info] of entries) {
      low = Math.max(low, info.min);
      high = Math.min(high, info.max);
      maxStep = Math.max(maxStep, info.step);
      grids.push(...info.grids);
      reasons.push(...info.reasons);
      for (const pk of info.pairs) if (!pairs.includes(pk)) pairs.push(pk);
    }
    const firstInfo = at(entries, 0)[1];
    const cleanReasons = uniqueReasons(reasons);
    const range = intersectSizeRange(low, high, maxStep, grids);
    if (!range.ok) {
      clashes.push({
        kind: 'size',
        project: firstInfo.project,
        field: firstInfo.dim,
        reason: cleanReasons.join(' ') || `No valid shared size fits ${group.join(', ')}.`,
        pairs,
      });
    } else if (preserveExplicit) {
      const explicitVals = entries
        .map(([, info]) => sizes[info.project]?.[info.dim])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const distinct = new Set(explicitVals);
      const invalidVal = explicitVals.some(v => !onSizeGrid(v, range));
      if (distinct.size > 1 || invalidVal) {
        clashes.push({
          kind: 'size',
          project: firstInfo.project,
          field: firstInfo.dim,
          reason: cleanReasons.join(' ') || (distinct.size > 1
            ? `Linked sizes ${group.join(' and ')} disagree.`
            : range.snap
              ? `Size is outside the ${range.min} to ${range.max} mm (${range.step} mm step) grid.`
              : `Size is outside ${range.min} to ${range.max} mm.`),
          pairs,
        });
      }
    } else {
      let chosen: number | undefined;
      if (changedDimKey && group.includes(changedDimKey)) {
        const ref = splitQualifiedRef(changedDimKey);
        if (typeof input.changed?.value === 'number' && Number.isFinite(input.changed.value)) chosen = input.changed.value;
        else if (ref) chosen = sizes[ref[0]]?.[ref[1]];
      }
      if (chosen === undefined) {
        for (const [, info] of entries) {
          const val = sizes[info.project]?.[info.dim];
          if (typeof val === 'number' && Number.isFinite(val)) {
            chosen = val;
            break;
          }
        }
      }
      const nextVal = snapValueToRange(chosen ?? firstInfo.fallback, range);
      for (const [, info] of entries) {
        const targetSizes = must(sizes[info.project], `sizes for ${info.project}`);
        const prev = targetSizes[info.dim];
        targetSizes[info.dim] = nextVal;
        if (prev !== undefined && prev !== nextVal) {
          notices.push({
            kind: 'size-adjusted',
            project: info.project,
            field: info.dim,
            from: prev,
            to: nextVal,
            reason: cleanReasons[0] ?? `Adjusted ${info.dim} to ${nextVal} mm.`,
          });
        }
      }
    }

    for (const [key, info] of entries) {
      sizeConstraints.set(key, {
        project: info.project,
        dim: info.dim,
        min: range.min,
        max: range.max,
        step: range.step,
        snap: range.snap,
        linkedTo: group.filter(k => k !== key),
        reasons: cleanReasons,
      });
    }
  }

  const partEffects: Record<string, PairPartEffect> = Object.fromEntries(
    members.map(m => [m.id, { excludedRows: new Set<string>(), excludedGroups: new Set<string>(), excludedOccurrences: new Set<string>() }]),
  );
  const replacementClaims = new Map<string, { pair: string; pairLabel: string; reason: string }[]>();
  const extraParts: PairExtraPart[] = [];
  const seenExtras = new Set<string>();

  for (const { key: pk, doc } of activePairs) {
    const pairLabel = `${memberMap.get(doc.projects[0])?.label || doc.projects[0]} and ${memberMap.get(doc.projects[1])?.label || doc.projects[1]}`;
    for (const rule of doc.rules ?? []) {
      if (!rule.target) continue;
      if (rule.when && !whenMatchesFlat(rule.when, finalFlat)) continue;
      if (cellsSelected(rule.cells, finalFlat)) continue;
      const target = rule.target;
      const effect = partEffects[target.project];
      if (!effect) continue;
      if (target.row) effect.excludedRows.add(target.row);
      if (target.group) effect.excludedGroups.add(target.group);
      const expanded = expandTargetOccurrences(memberMap.get(target.project)?.matrix, target);
      for (const occ of expanded) effect.excludedOccurrences.add(occ);
      if (rule.replaces) {
        const claimKeys = new Set<string>([
          ...pairTargetKey(target),
          ...expanded.map(occ => `${target.project}:occ:${occ}`),
        ]);
        for (const ck of claimKeys) {
          const list = replacementClaims.get(ck) ?? [];
          list.push({ pair: pk, pairLabel, reason: rule.reason ?? '' });
          replacementClaims.set(ck, list);
        }
      }
    }
    for (const extra of doc.extra ?? []) {
      if (extra.when && !whenMatchesFlat(extra.when, finalFlat)) continue;
      if (extra.cells && !cellsSelected(extra.cells, finalFlat)) continue;
      const extraKey = `${pk}|${extra.id}`;
      if (!seenExtras.has(extraKey)) {
        seenExtras.add(extraKey);
        extraParts.push(extra);
      }
    }
  }

  const seenCompetingPairs = new Set<string>();
  for (const claims of replacementClaims.values()) {
    const byPair = new Map(claims.map(c => [c.pair, c]));
    if (byPair.size <= 1) continue;
    const sortedPairs = [...byPair.keys()].sort(byCodePoint);
    const sig = sortedPairs.join(',');
    if (seenCompetingPairs.has(sig)) continue;
    seenCompetingPairs.add(sig);
    const items = sortedPairs.map(p => must(byPair.get(p), `claim for ${p}`));
    const names = joinList(items.map(i => i.pairLabel), 'and');
    const detail = uniqueReasons(items.map(i => i.reason));
    clashes.push({
      kind: 'competing-replacement',
      reason: detail.length ? `Competing replacements between ${names}: ${detail.join(' ')}` : `Competing replacements between ${names}.`,
      pairs: sortedPairs,
    });
  }

  return {
    ok: clashes.length === 0,
    configs,
    sizes,
    optionLocks,
    followCaptions,
    sizeConstraints,
    partEffects,
    extraParts,
    notices,
    clashes,
  };
}

function matIdentity(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function matCompose(atCoords: readonly [number, number, number], rotateDeg: readonly [number, number, number] = [0, 0, 0]): number[] {
  const rx = (rotateDeg[0] * Math.PI) / 180;
  const ry = (rotateDeg[1] * Math.PI) / 180;
  const rz = (rotateDeg[2] * Math.PI) / 180;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const m00 = cy * cz;
  const m01 = -cy * sz;
  const m02 = sy;
  const m10 = cx * sz + sx * sy * cz;
  const m11 = cx * cz - sx * sy * sz;
  const m12 = -sx * cy;
  const m20 = sx * sz - cx * sy * cz;
  const m21 = sx * cz + cx * sy * sz;
  const m22 = cx * cy;
  return [m00, m10, m20, 0, m01, m11, m21, 0, m02, m12, m22, 0, atCoords[0], atCoords[1], atCoords[2], 1];
}

function matMul(a: Mat4, b: Mat4): number[] {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += (a[k * 4 + row] as number) * (b[col * 4 + k] as number);
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function matInvertRigid(m: Mat4): number[] {
  const r00 = m[0] as number, r10 = m[1] as number, r20 = m[2] as number;
  const r01 = m[4] as number, r11 = m[5] as number, r21 = m[6] as number;
  const r02 = m[8] as number, r12 = m[9] as number, r22 = m[10] as number;
  const tx = m[12] as number, ty = m[13] as number, tz = m[14] as number;
  return [
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    -(r00 * tx + r10 * ty + r20 * tz),
    -(r01 * tx + r11 * ty + r21 * tz),
    -(r02 * tx + r12 * ty + r22 * tz),
    1,
  ];
}

function matTransformPoint(m: Mat4, p: readonly [number, number, number]): [number, number, number] {
  const x = p[0], y = p[1], z = p[2];
  return [
    (m[0] as number) * x + (m[4] as number) * y + (m[8] as number) * z + (m[12] as number),
    (m[1] as number) * x + (m[5] as number) * y + (m[9] as number) * z + (m[13] as number),
    (m[2] as number) * x + (m[6] as number) * y + (m[10] as number) * z + (m[14] as number),
  ];
}

function matDifference(a: Mat4, b: Mat4): { distMm: number; rotMax: number } {
  const dx = (a[12] as number) - (b[12] as number);
  const dy = (a[13] as number) - (b[13] as number);
  const dz = (a[14] as number) - (b[14] as number);
  let rotMax = 0;
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 3; row++) {
      rotMax = Math.max(rotMax, Math.abs((a[col * 4 + row] as number) - (b[col * 4 + row] as number)));
    }
  }
  return { distMm: Math.hypot(dx, dy, dz), rotMax };
}

function evalCoord(coord: SeatCoordinate, size: Readonly<Record<string, number>>): number {
  return typeof coord === 'number' ? coord : (coord.plus ?? 0) + (coord.times ?? 1) * (size[coord.size] ?? 0);
}

function boxCenter(bounds: PairAlignBounds): [number, number, number] {
  return [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
}

function boxSpan(bounds: PairAlignBounds, axis: 'x' | 'y' | 'z'): number {
  const idx = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  return bounds.max[idx] - bounds.min[idx];
}

interface ResolvedEndpoint {
  poses: number[][];
  bounds: PairAlignBounds | null;
}

function resolvePlacePose(
  member: AlignMemberInput,
  place: MatrixPlace,
): { pose: number[]; bounds: PairAlignBounds | null } {
  const size = member.size ?? {};
  const occBounds = place.occurrence ? (member.resolveOccurrenceBounds?.(place.occurrence) ?? place.referenceBounds ?? null) : (place.referenceBounds ?? null);
  const atCoords: [number, number, number] = place.at
    ? [evalCoord(place.at[0], size), evalCoord(place.at[1], size), evalCoord(place.at[2], size)]
    : occBounds ? boxCenter(occBounds) : [0, 0, 0];
  return { pose: matCompose(atCoords, place.rotate ?? [0, 0, 0]), bounds: occBounds };
}

function resolveEndpoint(member: AlignMemberInput, ep: PairAlignEndpoint): { ok: true; value: ResolvedEndpoint } | { ok: false; reason: string } {
  const cfg = member.config ?? {};
  if (ep.places) {
    const poses: number[][] = [];
    for (const id of ep.places) {
      const place = resolveMatrixPlace(member.matrix, id, cfg);
      if (!place) return { ok: false, reason: `${member.id} has no active place ${id}.` };
      poses.push(resolvePlacePose(member, place).pose);
    }
    return { ok: true, value: { poses, bounds: null } };
  }
  if (ep.place) {
    const place = resolveMatrixPlace(member.matrix, ep.place, cfg);
    if (!place) return { ok: false, reason: `${member.id} has no active place ${ep.place}.` };
    const resolved = resolvePlacePose(member, place);
    return { ok: true, value: { poses: [resolved.pose], bounds: ep.referenceBounds ?? resolved.bounds } };
  }
  if (ep.occurrence) {
    const bounds = member.resolveOccurrenceBounds?.(ep.occurrence) ?? ep.referenceBounds ?? null;
    if (!bounds) return { ok: false, reason: `${member.id} could not resolve occurrence bounds for ${ep.occurrence}.` };
    return { ok: true, value: { poses: [matCompose(boxCenter(bounds), ep.rotate ?? [0, 0, 0])], bounds } };
  }
  const atCoords: [number, number, number] = ep.at ? [...ep.at] : [0, 0, 0];
  if (ep.datum) {
    const axes: readonly ['x' | 'y' | 'z', 0 | 1 | 2][] = [['x', 0], ['y', 1], ['z', 2]];
    for (const [axis, idx] of axes) {
      const name = ep.datum[axis];
      if (!name) continue;
      const val = member.resolveDatum?.(name, axis);
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return { ok: false, reason: `${member.id} could not resolve datum ${name} on ${axis}.` };
      }
      atCoords[idx] = val;
    }
  }
  return { ok: true, value: { poses: [matCompose(atCoords, ep.rotate ?? [0, 0, 0])], bounds: ep.referenceBounds ?? null } };
}

function emptyAlignFailure(reason: string): SolveAlignResult {
  return { ok: false, placements: {}, repeatCounts: {}, bounds: null, floorOffset: [0, 0, 0], reason };
}

export function solveAlignGraph(input: SolveAlignInput): SolveAlignResult {
  const members = [...input.members].sort((a, b) => byCodePoint(a.id, b.id));
  if (!members.length) return emptyAlignFailure('No members to align.');
  const memberMap = new Map(members.map(m => [m.id, m]));
  const flat = flattenConfigs(Object.fromEntries(members.map(m => [m.id, m.config ?? {}])));

  const activeAligns: { a: PairAlignEndpoint; b: PairAlignEndpoint; span?: { axis: 'x' | 'y' | 'z'; minLengthMm: number }; tol: number }[] = [];
  const repeatedIds = new Set<string>();

  for (const doc of [...input.pairs].sort((x, y) => byCodePoint(pairKey(x.projects[0], x.projects[1]), pairKey(y.projects[0], y.projects[1])))) {
    if (!memberMap.has(doc.projects[0]) || !memberMap.has(doc.projects[1])) continue;
    for (const rule of doc.align ?? []) {
      if (rule.when && !whenMatchesFlat(rule.when, flat)) continue;
      if (rule.a.repeat) repeatedIds.add(rule.a.project);
      if (rule.b.repeat) repeatedIds.add(rule.b.project);
      activeAligns.push({
        a: rule.a,
        b: rule.b,
        ...(rule.span ? { span: rule.span } : {}),
        tol: rule.toleranceMm ?? PAIR_CYCLE_TOLERANCE_MM,
      });
    }
  }

  const placements: Record<string, number[][]> = {};
  const repeatCounts: Record<string, number> = {};

  if (members.length === 1) {
    const only = at(members, 0);
    placements[only.id] = [matIdentity()];
    repeatCounts[only.id] = 1;
  } else {
    const rigidMembers = members.filter(m => !repeatedIds.has(m.id));
    if (!rigidMembers.length) return emptyAlignFailure('At least one member must be non-repeated to form a rigid alignment graph.');

    interface RigidEdge {
      from: string;
      to: string;
      fromPose: number[];
      toPose: number[];
      tol: number;
    }
    const rigidEdges = new Map<string, RigidEdge[]>();
    const repeatSpecs: { partner: string; target: string; partnerPoses: number[][]; targetPose: number[] }[] = [];

    for (const entry of activeAligns) {
      const mA = must(memberMap.get(entry.a.project), `member ${entry.a.project}`);
      const mB = must(memberMap.get(entry.b.project), `member ${entry.b.project}`);
      const resA = resolveEndpoint(mA, entry.a);
      if (!resA.ok) return emptyAlignFailure(resA.reason);
      const resB = resolveEndpoint(mB, entry.b);
      if (!resB.ok) return emptyAlignFailure(resB.reason);

      if (entry.span) {
        for (const [label, bounds] of [[mA.id, resA.value.bounds], [mB.id, resB.value.bounds]] as const) {
          if (!bounds) continue;
          const length = boxSpan(bounds, entry.span.axis);
          if (length < entry.span.minLengthMm - entry.tol) {
            return emptyAlignFailure(`${label} ${entry.span.axis} span is ${length.toFixed(2)} mm, below the required ${entry.span.minLengthMm} mm.`);
          }
        }
      }

      if (entry.a.repeat || entry.b.repeat) {
        const partnerId = entry.a.repeat ? entry.b.project : entry.a.project;
        const targetId = entry.a.repeat ? entry.a.project : entry.b.project;
        const partnerPoses = entry.a.repeat ? resB.value.poses : resA.value.poses;
        const targetPoses = entry.a.repeat ? resA.value.poses : resB.value.poses;
        const targetPose = targetPoses[0];
        if (!targetPose) return emptyAlignFailure(`${targetId} has no alignment pose.`);
        repeatSpecs.push({ partner: partnerId, target: targetId, partnerPoses, targetPose });
      } else {
        const poseA = resA.value.poses[0];
        const poseB = resB.value.poses[0];
        if (!poseA || !poseB) return emptyAlignFailure(`Alignment between ${mA.id} and ${mB.id} produced no pose.`);
        const listA = rigidEdges.get(mA.id) ?? [];
        listA.push({ from: mA.id, to: mB.id, fromPose: poseA, toPose: poseB, tol: entry.tol });
        rigidEdges.set(mA.id, listA);
        const listB = rigidEdges.get(mB.id) ?? [];
        listB.push({ from: mB.id, to: mA.id, fromPose: poseB, toPose: poseA, tol: entry.tol });
        rigidEdges.set(mB.id, listB);
      }
    }

    const rigidPlaced = new Map<string, number[]>();
    const rootId = at(rigidMembers, 0).id;
    rigidPlaced.set(rootId, matIdentity());
    const queue: string[] = [rootId];
    while (queue.length) {
      const cur = queue.shift() as string;
      const tCur = must(rigidPlaced.get(cur), `placement for ${cur}`);
      const neighbors = [...(rigidEdges.get(cur) ?? [])].sort((x, y) => byCodePoint(x.to, y.to));
      for (const edge of neighbors) {
        const candidate = matMul(matMul(tCur, edge.fromPose), matInvertRigid(edge.toPose));
        const existing = rigidPlaced.get(edge.to);
        if (!existing) {
          rigidPlaced.set(edge.to, candidate);
          queue.push(edge.to);
        } else {
          const diff = matDifference(existing, candidate);
          const cycleTol = Math.min(edge.tol, PAIR_CYCLE_TOLERANCE_MM);
          if (diff.distMm > cycleTol || diff.rotMax > 1e-4) {
            return emptyAlignFailure(
              `Alignment cycle between ${edge.from} and ${edge.to} disagrees by ${diff.distMm.toFixed(2)} mm (tolerance ${cycleTol} mm).`,
            );
          }
        }
      }
    }

    for (const m of rigidMembers) {
      const mat = rigidPlaced.get(m.id);
      if (!mat) return emptyAlignFailure(`No alignment path connects ${m.id} to ${rootId}.`);
      placements[m.id] = [mat];
      repeatCounts[m.id] = 1;
    }

    const pendingSpecs = [...repeatSpecs];
    while (pendingSpecs.length) {
      let progressed = false;
      for (let i = 0; i < pendingSpecs.length; ) {
        const spec = at(pendingSpecs, i);
        const partnerMats = placements[spec.partner];
        if (!partnerMats?.length) {
          i++;
          continue;
        }
        const invTarget = matInvertRigid(spec.targetPose);
        const mats: number[][] = [];
        for (const tPartner of partnerMats) {
          for (const pPose of spec.partnerPoses) mats.push(matMul(matMul(tPartner, pPose), invTarget));
        }
        const updated = [...(placements[spec.target] ?? []), ...mats];
        placements[spec.target] = updated;
        repeatCounts[spec.target] = updated.length;
        pendingSpecs.splice(i, 1);
        progressed = true;
      }
      if (!progressed) {
        const stuck = at(pendingSpecs, 0);
        return emptyAlignFailure(`Repeated member ${stuck.target} references unplaced partner ${stuck.partner}.`);
      }
    }

    for (const m of members) {
      if (!placements[m.id]?.length) return emptyAlignFailure(`No alignment path connects ${m.id}.`);
    }
  }

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let hasBounds = false;
  for (const m of members) {
    if (!m.bounds) continue;
    hasBounds = true;
    const { min, max } = m.bounds;
    const corners: [number, number, number][] = [
      [min[0], min[1], min[2]], [min[0], min[1], max[2]], [min[0], max[1], min[2]], [min[0], max[1], max[2]],
      [max[0], min[1], min[2]], [max[0], min[1], max[2]], [max[0], max[1], min[2]], [max[0], max[1], max[2]],
    ];
    for (const mat of placements[m.id] ?? []) {
      for (const corner of corners) {
        const [x, y, z] = matTransformPoint(mat, corner);
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
  }

  let floorOffset: [number, number, number] = [0, 0, 0];
  let combinedBounds: PairAlignBounds | null = hasBounds ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null;
  if (input.centerOnFloor !== false && combinedBounds) {
    const dx = -(minX + maxX) / 2;
    const dy = -(minY + maxY) / 2;
    const dz = -minZ;
    floorOffset = [dx, dy, dz];
    for (const list of Object.values(placements)) {
      for (const mat of list) {
        mat[12] = (mat[12] as number) + dx;
        mat[13] = (mat[13] as number) + dy;
        mat[14] = (mat[14] as number) + dz;
      }
    }
    combinedBounds = {
      min: [minX + dx, minY + dy, minZ + dz],
      max: [maxX + dx, maxY + dy, maxZ + dz],
    };
  }

  return {
    ok: true,
    placements,
    repeatCounts,
    bounds: combinedBounds,
    floorOffset,
    reason: '',
  };
}
