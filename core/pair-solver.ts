import { buildConfigState, coupledAxisComponents, matrixAxes, sizeKeyed, type BuildMatrix } from './build-lanes.js';
import { at, must } from './checked.js';
import { applySizeKeys, clampDimension, dimensionApplies, effectiveDimension } from './dimensions.js';
import { resolveMatrixPlace, type MatrixDocument, type MatrixPlace, type SeatCoordinate } from './matrix-document.js';
import { cellSelected, cellsSelected } from './matrix-selection-domain.js';
import { canonicalMemberIds, isValidMemberId, MEMBER_LIMIT } from './member-ids.js';
import {
  isCanonicalSizeCode,
  PAIR_CYCLE_TOLERANCE_MM,
  PAIR_DIR,
  PAIR_PROJECT_RE,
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
  matrix?: (BuildMatrix & Partial<Pick<MatrixDocument, 'partGroups' | 'places' | 'seats'>>) | null;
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

export interface ResolvedPairExtraPart extends PairExtraPart {
  pair: string;
  assetPath?: string;
}

export interface PairSolveResult {
  ok: boolean;
  configs: Record<string, Record<string, string>>;
  sizes: Record<string, Record<string, number>>;
  optionLocks: Map<string, PairOptionLock>;
  followCaptions: Map<string, PairFollowCaption>;
  sizeConstraints: Map<string, PairSizeConstraint>;
  partEffects: Record<string, PairPartEffect>;
  extraParts: ResolvedPairExtraPart[];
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
const ownGet = <T>(rec: Readonly<Record<string, T>> | null | undefined, key: string): T | undefined =>
  rec && Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined;
const safePairKey = (a: string, b: string): string | null =>
  PAIR_PROJECT_RE.test(a) && PAIR_PROJECT_RE.test(b) && a !== b ? pairKey(a, b) : null;
const UNLISTED_SENTINEL = '\u0000*';
const MAX_SEARCH_STEPS = 65_536;
const MAX_DEFERRED_ITERS = 1_024;

function isCanonicalSizeKeyCode(axis: { fromDimensions?: string[] }, code: string | undefined): boolean {
  return isCanonicalSizeCode(axis.fromDimensions, code);
}

function parseSizeKeyParts(axis: { fromDimensions?: string[] }, code: string | undefined): [string, number][] {
  if (!isCanonicalSizeKeyCode(axis, code)) return [];
  const parts = (code as string).split('X');
  const dims = axis.fromDimensions as string[];
  const out: [string, number][] = [];
  for (let i = 0; i < dims.length; i++) {
    const dimId = dims[i] as string;
    const num = Number(parts[i]);
    if (!Number.isFinite(num)) return [];
    out.push([dimId, num]);
  }
  return out;
}

function configForOwnState(
  matrix: BuildMatrix | null | undefined,
  cfg: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  if (!matrix || !cfg) return { ...(cfg ?? {}) };
  const out: Record<string, string> = { ...cfg };
  for (const axis of matrixAxes(matrix)) {
    if (!sizeKeyed(axis)) continue;
    const selected = out[axis.id];
    if (selected !== undefined && !axis.values.some(v => v.code === selected)) delete out[axis.id];
  }
  return out;
}

function canonicalMemberConfigValid(
  matrix: BuildMatrix | null | undefined,
  cfg: Readonly<Record<string, string>> | undefined,
): boolean {
  if (!matrix) return true;
  const filtered = configForOwnState(matrix, cfg);
  const state = buildConfigState(matrix, filtered);
  if (!state.valid) return false;
  for (const axis of matrixAxes(matrix)) {
    const selected = filtered[axis.id];
    if (selected !== undefined && state.config[axis.id] !== selected) return false;
  }
  return true;
}

function canonicalizeMemberConfigs(
  members: readonly PairSolverMemberInput[],
  configs: Readonly<Record<string, Record<string, string>>>,
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const m of members) {
    const raw = configs[m.id] ?? {};
    if (!m.matrix) {
      out[m.id] = { ...raw };
      continue;
    }
    const base = buildConfigState(m.matrix, configForOwnState(m.matrix, raw)).config;
    for (const axis of matrixAxes(m.matrix)) {
      if (sizeKeyed(axis) && raw[axis.id] !== undefined) base[axis.id] = raw[axis.id] as string;
    }
    out[m.id] = base;
  }
  return out;
}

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

function bigGcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function bigLcm(a: bigint, b: bigint): bigint {
  if (a === 0n || b === 0n) return 0n;
  return (a / bigGcd(a, b)) * b;
}

function decimalToRational(value: number): [bigint, bigint] {
  if (value === 0) return [0n, 1n];
  const neg = value < 0;
  const [mantissa = '0', expStr] = Math.abs(value).toString().split(/[eE]/);
  const exp = expStr ? Number(expStr) : 0;
  const [intPart = '0', fracPart = ''] = mantissa.split('.');
  const scaleExp = exp - fracPart.length;
  let num = BigInt(`${intPart}${fracPart}`);
  let den = 1n;
  if (scaleExp >= 0) num *= 10n ** BigInt(scaleExp);
  else den = 10n ** BigInt(-scaleExp);
  const g = bigGcd(num, den);
  return [neg ? -(num / g) : num / g, den / g];
}

function rationalCeil(value: number): number {
  if (!Number.isFinite(value)) return value;
  const [num, den] = decimalToRational(value);
  if (num >= 0n) return Number((num + den - 1n) / den);
  return Number(-((-num) / den));
}

function rationalFloor(value: number): number {
  if (!Number.isFinite(value)) return value;
  const [num, den] = decimalToRational(value);
  if (num >= 0n) return Number(num / den);
  return Number(-(((-num) + den - 1n) / den));
}

function intersectSizeRange(
  low: number,
  high: number,
  maxStep: number,
  grids: readonly SnapGrid[],
): IntersectedSizeRange {
  const intLow = rationalCeil(low);
  const intHigh = rationalFloor(high);
  if (intLow > intHigh) return { ok: false, min: intLow, max: intHigh, step: maxStep, snap: grids.length > 0, origin: intLow };
  if (!grids.length) return { ok: true, min: intLow, max: intHigh, step: maxStep, snap: false, origin: Number.isFinite(intLow) ? intLow : 0 };

  const parsedGrids: { oNum: bigint; oDen: bigint; sNum: bigint; sDen: bigint }[] = [];
  let commonDen = 1n;
  for (const grid of grids) {
    if (!Number.isFinite(grid.origin) || !Number.isFinite(grid.step) || grid.step <= 0) continue;
    const [oNum, oDen] = decimalToRational(grid.origin);
    const [sNum, sDen] = decimalToRational(grid.step);
    if (sNum <= 0n) continue;
    parsedGrids.push({ oNum, oDen, sNum, sDen });
    commonDen = bigLcm(commonDen, oDen);
    commonDen = bigLcm(commonDen, sDen);
  }
  if (!parsedGrids.length) return { ok: true, min: intLow, max: intHigh, step: maxStep, snap: false, origin: Number.isFinite(intLow) ? intLow : 0 };

  let curRem = 0n;
  let curMod = commonDen;
  for (const grid of parsedGrids) {
    const s = grid.sNum * (commonDen / grid.sDen);
    const o = grid.oNum * (commonDen / grid.oDen);
    const rem = ((o % s) + s) % s;
    const [g, x] = extGcd(curMod, s);
    const diff = rem - curRem;
    if (diff % g !== 0n) return { ok: false, min: intLow, max: intHigh, step: maxStep, snap: true, origin: intLow };
    const stepMod = s / g;
    const lcm = (curMod / g) * s;
    const k = ((((diff / g) * x) % stepMod) + stepMod) % stepMod;
    curRem = (curRem + curMod * k) % lcm;
    curMod = lcm;
  }

  const combOrigin = Number(curRem / commonDen);
  const combStep = Number(curMod / commonDen);
  const firstValid = Number.isFinite(intLow) ? combOrigin + Math.ceil((intLow - combOrigin) / combStep) * combStep : intLow;
  const lastValid = Number.isFinite(intHigh) ? combOrigin + Math.floor((intHigh - combOrigin) / combStep) * combStep : intHigh;
  if (Number.isFinite(firstValid) && Number.isFinite(lastValid) && firstValid > lastValid) {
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
  if (!Number.isInteger(value)) return false;
  if (value < range.min || value > range.max) return false;
  if (!range.snap || !(range.step > 0)) return true;
  const diff = BigInt(value) - BigInt(range.origin);
  return diff % BigInt(range.step) === 0n;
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

function partialWhenState(
  when: PairWhen | undefined,
  flat: Readonly<Record<string, string>>,
  assigned: ReadonlySet<string>,
): 'true' | 'false' | 'unknown' {
  if (!when) return 'true';
  let unknown = false;
  for (const [col, codes] of Object.entries(when)) {
    if (!assigned.has(col)) unknown = true;
    else if (!codes.includes(flat[col] ?? '')) return 'false';
  }
  return unknown ? 'unknown' : 'true';
}

function partialCellsState(
  cells: PairCells,
  flat: Readonly<Record<string, string>>,
  assigned: ReadonlySet<string>,
): 'true' | 'false' | 'unknown' {
  let unknown = false;
  for (const [col, marks] of Object.entries(cells)) {
    if (!assigned.has(col)) {
      unknown = true;
      continue;
    }
    if (!cellSelected(marks, flat[col])) return 'false';
  }
  return unknown ? 'unknown' : 'true';
}

type ConflictSet = Set<string> | null;

function matrixPlacesOf(
  project: string,
  placeId: string,
  projects: Readonly<Record<string, SelectionProjectInfo>> | undefined,
): readonly { id: string; when?: Record<string, string[]> }[] | null {
  const mat = ownGet(projects, project)?.matrix;
  if (!mat) return null;
  return [...(mat.places ?? []), ...(mat.seats ?? [])].filter(p => p.id === placeId);
}

function placeActiveUnderFlat(
  project: string,
  placeId: string,
  projects: Readonly<Record<string, SelectionProjectInfo>> | undefined,
  flat: Readonly<Record<string, string>>,
): boolean {
  const entries = matrixPlacesOf(project, placeId, projects);
  if (!entries) return true;
  return entries.some(p => !p.when || Object.entries(p.when).every(([axisId, codes]) => codes.includes(flat[`${project}.${axisId}`] ?? '')));
}

function placePossiblyActivePartially(
  project: string,
  placeId: string,
  projects: Readonly<Record<string, SelectionProjectInfo>> | undefined,
  flat: Readonly<Record<string, string>>,
  assigned: ReadonlySet<string>,
): boolean {
  const entries = matrixPlacesOf(project, placeId, projects);
  if (!entries) return true;
  return entries.some(p => !p.when || Object.entries(p.when).every(([axisId, codes]) => {
    const col = `${project}.${axisId}`;
    return !assigned.has(col) || codes.includes(flat[col] ?? '');
  }));
}

function alignConditionCols(
  summary: PairSummary,
  projects: Readonly<Record<string, SelectionProjectInfo>> | undefined,
): string[] {
  const cols = new Set<string>();
  for (const align of summary.aligns ?? []) {
    for (const col of Object.keys(align.when ?? {})) if (col !== 'pair') cols.add(col);
    for (const placeRef of align.places ?? []) {
      for (const entry of matrixPlacesOf(placeRef.project, placeRef.id, projects) ?? []) {
        for (const axisId of Object.keys(entry.when ?? {})) cols.add(`${placeRef.project}.${axisId}`);
      }
    }
  }
  return [...cols];
}

function alignConflictCols(
  activeEntries: readonly (readonly [string, PairSummary])[],
  projects: Readonly<Record<string, SelectionProjectInfo>> | undefined,
  assigned?: ReadonlySet<string>,
): Set<string> {
  const cols = new Set<string>();
  for (const [, summary] of activeEntries) {
    for (const col of alignConditionCols(summary, projects)) {
      if (!assigned || assigned.has(col)) cols.add(col);
    }
  }
  return cols;
}

function checkAlignTopology(
  members: readonly string[],
  rigidEdges: readonly (readonly [string, string])[],
  repeatSpecs: readonly { partner: string; target: string }[],
): boolean {
  if (members.length <= 1) return true;
  const repeatedIds = new Set(repeatSpecs.map(s => s.target));
  for (const [u, v] of rigidEdges) {
    if (repeatedIds.has(u) || repeatedIds.has(v)) return false;
  }
  const rigidMembers = members.filter(m => !repeatedIds.has(m));
  if (!rigidMembers.length) return false;
  const adj = new Map<string, string[]>();
  for (const [u, v] of rigidEdges) {
    const lu = adj.get(u) ?? [];
    lu.push(v);
    adj.set(u, lu);
    const lv = adj.get(v) ?? [];
    lv.push(u);
    adj.set(v, lv);
  }
  const placed = new Set<string>([at(rigidMembers, 0)]);
  const queue: string[] = [at(rigidMembers, 0)];
  while (queue.length) {
    const cur = queue.shift() as string;
    for (const next of adj.get(cur) ?? []) {
      if (!placed.has(next)) {
        placed.add(next);
        queue.push(next);
      }
    }
  }
  if (!rigidMembers.every(m => placed.has(m))) return false;
  const pending = [...repeatSpecs];
  while (pending.length) {
    let progressed = false;
    for (let i = 0; i < pending.length; ) {
      const spec = at(pending, i);
      if (!placed.has(spec.partner) || pending.some(other => other.target === spec.partner)) {
        i++;
        continue;
      }
      placed.add(spec.target);
      pending.splice(i, 1);
      progressed = true;
    }
    if (!progressed) return false;
  }
  return members.every(m => placed.has(m));
}

function isConnectedUnder(
  members: readonly string[],
  pairMap: ReadonlyMap<string, PairSummary>,
  flat: Readonly<Record<string, string>> | null,
  projects?: Readonly<Record<string, SelectionProjectInfo>>,
): boolean {
  if (members.length <= 1) return true;
  const activeSummaries: PairSummary[] = [];
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const pk = safePairKey(at(members, i), at(members, j));
      const summary = pk ? pairMap.get(pk) : undefined;
      if (summary && !summary.incompatible && summary.connects) activeSummaries.push(summary);
    }
  }
  if (flat === null) {
    const anyConditional = activeSummaries.some(s => (s.aligns ?? []).some(a => Boolean(a.when)));
    if (!anyConditional) {
      const rigidEdges: [string, string][] = [];
      const repeatSpecs: { partner: string; target: string }[] = [];
      for (const summary of activeSummaries) {
        const [p0, p1] = summary.projects;
        if (!summary.aligns?.length) {
          rigidEdges.push([p0, p1]);
          continue;
        }
        for (const a of summary.aligns) {
          if (a.repeat) repeatSpecs.push({ partner: a.repeat === p0 ? p1 : p0, target: a.repeat });
          else rigidEdges.push([p0, p1]);
        }
      }
      return checkAlignTopology(members, rigidEdges, repeatSpecs);
    }
    const start = at(members, 0);
    const seen = new Set<string>([start]);
    const queue: string[] = [start];
    while (queue.length) {
      const cur = queue.shift() as string;
      for (const next of members) {
        if (seen.has(next)) continue;
        const pk = safePairKey(cur, next);
        const summary = pk ? pairMap.get(pk) : undefined;
        if (summary && !summary.incompatible && summary.connects) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    return seen.size === members.length;
  }

  const rigidEdges: [string, string][] = [];
  const repeatSpecs: { partner: string; target: string }[] = [];
  for (const summary of activeSummaries) {
    const [p0, p1] = summary.projects;
    if (!summary.aligns?.length) {
      rigidEdges.push([p0, p1]);
      continue;
    }
    for (const a of summary.aligns) {
      if (!whenMatchesFlat(a.when, flat)) continue;
      if (!(a.places ?? []).every(p => placeActiveUnderFlat(p.project, p.id, projects, flat))) continue;
      if (a.repeat) repeatSpecs.push({ partner: a.repeat === p0 ? p1 : p0, target: a.repeat });
      else rigidEdges.push([p0, p1]);
    }
  }
  return checkAlignTopology(members, rigidEdges, repeatSpecs);
}

function alignActivePlacesOk(
  activeEntries: readonly (readonly [string, PairSummary])[],
  projects: Readonly<Record<string, SelectionProjectInfo>> | undefined,
  flat: Readonly<Record<string, string>>,
): { ok: boolean; pairs: string[] } {
  const badPairs: string[] = [];
  for (const [pk, summary] of activeEntries) {
    if (summary.incompatible) continue;
    for (const align of summary.aligns ?? []) {
      if (!whenMatchesFlat(align.when, flat)) continue;
      if ((align.places ?? []).some(p => !placeActiveUnderFlat(p.project, p.id, projects, flat))) {
        if (!badPairs.includes(pk)) badPairs.push(pk);
      }
    }
  }
  return { ok: badPairs.length === 0, pairs: badPairs };
}

function alignActivePlacesPartiallyOk(
  activeEntries: readonly (readonly [string, PairSummary])[],
  projects: Readonly<Record<string, SelectionProjectInfo>> | undefined,
  flat: Readonly<Record<string, string>>,
  assigned: ReadonlySet<string>,
): { ok: boolean; conflict: ConflictSet } {
  for (const [, summary] of activeEntries) {
    if (summary.incompatible) continue;
    for (const align of summary.aligns ?? []) {
      if (partialWhenState(align.when, flat, assigned) !== 'true') continue;
      for (const placeRef of align.places ?? []) {
        if (!placePossiblyActivePartially(placeRef.project, placeRef.id, projects, flat, assigned)) {
          const conflict = new Set<string>();
          for (const col of Object.keys(align.when ?? {})) if (col !== 'pair') conflict.add(col);
          for (const entry of matrixPlacesOf(placeRef.project, placeRef.id, projects) ?? []) {
            for (const axisId of Object.keys(entry.when ?? {})) {
              const col = `${placeRef.project}.${axisId}`;
              if (assigned.has(col)) conflict.add(col);
            }
          }
          return { ok: false, conflict };
        }
      }
    }
  }
  return { ok: true, conflict: null };
}

function isConnectedPartially(
  members: readonly string[],
  pairMap: ReadonlyMap<string, PairSummary>,
  flat: Readonly<Record<string, string>>,
  assigned: ReadonlySet<string>,
  projects?: Readonly<Record<string, SelectionProjectInfo>>,
): boolean {
  if (members.length <= 1) return true;
  const defRepeated = new Set<string>();
  const defRigid: [string, string][] = [];
  const possibleRepeatTargets = new Set<string>();
  const possibleRigid: [string, string][] = [];
  const possibleAny: [string, string][] = [];
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const u = at(members, i), v = at(members, j);
      const pk = safePairKey(u, v);
      const summary = pk ? pairMap.get(pk) : undefined;
      if (!summary || summary.incompatible || !summary.connects) continue;
      if (!summary.aligns?.length) {
        defRigid.push([u, v]);
        possibleRigid.push([u, v]);
        possibleAny.push([u, v]);
        continue;
      }
      for (const a of summary.aligns) {
        const wState = partialWhenState(a.when, flat, assigned);
        if (wState === 'false') continue;
        const placesPossible = (a.places ?? []).every(p => placePossiblyActivePartially(p.project, p.id, projects, flat, assigned));
        if (!placesPossible) continue;
        possibleAny.push([u, v]);
        if (a.repeat) {
          possibleRepeatTargets.add(a.repeat);
          if (wState === 'true') defRepeated.add(a.repeat);
        } else {
          possibleRigid.push([u, v]);
          if (wState === 'true') defRigid.push([u, v]);
        }
      }
    }
  }
  for (const [u, v] of defRigid) {
    if (defRepeated.has(u) || defRepeated.has(v)) return false;
  }
  if (defRepeated.size >= members.length) return false;
  const mustBeRigid = members.filter(m => !possibleRepeatTargets.has(m));
  if (mustBeRigid.length > 1) {
    const rigidAdj = new Map<string, string[]>();
    for (const [u, v] of possibleRigid) {
      if (defRepeated.has(u) || defRepeated.has(v)) continue;
      const lu = rigidAdj.get(u) ?? [];
      lu.push(v);
      rigidAdj.set(u, lu);
      const lv = rigidAdj.get(v) ?? [];
      lv.push(u);
      rigidAdj.set(v, lv);
    }
    const rSeen = new Set<string>([at(mustBeRigid, 0)]);
    const rQueue: string[] = [at(mustBeRigid, 0)];
    while (rQueue.length) {
      const cur = rQueue.shift() as string;
      for (const next of rigidAdj.get(cur) ?? []) {
        if (!rSeen.has(next)) {
          rSeen.add(next);
          rQueue.push(next);
        }
      }
    }
    if (!mustBeRigid.every(m => rSeen.has(m))) return false;
  }
  const adj = new Map<string, string[]>();
  for (const [u, v] of possibleAny) {
    const lu = adj.get(u) ?? [];
    lu.push(v);
    adj.set(u, lu);
    const lv = adj.get(v) ?? [];
    lv.push(u);
    adj.set(v, lv);
  }
  const start = at(members, 0);
  const seen = new Set<string>([start]);
  const queue: string[] = [start];
  while (queue.length) {
    const cur = queue.shift() as string;
    for (const next of adj.get(cur) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen.size === members.length;
}

const DEFAULT_OUT_CELLS: PairCells = { pair: { both: 'out' } };

interface PendingSnap {
  min?: number;
  step?: number;
  cols: string[];
}

interface BoundEntry {
  val: number;
  cols: string[];
}

interface ResolvedDimInfo {
  project: string;
  dim: string;
  min: number;
  max: number;
  step: number;
  explicitGrids: (SnapGrid & { cols: string[] })[];
  pendingSnaps: PendingSnap[];
  valuePins: BoundEntry[];
  lowerBounds: BoundEntry[];
  upperBounds: BoundEntry[];
  unionCols: Set<string>;
  fallback: number;
  reasons: string[];
  pairs: string[];
}

interface ResolvedSizeGroup {
  keys: string[];
  entries: readonly (readonly [string, ResolvedDimInfo])[];
  range: IntersectedSizeRange;
  reasons: string[];
  pairs: string[];
  conflictCols: Set<string>;
  activeCols: Set<string>;
}

function resolveSizeGroups(
  members: readonly string[],
  activeEntries: readonly (readonly [string, Pick<PairSummary, 'projects' | 'sizes'>])[],
  projects: Readonly<Record<string, SelectionProjectInfo>>,
  flat: Readonly<Record<string, string>>,
  options: {
    createUndeclared?: boolean;
    partialAssigned?: ReadonlySet<string>;
    ignoreSizeKeyPins?: ReadonlySet<string>;
    explicitSizePins?: Readonly<Record<string, number>>;
  } = {},
): ResolvedSizeGroup[] {
  const dsu = new DisjointSet();
  const dimInfo = new Map<string, ResolvedDimInfo>();
  const partialAssigned = options.partialAssigned;
  const condMinColsByKey = new Map<string, Set<string>>();
  const condStepColsByKey = new Map<string, Set<string>>();
  const noteCond = (map: Map<string, Set<string>>, key: string, cols: Iterable<string>): void => {
    let set = map.get(key);
    if (!set) {
      set = new Set<string>();
      map.set(key, set);
    }
    for (const c of cols) if (c !== 'pair') set.add(c);
  };
  const touchDim = (key: string): ResolvedDimInfo => {
    dsu.add(key);
    let info = dimInfo.get(key);
    if (!info) {
      const ref = splitQualifiedRef(key);
      info = {
        project: ref ? ref[0] : '',
        dim: ref ? ref[1] : key,
        min: -Infinity,
        max: Infinity,
        step: 1,
        explicitGrids: [],
        pendingSnaps: [],
        valuePins: [],
        lowerBounds: [],
        upperBounds: [],
        unionCols: new Set<string>(),
        fallback: 0,
        reasons: [],
        pairs: [],
      };
      dimInfo.set(key, info);
    }
    return info;
  };

  for (const id of members) {
    const memberCfg: Record<string, string> = {};
    for (const [k, v] of Object.entries(flat)) {
      if (k.startsWith(`${id}.`)) memberCfg[k.slice(id.length + 1)] = v;
    }
    for (const dim of projects[id]?.matrix?.dimensions ?? []) {
      const key = `${id}.${dim.id}`;
      dsu.add(key);
      const dimWhen: PairWhen | undefined = dim.when
        ? Object.fromEntries(Object.entries(dim.when).map(([axisId, codes]) => [`${id}.${axisId}`, codes]))
        : undefined;
      const dimWhenCols = Object.keys(dimWhen ?? {});
      if (dimWhenCols.length) noteCond(condMinColsByKey, key, dimWhenCols);
      for (const b of dim.bounds ?? []) {
        const cols = Object.keys(b.when ?? {}).map(axisId => `${id}.${axisId}`);
        if (typeof b.min === 'number' && Number.isFinite(b.min)) noteCond(condMinColsByKey, key, cols);
        if (typeof b.step === 'number' && Number.isFinite(b.step) && b.step > 0) noteCond(condStepColsByKey, key, cols);
      }
      const lowerBounds: BoundEntry[] = [{ val: dim.min, cols: [] }];
      const upperBounds: BoundEntry[] = [{ val: dim.max, cols: [] }];
      const boundCols: string[] = [];
      if (partialAssigned) {
        const appliesState = dimWhen ? partialWhenState(dimWhen, flat, partialAssigned) : 'true';
        const boundsReady = (dim.bounds ?? []).every(b => Object.keys(b.when ?? {}).every(axisId => partialAssigned.has(`${id}.${axisId}`)));
        let min = dim.min, max = dim.max, step = dim.step, snap = Boolean(dim.snap);
        for (const b of dim.bounds ?? []) {
          const qualifiedWhen: PairWhen = Object.fromEntries(Object.entries(b.when ?? {}).map(([axisId, codes]) => [`${id}.${axisId}`, codes]));
          if (partialWhenState(qualifiedWhen, flat, partialAssigned) !== 'true') continue;
          const cols = Object.keys(qualifiedWhen);
          if (typeof b.min === 'number' && Number.isFinite(b.min)) {
            min = Math.max(min, b.min);
            lowerBounds.push({ val: b.min, cols });
          }
          if (typeof b.max === 'number' && Number.isFinite(b.max)) {
            max = Math.min(max, b.max);
            upperBounds.push({ val: b.max, cols });
          }
          if (typeof b.step === 'number' && Number.isFinite(b.step) && b.step > 0) step = Math.max(step, b.step);
          if (b.snap) snap = true;
          boundCols.push(...cols);
        }
        if (min > max) max = min;
        if (appliesState === 'false' && boundsReady) {
          const fixedVal = clampDimension(dim, dim.default, memberCfg);
          const pinCols = [...dimWhenCols, ...boundCols];
          const snapCols = new Set<string>(boundCols);
          for (const c of condMinColsByKey.get(key) ?? []) snapCols.add(c);
          for (const c of condStepColsByKey.get(key) ?? []) snapCols.add(c);
          dimInfo.set(key, {
            project: id,
            dim: dim.id,
            min,
            max,
            step: Math.max(1, step),
            explicitGrids: snap && step > 0 ? [{ origin: min, step, cols: [...snapCols] }] : [],
            pendingSnaps: [],
            valuePins: [{ val: fixedVal, cols: pinCols }],
            lowerBounds,
            upperBounds,
            unionCols: new Set<string>(),
            fallback: fixedVal,
            reasons: [],
            pairs: [],
          });
        } else {
          const snapCols = new Set<string>(boundCols);
          for (const c of condMinColsByKey.get(key) ?? []) snapCols.add(c);
          for (const c of condStepColsByKey.get(key) ?? []) snapCols.add(c);
          dimInfo.set(key, {
            project: id,
            dim: dim.id,
            min,
            max,
            step,
            explicitGrids: snap && boundsReady && appliesState === 'true' && step > 0 ? [{ origin: min, step, cols: [...snapCols] }] : [],
            pendingSnaps: [],
            valuePins: [],
            lowerBounds,
            upperBounds,
            unionCols: new Set<string>(),
            fallback: dim.default,
            reasons: [],
            pairs: [],
          });
        }
      } else {
        const eff = effectiveDimension(dim, memberCfg);
        for (const b of dim.bounds ?? []) {
          const qualifiedWhen: PairWhen = Object.fromEntries(Object.entries(b.when ?? {}).map(([axisId, codes]) => [`${id}.${axisId}`, codes]));
          if (!whenMatchesFlat(qualifiedWhen, flat)) continue;
          const cols = Object.keys(qualifiedWhen);
          if (typeof b.min === 'number' && Number.isFinite(b.min)) lowerBounds.push({ val: b.min, cols });
          if (typeof b.max === 'number' && Number.isFinite(b.max)) upperBounds.push({ val: b.max, cols });
          boundCols.push(...cols);
        }
        if (!dimensionApplies(dim, memberCfg)) {
          const fixedVal = clampDimension(dim, dim.default, memberCfg);
          const pinCols = [...dimWhenCols, ...boundCols];
          const snapCols = new Set<string>(boundCols);
          for (const c of condMinColsByKey.get(key) ?? []) snapCols.add(c);
          for (const c of condStepColsByKey.get(key) ?? []) snapCols.add(c);
          dimInfo.set(key, {
            project: id,
            dim: dim.id,
            min: eff.min,
            max: eff.max,
            step: Math.max(1, eff.step),
            explicitGrids: eff.snap && eff.step > 0 ? [{ origin: eff.min, step: eff.step, cols: [...snapCols] }] : [],
            pendingSnaps: [],
            valuePins: [{ val: fixedVal, cols: pinCols }],
            lowerBounds,
            upperBounds,
            unionCols: new Set<string>(),
            fallback: fixedVal,
            reasons: [],
            pairs: [],
          });
        } else {
          const snapCols = new Set<string>(boundCols);
          for (const c of condMinColsByKey.get(key) ?? []) snapCols.add(c);
          for (const c of condStepColsByKey.get(key) ?? []) snapCols.add(c);
          dimInfo.set(key, {
            project: id,
            dim: dim.id,
            min: eff.min,
            max: eff.max,
            step: eff.step,
            explicitGrids: eff.snap ? [{ origin: eff.min, step: eff.step, cols: [...snapCols] }] : [],
            pendingSnaps: [],
            valuePins: [],
            lowerBounds,
            upperBounds,
            unionCols: new Set<string>(),
            fallback: eff.default,
            reasons: [],
            pairs: [],
          });
        }
      }
    }
    for (const axis of matrixAxes(projects[id]?.matrix)) {
      if (!sizeKeyed(axis)) continue;
      const col = `${id}.${axis.id}`;
      if (options.ignoreSizeKeyPins?.has(col)) continue;
      const isAssigned = partialAssigned ? partialAssigned.has(col) : flat[col] !== undefined;
      if (!isAssigned) continue;
      for (const [dimId, num] of parseSizeKeyParts(axis, flat[col])) {
        const info = dimInfo.get(`${id}.${dimId}`);
        if (!info) continue;
        info.valuePins.push({ val: num, cols: [col] });
      }
    }
  }
  if (options.explicitSizePins) {
    for (const [key, val] of Object.entries(options.explicitSizePins)) {
      const info = dimInfo.get(key);
      if (info && Number.isFinite(val)) info.valuePins.push({ val, cols: [] });
    }
  }

  const knownQualifiedDims = new Set<string>();
  if (options.createUndeclared) {
    for (const [, summary] of activeEntries) {
      for (const rule of summary.sizes ?? []) {
        if (rule.equal) {
          knownQualifiedDims.add(rule.equal[0]);
          knownQualifiedDims.add(rule.equal[1]);
        } else if (rule.dim && rule.dim.includes('.')) {
          knownQualifiedDims.add(rule.dim);
        }
      }
    }
  }

  const ruleTargets = (summary: Pick<PairSummary, 'projects'>, rule: PairSizeRule): string[] => {
    if (rule.equal) return [rule.equal[0], rule.equal[1]];
    if (!rule.dim) return [];
    if (rule.dim.includes('.')) return [rule.dim];
    const targets = summary.projects.map(p => `${p}.${rule.dim}`).filter(k => dimInfo.has(k) || knownQualifiedDims.has(k));
    return targets.length ? targets : (options.createUndeclared ? [`${pairKey(summary.projects[0], summary.projects[1])}:${rule.dim}`] : []);
  };

  for (const [, summary] of activeEntries) {
    for (const rule of summary.sizes ?? []) {
      if (!rule.when) continue;
      const wCols = Object.keys(rule.when).filter(c => c !== 'pair');
      for (const target of ruleTargets(summary, rule)) {
        if (rule.min !== undefined) noteCond(condMinColsByKey, target, wCols);
        if (rule.step !== undefined) noteCond(condStepColsByKey, target, wCols);
      }
    }
  }

  const applyRule = (key: string, rule: PairSizeRule, pk: string, isUnion: boolean): void => {
    const info = options.createUndeclared ? touchDim(key) : dimInfo.get(key);
    if (!info) return;
    const wCols = Object.keys(rule.when ?? {}).filter(c => c !== 'pair');
    if (isUnion) for (const c of wCols) info.unionCols.add(c);
    if (rule.min !== undefined) {
      info.min = Math.max(info.min, rule.min);
      info.lowerBounds.push({ val: rule.min, cols: wCols });
    }
    if (rule.max !== undefined) {
      info.max = Math.min(info.max, rule.max);
      info.upperBounds.push({ val: rule.max, cols: wCols });
    }
    if (rule.step !== undefined) info.step = Math.max(info.step, rule.step);
    if (rule.snap) {
      info.pendingSnaps.push({
        ...(rule.min !== undefined ? { min: rule.min } : {}),
        ...(rule.step !== undefined ? { step: rule.step } : {}),
        cols: wCols,
      });
    }
    if (rule.reason) info.reasons.push(rule.reason);
    if (!info.pairs.includes(pk)) info.pairs.push(pk);
  };

  for (const [pk, summary] of activeEntries) {
    for (const rule of summary.sizes ?? []) {
      if (partialAssigned) {
        if (partialWhenState(rule.when, flat, partialAssigned) !== 'true') continue;
      } else if (rule.when && !whenMatchesFlat(rule.when, flat)) {
        continue;
      }
      if (rule.equal) {
        const [aRef, bRef] = rule.equal;
        if (options.createUndeclared || (dimInfo.has(aRef) && dimInfo.has(bRef))) {
          dsu.union(aRef, bRef);
          applyRule(aRef, rule, pk, true);
          applyRule(bRef, rule, pk, true);
        }
      } else if (rule.dim) {
        for (const target of ruleTargets(summary, rule)) applyRule(target, rule, pk, false);
      }
    }
  }

  const out: ResolvedSizeGroup[] = [];
  for (const group of dsu.groups()) {
    const entries = group.map(k => [k, dimInfo.get(k)] as const).filter((e): e is readonly [string, ResolvedDimInfo] => Boolean(e[1]));
    if (!entries.length) continue;
    let low = -Infinity, high = Infinity, maxStep = 1;
    const grids: SnapGrid[] = [];
    const gridCols = new Set<string>();
    const pending: PendingSnap[] = [];
    const valuePins: BoundEntry[] = [];
    const lowerBounds: BoundEntry[] = [];
    const upperBounds: BoundEntry[] = [];
    const unionCols = new Set<string>();
    const reasons: string[] = [];
    const pairs: string[] = [];
    for (const [, info] of entries) {
      low = Math.max(low, info.min);
      high = Math.min(high, info.max);
      maxStep = Math.max(maxStep, info.step);
      for (const g of info.explicitGrids) {
        grids.push({ origin: g.origin, step: g.step });
        for (const c of g.cols) gridCols.add(c);
      }
      pending.push(...info.pendingSnaps);
      valuePins.push(...info.valuePins);
      lowerBounds.push(...info.lowerBounds);
      upperBounds.push(...info.upperBounds);
      for (const c of info.unionCols) unionCols.add(c);
      reasons.push(...info.reasons);
      for (const pk of info.pairs) if (!pairs.includes(pk)) pairs.push(pk);
    }
    const deferredExtraCols = new Set<string>();
    for (const ps of pending) {
      const minColsForGroup = group.flatMap(k => [...(condMinColsByKey.get(k) ?? [])]);
      const stepColsForGroup = group.flatMap(k => [...(condStepColsByKey.get(k) ?? [])]);
      if (partialAssigned) {
        if (ps.min === undefined && minColsForGroup.some(c => !partialAssigned.has(c))) continue;
        if (ps.step === undefined && stepColsForGroup.some(c => !partialAssigned.has(c))) continue;
      }
      const snapStep = ps.step ?? maxStep;
      const snapOrigin = ps.min !== undefined ? ps.min : (Number.isFinite(low) ? low : 0);
      if (snapStep > 0) {
        grids.push({ origin: snapOrigin, step: snapStep });
        for (const c of ps.cols) gridCols.add(c);
        if (ps.min === undefined) for (const c of minColsForGroup) deferredExtraCols.add(c);
        if (ps.step === undefined) for (const c of stepColsForGroup) deferredExtraCols.add(c);
      }
    }
    for (const pin of valuePins) {
      low = Math.max(low, pin.val);
      high = Math.min(high, pin.val);
      lowerBounds.push(pin);
      upperBounds.push(pin);
    }
    const range = intersectSizeRange(low, high, maxStep, grids);
    const activeCols = new Set<string>(unionCols);
    for (const c of gridCols) activeCols.add(c);
    for (const c of deferredExtraCols) activeCols.add(c);
    for (const lb of lowerBounds) if (lb.val >= low - 1e-9) for (const c of lb.cols) activeCols.add(c);
    for (const ub of upperBounds) if (ub.val <= high + 1e-9) for (const c of ub.cols) activeCols.add(c);
    const conflictCols = new Set<string>(unionCols);
    if (!range.ok) {
      const intLow = rationalCeil(low);
      const intHigh = rationalFloor(high);
      if (intLow > intHigh) {
        let bestPairCols: string[] | null = null;
        for (const lb of lowerBounds) {
          for (const ub of upperBounds) {
            if (rationalCeil(lb.val) > rationalFloor(ub.val)) {
              const merged = [...new Set([...lb.cols, ...ub.cols])];
              if (bestPairCols === null || merged.length < bestPairCols.length) bestPairCols = merged;
            }
          }
        }
        for (const c of bestPairCols ?? []) conflictCols.add(c);
      } else {
        for (const c of gridCols) conflictCols.add(c);
        for (const c of deferredExtraCols) conflictCols.add(c);
        let bestLow: BoundEntry | null = null;
        for (const lb of lowerBounds) {
          if (lb.val >= low - 1e-9 && (bestLow === null || lb.cols.length < bestLow.cols.length)) bestLow = lb;
        }
        let bestHigh: BoundEntry | null = null;
        for (const ub of upperBounds) {
          if (ub.val <= high + 1e-9 && (bestHigh === null || ub.cols.length < bestHigh.cols.length)) bestHigh = ub;
        }
        for (const c of bestLow?.cols ?? []) conflictCols.add(c);
        for (const c of bestHigh?.cols ?? []) conflictCols.add(c);
      }
    }
    out.push({ keys: group, entries, range, reasons: uniqueReasons(reasons), pairs, conflictCols, activeCols });
  }
  return out;
}

function sizeRangeCount(range: IntersectedSizeRange): bigint | null {
  if (!range.ok) return 0n;
  if (!Number.isFinite(range.min) || !Number.isFinite(range.max)) return null;
  const step = BigInt(range.snap && range.step > 0 ? range.step : 1);
  return (BigInt(range.max) - BigInt(range.min)) / step + 1n;
}

function checkSizesUnderFlat(
  members: readonly string[],
  activeEntries: readonly (readonly [string, PairSummary])[],
  projects: Readonly<Record<string, SelectionProjectInfo>>,
  flat: Readonly<Record<string, string>>,
  partialAssigned?: ReadonlySet<string>,
  explicitSizePins?: Readonly<Record<string, number>>,
): { ok: boolean; reasons: string[]; pairs: string[]; conflict: ConflictSet } {
  const groups = resolveSizeGroups(members, activeEntries, projects, flat, {
    createUndeclared: true,
    ...(partialAssigned ? { partialAssigned } : {}),
    ...(explicitSizePins ? { explicitSizePins } : {}),
  });
  const failReasons: string[] = [];
  const failPairs = new Set<string>();
  const conflict = new Set<string>();
  const groupByKey = new Map<string, ResolvedSizeGroup>();
  for (const group of groups) {
    for (const k of group.keys) groupByKey.set(k, group);
    if (!group.range.ok) {
      failReasons.push(...(group.reasons.length ? group.reasons : [`No shared size fits ${group.keys.join(', ')}.`]));
      for (const pk of group.pairs) failPairs.add(pk);
      for (const col of group.conflictCols) conflict.add(col);
    }
  }
  if (!failReasons.length) {
    interface UnlistedAxisConstraint {
      col: string;
      distinctGroups: ResolvedSizeGroup[];
      listedTuples: Set<string>;
      mentionedByGroup: Map<ResolvedSizeGroup, Set<number>>;
    }
    const constraints: UnlistedAxisConstraint[] = [];
    for (const id of members) {
      for (const axis of matrixAxes(projects[id]?.matrix)) {
        if (!sizeKeyed(axis)) continue;
        const col = `${id}.${axis.id}`;
        const isAssigned = partialAssigned ? partialAssigned.has(col) : flat[col] !== undefined;
        if (!isAssigned) continue;
        if (flat[col] !== UNLISTED_SENTINEL) {
          if (!isCanonicalSizeKeyCode(axis, flat[col])) {
            failReasons.push(`${col} value ${flat[col]} is not a valid canonical size.`);
            conflict.add(col);
          }
          continue;
        }
        const dims = axis.fromDimensions ?? [];
        const dimGroups = dims.map(d => groupByKey.get(`${id}.${d}`));
        if (!dims.length || dimGroups.some(g => !g || !g.range.ok)) {
          failReasons.push(`No valid size fits ${col}.`);
          conflict.add(col);
          continue;
        }
        const resolvedDimGroups = dimGroups as ResolvedSizeGroup[];
        const distinctGroups = [...new Set(resolvedDimGroups)];
        const groupIdxMap = new Map(distinctGroups.map((g, idx) => [g, idx]));
        const listedTuples = new Set<string>();
        const mentionedByGroup = new Map<ResolvedSizeGroup, Set<number>>(
          distinctGroups.map(g => [g, new Set<number>()]),
        );
        for (const v of axis.values) {
          const parts = parseSizeKeyParts(axis, v.code);
          if (parts.length !== dims.length) continue;
          const tuple = new Array<number | undefined>(distinctGroups.length);
          let valid = true;
          for (let i = 0; i < parts.length; i++) {
            const num = at(parts, i)[1];
            const g = at(resolvedDimGroups, i);
            if (!onSizeGrid(num, g.range)) {
              valid = false;
              break;
            }
            const gIdx = must(groupIdxMap.get(g), `group index for ${col}`);
            if (tuple[gIdx] !== undefined && tuple[gIdx] !== num) {
              valid = false;
              break;
            }
            tuple[gIdx] = num;
          }
          if (valid) {
            listedTuples.add(tuple.join('|'));
            for (let i = 0; i < distinctGroups.length; i++) {
              must(mentionedByGroup.get(at(distinctGroups, i)), `mentioned for ${col}`).add(tuple[i] as number);
            }
          }
        }
        constraints.push({ col, distinctGroups, listedTuples, mentionedByGroup });
      }
    }
    if (constraints.length && !failReasons.length) {
      const visited = new Set<number>();
      for (let startIdx = 0; startIdx < constraints.length; startIdx++) {
        if (visited.has(startIdx)) continue;
        const compIndices: number[] = [startIdx];
        visited.add(startIdx);
        for (let q = 0; q < compIndices.length; q++) {
          const cur = at(constraints, at(compIndices, q));
          for (let j = 0; j < constraints.length; j++) {
            if (visited.has(j)) continue;
            if (at(constraints, j).distinctGroups.some(g => cur.mentionedByGroup.has(g))) {
              visited.add(j);
              compIndices.push(j);
            }
          }
        }
        let active = compIndices.map(i => at(constraints, i));
        let eliminated = true;
        let mentioned = new Map<ResolvedSizeGroup, Set<number>>();
        while (eliminated && active.length) {
          eliminated = false;
          mentioned = new Map<ResolvedSizeGroup, Set<number>>();
          for (const ac of active) {
            for (const [g, nums] of ac.mentionedByGroup) {
              let set = mentioned.get(g);
              if (!set) {
                set = new Set<number>();
                mentioned.set(g, set);
              }
              for (const n of nums) set.add(n);
            }
          }
          for (const [g, nums] of mentioned) {
            const count = sizeRangeCount(g.range);
            if (count === null || count > BigInt(nums.size)) {
              active = active.filter(ac => !ac.mentionedByGroup.has(g));
              eliminated = true;
              break;
            }
          }
        }
        if (!active.length) continue;
        const degree = new Map<ResolvedSizeGroup, number>();
        for (const ac of active) {
          for (const g of ac.distinctGroups) degree.set(g, (degree.get(g) ?? 0) + 1);
        }
        const remGroups = [...mentioned.keys()].sort((a, b) => {
          const da = mentioned.get(a)?.size ?? 0;
          const db = mentioned.get(b)?.size ?? 0;
          if (da !== db) return da - db;
          return (degree.get(b) ?? 0) - (degree.get(a) ?? 0);
        });
        const remIdx = new Map(remGroups.map((g, idx) => [g, idx]));
        const domains = remGroups.map(g => [...(mentioned.get(g) ?? [])].sort((a, b) => a - b));
        const checksAtDepth: { groupIndices: number[]; listedTuples: Set<string> }[][] = remGroups.map(() => []);
        for (const ac of active) {
          const groupIndices = ac.distinctGroups.map(g => must(remIdx.get(g), `rem group index for ${ac.col}`));
          const lastDepth = Math.max(...groupIndices);
          at(checksAtDepth, lastDepth).push({ groupIndices, listedTuples: ac.listedTuples });
        }
        const assignedVals = new Array<number>(remGroups.length);
        let found = false;
        let dfsSteps = 0;
        const dfs = (depth: number): void => {
          if (found || dfsSteps >= MAX_SEARCH_STEPS) return;
          if (depth === remGroups.length) {
            found = true;
            return;
          }
          const checks = at(checksAtDepth, depth);
          for (const val of at(domains, depth)) {
            dfsSteps++;
            if (dfsSteps > MAX_SEARCH_STEPS) return;
            assignedVals[depth] = val;
            let blocked = false;
            for (const chk of checks) {
              const key = chk.groupIndices.map(i => assignedVals[i]).join('|');
              if (chk.listedTuples.has(key)) {
                blocked = true;
                break;
              }
            }
            if (blocked) continue;
            dfs(depth + 1);
            if (found) return;
          }
        };
        dfs(0);
        if (!found) {
          const groupNames = remGroups.flatMap(g => g.keys);
          const groupReasons = remGroups.flatMap(g => g.reasons);
          failReasons.push(...(groupReasons.length ? groupReasons : [`No shared size fits ${groupNames.join(', ')}.`]));
          for (const ac of active) conflict.add(ac.col);
          for (const g of remGroups) {
            for (const pk of g.pairs) failPairs.add(pk);
            for (const c of g.activeCols) conflict.add(c);
          }
        }
      }
    }
  }
  return {
    ok: failReasons.length === 0,
    reasons: uniqueReasons(failReasons),
    pairs: [...failPairs].sort(byCodePoint),
    conflict: failReasons.length === 0 ? null : conflict,
  };
}

function expandSummaryTargetKeys(
  targetKey: string,
  projects: Readonly<Record<string, SelectionProjectInfo>>,
): string[] {
  const keys = new Set<string>([targetKey]);
  const firstColon = targetKey.indexOf(':');
  const secondColon = firstColon >= 0 ? targetKey.indexOf(':', firstColon + 1) : -1;
  if (firstColon > 0 && secondColon > firstColon + 1) {
    const project = targetKey.slice(0, firstColon);
    const kind = targetKey.slice(firstColon + 1, secondColon);
    const name = targetKey.slice(secondColon + 1);
    const mat = ownGet(projects, project)?.matrix;
    if (kind === 'group') {
      for (const occ of ownGet(mat?.partGroups, name) ?? []) keys.add(`${project}:occ:${occ}`);
    } else if (kind === 'row') {
      for (const row of mat?.rows ?? []) {
        if (row.kind !== 'option' && row.id === name) {
          for (const occ of row.occurrences ?? []) keys.add(`${project}:occ:${occ}`);
        }
      }
    }
  }
  return [...keys];
}

function checkCompetingReplacementsUnderFlat(
  activeEntries: readonly (readonly [string, PairSummary])[],
  projects: Readonly<Record<string, SelectionProjectInfo>>,
  labelOf: (id: string) => string,
  flat: Readonly<Record<string, string>>,
  partialAssigned?: ReadonlySet<string>,
): { ok: boolean; reasons: string[]; pairs: string[]; conflict: ConflictSet } {
  const claimsByTarget = new Map<string, { pair: string; pairLabel: string; reason: string; cols: string[] }[]>();
  for (const [key, summary] of activeEntries) {
    const pairLabel = `${labelOf(summary.projects[0])} and ${labelOf(summary.projects[1])}`;
    for (const rep of summary.replaces ?? []) {
      const cells = rep.cells ?? DEFAULT_OUT_CELLS;
      if (partialAssigned) {
        if (partialWhenState(rep.when, flat, partialAssigned) !== 'true') continue;
        if (partialCellsState(cells, flat, partialAssigned) !== 'false') continue;
      } else {
        if (rep.when && !whenMatchesFlat(rep.when, flat)) continue;
        if (cellsSelected(cells, flat)) continue;
      }
      const cols: string[] = [];
      for (const col of Object.keys(rep.when ?? {})) if (col !== 'pair') cols.push(col);
      for (const [col, marks] of Object.entries(cells)) {
        if (col === 'pair') continue;
        if ((!partialAssigned || partialAssigned.has(col)) && !cellSelected(marks, flat[col])) cols.push(col);
      }
      for (const targetKey of expandSummaryTargetKeys(rep.target, projects)) {
        const list = claimsByTarget.get(targetKey) ?? [];
        list.push({ pair: key, pairLabel, reason: rep.reason ?? '', cols });
        claimsByTarget.set(targetKey, list);
      }
    }
  }
  const reasons: string[] = [];
  const pairs = new Set<string>();
  const conflict = new Set<string>();
  const seenSig = new Set<string>();
  for (const claims of claimsByTarget.values()) {
    const byPair = new Map(claims.map(c => [c.pair, c]));
    if (byPair.size > 1) {
      const sorted = [...byPair.keys()].sort(byCodePoint);
      const sig = sorted.join(',');
      if (seenSig.has(sig)) continue;
      seenSig.add(sig);
      for (const pk of sorted) pairs.add(pk);
      const items = sorted.map(p => must(byPair.get(p), `claim for ${p}`));
      for (const item of items) for (const col of item.cols) conflict.add(col);
      const pairNames = joinList(items.map(c => c.pairLabel), 'and');
      const detail = uniqueReasons(items.map(c => c.reason));
      reasons.push(detail.length ? `Competing replacements between ${pairNames}: ${detail.join(' ')}` : `Competing replacements between ${pairNames}.`);
    }
  }
  return {
    ok: reasons.length === 0,
    reasons: uniqueReasons(reasons),
    pairs: [...pairs].sort(byCodePoint),
    conflict: reasons.length === 0 ? null : conflict,
  };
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
      const pk = safePairKey(existing, cand);
      if (pk && pairMap.get(pk)?.incompatible) return false;
    }
    return isConnectedUnder(expanded, pairMap, null);
  });
}

