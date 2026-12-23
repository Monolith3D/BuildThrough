import { GIZMO_FACES, authoredGizmoView, type CameraDirection, type GizmoFace } from '../../core/gizmo-views.ts';
import { GIZMO_VIEW_SYNTAX, normalizeCameraView } from './views.ts';
import { isPhaseName, type PhaseName } from '../../core/primitives.js';
import { contextGenerator, registeredContextGeneratorIds } from '../../core/project-plugins.js';
import type { SceneCells } from '../../core/scene-assets.ts';
import { asVec3, parseDirection, type Vec3 } from './vec.ts';
import { into, isRecord, pushTo } from './util.ts';

export const GRAPH_FORMAT = 'monolith-join-graph-v2';
export const GRAPH_FORMAT_V1 = 'monolith-join-graph-v1';
export const SUPPLIED_TOUCH_MM = 0.1;
export const STACK_SPREAD_MM = 12;
export const AXES = ['x', 'y', 'z'] as const;
const VERBS = ['join', 'given', 'reference', 'actuate', 'unscrew', 'retighten', 'prepare', 'inspect', 'smart', 'state', 'tool', 'push'] as const;
const HOW_KINDS = ['place', 'screw', 'stack', 'slide', 'path'] as const;
const VAR_TYPES = ['distance', 'spread', 'view', 'zoom', 'ground', 'spacing', 'plane', 'angle', 'direction'] as const;
const MIRROR_PLANES = ['YZ', 'XZ', 'XY'] as const;
const SOURCES = ['maintainer', 'connection-inferred', 'proposed', 'placeholder'] as const;
const FIT_KINDS = ['heat-set', 'press', 'thread', 'clamp'] as const;
const MOTION_KINDS = ['translate', 'hinge', 'turn'] as const;
const LINK_TRANSFORMS = ['identity', 'mirror-yz'] as const;
export const REST_FACES: readonly GizmoFace[] = GIZMO_FACES.map(f => f.label);

type Verb = typeof VERBS[number];
type HowKind = typeof HOW_KINDS[number];
export type Axis = typeof AXES[number];
export type VarType = typeof VAR_TYPES[number];
export type MirrorPlane = typeof MIRROR_PLANES[number];
export interface Selector {
  name?: string;
  in?: string[];
  parent?: string;
  position?: string;
  occ?: string[];
  count?: number;
  side?: string;
  seatedIn?: Selector;
  along?: Axis;
  with?: Selector[];
  supplied?: Selector[]
}
interface ResultRef {
  result: string;
  count?: number;
  in?: string[];
  origin?: Selector
}
export type Ref = { part: Selector } | ResultRef
export interface Hinge { axis: unknown; through: Selector; angle: number }
export type Pivot = { part: Selector } & ({ point: [number, number, number]; at?: never } | { at: [number, number, number]; point?: never })
export interface WorkingFrame { axis: unknown; pivot: Pivot; angle: number }
type BenchFrame = (WorkingFrame & { offset?: Vec3 }) | { offset: Vec3; axis?: never; pivot?: never; angle?: never };
export interface Rock extends Omit<WorkingFrame, 'angle'> {
  angle: number | VarRef;
  coupled?: true | 'entry';
  slideIn?: true
}
export interface Var {
  type: VarType;
  value: number | string;
  why: string;
  from?: string
}
export interface VarRef { var: string; mirror?: MirrorPlane | VarRef }
export interface How {
  kind: HowKind;
  dir?: unknown;
  distance?: number | VarRef;
  spread?: number | VarRef;
  via?: unknown[];
  open?: Hinge;
  align?: WorkingFrame;
  rock?: Rock;
  thread?: { pitch?: number; length?: number }
}
export interface Fit { kind: typeof FIT_KINDS[number]; into: Selector; maxRadialMm?: number }
export interface Input {
  fit?: Fit;
  part?: Selector;
  result?: string;
  count?: number;
  in?: string[];
  origin?: Selector;
  stack?: Selector[];
  carrier?: Selector;
  axis?: { dir: unknown; through: Pivot };
  screw?: Selector;
  how: How;
  leave?: How;
  together?: boolean;
  blind?: boolean;
  held?: boolean | 'threaded';
  threadedOnto?: Selector;
  threadedInto?: Selector;
  short?: number
}
export interface Motion {
  when?: Record<string, string[]>;
  kind: typeof MOTION_KINDS[number];
  dir?: unknown;
  distance?: number | VarRef;
  axis?: unknown;
  through?: Selector;
  pivot?: Pivot;
  angle?: number
}
interface PrepareOperation {
  id: string;
  faces: { part: Selector; groups: string[] }[];
  when?: Record<string, string[]>;
  through?: { reason: string }
}
interface ContextParticipant {
  id: string;
  source: Ref;
  offset?: [number, number, number];
  clip?: boolean
}
interface InspectionContext {
  generator?: string;
  region?: unknown;
  choices?: Record<string, string>;
  compare?: Record<string, string>;
  standoff?: Record<string, number>;
  subjects?: string[];
  buildCells?: SceneCells;
  participants?: ContextParticipant[];
  reason: string
}
interface FaceRests { face: GizmoFace | VarRef; reason: string; hand?: undefined }
interface HandRests {
  hand: true;
  reason: string;
  face?: undefined;
  viewFace?: GizmoFace
}
type Rests = FaceRests | HandRests
export interface Approach { part: Selector; how: How }
interface OccName { occ: string; name: string; path?: string }
export interface Acceptance {
  identity: string;
  reason?: string;
  decision?: string;
  code: 'SWEEP_COLLISION';
  mover?: OccName;
  other?: OccName;
  phase?: string;
  at?: { value: number; unit: 'mm' | 'deg' };
  extent?: null;
  extentNote?: string
}
export interface Join {
  id: string;
  verb: Verb;
  base?: Ref;
  parts?: Selector[];
  inputs?: Input[];
  motion?: Motion;
  returns?: boolean;
  name?: string;
  chapter?: string;
  walk?: 'early' | { after: string; scope?: 'step' };
  distance?: number;
  operations?: PrepareOperation[];
  context?: InspectionContext;
  how?: How | Approach[];
  workingFrame?: BenchFrame;
  descriptor?: string;
  initial?: string;
  initialVisible?: true;
  sets?: Record<string, string>;
  rests?: Rests | null;
  source?: typeof SOURCES[number];
  intent?: { reason?: string; notes?: string; decisions?: string[]; acceptances?: Acceptance[] }
}
export interface HeadCamera {
  view?: CameraDirection | VarRef;
  zoom?: number | VarRef;
  focus?: Ref[];
  reason: string
}
export interface Camera {
  view?: CameraDirection | VarRef;
  zoom?: number | VarRef;
  focus?: Ref[] | null;
  orientationLink?: { join: string; transform: typeof LINK_TRANSFORMS[number] };
  cover?: Pick<Camera, 'view' | 'zoom' | 'focus'>;
  projection?: 'orthographic' | 'perspective';
  protected?: string;
  reason?: string;
  heads?: Record<string, HeadCamera>
}
type CoverChoice = string | { join: string; scene: 'copies' };
export interface ChapterCamera { camera?: Omit<Camera, 'cover'>; cover?: CoverChoice | CoverChoice[] }
export interface Teaching {
  feed?: Record<string, number>;
  batches: number[][];
  concurrent?: number[][];
  magazine?: false;
  stops?: true;
  copies?: false
}
export interface StepPresentation {
  title?: string;
  heads?: string[];
  classes?: string[];
  copies?: string;
  body?: string;
  camera?: Camera;
  teaching?: Teaching;
  labels?: Record<string, string>;
  phase?: PhaseName;
  continues?: string;
  spacing?: number | VarRef;
  layout?: { offset: Vec3; rowOffset: Vec3; columns: number }
}
interface Presentation {
  title?: string;
  home?: string;
  chapters?: Record<string, ChapterCamera>;
  chapterOrder?: string[];
  openUnits?: true;
  steps?: Record<string, StepPresentation>
}
export type Cover = Record<string, string>
export interface ProjectAcceptance {
  name: string;
  components: string[];
  reason: string;
  by: string;
  on: string
}
export interface Graph {
  format: typeof GRAPH_FORMAT;
  dataset: string;
  rev: number;
  positions: Record<string, Selector>;
  vars?: Record<string, Var>;
  joins: Join[];
  presentation: Presentation;
  audit?: { since: number };
  covers?: Cover[];
  acceptances?: ProjectAcceptance[]
}
export interface Problem {
  code: string;
  message: string;
  join?: string;
  sample?: string;
  alternatives?: string[];
  warning?: boolean;
  subject?: string
}
export interface ForwardIdentity {
  identity: string;
  join: string;
  subject?: string;
  what: string
}
export type ResolvedCamera = Omit<Camera, 'view' | 'zoom' | 'cover' | 'heads'> & { view?: CameraDirection; zoom?: number; cover?: { view?: CameraDirection; zoom?: number; focus?: Ref[] | null }; heads?: Record<string, Omit<HeadCamera, 'view' | 'zoom'> & { view?: CameraDirection; zoom?: number }> };

export class Refused extends Error {
  readonly problems: Problem[];
  constructor(problems: Problem[]) {
    super(problems.map(p => p.message).join('\n'));
    this.problems = problems;
  }
}
export function refuse(code: string, message: string, extra?: Partial<Problem>): never {
  throw new Refused([{ code, message, ...extra }]);
}
export const isVarRef = (value: unknown): value is VarRef => isRecord(value) && typeof value['var'] === 'string';
export const literalOf = <T>(value: T | VarRef | undefined): T | undefined => (isVarRef(value) ? undefined : value);
export const heldInHand = (rests: Rests | null | undefined): rests is HandRests => !!rests && rests.hand === true;
export const emptyGraph = (dataset: string): Graph => ({ format: GRAPH_FORMAT, dataset, rev: 0, positions: {}, joins: [], presentation: {} });
export const coverChoices = (cover: ChapterCamera['cover']): { join: string; scene: 'taught' | 'copies' }[] =>
  (cover === undefined ? [] : Array.isArray(cover) ? cover : [cover]).map(c => typeof c === 'string' ? { join: c, scene: 'taught' } : c);
export function labelKey(value: unknown): string | null {
  if (value === 'motion') return 'motion';
  const m = typeof value === 'number' || typeof value === 'string' ? /^(?:(batch|concurrent):)?(\d+)$/.exec(String(value)) : null;
  return m && Number.isSafeInteger(Number(m[2])) ? `${m[1] ? m[1] + ':' : ''}${Number(m[2])}` : null;
}

type Json = Record<string, unknown>;
const asStr = (v: unknown): string | null => typeof v === 'string' ? v : null;
const nonEmptyString = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim() : null;
const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const nonEmpty = (v: unknown): string | null => isNonEmptyStr(v) ? v : null;
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPosNum = (v: unknown): v is number => isFiniteNum(v) && v > 0;
const isNonNegNum = (v: unknown): v is number => isFiniteNum(v) && v >= 0;
const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const posInt = (v: unknown): number | null => isPosInt(v) ? v : null;
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const restFace = (v: unknown): GizmoFace | null => {
  const up = typeof v === 'string' ? v.toUpperCase() : '';
  return oneOf(REST_FACES, up) ? up : null;
};
const isNonEmptyList = <T>(v: unknown, check: (item: unknown) => item is T): v is T[] => Array.isArray(v) && v.length > 0 && v.every(check);
const trimmedList = (v: unknown): string[] | null => isNonEmptyList(v, (t): t is string => !!nonEmptyString(t)) ? v.map(t => t.trim()) : null;
const allUnique = (items: readonly unknown[]): boolean => new Set(items).size === items.length;
const isNonEmptyRecord = (v: unknown, check: (x: unknown) => boolean): v is Json => isRecord(v) && Object.keys(v).length > 0 && Object.values(v).every(check);
const hasOnlyKeys = (v: Json, allowed: readonly string[]): boolean => Object.keys(v).every(k => allowed.includes(k));
const finiteVec3 = (v: unknown, fractional = false): Vec3 | null => {
  const vec = asVec3(v);
  return vec && (!fractional || vec.every(x => x >= 0 && x <= 1)) ? vec : null;
};
const globList = (v: unknown): string[] | null => {
  const list = typeof v === 'string' ? [v] : v;
  return isNonEmptyList(list, isNonEmptyStr) ? list : null;
};
const isPlainNameSel = (s: Selector): boolean => s.position === undefined && s.occ === undefined && s.count === undefined && s.seatedIn === undefined && s.with === undefined && s.supplied === undefined;

