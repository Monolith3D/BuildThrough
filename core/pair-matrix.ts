export const PAIR_MATRIX_FORMAT = 'builder-pair-matrix-v1';
export const PAIR_DIR = 'variants/_pairs/';
export const PAIR_PROJECT_RE = /^[a-z0-9][a-z0-9-]*$/;
export const PAIR_FILE_RE = /^([a-z0-9][a-z0-9-]*)\+([a-z0-9][a-z0-9-]*)\.json$/;
export const PAIR_CYCLE_TOLERANCE_MM = 0.05;

export type PairCellMark = 'need' | 'out';
export type PairWhen = Record<string, string[]>;
export type PairCells = Record<string, Record<string, PairCellMark>>;

export interface PairPartTarget {
  project: string;
  row?: string;
  group?: string;
  occurrences?: string[];
}

export interface PairRule {
  id?: string;
  when?: PairWhen;
  cells: PairCells;
  target?: PairPartTarget;
  replaces?: boolean;
  reason?: string;
}

export interface PairFollowRule {
  target: string;
  from: string;
  exhaustive?: boolean;
  label?: string;
}

export interface PairSizeRule {
  dim?: string;
  equal?: [string, string];
  when?: PairWhen;
  min?: number;
  max?: number;
  step?: number;
  snap?: boolean;
  reason?: string;
}

export interface PairAlignDatum {
  x?: string;
  y?: string;
  z?: string;
}

export interface PairAlignBounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface PairAlignEndpoint {
  project: string;
  place?: string;
  places?: string[];
  datum?: PairAlignDatum;
  at?: [number, number, number];
  rotate?: [number, number, number];
  occurrence?: string;
  referenceBounds?: PairAlignBounds;
  repeat?: boolean;
}

export interface PairAlignSpan {
  axis: 'x' | 'y' | 'z';
  minLengthMm: number;
}

export interface PairAlignRule {
  when?: PairWhen;
  a: PairAlignEndpoint;
  b: PairAlignEndpoint;
  span?: PairAlignSpan;
  toleranceMm?: number;
}

export interface PairExtraPart {
  id: string;
  name: string;
  catalogueId?: string;
  asset?: string;
  quantity?: number;
  when?: PairWhen;
  cells?: PairCells;
  reason?: string;
}

export interface PairReusedSubassembly {
  id: string;
  project: string;
  row?: string;
  group?: string;
  occurrences?: string[];
}

export interface PairAssembleContext {
  viewer: string;
  partner: string;
  defaultWhenAlone?: boolean;
  reusedSubassemblies?: PairReusedSubassembly[];
}

export interface PairMatrixDocument {
  format: typeof PAIR_MATRIX_FORMAT;
  projects: [string, string];
  rules?: PairRule[];
  follow?: PairFollowRule[];
  sizes?: PairSizeRule[];
  align?: PairAlignRule[];
  extra?: PairExtraPart[];
  assembleContext?: PairAssembleContext[];
  note?: string;
}

export interface PairSummaryRule {
  when?: PairWhen;
  cells: PairCells;
  reason?: string;
}

export interface PairSummaryReplacement {
  target: string;
  when?: PairWhen;
  cells?: PairCells;
  reason?: string;
}

export interface PairSummaryAlignPlace {
  project: string;
  id: string;
}

export interface PairSummaryAlign {
  when?: PairWhen;
  places?: PairSummaryAlignPlace[];
  repeat?: string;
}

export interface PairSummaryAssembleContext {
  viewer: string;
  partner: string;
  defaultWhenAlone?: boolean;
}

export interface PairSummary {
  file: string;
  projects: [string, string];
  connects: boolean;
  aligns?: PairSummaryAlign[];
  incompatible?: string;
  rules?: PairSummaryRule[];
  replaces?: PairSummaryReplacement[];
  sizes?: PairSizeRule[];
  assembleContext?: PairSummaryAssembleContext[];
}

export interface PairProjectDimensionMetadata {
  id: string;
  min?: number;
  max?: number;
  step?: number;
  snap?: boolean;
  default?: number;
  bounds?: readonly { when?: Readonly<Record<string, readonly string[]>>; min?: number; max?: number; step?: number; snap?: boolean }[];
}

export interface PairProjectMetadata {
  axes?: readonly { id: string; fromDimensions?: readonly string[]; values: readonly { code: string }[] }[];
  dimensions?: readonly PairProjectDimensionMetadata[];
  rows?: readonly { id?: string; kind?: string; occurrences?: readonly string[] }[];
  partGroups?: Readonly<Record<string, readonly string[]>>;
  places?: readonly { id: string; occurrence?: string }[];
  seats?: readonly { id: string }[];
  occurrences?: ReadonlySet<string> | readonly string[];
  datums?: ReadonlySet<string> | readonly string[];
}

type Dict = Record<string, unknown>;

const TOP_FIELDS = new Set(['format', 'projects', 'rules', 'follow', 'sizes', 'align', 'extra', 'assembleContext', 'note']);
const RULE_FIELDS = new Set(['id', 'when', 'cells', 'target', 'replaces', 'reason']);
const TARGET_FIELDS = new Set(['project', 'row', 'group', 'occurrences']);
const FOLLOW_FIELDS = new Set(['target', 'from', 'exhaustive', 'label']);
const SIZE_FIELDS = new Set(['dim', 'equal', 'when', 'min', 'max', 'step', 'snap', 'reason']);
const ALIGN_FIELDS = new Set(['when', 'a', 'b', 'span', 'toleranceMm']);
const ENDPOINT_FIELDS = new Set(['project', 'place', 'places', 'datum', 'at', 'rotate', 'occurrence', 'referenceBounds', 'repeat']);
const DATUM_FIELDS = new Set(['x', 'y', 'z']);
const BOUNDS_FIELDS = new Set(['min', 'max']);
const SPAN_FIELDS = new Set(['axis', 'minLengthMm']);
const EXTRA_FIELDS = new Set(['id', 'name', 'catalogueId', 'asset', 'quantity', 'when', 'cells', 'reason']);
const CONTEXT_FIELDS = new Set(['viewer', 'partner', 'defaultWhenAlone', 'reusedSubassemblies']);
const REUSED_FIELDS = new Set(['id', 'project', 'row', 'group', 'occurrences']);

const isRec = (value: unknown): value is Dict => !!value && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const finiteNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const CANONICAL_SIZE_INT_RE = /^(?:0|-?[1-9]\d*)$/;

export function isCanonicalSizeCode(dims: readonly string[] | undefined, code: string | undefined): boolean {
  if (!dims?.length || !code) return false;
  const parts = code.split('X');
  if (parts.length !== dims.length) return false;
  for (const part of parts) {
    if (!CANONICAL_SIZE_INT_RE.test(part)) return false;
    const num = Number(part);
    if (!Number.isSafeInteger(num) || String(num) !== part) return false;
  }
  return true;
}

export function pairKey(a: string, b: string): string {
  if (!PAIR_PROJECT_RE.test(a) || !PAIR_PROJECT_RE.test(b)) throw new Error(`invalid project id in pair: ${a}, ${b}`);
  if (a === b) throw new Error(`pair projects must be distinct: ${a}`);
  return a < b ? `${a}+${b}` : `${b}+${a}`;
}

export const pairFileName = (a: string, b: string): string => `${pairKey(a, b)}.json`;
export const pairFilePath = (a: string, b: string): string => `${PAIR_DIR}${pairFileName(a, b)}`;

export function parsePairFileName(name: string): [string, string] | null {
  const match = PAIR_FILE_RE.exec(name);
  if (!match) return null;
  const a = match[1] as string;
  const b = match[2] as string;
  return a < b ? [a, b] : null;
}

export function splitQualifiedRef(ref: string): [string, string] | null {
  const dot = ref.indexOf('.');
  if (dot <= 0 || dot === ref.length - 1 || ref.indexOf('.', dot + 1) !== -1) return null;
  const project = ref.slice(0, dot);
  const field = ref.slice(dot + 1);
  return PAIR_PROJECT_RE.test(project) && field.trim().length > 0 ? [project, field] : null;
}

export function pairTargetKey(target: Pick<PairPartTarget, 'project' | 'row' | 'group' | 'occurrences'>): string[] {
  if (target.row) return [`${target.project}:row:${target.row}`];
  if (target.group) return [`${target.project}:group:${target.group}`];
  return (target.occurrences ?? []).map(occ => `${target.project}:occ:${occ}`);
}

function unknownKeys(obj: Dict, allowed: ReadonlySet<string>, at: string, problems: string[]): void {
  const bad = Object.keys(obj).filter(k => !allowed.has(k));
  if (bad.length) problems.push(`${at}: unknown fields: ${bad.join(', ')}`);
}

function checkTriple(value: unknown, at: string, problems: string[]): void {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(finiteNum)) {
    problems.push(`${at}: must be three finite numbers`);
  }
}