export function evaluateSelection(
  ids: Iterable<string>,
  pairIndex: Readonly<Record<string, PairSummary | PairMatrixDocument>>,
  projects: Readonly<Record<string, SelectionProjectInfo>>,
): SelectionEvaluation {
  const rawList = [...ids].map(raw => String(raw ?? '').trim());
  if (!rawList.length) {
    const reason = 'Select at least one project.';
    return { ok: false, members: [], activePairs: [], code: 'empty', reason, reasons: [reason] };
  }
  const malformed = [...new Set(rawList.filter(id => !isValidMemberId(id) || !PAIR_PROJECT_RE.test(id)))].sort(byCodePoint);
  if (malformed.length) {
    const reason = `Unknown project: ${malformed.map(id => id || '(empty)').join(', ')}.`;
    return { ok: false, members: canonicalMemberIds(rawList), activePairs: [], code: 'unknown', reason, reasons: [reason] };
  }
  const members = canonicalMemberIds(rawList);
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
  const labelOf = (id: string): string => ownGet(projects, id)?.label || id;
  const allProjectIds = Object.keys(projects).filter(id => PAIR_PROJECT_RE.test(id)).sort(byCodePoint);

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
  const colTier = new Map<string, number>();
  const colDegree = new Map<string, number>();
  const preferredCodes = new Map<string, Set<string>>();
  const discouragedCodes = new Map<string, Set<string>>();
  const coupledCols = new Set<string>();

  const noteCol = (col: string, codes: Iterable<string>, tier: number): void => {
    if (col === 'pair') return;
    let set = mentionedCodes.get(col);
    if (!set) {
      set = new Set<string>();
      mentionedCodes.set(col, set);
    }
    for (const c of codes) set.add(c);
    colTier.set(col, Math.min(colTier.get(col) ?? 9, tier));
    colDegree.set(col, (colDegree.get(col) ?? 0) + 1);
  };
  const markCodeBias = (map: Map<string, Set<string>>, col: string, code: string): void => {
    if (col === 'pair') return;
    let set = map.get(col);
    if (!set) {
      set = new Set<string>();
      map.set(col, set);
    }
    set.add(code);
  };

  for (const [, summary] of activeEntries) {
    for (const rule of summary.rules ?? []) {
      for (const [col, codes] of Object.entries(rule.when ?? {})) noteCol(col, codes, 0);
      for (const [col, marks] of Object.entries(rule.cells)) {
        noteCol(col, Object.keys(marks), 0);
        for (const [code, mark] of Object.entries(marks)) {
          if (mark === 'need') markCodeBias(preferredCodes, col, code);
          else if (mark === 'out') markCodeBias(discouragedCodes, col, code);
        }
      }
    }
    for (const align of summary.aligns ?? []) {
      for (const [col, codes] of Object.entries(align.when ?? {})) {
        noteCol(col, codes, 1);
        for (const code of codes) markCodeBias(preferredCodes, col, code);
      }
      for (const placeRef of align.places ?? []) {
        for (const entry of matrixPlacesOf(placeRef.project, placeRef.id, projects) ?? []) {
          for (const [axisId, codes] of Object.entries(entry.when ?? {})) {
            const col = `${placeRef.project}.${axisId}`;
            noteCol(col, codes, 1);
            for (const code of codes) markCodeBias(preferredCodes, col, code);
          }
        }
      }
    }
    for (const rep of summary.replaces ?? []) {
      for (const [col, codes] of Object.entries(rep.when ?? {})) noteCol(col, codes, 2);
      for (const [col, marks] of Object.entries(rep.cells ?? {})) noteCol(col, Object.keys(marks), 2);
    }
    for (const size of summary.sizes ?? []) {
      for (const [col, codes] of Object.entries(size.when ?? {})) noteCol(col, codes, 3);
    }
  }
  let hasOwnOptionRows = false;
  for (const id of members) {
    const mat = projects[id]?.matrix;
    if (!mat) continue;
    for (const row of mat.rows ?? []) {
      if (row.kind !== 'option') continue;
      hasOwnOptionRows = true;
      if (row.optAxis) coupledCols.add(`${id}.${row.optAxis}`);
      for (const k of Object.keys(row.when ?? {})) coupledCols.add(`${id}.${k}`);
      for (const k of Object.keys(row.cells ?? {})) coupledCols.add(`${id}.${k}`);
    }
    for (const dim of mat.dimensions ?? []) {
      for (const [axisId, codes] of Object.entries(dim.when ?? {})) noteCol(`${id}.${axisId}`, codes, 3);
      for (const b of dim.bounds ?? []) {
        for (const [axisId, codes] of Object.entries(b.when ?? {})) noteCol(`${id}.${axisId}`, codes, 3);
      }
    }
    const components = coupledAxisComponents(mat) ?? [];
    for (const comp of components) {
      if (comp.some(a => mentionedCodes.has(`${id}.${a.id}`))) {
        for (const a of comp) {
          coupledCols.add(`${id}.${a.id}`);
          noteCol(`${id}.${a.id}`, a.values.map(v => v.code), 0);
        }
      }
    }
  }

  const allOptionRules = activeEntries.flatMap(([, s]) => s.rules ?? []);
  const domains = new Map<string, string[]>();
  const unaryReasons: string[] = [];
  for (const col of [...mentionedCodes.keys()].sort(byCodePoint)) {
    const ref = splitQualifiedRef(col);
    if (!ref) continue;
    const [proj, axisId] = ref;
    const axis = matrixAxes(projects[proj]?.matrix).find(a => a.id === axisId);
    let vals: string[];
    if (axis) {
      if (sizeKeyed(axis)) {
        vals = [...axis.values.map(v => v.code).filter(code => isCanonicalSizeKeyCode(axis, code)), UNLISTED_SENTINEL];
      } else if (coupledCols.has(col)) {
        vals = axis.values.map(v => v.code);
      } else {
        const mentioned = mentionedCodes.get(col) ?? new Set<string>();
        const kept: string[] = [];
        let extraAdded = false;
        for (const v of axis.values) {
          if (mentioned.has(v.code)) kept.push(v.code);
          else if (!extraAdded) {
            kept.push(v.code);
            extraAdded = true;
          }
        }
        vals = kept;
      }
    } else {
      vals = [...(mentionedCodes.get(col) ?? [])].sort(byCodePoint).concat(UNLISTED_SENTINEL);
    }
    const filtered = vals.filter(code => {
      for (const rule of allOptionRules) {
        if (rule.when || !rule.cells[col]) continue;
        if (!cellSelected(rule.cells[col], code)) {
          if (rule.reason) unaryReasons.push(rule.reason);
          return false;
        }
      }
      return true;
    });
    if (!filtered.length) {
      const rs = uniqueReasons(unaryReasons.length ? unaryReasons : allOptionRules.flatMap(r => r.reason ? [r.reason] : []));
      const reasons = rs.length ? rs : ['No valid combination of options satisfies all selected projects.'];
      return { ok: false, members, activePairs, code: 'options', reason: reasons.join(' '), reasons };
    }
    const pref = preferredCodes.get(col);
    const disc = discouragedCodes.get(col);
    filtered.sort((a, b) => {
      const sa = (pref?.has(a) ? 0 : 1) + (disc?.has(a) ? 2 : 0) + (a === UNLISTED_SENTINEL ? 1 : 0);
      const sb = (pref?.has(b) ? 0 : 1) + (disc?.has(b) ? 2 : 0) + (b === UNLISTED_SENTINEL ? 1 : 0);
      return sa - sb;
    });
    domains.set(col, filtered);
  }

  const axisList = [...domains.keys()].sort((a, b) => {
    const ta = colTier.get(a) ?? 9, tb = colTier.get(b) ?? 9;
    if (ta !== tb) return ta - tb;
    const da = domains.get(a)?.length ?? 0, db = domains.get(b)?.length ?? 0;
    if (da !== db) return da - db;
    const ga = colDegree.get(a) ?? 0, gb = colDegree.get(b) ?? 0;
    if (ga !== gb) return gb - ga;
    return byCodePoint(a, b);
  });

  const lastIndexByMember = new Map<string, number>();
  axisList.forEach((col, index) => {
    const ref = splitQualifiedRef(col);
    if (ref) lastIndexByMember.set(ref[0], index);
  });

  const runSearch = (mode: 'full' | 'options' | 'align' | 'replaces'): {
    found: boolean;
    exhausted: boolean;
    optionReasons: string[];
    replaceReasons: string[];
    sizeReasons: string[];
  } => {
    const flat: Record<string, string> = { pair: 'both' };
    const assigned = new Set<string>(['pair']);
    let steps = 0;
    let found = false;
    let exhausted = false;
    const optionReasons: string[] = [];
    const replaceReasons: string[] = [];
    const sizeReasons: string[] = [];

    const memberOwnMatrixOk = (id: string): boolean => {
      const mat = projects[id]?.matrix;
      if (!mat) return true;
      const memberCfg: Record<string, string> = {};
      for (const col of axisList) {
        if (col.startsWith(`${id}.`) && assigned.has(col)) memberCfg[col.slice(id.length + 1)] = flat[col] ?? '';
      }
      return canonicalMemberConfigValid(mat, memberCfg);
    };

    const memberAssignedCols = (id: string): Set<string> => {
      const out = new Set<string>();
      for (const col of axisList) {
        if (col.startsWith(`${id}.`) && assigned.has(col)) out.add(col);
      }
      return out;
    };

    const partialOptionsCheck = (): { ok: true } | { ok: false; conflict: ConflictSet } => {
      for (const rule of allOptionRules) {
        if (partialWhenState(rule.when, flat, assigned) !== 'true') continue;
        for (const [col, marks] of Object.entries(rule.cells)) {
          if (!assigned.has(col)) continue;
          if (!cellSelected(marks, flat[col])) {
            if (rule.reason) optionReasons.push(rule.reason);
            const conflict = new Set<string>();
            for (const wCol of Object.keys(rule.when ?? {})) if (wCol !== 'pair') conflict.add(wCol);
            if (col !== 'pair') conflict.add(col);
            return { ok: false, conflict };
          }
        }
      }
      return { ok: true };
    };

    const partialChecks = (lastAssignedProj: string | null, index: number): { ok: true } | { ok: false; conflict: ConflictSet } => {
      const opt = partialOptionsCheck();
      if (!opt.ok) return opt;
      if (lastAssignedProj && lastIndexByMember.get(lastAssignedProj) === index && !memberOwnMatrixOk(lastAssignedProj)) {
        return { ok: false, conflict: memberAssignedCols(lastAssignedProj) };
      }
      if (mode !== 'options') {
        if (!isConnectedPartially(members, pairMap, flat, assigned, projects)) {
          return { ok: false, conflict: alignConflictCols(activeEntries, projects, assigned) };
        }
        const activePlaces = alignActivePlacesPartiallyOk(activeEntries, projects, flat, assigned);
        if (!activePlaces.ok) return { ok: false, conflict: activePlaces.conflict };
      }
      if (mode === 'replaces' || mode === 'full') {
        const rep = checkCompetingReplacementsUnderFlat(activeEntries, projects, labelOf, flat, assigned);
        if (!rep.ok) {
          replaceReasons.push(...rep.reasons);
          return { ok: false, conflict: rep.conflict };
        }
      }
      if (mode === 'full') {
        const sz = checkSizesUnderFlat(members, activeEntries, projects, flat, assigned);
        if (!sz.ok) {
          sizeReasons.push(...sz.reasons);
          return { ok: false, conflict: sz.conflict };
        }
      }
      return { ok: true };
    };

    const evaluateLeaf = (): { ok: true } | { ok: false; conflict: ConflictSet } => {
      for (const id of members) {
        if (!memberOwnMatrixOk(id)) return { ok: false, conflict: memberAssignedCols(id) };
      }
      for (const rule of allOptionRules) {
        if (!ruleAllowsFlat(rule, flat)) {
          if (rule.reason) optionReasons.push(rule.reason);
          const conflict = new Set<string>();
          for (const wCol of Object.keys(rule.when ?? {})) if (wCol !== 'pair') conflict.add(wCol);
          for (const [col, marks] of Object.entries(rule.cells)) {
            if (col !== 'pair' && !cellSelected(marks, flat[col])) conflict.add(col);
          }
          return { ok: false, conflict };
        }
      }
      if (mode === 'options') return { ok: true };
      if (!isConnectedUnder(members, pairMap, flat, projects) || !alignActivePlacesOk(activeEntries, projects, flat).ok) {
        return { ok: false, conflict: alignConflictCols(activeEntries, projects, assigned) };
      }
      if (mode === 'align') return { ok: true };
      const rep = checkCompetingReplacementsUnderFlat(activeEntries, projects, labelOf, flat);
      if (!rep.ok) {
        replaceReasons.push(...rep.reasons);
        return { ok: false, conflict: rep.conflict };
      }
      if (mode === 'replaces') return { ok: true };
      const sz = checkSizesUnderFlat(members, activeEntries, projects, flat);
      if (!sz.ok) {
        sizeReasons.push(...sz.reasons);
        return { ok: false, conflict: sz.conflict };
      }
      return { ok: true };
    };

    const search = (index: number): ConflictSet => {
      if (found || exhausted) return null;
      if (index === axisList.length) {
        if (steps >= MAX_SEARCH_STEPS) {
          exhausted = true;
          return null;
        }
        steps++;
        const leaf = evaluateLeaf();
        if (leaf.ok) {
          found = true;
          return null;
        }
        return leaf.conflict;
      }
      const col = at(axisList, index);
      const ref = splitQualifiedRef(col);
      const proj = ref ? ref[0] : null;
      const vals = domains.get(col) ?? [];
      let combined: Set<string> | null = new Set<string>();
      for (const code of vals) {
        if (steps >= MAX_SEARCH_STEPS) {
          exhausted = true;
          delete flat[col];
          assigned.delete(col);
          return null;
        }
        steps++;
        flat[col] = code;
        assigned.add(col);
        const partial = partialChecks(proj, index);
        const branchConflict = partial.ok ? search(index + 1) : partial.conflict;
        if (found || exhausted) {
          delete flat[col];
          assigned.delete(col);
          return null;
        }
        if (branchConflict !== null && !branchConflict.has(col)) {
          delete flat[col];
          assigned.delete(col);
          return branchConflict;
        }
        if (branchConflict === null) combined = null;
        else if (combined !== null) for (const c of branchConflict) combined.add(c);
      }
      delete flat[col];
      assigned.delete(col);
      if (combined !== null) combined.delete(col);
      return combined;
    };

    if (partialChecks(null, -1).ok) search(0);
    return { found, exhausted, optionReasons, replaceReasons, sizeReasons };
  };

  const fullRes = runSearch('full');
  if (fullRes.found) return { ok: true, members, activePairs, code: 'ok', reason: '', reasons: [] };
  if (fullRes.exhausted) {
    const reason = 'Could not verify a compatible combination within the search limit.';
    return { ok: false, members, activePairs, code: 'options', reason, reasons: [reason] };
  }

  if (allOptionRules.length || hasOwnOptionRows) {
    const optRes = runSearch('options');
    if (!optRes.found) {
      const rs = uniqueReasons(optRes.optionReasons.length ? optRes.optionReasons : allOptionRules.flatMap(r => r.reason ? [r.reason] : []));
      const reasons = rs.length ? rs : ['No valid combination of options satisfies all selected projects.'];
      return { ok: false, members, activePairs, code: 'options', reason: reasons.join(' '), reasons };
    }
  }
  const hasAlignPlaceCheck = activeEntries.some(
    ([, s]) => alignConditionCols(s, projects).length > 0
      || (s.aligns ?? []).some(a => Boolean(a.repeat) || (a.places?.length ?? 0) > 0),
  );
  if (hasAlignPlaceCheck) {
    const alignRes = runSearch('align');
    if (!alignRes.found) {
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
  }
  const pairsWithReplaces = activeEntries.filter(([, s]) => (s.replaces?.length ?? 0) > 0).length;
  if (pairsWithReplaces >= 2) {
    const repRes = runSearch('replaces');
    if (!repRes.found) {
      const reasons = uniqueReasons(repRes.replaceReasons.length ? repRes.replaceReasons : fullRes.replaceReasons);
      return { ok: false, members, activePairs, code: 'competing-replacement', reason: reasons[0] ?? 'Competing part replacements between selected projects.', reasons };
    }
  }
  const reasons = uniqueReasons(fullRes.sizeReasons.length ? fullRes.sizeReasons : ['No shared size fits all selected projects.']);
  return { ok: false, members, activePairs, code: 'sizes', reason: reasons.join(' '), reasons };
}

export function canUntickMember(
  ids: Iterable<string>,
  removeId: string,
  pairIndex: Readonly<Record<string, PairSummary | PairMatrixDocument>>,
  projects: Readonly<Record<string, SelectionProjectInfo>>,
): UntickEvaluation {
  const rawList = [...ids].map(raw => String(raw ?? '').trim());
  const drop = String(removeId ?? '').trim();
  const badIds = new Set<string>();
  if (!isValidMemberId(drop) || !PAIR_PROJECT_RE.test(drop) || !Object.prototype.hasOwnProperty.call(projects, drop)) badIds.add(drop || '(empty)');
  for (const id of rawList) {
    if (!isValidMemberId(id) || !PAIR_PROJECT_RE.test(id) || !Object.prototype.hasOwnProperty.call(projects, id)) badIds.add(id || '(empty)');
  }
  if (badIds.size) {
    const sortedBad = [...badIds].sort(byCodePoint);
    return {
      ok: false,
      remaining: canonicalMemberIds(rawList.filter(id => id !== drop)),
      code: 'unknown',
      reason: `Unknown project: ${sortedBad.join(', ')}.`,
    };
  }
  const remaining = rawList.filter(id => id !== drop);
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
  if (target.group) return [...(ownGet(matrix?.partGroups, target.group) ?? [])];
  if (target.row) {
    const out: string[] = [];
    for (const row of matrix?.rows ?? []) {
      if (row.kind !== 'option' && row.id === target.row) out.push(...(row.occurrences ?? []));
    }
    return out;
  }
  return [];
}

function findMinimalValidConfigs(
  members: readonly PairSolverMemberInput[],
  configs: Readonly<Record<string, Readonly<Record<string, string>>>>,
  optionRules: readonly { pairKey: string; rule: PairRule }[],
  activeSummaries: readonly (readonly [string, PairSummary])[],
  pairSummaryMap: ReadonlyMap<string, PairSummary>,
  selectionProjects: Readonly<Record<string, SelectionProjectInfo>>,
  labelOf: (id: string) => string,
  requireConnect: boolean,
  pinnedCol: string | null,
  followTargets: ReadonlySet<string>,
  allowedChangeCols?: ReadonlySet<string>,
  explicitSizePins?: Readonly<Record<string, number>>,
): Record<string, Record<string, string>> | null {
  const memberIds = members.map(m => m.id);
  const constrainedCols = new Set<string>();
  const addCol = (col: string): void => {
    if (col !== 'pair') constrainedCols.add(col);
  };
  for (const col of allowedChangeCols ?? []) addCol(col);
  for (const { rule } of optionRules) {
    for (const col of Object.keys(rule.when ?? {})) addCol(col);
    for (const col of Object.keys(rule.cells)) addCol(col);
  }
  for (const [, summary] of activeSummaries) {
    for (const size of summary.sizes ?? []) {
      for (const col of Object.keys(size.when ?? {})) addCol(col);
    }
    for (const rep of summary.replaces ?? []) {
      for (const col of Object.keys(rep.when ?? {})) addCol(col);
      for (const col of Object.keys(rep.cells ?? {})) addCol(col);
    }
    for (const col of alignConditionCols(summary, selectionProjects)) addCol(col);
  }
  for (const m of members) {
    if (!canonicalMemberConfigValid(m.matrix, configs[m.id])) {
      for (const a of matrixAxes(m.matrix)) addCol(`${m.id}.${a.id}`);
    }
    for (const dim of m.matrix?.dimensions ?? []) {
      for (const axisId of Object.keys(dim.when ?? {})) addCol(`${m.id}.${axisId}`);
      for (const b of dim.bounds ?? []) {
        for (const axisId of Object.keys(b.when ?? {})) addCol(`${m.id}.${axisId}`);
      }
    }
    for (const comp of coupledAxisComponents(m.matrix) ?? []) {
      if (comp.some(a => constrainedCols.has(`${m.id}.${a.id}`))) {
        for (const a of comp) addCol(`${m.id}.${a.id}`);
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
    const baseCodes = sizeKeyed(axis)
      ? axis.values.map(v => v.code).filter(code => isCanonicalSizeKeyCode(axis, code))
      : axis.values.map(v => v.code);
    if (sizeKeyed(axis)) {
      if (current !== undefined && isCanonicalSizeKeyCode(axis, current) && !baseCodes.includes(current)) baseCodes.unshift(current);
      baseCodes.push(UNLISTED_SENTINEL);
    }
    const ordered = baseCodes.sort((a, b) => (a === current ? -1 : b === current ? 1 : 0));
    return [{ col, project: m.id, axisId: axis.id, current, values: ordered }];
  });

  const searchPass = (lockPinned: boolean): { config: Record<string, Record<string, string>> | null; exhausted: boolean } => {
    const passTrial = cloneNested(configs);
    const passAssigned = new Set<string>(['pair']);
    const fixedCols = new Set(axisList.map(item => item.col));
    for (const [p, cfg] of Object.entries(passTrial)) {
      for (const a of Object.keys(cfg)) {
        const col = `${p}.${a}`;
        if (!fixedCols.has(col)) passAssigned.add(col);
      }
    }

    const projectSearchCols = new Map<string, string[]>();
    for (const item of axisList) {
      const list = projectSearchCols.get(item.project) ?? [];
      list.push(item.col);
      projectSearchCols.set(item.project, list);
    }

    const memberColsNow = (id: string): Set<string> => {
      const out = new Set<string>();
      for (const col of projectSearchCols.get(id) ?? []) {
        if (passAssigned.has(col)) out.add(col);
      }
      return out;
    };

    const allProjectColsAssigned = (id: string): boolean =>
      (projectSearchCols.get(id) ?? []).every(col => passAssigned.has(col));

    const coupledWithAllowed = new Map<string, Set<string>>();
    if (allowedChangeCols) {
      for (const m of members) {
        const set = new Set<string>();
        for (const comp of coupledAxisComponents(m.matrix) ?? []) {
          if (comp.some(a => allowedChangeCols.has(`${m.id}.${a.id}`))) {
            for (const a of comp) {
              const col = `${m.id}.${a.id}`;
              if (!allowedChangeCols.has(col)) set.add(col);
            }
          }
        }
        if (set.size) coupledWithAllowed.set(m.id, set);
      }
    }

    const effectiveState = (): {
      flat: Record<string, string>;
      assigned: Set<string>;
      canonicalizedMembers: Set<string>;
    } => {
      if (!allowedChangeCols) {
        return { flat: flattenConfigs(passTrial), assigned: passAssigned, canonicalizedMembers: new Set<string>() };
      }
      const effTrial = cloneNested(passTrial);
      const effAssigned = new Set<string>(passAssigned);
      const canonicalizedMembers = new Set<string>();
      for (const m of members) {
        if (!m.matrix) continue;
        if (allProjectColsAssigned(m.id)) {
          const st = buildConfigState(m.matrix, configForOwnState(m.matrix, passTrial[m.id]));
          if (st.inactiveAxes.size) {
            const nextCfg = { ...st.config };
            for (const axis of matrixAxes(m.matrix)) {
              if (sizeKeyed(axis) && passTrial[m.id]?.[axis.id] !== undefined) nextCfg[axis.id] = passTrial[m.id]?.[axis.id] as string;
            }
            effTrial[m.id] = nextCfg;
            canonicalizedMembers.add(m.id);
          }
        } else {
          for (const col of coupledWithAllowed.get(m.id) ?? []) effAssigned.delete(col);
        }
      }
      return { flat: flattenConfigs(effTrial), assigned: effAssigned, canonicalizedMembers };
    };

    const expandCanonicalConflict = (conflict: ConflictSet, canonicalizedMembers: ReadonlySet<string>): ConflictSet => {
      if (!conflict || !canonicalizedMembers.size) return conflict;
      const out = new Set<string>(conflict);
      for (const col of conflict) {
        const ref = splitQualifiedRef(col);
        if (ref && canonicalizedMembers.has(ref[0])) {
          for (const mc of memberColsNow(ref[0])) out.add(mc);
        }
      }
      return out;
    };

    const partialCheckOn = (proj: string | null): { ok: true } | { ok: false; conflict: ConflictSet } => {
      const { flat, assigned: effAssigned, canonicalizedMembers } = effectiveState();
      for (const { rule } of optionRules) {
        if (partialWhenState(rule.when, flat, effAssigned) !== 'true') continue;
        for (const [col, marks] of Object.entries(rule.cells)) {
          if (!effAssigned.has(col)) continue;
          if (!cellSelected(marks, flat[col])) {
            const conflict = new Set<string>();
            for (const wCol of Object.keys(rule.when ?? {})) if (wCol !== 'pair') conflict.add(wCol);
            if (col !== 'pair') conflict.add(col);
            return { ok: false, conflict: expandCanonicalConflict(conflict, canonicalizedMembers) };
          }
        }
      }
      if (proj && allProjectColsAssigned(proj)) {
        const m = memberMap.get(proj);
        if (m) {
          const okOwn = allowedChangeCols
            ? buildConfigState(m.matrix, configForOwnState(m.matrix, passTrial[m.id])).valid
            : canonicalMemberConfigValid(m.matrix, passTrial[m.id]);
          if (!okOwn) return { ok: false, conflict: memberColsNow(proj) };
        }
      }
      if (requireConnect && !isConnectedPartially(memberIds, pairSummaryMap, flat, effAssigned, selectionProjects)) {
        return { ok: false, conflict: expandCanonicalConflict(alignConflictCols(activeSummaries, selectionProjects, effAssigned), canonicalizedMembers) };
      }
      const activePlaces = alignActivePlacesPartiallyOk(activeSummaries, selectionProjects, flat, effAssigned);
      if (!activePlaces.ok) return { ok: false, conflict: expandCanonicalConflict(activePlaces.conflict, canonicalizedMembers) };
      const rep = checkCompetingReplacementsUnderFlat(activeSummaries, selectionProjects, labelOf, flat, effAssigned);
      if (!rep.ok) return { ok: false, conflict: expandCanonicalConflict(rep.conflict, canonicalizedMembers) };
      const sz = checkSizesUnderFlat(memberIds, activeSummaries, selectionProjects, flat, effAssigned, explicitSizePins);
      if (!sz.ok) return { ok: false, conflict: expandCanonicalConflict(sz.conflict, canonicalizedMembers) };
      return { ok: true };
    };

    const leafCheckOn = (): { ok: true } | { ok: false; conflict: ConflictSet } => {
      const { flat, assigned: effAssigned, canonicalizedMembers } = effectiveState();
      for (const m of members) {
        const okOwn = allowedChangeCols
          ? buildConfigState(m.matrix, configForOwnState(m.matrix, passTrial[m.id])).valid
          : canonicalMemberConfigValid(m.matrix, passTrial[m.id]);
        if (!okOwn) return { ok: false, conflict: memberColsNow(m.id) };
      }
      for (const { rule } of optionRules) {
        if (!ruleAllowsFlat(rule, flat)) {
          const conflict = new Set<string>();
          for (const wCol of Object.keys(rule.when ?? {})) if (wCol !== 'pair') conflict.add(wCol);
          for (const [col, marks] of Object.entries(rule.cells)) {
            if (col !== 'pair' && !cellSelected(marks, flat[col])) conflict.add(col);
          }
          return { ok: false, conflict: expandCanonicalConflict(conflict, canonicalizedMembers) };
        }
      }
      if ((requireConnect && !isConnectedUnder(memberIds, pairSummaryMap, flat, selectionProjects))
        || !alignActivePlacesOk(activeSummaries, selectionProjects, flat).ok) {
        return { ok: false, conflict: expandCanonicalConflict(alignConflictCols(activeSummaries, selectionProjects, effAssigned), canonicalizedMembers) };
      }
      const rep = checkCompetingReplacementsUnderFlat(activeSummaries, selectionProjects, labelOf, flat);
      if (!rep.ok) return { ok: false, conflict: expandCanonicalConflict(rep.conflict, canonicalizedMembers) };
      const sz = checkSizesUnderFlat(memberIds, activeSummaries, selectionProjects, flat, undefined, explicitSizePins);
      if (!sz.ok) return { ok: false, conflict: expandCanonicalConflict(sz.conflict, canonicalizedMembers) };
      return { ok: true };
    };

    let found: Record<string, Record<string, string>> | null = null;
    let steps = 0;
    let exhausted = false;
    const forced = new Set<string>();

    if (allowedChangeCols) {
      for (const item of axisList) {
        if (!allowedChangeCols.has(item.col) && item.current !== undefined) {
          must(passTrial[item.project], `trial config for ${item.project}`)[item.axisId] = item.current;
          passAssigned.add(item.col);
          forced.add(item.col);
        }
      }
    }

    if (lockPinned && pinnedCol) {
      const pinnedItem = axisList.find(item => item.col === pinnedCol);
      if (pinnedItem && pinnedItem.current !== undefined) {
        must(passTrial[pinnedItem.project], `trial config for ${pinnedItem.project}`)[pinnedItem.axisId] = pinnedItem.current;
        passAssigned.add(pinnedItem.col);
        forced.add(pinnedItem.col);
      }
    }

    if (!partialCheckOn(null).ok) return { config: null, exhausted: false };

    let propagated = true;
    while (propagated && !exhausted) {
      propagated = false;
      for (const item of axisList) {
        if (forced.has(item.col)) continue;
        const viable: string[] = [];
        for (const code of item.values) {
          if (steps >= MAX_SEARCH_STEPS) {
            exhausted = true;
            break;
          }
          steps++;
          must(passTrial[item.project], `trial config for ${item.project}`)[item.axisId] = code;
          passAssigned.add(item.col);
          if (partialCheckOn(item.project).ok) viable.push(code);
        }
        passAssigned.delete(item.col);
        if (exhausted) break;
        if (!viable.length) return { config: null, exhausted: false };
        if (viable.length === 1) {
          must(passTrial[item.project], `trial config for ${item.project}`)[item.axisId] = at(viable, 0);
          passAssigned.add(item.col);
          forced.add(item.col);
          propagated = true;
        }
      }
    }
    if (exhausted) return { config: null, exhausted: true };

    const remaining = axisList.filter(item => !forced.has(item.col));

    const visit = (index: number, diff: number, maxChanges: number): ConflictSet => {
      if (found || exhausted) return null;
      if (index === remaining.length) {
        if (steps >= MAX_SEARCH_STEPS) {
          exhausted = true;
          return null;
        }
        steps++;
        const leaf = leafCheckOn();
        if (leaf.ok) {
          found = allowedChangeCols ? canonicalizeMemberConfigs(members, passTrial) : cloneNested(passTrial);
          return null;
        }
        return leaf.conflict;
      }
      const item = at(remaining, index);
      let combined: Set<string> | null = new Set<string>();
      let skippedByBudget = false;
      for (const code of item.values) {
        const isChange = code !== item.current;
        const nextDiff = diff + (isChange && !followTargets.has(item.col) ? 1 : 0);
        if (nextDiff > maxChanges) {
          skippedByBudget = true;
          continue;
        }
        if (steps >= MAX_SEARCH_STEPS) {
          exhausted = true;
          passAssigned.delete(item.col);
          return null;
        }
        steps++;
        must(passTrial[item.project], `trial config for ${item.project}`)[item.axisId] = code;
        passAssigned.add(item.col);
        const partial = partialCheckOn(item.project);
        const branchConflict = partial.ok ? visit(index + 1, nextDiff, maxChanges) : partial.conflict;
        if (found || exhausted) {
          passAssigned.delete(item.col);
          return null;
        }
        if (branchConflict !== null && !branchConflict.has(item.col)) {
          passAssigned.delete(item.col);
          return branchConflict;
        }
        if (branchConflict === null) combined = null;
        else if (combined !== null) for (const c of branchConflict) combined.add(c);
      }
      passAssigned.delete(item.col);
      if (skippedByBudget) return null;
      if (combined !== null) combined.delete(item.col);
      return combined;
    };

    for (let maxChanges = 0; maxChanges <= remaining.length; maxChanges++) {
      const res = visit(0, 0, maxChanges);
      if (found || exhausted) break;
      if (res !== null) break;
    }
    return { config: found, exhausted };
  };

  if (pinnedCol) {
    const kept = searchPass(true);
    if (kept.config) return kept.config;
    if (kept.exhausted) return null;
  }
  return searchPass(false).config;
}

export function solvePairOptions(input: SolvePairOptionsInput): PairSolveResult {
  const members = [...input.members].sort((a, b) => byCodePoint(a.id, b.id));
  const memberMap = new Map(members.map(m => [m.id, m]));
  const preserveExplicit = Boolean(input.preserveExplicit);

  const configs: Record<string, Record<string, string>> = {};
  const sizes: Record<string, Record<string, number>> = {};
  const explicitSizeKeys = new Set<string>();
  for (const m of members) {
    configs[m.id] = { ...m.config };
    const mSizes: Record<string, number> = { ...(m.size ?? {}) };
    for (const [dimId, val] of Object.entries(m.size ?? {})) {
      if (val !== undefined) explicitSizeKeys.add(`${m.id}.${dimId}`);
    }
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
  const memberIds = members.map(m => m.id);
  const labelOf = (id: string): string => memberMap.get(id)?.label || id;
  const activeSummaryEntries: [string, PairSummary][] = activePairs.map(({ key, doc }) => [key, summarizePairMatrix(doc)]);
  const pairSummaryMap = new Map<string, PairSummary>(activeSummaryEntries);
  const selectionProjects: Record<string, SelectionProjectInfo> = Object.fromEntries(
    members.map(m => [m.id, { ...(m.label ? { label: m.label } : {}), ...(m.matrix ? { matrix: m.matrix } : {}) }]),
  );
  const requireConnect = members.length > 1 && activeSummaryEntries.some(([, s]) => s.connects);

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

  const collectFollowers = (seedCol: string): Set<string> => {
    const queue = [seedCol];
    const visited = new Set<string>([seedCol]);
    const followers = new Set<string>();
    while (queue.length) {
      const cur = queue.shift() as string;
      for (const follow of followsFrom.get(cur) ?? []) {
        if (follow.target !== seedCol) followers.add(follow.target);
        if (!visited.has(follow.target)) {
          visited.add(follow.target);
          queue.push(follow.target);
        }
      }
      const ref = splitQualifiedRef(cur);
      const member = ref ? memberMap.get(ref[0]) : undefined;
      if (ref && member?.matrix) {
        for (const comp of coupledAxisComponents(member.matrix) ?? []) {
          if (!comp.some(a => a.id === ref[1])) continue;
          for (const a of comp) {
            const coupledCol = `${ref[0]}.${a.id}`;
            if (!visited.has(coupledCol)) {
              visited.add(coupledCol);
              queue.push(coupledCol);
            }
          }
        }
      }
    }
    return followers;
  };

  const applyFollowersOnTrial = (trial: Record<string, Record<string, string>>, seedCol: string): void => {
    const followers = collectFollowers(seedCol);
    if (!followers.size) return;
    const solved = findMinimalValidConfigs(
      members,
      trial,
      optionRules,
      activeSummaryEntries,
      pairSummaryMap,
      selectionProjects,
      labelOf,
      requireConnect,
      null,
      followers,
      followers,
    );
    if (!solved) return;
    for (const m of members) {
      const nextCfg = solved[m.id];
      if (!nextCfg) continue;
      const target = must(trial[m.id], `trial config for ${m.id}`);
      for (const [axisId, val] of Object.entries(nextCfg)) target[axisId] = val;
    }
  };

  const constrainedSizeKeys = new Set<string>();
  for (const { rule } of optionRules) {
    for (const c of Object.keys(rule.when ?? {})) constrainedSizeKeys.add(c);
    for (const c of Object.keys(rule.cells)) constrainedSizeKeys.add(c);
  }
  for (const [, summary] of activeSummaryEntries) {
    for (const s of summary.sizes ?? []) for (const c of Object.keys(s.when ?? {})) constrainedSizeKeys.add(c);
    for (const r of summary.replaces ?? []) {
      for (const c of Object.keys(r.when ?? {})) constrainedSizeKeys.add(c);
      for (const c of Object.keys(r.cells ?? {})) constrainedSizeKeys.add(c);
    }
    for (const c of alignConditionCols(summary, selectionProjects)) constrainedSizeKeys.add(c);
  }
  for (const { doc } of activePairs) {
    for (const f of doc.follow ?? []) {
      constrainedSizeKeys.add(f.from);
      constrainedSizeKeys.add(f.target);
    }
  }
  for (const m of members) {
    for (const row of m.matrix?.rows ?? []) {
      if (row.kind !== 'option') continue;
      if (row.optAxis) constrainedSizeKeys.add(`${m.id}.${row.optAxis}`);
      for (const k of Object.keys(row.when ?? {})) constrainedSizeKeys.add(`${m.id}.${k}`);
      for (const k of Object.keys(row.cells ?? {})) constrainedSizeKeys.add(`${m.id}.${k}`);
    }
    for (const dim of m.matrix?.dimensions ?? []) {
      for (const k of Object.keys(dim.when ?? {})) constrainedSizeKeys.add(`${m.id}.${k}`);
      for (const b of dim.bounds ?? []) {
        for (const k of Object.keys(b.when ?? {})) constrainedSizeKeys.add(`${m.id}.${k}`);
      }
    }
  }

  if (!preserveExplicit) {
    if (input.changed?.axis && typeof input.changed.value === 'string') {
      const m = memberMap.get(input.changed.project);
      const axis = matrixAxes(m?.matrix).find(a => a.id === input.changed?.axis);
      if (m && axis && axis.values.some(v => v.code === input.changed?.value)) {
        must(configs[m.id], `config for ${m.id}`)[axis.id] = input.changed.value;
      }
    }
    const changedDimVisited = new Set<string>();
    if (input.changed?.dim) {
      const dimSeed = `${input.changed.project}.${input.changed.dim}`;
      changedDimVisited.add(dimSeed);
      if (typeof input.changed.value === 'number' && Number.isFinite(input.changed.value)) {
        const deriveMemberSizeKeys = (memberId: string): void => {
          const m = memberMap.get(memberId);
          if (!m?.matrix) return;
          const derived = { ...(configs[m.id] ?? {}) };
          applySizeKeys(m.matrix, derived, sizes[m.id]);
          for (const axis of matrixAxes(m.matrix)) {
            if (!sizeKeyed(axis)) continue;
            if (constrainedSizeKeys.has(`${m.id}.${axis.id}`) && derived[axis.id] !== undefined) {
              must(configs[m.id], `config for ${m.id}`)[axis.id] = derived[axis.id] as string;
            }
          }
        };
        const dimQueue = [dimSeed];
        if (sizes[input.changed.project]) {
          must(sizes[input.changed.project], `sizes for ${input.changed.project}`)[input.changed.dim] = input.changed.value;
          deriveMemberSizeKeys(input.changed.project);
        }
        while (dimQueue.length) {
          const cur = dimQueue.shift() as string;
          const curFlat = flattenConfigs(configs);
          for (const { doc } of activePairs) {
            for (const rule of doc.sizes ?? []) {
              if (!rule.equal) continue;
              if (rule.when && !whenMatchesFlat(rule.when, curFlat)) continue;
              const [aRef, bRef] = rule.equal;
              const other = aRef === cur ? bRef : bRef === cur ? aRef : null;
              if (other && !changedDimVisited.has(other)) {
                changedDimVisited.add(other);
                const ref = splitQualifiedRef(other);
                if (ref && sizes[ref[0]]) {
                  must(sizes[ref[0]], `sizes for ${ref[0]}`)[ref[1]] = input.changed.value;
                  deriveMemberSizeKeys(ref[0]);
                }
                dimQueue.push(other);
              }
            }
          }
        }
      }
    }
    for (const m of members) {
      if (!m.matrix) continue;
      const derived = { ...(configs[m.id] ?? {}) };
      applySizeKeys(m.matrix, derived, sizes[m.id]);
      for (const axis of matrixAxes(m.matrix)) {
        if (!sizeKeyed(axis)) continue;
        const col = `${m.id}.${axis.id}`;
        const isChangedAxis = input.changed?.axis === axis.id && input.changed.project === m.id;
        if (!constrainedSizeKeys.has(col) && !isChangedAxis) {
          delete must(configs[m.id], `config for ${m.id}`)[axis.id];
        } else if (
          (input.changed?.dim
            || configs[m.id]?.[axis.id] === undefined
            || !isCanonicalSizeKeyCode(axis, configs[m.id]?.[axis.id]))
          && derived[axis.id] !== undefined
        ) {
          must(configs[m.id], `config for ${m.id}`)[axis.id] = derived[axis.id] as string;
        }
      }
      const st = buildConfigState(m.matrix, configForOwnState(m.matrix, configs[m.id]));
      for (const axisId of st.inactiveAxes) {
        const resolvedVal = st.config[axisId];
        if (resolvedVal !== undefined) must(configs[m.id], `config for ${m.id}`)[axisId] = resolvedVal;
      }
    }
    const initialConfigs = cloneNested(configs);
    const postFlat = flattenConfigs(configs);
    const needsSolve = !members.every(m => canonicalMemberConfigValid(m.matrix, configs[m.id]))
      || optionRules.some(({ rule }) => !ruleAllowsFlat(rule, postFlat))
      || (requireConnect && !isConnectedUnder(memberIds, pairSummaryMap, postFlat, selectionProjects))
      || !alignActivePlacesOk(activeSummaryEntries, selectionProjects, postFlat).ok
      || !checkCompetingReplacementsUnderFlat(activeSummaryEntries, selectionProjects, labelOf, postFlat).ok
      || !checkSizesUnderFlat(memberIds, activeSummaryEntries, selectionProjects, postFlat).ok;
    if (needsSolve) {
      const pinnedCol = input.changed?.axis ? `${input.changed.project}.${input.changed.axis}` : null;
      let allowedForChange: Set<string> | undefined;
      if (pinnedCol) {
        allowedForChange = collectFollowers(pinnedCol);
      } else if (input.changed?.dim) {
        allowedForChange = new Set<string>();
        for (const m of members) {
          for (const axis of matrixAxes(m.matrix)) {
            if (!sizeKeyed(axis)) continue;
            if ((axis.fromDimensions ?? []).some(d => changedDimVisited.has(`${m.id}.${d}`))) {
              for (const f of collectFollowers(`${m.id}.${axis.id}`)) allowedForChange.add(f);
            }
          }
        }
      }
      const solved = allowedForChange && !allowedForChange.size
        ? null
        : findMinimalValidConfigs(
          members,
          initialConfigs,
          optionRules,
          activeSummaryEntries,
          pairSummaryMap,
          selectionProjects,
          labelOf,
          requireConnect,
          pinnedCol,
          allowedForChange ?? new Set(followByTarget.keys()),
          allowedForChange,
        );
      if (solved) {
        for (const m of members) {
          for (const axis of matrixAxes(m.matrix)) {
            const prev = initialConfigs[m.id]?.[axis.id] ?? '';
            const nextVal = solved[m.id]?.[axis.id];
            if (nextVal === undefined) continue;
            must(configs[m.id], `config for ${m.id}`)[axis.id] = nextVal;
            if (nextVal !== prev && nextVal !== UNLISTED_SENTINEL) {
              const col = `${m.id}.${axis.id}`;
              const follow = followByTarget.get(col);
              const reason = follow?.label
                ?? optionRules.find(({ rule }) => rule.cells[col] || rule.when?.[col])?.rule.reason
                ?? activePairs.flatMap(({ doc }) => doc.sizes ?? []).find(s => s.when?.[col])?.reason
                ?? activePairs.flatMap(({ doc }) => doc.rules ?? []).find(r => r.target && (r.when?.[col] || r.cells[col]))?.reason
                ?? `Adjusted ${axis.label || axis.id} for compatibility.`;
              notices.push({ kind: follow ? 'followed' : 'narrowed', project: m.id, field: axis.id, from: prev, to: nextVal, reason });
            }
          }
        }
      }
    }
  }

  const canonicalConfigs = canonicalizeMemberConfigs(members, configs);
  const deferredSizeKeyCols = new Set<string>();
  if (preserveExplicit) {
    for (const m of members) {
      if (!m.matrix) continue;
      for (const axis of matrixAxes(m.matrix)) {
        if (!sizeKeyed(axis)) continue;
        const rawCode = m.config[axis.id];
        if (rawCode !== undefined && !isCanonicalSizeKeyCode(axis, rawCode)) {
          clashes.push({
            kind: 'option',
            project: m.id,
            field: axis.id,
            reason: `${m.label || m.id} ${axis.label || axis.id} value ${rawCode} is invalid.`,
            pairs: [],
          });
        }
      }
      const derived = { ...(canonicalConfigs[m.id] ?? {}) };
      const missing = matrixAxes(m.matrix).filter(a => sizeKeyed(a) && derived[a.id] === undefined);
      if (!missing.length) continue;
      const ready: typeof missing = [];
      for (const axis of missing) {
        const allDimsReady = (axis.fromDimensions ?? []).every(dimId => {
          const dim = m.matrix?.dimensions?.find(d => d.id === dimId);
          if (!dim) return false;
          if (!dimensionApplies(dim, derived)) return true;
          const v = sizes[m.id]?.[dimId];
          return typeof v === 'number' && Number.isFinite(v);
        });
        if (allDimsReady) ready.push(axis);
        else deferredSizeKeyCols.add(`${m.id}.${axis.id}`);
      }
      if (ready.length) {
        applySizeKeys(m.matrix, derived, sizes[m.id]);
        for (const axis of ready) {
          if (derived[axis.id] !== undefined) {
            must(canonicalConfigs[m.id], `canonical config for ${m.id}`)[axis.id] = derived[axis.id] as string;
            if (configs[m.id]?.[axis.id] === undefined) {
              must(configs[m.id], `config for ${m.id}`)[axis.id] = derived[axis.id] as string;
            }
          }
        }
      }
    }
  }
  const checkMemberOwnValid = (m: PairSolverMemberInput, derivedCfg?: Readonly<Record<string, string>>): void => {
    if (!m.matrix) return;
    const merged: Record<string, string> = { ...(configs[m.id] ?? {}) };
    if (derivedCfg) {
      for (const axis of matrixAxes(m.matrix)) {
        if (sizeKeyed(axis) && merged[axis.id] === undefined && derivedCfg[axis.id] !== undefined) {
          merged[axis.id] = derivedCfg[axis.id] as string;
        }
      }
    }
    const ownState = buildConfigState(m.matrix, configForOwnState(m.matrix, merged));
    if (!ownState.valid && !clashes.some(c => c.kind === 'option' && c.project === m.id && c.pairs.length === 0)) {
      const badAxis = matrixAxes(m.matrix).find(axis => {
        const selected = ownState.config[axis.id];
        return selected != null && (!axis.values.some(v => v.code === selected)
          || (!ownState.inactiveAxes.has(axis.id) && ownState.exclusions.has(`${axis.id}|${selected}`)));
      });
      clashes.push({
        kind: 'option',
        project: m.id,
        ...(badAxis ? { field: badAxis.id } : {}),
        reason: `${m.label || m.id} option choices are not a valid configuration.`,
        pairs: [],
      });
    }
  };
  const finalFlat = flattenConfigs(canonicalConfigs);
  for (const m of members) checkMemberOwnValid(m, canonicalConfigs[m.id]);
  const ruleUsesDeferred = (rule: PairRule): boolean => {
    if (!deferredSizeKeyCols.size) return false;
    for (const c of Object.keys(rule.when ?? {})) if (deferredSizeKeyCols.has(c)) return true;
    for (const c of Object.keys(rule.cells)) if (deferredSizeKeyCols.has(c)) return true;
    return false;
  };
  for (const { pairKey: pk, rule } of optionRules) {
    if (ruleUsesDeferred(rule)) continue;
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
  if (!deferredSizeKeyCols.size) {
    const finalAlignPlaces = alignActivePlacesOk(activeSummaryEntries, selectionProjects, finalFlat);
    if ((requireConnect && !isConnectedUnder(memberIds, pairSummaryMap, finalFlat, selectionProjects)) || !finalAlignPlaces.ok) {
      const alignPairs = finalAlignPlaces.pairs.length
        ? finalAlignPlaces.pairs
        : activeSummaryEntries.filter(([, s]) => s.connects).map(([k]) => k);
      clashes.push({
        kind: 'option',
        reason: finalAlignPlaces.ok
          ? 'Current option choices disconnect the selected projects.'
          : 'Current option choices deactivate a required alignment place.',
        pairs: alignPairs,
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

  const sizeGroups = resolveSizeGroups(
    memberIds,
    activePairs.map(({ key, doc }) => [key, doc] as const),
    selectionProjects,
    finalFlat,
    { createUndeclared: false },
  );
  const sizeConstraints = new Map<string, PairSizeConstraint>();
  const changedDimKey = input.changed?.dim ? `${input.changed.project}.${input.changed.dim}` : null;

  const setGroupSizeConstraints = (resolvedGroup: ResolvedSizeGroup): void => {
    const { keys: group, entries, range, reasons: cleanReasons } = resolvedGroup;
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
  };

  const applyPreserveExplicitSizeGroups = (groups: readonly ResolvedSizeGroup[], pushClashes: boolean): { anySizeChanged: boolean; valid: boolean } => {
    let anySizeChanged = false;
    let valid = true;
    for (const resolvedGroup of groups) {
      const { keys: group, entries, range, reasons: cleanReasons, pairs } = resolvedGroup;
      const firstInfo = at(entries, 0)[1];
      if (!range.ok) {
        valid = false;
        if (pushClashes) {
          clashes.push({
            kind: 'size',
            project: firstInfo.project,
            field: firstInfo.dim,
            reason: cleanReasons.join(' ') || `No valid shared size fits ${group.join(', ')}.`,
            pairs,
          });
        }
      } else {
        const rawVals = entries
          .filter(([, info]) => explicitSizeKeys.has(`${info.project}.${info.dim}`))
          .map(([, info]) => sizes[info.project]?.[info.dim]);
        const nonFinite = rawVals.some(v => typeof v !== 'number' || !Number.isFinite(v));
        const explicitVals = rawVals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        const distinct = new Set(explicitVals);
        const invalidVal = nonFinite || explicitVals.some(v => !onSizeGrid(v, range));
        if (distinct.size > 1 || invalidVal) {
          valid = false;
          if (pushClashes) {
            clashes.push({
              kind: 'size',
              project: firstInfo.project,
              field: firstInfo.dim,
              reason: cleanReasons.join(' ') || (nonFinite
                ? 'Size must be a finite number.'
                : distinct.size > 1
                  ? `Linked sizes ${group.join(' and ')} disagree.`
                  : range.snap
                    ? `Size is outside the ${range.min} to ${range.max} mm (${range.step} mm step) grid.`
                    : `Size is outside ${range.min} to ${range.max} mm.`),
              pairs,
            });
          }
        } else {
          const curVals = entries
            .filter(([, info]) => !explicitSizeKeys.has(`${info.project}.${info.dim}`))
            .map(([, info]) => sizes[info.project]?.[info.dim])
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
          const keepCurrent = !explicitVals.length && curVals.length > 0 && new Set(curVals).size === 1 && onSizeGrid(at(curVals, 0), range);
          const sharedVal = explicitVals[0] ?? (keepCurrent ? at(curVals, 0) : snapValueToRange(curVals[0] ?? firstInfo.fallback, range));
          for (const [, info] of entries) {
            if (!explicitSizeKeys.has(`${info.project}.${info.dim}`)) {
              const targetSizes = must(sizes[info.project], `sizes for ${info.project}`);
              if (targetSizes[info.dim] !== sharedVal) anySizeChanged = true;
              targetSizes[info.dim] = sharedVal;
            }
          }
        }
      }
      setGroupSizeConstraints(resolvedGroup);
    }
    return { anySizeChanged, valid };
  };

  const resolveUnlistedInGroups = (
    groups: readonly ResolvedSizeGroup[],
    chosenByGroup: (number | null)[],
    groupIdxByKey: ReadonlyMap<string, number>,
    cfgMap: Readonly<Record<string, Readonly<Record<string, string>>>>,
    skipExplicitGroups = false,
  ): boolean => {
    const unlistedChecks: { listed: Set<string>; dimGroupIdx: number[] }[] = [];
    for (const m of members) {
      for (const axis of matrixAxes(m.matrix)) {
        if (!sizeKeyed(axis) || cfgMap[m.id]?.[axis.id] !== UNLISTED_SENTINEL) continue;
        const dims = axis.fromDimensions ?? [];
        const indices = dims.map(d => groupIdxByKey.get(`${m.id}.${d}`));
        if (dims.length && indices.every((i): i is number => i !== undefined && chosenByGroup[i] !== null)) {
          unlistedChecks.push({ listed: new Set(axis.values.map(v => v.code)), dimGroupIdx: indices });
        }
      }
    }
    if (!unlistedChecks.length) return false;
    const satisfiesUnlisted = (vals: readonly (number | null)[]): boolean =>
      unlistedChecks.every(u => !u.listed.has(u.dimGroupIdx.map(i => String(vals[i])).join('X')));
    if (satisfiesUnlisted(chosenByGroup)) return true;
    const totalListed = unlistedChecks.reduce((sum, u) => sum + u.listed.size, 0);
    const touched = [...new Set(unlistedChecks.flatMap(u => u.dimGroupIdx))].filter(idx => {
      const g = at(groups, idx);
      if (skipExplicitGroups && g.entries.some(([, info]) => explicitSizeKeys.has(`${info.project}.${info.dim}`))) return false;
      const count = sizeRangeCount(g.range);
      return g.range.ok && (count === null || count > 1n);
    });
    const candidates = touched.map(idx => {
      const range = at(groups, idx).range;
      const baseVal = chosenByGroup[idx] as number;
      const step = range.snap && range.step > 0 ? range.step : 1;
      const list: number[] = [baseVal];
      const limit = totalListed + 1;
      for (let k = 1; list.length < limit; k++) {
        let added = false;
        const up = baseVal + k * step;
        if (up <= range.max && onSizeGrid(up, range)) {
          list.push(up);
          added = true;
        }
        if (list.length >= limit) break;
        const dn = baseVal - k * step;
        if (dn >= range.min && onSizeGrid(dn, range)) {
          list.push(dn);
          added = true;
        }
        if (!added) break;
      }
      return list;
    });
    const trialVals = [...chosenByGroup];
    let solvedUnlisted = false;
    const searchUnlisted = (pos: number): void => {
      if (solvedUnlisted) return;
      if (pos === touched.length) {
        if (satisfiesUnlisted(trialVals)) solvedUnlisted = true;
        return;
      }
      const gIdx = at(touched, pos);
      for (const cand of at(candidates, pos)) {
        trialVals[gIdx] = cand;
        searchUnlisted(pos + 1);
        if (solvedUnlisted) return;
      }
    };
    searchUnlisted(0);
    if (solvedUnlisted) {
      for (const gIdx of touched) chosenByGroup[gIdx] = trialVals[gIdx] as number;
    }
    return true;
  };

  if (preserveExplicit) {
    applyPreserveExplicitSizeGroups(sizeGroups, !deferredSizeKeyCols.size);
  } else {
    const chosenByGroup: (number | null)[] = [];
    const groupIdxByKey = new Map<string, number>();
    sizeGroups.forEach((resolvedGroup, idx) => {
      for (const key of resolvedGroup.keys) groupIdxByKey.set(key, idx);
      const { keys: group, entries, range, reasons: cleanReasons, pairs } = resolvedGroup;
      const firstInfo = at(entries, 0)[1];
      if (!range.ok) {
        clashes.push({
          kind: 'size',
          project: firstInfo.project,
          field: firstInfo.dim,
          reason: cleanReasons.join(' ') || `No valid shared size fits ${group.join(', ')}.`,
          pairs,
        });
        chosenByGroup.push(null);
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
        chosenByGroup.push(snapValueToRange(chosen ?? firstInfo.fallback, range));
      }
      setGroupSizeConstraints(resolvedGroup);
    });

    resolveUnlistedInGroups(sizeGroups, chosenByGroup, groupIdxByKey, configs);

    sizeGroups.forEach((resolvedGroup, idx) => {
      const nextVal = chosenByGroup[idx];
      if (nextVal === null || nextVal === undefined) return;
      const { entries, reasons: cleanReasons } = resolvedGroup;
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
    });
  }

  let effectFlat = finalFlat;
  if (!preserveExplicit) {
    let derivedChanged = false;
    let hasSizeKeyed = false;
    for (const m of members) {
      if (!m.matrix || !matrixAxes(m.matrix).some(sizeKeyed)) continue;
      hasSizeKeyed = true;
      if (applySizeKeys(m.matrix, must(configs[m.id], `config for ${m.id}`), sizes[m.id])) derivedChanged = true;
    }
    for (const m of members) {
      for (const axis of matrixAxes(m.matrix)) {
        if (configs[m.id]?.[axis.id] === UNLISTED_SENTINEL) {
          const orig = m.config[axis.id];
          if (orig !== undefined) must(configs[m.id], `config for ${m.id}`)[axis.id] = orig;
          else delete must(configs[m.id], `config for ${m.id}`)[axis.id];
        }
      }
    }
    if (hasSizeKeyed) effectFlat = flattenConfigs(canonicalizeMemberConfigs(members, configs));
    if (derivedChanged) {
      for (const m of members) checkMemberOwnValid(m, configs[m.id]);
      for (const { pairKey: pk, rule } of optionRules) {
        if (!ruleAllowsFlat(rule, effectFlat)) {
          const already = clashes.some(c => c.kind === 'option' && c.pairs.includes(pk));
          if (!already) {
            const firstCol = Object.keys(rule.cells).find(c => c !== 'pair');
            const ref = firstCol ? splitQualifiedRef(firstCol) : null;
            clashes.push({
              kind: 'option',
              ...(ref ? { project: ref[0], field: ref[1] } : {}),
              reason: rule.reason ?? `Derived size options conflict with pair ${pk}.`,
              pairs: [pk],
            });
          }
        }
      }
      const postAlignPlaces = alignActivePlacesOk(activeSummaryEntries, selectionProjects, effectFlat);
      if ((requireConnect && !isConnectedUnder(memberIds, pairSummaryMap, effectFlat, selectionProjects)) || !postAlignPlaces.ok) {
        const alignPairs = postAlignPlaces.pairs.length
          ? postAlignPlaces.pairs
          : activeSummaryEntries.filter(([, s]) => s.connects).map(([k]) => k);
        if (!clashes.some(c => c.kind === 'option' && alignPairs.some(p => c.pairs.includes(p)))) {
          clashes.push({
            kind: 'option',
            reason: postAlignPlaces.ok
              ? 'Current option choices disconnect the selected projects.'
              : 'Current option choices deactivate a required alignment place.',
            pairs: alignPairs,
          });
        }
      }
    }
  } else if (deferredSizeKeyCols.size) {
    let postSizeGroups: ResolvedSizeGroup[] = sizeGroups;
    let converged = false;
    const seenDeferredStates = new Set<string>();
    for (let iter = 0; iter < MAX_DEFERRED_ITERS; iter++) {
      let anyDerivedChanged = false;
      for (const m of members) {
        if (!m.matrix || !matrixAxes(m.matrix).some(a => sizeKeyed(a) && deferredSizeKeyCols.has(`${m.id}.${a.id}`))) continue;
        const derived = { ...(canonicalConfigs[m.id] ?? {}) };
        applySizeKeys(m.matrix, derived, sizes[m.id]);
        for (const axis of matrixAxes(m.matrix)) {
          if (sizeKeyed(axis) && deferredSizeKeyCols.has(`${m.id}.${axis.id}`) && derived[axis.id] !== undefined) {
            const nextCode = derived[axis.id] as string;
            if (canonicalConfigs[m.id]?.[axis.id] !== nextCode) anyDerivedChanged = true;
            must(canonicalConfigs[m.id], `canonical config for ${m.id}`)[axis.id] = nextCode;
            must(configs[m.id], `config for ${m.id}`)[axis.id] = nextCode;
          }
        }
      }
      effectFlat = flattenConfigs(canonicalConfigs);
      postSizeGroups = resolveSizeGroups(
        memberIds,
        activePairs.map(({ key, doc }) => [key, doc] as const),
        selectionProjects,
        effectFlat,
        { createUndeclared: false, ignoreSizeKeyPins: deferredSizeKeyCols },
      );
      const { anySizeChanged, valid: sizesValid } = applyPreserveExplicitSizeGroups(postSizeGroups, false);
      if (!anyDerivedChanged && !anySizeChanged) {
        const fixedPointValid = sizesValid
          && members.every(m => !m.matrix || buildConfigState(m.matrix, configForOwnState(m.matrix, canonicalConfigs[m.id])).valid)
          && optionRules.every(({ rule }) => ruleAllowsFlat(rule, effectFlat))
          && (!requireConnect || isConnectedUnder(memberIds, pairSummaryMap, effectFlat, selectionProjects))
          && alignActivePlacesOk(activeSummaryEntries, selectionProjects, effectFlat).ok
          && checkCompetingReplacementsUnderFlat(activeSummaryEntries, selectionProjects, labelOf, effectFlat).ok;
        if (fixedPointValid) converged = true;
        break;
      }
      const stateKey = members.map(m => {
        const cfgPart = [...deferredSizeKeyCols]
          .filter(col => col.startsWith(`${m.id}.`))
          .sort(byCodePoint)
          .map(col => `${col}=${canonicalConfigs[m.id]?.[col.slice(m.id.length + 1)] ?? ''}`)
          .join(',');
        const sizePart = Object.entries(sizes[m.id] ?? {})
          .sort(([a], [b]) => byCodePoint(a, b))
          .map(([k, v]) => `${k}=${v}`)
          .join(',');
        return `${m.id}:${cfgPart}:${sizePart}`;
      }).join('|');
      if (seenDeferredStates.has(stateKey)) break;
      seenDeferredStates.add(stateKey);
    }
    if (!converged) {
      const explicitSizePins: Record<string, number> = {};
      for (const key of explicitSizeKeys) {
        const ref = splitQualifiedRef(key);
        const val = ref ? sizes[ref[0]]?.[ref[1]] : undefined;
        if (typeof val === 'number' && Number.isFinite(val)) explicitSizePins[key] = val;
      }
      const solvedDeferred = findMinimalValidConfigs(
        members,
        canonicalConfigs,
        optionRules,
        activeSummaryEntries,
        pairSummaryMap,
        selectionProjects,
        labelOf,
        requireConnect,
        null,
        new Set<string>(),
        deferredSizeKeyCols,
        explicitSizePins,
      );
      if (solvedDeferred) {
        for (const col of deferredSizeKeyCols) {
          const ref = splitQualifiedRef(col);
          if (!ref) continue;
          const nextVal = solvedDeferred[ref[0]]?.[ref[1]];
          if (nextVal !== undefined) {
            must(canonicalConfigs[ref[0]], `canonical config for ${ref[0]}`)[ref[1]] = nextVal;
            must(configs[ref[0]], `config for ${ref[0]}`)[ref[1]] = nextVal;
          }
        }
        effectFlat = flattenConfigs(canonicalConfigs);
        postSizeGroups = resolveSizeGroups(
          memberIds,
          activePairs.map(({ key, doc }) => [key, doc] as const),
          selectionProjects,
          effectFlat,
          { createUndeclared: false },
        );
        applyPreserveExplicitSizeGroups(postSizeGroups, false);
        const deferredGroupIdx = new Map<string, number>();
        const deferredChosen: (number | null)[] = postSizeGroups.map((g, idx) => {
          for (const key of g.keys) deferredGroupIdx.set(key, idx);
          if (!g.range.ok) return null;
          const firstInfo = at(g.entries, 0)[1];
          const cur = sizes[firstInfo.project]?.[firstInfo.dim];
          return typeof cur === 'number' && Number.isFinite(cur) ? cur : snapValueToRange(firstInfo.fallback, g.range);
        });
        if (resolveUnlistedInGroups(postSizeGroups, deferredChosen, deferredGroupIdx, canonicalConfigs, true)) {
          postSizeGroups.forEach((g, idx) => {
            const nextVal = deferredChosen[idx];
            if (nextVal === null || nextVal === undefined) return;
            for (const [, info] of g.entries) {
              if (!explicitSizeKeys.has(`${info.project}.${info.dim}`)) {
                must(sizes[info.project], `sizes for ${info.project}`)[info.dim] = nextVal;
              }
            }
          });
          for (const m of members) {
            if (!m.matrix) continue;
            const derived = { ...(canonicalConfigs[m.id] ?? {}) };
            applySizeKeys(m.matrix, derived, sizes[m.id]);
            for (const axis of matrixAxes(m.matrix)) {
              if (sizeKeyed(axis) && deferredSizeKeyCols.has(`${m.id}.${axis.id}`) && derived[axis.id] !== undefined) {
                must(canonicalConfigs[m.id], `canonical config for ${m.id}`)[axis.id] = derived[axis.id] as string;
                must(configs[m.id], `config for ${m.id}`)[axis.id] = derived[axis.id] as string;
              }
            }
          }
          effectFlat = flattenConfigs(canonicalConfigs);
          postSizeGroups = resolveSizeGroups(
            memberIds,
            activePairs.map(({ key, doc }) => [key, doc] as const),
            selectionProjects,
            effectFlat,
            { createUndeclared: false },
          );
        }
        converged = true;
      }
    }
    applyPreserveExplicitSizeGroups(postSizeGroups, true);
    if (!converged && !clashes.some(c => c.kind === 'size')) {
      clashes.push({
        kind: 'size',
        reason: 'Omitted derived sizes did not converge to a consistent value.',
        pairs: activePairs.map(({ key }) => key),
      });
    }
    for (const m of members) checkMemberOwnValid(m, canonicalConfigs[m.id]);
    for (const { pairKey: pk, rule } of optionRules) {
      if (!ruleUsesDeferred(rule)) continue;
      if (!ruleAllowsFlat(rule, effectFlat)) {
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
    const postAlignPlaces = alignActivePlacesOk(activeSummaryEntries, selectionProjects, effectFlat);
    if ((requireConnect && !isConnectedUnder(memberIds, pairSummaryMap, effectFlat, selectionProjects)) || !postAlignPlaces.ok) {
      const alignPairs = postAlignPlaces.pairs.length
        ? postAlignPlaces.pairs
        : activeSummaryEntries.filter(([, s]) => s.connects).map(([k]) => k);
      clashes.push({
        kind: 'option',
        reason: postAlignPlaces.ok
          ? 'Current option choices disconnect the selected projects.'
          : 'Current option choices deactivate a required alignment place.',
        pairs: alignPairs,
      });
    }
  }
  if (preserveExplicit) {
    for (const m of members) {
      if (!m.matrix) continue;
      const expected = { ...(canonicalConfigs[m.id] ?? {}) };
      applySizeKeys(m.matrix, expected, sizes[m.id]);
      for (const axis of matrixAxes(m.matrix)) {
        if (!sizeKeyed(axis)) continue;
        const rawCode = m.config[axis.id];
        if (rawCode !== undefined && expected[axis.id] !== undefined && rawCode !== expected[axis.id]) {
          if (!clashes.some(c => c.kind === 'option' && c.project === m.id && c.field === axis.id)) {
            clashes.push({
              kind: 'option',
              project: m.id,
              field: axis.id,
              reason: `${m.label || m.id} ${axis.label || axis.id} (${rawCode}) does not match size ${expected[axis.id]}.`,
              pairs: [],
            });
          }
        }
      }
    }
  }

  const lockBaseConfigs = cloneNested(configs);
  for (const m of members) {
    for (const axis of matrixAxes(m.matrix)) {
      if (!sizeKeyed(axis)) continue;
      const col = `${m.id}.${axis.id}`;
      if (!constrainedSizeKeys.has(col) && (!preserveExplicit || m.config[axis.id] === undefined)) {
        delete must(lockBaseConfigs[m.id], `lock config for ${m.id}`)[axis.id];
      }
    }
  }
  const optionLocks = new Map<string, PairOptionLock>();
  const alignPairKeys = activeSummaryEntries.filter(([, s]) => s.connects).map(([k]) => k);
  for (const m of members) {
    for (const axis of matrixAxes(m.matrix)) {
      const col = `${m.id}.${axis.id}`;
      for (const val of axis.values) {
        const trial = cloneNested(lockBaseConfigs);
        must(trial[m.id], `trial config for ${m.id}`)[axis.id] = val.code;
        if (m.matrix) {
          const st = buildConfigState(m.matrix, configForOwnState(m.matrix, trial[m.id]));
          for (const axisId of st.inactiveAxes) {
            const resolvedVal = st.config[axisId];
            if (resolvedVal !== undefined) must(trial[m.id], `trial config for ${m.id}`)[axisId] = resolvedVal;
          }
        }
        applyFollowersOnTrial(trial, col);
        const trialFlat = flattenConfigs(canonicalizeMemberConfigs(members, trial));
        const reasons: string[] = [];
        const pairs: string[] = [];
        for (const { pairKey: pk, rule } of optionRules) {
          if (!ruleAllowsFlat(rule, trialFlat)) {
            if (rule.reason) reasons.push(rule.reason);
            if (!pairs.includes(pk)) pairs.push(pk);
          }
        }
        const trialSizes = checkSizesUnderFlat(memberIds, activeSummaryEntries, selectionProjects, trialFlat);
        if (!trialSizes.ok) {
          reasons.push(...trialSizes.reasons);
          for (const pk of trialSizes.pairs) if (!pairs.includes(pk)) pairs.push(pk);
        }
        const trialReps = checkCompetingReplacementsUnderFlat(activeSummaryEntries, selectionProjects, labelOf, trialFlat);
        if (!trialReps.ok) {
          reasons.push(...trialReps.reasons);
          for (const pk of trialReps.pairs) if (!pairs.includes(pk)) pairs.push(pk);
        }
        const trialAlignPlaces = alignActivePlacesOk(activeSummaryEntries, selectionProjects, trialFlat);
        if ((requireConnect && !isConnectedUnder(memberIds, pairSummaryMap, trialFlat, selectionProjects)) || !trialAlignPlaces.ok) {
          reasons.push(trialAlignPlaces.ok
            ? 'No alignment connects the selected projects with this option.'
            : 'This option deactivates a required alignment place.');
          const badAlignPairs = trialAlignPlaces.pairs.length ? trialAlignPlaces.pairs : alignPairKeys;
          for (const pk of badAlignPairs) if (!pairs.includes(pk)) pairs.push(pk);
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

  const partEffects: Record<string, PairPartEffect> = Object.fromEntries(
    members.map(m => [m.id, { excludedRows: new Set<string>(), excludedGroups: new Set<string>(), excludedOccurrences: new Set<string>() }]),
  );
  const replacementClaims = new Map<string, { pair: string; pairLabel: string; reason: string }[]>();
  const extraParts: ResolvedPairExtraPart[] = [];
  const seenExtras = new Set<string>();

  for (const { key: pk, doc } of activePairs) {
    const pairLabel = `${memberMap.get(doc.projects[0])?.label || doc.projects[0]} and ${memberMap.get(doc.projects[1])?.label || doc.projects[1]}`;
    for (const rule of doc.rules ?? []) {
      if (!rule.target) continue;
      if (rule.when && !whenMatchesFlat(rule.when, effectFlat)) continue;
      if (cellsSelected(rule.cells, effectFlat)) continue;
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
      if (extra.when && !whenMatchesFlat(extra.when, effectFlat)) continue;
      if (extra.cells && !cellsSelected(extra.cells, effectFlat)) continue;
      const extraKey = `${pk}|${extra.id}`;
      if (!seenExtras.has(extraKey)) {
        seenExtras.add(extraKey);
        extraParts.push({
          ...extra,
          pair: pk,
          ...(extra.asset ? { assetPath: `${PAIR_DIR}${pk}/${extra.asset}` } : {}),
        });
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

function evalCoord(coord: SeatCoordinate, size: Readonly<Record<string, number>>): number | null {
  if (typeof coord === 'number') return coord;
  const raw = size[coord.size];
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return (coord.plus ?? 0) + (coord.times ?? 1) * raw;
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
  boundsList: PairAlignBounds[];
}

const ALIGN_FLOAT_EPS_MM = 1e-9;

function resolvePlacePose(
  member: AlignMemberInput,
  place: MatrixPlace,
  isLegacySeat = false,
): { ok: true; pose: number[]; bounds: PairAlignBounds | null } | { ok: false; reason: string } {
  const size = member.size ?? {};
  const occBounds = place.occurrence
    ? (member.resolveOccurrenceBounds ? member.resolveOccurrenceBounds(place.occurrence) : (place.referenceBounds ?? null))
    : (place.referenceBounds ?? null);
  if (place.occurrence && !occBounds) {
    return { ok: false, reason: `${member.id} could not resolve occurrence bounds for ${place.occurrence} on place ${place.id}.` };
  }
  if (!place.at && !occBounds && !isLegacySeat) {
    return { ok: false, reason: `${member.id} place ${place.id} has no position or bounds.` };
  }
  let atCoords: [number, number, number];
  if (place.at) {
    const cx = evalCoord(place.at[0], size);
    const cy = evalCoord(place.at[1], size);
    const cz = evalCoord(place.at[2], size);
    if (cx === null || cy === null || cz === null) {
      const missing = [place.at[0], place.at[1], place.at[2]].find(c => typeof c !== 'number' && (typeof size[c.size] !== 'number' || !Number.isFinite(size[c.size])));
      const dimName = missing && typeof missing !== 'number' ? missing.size : 'dimension';
      return { ok: false, reason: `${member.id} is missing dimension ${dimName} required by place ${place.id}.` };
    }
    atCoords = [cx, cy, cz];
  } else if (occBounds) {
    atCoords = boxCenter(occBounds);
  } else {
    atCoords = [0, 0, 0];
  }
  return { ok: true, pose: matCompose(atCoords, place.rotate ?? [0, 0, 0]), bounds: occBounds };
}

function resolveEndpoint(member: AlignMemberInput, ep: PairAlignEndpoint): { ok: true; value: ResolvedEndpoint } | { ok: false; reason: string } {
  const cfg = member.config ?? {};
  const extraRot = ep.rotate ? matCompose([0, 0, 0], ep.rotate) : null;
  const isLegacySeatOf = (place: MatrixPlace): boolean =>
    !(member.matrix?.places ?? []).includes(place) && (member.matrix?.seats ?? []).includes(place);
  if (ep.places) {
    const poses: number[][] = [];
    const placeBounds: PairAlignBounds[] = [];
    for (const id of ep.places) {
      const place = resolveMatrixPlace(member.matrix, id, cfg);
      if (!place) return { ok: false, reason: `${member.id} has no active place ${id}.` };
      const resolved = resolvePlacePose(member, place, isLegacySeatOf(place));
      if (!resolved.ok) return resolved;
      poses.push(extraRot ? matMul(resolved.pose, extraRot) : resolved.pose);
      if (resolved.bounds) placeBounds.push(resolved.bounds);
    }
    return { ok: true, value: { poses, boundsList: ep.referenceBounds ? [ep.referenceBounds] : placeBounds } };
  }
  if (ep.place) {
    const place = resolveMatrixPlace(member.matrix, ep.place, cfg);
    if (!place) return { ok: false, reason: `${member.id} has no active place ${ep.place}.` };
    const resolved = resolvePlacePose(member, place, isLegacySeatOf(place));
    if (!resolved.ok) return resolved;
    const bounds = ep.referenceBounds ?? resolved.bounds;
    return { ok: true, value: { poses: [extraRot ? matMul(resolved.pose, extraRot) : resolved.pose], boundsList: bounds ? [bounds] : [] } };
  }
  if (ep.occurrence) {
    const bounds = member.resolveOccurrenceBounds ? member.resolveOccurrenceBounds(ep.occurrence) : (ep.referenceBounds ?? null);
    if (!bounds) return { ok: false, reason: `${member.id} could not resolve occurrence bounds for ${ep.occurrence}.` };
    return { ok: true, value: { poses: [matCompose(boxCenter(bounds), ep.rotate ?? [0, 0, 0])], boundsList: [bounds] } };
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
  return { ok: true, value: { poses: [matCompose(atCoords, ep.rotate ?? [0, 0, 0])], boundsList: ep.referenceBounds ? [ep.referenceBounds] : [] } };
}

function emptyAlignFailure(reason: string): SolveAlignResult {
  return { ok: false, placements: {}, repeatCounts: {}, bounds: null, floorOffset: [0, 0, 0], reason };
}

export function solveAlignGraph(input: SolveAlignInput): SolveAlignResult {
  const members = [...input.members]
    .sort((a, b) => byCodePoint(a.id, b.id))
    .map(m => {
      if (!m.matrix) return m;
      const raw = m.config ?? {};
      const next = { ...buildConfigState(m.matrix, configForOwnState(m.matrix, raw)).config };
      for (const axis of matrixAxes(m.matrix)) {
        if (sizeKeyed(axis) && raw[axis.id] !== undefined) next[axis.id] = raw[axis.id] as string;
      }
      if (m.size && matrixAxes(m.matrix).some(a => sizeKeyed(a) && next[a.id] === undefined)) {
        const derived = { ...next };
        applySizeKeys(m.matrix, derived, m.size);
        for (const axis of matrixAxes(m.matrix)) {
          if (sizeKeyed(axis) && next[axis.id] === undefined && derived[axis.id] !== undefined) {
            next[axis.id] = derived[axis.id] as string;
          }
        }
      }
      return { ...m, config: next };
    });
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

  const placementMap = new Map<string, number[][]>();
  const repeatCountMap = new Map<string, number>();

  if (members.length === 1) {
    const only = at(members, 0);
    placementMap.set(only.id, [matIdentity()]);
    repeatCountMap.set(only.id, 1);
  } else {
    const rigidMembers = members.filter(m => !repeatedIds.has(m.id));
    if (!rigidMembers.length) return emptyAlignFailure('At least one member must be non-repeated to form a rigid alignment graph.');

    interface RigidEdge {
      edgeId: number;
      from: string;
      to: string;
      fromPose: number[];
      toPose: number[];
      tol: number;
    }
    const rigidEdges = new Map<string, RigidEdge[]>();
    let nextEdgeId = 0;
    const repeatSpecs: { partner: string; target: string; partnerPoses: number[][]; targetPose: number[] }[] = [];

    for (const entry of activeAligns) {
      const mA = must(memberMap.get(entry.a.project), `member ${entry.a.project}`);
      const mB = must(memberMap.get(entry.b.project), `member ${entry.b.project}`);
      const resA = resolveEndpoint(mA, entry.a);
      if (!resA.ok) return emptyAlignFailure(resA.reason);
      const resB = resolveEndpoint(mB, entry.b);
      if (!resB.ok) return emptyAlignFailure(resB.reason);

      if (entry.span) {
        const checkedBounds: [string, PairAlignBounds][] = [
          ...resA.value.boundsList.map((b): [string, PairAlignBounds] => [mA.id, b]),
          ...resB.value.boundsList.map((b): [string, PairAlignBounds] => [mB.id, b]),
        ];
        if (!checkedBounds.length) {
          return emptyAlignFailure(`Alignment between ${mA.id} and ${mB.id} requires a ${entry.span.minLengthMm} mm ${entry.span.axis} span, but neither side resolved bounds.`);
        }
        for (const [label, bounds] of checkedBounds) {
          const length = boxSpan(bounds, entry.span.axis);
          if (length < entry.span.minLengthMm - entry.tol - ALIGN_FLOAT_EPS_MM) {
            return emptyAlignFailure(`${label} ${entry.span.axis} span is ${length.toFixed(2)} mm, below the required ${entry.span.minLengthMm} mm.`);
          }
        }
      }

      if (entry.a.repeat || entry.b.repeat) {
        const partnerId = entry.a.repeat ? entry.b.project : entry.a.project;
        const targetId = entry.a.repeat ? entry.a.project : entry.b.project;
        const partnerPoses = entry.a.repeat ? resB.value.poses : resA.value.poses;
        const targetPoses = entry.a.repeat ? resA.value.poses : resB.value.poses;
        if (targetPoses.length !== 1) return emptyAlignFailure(`Repeated member ${targetId} requires a single alignment pose.`);
        const targetPose = at(targetPoses, 0);
        repeatSpecs.push({ partner: partnerId, target: targetId, partnerPoses, targetPose });
      } else {
        if (repeatedIds.has(mA.id) || repeatedIds.has(mB.id)) {
          return emptyAlignFailure(
            `Member ${repeatedIds.has(mA.id) ? mA.id : mB.id} cannot combine rigid and repeated alignments.`,
          );
        }
        if (resA.value.poses.length !== 1 || resB.value.poses.length !== 1) {
          return emptyAlignFailure(`Rigid alignment between ${mA.id} and ${mB.id} requires a single pose on each side.`);
        }
        const poseA = at(resA.value.poses, 0);
        const poseB = at(resB.value.poses, 0);
        const edgeId = nextEdgeId++;
        const listA = rigidEdges.get(mA.id) ?? [];
        listA.push({ edgeId, from: mA.id, to: mB.id, fromPose: poseA, toPose: poseB, tol: entry.tol });
        rigidEdges.set(mA.id, listA);
        const listB = rigidEdges.get(mB.id) ?? [];
        listB.push({ edgeId, from: mB.id, to: mA.id, fromPose: poseB, toPose: poseA, tol: entry.tol });
        rigidEdges.set(mB.id, listB);
      }
    }

    const compareMat = (a: readonly number[], b: readonly number[]): number => {
      for (let i = 0; i < 16; i++) {
        const diff = (a[i] as number) - (b[i] as number);
        if (Math.abs(diff) > 1e-12) return diff < 0 ? -1 : 1;
      }
      return 0;
    };
    const compareRigidEdges = (x: RigidEdge, y: RigidEdge): number => {
      const byTo = byCodePoint(x.to, y.to);
      if (byTo !== 0) return byTo;
      if (x.tol !== y.tol) return x.tol - y.tol;
      const byFromPose = compareMat(x.fromPose, y.fromPose);
      if (byFromPose !== 0) return byFromPose;
      return compareMat(x.toPose, y.toPose);
    };

    const rootId = at(rigidMembers, 0).id;
    const rigidPlaced = new Map<string, number[]>();
    rigidPlaced.set(rootId, matIdentity());
    const queue: string[] = [rootId];
    while (queue.length) {
      const cur = queue.shift() as string;
      const tCur = must(rigidPlaced.get(cur), `placement for ${cur}`);
      const neighbors = [...(rigidEdges.get(cur) ?? [])].sort(compareRigidEdges);
      for (const edge of neighbors) {
        if (rigidPlaced.has(edge.to)) continue;
        rigidPlaced.set(edge.to, matMul(matMul(tCur, edge.fromPose), matInvertRigid(edge.toPose)));
        queue.push(edge.to);
      }
    }
    for (const m of rigidMembers) {
      if (!rigidPlaced.has(m.id)) return emptyAlignFailure(`No alignment path connects ${m.id} to ${rootId}.`);
    }

    for (const m of rigidMembers) {
      const tFrom = must(rigidPlaced.get(m.id), `placement for ${m.id}`);
      for (const edge of rigidEdges.get(m.id) ?? []) {
        const tTo = must(rigidPlaced.get(edge.to), `placement for ${edge.to}`);
        const rel = matMul(edge.fromPose, matInvertRigid(edge.toPose));
        const cycleTol = Math.min(edge.tol, PAIR_CYCLE_TOLERANCE_MM);
        const diff = matDifference(tTo, matMul(tFrom, rel));
        if (diff.distMm > cycleTol + ALIGN_FLOAT_EPS_MM || diff.rotMax > 1e-4) {
          return emptyAlignFailure(
            `Alignment cycle between ${edge.from} and ${edge.to} disagrees by ${diff.distMm.toFixed(2)} mm (tolerance ${cycleTol} mm).`,
          );
        }
      }
    }

    const refPlaced = new Map<string, number[]>(rigidPlaced);
    const nodeResidualScore = (nodeId: string, pose: number[]): { count: number; dist: number } => {
      let count = 0;
      let dist = 0;
      for (const edge of rigidEdges.get(nodeId) ?? []) {
        const tOther = must(refPlaced.get(edge.to), `ref placement for ${edge.to}`);
        const rel = matMul(edge.fromPose, matInvertRigid(edge.toPose));
        const diff = matDifference(tOther, matMul(pose, rel));
        if (diff.distMm > ALIGN_FLOAT_EPS_MM || diff.rotMax > 1e-7) {
          count++;
          dist += diff.distMm;
        }
      }
      return { count, dist };
    };
    for (let pass = 0; pass < rigidMembers.length * 2; pass++) {
      let improved = false;
      for (const m of rigidMembers) {
        const curPose = must(refPlaced.get(m.id), `ref placement for ${m.id}`);
        let bestPose = curPose;
        let bestScore = nodeResidualScore(m.id, curPose);
        if (bestScore.count === 0) continue;
        for (const edge of rigidEdges.get(m.id) ?? []) {
          const tOther = must(refPlaced.get(edge.to), `ref placement for ${edge.to}`);
          const candPose = matMul(matMul(tOther, edge.toPose), matInvertRigid(edge.fromPose));
          const candScore = nodeResidualScore(m.id, candPose);
          if (candScore.count < bestScore.count || (candScore.count === bestScore.count && candScore.dist + 1e-12 < bestScore.dist)) {
            bestPose = candPose;
            bestScore = candScore;
          }
        }
        if (bestPose !== curPose) {
          refPlaced.set(m.id, bestPose);
          improved = true;
        }
      }
      if (!improved) break;
    }

    interface CycleEdge {
      edgeId: number;
      toIdx: number;
      rel: number[];
      tol: number;
      noisy: boolean;
      shortcutComp?: number;
      shortcutEndpoints?: readonly [number, number];
    }
    const idxByRigidId = new Map<string, number>(rigidMembers.map((m, i) => [m.id, i]));
    const parallelBuckets = new Map<string, { rel: number[]; tol: number }[]>();
    const rawAdj: CycleEdge[][] = rigidMembers.map(() => []);
    let anyResidualNoise = false;
    let totalNoisyDist = 0;
    let maxNoisyRot = 0;
    let minEdgeTol = PAIR_CYCLE_TOLERANCE_MM;
    const activeNodeSet = new Set<number>();

    for (const m of rigidMembers) {
      const fromIdx = must(idxByRigidId.get(m.id), `index for ${m.id}`);
      const tFrom = must(refPlaced.get(m.id), `ref placement for ${m.id}`);
      for (const edge of rigidEdges.get(m.id) ?? []) {
        const toIdx = must(idxByRigidId.get(edge.to), `index for ${edge.to}`);
        const tTo = must(refPlaced.get(edge.to), `ref placement for ${edge.to}`);
        const rel = matMul(edge.fromPose, matInvertRigid(edge.toPose));
        const cycleTol = Math.min(edge.tol, PAIR_CYCLE_TOLERANCE_MM);
        if (cycleTol < minEdgeTol) minEdgeTol = cycleTol;
        const diff = matDifference(tTo, matMul(tFrom, rel));
        const noisy = diff.distMm > ALIGN_FLOAT_EPS_MM || diff.rotMax > 1e-7;
        if (noisy) {
          anyResidualNoise = true;
          if (diff.rotMax > maxNoisyRot) maxNoisyRot = diff.rotMax;
        }
        if (noisy || cycleTol < PAIR_CYCLE_TOLERANCE_MM - ALIGN_FLOAT_EPS_MM) {
          activeNodeSet.add(fromIdx);
          activeNodeSet.add(toIdx);
        }
        if (fromIdx < toIdx) {
          if (noisy) totalNoisyDist += diff.distMm;
          const bKey = `${fromIdx}:${toIdx}`;
          const bucket = parallelBuckets.get(bKey) ?? [];
          bucket.push({ rel, tol: cycleTol });
          parallelBuckets.set(bKey, bucket);
        }
        const adjList = at(rawAdj, fromIdx);
        const dup = adjList.some(existing =>
          existing.toIdx === toIdx
          && Math.abs(existing.tol - cycleTol) <= ALIGN_FLOAT_EPS_MM
          && matDifference(existing.rel, rel).distMm <= ALIGN_FLOAT_EPS_MM
          && matDifference(existing.rel, rel).rotMax <= 1e-9,
        );
        if (!dup) adjList.push({ edgeId: edge.edgeId, toIdx, rel, tol: cycleTol, noisy });
      }
    }

    if (anyResidualNoise) {
      for (const [bKey, list] of parallelBuckets) {
        const [iStr, jStr] = bKey.split(':');
        const uId = at(rigidMembers, Number(iStr)).id;
        const vId = at(rigidMembers, Number(jStr)).id;
        for (let i = 0; i < list.length; i++) {
          const aEdge = at(list, i);
          for (let j = i + 1; j < list.length; j++) {
            const bEdge = at(list, j);
            const pairTol = Math.min(aEdge.tol, bEdge.tol);
            const diff = matDifference(matIdentity(), matMul(aEdge.rel, matInvertRigid(bEdge.rel)));
            if (diff.distMm > pairTol + ALIGN_FLOAT_EPS_MM || diff.rotMax > 1e-4) {
              return emptyAlignFailure(
                `Alignment cycle between ${uId} and ${vId} disagrees by ${diff.distMm.toFixed(2)} mm (tolerance ${pairTol} mm).`,
              );
            }
          }
        }
      }

      if (maxNoisyRot > 1e-7 || totalNoisyDist > minEdgeTol + ALIGN_FLOAT_EPS_MM) {
        const activeNodes = [...activeNodeSet].sort((a, b) => a - b);
        const activePos = new Map<number, number>(activeNodes.map((orig, pos) => [orig, pos]));
        const redAdj: CycleEdge[][] = activeNodes.map(() => []);
        const directExactPairs = new Set<string>();
        for (const uOrig of activeNodes) {
          const uPos = must(activePos.get(uOrig), `active pos ${uOrig}`);
          for (const e of at(rawAdj, uOrig)) {
            const vPos = activePos.get(e.toIdx);
            if (vPos === undefined) continue;
            at(redAdj, uPos).push({ edgeId: e.edgeId, toIdx: vPos, rel: e.rel, tol: e.tol, noisy: e.noisy });
            if (!e.noisy && e.tol >= PAIR_CYCLE_TOLERANCE_MM - ALIGN_FLOAT_EPS_MM) {
              directExactPairs.add(uPos < vPos ? `${uPos}:${vPos}` : `${vPos}:${uPos}`);
            }
          }
        }

        const exactCompByNode = new Map<number, number>();
        const exactComps: Set<number>[] = [];
        for (let i = 0; i < rigidMembers.length; i++) {
          if (activeNodeSet.has(i) || exactCompByNode.has(i)) continue;
          const compId = exactComps.length;
          const compNodes = new Set<number>([i]);
          exactCompByNode.set(i, compId);
          const q = [i];
          while (q.length) {
            const cur = q.shift() as number;
            for (const e of at(rawAdj, cur)) {
              if (!activeNodeSet.has(e.toIdx) && !exactCompByNode.has(e.toIdx)) {
                exactCompByNode.set(e.toIdx, compId);
                compNodes.add(e.toIdx);
                q.push(e.toIdx);
              }
            }
          }
          exactComps.push(compNodes);
          const frontierSet = new Set<number>();
          for (const node of compNodes) {
            for (const e of at(rawAdj, node)) {
              if (activeNodeSet.has(e.toIdx)) frontierSet.add(e.toIdx);
            }
          }
          const frontier = [...frontierSet].sort((a, b) => a - b);
          for (let a = 0; a < frontier.length; a++) {
            const uOrig = at(frontier, a);
            const uPos = must(activePos.get(uOrig), `frontier pos ${uOrig}`);
            const tU = must(refPlaced.get(at(rigidMembers, uOrig).id), `ref placement ${uOrig}`);
            const invTU = matInvertRigid(tU);
            for (let b = a + 1; b < frontier.length; b++) {
              const vOrig = at(frontier, b);
              const vPos = must(activePos.get(vOrig), `frontier pos ${vOrig}`);
              const pairTag = uPos < vPos ? `${uPos}:${vPos}` : `${vPos}:${uPos}`;
              if (directExactPairs.has(pairTag)) continue;
              const tV = must(refPlaced.get(at(rigidMembers, vOrig).id), `ref placement ${vOrig}`);
              const relUV = matMul(invTU, tV);
              const relVU = matInvertRigid(relUV);
              const scEdgeId = nextEdgeId++;
              at(redAdj, uPos).push({
                edgeId: scEdgeId,
                toIdx: vPos,
                rel: relUV,
                tol: PAIR_CYCLE_TOLERANCE_MM,
                noisy: false,
                shortcutComp: compId,
                shortcutEndpoints: [uOrig, vOrig],
              });
              at(redAdj, vPos).push({
                edgeId: scEdgeId,
                toIdx: uPos,
                rel: relVU,
                tol: PAIR_CYCLE_TOLERANCE_MM,
                noisy: false,
                shortcutComp: compId,
                shortcutEndpoints: [vOrig, uOrig],
              });
            }
          }
        }

        const shortcutsDisjointInComp = (compId: number, pairs: readonly (readonly [number, number])[]): boolean => {
          if (pairs.length <= 1) return true;
          const compNodes = at(exactComps, compId);
          const used = new Set<number>();
          const findAll = (pIdx: number): boolean => {
            if (pIdx === pairs.length) return true;
            const [src, dst] = at(pairs, pIdx);
            const walkExact = (cur: number): boolean => {
              for (const e of at(rawAdj, cur)) {
                if (e.toIdx === dst && cur !== src) {
                  if (findAll(pIdx + 1)) return true;
                  continue;
                }
                if (!compNodes.has(e.toIdx) || used.has(e.toIdx)) continue;
                used.add(e.toIdx);
                if (walkExact(e.toIdx)) return true;
                used.delete(e.toIdx);
              }
              return false;
            };
            return walkExact(src);
          };
          return findAll(0);
        };
        const cycleShortcutsRealizable = (shortcuts: readonly { comp: number; endpoints: readonly [number, number] }[]): boolean => {
          if (shortcuts.length <= 1) return true;
          const byComp = new Map<number, (readonly [number, number])[]>();
          for (const sc of shortcuts) {
            const list = byComp.get(sc.comp) ?? [];
            list.push(sc.endpoints);
            byComp.set(sc.comp, list);
          }
          for (const [compId, pairs] of byComp) {
            if (!shortcutsDisjointInComp(compId, pairs)) return false;
          }
          return true;
        };

        for (const list of redAdj) {
          list.sort((x, y) => (x.noisy === y.noisy ? x.toIdx - y.toIdx : x.noisy ? -1 : 1));
        }
        const MAX_CYCLE_STEPS = 100_000;
        let cycleSteps = 0;
        let cycleFailure: string | null = null;
        const ident = matIdentity();

        for (let startPos = 0; startPos < activeNodes.length && !cycleFailure; startPos++) {
          const visited = new Set<number>([startPos]);
          const usedEdges = new Set<number>();
          const usedShortcuts: { comp: number; endpoints: readonly [number, number] }[] = [];
          const walk = (curPos: number, depth: number, acc: number[], minTol: number): void => {
            if (cycleFailure) return;
            for (const nb of at(redAdj, curPos)) {
              if (usedEdges.has(nb.edgeId)) continue;
              if (nb.toIdx === startPos) {
                if (depth >= 1) {
                  const cycleTol = Math.min(minTol, nb.tol);
                  const diff = matDifference(ident, matMul(acc, nb.rel));
                  if (diff.distMm > cycleTol + ALIGN_FLOAT_EPS_MM || diff.rotMax > 1e-4) {
                    const allSc = nb.shortcutComp !== undefined && nb.shortcutEndpoints
                      ? [...usedShortcuts, { comp: nb.shortcutComp, endpoints: nb.shortcutEndpoints }]
                      : usedShortcuts;
                    if (cycleShortcutsRealizable(allSc)) {
                      const startOrig = at(activeNodes, startPos);
                      cycleFailure = `Alignment cycle through ${at(rigidMembers, startOrig).id} disagrees by ${diff.distMm.toFixed(2)} mm (tolerance ${cycleTol} mm).`;
                      return;
                    }
                  }
                }
                continue;
              }
              if (nb.toIdx < startPos || visited.has(nb.toIdx)) continue;
              if (++cycleSteps > MAX_CYCLE_STEPS) {
                cycleFailure = 'Alignment cycle verification exceeded the search limit.';
                return;
              }
              visited.add(nb.toIdx);
              usedEdges.add(nb.edgeId);
              if (nb.shortcutComp !== undefined && nb.shortcutEndpoints) {
                usedShortcuts.push({ comp: nb.shortcutComp, endpoints: nb.shortcutEndpoints });
              }
              walk(nb.toIdx, depth + 1, matMul(acc, nb.rel), Math.min(minTol, nb.tol));
              if (nb.shortcutComp !== undefined && nb.shortcutEndpoints) usedShortcuts.pop();
              visited.delete(nb.toIdx);
              usedEdges.delete(nb.edgeId);
              if (cycleFailure) return;
            }
          };
          walk(startPos, 0, ident, PAIR_CYCLE_TOLERANCE_MM);
        }
        if (cycleFailure) return emptyAlignFailure(cycleFailure);
      }
    }

    for (const m of rigidMembers) {
      const mat = must(rigidPlaced.get(m.id), `placement for ${m.id}`);
      placementMap.set(m.id, [mat]);
      repeatCountMap.set(m.id, 1);
    }

    const pendingSpecs = [...repeatSpecs];
    while (pendingSpecs.length) {
      let progressed = false;
      for (let i = 0; i < pendingSpecs.length; ) {
        const spec = at(pendingSpecs, i);
        const partnerMats = placementMap.get(spec.partner);
        const partnerStillPending = pendingSpecs.some(other => other.target === spec.partner);
        if (!partnerMats?.length || partnerStillPending) {
          i++;
          continue;
        }
        const invTarget = matInvertRigid(spec.targetPose);
        const mats: number[][] = [];
        for (const tPartner of partnerMats) {
          for (const pPose of spec.partnerPoses) mats.push(matMul(matMul(tPartner, pPose), invTarget));
        }
        const updated = [...(placementMap.get(spec.target) ?? []), ...mats];
        placementMap.set(spec.target, updated);
        repeatCountMap.set(spec.target, updated.length);
        pendingSpecs.splice(i, 1);
        progressed = true;
      }
      if (!progressed) {
        const stuck = at(pendingSpecs, 0);
        return emptyAlignFailure(`Repeated member ${stuck.target} references unplaced or cyclic partner ${stuck.partner}.`);
      }
    }

    for (const m of members) {
      if (!placementMap.get(m.id)?.length) return emptyAlignFailure(`No alignment path connects ${m.id}.`);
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
    for (const mat of placementMap.get(m.id) ?? []) {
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
    for (const list of placementMap.values()) {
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
    placements: Object.fromEntries(placementMap),
    repeatCounts: Object.fromEntries(repeatCountMap),
    bounds: combinedBounds,
    floorOffset,
    reason: '',
  };
}