const FIELDS = {
  selector: ['name', 'in', 'parent', 'position', 'occ', 'count', 'side', 'seatedIn', 'along', 'with', 'supplied'],
  input: ['part', 'result', 'count', 'in', 'origin', 'stack', 'carrier', 'axis', 'screw', 'how', 'leave', 'together', 'blind', 'held', 'short', 'threadedOnto', 'threadedInto', 'fit'],
  how: ['kind', 'dir', 'distance', 'spread', 'via', 'open', 'align', 'rock', 'thread'],
  camera: ['view', 'zoom', 'focus', 'orientationLink', 'cover', 'protected', 'reason', 'heads', 'projection'],
  join: ['id', 'verb', 'base', 'parts', 'inputs', 'motion', 'returns', 'name', 'chapter', 'walk', 'workingFrame', 'rests', 'source', 'intent', 'distance', 'operations', 'context', 'descriptor', 'initial', 'initialVisible', 'sets', 'how'],
  stepPres: ['title', 'heads', 'classes', 'copies', 'body', 'camera', 'teaching', 'labels', 'phase', 'continues', 'spacing', 'layout'],
  pres: ['title', 'home', 'chapters', 'chapterOrder', 'openUnits', 'steps'],
  context: ['generator', 'region', 'choices', 'compare', 'standoff', 'subjects', 'participants', 'buildCells', 'reason'],
  motion: { translate: ['kind', 'dir', 'distance', 'through', 'when'], turn: ['kind', 'axis', 'pivot', 'angle', 'when'], hinge: ['kind', 'axis', 'through', 'angle', 'when'] },
} as const;
const HEAD_ADDRESS = /^(?:[1-9][0-9]*|class[1-9][0-9]*:(?:0|[1-9][0-9]*))$/;
const VAR_NAME = /^[A-Za-z0-9][\w.-]{0,59}$/;
const DIRECTION_VALUE = /^(?:(?:base:|part:)?(?:(?:[+-]?[xyz])(?:[+-][xyz]){0,2}|-?\d*\.?\d+,-?\d*\.?\d+,-?\d*\.?\d+)|-?axis|outward|inward|head)$/i;
const isDirectionValue = (v: string): boolean => DIRECTION_VALUE.test(v) && (/axis|ward|head/i.test(v) || parseDirection(v.replace(/^(?:base|part):/i, '')) !== null);
const IN_UNIT: readonly Verb[] = ['actuate', 'unscrew', 'retighten', 'push'];
const NEEDS_BASE = new Set<Verb>(['join', 'actuate', 'unscrew', 'retighten', 'push', 'prepare', 'tool']);
const NEEDS_INPUTS = new Set<Verb>(['join', 'tool']);
const NEEDS_PARTS = new Set<Verb>(['given', 'reference', 'unscrew', 'retighten', 'push', 'inspect']);
const RETIRED_FIELDS: Record<string, string> = {
  text: 'a step title and body are presentation: set-text', camera: 'a camera is presentation: set-camera', teaching: 'teaching order is presentation: set-teaching',
  scene: 'what a step shows is derived from the graph: there is no scene', repeat: 'copies are the instances of one join: name every copy in its base',
  each: 'every copy is an instance of the join, taught once, the rest shown done', moves: 'an actuate moves its whole base unit', bench: 'a bench spot is derived',
};

export const movesInUnit = (verb: Verb | undefined): boolean => !!verb && IN_UNIT.includes(verb);
export const inspectsUnit = (join: Pick<Join, 'verb' | 'base'> | undefined): boolean => join?.verb === 'inspect' && !!join.base;
export const benchInspection = (join: Pick<Join, 'verb' | 'base'> | undefined): boolean => join?.verb === 'inspect' && !join.base;
export const statesUnit = (join: Pick<Join, 'verb' | 'base'> | undefined): boolean => join?.verb === 'state' && !!join.base;
export function borrowsScene(join: Pick<Join, 'id' | 'verb' | 'base'> | undefined, byId: ReadonlyMap<string, Pick<Join, 'id' | 'verb' | 'base'>>): boolean {
  for (let at = join, seen = new Set<string>(); at && !seen.has(at.id); at = at.base && 'result' in at.base ? byId.get(at.base.result) : undefined) {
    if (benchInspection(at)) return true;
    if (at.verb !== 'actuate') return false;
    seen.add(at.id);
  }
  return false;
}

const shape = (problems: Problem[], join: string | undefined, message: string): null => {
  problems.push({ code: 'BAD_SHAPE', message, ...(join ? { join } : {}) });
  return null;
};
const checkRules = (problems: Problem[], join: string | undefined, rules: readonly [unknown, string][]): void => {
  for (const [bad, msg] of rules) if (bad) shape(problems, join, msg);
};
function unknownFields(value: Json, allowed: readonly string[], where: string, problems: Problem[], join?: string, skip?: readonly string[]): void {
  const extra = Object.keys(value).filter(k => !allowed.includes(k) && !skip?.includes(k));
  if (extra.length) shape(problems, join, `${where} has unknown fields: ${extra.join(', ')} (allowed: ${allowed.join(', ')})`);
}
function checkObj(value: unknown, allowed: readonly string[], where: string, msg: string, problems: Problem[], join?: string, retired?: Record<string, string>, skip?: readonly string[]): Json | null {
  if (!isRecord(value)) return shape(problems, join, msg);
  if (retired) for (const [k, m] of Object.entries(retired)) if (value[k] !== undefined) shape(problems, join, m);
  unknownFields(value, allowed, where, problems, join, retired ? [...Object.keys(retired), ...(skip ?? [])] : skip);
  return value;
}
type FieldSpec<T> = [keyof T & string, (v: unknown) => unknown, string?];
function readFields<T extends object>(rec: Json, out: T, specs: readonly FieldSpec<T>[], problems: Problem[], join?: string): void {
  for (const [k, read, msg] of specs) {
    if (rec[k] === undefined) continue;
    const v = read(rec[k]);
    if (v !== null && v !== undefined) Object.assign(out, { [k]: v }); else if (msg) shape(problems, join, msg);
  }
}
const varOr = <T>(v: unknown, where: string, ok: (x: unknown) => x is T, msg: string, p: Problem[], j?: string): T | VarRef | undefined =>
  v === undefined ? undefined : isRecord(v) ? normalizeVarRef(v, where, p, j) ?? undefined : ok(v) ? v : shape(p, j, msg) ?? undefined;
const trimmedField = (v: unknown, msg: string, p: Problem[], j?: string): string | undefined =>
  v === undefined ? undefined : nonEmptyString(v) ?? shape(p, j, msg) ?? undefined;

function normalizeVarRef(value: unknown, where: string, problems: Problem[], join?: string, mirror = false): VarRef | null {
  if (!isRecord(value) || typeof value['var'] !== 'string' || !VAR_NAME.test(value['var'])) return shape(problems, join, `${where} names a shared value {var: name}`);
  unknownFields(value, mirror ? ['var', 'mirror'] : ['var'], where, problems, join);
  const out: VarRef = { var: value['var'] };
  const m = mirror ? value['mirror'] : undefined;
  if (m !== undefined) {
    if (oneOf(MIRROR_PLANES, m)) out.mirror = m;
    else if (isRecord(m)) {
      const ref = normalizeVarRef(m, `${where}.mirror`, problems, join);
      if (ref) out.mirror = ref;
    }
    else shape(problems, join, `${where}.mirror is ${MIRROR_PLANES.join(' or ')}, or {var: name} of a plane`);
  }
  return out;
}
export function normalizeCovers(value: unknown, problems: Problem[]): Cover[] | null {
  const valid = isNonEmptyList(value, (e): e is Record<string, string | number> => isRecord(e) && Object.keys(e).length > 0 && Object.entries(e).every(([k, v]) => /^[\w-]{1,60}$/.test(k) && (isNonEmptyStr(v) || isFiniteNum(v))));
  return valid ? value.map(e => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, String(v)])))
    : shape(problems, undefined, 'covers is a list of configurations by their family values, each {axis id: value} with at least one value, such as [{"material": "M", "belt": "9"}]');
}
export function normalizeProjectAcceptance(name: string, value: unknown, problems: Problem[]): ProjectAcceptance | null {
  const text = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
  const fields = isRecord(value) ? { name, components: Array.isArray(value['components']) ? [...new Set(value['components'].map(text))] : [], reason: text(value['reason']), by: text(value['by']), on: text(value['on']) } : null;
  if (fields && isRecord(value)) unknownFields(value, ['components', 'reason', 'by', 'on'], 'acceptance', problems);
  if (!fields || !/^[\w .()-]{1,60}$/.test(name) || !fields.components.length || fields.components.includes('') || !fields.reason || !fields.by || !/^\d{4}-\d{2}-\d{2}$/.test(fields.on)) {
    return shape(problems, undefined, 'set-acceptance needs name (1 to 60 letters, digits, spaces or ._()-) and acceptance: {components: [the CAD names or globs of the parts it covers], reason (why contact with them is by design, in plain words), by (who decided it), on (the day, YYYY-MM-DD)}, or acceptance: null to remove it');
  }
  return problems.length ? null : fields;
}
export function normalizeVar(value: unknown, name: string, problems: Problem[]): Var | null {
  const where = `vars.${name}`;
  if (!VAR_NAME.test(name)) return shape(problems, undefined, `${where}: a name is 1 to 60 letters, digits or ._- starting with a letter or digit`);
  const rec = checkObj(value, ['type', 'value', 'why', 'from'], where, `${where} is {type, value, why, from?}`, problems);
  if (!rec) return null;
  const type = rec['type'];
  const v = rec['value'];
  const why = nonEmptyString(rec['why']);
  if (!oneOf(VAR_TYPES, type)) return shape(problems, undefined, `${where}.type is one of ${VAR_TYPES.join(', ')}`);
  if (!why) return shape(problems, undefined, `${where}.why says why the value is shared: the next author reads it instead of re-deriving it`);
  const view = type === 'view' ? authoredGizmoView(v) : null;
  if (view && 'refused' in view) return shape(problems, undefined, `${where}.value is not a view: ${view.refused}${view.nearest.length ? `. Nearest gizmo views: ${view.nearest.join(', ')}` : `. ${GIZMO_VIEW_SYNTAX}`}`);
  const [ok, hint] = varValueRule(type, v);
  if (!ok) return shape(problems, undefined, `${where}.value is not a ${type}: ${hint}`);
  const from = trimmedField(rec['from'], `${where}.from names the join the value was taken from`, problems);
  if (rec['from'] !== undefined && !from) return null;
  const shared = view && 'view' in view ? view.view : canonicalVarValue(type, v);
  return { type, value: shared, why, ...(from ? { from } : {}) };
}
function varValueRule(type: VarType, v: unknown): [ok: boolean, hint: string] {
  switch (type) {
    case 'view': return [true, 'a gizmo view name'];
    case 'ground': return [!!restFace(v), `a face (${REST_FACES.join(', ')})`];
    case 'plane': return [oneOf(MIRROR_PLANES, v), MIRROR_PLANES.join(' or ')];
    case 'spread':
    case 'spacing': return [isNonNegNum(v), 'a number'];
    case 'angle': return [isFiniteNum(v) && v !== 0 && Math.abs(v) <= 180, 'a nonzero number of degrees within 180'];
    case 'direction': return [typeof v === 'string' && isDirectionValue(v.trim()), 'a direction as how.dir takes one: base:<axis> (the receiving part\'s own frame, as each instance has it), part:<axis>, axis, -axis, outward, inward, head, or a CAD axis such as -z'];
    default: return [isPosNum(v), 'a number'];
  }
}
function canonicalVarValue(type: VarType, v: unknown): number | string {
  if (type === 'ground') return String(v).toUpperCase();
  if (type === 'direction') return String(v).trim().toLowerCase();
  return v as number | string;
}