function checkBounds(value: unknown, at: string, problems: string[]): void {
  if (!isRec(value)) {
    problems.push(`${at}: must be an object with min and max`);
    return;
  }
  unknownKeys(value, BOUNDS_FIELDS, at, problems);
  const before = problems.length;
  checkTriple(value.min, `${at}.min`, problems);
  checkTriple(value.max, `${at}.max`, problems);
  if (problems.length === before) {
    const min = value.min as [number, number, number];
    const max = value.max as [number, number, number];
    for (let i = 0; i < 3; i++) {
      if ((min[i] as number) > (max[i] as number)) problems.push(`${at}: min[${i}] must not exceed max[${i}]`);
    }
  }
}

function checkWhen(when: unknown, at: string, pairSet: ReadonlySet<string>, problems: string[]): void {
  if (when === undefined) return;
  if (!isRec(when) || !Object.keys(when).length) {
    problems.push(`${at}: must be a non-empty object`);
    return;
  }
  for (const [col, codes] of Object.entries(when)) {
    const ref = splitQualifiedRef(col);
    if (!ref || !pairSet.has(ref[0])) {
      problems.push(`${at}.${col}: column must be <project>.<axis> for one of the pair projects`);
      continue;
    }
    if (!Array.isArray(codes) || !codes.length || !codes.every(nonEmpty)) {
      problems.push(`${at}.${col}: must list at least one value code`);
    }
  }
}

function checkCells(cells: unknown, at: string, pairSet: ReadonlySet<string>, problems: string[]): void {
  if (!isRec(cells) || !Object.keys(cells).length) {
    problems.push(`${at}: must be a non-empty object`);
    return;
  }
  for (const [col, marks] of Object.entries(cells)) {
    if (col === 'pair') {
      if (!isRec(marks) || !Object.keys(marks).length) {
        problems.push(`${at}.pair: must mark "both"`);
        continue;
      }
      for (const [code, mark] of Object.entries(marks)) {
        if (code !== 'both') problems.push(`${at}.pair.${code}: only "both" is valid on the pair column`);
        if (mark !== 'need' && mark !== 'out') problems.push(`${at}.pair.${code}: mark must be "need" or "out"`);
      }
      continue;
    }
    const ref = splitQualifiedRef(col);
    if (!ref || !pairSet.has(ref[0])) {
      problems.push(`${at}.${col}: column must be "pair" or <project>.<axis> for one of the pair projects`);
      continue;
    }
    if (!isRec(marks) || !Object.keys(marks).length) {
      problems.push(`${at}.${col}: must mark at least one value code`);
      continue;
    }
    for (const [code, mark] of Object.entries(marks)) {
      if (!code.trim()) problems.push(`${at}.${col}: value code must be non-empty`);
      if (mark !== 'need' && mark !== 'out') problems.push(`${at}.${col}.${code}: mark must be "need" or "out"`);
    }
  }
}

function checkTarget(target: unknown, at: string, pairSet: ReadonlySet<string>, fields: ReadonlySet<string>, problems: string[]): void {
  if (!isRec(target)) {
    problems.push(`${at}: must be an object`);
    return;
  }
  unknownKeys(target, fields, at, problems);
  if (!nonEmpty(target.project) || !pairSet.has(target.project)) {
    problems.push(`${at}.project: must name one of the pair projects`);
  }
  const kinds = ['row', 'group', 'occurrences'].filter(k => target[k] !== undefined);
  if (kinds.length !== 1) {
    problems.push(`${at}: must set exactly one of row, group, or occurrences`);
    return;
  }
  if (target.row !== undefined && !nonEmpty(target.row)) problems.push(`${at}.row: must be a non-empty string`);
  if (target.group !== undefined && !nonEmpty(target.group)) problems.push(`${at}.group: must be a non-empty string`);
  if (target.occurrences !== undefined) {
    if (!Array.isArray(target.occurrences) || !target.occurrences.length || !target.occurrences.every(nonEmpty)) {
      problems.push(`${at}.occurrences: must be a non-empty list of occurrence ids`);
    } else if (new Set(target.occurrences).size !== target.occurrences.length) {
      problems.push(`${at}.occurrences: must not repeat occurrence ids`);
    }
  }
}

function checkEndpoint(ep: unknown, at: string, pairSet: ReadonlySet<string>, problems: string[]): string | null {
  if (!isRec(ep)) {
    problems.push(`${at}: must be an object`);
    return null;
  }
  unknownKeys(ep, ENDPOINT_FIELDS, at, problems);
  const project = nonEmpty(ep.project) && pairSet.has(ep.project) ? ep.project : null;
  if (!project) problems.push(`${at}.project: must name one of the pair projects`);
  if (ep.place !== undefined && ep.places !== undefined) problems.push(`${at}: set place or places, not both`);
  if (ep.place !== undefined && !nonEmpty(ep.place)) problems.push(`${at}.place: must be a non-empty string`);
  if (ep.places !== undefined) {
    if (!Array.isArray(ep.places) || !ep.places.length || !ep.places.every(nonEmpty)) {
      problems.push(`${at}.places: must be a non-empty list of place ids`);
    } else if (new Set(ep.places).size !== ep.places.length) {
      problems.push(`${at}.places: must not repeat place ids`);
    }
  }
  if (ep.datum !== undefined) {
    if (!isRec(ep.datum) || !Object.keys(ep.datum).length) {
      problems.push(`${at}.datum: must name at least one axis datum`);
    } else {
      unknownKeys(ep.datum, DATUM_FIELDS, `${at}.datum`, problems);
      for (const [axis, name] of Object.entries(ep.datum)) {
        if (!nonEmpty(name)) problems.push(`${at}.datum.${axis}: must be a non-empty datum name`);
      }
    }
  }
  if (ep.at !== undefined) checkTriple(ep.at, `${at}.at`, problems);
  if (ep.rotate !== undefined) checkTriple(ep.rotate, `${at}.rotate`, problems);
  if (ep.occurrence !== undefined && !nonEmpty(ep.occurrence)) problems.push(`${at}.occurrence: must be a non-empty string`);
  if (ep.referenceBounds !== undefined) checkBounds(ep.referenceBounds, `${at}.referenceBounds`, problems);
  if (ep.repeat !== undefined && typeof ep.repeat !== 'boolean') problems.push(`${at}.repeat: must be boolean`);
  const locatorModes = [
    ep.place !== undefined,
    ep.places !== undefined,
    ep.occurrence !== undefined,
    ep.datum !== undefined || ep.at !== undefined,
  ].filter(Boolean).length;
  if (locatorModes === 0) {
    problems.push(`${at}: must specify place, places, datum, at, or occurrence`);
  } else if (locatorModes > 1 && !(ep.place !== undefined && ep.places !== undefined && locatorModes === 2)) {
    problems.push(`${at}: specify only one of place, places, occurrence, or at/datum`);
  }
  return project;
}

