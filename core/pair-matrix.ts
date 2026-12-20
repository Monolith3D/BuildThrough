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

export interface PairSummaryAlign {
  when?: PairWhen;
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

export interface PairProjectMetadata {
  axes?: readonly { id: string; values: readonly { code: string }[] }[];
  dimensions?: readonly { id: string }[];
  rows?: readonly { id?: string; kind?: string; occurrences?: readonly string[] }[];
  partGroups?: Readonly<Record<string, readonly string[]>>;
  places?: readonly { id: string }[];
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
const EXTRA_FIELDS = new Set(['id', 'name', 'catalogueId', 'asset', 'quantity', 'when', 'cells', 'reason']);
const CONTEXT_FIELDS = new Set(['viewer', 'partner', 'defaultWhenAlone', 'reusedSubassemblies']);
const REUSED_FIELDS = new Set(['id', 'project', 'row', 'group', 'occurrences']);

const isRec = (value: unknown): value is Dict => !!value && typeof value === 'object' && !Array.isArray(value);
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const finiteNum = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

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
  if (ep.place === undefined && ep.places === undefined && ep.datum === undefined && ep.at === undefined && ep.occurrence === undefined) {
    problems.push(`${at}: must specify place, places, datum, at, or occurrence`);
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
      if (isRec(entry.a) && isRec(entry.b) && entry.a.repeat === true && entry.b.repeat === true) {
        problems.push(`${at}: repeat may be true on at most one side`);
      }
      if (entry.span !== undefined) {
        if (!isRec(entry.span)) problems.push(`${at}.span: must be an object`);
        else {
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
  if (marks[code] === 'out') return false;
  const needs = Object.keys(marks).filter(k => marks[k] === 'need');
  return !needs.length || needs.includes(code);
}

export function validatePairMatrixAgainstProjects(
  doc: PairMatrixDocument,
  projects: Readonly<Record<string, PairProjectMetadata>>,
): string[] {
  const problems = validatePairMatrixDocument(doc);
  if (problems.length) return problems;

  const metaByProject = new Map<string, PairProjectMetadata>();
  for (const id of doc.projects) {
    const meta = projects[id];
    if (!meta) problems.push(`project ${id} is missing from project metadata`);
    else metaByProject.set(id, meta);
  }
  if (problems.length) return problems;

  const axesByProject = new Map<string, Map<string, Set<string>>>();
  const dimsByProject = new Map<string, Set<string>>();
  const rowsByProject = new Map<string, Set<string>>();
  const placesByProject = new Map<string, Set<string>>();
  const occsByProject = new Map<string, ReadonlySet<string> | null>();
  const datumsByProject = new Map<string, ReadonlySet<string> | null>();

  for (const [id, meta] of metaByProject) {
    const axes = new Map<string, Set<string>>();
    for (const axis of meta.axes ?? []) axes.set(axis.id, new Set(axis.values.map(v => v.code)));
    axesByProject.set(id, axes);
    dimsByProject.set(id, new Set((meta.dimensions ?? []).map(d => d.id)));
    rowsByProject.set(id, new Set((meta.rows ?? []).filter(r => r.kind !== 'option' && r.id).map(r => String(r.id))));
    const places = new Set<string>();
    for (const p of meta.places ?? []) places.add(p.id);
    for (const s of meta.seats ?? []) places.add(s.id);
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
    for (const code of codes) {
      if (!validCodes.has(code)) problems.push(`${at}: ${project}.${axis} does not offer value ${code}`);
    }
  };

  const checkTargetMeta = (target: Pick<PairPartTarget, 'project' | 'row' | 'group' | 'occurrences'>, at: string): void => {
    const meta = metaByProject.get(target.project);
    if (!meta) return;
    if (target.row !== undefined && !rowsByProject.get(target.project)?.has(target.row)) {
      problems.push(`${at}: ${target.project} has no part row ${target.row}`);
    }
    if (target.group !== undefined && !Object.prototype.hasOwnProperty.call(meta.partGroups ?? {}, target.group)) {
      problems.push(`${at}: ${target.project} has no partGroup ${target.group}`);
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
    if (ep.place !== undefined && !places?.has(ep.place)) problems.push(`${at}: ${ep.project} has no place ${ep.place}`);
    for (const id of ep.places ?? []) if (!places?.has(id)) problems.push(`${at}: ${ep.project} has no place ${id}`);
    const occs = occsByProject.get(ep.project);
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

  const optionRules = (doc.rules ?? []).filter(rule => !rule.target);
  (doc.follow ?? []).forEach((entry, index) => {
    const at = `follow[${index}]`;
    const fromRef = splitQualifiedRef(entry.from);
    const targetRef = splitQualifiedRef(entry.target);
    if (!fromRef || !targetRef) return;
    const fromCodes = axesByProject.get(fromRef[0])?.get(fromRef[1]);
    const targetCodes = axesByProject.get(targetRef[0])?.get(targetRef[1]);
    if (!fromCodes) problems.push(`${at}: ${fromRef[0]} does not declare axis ${fromRef[1]}`);
    if (!targetCodes) problems.push(`${at}: ${targetRef[0]} does not declare axis ${targetRef[1]}`);
    if (!entry.exhaustive || !fromCodes || !targetCodes) return;

    const unconditionalFromRules = optionRules.filter(r => !r.when && r.cells[entry.from]);
    for (const fromCode of fromCodes) {
      if (!unconditionalFromRules.every(r => markAllows(r.cells[entry.from], fromCode))) continue;
      const applicable = optionRules.filter(r => {
        if (!r.cells[entry.target]) return false;
        if (!r.when) return true;
        const whenKeys = Object.keys(r.when);
        return whenKeys.length === 1 && whenKeys[0] === entry.from && (r.when[entry.from]?.includes(fromCode) ?? false);
      });
      const allowedTargets = [...targetCodes].filter(code => applicable.every(r => markAllows(r.cells[entry.target], code)));
      if (allowedTargets.length === 0) {
        problems.push(`${at}: ${entry.from}=${fromCode} leaves no valid value for ${entry.target}`);
      } else if (allowedTargets.length > 1) {
        problems.push(`${at}: ${entry.from}=${fromCode} does not narrow ${entry.target} to a unique value (${allowedTargets.join(', ')})`);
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
    ? (doc.align ?? []).map(entry => (entry.when ? { when: entry.when } : {}))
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