export function normalizeCamera(value: unknown, join: string | undefined, problems: Problem[], leaf = false): Camera {
  const rec = checkObj(value, leaf ? ['view', 'zoom', 'focus'] : FIELDS.camera, 'camera', 'camera must be an object', problems, join, { ground: 'the face a unit rests on is physical: set rests: {face, reason} on the join, the camera keeps it standing' });
  if (!rec) return {};
  const viewRef = isRecord(rec['view']) && Object.hasOwn(rec['view'], 'var') ? normalizeVarRef(rec['view'], 'camera.view', problems, join, true) : null;
  const out: Camera = viewRef ? { view: viewRef } : { ...normalizeCameraView(rec, join, problems) };
  const zoom = varOr(rec['zoom'], 'camera.zoom', isPosNum, 'camera.zoom must be finite and positive', problems, join);
  if (zoom !== undefined) out.zoom = zoom;
  if (rec['focus'] === null) out.focus = null;
  else if (rec['focus'] !== undefined) {
    if (!Array.isArray(rec['focus'])) shape(problems, join, 'camera.focus must be a list of references, [] to reset, or null to inherit');
    else out.focus = rec['focus'].map((item, i) => normalizeRef(item, `camera.focus[${i}]`, problems, join)).filter((r): r is Ref => !!r);
  }
  if (leaf) return out;
  readFields<Camera>(rec, out, [
    ['orientationLink', v => {
      const t = isRecord(v) ? nonEmptyString(v['join']) : null;
      const link = isRecord(v) && t && oneOf(LINK_TRANSFORMS, v['transform']) && hasOnlyKeys(v, ['join', 'transform']) ? { join: t, transform: v['transform'] } : shape(problems, join, 'camera.orientationLink needs {join, transform: identity | mirror-yz}');
      if (rec['view'] !== undefined || rec['zoom'] !== undefined) shape(problems, join, 'a linked camera owns no view or zoom, edit its explicit source');
      return link;
    }],
    ['cover', v => normalizeCamera(v, join, problems, true)],
    ['projection', v => v !== 'orthographic' && v !== 'perspective' ? shape(problems, join, 'camera.projection is orthographic or perspective') : rec['orientationLink'] !== undefined ? shape(problems, join, 'a linked camera plays its source\'s projection, edit its explicit source') : v],
    ['protected', nonEmptyString, 'camera.protected needs the reason for retaining this choice'],
    ['reason', nonEmptyString, 'camera.reason says why this step sets its own camera'],
    ['heads', v => {
      if (!isRecord(v)) return shape(problems, join, 'camera.heads maps a head ("1" for the head titled heads[0], "class2:0" for the first step of the second identity class) to {view?, zoom?, focus?, reason}');
      const heads: Record<string, HeadCamera> = {};
      for (const [n, pref] of Object.entries(v)) {
        const where = `camera.heads.${n}`;
        if (!HEAD_ADDRESS.test(n) || n === 'class1:0') {
          shape(problems, join, `${where}: a head is named by its number in heads, from 1 (the join's first step is camera itself), or by class<k>:<n> for head n of identity class k alone (class2:0 is the first step of the second class)`);
          continue;
        }
        const hRec = checkObj(pref, ['view', 'zoom', 'focus', 'reason'], where, `${where} must be {view?, zoom?, focus?, reason}`, problems, join);
        if (!hRec) continue;
        const { reason: rawReason, ...leafPref } = hRec;
        const lc = normalizeCamera(leafPref, join, problems, true);
        const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
        if (!reason && !isVarRef(lc.view) && !isVarRef(lc.zoom)) shape(problems, join, `${where} needs a reason: a head's own camera says why`);
        else if (lc.view === undefined && lc.zoom === undefined && lc.focus === undefined) shape(problems, join, `${where} sets nothing: give a view, a zoom or a focus`);
        else if (lc.focus === null) shape(problems, join, `${where}.focus is a list of references`);
        else heads[n] = { ...(lc.view !== undefined ? { view: lc.view } : {}), ...(lc.zoom !== undefined ? { zoom: lc.zoom } : {}), ...(lc.focus ? { focus: lc.focus } : {}), reason };
      }
      return Object.keys(heads).length ? heads : null;
    }],
  ], problems, join);
  return out;
}

export function normalizeChapters(value: unknown, problems: Problem[]): Record<string, ChapterCamera> {
  const out: Record<string, ChapterCamera> = {};
  if (!isRecord(value)) {
    shape(problems, undefined, 'presentation.chapters must be a map of chapter names to {camera?, cover?: join id}');
    return out;
  }
  for (const [name, pref] of Object.entries(value)) {
    if (!name.trim() || !isRecord(pref)) {
      shape(problems, undefined, 'chapter preference needs a name and an object');
      continue;
    }
    unknownFields(pref, ['camera', 'cover'], `chapter ${name}`, problems);
    const camera = pref['camera'] === undefined ? undefined : normalizeCamera(pref['camera'], undefined, problems);
    if (camera?.cover) shape(problems, undefined, 'choose a chapter cover by join id, not a default camera leaf');
    let cover: ChapterCamera['cover'];
    if (pref['cover'] !== undefined) {
      const raw = pref['cover'], choices: CoverChoice[] = [];
      for (const e of Array.isArray(raw) ? raw : [raw]) {
        const s = nonEmptyString(e);
        const j = isRecord(e) ? nonEmptyString(e['join']) : null;
        if (s) choices.push(s);
        else if (isRecord(e) && hasOnlyKeys(e, ['join', 'scene']) && j && e['scene'] === 'copies') choices.push({ join: j, scene: 'copies' });
        else shape(problems, undefined, 'chapter cover names a join, {join, scene: "copies"}, or a nonempty list of those alternatives');
      }
      if (!choices.length || !allUnique(choices.map(v => typeof v === 'string' ? v : v.join))) shape(problems, undefined, 'chapter cover alternatives name each join once');
      cover = Array.isArray(raw) ? choices : choices[0];
    }
    out[name] = { ...(camera ? { camera } : {}), ...(cover !== undefined ? { cover } : {}) };
  }
  return out;
}

function contiguousRun(raw: unknown, seen: Set<number>, minLen: number, max = Infinity): number[] | null {
  if (!Array.isArray(raw) || raw.length < minLen || raw.some((n, i) => typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n >= max || seen.has(n) || (i > 0 && n !== (raw[i - 1] as number) + 1))) return null;
  for (const n of raw as number[]) seen.add(n);
  return [...(raw as number[])];
}
export function normalizeTeaching(value: unknown, join: string | undefined, problems: Problem[]): Teaching | null {
  const listed = isRecord(value) && Array.isArray(value['batches']) ? value['batches'] as unknown[] : null;
  const alone = isRecord(value) && (value['batches'] === undefined || listed?.length === 0) && value['concurrent'] === undefined && (value['magazine'] === false || value['copies'] === false || value['stops'] === true || isRecord(value['feed']));
  if (!isRecord(value) || !hasOnlyKeys(value, ['batches', 'concurrent', 'magazine', 'copies', 'stops', 'feed']) || (value['magazine'] !== undefined && value['magazine'] !== false) || (value['copies'] !== undefined && value['copies'] !== false) || (value['stops'] !== undefined && value['stops'] !== true) || (!alone && !listed?.length)) {
    return shape(problems, join, 'teaching is {batches: [[input index, ...], ...], concurrent?: [[batch index, ...], ...], magazine?: false, copies?: false, stops?: true, feed?: {input: prefix phase count}}, or {magazine: false}, {copies: false} or {stops: true} alone');
  }
  let feed: Record<string, number> | undefined;
  if (value['feed'] !== undefined) {
    const raw = value['feed'];
    if (!isRecord(raw) || !Object.keys(raw).length || Object.entries(raw).some(([k, n]) => !/^\d+$/.test(k) || !Number.isSafeInteger(Number(k)) || typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) || !allUnique(Object.keys(raw).map(Number))) return shape(problems, join, 'teaching.feed names input indexes and positive counts of prefix phases');
    feed = Object.fromEntries(Object.entries(raw).map(([k, n]) => [String(Number(k)), Number(n)]));
  }
  const used = new Set<number>(), batches: number[][] = [];
  for (const b of listed ?? []) {
    const nums = contiguousRun(b, used, 1);
    if (!nums) shape(problems, join, 'teaching.batches names contiguous inputs in their physical order, each input once');
    else batches.push(nums);
  }
  const plain = { ...(feed ? { feed } : {}), ...(value['stops'] === true ? { stops: true as const } : {}), ...(value['magazine'] === false ? { magazine: false as const } : {}), ...(value['copies'] === false ? { copies: false as const } : {}) };
  if (value['concurrent'] === undefined) return { batches, ...plain };
  const groups = value['concurrent'];
  const seen = new Set<number>();
  const concurrent: number[][] = [];
  if (!Array.isArray(groups) || !groups.every(g => {
    const nums = contiguousRun(g, seen, 2, batches.length);
    if (nums) concurrent.push(nums);
    return !!nums;
  })) {
    shape(problems, join, 'teaching.concurrent names two or more consecutive batches (by index) that play at once, each batch once');
    return { batches, ...plain };
  }
  const split = concurrent.find(group => {
    const inputs = group.flatMap(b => batches[b] ?? []);
    return Math.max(...inputs) - Math.min(...inputs) + 1 !== inputs.length;
  });
  if (split) {
    shape(problems, join, `teaching.concurrent groups batches ${split.join(', ')}, whose inputs are not one run: another input sits between them and would have to play inside trains that play at once`);
    return { batches, ...plain };
  }
  return { batches, concurrent, ...plain };
}