export function validatePairMatrixDocument(doc: unknown, options: { fileName?: string } = {}): string[] {
  if (!isRec(doc)) return ['pair matrix must be an object'];
  const problems: string[] = [];
  unknownKeys(doc, TOP_FIELDS, 'pair matrix', problems);
  if (doc.format !== PAIR_MATRIX_FORMAT) problems.push(`format must be ${PAIR_MATRIX_FORMAT}`);
  if (doc.note !== undefined && typeof doc.note !== 'string') problems.push('note must be a string');

  let pairProjects: [string, string] | null = null;
  if (!Array.isArray(doc.projects) || doc.projects.length !== 2 || !doc.projects.every(p => typeof p === 'string' && PAIR_PROJECT_RE.test(p))) {
    problems.push('projects must list two valid project ids');
  } else {
    const [a, b] = doc.projects as [string, string];
    if (a === b) problems.push('projects must be two distinct project ids');
    else if (!(a < b)) problems.push(`projects must be sorted alphabetically: expected ["${b}", "${a}"]`);
    else pairProjects = [a, b];
  }
  if (options.fileName !== undefined && pairProjects) {
    const expected = pairFileName(pairProjects[0], pairProjects[1]);
    if (options.fileName !== expected) problems.push(`filename ${options.fileName} disagrees with projects (expected ${expected})`);
  }
  if (!pairProjects) return problems;
  const pairSet = new Set<string>(pairProjects);

  if (doc.rules !== undefined) {
    if (!Array.isArray(doc.rules)) problems.push('rules must be an array');
    else doc.rules.forEach((rule, index) => {
      const at = `rules[${index}]`;
      if (!isRec(rule)) {
        problems.push(`${at}: must be an object`);
        return;
      }
      unknownKeys(rule, RULE_FIELDS, at, problems);
      if (rule.id !== undefined && !nonEmpty(rule.id)) problems.push(`${at}.id: must be a non-empty string`);
      checkWhen(rule.when, `${at}.when`, pairSet, problems);
      checkCells(rule.cells, `${at}.cells`, pairSet, problems);
      if (rule.target !== undefined) checkTarget(rule.target, `${at}.target`, pairSet, TARGET_FIELDS, problems);
      if (rule.replaces !== undefined) {
        if (typeof rule.replaces !== 'boolean') problems.push(`${at}.replaces: must be boolean`);
        else if (rule.replaces && rule.target === undefined) problems.push(`${at}.replaces: requires a target`);
      }
      if (rule.reason !== undefined && !nonEmpty(rule.reason)) problems.push(`${at}.reason: must be a non-empty string`);
    });
  }

  if (doc.follow !== undefined) {
    if (!Array.isArray(doc.follow)) problems.push('follow must be an array');
    else {
      const seenTargets = new Set<string>();
      doc.follow.forEach((entry, index) => {
        const at = `follow[${index}]`;
        if (!isRec(entry)) {
          problems.push(`${at}: must be an object`);
          return;
        }
        unknownKeys(entry, FOLLOW_FIELDS, at, problems);
        const targetRef = typeof entry.target === 'string' ? splitQualifiedRef(entry.target) : null;
        const fromRef = typeof entry.from === 'string' ? splitQualifiedRef(entry.from) : null;
        if (!targetRef || !pairSet.has(targetRef[0])) problems.push(`${at}.target: must be <project>.<axis> for one of the pair projects`);
        if (!fromRef || !pairSet.has(fromRef[0])) problems.push(`${at}.from: must be <project>.<axis> for one of the pair projects`);
        if (targetRef && fromRef && targetRef[0] === fromRef[0]) problems.push(`${at}: target and from must belong to the two distinct pair projects`);
        if (typeof entry.target === 'string') {
          if (seenTargets.has(entry.target)) problems.push(`${at}.target: repeats ${entry.target}`);
          seenTargets.add(entry.target);
        }
        if (entry.exhaustive !== undefined && typeof entry.exhaustive !== 'boolean') problems.push(`${at}.exhaustive: must be boolean`);
        if (entry.label !== undefined && !nonEmpty(entry.label)) problems.push(`${at}.label: must be a non-empty string`);
      });
    }
  }

  if (doc.sizes !== undefined) {
    if (!Array.isArray(doc.sizes)) problems.push('sizes must be an array');
    else doc.sizes.forEach((entry, index) => {
      const at = `sizes[${index}]`;
      if (!isRec(entry)) {
        problems.push(`${at}: must be an object`);
        return;
      }
      unknownKeys(entry, SIZE_FIELDS, at, problems);
      const hasDim = entry.dim !== undefined;
      const hasEqual = entry.equal !== undefined;
      if (hasDim === hasEqual) problems.push(`${at}: must set exactly one of dim or equal`);
      if (hasDim) {
        if (!nonEmpty(entry.dim)) problems.push(`${at}.dim: must be a non-empty dimension id`);
        else if (entry.dim.includes('.')) {
          const ref = splitQualifiedRef(entry.dim);
          if (!ref || !pairSet.has(ref[0])) problems.push(`${at}.dim: qualified dimension must belong to one of the pair projects`);
        }
      }
      if (hasEqual) {
        if (!Array.isArray(entry.equal) || entry.equal.length !== 2 || !entry.equal.every(nonEmpty)) {
          problems.push(`${at}.equal: must be a pair of <project>.<dim> references`);
        } else {
          const refA = splitQualifiedRef(entry.equal[0] as string);
          const refB = splitQualifiedRef(entry.equal[1] as string);
          if (!refA || !refB || !pairSet.has(refA[0]) || !pairSet.has(refB[0]) || refA[0] === refB[0]) {
            problems.push(`${at}.equal: must link one dimension on each pair project`);
          }
        }
      }
      checkWhen(entry.when, `${at}.when`, pairSet, problems);
      if (entry.min !== undefined && !finiteNum(entry.min)) problems.push(`${at}.min: must be a finite number`);
      if (entry.max !== undefined && !finiteNum(entry.max)) problems.push(`${at}.max: must be a finite number`);
      if (finiteNum(entry.min) && finiteNum(entry.max) && entry.min > entry.max) problems.push(`${at}.min: must not exceed max`);
      if (entry.step !== undefined && (!finiteNum(entry.step) || entry.step <= 0)) problems.push(`${at}.step: must be a positive finite number`);
      if (entry.snap !== undefined && typeof entry.snap !== 'boolean') problems.push(`${at}.snap: must be boolean`);
      if (entry.reason !== undefined && !nonEmpty(entry.reason)) problems.push(`${at}.reason: must be a non-empty string`);
    });
  }

  if (doc.align !== undefined) {
    if (!Array.isArray(doc.align)) problems.push('align must be an array');
    else doc.align.forEach((entry, index) => {
      const at = `align[${index}]`;
      if (!isRec(entry)) {
        problems.push(`${at}: must be an object`);
        return;
      }
      unknownKeys(entry, ALIGN_FIELDS, at, problems);
      checkWhen(entry.when, `${at}.when`, pairSet, problems);
      const projA = checkEndpoint(entry.a, `${at}.a`, pairSet, problems);
      const projB = checkEndpoint(entry.b, `${at}.b`, pairSet, problems);
      if (projA && projB && projA === projB) problems.push(`${at}: a and b must name the two distinct pair projects`);
      if (isRec(entry.a) && isRec(entry.b)) {
        const repA = entry.a.repeat === true;
        const repB = entry.b.repeat === true;
        if (repA && repB) problems.push(`${at}: repeat may be true on at most one side`);
        const multiA = Array.isArray(entry.a.places) && entry.a.places.length > 1;
        const multiB = Array.isArray(entry.b.places) && entry.b.places.length > 1;
        if (multiA && !repB) problems.push(`${at}.a.places: multiple places require repeat: true on b`);
        if (multiB && !repA) problems.push(`${at}.b.places: multiple places require repeat: true on a`);
      }
      if (entry.span !== undefined) {
        if (!isRec(entry.span)) problems.push(`${at}.span: must be an object`);
        else {
          unknownKeys(entry.span, SPAN_FIELDS, `${at}.span`, problems);
          if (entry.span.axis !== 'x' && entry.span.axis !== 'y' && entry.span.axis !== 'z') problems.push(`${at}.span.axis: must be x, y, or z`);
          if (!finiteNum(entry.span.minLengthMm) || entry.span.minLengthMm <= 0) problems.push(`${at}.span.minLengthMm: must be a positive finite number`);
        }
      }
      if (entry.toleranceMm !== undefined && (!finiteNum(entry.toleranceMm) || entry.toleranceMm < 0)) {
        problems.push(`${at}.toleranceMm: must be a non-negative finite number`);
      }
    });
  }

  if (doc.extra !== undefined) {
    if (!Array.isArray(doc.extra)) problems.push('extra must be an array');
    else {
      const seenExtra = new Set<string>();
      doc.extra.forEach((entry, index) => {
        const at = `extra[${index}]`;
        if (!isRec(entry)) {
          problems.push(`${at}: must be an object`);
          return;
        }
        unknownKeys(entry, EXTRA_FIELDS, at, problems);
        if (!nonEmpty(entry.id)) problems.push(`${at}.id: must be a non-empty string`);
        else if (seenExtra.has(entry.id)) problems.push(`${at}.id: repeats ${entry.id}`);
        else seenExtra.add(entry.id);
        if (!nonEmpty(entry.name)) problems.push(`${at}.name: must be a non-empty string`);
        const hasCat = entry.catalogueId !== undefined;
        const hasAsset = entry.asset !== undefined;
        if (hasCat === hasAsset) problems.push(`${at}: must set exactly one of catalogueId or asset`);
        if (hasCat && !nonEmpty(entry.catalogueId)) problems.push(`${at}.catalogueId: must be a non-empty string`);
        if (hasAsset) {
          if (!nonEmpty(entry.asset) || !entry.asset.startsWith('parts/') || entry.asset.includes('..') || entry.asset.includes('\\')) {
            problems.push(`${at}.asset: must be a relative path under parts/`);
          }
        }
        if (entry.quantity !== undefined && (!Number.isSafeInteger(entry.quantity) || (entry.quantity as number) <= 0)) {
          problems.push(`${at}.quantity: must be a positive integer`);
        }
        checkWhen(entry.when, `${at}.when`, pairSet, problems);
        if (entry.cells !== undefined) checkCells(entry.cells, `${at}.cells`, pairSet, problems);
        if (entry.reason !== undefined && !nonEmpty(entry.reason)) problems.push(`${at}.reason: must be a non-empty string`);
      });
    }
  }

  if (doc.assembleContext !== undefined) {
    if (!Array.isArray(doc.assembleContext)) problems.push('assembleContext must be an array');
    else {
      const seenViewers = new Set<string>();
      doc.assembleContext.forEach((entry, index) => {
        const at = `assembleContext[${index}]`;
        if (!isRec(entry)) {
          problems.push(`${at}: must be an object`);
          return;
        }
        unknownKeys(entry, CONTEXT_FIELDS, at, problems);
        const viewerOk = nonEmpty(entry.viewer) && pairSet.has(entry.viewer);
        const partnerOk = nonEmpty(entry.partner) && pairSet.has(entry.partner);
        if (!viewerOk) problems.push(`${at}.viewer: must name one of the pair projects`);
        if (!partnerOk) problems.push(`${at}.partner: must name one of the pair projects`);
        if (viewerOk && partnerOk && entry.viewer === entry.partner) problems.push(`${at}: viewer and partner must be distinct pair projects`);
        if (viewerOk) {
          const viewer = entry.viewer as string;
          if (seenViewers.has(viewer)) problems.push(`${at}.viewer: repeats ${viewer}`);
          seenViewers.add(viewer);
        }
        if (entry.defaultWhenAlone !== undefined && typeof entry.defaultWhenAlone !== 'boolean') {
          problems.push(`${at}.defaultWhenAlone: must be boolean`);
        }
        if (entry.reusedSubassemblies !== undefined) {
          if (!Array.isArray(entry.reusedSubassemblies)) problems.push(`${at}.reusedSubassemblies: must be an array`);
          else {
            const seenReused = new Set<string>();
            entry.reusedSubassemblies.forEach((item, rIndex) => {
              const rAt = `${at}.reusedSubassemblies[${rIndex}]`;
              if (!isRec(item)) {
                problems.push(`${rAt}: must be an object`);
                return;
              }
              if (!nonEmpty(item.id)) problems.push(`${rAt}.id: must be a non-empty string`);
              else if (seenReused.has(item.id)) problems.push(`${rAt}.id: repeats ${item.id}`);
              else seenReused.add(item.id);
              checkTarget(item, rAt, pairSet, REUSED_FIELDS, problems);
            });
          }
        }
      });
    }
  }

  return problems;
}

function toSet(items: ReadonlySet<string> | readonly string[] | undefined): ReadonlySet<string> | null {
  if (!items) return null;
  return items instanceof Set ? items : new Set(items);
}

function markAllows(marks: Readonly<Record<string, PairCellMark>> | undefined, code: string): boolean {
  if (!marks) return true;
  if (Object.prototype.hasOwnProperty.call(marks, code) && marks[code] === 'out') return false;
  const needs = Object.keys(marks).filter(k => marks[k] === 'need');
  return !needs.length || needs.includes(code);
}

interface DimIntGrid {
  low: number;
  high: number;
  first: bigint;
  stride: bigint;
  last: bigint;
  hasBounds: boolean;
}

const FOLLOW_UNLISTED_SENTINEL = '\u0000*';

function gcdBig(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function extGcdBig(a: bigint, b: bigint): [bigint, bigint, bigint] {
  if (b === 0n) return [a < 0n ? -a : a, a < 0n ? -1n : 1n, 0n];
  const [g, x1, y1] = extGcdBig(b, a % b);
  return [g, y1, x1 - (a / b) * y1];
}

function toExactFrac(value: number): { num: bigint; den: bigint } | null {
  if (!Number.isFinite(value)) return null;
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value).trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1n : 1n;
  const fracPart = m[3] ?? '';
  const exp = Number(m[4] ?? 0) - fracPart.length;
  let num = sign * BigInt((m[2] as string) + fracPart);
  let den = 1n;
  if (exp >= 0) num *= 10n ** BigInt(exp);
  else den = 10n ** BigInt(-exp);
  const g = gcdBig(num, den);
  return { num: num / g, den: den / g };
}

function ceilDivBig(a: bigint, b: bigint): bigint {
  return a >= 0n ? (a + b - 1n) / b : a / b;
}

function floorDivBig(a: bigint, b: bigint): bigint {
  return a >= 0n ? a / b : -((-a + b - 1n) / b);
}

function solveDimIntGrid(
  lowFloat: number,
  highFloat: number,
  snaps: readonly { origin: number; step: number }[],
  hasBounds: boolean,
): DimIntGrid | null {
  if (!Number.isFinite(lowFloat) || !Number.isFinite(highFloat) || lowFloat > highFloat) return null;
  const lowInt = Math.ceil(lowFloat);
  const highInt = Math.floor(highFloat);
  if (lowInt > highInt) return null;
  let curFirst = BigInt(lowInt);
  let curStride = 1n;
  for (const snap of snaps) {
    const oFrac = toExactFrac(snap.origin);
    const sFrac = toExactFrac(snap.step);
    if (!oFrac || !sFrac || sFrac.num <= 0n) return null;
    const commonDen = (oFrac.den / gcdBig(oFrac.den, sFrac.den)) * sFrac.den;
    const oScaled = oFrac.num * (commonDen / oFrac.den);
    const sScaled = sFrac.num * (commonDen / sFrac.den);
    const aCoeff = curStride * commonDen;
    const rhs = oScaled - curFirst * commonDen;
    const [g, x0] = extGcdBig(aCoeff, sScaled);
    if (rhs % g !== 0n) return null;
    const mod = sScaled / g;
    const stepMul = (((x0 * (rhs / g)) % mod) + mod) % mod;
    const nextFirst = curFirst + curStride * stepMul;
    const nextStride = curStride * mod;
    const minFromOrigin = ceilDivBig(oScaled - nextFirst * commonDen, nextStride * commonDen);
    const minFromLow = ceilDivBig(BigInt(lowInt) - nextFirst, nextStride);
    const kMin = minFromOrigin > minFromLow ? minFromOrigin : minFromLow;
    curFirst = nextFirst + (kMin > 0n ? kMin * nextStride : 0n);
    curStride = nextStride;
  }
  const lastInt = BigInt(highInt);
  if (curFirst > lastInt) return null;
  const steps = floorDivBig(lastInt - curFirst, curStride);
  return {
    low: lowInt,
    high: highInt,
    first: curFirst,
    stride: curStride,
    last: curFirst + steps * curStride,
    hasBounds,
  };
}