export function normalizeStepPresentation(value: unknown, join: string, problems: Problem[]): StepPresentation {
  const rec = checkObj(value, FIELDS.stepPres, `presentation.steps.${join}`, `presentation.steps.${join} must be {title?, heads?, classes?, copies?, body?, camera?, teaching?, labels?, phase?, continues?, spacing?, layout?}`, problems, join);
  if (!rec) return {};
  const out: StepPresentation = {};
  readFields<StepPresentation>(rec, out, [
    ['title', asStr, 'title must be a string'], ['copies', asStr, 'copies must be a string'], ['body', asStr, 'body must be a string'],
    ['heads', trimmedList, 'heads is a list of step titles, one for each step in order'], ['classes', trimmedList, 'classes is a list of step titles, one for each step in order'],
    ['camera', v => normalizeCamera(v, join, problems)], ['teaching', v => normalizeTeaching(v, join, problems)],
    ['phase', v => isPhaseName(v) ? v : null, 'phase names a journey phase: Plan, Configure, Download, Prepare, Assemble or Verify'],
    ['continues', nonEmptyString, 'continues names the join emitted just before this one, whose displayed step this one continues'],
    ['spacing', v => varOr(v, 'spacing', isNonNegNum, 'spacing is the gap in millimetres between the copies its copies step lays out', problems, join)],
    ['layout', v => {
      const o = isRecord(v) ? finiteVec3(v['offset']) : null;
      const r = isRecord(v) ? finiteVec3(v['rowOffset']) : null;
      return isRecord(v) && hasOnlyKeys(v, ['offset', 'rowOffset', 'columns']) && o?.some(x => x !== 0) && r && Number.isInteger(v['columns']) && Number(v['columns']) >= 0 ? { offset: [...o], rowOffset: [...r], columns: Number(v['columns']) } : null;
    }, 'layout is {offset: [x,y,z], rowOffset: [x,y,z], columns: nonnegative integer}: a nonzero finite column offset and a finite row offset, in CAD millimetres'],
    ['labels', v => isRecord(v) && !Object.entries(v).some(([k, x]) => labelKey(k) === null || typeof x !== 'string' || (!x.trim() && !(k === 'motion' && x === '')) || x.length > 60) && allUnique(Object.keys(v).map(labelKey)) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [labelKey(k) as string, (x as string).trim()])) : null, 'labels is {input index, motion, batch:n or concurrent:n: the callout words, 1 to 60 characters}, each target once; an empty motion label uses native part names and counts'],
  ], problems, join);
  return out;
}
export function normalizePresentation(value: unknown, problems: Problem[]): Presentation {
  if (value === undefined) return {};
  const rec = checkObj(value, FIELDS.pres, 'presentation', 'presentation must be {title?, home?, chapters?, chapterOrder?, openUnits?, steps?}', problems);
  if (!rec) return {};
  const out: Presentation = {};
  readFields<Presentation>(rec, out, [
    ['title', nonEmptyString, 'presentation.title is a non-empty string'],
    ['home', v => {
      const h = normalizeCameraView({ view: v }, undefined, problems).view;
      return typeof h === 'string' ? h : h !== undefined ? shape(problems, undefined, 'home names a gizmo view') : null;
    }],
    ['chapters', v => normalizeChapters(v, problems)],
    ['chapterOrder', v => {
      const o = trimmedList(v);
      return !o ? shape(problems, undefined, 'presentation.chapterOrder is the chapter names in the order they are walked: a non-empty list of names') : !allUnique(o) ? shape(problems, undefined, 'presentation.chapterOrder names each chapter once') : o;
    }],
    ['openUnits', v => v === true ? v : null, 'presentation.openUnits is true: a unit lists its parts while it is built and folds into one row once it is fitted'],
    ['steps', v => isRecord(v) ? Object.fromEntries(Object.entries(v).map(([id, s]) => [id, normalizeStepPresentation(s, id, problems)])) : null, 'presentation.steps is {join id: step presentation}'],
  ], problems);
  return out;
}

export const presentationOf = (graph: Pick<Graph, 'presentation'>, id: string): StepPresentation => graph.presentation?.steps?.[id] ?? {};
export function continuationOwner(graph: Pick<Graph, 'presentation'>, id: string): string | null {
  let owner: string | undefined = presentationOf(graph, id).continues;
  if (!owner) return null;
  for (const seen = new Set([id]); !seen.has(owner);) {
    seen.add(owner);
    const next: string | undefined = presentationOf(graph, owner).continues;
    if (!next) break;
    owner = next;
  }
  return owner;
}
export const cameraOwnsView = (camera: Camera | undefined): boolean => !!(camera && (camera.view !== undefined || camera.zoom !== undefined || camera.orientationLink || Object.values(camera.heads ?? {}).some(h => h.view !== undefined || h.zoom !== undefined)));
export function dimensionValues(space: { dimensions: readonly { min: number; max: number; step: number }[] } | undefined): number[] {
  const out = new Set<number>();
  for (const d of space?.dimensions ?? []) for (let v = d.min; d.step > 0 && v <= d.max; v += d.step) out.add(v);
  return [...out];
}
export function teachingOf(graph: Pick<Graph, 'presentation' | 'joins'>, id: string, join?: Join): Teaching | undefined {
  const authored = presentationOf(graph, id).teaching, batched = new Set(authored?.batches.flat() ?? []);
  const own = ((join ?? graph.joins.find(j => j.id === id))?.inputs ?? []).flatMap((input, n) => batched.has(n) || input.stack || input.how.kind === 'stack' ? [] : [[n]]);
  return own.length ? { ...authored, batches: [...(authored?.batches ?? []), ...own] } : authored;
}
export function resolvedCamera(camera: Camera | undefined): ResolvedCamera | undefined {
  if (!camera) return undefined;
  const leaf = <T extends { view?: CameraDirection | VarRef; zoom?: number | VarRef }>({ view, zoom, ...rest }: T): Omit<T, 'view' | 'zoom'> & { view?: CameraDirection; zoom?: number } =>
    ({ ...rest, ...(view !== undefined && !isVarRef(view) ? { view } : {}), ...(zoom !== undefined && !isVarRef(zoom) ? { zoom } : {}) });
  const { cover, heads, ...rest } = camera;
  return { ...leaf(rest), ...(cover ? { cover: leaf(cover) } : {}), ...(heads ? { heads: Object.fromEntries(Object.entries(heads).map(([n, h]) => [n, leaf(h)])) } : {}) };
}
export function cameraOf(graph: Pick<Graph, 'presentation'>, join: Pick<Join, 'id' | 'chapter'>): Camera | undefined {
  const own = presentationOf(graph, join.id).camera;
  const defaults = graph.presentation?.chapters?.[join.chapter ?? '']?.camera;
  if (!defaults) return own;
  const merged = { ...defaults, ...own };
  if (own?.view) delete merged.orientationLink;
  if (own?.orientationLink) {
    delete merged.view;
    delete merged.zoom;
    delete merged.projection;
  }
  return merged;
}

function normalizeWorkingFrame(value: unknown, where: string, problems: Problem[], join?: string, zero = false): WorkingFrame | null {
  const rec = checkObj(value, ['axis', 'angle', 'pivot'], where, `${where} needs axis, angle and a physical pivot {part, point} or {part, at}`, problems, join);
  if (!rec) return null;
  const pivot = rec['pivot'];
  if (!isRecord(pivot) || (pivot['point'] !== undefined) === (pivot['at'] !== undefined)) return shape(problems, join, `${where} needs a physical pivot with exactly one of point: [x,y,z] in part-local millimetres or at: [fx,fy,fz] in local extents`);
  unknownFields(pivot, ['part', 'point', 'at'], where + '.pivot', problems, join);
  const fractional = pivot['at'] !== undefined;
  const pos = finiteVec3(fractional ? pivot['at'] : pivot['point'], fractional);
  if (!pos) return shape(problems, join, fractional ? `${where}.pivot.at must be three finite fractions from 0 to 1` : `${where}.pivot.point must be three finite part-local millimetres`);
  const part = normalizeSelector(pivot['part'], where + '.pivot.part', problems, join);
  if (!part || rec['axis'] === undefined || !isFiniteNum(rec['angle']) || (rec['angle'] === 0 && !zero) || Math.abs(rec['angle']) > 180) return shape(problems, join, `${where} needs an axis and a finite ${zero ? '' : 'nonzero '}angle within 180 degrees, use successive authored turns for a longer route`);
  return { axis: rec['axis'], angle: rec['angle'], pivot: fractional ? { part, at: pos } : { part, point: pos } };
}
function memberEntries(list: unknown, key: 'with' | 'supplied', where: string, problems: Problem[], join: string | undefined, takes: { with?: boolean }, untaken: string, empty: string, keeps: string): Selector[] | null {
  if (!takes.with) return shape(problems, join, untaken);
  if (!Array.isArray(list) || !list.length) return shape(problems, join, empty);
  const entries = list.map((item, i) => normalizeSelector(item, `${where}.${key}[${i}]`, problems, join));
  entries.forEach((e, i) => {
    if (e && !isPlainNameSel(e)) shape(problems, join, `${where}.${key}[${i}] names the ${key === 'with' ? 'pre-installed parts' : 'members'} by their CAD name: {name, in?, parent?, along?}. ${keeps}`);
  });
  return entries.every((e): e is Selector => !!e) ? entries : null;
}
export function normalizeSelector(value: unknown, where: string, problems: Problem[], join?: string, takes: { side?: boolean; with?: boolean } = {}): Selector | null {
  if (typeof value === 'string') return value.startsWith('@') ? { position: value.slice(1) } : { name: value };
  const rec = checkObj(value, FIELDS.selector, where, `${where} must be a selector object {name, in?, count?} or a CAD name`, problems, join);
  if (!rec) return null;
  const out: Selector = {};
  readFields<Selector>(rec, out, [
    ['name', nonEmpty, `${where}.name must be a non-empty string`], ['parent', nonEmpty, `${where}.parent must be a glob over the part's immediate CAD subassembly`], ['position', nonEmpty, `${where}.position must be a position name`],
    ['in', globList, `${where}.in must be a glob or a list of globs`], ['count', posInt, `${where}.count must be a positive integer`],
    ['occ', v => isNonEmptyList(v, isNonEmptyStr) ? v.map(id => id.replace(/^occ\|/, '')) : null, `${where}.occ must be a list of occurrence ids`],
    ['side', v => !takes.side ? shape(problems, join, `${where}.side keeps the parts on one side of each instance's base part, so it is taken where every instance has a base: a join input's part selector, a stack entry, or the parts of a join with a base (an inspect in a unit's chain, base: {result: <join id>}, or an unscrew, retighten, push or actuate). To keep the parts seated in a bore or pocket of another part (a plate's pressed-in bearings, not the loose ones beside it), use seatedIn: {name: <that part>, in?}, taken by every name selector, a given's parts included`) : typeof v === 'string' && v.startsWith('base:') && parseDirection(v.slice(5)) ? v : shape(problems, join, `${where}.side must be a direction in the base part's own frame: "base:+x", a diagonal such as "base:+x-y", or "base:x,y,z"`)],
    ['seatedIn', v => {
      const h = normalizeSelector(v, where + '.seatedIn', problems, join);
      return h && !isPlainNameSel(h) ? shape(problems, join, `${where}.seatedIn names the part the matches are seated in by its CAD name: {name, in?, parent?, along?}`) : h;
    }],
    ['along', v => oneOf(AXES, v) ? v : null, `${where}.along must be the world axis the parts' longest extent runs along: "x", "y" or "z"`],
    ['with', v => memberEntries(v, 'with', where, problems, join, takes, `${where}.with names the parts supplied already installed in a part (a plate's factory-pressed bearings), so it is taken where that part is worked or arrives: a base part ({part: {name, with}}) or a join input's part. It is the reverse form of a given that listed a part and the parts seated in it`, `${where}.with must be a non-empty list of name selectors, the parts supplied installed in each part it takes`, 'Each keeps, per part the selector takes, those seated in that part')],
    ['supplied', v => memberEntries(v, 'supplied', where, problems, join, takes, `${where}.supplied names the other members of a supplied assembly the part is one body of (a rail with its carriage, a fan, a driver board), which comes off and goes in whole, so it is taken where that part is worked or arrives: a base part ({part: {name, supplied}}) or a join input's part. It is the reverse form of a given that listed the members of one supplied piece`, `${where}.supplied must be a non-empty list of name selectors, the other members of the supplied assembly of each part it takes`, 'Each keeps, per part the selector takes, those connected to that part through touching members')],
  ], problems, join);
  const kinds = [out.name !== undefined || out.in !== undefined || out.parent !== undefined, out.position !== undefined, out.occ !== undefined].filter(Boolean).length;
  const filter = (['side', 'seatedIn', 'along'] as const).find(k => out[k] !== undefined);
  if (kinds !== 1) shape(problems, join, `${where} names parts in exactly one way: name (with optional in and parent), position, or occ`);
  else if (filter && (out.position !== undefined || out.occ !== undefined)) shape(problems, join, `${where}.${filter} filters a name selector (name, in, parent), not ${out.position !== undefined ? 'a position' : 'occurrence ids'}`);
  return out;
}
const normalizeWhen = (v: unknown, where: string, p: Problem[], j?: string): Record<string, string[]> | undefined =>
  isNonEmptyRecord(v, x => !!globList(x)) ? Object.fromEntries(Object.entries(v).map(([axis, x]) => [axis, globList(x) as string[]])) : shape(p, j, `${where} is {matrix axis: value or [values]}: the configurations the work is done in`) ?? undefined;

function normalizeHow(value: unknown, where: string, problems: Problem[], join?: string): How | null {
  const rec = checkObj(typeof value === 'string' ? { kind: value } : value, FIELDS.how, where, `${where} must be {kind: place|screw|stack|slide|path, ...}`, problems, join);
  if (!rec) return null;
  const kind = rec['kind'];
  if (!oneOf(HOW_KINDS, kind)) return shape(problems, join, `${where}.kind must be one of ${HOW_KINDS.join(', ')}`);
  const out: How = { kind };
  readFields<How>(rec, out, [
    ['spread', v => {
      const s = varOr(v, `${where}.spread`, (x): x is number => kind === 'stack' && isNonNegNum(x), `${where}.spread must be nonnegative millimetres on a stack`, problems, join);
      return kind !== 'stack' && isRecord(v) ? shape(problems, join, `${where}.spread must be nonnegative millimetres on a stack`) : kind === 'stack' ? s : null;
    }],
    ['align', v => normalizeWorkingFrame(v, where + '.align', problems, join)],
    ['rock', v => {
      const { coupled, slideIn, ...frame } = isRecord(v) ? v : { coupled: undefined, slideIn: undefined };
      const angleRef = isRecord(frame['angle']) ? normalizeVarRef(frame['angle'], where + '.rock.angle', problems, join) : null;
      const turned = normalizeWorkingFrame(isRecord(v) ? (angleRef ? { ...frame, angle: 1 } : frame) : v, where + '.rock', problems, join);
      const rock: Rock | null = turned ? { ...turned, ...(angleRef ? { angle: angleRef } : {}) } : null;
      checkRules(problems, join, [
        [coupled !== undefined && coupled !== true && coupled !== 'entry', `${where}.rock.coupled must be true or "entry", or left out for a turn after the part is lowered`],
        [(coupled === true || coupled === 'entry') && rock && typeof rock.angle === 'number' && Math.abs(rock.angle) >= 180, `${where}.rock: a coupled turn must stay under 180 degrees, its direction is ambiguous at a half turn: leave coupled out or turn less`],
        [slideIn !== undefined && slideIn !== true, `${where}.rock.slideIn must be true, or left out to turn at the seat`],
        [slideIn === true && coupled === true, `${where}.rock: a turn is coupled to the leg into the seat, or levelled before a flat slide in (slideIn), not both`],
        [coupled === 'entry' && (kind !== 'path' || !Array.isArray(rec['via']) || rec['via'].length < 2 || slideIn !== true), `${where}.rock: entry coupling needs a path with at least two explicit waypoints and slideIn: true`],
      ]);
      return rock ? { ...rock, ...(coupled === true || coupled === 'entry' ? { coupled } : {}), ...(slideIn === true ? { slideIn: true as const } : {}) } : null;
    }],
    ['dir', v => v],
    ['distance', v => varOr(v, `${where}.distance`, isFiniteNum, `${where}.distance must be a number of millimetres`, problems, join)],
    ['via', v => Array.isArray(v) ? v : null, `${where}.via must be seat-relative waypoints, optionally preceded by {from: "start", at: [x, y, z]} pickup offsets`],
    ['open', v => {
      if (!isRecord(v) || v['axis'] === undefined || v['through'] === undefined || !isFiniteNum(v['angle']) || v['angle'] === 0) return shape(problems, join, `${where}.open must be {axis: direction, through: selector of the hinge part the axis passes through, angle: degrees (not 0)}`);
      const through = normalizeSelector(v['through'], `${where}.open.through`, problems, join);
      return through ? { axis: v['axis'], through, angle: v['angle'] } : null;
    }],
    ['thread', v => isRecord(v) && isNonEmptyRecord(v, isPosNum) && hasOnlyKeys(v, ['pitch', 'length']) ? { ...v } : null, `${where}.thread is {pitch?, length?} in mm: what the part names or the CAD do not say about the thread this input turns in`],
  ], problems, join);
  return out;
}
function instanceChoice(value: Json, where: string, problems: Problem[], join?: string): { count?: number; in?: string[]; origin?: Selector } {
  const out: { count?: number; in?: string[]; origin?: Selector } = {};
  readFields(value, out, [
    ['count', posInt, `${where}.count is how many of the result's instances it takes, a positive integer`],
    ['in', globList, `${where}.in is a glob or a list of globs over the CAD subassemblies the instances sit in`],
    ['origin', v => normalizeSelector(v, `${where}.origin`, problems, join)],
  ], problems, join);
  checkRules(problems, join, [
    [value['origin'] !== undefined && (value['count'] !== undefined || value['in'] !== undefined), `${where}.origin binds the one instance that started from the part it names, count and in choose among several: use one or the other`],
    [value['filter'] !== undefined, `${where}.filter is retired: a result is taken by whole instances, with count (which ones is derived from the geometry) or in (the CAD subassemblies they sit in), never by occurrence ids`],
  ]);
  return out;
}
function normalizeRef(value: unknown, where: string, problems: Problem[], join?: string, binds = false): Ref | null {
  if (Array.isArray(value)) return shape(problems, join, `${where}: a base is one part reference or one result, a unit joins others as inputs with their own how`);
  if (isRecord(value) && 'result' in value) {
    if (!isNonEmptyStr(value['result'])) return shape(problems, join, `${where}.result must be a join id or a branch name`);
    if (value['merge'] !== undefined) shape(problems, join, `${where}.merge is retired: a base is one part or one unit, the others arrive into it as inputs with their own how`);
    unknownFields(value, ['result', 'count', 'in', 'origin', 'filter', 'merge'], where, problems, join);
    if (value['origin'] !== undefined && !binds) shape(problems, join, `${where}.origin binds the one instance a base or a result input takes, a camera or context reference does not take instances`);
    return { result: value['result'], ...instanceChoice(value, where, problems, join) };
  }
  const wrapped = isRecord(value) && 'part' in value;
  if (wrapped) unknownFields(value, ['part'], where, problems, join);
  const sel = normalizeSelector(wrapped ? value['part'] : value, wrapped ? where + '.part' : where, problems, join, { with: binds });
  return sel ? { part: sel } : null;
}

function normalizeInput(value: unknown, where: string, problems: Problem[], join?: string): Input | null {
  const rec = checkObj(value, FIELDS.input, where, `${where} must be an object {part|result|stack, how}`, problems, join, { label: `${where}.label is presentation: set-label`, repeat: `${where}.repeat: copies are the instances of one join, an attachment at another seat is its own arrival` }, ['filter']);
  if (!rec) return null;
  if (['part', 'result', 'stack'].filter(k => rec[k] !== undefined).length !== 1) return shape(problems, join, `${where} names exactly one of part, result or stack`);
  const how = rec['stack'] !== undefined ? (rec['how'] === undefined ? { kind: 'stack' as const } : normalizeHow(rec['how'], where + '.how', problems, join))
    : rec['how'] === undefined ? shape(problems, join, `${where}.how is required: how the input arrives (place, screw, slide or path)`) : normalizeHow(rec['how'], where + '.how', problems, join);
  if (rec['stack'] !== undefined && how && how.kind !== 'stack') shape(problems, join, `${where} is a stack, so its how is stack`);
  if (!how) return null;
  const out: Input = { how };
  readFields<Input>(rec, out, [
    ['leave', v => {
      const l = normalizeHow(v, where + '.leave', problems, join);
      return l && (l.kind === 'place' || l.kind === 'slide') && l.distance !== undefined && !l.open && !l.rock && !l.align ? l : shape(problems, join, `${where}.leave is a straight departure: place or slide with an explicit distance and without a turn`);
    }],
    ['carrier', v => normalizeSelector(v, `${where}.carrier`, problems, join)], ['screw', v => normalizeSelector(v, `${where}.screw`, problems, join)],
    ['axis', v => {
      if (!isRecord(v)) return shape(problems, join, where + '.axis needs {dir, through: {part, point}}');
      if (isVarRef(v['dir'])) return shape(problems, join, where + '.axis.dir is the part\'s own axis, written as it is: a shared direction is for approaches (how.dir and path moves)');
      unknownFields(v, ['dir', 'through'], where + '.axis', problems, join);
      const r = normalizeWorkingFrame({ axis: v['dir'], pivot: v['through'], angle: 1 }, where + '.axis', problems, join);
      return r ? { dir: v['dir'], through: r.pivot } : null;
    }],
    ['part', v => normalizeSelector(v, where + '.part', problems, join, { side: true, with: true })],
    ['result', nonEmpty, `${where}.result must be a join id or a branch name`],
    ['stack', v => {
      if (!Array.isArray(v) || v.length < 1) return shape(problems, join, `${where}.stack must list the pieces, the screw last`);
      const stack = v.map((item, i) => normalizeSelector(item, `${where}.stack[${i}]`, problems, join, { side: true })).filter((s): s is Selector => !!s);
      const sided = stack.findIndex(s => s.side !== undefined);
      if (sided >= 0 && rec['carrier'] === undefined && rec['axis'] === undefined) shape(problems, join, `${where}.stack[${sided}].side: a stack on a terminal screw takes the pieces on that screw's axis. Name the stack's carrier (carrier: selector) or its axis (axis: {dir, through}), then side keeps the pieces on one side of each instance's base part`);
      return stack;
    }],
  ], problems, join);
  if (rec['result'] !== undefined) Object.assign(out, instanceChoice(rec, where, problems, join));
  readFields<Input>(rec, out, [
    ['together', v => v === true], ['blind', v => v === true],
    ['held', v => v === 'threaded' && out.part !== undefined && how.kind === 'screw' ? 'threaded' : v === true && out.part !== undefined && how.kind !== 'screw' ? true : null, `${where}.held: true places a fastener without driving it; "threaded" drives a screw into a present thread without clamping future members`],
    ['short', v => typeof v !== 'number' || !(v > 0) || out.held || !['place', 'slide', 'path', 'stack'].includes(how.kind) || how.open || how.rock || how.align ? shape(problems, join, `${where}.short: a part or unit that goes in short of its seat by this many millimetres (a place, slide, path or stack input, not held, open, rocked or aligned), a later push drives it home`) : typeof how.distance === 'number' && !(how.distance > v) ? shape(problems, join, `${where}.short: it stops ${v} mm short of its seat, so how.distance (where its approach starts) must be farther out`) : v],
    ['fit', v => {
      const fit = checkObj(v, ['kind', 'into', 'maxRadialMm'], where + '.fit', `${where}.fit needs {kind, into, maxRadialMm?}`, problems, join);
      if (!fit) return null;
      const intoSel = normalizeSelector(fit['into'], where + '.fit.into', problems, join);
      const bound = fit['maxRadialMm'];
      if (!oneOf(FIT_KINDS, fit['kind'])) return shape(problems, join, where + '.fit.kind is heat-set, press, thread or clamp');
      if (bound !== undefined && (!isPosNum(bound) || bound > (fit['kind'] === 'clamp' ? 2 : 0.5))) return shape(problems, join, where + '.fit.maxRadialMm is positive, at most 0.5 mm for insertion fits or 2 mm for an explicitly declared clamp');
      return intoSel ? { kind: fit['kind'], into: intoSel, ...(typeof bound === 'number' ? { maxRadialMm: bound } : {}) } : null;
    }],
    ['threadedOnto', v => normalizeSelector(v, `${where}.threadedOnto`, problems, join)], ['threadedInto', v => normalizeSelector(v, `${where}.threadedInto`, problems, join)],
  ], problems, join);
  const baseBad = out.short !== undefined || !!out.part?.with || !!out.part?.supplied || !!how.align || !!how.rock || !!how.open, threads = rec['threadedOnto'] !== undefined || rec['threadedInto'] !== undefined;
  checkRules(problems, join, [
    [(rec['count'] !== undefined || rec['in'] !== undefined || rec['origin'] !== undefined) && out.result === undefined, `${where}: count, in and origin choose instances of a result input, a part input names its parts with its selector`],
    [how.kind === 'stack' && !out.stack, `${where}: a stack input lists its pieces in stack`],
    [(out.carrier || out.axis || out.screw) && !out.stack, `${where}: carrier, axis and terminal screw belong to a stack input`],
    [out.carrier && out.axis, `${where}: name the carrier or one physical axis`],
    [out.screw && !out.carrier && !out.axis, `${where}: an optional terminal screw needs an independent carrier or axis`],
    [(out.carrier || out.axis) && out.together, `${where}: a magazine feeds one piece at a time`],
    [how.rock && ((!out.part && out.result === undefined) || how.open || how.align || !['place', 'slide', 'path'].includes(how.kind)), `${where}: rock brings a loose part or a whole unit in held tilted, then turns it level, so it needs a place, slide or path input without open or align`],
    [how.open && out.result === undefined, `${where}: open holds a whole unit on its hinge while it arrives, so it needs a result input`],
    [how.align && (!out.part || how.open), `${where}: align turns a loose part clear of its receiver and needs a part input without open`],
    [out.result !== undefined && (how.kind === 'stack' || (how.kind === 'screw' && !threads)), `${where}: a unit arrives whole (place, slide or path, optionally open on its hinge), or turns as one piece on the thread it names (screw or path, with threadedInto or threadedOnto): its fasteners are inputs of their own`],
    [threads && out.result !== undefined && (baseBad || !['screw', 'path'].includes(how.kind) || (out.threadedOnto && out.threadedInto)), `${where}: a unit turns on one thread, threadedInto or threadedOnto, in a screw or path input without short, open, rock or alignment`],
    [rec['threadedOnto'] !== undefined && out.result === undefined && (baseBad || !out.part || how.kind !== 'screw' || out.held), `${where}.threadedOnto belongs to one loose screwed part, without held, short, supplied members or alignment`],
    [rec['threadedInto'] !== undefined && out.result === undefined && (baseBad || !out.part || !['screw', 'place'].includes(how.kind) || (how.kind === 'place' && !out.held) || out.threadedOnto), `${where}.threadedInto belongs to one headed screw, driven or held, without short, supplied members, alignment or threadedOnto`],
    [out.part?.with && (how.kind === 'screw' || out.held || how.align), `${where}.part.with: a part supplied with parts installed in it arrives with them as one rigid piece (place, slide or path, optionally rocked), not screwed, held or aligned`],
    [out.part?.supplied && (how.kind === 'screw' || out.held || how.align), `${where}.part.supplied: a supplied assembly arrives whole as one rigid piece (place, slide or path, optionally rocked), not screwed, held or aligned`],
  ]);
  return out;
}