export function validatePairMatrixAgainstProjects(
  doc: PairMatrixDocument,
  projects: Readonly<Record<string, PairProjectMetadata>>,
): string[] {
  const problems = validatePairMatrixDocument(doc);
  if (problems.length) return problems;

  const metaByProject = new Map<string, PairProjectMetadata>();
  for (const id of doc.projects) {
    const meta = Object.prototype.hasOwnProperty.call(projects, id) ? projects[id] : undefined;
    if (!meta) problems.push(`project ${id} is missing from project metadata`);
    else metaByProject.set(id, meta);
  }
  if (problems.length) return problems;

  const axesByProject = new Map<string, Map<string, Set<string>>>();
  const sizeDimsByProject = new Map<string, Map<string, readonly string[]>>();
  const dimsByProject = new Map<string, Set<string>>();
  const dimMetaByKey = new Map<string, PairProjectDimensionMetadata>();
  const rowsByProject = new Map<string, Map<string, string[]>>();
  const placesByProject = new Map<string, Map<string, { id: string; occurrence?: string }[]>>();
  const occsByProject = new Map<string, ReadonlySet<string> | null>();
  const datumsByProject = new Map<string, ReadonlySet<string> | null>();

  for (const [id, meta] of metaByProject) {
    const axes = new Map<string, Set<string>>();
    const sizeDims = new Map<string, readonly string[]>();
    for (const axis of meta.axes ?? []) {
      axes.set(axis.id, new Set(axis.values.map(v => v.code)));
      if (axis.fromDimensions?.length) sizeDims.set(axis.id, axis.fromDimensions);
    }
    axesByProject.set(id, axes);
    sizeDimsByProject.set(id, sizeDims);
    dimsByProject.set(id, new Set((meta.dimensions ?? []).map(d => d.id)));
    for (const dim of meta.dimensions ?? []) dimMetaByKey.set(`${id}.${dim.id}`, dim);
    const rows = new Map<string, string[]>();
    for (const row of meta.rows ?? []) {
      if (row.kind === 'option' || !row.id) continue;
      const rowId = String(row.id);
      const list = rows.get(rowId) ?? [];
      for (const occ of row.occurrences ?? []) list.push(occ);
      rows.set(rowId, list);
    }
    rowsByProject.set(id, rows);
    const places = new Map<string, { id: string; occurrence?: string }[]>();
    const addPlace = (entry: { id: string; occurrence?: string }): void => {
      const list = places.get(entry.id) ?? [];
      list.push(entry);
      places.set(entry.id, list);
    };
    for (const p of meta.places ?? []) addPlace(p);
    for (const s of meta.seats ?? []) addPlace({ id: s.id });
    placesByProject.set(id, places);
    occsByProject.set(id, toSet(meta.occurrences));
    datumsByProject.set(id, toSet(meta.datums));
  }

  const checkColumnCodes = (col: string, codes: Iterable<string>, at: string): void => {
    if (col === 'pair') return;
    const ref = splitQualifiedRef(col);
    if (!ref) return;
    const [project, axis] = ref;
    const validCodes = axesByProject.get(project)?.get(axis);
    if (!validCodes) {
      problems.push(`${at}: ${project} does not declare axis ${axis}`);
      return;
    }
    const fromDims = sizeDimsByProject.get(project)?.get(axis);
    for (const code of codes) {
      if (!validCodes.has(code)) problems.push(`${at}: ${project}.${axis} does not offer value ${code}`);
      else if (fromDims && !isCanonicalSizeCode(fromDims, code)) {
        problems.push(`${at}: ${project}.${axis} value ${code} is not a reachable canonical size code`);
      }
    }
  };

  const checkTargetMeta = (target: Pick<PairPartTarget, 'project' | 'row' | 'group' | 'occurrences'>, at: string): void => {
    const meta = metaByProject.get(target.project);
    if (!meta) return;
    if (target.row !== undefined) {
      const rowOccs = rowsByProject.get(target.project)?.get(target.row);
      if (!rowOccs) {
        problems.push(`${at}: ${target.project} has no part row ${target.row}`);
      } else {
        const occs = occsByProject.get(target.project);
        if (occs) {
          for (const occ of rowOccs) {
            if (!occs.has(occ)) problems.push(`${at}: part row ${target.row} in ${target.project} references unknown occurrence ${occ}`);
          }
        }
      }
    }
    if (target.group !== undefined) {
      if (!Object.prototype.hasOwnProperty.call(meta.partGroups ?? {}, target.group)) {
        problems.push(`${at}: ${target.project} has no partGroup ${target.group}`);
      } else {
        const occs = occsByProject.get(target.project);
        if (occs) {
          for (const occ of meta.partGroups?.[target.group] ?? []) {
            if (!occs.has(occ)) problems.push(`${at}: partGroup ${target.group} in ${target.project} references unknown occurrence ${occ}`);
          }
        }
      }
    }
    if (target.occurrences !== undefined) {
      const occs = occsByProject.get(target.project);
      if (occs) {
        for (const occ of target.occurrences) {
          if (!occs.has(occ)) problems.push(`${at}: ${target.project} has no occurrence ${occ}`);
        }
      }
    }
  };

  (doc.rules ?? []).forEach((rule, index) => {
    const at = `rules[${index}]`;
    for (const [col, codes] of Object.entries(rule.when ?? {})) checkColumnCodes(col, codes, `${at}.when.${col}`);
    for (const [col, marks] of Object.entries(rule.cells)) checkColumnCodes(col, Object.keys(marks), `${at}.cells.${col}`);
    if (rule.target) checkTargetMeta(rule.target, `${at}.target`);
  });

  (doc.sizes ?? []).forEach((entry, index) => {
    const at = `sizes[${index}]`;
    for (const [col, codes] of Object.entries(entry.when ?? {})) checkColumnCodes(col, codes, `${at}.when.${col}`);
    if (entry.equal) {
      for (const refText of entry.equal) {
        const ref = splitQualifiedRef(refText);
        if (ref && !dimsByProject.get(ref[0])?.has(ref[1])) problems.push(`${at}: ${ref[0]} does not declare dimension ${ref[1]}`);
      }
    } else if (entry.dim) {
      const ref = splitQualifiedRef(entry.dim);
      if (ref) {
        if (!dimsByProject.get(ref[0])?.has(ref[1])) problems.push(`${at}: ${ref[0]} does not declare dimension ${ref[1]}`);
      } else if (!doc.projects.some(id => dimsByProject.get(id)?.has(entry.dim as string))) {
        problems.push(`${at}: neither project declares dimension ${entry.dim}`);
      }
    }
  });

  const checkEndpointMeta = (ep: PairAlignEndpoint, at: string): void => {
    const places = placesByProject.get(ep.project);
    const occs = occsByProject.get(ep.project);
    const checkPlaceId = (id: string): void => {
      const entries = places?.get(id);
      if (!entries) {
        problems.push(`${at}: ${ep.project} has no place ${id}`);
        return;
      }
      if (occs) {
        for (const entry of entries) {
          if (entry.occurrence !== undefined && !occs.has(entry.occurrence)) {
            problems.push(`${at}: place ${id} in ${ep.project} references unknown occurrence ${entry.occurrence}`);
          }
        }
      }
    };
    if (ep.place !== undefined) checkPlaceId(ep.place);
    for (const id of ep.places ?? []) checkPlaceId(id);
    if (ep.occurrence !== undefined && occs && !occs.has(ep.occurrence)) problems.push(`${at}: ${ep.project} has no occurrence ${ep.occurrence}`);
    const datums = datumsByProject.get(ep.project);
    if (ep.datum && datums) {
      for (const name of Object.values(ep.datum)) {
        if (typeof name === 'string' && !datums.has(name)) problems.push(`${at}: ${ep.project} has no datum ${name}`);
      }
    }
  };

  (doc.align ?? []).forEach((entry, index) => {
    const at = `align[${index}]`;
    for (const [col, codes] of Object.entries(entry.when ?? {})) checkColumnCodes(col, codes, `${at}.when.${col}`);
    checkEndpointMeta(entry.a, `${at}.a`);
    checkEndpointMeta(entry.b, `${at}.b`);
  });

  (doc.extra ?? []).forEach((entry, index) => {
    const at = `extra[${index}]`;
    for (const [col, codes] of Object.entries(entry.when ?? {})) checkColumnCodes(col, codes, `${at}.when.${col}`);
    for (const [col, marks] of Object.entries(entry.cells ?? {})) checkColumnCodes(col, Object.keys(marks), `${at}.cells.${col}`);
  });

  (doc.assembleContext ?? []).forEach((entry, index) => {
    const at = `assembleContext[${index}]`;
    (entry.reusedSubassemblies ?? []).forEach((item, rIndex) => {
      checkTargetMeta(item, `${at}.reusedSubassemblies[${rIndex}]`);
    });
  });

  const whenMatchesFlatMap = (
    when: Readonly<Record<string, readonly string[]>> | undefined,
    flat: Readonly<Record<string, string>>,
    projectPrefix?: string,
  ): boolean => {
    if (!when) return true;
    for (const [k, vals] of Object.entries(when)) {
      const col = projectPrefix ? `${projectPrefix}.${k}` : k;
      if (!vals.includes(flat[col] ?? '')) return false;
    }
    return true;
  };
  const buildDimGridForFlat = (
    flat: Readonly<Record<string, string>> | null,
    extraPins?: ReadonlyMap<string, number>,
  ): ((project: string, dimId: string) => DimIntGrid | null | undefined) => {
    const equalAdj = new Map<string, Set<string>>();
    for (const rule of doc.sizes ?? []) {
      if (!rule.equal) continue;
      if (rule.when && (!flat || !whenMatchesFlatMap(rule.when, flat))) continue;
      const [aKey, bKey] = rule.equal;
      const setA = equalAdj.get(aKey) ?? new Set<string>();
      setA.add(bKey);
      equalAdj.set(aKey, setA);
      const setB = equalAdj.get(bKey) ?? new Set<string>();
      setB.add(aKey);
      equalAdj.set(bKey, setB);
    }
    const pinnedDims = new Map<string, number[]>();
    const addPin = (key: string, val: number): void => {
      const list = pinnedDims.get(key) ?? [];
      list.push(val);
      pinnedDims.set(key, list);
    };
    if (extraPins) {
      for (const [k, v] of extraPins) addPin(k, v);
    }
    if (flat) {
      for (const [proj, axisMap] of sizeDimsByProject) {
        for (const [axisId, dims] of axisMap) {
          const val = flat[`${proj}.${axisId}`];
          if (!val || val === FOLLOW_UNLISTED_SENTINEL || !isCanonicalSizeCode(dims, val)) continue;
          const parts = val.split('X');
          for (let i = 0; i < dims.length; i++) addPin(`${proj}.${dims[i] as string}`, Number(parts[i]));
        }
      }
    }
    const cache = new Map<string, DimIntGrid | null | undefined>();
    return (project: string, dimId: string): DimIntGrid | null | undefined => {
      const rootKey = `${project}.${dimId}`;
      if (cache.has(rootKey)) return cache.get(rootKey);
      const groupKeys = new Set<string>([rootKey]);
      const queue = [rootKey];
      while (queue.length) {
        const cur = queue.shift() as string;
        for (const next of equalAdj.get(cur) ?? []) {
          if (!groupKeys.has(next)) {
            groupKeys.add(next);
            queue.push(next);
          }
        }
      }
      let low = -Infinity;
      let high = Infinity;
      let hasBounds = false;
      let anyRange = false;
      const snaps: { origin: number; step: number }[] = [];
      for (const key of groupKeys) {
        const dm = dimMetaByKey.get(key);
        const ref = splitQualifiedRef(key);
        if (dm && finiteNum(dm.min) && finiteNum(dm.max)) {
          anyRange = true;
          let dMin = dm.min;
          let dMax = dm.max;
          let dStep = finiteNum(dm.step) && dm.step > 0 ? dm.step : 0;
          let dSnap = Boolean(dm.snap);
          if (flat && dm.bounds?.length && ref) {
            for (const b of dm.bounds) {
              if (!whenMatchesFlatMap(b.when, flat, ref[0])) continue;
              if (finiteNum(b.min)) dMin = Math.max(dMin, b.min);
              if (finiteNum(b.max)) dMax = Math.min(dMax, b.max);
              if (finiteNum(b.step) && b.step > 0) dStep = Math.max(dStep, b.step);
              if (b.snap) dSnap = true;
            }
          } else if (dm.bounds?.some(b => b.min !== undefined)) {
            hasBounds = true;
          }
          low = Math.max(low, dMin);
          high = Math.min(high, dMax);
          if (dSnap && dStep > 0) snaps.push({ origin: dMin, step: dStep });
        }
      }
      for (const rule of doc.sizes ?? []) {
        if (!rule.dim) continue;
        if (rule.when && (!flat || !whenMatchesFlatMap(rule.when, flat))) continue;
        const matchedKeys: string[] = [];
        if (rule.dim.includes('.')) {
          if (groupKeys.has(rule.dim)) matchedKeys.push(rule.dim);
        } else {
          for (const key of groupKeys) {
            const ref = splitQualifiedRef(key);
            if (ref && ref[1] === rule.dim) matchedKeys.push(key);
          }
        }
        if (!matchedKeys.length) continue;
        if (finiteNum(rule.min)) low = Math.max(low, rule.min);
        if (finiteNum(rule.max)) high = Math.min(high, rule.max);
        if (rule.snap && finiteNum(rule.step) && rule.step > 0) {
          if (finiteNum(rule.min)) {
            snaps.push({ origin: rule.min, step: rule.step });
          } else {
            for (const key of matchedKeys) {
              const dm = dimMetaByKey.get(key);
              snaps.push({ origin: dm && finiteNum(dm.min) ? dm.min : 0, step: rule.step });
            }
          }
        }
      }
      for (const key of groupKeys) {
        for (const pin of pinnedDims.get(key) ?? []) {
          anyRange = true;
          low = Math.max(low, pin);
          high = Math.min(high, pin);
        }
      }
      const res = anyRange ? solveDimIntGrid(low, high, snaps, hasBounds) : undefined;
      for (const key of groupKeys) cache.set(key, res);
      return res;
    };
  };
  const baseDimGridFor = buildDimGridForFlat(null);
  const isListedDerivedReachable = (
    project: string,
    fromDims: readonly string[],
    code: string,
    gridFor: (project: string, dimId: string) => DimIntGrid | null | undefined = baseDimGridFor,
  ): boolean => {
    const parts = code.split('X');
    for (let i = 0; i < fromDims.length; i++) {
      const grid = gridFor(project, fromDims[i] as string);
      if (grid === undefined) continue;
      if (grid === null) return false;
      const num = Number(parts[i]);
      if (num < grid.low || num > grid.high) return false;
      if (!grid.hasBounds && (BigInt(num) < grid.first || BigInt(num) > grid.last || (BigInt(num) - grid.first) % grid.stride !== 0n)) {
        return false;
      }
    }
    return true;
  };
  const findUnlistedDerivedWitnesses = (
    project: string,
    fromDims: readonly string[] | undefined,
    listedCodes: ReadonlySet<string>,
    gridFor: (project: string, dimId: string) => DimIntGrid | null | undefined,
    limit: number,
  ): string[] => {
    if (!fromDims?.length || limit <= 0) return [];
    const uniqueDims = [...new Set(fromDims)];
    const sampleLists: number[][] = [];
    for (const dimId of uniqueDims) {
      const grid = gridFor(project, dimId);
      if (grid === undefined || grid === null) return [];
      const samples: number[] = [];
      for (let v = grid.first; v <= grid.last && samples.length < listedCodes.size + limit; v += grid.stride) {
        samples.push(Number(v));
      }
      if (!samples.length) return [];
      sampleLists.push(samples);
    }
    const found: string[] = [];
    const chosen = new Map<string, number>();
    const searchTuple = (idx: number): void => {
      if (found.length >= limit) return;
      if (idx === uniqueDims.length) {
        const code = fromDims.map(d => String(chosen.get(d))).join('X');
        if (!listedCodes.has(code)) found.push(code);
        return;
      }
      const dimId = uniqueDims[idx] as string;
      for (const val of sampleLists[idx] as number[]) {
        chosen.set(dimId, val);
        searchTuple(idx + 1);
        if (found.length >= limit) return;
      }
    };
    searchTuple(0);
    return found;
  };

  const allEqualAdj = new Map<string, Set<string>>();
  for (const s of doc.sizes ?? []) {
    if (!s.equal) continue;
    const [aKey, bKey] = s.equal;
    const setA = allEqualAdj.get(aKey) ?? new Set<string>();
    setA.add(bKey);
    allEqualAdj.set(aKey, setA);
    const setB = allEqualAdj.get(bKey) ?? new Set<string>();
    setB.add(aKey);
    allEqualAdj.set(bKey, setB);
  }
  const equalClosureOf = (rootKey: string): Set<string> => {
    const out = new Set<string>([rootKey]);
    const q = [rootKey];
    while (q.length) {
      const cur = q.shift() as string;
      for (const next of allEqualAdj.get(cur) ?? []) {
        if (!out.has(next)) {
          out.add(next);
          q.push(next);
        }
      }
    }
    return out;
  };
  const listedValuesByDimKey = new Map<string, Set<number>>();
  for (const [proj, axisMap] of sizeDimsByProject) {
    for (const [axisId, dims] of axisMap) {
      for (const code of axesByProject.get(proj)?.get(axisId) ?? []) {
        if (!isCanonicalSizeCode(dims, code)) continue;
        const parts = code.split('X');
        for (let i = 0; i < dims.length; i++) {
          const dKey = `${proj}.${dims[i] as string}`;
          const set = listedValuesByDimKey.get(dKey) ?? new Set<number>();
          set.add(Number(parts[i]));
          listedValuesByDimKey.set(dKey, set);
        }
      }
    }
  }
  const collectUnlistedFromWitnesses = (
    project: string,
    fromDims: readonly string[] | undefined,
    listedCodes: ReadonlySet<string>,
  ): { cases: { code: string; pins: Map<string, number> }[]; incomplete: boolean } => {
    if (!fromDims?.length) return { cases: [], incomplete: false };
    const uniqueDims = [...new Set(fromDims)];
    const grids: DimIntGrid[] = [];
    for (const dimId of uniqueDims) {
      const grid = baseDimGridFor(project, dimId);
      if (grid === undefined || grid === null) return { cases: [], incomplete: false };
      grids.push(grid);
    }
    const dimCounts = grids.map(g => (g.last - g.first) / g.stride + 1n);
    let totalCombos = 1n;
    for (const c of dimCounts) {
      totalCombos *= c;
      if (totalCombos > 64n) break;
    }
    let incomplete = false;
    const candidatesByDim: number[][] = [];
    if (totalCombos <= 64n) {
      for (const g of grids) {
        const vals: number[] = [];
        for (let v = g.first; v <= g.last; v += g.stride) vals.push(Number(v));
        candidatesByDim.push(vals);
      }
    } else {
      for (let i = 0; i < uniqueDims.length; i++) {
        const dimId = uniqueDims[i] as string;
        const g = grids[i] as DimIntGrid;
        const crit = new Set<bigint>([g.first, g.last]);
        const addGridPoint = (v: bigint): void => {
          if (v < g.first || v > g.last) return;
          if ((v - g.first) % g.stride === 0n) crit.add(v);
        };
        const addBoundaryFloat = (raw: number): void => {
          if (!Number.isFinite(raw)) return;
          const loInt = BigInt(Math.floor(raw));
          const hiInt = BigInt(Math.ceil(raw));
          if (loInt >= g.first) {
            const kLo = floorDivBig(loInt - g.first, g.stride);
            addGridPoint(g.first + kLo * g.stride);
          }
          if (hiInt <= g.last) {
            const kHi = ceilDivBig(hiInt - g.first, g.stride);
            addGridPoint(g.first + kHi * g.stride);
          }
        };
        let period = 1n;
        const recordSnapStep = (step: number): void => {
          if (!Number.isSafeInteger(step) || step <= 0) {
            incomplete = true;
            return;
          }
          const sBig = BigInt(step);
          const relStride = sBig / gcdBig(sBig, g.stride);
          period = (period / gcdBig(period, relStride)) * relStride;
          if (period > 32n) {
            period = 32n;
            incomplete = true;
          }
        };
        const closure = equalClosureOf(`${project}.${dimId}`);
        for (const eqKey of closure) {
          for (const lv of listedValuesByDimKey.get(eqKey) ?? []) {
            if (Number.isSafeInteger(lv)) addGridPoint(BigInt(lv));
          }
          const dm = dimMetaByKey.get(eqKey);
          if (dm) {
            if (finiteNum(dm.min)) addBoundaryFloat(dm.min);
            if (finiteNum(dm.max)) addBoundaryFloat(dm.max);
            for (const b of dm.bounds ?? []) {
              if (finiteNum(b.min)) addBoundaryFloat(b.min);
              if (finiteNum(b.max)) addBoundaryFloat(b.max);
              if (b.snap && finiteNum(b.step) && b.step > 0) recordSnapStep(b.step);
            }
          }
          const ref = splitQualifiedRef(eqKey);
          const eqDim = ref ? ref[1] : '';
          for (const s of doc.sizes ?? []) {
            if (!s.dim) continue;
            if (s.dim !== eqKey && s.dim !== eqDim) continue;
            if (finiteNum(s.min)) addBoundaryFloat(s.min);
            if (finiteNum(s.max)) addBoundaryFloat(s.max);
            if (s.snap && finiteNum(s.step) && s.step > 0) recordSnapStep(s.step);
          }
        }
        const sortedCrit = [...crit].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const reps = new Set<number>();
        for (let cIdx = 0; cIdx < sortedCrit.length; cIdx++) {
          const cur = sortedCrit[cIdx] as bigint;
          reps.add(Number(cur));
          if (cIdx + 1 < sortedCrit.length) {
            const next = sortedCrit[cIdx + 1] as bigint;
            let added = 0n;
            for (let v = cur + g.stride; v < next && added < period; v += g.stride) {
              reps.add(Number(v));
              added++;
            }
          }
        }
        candidatesByDim.push([...reps].sort((a, b) => a - b));
      }
    }
    const MAX_UNLISTED_CASES = 1_024;
    const cases: { code: string; pins: Map<string, number> }[] = [];
    const seen = new Set<string>();
    const chosen = new Map<string, number>();
    const collect = (idx: number): void => {
      if (idx === uniqueDims.length) {
        const code = fromDims.map(d => String(chosen.get(d))).join('X');
        if (listedCodes.has(code) || seen.has(code)) return;
        if (cases.length >= MAX_UNLISTED_CASES) {
          incomplete = true;
          return;
        }
        seen.add(code);
        const pins = new Map<string, number>();
        for (const [d, v] of chosen) pins.set(`${project}.${d}`, v);
        cases.push({ code, pins });
        return;
      }
      const dimId = uniqueDims[idx] as string;
      for (const val of candidatesByDim[idx] as number[]) {
        chosen.set(dimId, val);
        collect(idx + 1);
        if (incomplete && cases.length >= MAX_UNLISTED_CASES) return;
      }
    };
    collect(0);
    return { cases, incomplete };
  };
  const isVacuousSizeRule = (rule: PairSizeRule): boolean => {
    if (rule.equal || !rule.dim || rule.snap) return false;
    const keys: string[] = [];
    if (rule.dim.includes('.')) {
      keys.push(rule.dim);
    } else {
      for (const proj of doc.projects) {
        if (dimMetaByKey.has(`${proj}.${rule.dim}`)) keys.push(`${proj}.${rule.dim}`);
      }
    }
    if (!keys.length) return false;
    return keys.every(key => {
      const dm = dimMetaByKey.get(key);
      if (!dm || !finiteNum(dm.min) || !finiteNum(dm.max)) return false;
      const minNoOp = rule.min === undefined || rule.min <= dm.min;
      const maxNoOp = rule.max === undefined || rule.max >= dm.max;
      return minNoOp && maxNoOp;
    });
  };

  const optionRules = (doc.rules ?? []).filter(rule => !rule.target);
  (doc.follow ?? []).forEach((entry, index) => {
    const at = `follow[${index}]`;
    const fromRef = splitQualifiedRef(entry.from);
    const targetRef = splitQualifiedRef(entry.target);
    if (!fromRef || !targetRef) return;
    const rawFromCodes = axesByProject.get(fromRef[0])?.get(fromRef[1]);
    const rawTargetCodes = axesByProject.get(targetRef[0])?.get(targetRef[1]);
    if (!rawFromCodes) problems.push(`${at}: ${fromRef[0]} does not declare axis ${fromRef[1]}`);
    if (!rawTargetCodes) problems.push(`${at}: ${targetRef[0]} does not declare axis ${targetRef[1]}`);
    if (!entry.exhaustive || !rawFromCodes || !rawTargetCodes) return;
    const fromSizeDims = sizeDimsByProject.get(fromRef[0])?.get(fromRef[1]);
    const targetSizeDims = sizeDimsByProject.get(targetRef[0])?.get(targetRef[1]);
    const canonicalFrom = fromSizeDims
      ? new Set([...rawFromCodes].filter(c => isCanonicalSizeCode(fromSizeDims, c)))
      : rawFromCodes;
    const canonicalTarget = targetSizeDims
      ? new Set([...rawTargetCodes].filter(c => isCanonicalSizeCode(targetSizeDims, c)))
      : rawTargetCodes;
    const fromCodes = fromSizeDims
      ? new Set([...canonicalFrom].filter(c => isListedDerivedReachable(fromRef[0], fromSizeDims, c)))
      : canonicalFrom;
    const targetCodes = targetSizeDims
      ? new Set([...canonicalTarget].filter(c => isListedDerivedReachable(targetRef[0], targetSizeDims, c)))
      : canonicalTarget;
    const fromUnlisted = collectUnlistedFromWitnesses(
      fromRef[0],
      fromSizeDims,
      canonicalFrom,
    );
    const targetUnlistedWitnesses = findUnlistedDerivedWitnesses(targetRef[0], targetSizeDims, canonicalTarget, baseDimGridFor, 2);
    if (targetUnlistedWitnesses.length) targetCodes.add(FOLLOW_UNLISTED_SENTINEL);

    const unconditionalFromRules = optionRules.filter(r => !r.when && r.cells[entry.from]);
    const extraColSet = new Set<string>();
    for (const r of optionRules) {
      for (const col of Object.keys(r.when ?? {})) if (col !== 'pair' && col !== entry.from && col !== entry.target) extraColSet.add(col);
      for (const col of Object.keys(r.cells)) if (col !== 'pair' && col !== entry.from && col !== entry.target) extraColSet.add(col);
    }
    const hasSizeKeyedInFollow = Boolean(
      fromSizeDims
      || targetSizeDims
      || [...extraColSet].some(col => {
        const ref = splitQualifiedRef(col);
        return Boolean(ref && sizeDimsByProject.get(ref[0])?.get(ref[1]));
      }),
    );
    const activeSizeRules = (doc.sizes ?? []).filter(s => !isVacuousSizeRule(s));
    if (hasSizeKeyedInFollow) {
      for (const s of activeSizeRules) {
        for (const col of Object.keys(s.when ?? {})) if (col !== 'pair' && col !== entry.from && col !== entry.target) extraColSet.add(col);
      }
      for (const [key, dm] of dimMetaByKey) {
        const ref = splitQualifiedRef(key);
        if (!ref) continue;
        for (const b of dm.bounds ?? []) {
          for (const axisId of Object.keys(b.when ?? {})) {
            const col = `${ref[0]}.${axisId}`;
            if (col !== entry.from && col !== entry.target) extraColSet.add(col);
          }
        }
      }
    }
    const canonicalByCol = new Map<string, Set<string>>();
    if (fromSizeDims) canonicalByCol.set(entry.from, canonicalFrom);
    if (targetSizeDims) canonicalByCol.set(entry.target, canonicalTarget);
    const otherCols: { col: string; codes: string[] }[] = [];
    for (const col of [...extraColSet].sort()) {
      const ref = splitQualifiedRef(col);
      if (!ref) continue;
      const declared = axesByProject.get(ref[0])?.get(ref[1]);
      if (!declared) continue;
      const colSizeDims = sizeDimsByProject.get(ref[0])?.get(ref[1]);
      const unaryRules = optionRules.filter(r => !r.when && r.cells[col]);
      const canonicalCol = colSizeDims ? new Set([...declared].filter(c => isCanonicalSizeCode(colSizeDims, c))) : declared;
      if (colSizeDims) canonicalByCol.set(col, canonicalCol);
      const codes = [...canonicalCol].filter(code => (!colSizeDims || isListedDerivedReachable(ref[0], colSizeDims, code)) && unaryRules.every(r => markAllows(r.cells[col], code)));
      if (colSizeDims && findUnlistedDerivedWitnesses(ref[0], colSizeDims, canonicalCol, baseDimGridFor, 1).length && unaryRules.every(r => markAllows(r.cells[col], FOLLOW_UNLISTED_SENTINEL))) {
        codes.push(FOLLOW_UNLISTED_SENTINEL);
      }
      otherCols.push({ col, codes });
    }
    otherCols.sort((x, y) => x.codes.length - y.codes.length || (x.col < y.col ? -1 : x.col > y.col ? 1 : 0));

    const checkAssignment = (
      fromCode: string,
      targetCode: string,
      fromExtraPins?: ReadonlyMap<string, number>,
    ): { status: 'sat'; targetWitnesses: string[] } | { status: 'unsat' | 'exhausted' } => {
      const flat: Record<string, string> = { pair: 'both', [entry.from]: fromCode, [entry.target]: targetCode };
      const assigned = new Set<string>(['pair', entry.from, entry.target]);
      const domains = new Map<string, string[]>();
      for (const item of otherCols) domains.set(item.col, [...item.codes]);

      const ruleWhenState = (r: PairRule): 'true' | 'false' | 'unknown' => {
        if (!r.when) return 'true';
        let anyUnknown = false;
        for (const [k, vals] of Object.entries(r.when)) {
          if (!assigned.has(k)) {
            anyUnknown = true;
            continue;
          }
          if (!vals.includes(flat[k] ?? '')) return 'false';
        }
        return anyUnknown ? 'unknown' : 'true';
      };

      const activeOk = (): boolean => optionRules.every(r => {
        if (ruleWhenState(r) !== 'true') return true;
        for (const [col, marks] of Object.entries(r.cells)) {
          if (!assigned.has(col)) continue;
          if (!markAllows(marks, flat[col] ?? '')) return false;
        }
        return true;
      });

      if (!activeOk()) return { status: 'unsat' };

      let propagated = true;
      while (propagated) {
        propagated = false;
        for (const r of optionRules) {
          if (ruleWhenState(r) !== 'true') continue;
          for (const [col, marks] of Object.entries(r.cells)) {
            if (assigned.has(col)) {
              if (!markAllows(marks, flat[col] ?? '')) return { status: 'unsat' };
              continue;
            }
            const cur = domains.get(col);
            if (!cur) continue;
            const next = cur.filter(code => markAllows(marks, code));
            if (!next.length) return { status: 'unsat' };
            if (next.length < cur.length) {
              domains.set(col, next);
              propagated = true;
            }
            if (next.length === 1) {
              flat[col] = next[0] as string;
              assigned.add(col);
              propagated = true;
            }
          }
        }
      }

      const relevantCols = new Set<string>();
      for (const r of optionRules) {
        if (ruleWhenState(r) === 'false') continue;
        for (const col of Object.keys(r.when ?? {})) if (!assigned.has(col) && domains.has(col)) relevantCols.add(col);
        for (const col of Object.keys(r.cells)) if (!assigned.has(col) && domains.has(col)) relevantCols.add(col);
      }
      if (hasSizeKeyedInFollow) {
        for (const s of activeSizeRules) {
          if (s.when && !Object.entries(s.when).every(([k, vals]) => !assigned.has(k) || vals.includes(flat[k] ?? ''))) continue;
          for (const col of Object.keys(s.when ?? {})) if (!assigned.has(col) && domains.has(col)) relevantCols.add(col);
        }
        for (const [key, dm] of dimMetaByKey) {
          const ref = splitQualifiedRef(key);
          if (!ref) continue;
          for (const b of dm.bounds ?? []) {
            for (const axisId of Object.keys(b.when ?? {})) {
              const col = `${ref[0]}.${axisId}`;
              if (!assigned.has(col) && domains.has(col)) relevantCols.add(col);
            }
          }
        }
      }
      const remaining = [...relevantCols]
        .map(col => ({ col, codes: domains.get(col) ?? [] }))
        .sort((x, y) => x.codes.length - y.codes.length || (x.col < y.col ? -1 : x.col > y.col ? 1 : 0));
      if (remaining.some(item => !item.codes.length)) return { status: 'unsat' };

      let foundAny = false;
      const foundTargetWitnesses = new Set<string>();
      const checkLeafSizes = (): boolean => {
        if (!hasSizeKeyedInFollow) {
          foundAny = true;
          return true;
        }
        const gridFor = buildDimGridForFlat(flat, fromExtraPins);
        if (fromExtraPins) {
          for (const key of fromExtraPins.keys()) {
            const ref = splitQualifiedRef(key);
            if (ref && gridFor(ref[0], ref[1]) === null) return false;
          }
        }
        for (const col of assigned) {
          if (col === 'pair') continue;
          const ref = splitQualifiedRef(col);
          if (!ref) continue;
          const dims = sizeDimsByProject.get(ref[0])?.get(ref[1]);
          if (!dims) continue;
          const val = flat[col] ?? '';
          if (val !== FOLLOW_UNLISTED_SENTINEL) {
            if (!isListedDerivedReachable(ref[0], dims, val, gridFor)) return false;
          } else if (col !== entry.from && col !== entry.target) {
            const listed = canonicalByCol.get(col) ?? new Set<string>();
            if (!findUnlistedDerivedWitnesses(ref[0], dims, listed, gridFor, 1).length) return false;
          }
        }
        if (targetCode === FOLLOW_UNLISTED_SENTINEL && targetSizeDims) {
          const targetList = findUnlistedDerivedWitnesses(targetRef[0], targetSizeDims, canonicalTarget, gridFor, 2);
          if (!targetList.length) return false;
          for (const w of targetList) foundTargetWitnesses.add(w);
          foundAny = true;
          return foundTargetWitnesses.size >= 2;
        }
        foundAny = true;
        return true;
      };

      let steps = 0;
      let exhausted = false;
      const search = (idx: number): boolean => {
        if (exhausted) return false;
        if (idx === remaining.length) return checkLeafSizes();
        const item = remaining[idx] as { col: string; codes: string[] };
        for (const code of item.codes) {
          if (++steps > 65_536) {
            exhausted = true;
            return false;
          }
          flat[item.col] = code;
          assigned.add(item.col);
          if (activeOk() && search(idx + 1)) return true;
          if (exhausted) break;
        }
        delete flat[item.col];
        assigned.delete(item.col);
        return false;
      };
      search(0);
      if (exhausted && (targetCode !== FOLLOW_UNLISTED_SENTINEL ? !foundAny : foundTargetWitnesses.size < 2)) {
        return { status: 'exhausted' };
      }
      if (foundAny) {
        return {
          status: 'sat',
          targetWitnesses: [...foundTargetWitnesses],
        };
      }
      return { status: 'unsat' };
    };

    const verifySourceCase = (
      fromCode: string,
      displayFrom: string,
      allowUnreachable: boolean,
      fromExtraPins?: ReadonlyMap<string, number>,
    ): boolean => {
      const allowedTargets: string[] = [];
      let timedOut = false;
      for (const code of targetCodes) {
        const res = checkAssignment(fromCode, code, fromExtraPins);
        if (res.status === 'sat') {
          if (code === FOLLOW_UNLISTED_SENTINEL) {
            for (const w of res.targetWitnesses) allowedTargets.push(`${w} (unlisted)`);
          } else {
            allowedTargets.push(code);
          }
        } else if (res.status === 'exhausted') timedOut = true;
      }
      if (timedOut) {
        problems.push(`${at}: ${entry.from}=${displayFrom} could not be verified within the search limit`);
        return true;
      }
      if (allowedTargets.length === 0) {
        if (!allowUnreachable) {
          problems.push(`${at}: ${entry.from}=${displayFrom} leaves no valid value for ${entry.target}`);
          return true;
        }
        return false;
      }
      if (allowedTargets.length > 1) {
        problems.push(`${at}: ${entry.from}=${displayFrom} does not narrow ${entry.target} to a unique value (${allowedTargets.join(', ')})`);
        return true;
      }
      return false;
    };

    for (const fromCode of fromCodes) {
      if (!unconditionalFromRules.every(r => markAllows(r.cells[entry.from], fromCode))) continue;
      verifySourceCase(fromCode, fromCode, false);
    }
    if ((fromUnlisted.cases.length || fromUnlisted.incomplete) && unconditionalFromRules.every(r => markAllows(r.cells[entry.from], FOLLOW_UNLISTED_SENTINEL))) {
      let failed = false;
      for (const item of fromUnlisted.cases) {
        if (verifySourceCase(FOLLOW_UNLISTED_SENTINEL, `${item.code} (unlisted derived size)`, true, item.pins)) {
          failed = true;
          break;
        }
      }
      if (!failed && fromUnlisted.incomplete) {
        problems.push(`${at}: ${entry.from} could not exhaustively verify all unlisted derived sizes within the search limit`);
      }
    }
  });

  return problems;
}