function normalizeAcceptance(value: unknown): Acceptance | null {
  if (!isRecord(value) || !/^[a-f0-9]{64}$/.test(String(value['identity'])) || value['code'] !== 'SWEEP_COLLISION') return null;
  const words = (['reason', 'decision'] as const).flatMap(k => value[k] === undefined ? [] : [[k, typeof value[k] === 'string' ? value[k].trim() : ''] as const]);
  if (!words.length || words.some(([, t]) => !t) || !hasOnlyKeys(value, ['code', 'identity', 'reason', 'decision', 'mover', 'other', 'phase', 'at', 'extent', 'extentNote'])) return null;
  const out: Acceptance = { code: 'SWEEP_COLLISION', identity: String(value['identity']), ...Object.fromEntries(words) as { reason?: string; decision?: string } };
  for (const k of ['mover', 'other'] as const) if (value[k] !== undefined) {
    const o = value[k];
    if (!isRecord(o) || !hasOnlyKeys(o, ['occ', 'name', 'path']) || typeof o['occ'] !== 'string' || typeof o['name'] !== 'string' || (o['path'] !== undefined && typeof o['path'] !== 'string')) return null;
    out[k] = { occ: o['occ'], name: o['name'], ...(typeof o['path'] === 'string' ? { path: o['path'] } : {}) };
  }
  for (const k of ['phase', 'extentNote'] as const) if (value[k] !== undefined) {
    if (typeof value[k] !== 'string') return null;
    out[k] = value[k];
  }
  if (value['at'] !== undefined) {
    const at = value['at'];
    if (!isRecord(at) || !isFiniteNum(at['value']) || !oneOf(['mm', 'deg'] as const, at['unit']) || !hasOnlyKeys(at, ['value', 'unit'])) return null;
    out.at = { value: at['value'], unit: at['unit'] };
  }
  if (value['extent'] !== undefined) {
    if (value['extent'] !== null) return null;
    out.extent = null;
  }
  return out;
}

function normalizeContext(value: unknown, join: string | undefined, problems: Problem[]): InspectionContext | null {
  const rec = checkObj(value, FIELDS.context, 'context', 'context is {generator, region, choices?, standoff?, subjects?, reason}', problems, join);
  if (!rec) return null;
  const before = problems.length;
  const hasGen = rec['generator'] !== undefined;
  const cells = rec['buildCells'];
  const participants: ContextParticipant[] = [];
  const ids = new Set<string>();
  const gen = hasGen ? contextGenerator(rec['generator']) : null;
  let declared: ReturnType<NonNullable<typeof gen>['normalizeDeclared']> | null = null;
  if (hasGen) {
    if (!gen) {
      const known = registeredContextGeneratorIds();
      shape(problems, join, known.length
        ? `context.generator names a registered context generator (${known.join(', ')})`
        : 'context.generator names a registered context generator, none are loaded');
    } else {
      declared = gen.normalizeDeclared(rec);
      for (const m of declared.problems) shape(problems, join, m.startsWith('context.') ? m : 'context.' + m);
    }
  } else if (['region', 'choices', 'compare', 'standoff', 'subjects'].some(k => rec[k] !== undefined)) shape(problems, join, 'context generator fields need context.generator');
  if (cells !== undefined && !isNonEmptyRecord(cells, m => isNonEmptyRecord(m, v => v === 'need' || v === 'out'))) shape(problems, join, 'context.buildCells names native matrix cells with need or out');
  if (rec['participants'] !== undefined) {
    if (!Array.isArray(rec['participants']) || !rec['participants'].length) shape(problems, join, 'context.participants is a non-empty list of {id, source, offset?, clip?}');
    else for (const raw of rec['participants']) {
      const p = checkObj(raw, ['id', 'source', 'offset', 'clip'], 'context participant', 'context participant must be an object', problems, join);
      if (!p) continue;
      const pid = p['id'];
      if (typeof pid !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/.test(pid) || ids.has(pid)) {
        shape(problems, join, 'context participant id must be unique, 1 to 48 letters, digits, - or _');
        continue;
      }
      ids.add(pid);
      const source = normalizeRef(p['source'], `context.${pid}.source`, problems, join);
      const offset = p['offset'] !== undefined ? finiteVec3(p['offset']) : undefined;
      checkRules(problems, join, [
        [source && 'result' in source && Object.keys(source).some(k => k !== 'result'), 'context result borrows the whole result; use a part selector for a narrower view'],
        [p['offset'] !== undefined && !offset, `context.${pid}.offset contains three finite CAD mm values`],
        [p['clip'] !== undefined && typeof p['clip'] !== 'boolean', `context.${pid}.clip is a boolean`],
        [p['clip'] && !hasGen, `context.${pid}.clip needs the generated context region`],
      ]);
      if (source) participants.push({ id: pid, source, ...(offset ? { offset } : {}), ...(typeof p['clip'] === 'boolean' ? { clip: p['clip'] } : {}) });
    }
  }
  const choices = rec['choices'];
  const compare = rec['compare'];
  const subjects = rec['subjects'];
  const reason = nonEmptyString(rec['reason']);
  checkRules(problems, join, [
    [!hasGen && !participants.length, 'context needs a generator or read-only participants'],
    [choices !== undefined && !isNonEmptyRecord(choices, isNonEmptyStr), 'context.choices is {question id of the generator\'s tree: value code}'],
    [compare !== undefined && !isNonEmptyRecord(compare, isNonEmptyStr), 'context.compare is {host question id: the value code the compared build has}'],
    [subjects !== undefined && !isNonEmptyList(subjects, isNonEmptyStr), 'context.subjects is a non-empty list of generated roles'],
    [!reason, 'context.reason says what the scene shows it for (the source page)'],
  ]);
  if (problems.length > before) return null;
  return {
    ...(gen ? { generator: gen.id, ...(declared?.region !== undefined ? { region: declared.region } : {}) } : {}),
    ...(choices !== undefined ? { choices: { ...(choices as Record<string, string>) } } : {}), ...(compare !== undefined ? { compare: { ...(compare as Record<string, string>) } } : {}),
    ...(declared?.standoff !== undefined ? { standoff: declared.standoff } : {}), ...(subjects !== undefined ? { subjects: [...new Set(subjects as string[])] } : {}),
    ...(participants.length ? { participants } : {}), ...(cells !== undefined ? { buildCells: cells as SceneCells } : {}), reason: reason as string,
  };
}

function normalizeMotion(motion: unknown, problems: Problem[], id?: string): Motion | undefined {
  if (!isRecord(motion) || !oneOf(MOTION_KINDS, motion['kind'])) return shape(problems, id, 'motion must be translate, hinge, or turn with a physical pivot') ?? undefined;
  const kind = motion['kind'];
  unknownFields(motion, FIELDS.motion[kind], 'motion', problems, id);
  let out: Motion | undefined;
  if (kind === 'translate') {
    const local = typeof motion['dir'] === 'string' && motion['dir'].startsWith('part:');
    const through = motion['through'] !== undefined ? normalizeSelector(motion['through'], 'motion.through', problems, id) : null;
    checkRules(problems, id, [
      [isVarRef(motion['dir']), 'motion.dir is written as it is: a shared direction is for approaches (how.dir and path moves)'],
      [local && !through, 'a part: direction names the part of each moving body whose own frame it is in: through'],
      [!local && motion['through'] !== undefined, 'motion.through names the part whose own frame a part: direction is in'],
    ]);
    const distance = isRecord(motion['distance']) ? normalizeVarRef(motion['distance'], 'motion.distance', problems, id) : typeof motion['distance'] === 'number' ? motion['distance'] : undefined;
    out = { kind: 'translate', dir: motion['dir'], ...(distance !== undefined && distance !== null ? { distance } : {}), ...(local && through ? { through } : {}) };
  } else if (kind === 'turn') {
    const frame = normalizeWorkingFrame({ axis: motion['axis'], pivot: motion['pivot'], angle: motion['angle'] }, 'motion', problems, id);
    if (frame) out = { kind: 'turn', ...frame };
  } else {
    const through = motion['through'] !== undefined ? normalizeSelector(motion['through'], 'motion.through', problems, id) : null;
    checkRules(problems, id, [[!through, 'a hinge motion names through: the pin or knuckle of the unit its axis passes through'], [!isFiniteNum(motion['angle']) || motion['angle'] === 0, 'a hinge motion turns by angle: degrees, not 0']]);
    if (through && typeof motion['angle'] === 'number') out = { kind: 'hinge', axis: motion['axis'], through, angle: motion['angle'] };
  }
  if (motion['when'] !== undefined && out) {
    const when = normalizeWhen(motion['when'], 'motion.when', problems, id);
    if (when) out.when = when;
  }
  return out;
}

export function normalizeJoin(value: unknown, problems: Problem[]): Join | null {
  if (!isRecord(value)) return shape(problems, undefined, 'a join must be an object');
  const id = typeof value['id'] === 'string' ? value['id'] : undefined;
  for (const [f, place] of Object.entries(RETIRED_FIELDS)) if (value[f] !== undefined) shape(problems, id, `${f} is not part of a join: ${place}`);
  unknownFields(value, FIELDS.join, `join ${id ?? '(new)'}`, problems, id, Object.keys(RETIRED_FIELDS));
  const rawVerb = value['verb'] ?? 'join';
  if (!oneOf(VERBS, rawVerb)) return shape(problems, id, `verb must be one of ${VERBS.join(', ')}`);
  const verb: Verb = rawVerb, out: Join = { id: id ?? '', verb };
  if (id !== undefined && !/^[A-Za-z0-9_-]{1,48}$/.test(id)) shape(problems, id, `join id ${id} must be 1 to 48 letters, digits, - or _`);
  const approach = (raw: unknown, where: string): How | null => {
    const how = normalizeHow(raw, where, problems, id);
    if (how && (!['place', 'slide', 'path'].includes(how.kind) || how.open || how.align)) return shape(problems, id, `${where}: a given waits at the start of a place, slide or path approach, optionally rocked: never opened on a hinge or aligned`);
    return how && how.kind !== 'path' && !(how.dir !== undefined && (isVarRef(how.distance) || (how.distance ?? 0) > 0)) ? shape(problems, id, `${where}: a given waits at an authored start: a dir and a positive distance, or a path`) : how;
  };
  readFields<Join>(value, out, [
    ['workingFrame', raw => {
      const hasOff = isRecord(raw) && raw['offset'] !== undefined;
      const { offset: rawOff, ...turn } = hasOff ? raw : { offset: undefined };
      const offset = hasOff ? finiteVec3(rawOff) : null;
      if (hasOff && !offset) return shape(problems, id, 'workingFrame.offset is a finite displacement [x,y,z] in CAD millimetres');
      if (offset && !Object.keys(turn).length) return { offset };
      const frame = normalizeWorkingFrame(hasOff ? turn : raw, 'workingFrame', problems, id, true);
      return frame ? (offset ? { ...frame, offset } : frame) : null;
    }],
    ['base', v => normalizeRef(v, 'base', problems, id, true)],
    ['parts', v => Array.isArray(v) && v.length ? v.map((item, i) => normalizeSelector(item, `parts[${i}]`, problems, id, { side: !!out.base })).filter((s): s is Selector => !!s) : shape(problems, id, 'parts must be a non-empty list of selectors')],
    ['inputs', v => Array.isArray(v) ? v.map((item, i) => normalizeInput(item, `inputs[${i}]`, problems, id)).filter((s): s is Input => !!s) : shape(problems, id, 'inputs must be a list')],
    ['motion', v => normalizeMotion(v, problems, id)],
    ['distance', v => verb !== 'unscrew' && verb !== 'retighten' ? shape(problems, id, 'distance is how far an unscrew backs its fasteners out, or a retighten drives them home') : typeof v === 'number' && v > 0 ? v : shape(problems, id, 'distance must be a positive number of millimetres')],
    ['operations', ops => {
      if (verb !== 'prepare' && verb !== 'inspect') return shape(problems, id, 'operations belong to a prepare (stationary work on its unit) or an inspect (faces it points out)');
      if (!Array.isArray(ops) || !ops.length) return shape(problems, id, 'operations is a non-empty list of {id, faces: [{part, groups}], when?}');
      const ids = new Set<string>(), list: PrepareOperation[] = [];
      ops.forEach((op, k) => {
        const where = `operations[${k}]`;
        if (!isRecord(op) || typeof op['id'] !== 'string' || !/^[A-Za-z0-9_-]{1,60}$/.test(op['id']) || ids.has(op['id']) || !Array.isArray(op['faces']) || !op['faces'].length) {
          shape(problems, id, `${where} needs a unique id (letters, digits, - or _) and faces: [{part, groups: [face group ids]}]`);
          return;
        }
        unknownFields(op, ['id', 'faces', 'when', 'through'], where, problems, id);
        ids.add(op['id']);
        const faces = (op['faces'] as unknown[]).flatMap((f, i) => {
          const part = isRecord(f) ? normalizeSelector(f['part'], `${where}.faces[${i}].part`, problems, id) : null;
          const groups = isRecord(f) ? globList(f['groups']) : null;
          return part && groups ? [{ part, groups }] : (shape(problems, id, `${where}.faces[${i}] is {part: selector, groups: [face group ids]}`), []);
        });
        const when = op['when'] !== undefined ? normalizeWhen(op['when'], `${where}.when`, problems, id) : undefined;
        const t = op['through'];
        const tr = isRecord(t) ? nonEmptyString(t['reason']) : null;
        const through = t === undefined ? undefined : isRecord(t) && tr && hasOnlyKeys(t, ['reason']) ? { reason: tr } : shape(problems, id, `${where}.through is {reason}: why its faces are drawn through the part that hides them`) ?? undefined;
        list.push({ id: op['id'], faces, ...(when ? { when } : {}), ...(through ? { through } : {}) });
      });
      return list;
    }],
    ['context', v => {
      const ctx = normalizeContext(v, id, problems);
      return verb !== 'prepare' && verb !== 'inspect' && !IN_UNIT.includes(verb) ? shape(problems, id, 'context belongs to a prepare, an inspect or a move in a unit (actuate, unscrew, retighten, push): what its scene shows beside the unit') : ctx;
    }],
    ['how', raw => {
      if (verb !== 'given') return shape(problems, id, 'how belongs to a given: the approach its parts wait at the start of, until a push drives them home along it');
      if (out.workingFrame) return shape(problems, id, 'a given waits at the start of its approach, or is worked on turned in its working frame: not both');
      if (!Array.isArray(raw)) return approach(raw, 'how');
      const own = raw.map((entry, i): Approach | null => {
        const e = checkObj(entry, ['part', 'how'], `how[${i}]`, `how[${i}] is {part: a part of the body, how: its approach}`, problems, id);
        if (!e) return null;
        const part = normalizeSelector(e['part'], `how[${i}].part`, problems, id);
        const how = approach(e['how'], `how[${i}].how`);
        return part && how ? { part, how } : null;
      });
      return !own.length ? shape(problems, id, 'how lists the approach of each body that waits: {part, how}') : own.every((a): a is Approach => !!a) ? own : null;
    }],
    ['returns', v => verb !== 'actuate' ? shape(problems, id, 'returns is for an actuate (a motion that goes back), not a ' + verb) : v === true],
    ['descriptor', v => verb !== 'smart' ? shape(problems, id, 'descriptor belongs to a smart object (verb smart)') : trimmedField(v, 'descriptor must be a non-empty string', problems, id)],
    ['initial', v => verb !== 'smart' ? shape(problems, id, 'initial belongs to a smart object (verb smart)') : trimmedField(v, 'initial must be a non-empty string', problems, id)],
    ['sets', v => !['state', 'join', 'actuate', 'push'].includes(verb) ? shape(problems, id, 'sets belongs to a state join, or a join, actuate or push that moves parts as it changes a smart object') : isNonEmptyRecord(v, x => !!nonEmptyString(x)) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x).trim()])) : shape(problems, id, 'sets is {<smart join id>: <state>}: the state each smart object is put in')],
    ['name', nonEmptyString, 'name must be a non-empty string'], ['chapter', nonEmptyString, 'chapter must be a non-empty string'],
    ['initialVisible', v => verb === 'smart' && v === true && !!out.chapter ? true : null, 'initialVisible is true on a smart declaration with a chapter'],
    ['walk', w => {
      if (w === 'early') return 'early';
      if (isRecord(w)) {
        const target = nonEmptyString(w['after']), scope = w['scope'];
        if (target && hasOnlyKeys(w, ['after', 'scope']) && (scope === undefined || scope === 'step')) return { after: target, ...(scope === 'step' ? { scope: 'step' } : {}) };
      }
      return shape(problems, id, 'walk is early, {after: <join id>} for a whole branch, or {after: <join id>, scope: step} for an individual step in the same chapter');
    }],
  ], problems, id);
  if (value['rests'] === null) out.rests = null;
  else if (value['rests'] !== undefined) {
    const r = value['rests'], reason = isRecord(r) ? nonEmptyString(r['reason']) : null;
    if (isRecord(r) && r['hand'] !== undefined) {
      const vf = restFace(r['viewFace']);
      if (r['hand'] !== true || !hasOnlyKeys(r, ['hand', 'reason', 'viewFace']) || !reason || (r['viewFace'] !== undefined && !vf)) shape(problems, id, 'rests {hand: true, reason} declares held work with no bench underneath. Optional viewFace chooses the displayed up direction, not a supporting face');
      else out.rests = { hand: true, reason, ...(vf ? { viewFace: vf } : {}) };
    } else if (isRecord(r) && isRecord(r['face'])) {
      unknownFields(r, ['face', 'reason'], 'rests', problems, id);
      const ref = normalizeVarRef(r['face'], 'rests.face', problems, id);
      if (ref) out.rests = { face: ref, reason: typeof r['reason'] === 'string' ? r['reason'].trim() : '' };
    } else {
      const face = isRecord(r) ? restFace(r['face']) : null;
      if (!isRecord(r) || !hasOnlyKeys(r, ['face', 'reason']) || !face || !reason) shape(problems, id, `rests is {face, reason}: the face of the unit that rests on the bench (${REST_FACES.join(', ')}) and why, {face: {var: name}} for a shared ground, or {hand: true, reason} for a small unit with no stable face held in the hand`);
      else out.rests = { face, reason };
    }
  }
  readFields<Join>(value, out, [
    ['source', v => oneOf(SOURCES, v) ? v : null, 'source must be maintainer, connection-inferred, proposed or placeholder'],
    ['intent', v => {
      const intent = checkObj(v, ['reason', 'notes', 'decisions', 'acceptances'], 'intent', 'intent must be {reason?, notes?, acceptances?}', problems, id);
      if (!intent) return null;
      const res: NonNullable<Join['intent']> = {};
      readFields(intent, res, [
        ['reason', asStr, 'intent.reason must be a string'], ['notes', asStr, 'intent.notes must be a string'],
        ['decisions', d => Array.isArray(d) && d.every(x => !!nonEmptyString(x)) ? [...new Set(d as string[])] : null, 'intent.decisions, kept from stored joins, is a list of strings'],
        ['acceptances', a => {
          const items = Array.isArray(a) ? a.map(normalizeAcceptance) : null;
          return items && items.every(Boolean) ? items : null;
        }, 'intent.acceptances are {code: SWEEP_COLLISION, identity (of the exact finding), reason (why it is by design, in plain words)}, with the readable fields of that finding the write fills in. Geometry gaps cannot be accepted'],
      ], problems, id);
      return res;
    }],
  ], problems, id);
  const needBase = NEEDS_BASE.has(verb);
  const needInputs = NEEDS_INPUTS.has(verb);
  const needParts = NEEDS_PARTS.has(verb);
  const partBase = !!out.base && !('result' in out.base);
  checkRules(problems, id, [
    [needBase && !out.base, `a ${verb} needs base: the part or unit it works on`],
    [(verb === 'inspect' || verb === 'state') && partBase, `${verb === 'inspect' ? 'an inspect works on a unit' : 'a state join changes its smart objects on a unit'} as one of its joins left it, base: {result: <join id>} (placed in that unit's chain), or without a base ${verb === 'inspect' ? 'shows its parts on the bench' : 'keeps the scene before it'}: a part base would start a unit nothing builds`],
    [!needBase && out.base && verb !== 'inspect' && verb !== 'state', `a ${verb} has no base`],
    [needInputs && !out.inputs?.length, 'a join needs at least one input: what arrives onto the base'],
    [!needInputs && out.inputs, `a ${verb} has no inputs`],
    [needParts && !out.parts?.length && !(verb === 'inspect' && out.context) && verb !== 'given', `a ${verb} lists its parts`],
    [!needParts && out.parts && verb !== 'actuate', `a ${verb} has no parts list`],
    [verb === 'actuate' && !out.motion, 'an actuate needs motion'],
    [verb === 'prepare' && !out.operations?.length, 'a prepare names its operations: the faces it works on'],
    [verb === 'smart' && (!out.descriptor || !out.initial), 'a smart object names its descriptor and the state it starts in (initial)'],
    [verb === 'state' && !out.sets, 'a state join names the states it sets: sets {<smart join id>: <state>}'],
    [verb !== 'tool' && out.inputs?.some(i => i.leave), 'leave describes only the departure of a temporary tool input'],
    [verb === 'tool' && out.inputs?.some(i => !i.part || i.stack || i.held), 'a tool stands in for parts: each input names the parts {part: ...} it stands in for and how the stand-ins go in, no results, stacks or held fasteners'],
    [verb === 'tool' && out.inputs?.some(i => i.part?.with), "a tool's stand-ins are render-only, one per part it stands in for: a part input of a tool names no parts installed in it (with)"],
    [verb === 'tool' && out.inputs?.some(i => i.part?.supplied), "a tool's stand-ins are render-only, one per part it stands in for: a part input of a tool names no supplied assembly it is one body of (supplied)"],
    [verb === 'actuate' && partBase, 'an actuate moves a unit: its base is {result: ...}'],
    [verb === 'push' && partBase, 'a push drives parts that went in short home in their unit: its base is {result: ...} and parts names them'],
    [(verb === 'unscrew' || verb === 'retighten') && partBase, `a ${verb} works on fasteners joined in a unit: its base is {result: ...} and parts names them`],
    [verb !== 'actuate' && out.motion, 'only an actuate has motion'],
    [(verb === 'given' || verb === 'reference' || verb === 'smart') && out.walk, `a ${verb} has no walk`],
    [(verb === 'given' || verb === 'reference') && out.rests, `a ${verb} adds no step: it has no rest face`],
  ]);
  return out;
}