export function summarizePairMatrix(doc: PairMatrixDocument): PairSummary {
  const [a, b] = doc.projects;
  const rules: PairSummaryRule[] = [];
  const replaces: PairSummaryReplacement[] = [];
  let incompatible: string | undefined;

  for (const rule of doc.rules ?? []) {
    if (!rule.target && !rule.when && rule.cells.pair?.both === 'out') {
      incompatible = rule.reason ?? `${a} and ${b} cannot be combined.`;
      continue;
    }
    if (!rule.target) {
      rules.push({
        ...(rule.when ? { when: rule.when } : {}),
        cells: rule.cells,
        ...(rule.reason ? { reason: rule.reason } : {}),
      });
      continue;
    }
    if (rule.replaces) {
      for (const target of pairTargetKey(rule.target)) {
        replaces.push({
          target,
          ...(rule.when ? { when: rule.when } : {}),
          cells: rule.cells,
          ...(rule.reason ? { reason: rule.reason } : {}),
        });
      }
    }
  }

  const assembleContext: PairSummaryAssembleContext[] = (doc.assembleContext ?? []).map(entry => ({
    viewer: entry.viewer,
    partner: entry.partner,
    ...(entry.defaultWhenAlone ? { defaultWhenAlone: true } : {}),
  }));
  const aligns: PairSummaryAlign[] = !incompatible
    ? (doc.align ?? []).map(entry => {
      const seenPlaces = new Set<string>();
      const places: PairSummaryAlignPlace[] = [];
      const addPlace = (project: string, id: string): void => {
        const key = `${project}:${id}`;
        if (!seenPlaces.has(key)) {
          seenPlaces.add(key);
          places.push({ project, id });
        }
      };
      for (const ep of [entry.a, entry.b]) {
        if (ep.place) addPlace(ep.project, ep.place);
        for (const id of ep.places ?? []) addPlace(ep.project, id);
      }
      const repeat = entry.a.repeat ? entry.a.project : entry.b.repeat ? entry.b.project : undefined;
      return {
        ...(entry.when ? { when: entry.when } : {}),
        ...(places.length ? { places } : {}),
        ...(repeat ? { repeat } : {}),
      };
    })
    : [];

  return {
    file: pairFilePath(a, b),
    projects: [a, b],
    connects: aligns.length > 0,
    ...(aligns.length ? { aligns } : {}),
    ...(incompatible ? { incompatible } : {}),
    ...(rules.length ? { rules } : {}),
    ...(replaces.length ? { replaces } : {}),
    ...(doc.sizes?.length ? { sizes: doc.sizes } : {}),
    ...(assembleContext.length ? { assembleContext } : {}),
  };
}