const REST_ID = 'rest';
const REST_ROOT = '\u0000rest';
const withRests = new WeakMap<object, object>();
export const isRest = (join: Pick<Join, 'verb' | 'parts'> | undefined): boolean => join?.verb === 'given' && !join.parts?.length;
export const restJoinOf = (graph: Pick<Graph, 'joins'>): Join | null => graph.joins.find(isRest) ?? (graph.joins.some(j => j.id === REST_ID) ? null : { id: REST_ID, verb: 'given' });
const restIsImplicit = (graph: Pick<Graph, 'joins'>): boolean => !graph.joins.some(j => isRest(j) || j.id === REST_ID);
const namesResult = (graph: Pick<Graph, 'joins'> & Partial<Pick<Graph, 'presentation'>>, id: string): boolean =>
  graph.joins.some(j => resultUses(j).some(u => u.result === id) || (j.context?.participants ?? []).some(p => 'result' in p.source && p.source.result === id))
  || (!!graph.presentation && Object.keys(graph.presentation.steps ?? {}).some(step => focusUses({ presentation: graph.presentation as Presentation }, step).includes(id)));
export function withRest<G extends Pick<Graph, 'joins'> & Partial<Pick<Graph, 'presentation'>>>(graph: G): G {
  if (!restIsImplicit(graph)) return graph;
  const known = withRests.get(graph);
  if (known) return known as G;
  if (!namesResult(graph, REST_ID)) return graph;
  const out: G = { ...graph, joins: [{ id: REST_ID, verb: 'given' }, ...graph.joins] };
  withRests.set(graph, out);
  withRests.set(out, out);
  return out;
}
export const buildsUnit = (join: Join): boolean => !!join.base;
export const withRestWritten = <G extends Pick<Graph, 'joins'>>(graph: G): G => restIsImplicit(graph) ? { ...graph, joins: [{ id: REST_ID, verb: 'given' }, ...graph.joins] } : graph;

function preinstalledForm(join: Join): string | null {
  const seated = (join.parts ?? []).filter(p => p.seatedIn);
  const holder = seated[0]?.seatedIn;
  return holder ? JSON.stringify({ part: { ...holder, with: seated.filter(p => JSON.stringify(p.seatedIn) === JSON.stringify(holder)).map(({ seatedIn: _, ...e }) => e) } }) : null;
}
export function reverseAuthoringProblems(graph: Pick<Graph, 'joins'>, suppliedForm: (join: Join) => string[] = () => []): Problem[] {
  const { rest, byId, givens, ends } = forwardConstructs(graph);
  return [
    ...givens.map(join => {
      const pre = preinstalledForm(join), sup = pre ? [] : suppliedForm(join);
      return {
        code: 'REVERSE_AUTHORING_REQUIRED', join: join.id, message: `${join.id} is a given that lists its parts, which starts the guide from loose parts: leave them in the rest of the machine and take them off it`,
        alternatives: [
          `drop ${join.id}: its parts stay in the rest of the machine (${rest}), where no join takes them`,
          pre ? `base the joins that used ${join.id} on the part with the parts supplied installed in it, which stay in its unit through later work and installation (${pre}), or on the rest ({"result": "${rest}"}), each taking off what comes off it` : `base the joins that used ${join.id} on the rest ({"result": "${rest}"}) or on the part ({"part": ...}), each taking off what comes off it`,
          ...(sup.length ? [`its parts are one supplied assembly, which comes off and goes in whole: base the joins that used ${join.id} on it, or bring it in as one input, as one of its parts with the others named in supplied, so they stay one rigid piece through later work and installation: ${sup.join(' or, for the other variant the configurations hold, ')}`] : []),
        ],
      };
    }),
    ...ends.map(({ join, root }) => {
      const start = byId.get(root);
      const from = !start ? root : start.base && 'part' in start.base ? `the loose part its chain starts from (${start.id} takes its base from a part)` : `${start.id}, a ${start.verb} its chain starts from`;
      return {
        code: 'REVERSE_AUTHORING_REQUIRED', join: join.id, message: `${join.id} is built from loose parts that never come off the assembled machine: its unit starts from ${from}, and no join takes it back into the rest of the machine (${rest})`,
        alternatives: [
          `take it off the rest: base the first join of its chain${start && start.id !== join.id ? ` (${start.id})` : ''} on {"result": "${rest}"}, its inputs what comes off it`,
          `or install its finished unit into a chain off the rest: a join on {"result": "${rest}"} (or a join that continues one) with the input {"result": "${join.id}"}`,
        ],
      };
    }),
  ];
}
function forwardConstructs(graph: Pick<Graph, 'joins'>): { rest: string; byId: Map<string, Join>; givens: Join[]; disconnected: Join[]; ends: { join: Join; root: string }[] } {
  const restJoin = restJoinOf(graph);
  const rest = restJoin?.id ?? REST_ID;
  const givens = graph.joins.filter(j => j.verb === 'given' && !!j.parts?.length);
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const restIds = new Set([...(restJoin ? [restJoin.id] : []), ...graph.joins.filter(isRest).map(j => j.id)]);
  const rootOf = (join: Join): string | null => {
    for (let at: Join | undefined = join, seen = new Set<string>(); at && !seen.has(at.id); at = byId.get(continues(at) ?? '')) {
      seen.add(at.id);
      const base = continues(at);
      if (base === null) return at.id;
      if (restIds.has(base)) return REST_ROOT;
    }
    return null;
  };
  const units = graph.joins.filter(buildsUnit);
  const roots = new Map(units.map(j => [j.id, rootOf(j)]));
  const connected = new Set(units.filter(j => roots.get(j.id) === REST_ROOT).map(j => j.id));
  for (const queue = [...connected]; queue.length;) {
    const join = byId.get(queue.pop() as string);
    if (join) for (const u of resultUses(join)) if (!connected.has(u.result) && byId.has(u.result)) {
      connected.add(u.result);
      queue.push(u.result);
    }
  }
  const taken = new Set(graph.joins.flatMap(j => resultUses(j).map(u => u.result)));
  const disconnected: Join[] = [];
  const ends: { join: Join; root: string }[] = [];
  for (const join of units) {
    const root = roots.get(join.id);
    if (!connected.has(join.id) && root != null) {
      disconnected.push(join);
      if (!taken.has(join.id)) ends.push({ join, root });
    }
  }
  return { rest, byId, givens, disconnected, ends };
}
export function forwardIdentities(graph: Pick<Graph, 'joins'>): ForwardIdentity[] {
  const { byId, givens, disconnected, ends } = forwardConstructs(graph);
  const endOf = new Map<string, string>();
  const takers = new Map<string, string[]>();
  const ended = new Set(ends.map(e => e.join.id));
  for (const j of graph.joins) for (const u of resultUses(j)) pushTo(takers, u.result, j.id);
  for (const join of disconnected) for (let at: string | undefined = join.id, seen = new Set<string>(); at && !seen.has(at); at = (takers.get(at) ?? []).find(id => byId.has(id))) {
    seen.add(at);
    if (ended.has(at)) {
      endOf.set(join.id, at);
      break;
    }
  }
  return [
    ...givens.map(join => ({ identity: `given|${join.id}`, join: join.id, what: `the given ${join.id}` })),
    ...disconnected.flatMap(join => {
      const end = endOf.get(join.id);
      return end ? [{ identity: `chain|${join.id}`, join: end, what: `the join ${join.id} in a chain that never comes off the assembled machine` }] : [];
    }),
  ];
}

export const baseRefs = (join: Join): Ref[] => join.base ? [join.base] : [];
export const continues = (join: Join): string | null => join.base && 'result' in join.base ? join.base.result : null;
export function resultUses(join: Join): { result: string; role: 'base' | 'input'; index: number; choice: boolean }[] {
  const hasChoice = (x: { count?: unknown; in?: unknown; origin?: unknown }): boolean => x.count !== undefined || x.in !== undefined || x.origin !== undefined;
  return [
    ...(join.base && 'result' in join.base ? [{ result: join.base.result, role: 'base' as const, index: -1, choice: hasChoice(join.base) }] : []),
    ...(join.inputs ?? []).flatMap((input, i) => input.result !== undefined ? [{ result: input.result, role: 'input' as const, index: i, choice: hasChoice(input) }] : []),
  ];
}
export function nextJoinId(graph: Graph): string {
  const used = new Set(graph.joins.map(j => j.id));
  let n = graph.joins.length + 1;
  while (used.has('j' + n)) n++;
  return 'j' + n;
}
const compiledGlobs = new Map<string, RegExp>();
export const globMatch = (pattern: string, text: string): boolean =>
  into(compiledGlobs, pattern, () => new RegExp('^' + pattern.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')).test(text.toLowerCase());
const focusUses = (graph: Pick<Graph, 'presentation'>, id: string): string[] => {
  const c = presentationOf(graph, id).camera;
  return [...(c?.focus ?? []), ...(c?.cover?.focus ?? []), ...Object.values(c?.heads ?? {}).flatMap(h => h.focus ?? [])].flatMap(r => 'result' in r ? [r.result] : []);
};
export function presentationReferences(graph: Pick<Graph, 'presentation'>): { from: string; join: string }[] {
  const out: { from: string; join: string }[] = [];
  for (const [id, step] of Object.entries(graph.presentation?.steps ?? {})) {
    out.push({ from: `presentation.steps.${id}`, join: id }, ...focusUses(graph, id).map(join => ({ from: `presentation.steps.${id}.camera`, join })));
    if (step.camera?.orientationLink) out.push({ from: `presentation.steps.${id}.camera.orientationLink`, join: step.camera.orientationLink.join });
  }
  for (const [name, chapter] of Object.entries(graph.presentation?.chapters ?? {})) for (const choice of coverChoices(chapter.cover)) out.push({ from: `presentation.chapters.${name}.cover`, join: choice.join });
  return out;
}
export function physicalOf(graph: Graph): Json {
  const teaching = Object.fromEntries(Object.entries(graph.presentation?.steps ?? {}).flatMap(([id, s]) => s.teaching ? [[id, s.teaching]] : []));
  return { dataset: graph.dataset, positions: graph.positions, joins: graph.joins.map(({ intent: _i, ...r }) => r.rests ? { ...r, rests: heldInHand(r.rests) ? { hand: true } : { face: r.rests.face } } : r), teaching, ...(graph.covers ? { covers: graph.covers } : {}) };
}
