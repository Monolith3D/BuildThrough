import type { CameraDirection, GizmoFace } from '../../core/gizmo-views.ts';
import { GIZMO_FACES, authoredGizmoView } from '../../core/gizmo-views.ts';
import { GIZMO_VIEW_SYNTAX, normalizeCameraView } from './views.ts';
import { isPhaseName } from '../../core/primitives.js';
import type { PhaseName } from '../../core/primitives.js';
import { FRAME_CONTEXT_GENERATOR, frameContextRegionProblems, frameContextStandoffProblems } from '../../core/frame-context.js';
import type { FrameContextRegion } from '../../core/frame-context.js';
import type { SceneCells } from '../../core/scene-assets.ts';
import type { PanelRole } from '../../core/frame-model.js';
import { parseDirection } from './vec.ts';
import type { Vec3 } from './vec.ts';

export const GRAPH_FORMAT = 'monolith-join-graph-v2';
export const GRAPH_FORMAT_V1 = 'monolith-join-graph-v1';
const VERBS = ['join', 'given', 'reference', 'actuate', 'unscrew', 'retighten', 'prepare', 'inspect', 'smart', 'state', 'tool', 'push'] as const;
type Verb = typeof VERBS[number];
const HOW_KINDS = ['place', 'screw', 'stack', 'slide', 'path'] as const;
type HowKind = typeof HOW_KINDS[number];
export const REST_FACES: readonly GizmoFace[] = GIZMO_FACES.map(f => f.label);

export interface Selector {
  name?: string
  in?: string[]
  parent?: string
  position?: string
  occ?: string[]
  count?: number
  side?: string
  seatedIn?: Selector
  along?: Axis
  with?: Selector[]
  supplied?: Selector[]
}
export const SUPPLIED_TOUCH_MM = 0.1;
export const AXES = ['x', 'y', 'z'] as const;
export type Axis = typeof AXES[number];
interface ResultRef { result: string; count?: number; in?: string[]; origin?: Selector }
export type Ref = { part: Selector } | ResultRef
export interface Hinge { axis: unknown; through: Selector; angle: number }
export type Pivot = { part: Selector } & (
  { point: [number, number, number]; at?: never } |
  { at: [number, number, number]; point?: never }
)
export interface WorkingFrame { axis: unknown; pivot: Pivot; angle: number }
type BenchFrame = (WorkingFrame & {offset?:Vec3}) | {offset:Vec3;axis?:never;pivot?:never;angle?:never};
export interface Rock extends Omit<WorkingFrame, 'angle'> { angle: number | VarRef; coupled?: true | 'entry'; slideIn?: true }
export const STACK_SPREAD_MM = 12;

const VAR_TYPES = ['distance', 'spread', 'view', 'zoom', 'ground', 'spacing', 'plane', 'angle', 'direction'] as const;
export type VarType = typeof VAR_TYPES[number];
const MIRROR_PLANES = ['YZ', 'XZ', 'XY'] as const;
export type MirrorPlane = typeof MIRROR_PLANES[number];
export interface Var { type: VarType; value: number | string; why: string; from?: string }
export interface VarRef { var: string; mirror?: MirrorPlane | VarRef }
export const isVarRef = (value: unknown): value is VarRef => !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { var?: unknown }).var === 'string';
export const literalOf = <T>(value: T | VarRef | undefined): T | undefined => (isVarRef(value) ? undefined : value);

export interface How {
  kind: HowKind
  dir?: unknown
  distance?: number | VarRef
  spread?: number | VarRef
  via?: unknown[]
  open?: Hinge
  align?: WorkingFrame
  rock?: Rock
}
export interface Fit { kind: 'heat-set' | 'press' | 'thread' | 'clamp'; into: Selector; maxRadialMm?: number }
export interface Input {
  fit?: Fit
  part?: Selector
  result?: string
  count?: number
  in?: string[]
  origin?: Selector
  stack?: Selector[]
  carrier?: Selector
  axis?: {dir:unknown;through:Pivot}
  screw?: Selector
  how: How
  leave?: How
  together?: boolean
  blind?: boolean
  held?: boolean | 'threaded'
  threadedOnto?: Selector
  threadedInto?: Selector
  short?: number
}
export interface Motion { when?: Record<string, string[]>; kind: 'translate' | 'hinge' | 'turn'; dir?: unknown; distance?: number | VarRef; axis?: unknown; through?: Selector; pivot?: Pivot; angle?: number }
interface PrepareOperation { id: string; faces: { part: Selector; groups: string[] }[]; when?: Record<string, string[]>; through?: { reason: string } }
interface InspectionContext {
  generator?: typeof FRAME_CONTEXT_GENERATOR
  region?: FrameContextRegion
  choices?: Record<string, string>
  compare?: Record<string, string>
  standoff?: Partial<Record<PanelRole, number>>
  subjects?: string[]
  buildCells?: SceneCells
  participants?: ContextParticipant[]
  reason: string
}
interface ContextParticipant { id: string; source: Ref; offset?: [number, number, number]; clip?: boolean }
type Rests = FaceRests | HandRests
interface FaceRests { face: GizmoFace | VarRef; reason: string; hand?: undefined }
interface HandRests { hand: true; reason: string; face?: undefined; viewFace?: GizmoFace }
export const heldInHand = (rests: Rests | null | undefined): rests is HandRests => !!rests && rests.hand === true;
export interface Approach { part: Selector; how: How }
interface OccName { occ: string; name: string; path?: string }
export interface Acceptance { identity: string; reason?: string; decision?: string; code: 'SWEEP_COLLISION'; mover?: OccName; other?: OccName; phase?: string; at?: { value: number; unit: 'mm' | 'deg' }; extent?: null; extentNote?: string }
export interface Join {
  id: string
  verb: Verb
  base?: Ref
  parts?: Selector[]
  inputs?: Input[]
  motion?: Motion
  returns?: boolean
  name?: string
  chapter?: string
  walk?: 'early' | { after: string; scope?: 'step' }
  distance?: number
  operations?: PrepareOperation[]
  context?: InspectionContext
  how?: How | Approach[]
  workingFrame?: BenchFrame
  descriptor?: string
  initial?: string
  initialVisible?: true
  sets?: Record<string, string>
  rests?: Rests | null
  source?: 'maintainer' | 'connection-inferred' | 'proposed' | 'placeholder'
  intent?: { reason?: string; notes?: string; decisions?: string[]; acceptances?: Acceptance[] }
}

export interface Camera {
  view?: CameraDirection | VarRef; zoom?: number | VarRef;
  focus?: Ref[] | null
  orientationLink?: { join: string; transform: 'identity' | 'mirror-yz' }
  cover?: Pick<Camera, 'view' | 'zoom' | 'focus'>
  projection?: 'orthographic' | 'perspective'
  protected?: string
  reason?: string
  heads?: Record<string, HeadCamera>
}
export interface HeadCamera { view?: CameraDirection | VarRef; zoom?: number | VarRef; focus?: Ref[]; reason: string }
type CoverChoice = string | { join: string; scene: 'copies' };
export interface ChapterCamera { camera?: Omit<Camera, 'cover'>; cover?: CoverChoice | CoverChoice[] }
export const coverChoices = (cover: ChapterCamera['cover']): {join:string; scene:'taught'|'copies'}[] => (cover === undefined ? [] : Array.isArray(cover) ? cover : [cover]).map(choice => typeof choice === 'string' ? {join:choice,scene:'taught'} : choice);
export interface Teaching {
  feed?: Record<string, number>
  batches: number[][]; concurrent?: number[][]
  magazine?: false
  stops?: true
  copies?: false
}
export function labelKey(value: unknown): string | null {
  if(value==='motion')return 'motion';
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const match = /^(?:(batch|concurrent):)?(\d+)$/.exec(String(value));
  if (!match || !Number.isSafeInteger(Number(match[2]))) return null;
  return `${match[1] ? match[1] + ':' : ''}${Number(match[2])}`;
}
export interface StepPresentation {
  title?: string; heads?: string[]; classes?: string[]; copies?: string; body?: string; camera?: Camera; teaching?: Teaching; labels?: Record<string, string>
  phase?: PhaseName
  continues?: string
  spacing?: number | VarRef
  layout?: { offset: Vec3; rowOffset: Vec3; columns: number }
}
interface Presentation {
  title?: string
  home?: string
  chapters?: Record<string, ChapterCamera>
  chapterOrder?: string[]
  steps?: Record<string, StepPresentation>
}
export interface Graph {
  format: typeof GRAPH_FORMAT
  dataset: string
  rev: number
  positions: Record<string, Selector>
  vars?: Record<string, Var>
  joins: Join[]
  presentation: Presentation
  audit?: { since: number }
  covers?: Cover[]
  acceptances?: ProjectAcceptance[]
}
export type Cover = Record<string, string>
export interface ProjectAcceptance { name: string; components: string[]; reason: string; by: string; on: string }

export interface Problem {
  code: string
  message: string
  join?: string
  sample?: string
  alternatives?: string[]
  warning?: boolean
  subject?: string
}

export class Refused extends Error {
  readonly problems: Problem[]
  constructor(problems: Problem[]) {
    super(problems.map(p => p.message).join('\n'))
    this.problems = problems
  }
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

export function emptyGraph(dataset: string): Graph {
  return { format: GRAPH_FORMAT, dataset, rev: 0, positions: {}, joins: [], presentation: {} };
}

const SELECTOR_FIELDS = new Set(['name', 'in', 'parent', 'position', 'occ', 'count', 'side', 'seatedIn', 'along', 'with', 'supplied']);
const INPUT_FIELDS = new Set(['part', 'result', 'count', 'in', 'origin', 'stack', 'carrier', 'axis', 'screw', 'how', 'leave', 'together', 'blind', 'held', 'short', 'threadedOnto', 'threadedInto', 'fit']);
const HOW_FIELDS = new Set(['kind', 'dir', 'distance', 'spread', 'via', 'open', 'align', 'rock']);
const HEAD_ADDRESS = /^(?:[1-9][0-9]*|class[1-9][0-9]*:(?:0|[1-9][0-9]*))$/;
const CAMERA_FIELDS = new Set(['view', 'zoom', 'focus', 'orientationLink', 'cover', 'protected', 'reason', 'heads', 'projection']);
const JOIN_FIELDS = new Set(['id', 'verb', 'base', 'parts', 'inputs', 'motion', 'returns', 'name', 'chapter', 'walk', 'workingFrame', 'rests', 'source', 'intent', 'distance', 'operations', 'context', 'descriptor', 'initial', 'initialVisible', 'sets', 'how']);
const IN_UNIT: readonly Verb[] = ['actuate', 'unscrew', 'retighten', 'push'];
export const movesInUnit = (verb: Verb | undefined): boolean => !!verb && IN_UNIT.includes(verb);
export const inspectsUnit = (join: Pick<Join, 'verb' | 'base'> | undefined): boolean => join?.verb === 'inspect' && !!join.base;
export const benchInspection = (join: Pick<Join, 'verb' | 'base'> | undefined): boolean => join?.verb === 'inspect' && !join.base;
export function borrowsScene(join: Pick<Join, 'id' | 'verb' | 'base'> | undefined, byId: ReadonlyMap<string, Pick<Join, 'id' | 'verb' | 'base'>>): boolean {
  const seen = new Set<string>();
  for (let at = join; at && !seen.has(at.id); at = at.base && 'result' in at.base ? byId.get(at.base.result) : undefined) {
    if (benchInspection(at)) return true;
    if (at.verb !== 'actuate') return false;
    seen.add(at.id);
  }
  return false;
}
export const statesUnit = (join: Pick<Join, 'verb' | 'base'> | undefined): boolean => join?.verb === 'state' && !!join.base;
const RETIRED_FIELDS: Record<string, string> = {
  text: 'a step title and body are presentation: set-text', camera: 'a camera is presentation: set-camera', teaching: 'teaching order is presentation: set-teaching',
  scene: 'what a step shows is derived from the graph: there is no scene', repeat: 'copies are the instances of one join: name every copy in its base',
  each: 'every copy is an instance of the join, taught once, the rest shown done', moves: 'an actuate moves its whole base unit', bench: 'a bench spot is derived',
};

function shape(problems: Problem[], join: string | undefined, message: string): void {
  problems.push({ code: 'BAD_SHAPE', message, ...(join ? { join } : {}) });
}

function unknownFields(value: Json, allowed: Set<string>, where: string, problems: Problem[], join?: string): void {
  const extra = Object.keys(value).filter(key => !allowed.has(key));
  if (extra.length) shape(problems, join, `${where} has unknown fields: ${extra.join(', ')} (allowed: ${[...allowed].join(', ')})`);
}

const globList = (value: unknown): string[] | null => {
  const list = typeof value === 'string' ? [value] : value;
  return Array.isArray(list) && list.length > 0 && list.every(item => typeof item === 'string' && item) ? list as string[] : null;
};

const VAR_NAME = /^[A-Za-z0-9][\w.-]{0,59}$/;
const DIRECTION_VALUE = /^(?:(?:base:|part:)?(?:(?:[+-]?[xyz])(?:[+-][xyz]){0,2}|-?\d*\.?\d+,-?\d*\.?\d+,-?\d*\.?\d+)|-?axis|outward|inward|head)$/i;
const isDirectionValue = (value: string): boolean => DIRECTION_VALUE.test(value) && (/axis|ward|head/i.test(value) || parseDirection(value.replace(/^(?:base|part):/i, '')) !== null);
function normalizeVarRef(value: unknown, where: string, problems: Problem[], join?: string, mirror = false): VarRef | null {
  if (!isRecord(value) || typeof value['var'] !== 'string' || !VAR_NAME.test(value['var'])) { shape(problems, join, `${where} names a shared value {var: name}`); return null; }
  unknownFields(value, new Set(mirror ? ['var', 'mirror'] : ['var']), where, problems, join);
  const out: VarRef = { var: value['var'] };
  if (mirror && value['mirror'] !== undefined) {
    const m = value['mirror'];
    if (typeof m === 'string' && (MIRROR_PLANES as readonly string[]).includes(m)) out.mirror = m as MirrorPlane;
    else { const ref = isRecord(m) ? normalizeVarRef(m, `${where}.mirror`, problems, join) : null; if (ref) out.mirror = ref; else if (!isRecord(m)) shape(problems, join, `${where}.mirror is ${MIRROR_PLANES.join(' or ')}, or {var: name} of a plane`); }
  }
  return out;
}
export function normalizeCovers(value: unknown, problems: Problem[]): Cover[] | null {
  const valid = Array.isArray(value) && value.length > 0 && value.every(entry => isRecord(entry) && Object.keys(entry).length > 0
    && Object.entries(entry).every(([k, v]) => /^[\w-]{1,60}$/.test(k) && ((typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v)))));
  if (!valid) { shape(problems, undefined, 'covers is a list of configurations by their family values, each {axis id: value} with at least one value, such as [{"material": "M", "belt": "9"}]'); return null; }
  return (value as Record<string, string | number>[]).map(entry => Object.fromEntries(Object.entries(entry).map(([k, v]) => [k, String(v)])));
}
export function normalizeProjectAcceptance(name: string, value: unknown, problems: Problem[]): ProjectAcceptance | null {
  const text = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
  const fields = isRecord(value) ? { name, components: Array.isArray(value['components']) ? [...new Set(value['components'].map(text))] : [], reason: text(value['reason']), by: text(value['by']), on: text(value['on']) } : null;
  if (fields && isRecord(value)) unknownFields(value, new Set(['components', 'reason', 'by', 'on']), 'acceptance', problems);
  if (!fields || !/^[\w .()-]{1,60}$/.test(name) || !fields.components.length || fields.components.includes('') || !fields.reason || !fields.by || !/^\d{4}-\d{2}-\d{2}$/.test(fields.on)) { shape(problems, undefined, 'set-acceptance needs name (1 to 60 letters, digits, spaces or ._()-) and acceptance: {components: [the CAD names or globs of the parts it covers], reason (why contact with them is by design, in plain words), by (who decided it), on (the day, YYYY-MM-DD)}, or acceptance: null to remove it'); return null; }
  return problems.length ? null : fields;
}
export function normalizeVar(value: unknown, name: string, problems: Problem[]): Var | null {
  const where = `vars.${name}`;
  if (!VAR_NAME.test(name)) { shape(problems, undefined, `${where}: a name is 1 to 60 letters, digits or ._- starting with a letter or digit`); return null; }
  if (!isRecord(value)) { shape(problems, undefined, `${where} is {type, value, why, from?}`); return null; }
  unknownFields(value, new Set(['type', 'value', 'why', 'from']), where, problems);
  const type = value['type'], v = value['value'], why = value['why'];
  if (typeof type !== 'string' || !(VAR_TYPES as readonly string[]).includes(type)) { shape(problems, undefined, `${where}.type is one of ${VAR_TYPES.join(', ')}`); return null; }
  if (typeof why !== 'string' || !why.trim()) { shape(problems, undefined, `${where}.why says why the value is shared: the next author reads it instead of re-deriving it`); return null; }
  const positive = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;
  const view = type === 'view' ? authoredGizmoView(v) : null;
  if (view && 'refused' in view) { shape(problems, undefined, `${where}.value is not a view: ${view.refused}${view.nearest.length ? `. Nearest gizmo views: ${view.nearest.join(', ')}` : `. ${GIZMO_VIEW_SYNTAX}`}`); return null; }
  const ok = type === 'view' ? true
    : type === 'ground' ? typeof v === 'string' && REST_FACES.includes(v.toUpperCase() as GizmoFace)
    : type === 'plane' ? typeof v === 'string' && (MIRROR_PLANES as readonly string[]).includes(v)
    : type === 'spread' || type === 'spacing' ? typeof v === 'number' && Number.isFinite(v) && v >= 0
    : type === 'angle' ? typeof v === 'number' && Number.isFinite(v) && v !== 0 && Math.abs(v) <= 180
    : type === 'direction' ? typeof v === 'string' && isDirectionValue(v.trim()) : positive(v);
  if (!ok) { shape(problems, undefined, `${where}.value is not a ${type}: ${type === 'view' ? 'a gizmo view name' : type === 'ground' ? `a face (${REST_FACES.join(', ')})` : type === 'plane' ? MIRROR_PLANES.join(' or ') : type === 'angle' ? 'a nonzero number of degrees within 180' : type === 'direction' ? 'a direction as how.dir takes one: base:<axis> (the receiving part\'s own frame, as each instance has it), part:<axis>, axis, -axis, outward, inward, head, or a CAD axis such as -z' : 'a number'}`); return null; }
  if (value['from'] !== undefined && (typeof value['from'] !== 'string' || !value['from'].trim())) { shape(problems, undefined, `${where}.from names the join the value was taken from`); return null; }
  const out: Var = { type: type as VarType, value: view && 'view' in view ? view.view : type === 'ground' ? String(v).toUpperCase() : type === 'direction' ? String(v).trim().toLowerCase() : v as number | string, why: why.trim() };
  if (typeof value['from'] === 'string') out.from = value['from'].trim();
  return out;
}

export function normalizeCamera(value: unknown, join: string | undefined, problems: Problem[], leaf = false): Camera {
  if (!isRecord(value)) { shape(problems, join, 'camera must be an object'); return {}; }
  if (value['ground'] !== undefined) shape(problems, join, 'the face a unit rests on is physical: set rests: {face, reason} on the join, the camera keeps it standing');
  const allowed = leaf ? new Set(['view', 'zoom', 'focus']) : CAMERA_FIELDS;
  unknownFields(Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'ground')), allowed, 'camera', problems, join);
  const viewRef = isRecord(value['view']) && Object.hasOwn(value['view'], 'var') ? normalizeVarRef(value['view'], 'camera.view', problems, join, true) : null;
  const out: Camera = viewRef ? { view: viewRef } : { ...normalizeCameraView(value, join, problems) };
  if (isRecord(value['zoom'])) { const ref = normalizeVarRef(value['zoom'], 'camera.zoom', problems, join); if (ref) out.zoom = ref; }
  else if (value['zoom'] !== undefined) {
    if (typeof value['zoom'] !== 'number' || !Number.isFinite(value['zoom']) || !(value['zoom'] > 0)) shape(problems, join, 'camera.zoom must be finite and positive');
    else out.zoom = value['zoom'];
  }
  if (value['focus'] !== undefined) {
    if (value['focus'] === null) out.focus = null;
    else if (!Array.isArray(value['focus'])) shape(problems, join, 'camera.focus must be a list of references, [] to reset, or null to inherit');
    else out.focus = value['focus'].map((item, i) => normalizeRef(item, `camera.focus[${i}]`, problems, join)).filter((r): r is Ref => !!r);
  }
  if (!leaf && value['orientationLink'] !== undefined) {
    const link = value['orientationLink'];
    if (!isRecord(link) || typeof link['join'] !== 'string' || !link['join'].trim() || !['identity', 'mirror-yz'].includes(String(link['transform'])) || Object.keys(link).some(k => !['join', 'transform'].includes(k))) shape(problems, join, 'camera.orientationLink needs {join, transform: identity | mirror-yz}');
    else out.orientationLink = { join: link['join'].trim(), transform: link['transform'] as 'identity' | 'mirror-yz' };
    if (value['view'] !== undefined || value['zoom'] !== undefined) shape(problems, join, 'a linked camera owns no view or zoom, edit its explicit source');
  }
  if (!leaf && value['cover'] !== undefined) out.cover = normalizeCamera(value['cover'], join, problems, true);
  if (!leaf && value['projection'] !== undefined) {
    if (value['projection'] !== 'orthographic' && value['projection'] !== 'perspective') shape(problems, join, 'camera.projection is orthographic or perspective');
    else if (value['orientationLink'] !== undefined) shape(problems, join, 'a linked camera plays its source\'s projection, edit its explicit source');
    else out.projection = value['projection'];
  }
  if (!leaf && value['protected'] !== undefined) {
    if (typeof value['protected'] !== 'string' || !value['protected'].trim()) shape(problems, join, 'camera.protected needs the reason for retaining this choice');
    else out.protected = value['protected'].trim();
  }
  if (!leaf && value['reason'] !== undefined) {
    if (typeof value['reason'] !== 'string' || !value['reason'].trim()) shape(problems, join, 'camera.reason says why this step sets its own camera');
    else out.reason = value['reason'].trim();
  }
  if (!leaf && value['heads'] !== undefined) {
    const heads = value['heads'];
    if (!isRecord(heads)) shape(problems, join, 'camera.heads maps a head ("1" for the head titled heads[0], "class2:0" for the first step of the second identity class) to {view?, zoom?, focus?, reason}');
    else {
      const out2: Record<string, HeadCamera> = {};
      for (const [n, pref] of Object.entries(heads)) {
        const where = `camera.heads.${n}`;
        if (!HEAD_ADDRESS.test(n) || n === 'class1:0') { shape(problems, join, `${where}: a head is named by its number in heads, from 1 (the join's first step is camera itself), or by class<k>:<n> for head n of identity class k alone (class2:0 is the first step of the second class)`); continue; }
        if (!isRecord(pref)) { shape(problems, join, `${where} must be {view?, zoom?, focus?, reason}`); continue; }
        unknownFields(pref, new Set(['view', 'zoom', 'focus', 'reason']), where, problems, join);
        const leafCamera = normalizeCamera(Object.fromEntries(Object.entries(pref).filter(([k]) => k !== 'reason')), join, problems, true);
        const reason = typeof pref['reason'] === 'string' ? pref['reason'].trim() : '';
        if (!reason && !isVarRef(leafCamera.view) && !isVarRef(leafCamera.zoom)) { shape(problems, join, `${where} needs a reason: a head's own camera says why`); continue; }
        if (leafCamera.view === undefined && leafCamera.zoom === undefined && leafCamera.focus === undefined) { shape(problems, join, `${where} sets nothing: give a view, a zoom or a focus`); continue; }
        if (leafCamera.focus === null) { shape(problems, join, `${where}.focus is a list of references`); continue; }
        out2[n] = { ...(leafCamera.view !== undefined ? { view: leafCamera.view } : {}), ...(leafCamera.zoom !== undefined ? { zoom: leafCamera.zoom } : {}), ...(leafCamera.focus ? { focus: leafCamera.focus } : {}), reason };
      }
      if (Object.keys(out2).length) out.heads = out2;
    }
  }
  return out;
}

export function normalizeChapters(value: unknown, problems: Problem[]): Record<string, ChapterCamera> {
  const out: Record<string, ChapterCamera> = {};
  if (!isRecord(value)) { shape(problems, undefined, 'presentation.chapters must be a map of chapter names to {camera?, cover?: join id}'); return out; }
  for (const [name, pref] of Object.entries(value)) {
    if (!name.trim() || !isRecord(pref)) { shape(problems, undefined, 'chapter preference needs a name and an object'); continue; }
    unknownFields(pref, new Set(['camera', 'cover']), `chapter ${name}`, problems);
    const camera = pref['camera'] === undefined ? undefined : normalizeCamera(pref['camera'], undefined, problems);
    if (camera?.cover) shape(problems, undefined, 'choose a chapter cover by join id, not a default camera leaf');
    let cover: ChapterCamera['cover'];
    if (pref['cover'] !== undefined) {
      const values = Array.isArray(pref['cover']) ? pref['cover'] : [pref['cover']];
      const choices: CoverChoice[] = [];
      for (const value of values) {
        if (typeof value === 'string' && value.trim()) choices.push(value.trim());
        else if (isRecord(value) && Object.keys(value).every(k=>k==='join'||k==='scene') && typeof value['join']==='string' && value['join'].trim() && value['scene']==='copies') choices.push({join:value['join'].trim(),scene:'copies'});
        else shape(problems, undefined, 'chapter cover names a join, {join, scene: "copies"}, or a nonempty list of those alternatives');
      }
      if (!choices.length || new Set(choices.map(v=>typeof v==='string'?v:v.join)).size!==choices.length) shape(problems, undefined, 'chapter cover alternatives name each join once');
      cover = Array.isArray(pref['cover']) ? choices : choices[0];
    }
    out[name] = { ...(camera ? { camera } : {}), ...(cover !== undefined ? {cover} : {}) };
  }
  return out;
}

export function normalizeTeaching(value: unknown, join: string | undefined, problems: Problem[]): Teaching | null {
  const listed = isRecord(value) && Array.isArray(value['batches']) ? value['batches'] as unknown[] : null;
  const alone = isRecord(value) && (value['batches'] === undefined || listed?.length === 0) && value['concurrent'] === undefined && (value['magazine'] === false || value['copies'] === false || value['stops'] === true || isRecord(value['feed']));
  if (!isRecord(value) || Object.keys(value).some(k => k !== 'batches' && k !== 'concurrent' && k !== 'magazine' && k !== 'copies' && k !== 'stops' && k !== 'feed') || (value['magazine'] !== undefined && value['magazine'] !== false) || (value['copies'] !== undefined && value['copies'] !== false) || (value['stops'] !== undefined && value['stops'] !== true) || (!alone && !listed?.length)) {
    shape(problems, join, 'teaching is {batches: [[input index, ...], ...], concurrent?: [[batch index, ...], ...], magazine?: false, copies?: false, stops?: true, feed?: {input: prefix phase count}}, or {magazine: false}, {copies: false} or {stops: true} alone'); return null;
  }
  let feed: Record<string,number> | undefined;
  if(value['feed']!==undefined){
    const raw=value['feed'];
    if(!isRecord(raw)||!Object.keys(raw).length||Object.entries(raw).some(([key,n])=>!/^\d+$/.test(key)||!Number.isSafeInteger(Number(key))||typeof n!=='number'||!Number.isSafeInteger(n)||n<1)||new Set(Object.keys(raw).map(Number)).size!==Object.keys(raw).length){shape(problems,join,'teaching.feed names input indexes and positive counts of prefix phases');return null;}
    feed=Object.fromEntries(Object.entries(raw).map(([key,n])=>[String(Number(key)),Number(n)]));
  }
  const used = new Set<number>(), batches: number[][] = [];
  for (const batch of listed ?? []) {
    if (!Array.isArray(batch) || !batch.length) {
      shape(problems, join, 'teaching.batches names contiguous inputs in their physical order, each input once'); continue;
    }
    const items: unknown[] = batch;
    if (items.some((n, i) => typeof n !== 'number' || !Number.isInteger(n) || n < 0 || used.has(n) || (i > 0 && n !== (items[i - 1] as number) + 1))) {
      shape(problems, join, 'teaching.batches names contiguous inputs in their physical order, each input once'); continue;
    }
    const nums = items as number[];
    for (const n of nums) used.add(n);
    batches.push([...nums]);
  }
  const plain = { ...(feed?{feed}:{}), ...(value['stops'] === true ? {stops:true as const} : {}), ...(value['magazine'] === false ? { magazine: false as const } : {}), ...(value['copies'] === false ? { copies: false as const } : {}) };
  if (value['concurrent'] === undefined) return { batches, ...plain };
  const groups: unknown = value['concurrent'], seen = new Set<number>(), concurrent: number[][] = [];
  const valid = Array.isArray(groups) && groups.every((g: unknown) => {
    if (!Array.isArray(g) || g.length < 2) return false;
    const list = g as unknown[];
    const ok = list.every((n, i) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < batches.length && !seen.has(n) && (i === 0 || n === (list[i - 1] as number) + 1));
    if (ok) { for (const n of list) seen.add(n as number); concurrent.push(list as number[]); }
    return ok;
  });
  if (!valid) { shape(problems, join, 'teaching.concurrent names two or more consecutive batches (by index) that play at once, each batch once'); return { batches, ...plain }; }
  const split = concurrent.find(group => {
    const inputs = group.flatMap(b => batches[b] ?? []);
    return Math.max(...inputs) - Math.min(...inputs) + 1 !== inputs.length;
  });
  if (split) { shape(problems, join, `teaching.concurrent groups batches ${split.join(', ')}, whose inputs are not one run: another input sits between them and would have to play inside trains that play at once`); return { batches, ...plain }; }
  return { batches, concurrent, ...plain };
}

export function normalizeStepPresentation(value: unknown, join: string, problems: Problem[]): StepPresentation {
  if (!isRecord(value)) { shape(problems, join, `presentation.steps.${join} must be {title?, heads?, classes?, copies?, body?, camera?, teaching?, labels?, phase?, continues?, spacing?, layout?}`); return {}; }
  unknownFields(value, new Set(['title', 'heads', 'classes', 'copies', 'body', 'camera', 'teaching', 'labels', 'phase', 'continues', 'spacing', 'layout']), `presentation.steps.${join}`, problems, join);
  const out: StepPresentation = {};
  for (const key of ['title', 'copies', 'body'] as const) if (value[key] !== undefined) {
    if (typeof value[key] !== 'string') shape(problems, join, `${key} must be a string`);
    else out[key] = value[key];
  }
  for (const key of ['heads', 'classes'] as const) if (value[key] !== undefined) {
    const list = value[key];
    if (!Array.isArray(list) || !list.length || list.some(t => typeof t !== 'string' || !t.trim())) shape(problems, join, `${key} is a list of step titles, one for each step in order`);
    else out[key] = (list as string[]).map(t => t.trim());
  }
  if (value['camera'] !== undefined) out.camera = normalizeCamera(value['camera'], join, problems);
  if (value['teaching'] !== undefined) { const t = normalizeTeaching(value['teaching'], join, problems); if (t) out.teaching = t; }
  if (value['phase'] !== undefined) {
    if (!isPhaseName(value['phase'])) shape(problems, join, 'phase names a journey phase: Plan, Configure, Download, Prepare, Assemble or Verify');
    else out.phase = value['phase'];
  }
  if (value['continues'] !== undefined) {
    if (typeof value['continues'] !== 'string' || !value['continues'].trim()) shape(problems, join, 'continues names the join emitted just before this one, whose displayed step this one continues');
    else out.continues = value['continues'].trim();
  }
  if (value['spacing'] !== undefined) {
    const ref = isRecord(value['spacing']) ? normalizeVarRef(value['spacing'], 'spacing', problems, join) : null;
    if (ref) out.spacing = ref;
    else if (typeof value['spacing'] !== 'number' || !Number.isFinite(value['spacing']) || value['spacing'] < 0) { if (!isRecord(value['spacing'])) shape(problems, join, 'spacing is the gap in millimetres between the copies its copies step lays out'); }
    else out.spacing = value['spacing'];
  }
  if (value['layout'] !== undefined) {
    const grid = value['layout'];
    const vector = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x));
    if (!isRecord(grid) || Object.keys(grid).some(k => !['offset', 'rowOffset', 'columns'].includes(k)) || !vector(grid['offset']) || !grid['offset'].some(v => v !== 0) || !vector(grid['rowOffset']) || !Number.isInteger(grid['columns']) || Number(grid['columns']) < 0) shape(problems, join, 'layout is {offset: [x,y,z], rowOffset: [x,y,z], columns: nonnegative integer}: a nonzero finite column offset and a finite row offset, in CAD millimetres');
    else out.layout = { offset: [...grid['offset']], rowOffset: [...grid['rowOffset']], columns: Number(grid['columns']) };
  }
  if (value['labels'] !== undefined) {
    const labels = value['labels'];
    if (!isRecord(labels) || Object.entries(labels).some(([k, v]) => labelKey(k) === null || typeof v !== 'string' || (!v.trim() && !(k === 'motion' && v === '')) || v.length > 60) || new Set(Object.keys(labels).map(labelKey)).size !== Object.keys(labels).length) shape(problems, join, 'labels is {input index, motion, batch:n or concurrent:n: the callout words, 1 to 60 characters}, each target once; an empty motion label uses native part names and counts');
    else out.labels = Object.fromEntries(Object.entries(labels).map(([k, v]) => [labelKey(k) as string, (v as string).trim()]));
  }
  return out;
}

export function normalizePresentation(value: unknown, problems: Problem[]): Presentation {
  if (value === undefined) return {};
  if (!isRecord(value)) { shape(problems, undefined, 'presentation must be {title?, home?, chapters?, chapterOrder?, steps?}'); return {}; }
  unknownFields(value, new Set(['title', 'home', 'chapters', 'chapterOrder', 'steps']), 'presentation', problems);
  const out: Presentation = {};
  if (value['title'] !== undefined) {
    if (typeof value['title'] !== 'string' || !value['title'].trim()) shape(problems, undefined, 'presentation.title is a non-empty string');
    else out.title = value['title'].trim();
  }
  if (value['home'] !== undefined) {
    const home = normalizeCameraView({ view: value['home'] }, undefined, problems).view;
    if (typeof home === 'string') out.home = home;
    else if (home !== undefined) shape(problems, undefined, 'home names a gizmo view');
  }
  if (value['chapters'] !== undefined) out.chapters = normalizeChapters(value['chapters'], problems);
  if (value['chapterOrder'] !== undefined) {
    const order = value['chapterOrder'];
    if (!Array.isArray(order) || !order.length || order.some(c => typeof c !== 'string' || !c.trim())) shape(problems, undefined, 'presentation.chapterOrder is the chapter names in the order they are walked: a non-empty list of names');
    else if (new Set(order.map(c => (c as string).trim())).size !== order.length) shape(problems, undefined, 'presentation.chapterOrder names each chapter once');
    else out.chapterOrder = order.map(c => (c as string).trim());
  }
  if (value['steps'] !== undefined) {
    if (!isRecord(value['steps'])) shape(problems, undefined, 'presentation.steps is {join id: step presentation}');
    else out.steps = Object.fromEntries(Object.entries(value['steps']).map(([id, step]) => [id, normalizeStepPresentation(step, id, problems)]));
  }
  return out;
}

export const presentationOf = (graph: Pick<Graph, 'presentation'>, id: string): StepPresentation => graph.presentation?.steps?.[id] ?? {};

export function teachingOf(graph: Pick<Graph, 'presentation' | 'joins'>, id: string): Teaching | undefined {
  const authored = presentationOf(graph, id).teaching;
  const inputs = graph.joins.find(j => j.id === id)?.inputs ?? [];
  const batched = new Set(authored?.batches.flat() ?? []);
  const own = inputs.flatMap((input, n) => batched.has(n) || input.stack || input.how.kind === 'stack' ? [] : [[n]]);
  return own.length ? { ...authored, batches: [...(authored?.batches ?? []), ...own] } : authored;
}

export type ResolvedCamera = Omit<Camera, 'view' | 'zoom' | 'cover' | 'heads'> & {
  view?: CameraDirection; zoom?: number; cover?: { view?: CameraDirection; zoom?: number; focus?: Ref[] | null }
  heads?: Record<string, Omit<HeadCamera, 'view' | 'zoom'> & { view?: CameraDirection; zoom?: number }>
};
export function resolvedCamera(camera: Camera | undefined): ResolvedCamera | undefined {
  if (!camera) return undefined;
  const leaf = <T extends { view?: CameraDirection | VarRef; zoom?: number | VarRef }>(c: T): Omit<T, 'view' | 'zoom'> & { view?: CameraDirection; zoom?: number } => {
    const { view, zoom, ...rest } = c;
    return { ...rest, ...(view !== undefined && !isVarRef(view) ? { view } : {}), ...(zoom !== undefined && !isVarRef(zoom) ? { zoom } : {}) };
  };
  const { cover, heads, ...rest } = camera;
  return { ...leaf(rest), ...(cover ? { cover: leaf(cover) } : {}), ...(heads ? { heads: Object.fromEntries(Object.entries(heads).map(([n, h]) => [n, leaf(h)])) } : {}) };
}

export function cameraOf(graph: Pick<Graph, 'presentation'>, join: Pick<Join, 'id' | 'chapter'>): Camera | undefined {
  const own = presentationOf(graph, join.id).camera;
  const defaults = graph.presentation?.chapters?.[join.chapter ?? '']?.camera;
  if (!defaults) return own;
  const merged = { ...defaults, ...own };
  if (own?.view) delete merged.orientationLink;
  if (own?.orientationLink) { delete merged.view; delete merged.zoom; delete merged.projection; }
  return merged;
}

function normalizeWorkingFrame(value: unknown, where: string, problems: Problem[], join?: string, zero = false): WorkingFrame | null {
  if (!isRecord(value)) { shape(problems, join, `${where} needs axis, angle and a physical pivot {part, point} or {part, at}`); return null; }
  unknownFields(value, new Set(['axis', 'angle', 'pivot']), where, problems, join);
  const pivot = value['pivot'];
  if (!isRecord(pivot) || (pivot['point'] !== undefined) === (pivot['at'] !== undefined)) {
    shape(problems, join, `${where} needs a physical pivot with exactly one of point: [x,y,z] in part-local millimetres or at: [fx,fy,fz] in local extents`); return null;
  }
  unknownFields(pivot, new Set(['part', 'point', 'at']), where + '.pivot', problems, join);
  const fractional = pivot['at'] !== undefined, coordinates = fractional ? pivot['at'] : pivot['point'];
  if (!Array.isArray(coordinates) || coordinates.length !== 3 || !coordinates.every(v => typeof v === 'number' && Number.isFinite(v) && (!fractional || v >= 0 && v <= 1))) {
    shape(problems, join, fractional ? `${where}.pivot.at must be three finite fractions from 0 to 1` : `${where}.pivot.point must be three finite part-local millimetres`); return null;
  }
  const part = normalizeSelector(pivot['part'], where + '.pivot.part', problems, join);
  if (!part || value['axis'] === undefined || typeof value['angle'] !== 'number' || !Number.isFinite(value['angle']) || (value['angle'] === 0 && !zero) || Math.abs(value['angle'])>180) {
    shape(problems, join, `${where} needs an axis and a finite ${zero ? '' : 'nonzero '}angle within 180 degrees, use successive authored turns for a longer route`); return null;
  }
  const position = coordinates as [number, number, number];
  return { axis: value['axis'], angle: value['angle'], pivot: fractional ? { part, at: position } : { part, point: position } };
}

function memberEntries(list: unknown, key: 'with' | 'supplied', where: string, problems: Problem[], join: string | undefined, takes: { with?: boolean }, untaken: string, empty: string, keeps: string): Selector[] | null {
  if (!takes.with) { shape(problems, join, untaken); return null; }
  if (!Array.isArray(list) || !list.length) { shape(problems, join, empty); return null; }
  const entries = list.map((item, i) => normalizeSelector(item, `${where}.${key}[${i}]`, problems, join));
  entries.forEach((entry, i) => {
    if (entry && (entry.position !== undefined || entry.occ !== undefined || entry.count !== undefined || entry.seatedIn !== undefined || entry.with !== undefined || entry.supplied !== undefined)) shape(problems, join, `${where}.${key}[${i}] names the ${key === 'with' ? 'pre-installed parts' : 'members'} by their CAD name: {name, in?, parent?, along?}. ${keeps}`);
  });
  return entries.every((e): e is Selector => !!e) ? entries : null;
}

export function normalizeSelector(value: unknown, where: string, problems: Problem[], join?: string, takes: { side?: boolean; with?: boolean } = {}): Selector | null {
  if (typeof value === 'string') {
    if (value.startsWith('@')) return { position: value.slice(1) };
    return { name: value };
  }
  if (!isRecord(value)) {
    shape(problems, join, `${where} must be a selector object {name, in?, count?} or a CAD name`);
    return null;
  }
  unknownFields(value, SELECTOR_FIELDS, where, problems, join);
  const out: Selector = {};
  if (value['name'] !== undefined) {
    if (typeof value['name'] !== 'string' || !value['name']) shape(problems, join, `${where}.name must be a non-empty string`);
    else out.name = value['name'];
  }
  if (value['in'] !== undefined) {
    const list = globList(value['in']);
    if (!list) shape(problems, join, `${where}.in must be a glob or a list of globs`);
    else out.in = list;
  }
  if (value['parent'] !== undefined) {
    if (typeof value['parent'] !== 'string' || !value['parent']) shape(problems, join, `${where}.parent must be a glob over the part's immediate CAD subassembly`);
    else out.parent = value['parent'];
  }
  if (value['position'] !== undefined) {
    if (typeof value['position'] !== 'string' || !value['position']) shape(problems, join, `${where}.position must be a position name`);
    else out.position = value['position'];
  }
  if (value['occ'] !== undefined) {
    const list = value['occ'];
    if (!Array.isArray(list) || !list.length || !list.every(item => typeof item === 'string' && item)) shape(problems, join, `${where}.occ must be a list of occurrence ids`);
    else out.occ = (list as string[]).map(id => id.replace(/^occ\|/, ''));
  }
  if (value['count'] !== undefined) {
    if (typeof value['count'] !== 'number' || !Number.isInteger(value['count']) || value['count'] < 1) shape(problems, join, `${where}.count must be a positive integer`);
    else out.count = value['count'];
  }
  if (value['side'] !== undefined) {
    const side = value['side'];
    if (!takes.side) shape(problems, join, `${where}.side keeps the parts on one side of each instance's base part, so it is taken where every instance has a base: a join input's part selector, a stack entry, or the parts of a join with a base (an inspect in a unit's chain, base: {result: <join id>}, or an unscrew, retighten, push or actuate). To keep the parts seated in a bore or pocket of another part (a plate's pressed-in bearings, not the loose ones beside it), use seatedIn: {name: <that part>, in?}, taken by every name selector, a given's parts included`);
    else if (typeof side !== 'string' || !side.startsWith('base:') || !parseDirection(side.slice(5))) shape(problems, join, `${where}.side must be a direction in the base part's own frame: "base:+x", a diagonal such as "base:+x-y", or "base:x,y,z"`);
    else out.side = side;
  }
  if (value['seatedIn'] !== undefined) {
    const holder = normalizeSelector(value['seatedIn'], where + '.seatedIn', problems, join);
    if (holder && (holder.position !== undefined || holder.occ !== undefined || holder.count !== undefined || holder.seatedIn !== undefined)) shape(problems, join, `${where}.seatedIn names the part the matches are seated in by its CAD name: {name, in?, parent?, along?}`);
    else if (holder) out.seatedIn = holder;
  }
  if (value['along'] !== undefined) {
    const axis = value['along'];
    if (typeof axis !== 'string' || !(AXES as readonly string[]).includes(axis)) shape(problems, join, `${where}.along must be the world axis the parts' longest extent runs along: "x", "y" or "z"`);
    else out.along = axis as Axis;
  }
  if (value['with'] !== undefined) {
    const entries = memberEntries(value['with'], 'with', where, problems, join, takes,
      `${where}.with names the parts supplied already installed in a part (a plate's factory-pressed bearings), so it is taken where that part is worked or arrives: a base part ({part: {name, with}}) or a join input's part. It is the reverse form of a given that listed a part and the parts seated in it`,
      `${where}.with must be a non-empty list of name selectors, the parts supplied installed in each part it takes`,
      'Each keeps, per part the selector takes, those seated in that part');
    if (entries) out.with = entries;
  }
  if (value['supplied'] !== undefined) {
    const entries = memberEntries(value['supplied'], 'supplied', where, problems, join, takes,
      `${where}.supplied names the other members of a supplied assembly the part is one body of (a rail with its carriage, a fan, a driver board), which comes off and goes in whole, so it is taken where that part is worked or arrives: a base part ({part: {name, supplied}}) or a join input's part. It is the reverse form of a given that listed the members of one supplied piece`,
      `${where}.supplied must be a non-empty list of name selectors, the other members of the supplied assembly of each part it takes`,
      'Each keeps, per part the selector takes, those connected to that part through touching members');
    if (entries) out.supplied = entries;
  }
  const kinds = [out.name !== undefined || out.in !== undefined || out.parent !== undefined, out.position !== undefined, out.occ !== undefined].filter(Boolean).length;
  if (kinds !== 1) shape(problems, join, `${where} names parts in exactly one way: name (with optional in and parent), position, or occ`);
  else if (out.side !== undefined && (out.position !== undefined || out.occ !== undefined)) shape(problems, join, `${where}.side filters a name selector (name, in, parent), not ${out.position !== undefined ? 'a position' : 'occurrence ids'}`);
  else if (out.seatedIn !== undefined && (out.position !== undefined || out.occ !== undefined)) shape(problems, join, `${where}.seatedIn filters a name selector (name, in, parent), not ${out.position !== undefined ? 'a position' : 'occurrence ids'}`);
  else if (out.along !== undefined && (out.position !== undefined || out.occ !== undefined)) shape(problems, join, `${where}.along filters a name selector (name, in, parent), not ${out.position !== undefined ? 'a position' : 'occurrence ids'}`);
  return out;
}

function normalizeWhen(value: unknown, where: string, problems: Problem[], join?: string): Record<string, string[]> | undefined {
  if (!isRecord(value) || !Object.keys(value).length || Object.values(value).some(v => !globList(v))) {
    shape(problems, join, `${where} is {matrix axis: value or [values]}: the configurations the work is done in`);
    return undefined;
  }
  return Object.fromEntries(Object.entries(value).map(([axis, v]) => [axis, globList(v) as string[]]));
}

function normalizeHow(value: unknown, where: string, problems: Problem[], join?: string): How | null {
  if (typeof value === 'string') value = { kind: value };
  if (!isRecord(value)) {
    shape(problems, join, `${where} must be {kind: place|screw|stack|slide|path, ...}`);
    return null;
  }
  unknownFields(value, HOW_FIELDS, where, problems, join);
  const kind = value['kind'];
  if (typeof kind !== 'string' || !(HOW_KINDS as readonly string[]).includes(kind)) {
    shape(problems, join, `${where}.kind must be one of ${HOW_KINDS.join(', ')}`);
    return null;
  }
  const out: How = { kind: kind as HowKind };
  if (value['spread'] !== undefined) {
    const ref = isRecord(value['spread']) ? normalizeVarRef(value['spread'], `${where}.spread`, problems, join) : null;
    if (kind !== 'stack' || (!ref && (typeof value['spread'] !== 'number' || !Number.isFinite(value['spread']) || value['spread'] < 0))) { if (!isRecord(value['spread']) || kind !== 'stack') shape(problems, join, `${where}.spread must be nonnegative millimetres on a stack`); }
    else out.spread = ref ?? value['spread'] as number;
  }
  if(value['align']!==undefined) {
    const align=normalizeWorkingFrame(value['align'],where+'.align',problems,join);
    if(align) out.align=align;
  }
  if (value['rock'] !== undefined) {
    const { coupled, slideIn, ...frame } = isRecord(value['rock']) ? value['rock'] : { coupled: undefined, slideIn: undefined };
    const angleRef = isRecord(frame['angle']) ? normalizeVarRef(frame['angle'], where + '.rock.angle', problems, join) : null;
    const turned = normalizeWorkingFrame(isRecord(value['rock']) ? (angleRef ? { ...frame, angle: 1 } : frame) : value['rock'], where + '.rock', problems, join);
    const rock: Rock | null = turned ? { ...turned, ...(angleRef ? { angle: angleRef } : {}) } : null;
    if (coupled !== undefined && coupled !== true && coupled !== 'entry') shape(problems, join, `${where}.rock.coupled must be true or "entry", or left out for a turn after the part is lowered`);
    if ((coupled === true || coupled === 'entry') && rock && typeof rock.angle === 'number' && Math.abs(rock.angle) >= 180) shape(problems, join, `${where}.rock: a coupled turn must stay under 180 degrees, its direction is ambiguous at a half turn: leave coupled out or turn less`);
    if (slideIn !== undefined && slideIn !== true) shape(problems, join, `${where}.rock.slideIn must be true, or left out to turn at the seat`);
    if (slideIn === true && coupled === true) shape(problems, join, `${where}.rock: a turn is coupled to the leg into the seat, or levelled before a flat slide in (slideIn), not both`);
    if (coupled === 'entry' && (kind !== 'path' || !Array.isArray(value['via']) || value['via'].length < 2 || slideIn !== true)) shape(problems, join, `${where}.rock: entry coupling needs a path with at least two explicit waypoints and slideIn: true`);
    if (rock) out.rock = { ...rock, ...(coupled === true || coupled === 'entry' ? { coupled } : {}), ...(slideIn === true ? { slideIn: true as const } : {}) };
  }
  if (value['dir'] !== undefined) out.dir = value['dir'];
  if (isRecord(value['distance'])) { const ref = normalizeVarRef(value['distance'], `${where}.distance`, problems, join); if (ref) out.distance = ref; }
  else if (value['distance'] !== undefined) {
    if (typeof value['distance'] !== 'number' || !Number.isFinite(value['distance'])) shape(problems, join, `${where}.distance must be a number of millimetres`);
    else out.distance = value['distance'];
  }
  if (value['via'] !== undefined) {
    if (!Array.isArray(value['via'])) shape(problems, join, `${where}.via must be seat-relative waypoints, optionally preceded by {from: "start", at: [x, y, z]} pickup offsets`);
    else out.via = value['via'];
  }
  if (value['open'] !== undefined) {
    const open = value['open'];
    if (!isRecord(open) || open['axis'] === undefined || open['through'] === undefined || typeof open['angle'] !== 'number' || !Number.isFinite(open['angle']) || open['angle'] === 0) {
      shape(problems, join, `${where}.open must be {axis: direction, through: selector of the hinge part the axis passes through, angle: degrees (not 0)}`);
    } else {
      const through = normalizeSelector(open['through'], `${where}.open.through`, problems, join);
      if (through) out.open = { axis: open['axis'], through, angle: open['angle'] };
    }
  }
  return out;
}

function instanceChoice(value: Json, where: string, problems: Problem[], join?: string): { count?: number; in?: string[]; origin?: Selector } {
  const out: { count?: number; in?: string[]; origin?: Selector } = {};
  if (value['count'] !== undefined) {
    if (typeof value['count'] !== 'number' || !Number.isInteger(value['count']) || value['count'] < 1) shape(problems, join, `${where}.count is how many of the result's instances it takes, a positive integer`);
    else out.count = value['count'];
  }
  if (value['in'] !== undefined) {
    const list = globList(value['in']);
    if (!list) shape(problems, join, `${where}.in is a glob or a list of globs over the CAD subassemblies the instances sit in`);
    else out.in = list;
  }
  if (value['origin'] !== undefined) {
    const origin = normalizeSelector(value['origin'], `${where}.origin`, problems, join);
    if (origin) out.origin = origin;
    if (value['count'] !== undefined || value['in'] !== undefined) shape(problems, join, `${where}.origin binds the one instance that started from the part it names, count and in choose among several: use one or the other`);
  }
  if (value['filter'] !== undefined) shape(problems, join, `${where}.filter is retired: a result is taken by whole instances, with count (which ones is derived from the geometry) or in (the CAD subassemblies they sit in), never by occurrence ids`);
  return out;
}

function normalizeRef(value: unknown, where: string, problems: Problem[], join?: string, binds = false): Ref | null {
  if (Array.isArray(value)) { shape(problems, join, `${where}: a base is one part reference or one result, a unit joins others as inputs with their own how`); return null; }
  if (isRecord(value) && 'result' in value) {
    if (typeof value['result'] !== 'string' || !value['result']) { shape(problems, join, `${where}.result must be a join id or a branch name`); return null; }
    if (value['merge'] !== undefined) shape(problems, join, `${where}.merge is retired: a base is one part or one unit, the others arrive into it as inputs with their own how`);
    unknownFields(value, new Set(['result', 'count', 'in', 'origin', 'filter', 'merge']), where, problems, join);
    if (value['origin'] !== undefined && !binds) shape(problems, join, `${where}.origin binds the one instance a base or a result input takes, a camera or context reference does not take instances`);
    return { result: value['result'], ...instanceChoice(value, where, problems, join) };
  }
  if (isRecord(value) && 'part' in value) {
    unknownFields(value, new Set(['part']), where, problems, join);
    const selector = normalizeSelector(value['part'], where + '.part', problems, join, { with: binds });
    return selector ? { part: selector } : null;
  }
  const selector = normalizeSelector(value, where, problems, join, { with: binds });
  return selector ? { part: selector } : null;
}

function normalizeInput(value: unknown, where: string, problems: Problem[], join?: string): Input | null {
  if (!isRecord(value)) { shape(problems, join, `${where} must be an object {part|result|stack, how}`); return null; }
  if (value['label'] !== undefined) shape(problems, join, `${where}.label is presentation: set-label`);
  if (value['repeat'] !== undefined) shape(problems, join, `${where}.repeat: copies are the instances of one join, an attachment at another seat is its own arrival`);
  unknownFields(Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'label' && k !== 'repeat' && k !== 'filter')), INPUT_FIELDS, where, problems, join);
  const sources = ['part', 'result', 'stack'].filter(key => value[key] !== undefined);
  if (sources.length !== 1) { shape(problems, join, `${where} names exactly one of part, result or stack`); return null; }
  let how: How | null = null;
  if (value['stack'] !== undefined) {
    how = value['how'] === undefined ? { kind: 'stack' } : normalizeHow(value['how'], where + '.how', problems, join);
    if (how && how.kind !== 'stack') shape(problems, join, `${where} is a stack, so its how is stack`);
  } else {
    if (value['how'] === undefined) { shape(problems, join, `${where}.how is required: how the input arrives (place, screw, slide or path)`); return null; }
    how = normalizeHow(value['how'], where + '.how', problems, join);
  }
  if (!how) return null;
  const out: Input = { how };
  if (value['leave'] !== undefined) {
    const leave = normalizeHow(value['leave'], where + '.leave', problems, join);
    if (leave && ['place', 'slide'].includes(leave.kind) && leave.distance !== undefined && !leave.open && !leave.rock && !leave.align) out.leave = leave;
    else shape(problems, join, `${where}.leave is a straight departure: place or slide with an explicit distance and without a turn`);
  }
  for(const field of ['carrier','screw'] as const) if(value[field]!==undefined) {
    const selector=normalizeSelector(value[field],where+'.'+field,problems,join);
    if(selector) out[field]=selector;
  }
  if(value['axis']!==undefined) {
    const axis=value['axis'];
    if(!isRecord(axis)) shape(problems,join,where+'.axis needs {dir, through: {part, point}}');
    else if(isVarRef(axis['dir'])) shape(problems,join,where+'.axis.dir is the part\'s own axis, written as it is: a shared direction is for approaches (how.dir and path moves)');
    else {
      unknownFields(axis,new Set(['dir','through']),where+'.axis',problems,join);
      const resolved=normalizeWorkingFrame({axis:axis['dir'],pivot:axis['through'],angle:1},where+'.axis',problems,join);
      if(resolved) out.axis={dir:axis['dir'],through:resolved.pivot};
    }
  }
  if (value['part'] !== undefined) {
    const selector = normalizeSelector(value['part'], where + '.part', problems, join, { side: true, with: true });
    if (selector) out.part = selector;
  } else if (value['result'] !== undefined) {
    if (typeof value['result'] !== 'string' || !value['result']) shape(problems, join, `${where}.result must be a join id or a branch name`);
    else out.result = value['result'];
    Object.assign(out, instanceChoice(value, where, problems, join));
  } else {
    const list = value['stack'];
    if (!Array.isArray(list) || list.length < 1) shape(problems, join, `${where}.stack must list the pieces, the screw last`);
    else {
      out.stack = list.map((item, i) => normalizeSelector(item, `${where}.stack[${i}]`, problems, join, { side: true })).filter((s): s is Selector => !!s);
      const sided = out.stack.findIndex(s => s.side !== undefined);
      if (sided >= 0 && value['carrier'] === undefined && value['axis'] === undefined) shape(problems, join, `${where}.stack[${sided}].side: a stack on a terminal screw takes the pieces on that screw's axis. Name the stack's carrier (carrier: selector) or its axis (axis: {dir, through}), then side keeps the pieces on one side of each instance's base part`);
    }
  }
  if ((value['count'] !== undefined || value['in'] !== undefined || value['origin'] !== undefined) && out.result === undefined) shape(problems, join, `${where}: count, in and origin choose instances of a result input, a part input names its parts with its selector`);
  if (value['together'] !== undefined) out.together = value['together'] === true;
  if (value['blind'] !== undefined) out.blind = value['blind'] === true;
  if (value['held'] !== undefined) {
    const held = value['held'];
    if (held === 'threaded' && out.part !== undefined && how.kind === 'screw') out.held = 'threaded';
    else if (held === true && out.part !== undefined && how.kind !== 'screw') out.held = true;
    else shape(problems, join, `${where}.held: true places a fastener without driving it; "threaded" drives a screw into a present thread without clamping future members`);
  }
  if (value['short'] !== undefined) {
    const short = value['short'];
    if (typeof short !== 'number' || !(short > 0) || out.held || !['place', 'slide', 'path', 'stack'].includes(how.kind) || how.open || how.rock || how.align) shape(problems, join, `${where}.short: a part or unit that goes in short of its seat by this many millimetres (a place, slide, path or stack input, not held, open, rocked or aligned), a later push drives it home`);
    else if (typeof how.distance === 'number' && !(how.distance > short)) shape(problems, join, `${where}.short: it stops ${short} mm short of its seat, so how.distance (where its approach starts) must be farther out`);
    else out.short = short;
  }
  if (how.kind === 'stack' && !out.stack) shape(problems, join, `${where}: a stack input lists its pieces in stack`);
  if((out.carrier||out.axis||out.screw)&&!out.stack) shape(problems,join,`${where}: carrier, axis and terminal screw belong to a stack input`);
  if(out.carrier&&out.axis) shape(problems,join,`${where}: name the carrier or one physical axis`);
  if(out.screw&&!out.carrier&&!out.axis) shape(problems,join,`${where}: an optional terminal screw needs an independent carrier or axis`);
  if((out.carrier||out.axis)&&out.together) shape(problems,join,`${where}: a magazine feeds one piece at a time`);
  if (how.rock && ((!out.part && out.result === undefined) || how.open || how.align || !['place', 'slide', 'path'].includes(how.kind))) shape(problems, join, `${where}: rock brings a loose part or a whole unit in held tilted, then turns it level, so it needs a place, slide or path input without open or align`);
  if (how.open && out.result === undefined) shape(problems, join, `${where}: open holds a whole unit on its hinge while it arrives, so it needs a result input`);
  if(how.align&&(!out.part||how.open)) shape(problems,join,`${where}: align turns a loose part clear of its receiver and needs a part input without open`);
  if (value['fit'] !== undefined) {
    const fit = value['fit'];
    if (!isRecord(fit)) shape(problems, join, `${where}.fit needs {kind, into, maxRadialMm?}`);
    else {
      unknownFields(fit, new Set(['kind', 'into', 'maxRadialMm']), where + '.fit', problems, join);
      const into = normalizeSelector(fit['into'], where + '.fit.into', problems, join);
      const bound = fit['maxRadialMm'];
      if (!['heat-set', 'press', 'thread', 'clamp'].includes(String(fit['kind']))) shape(problems, join, where + '.fit.kind is heat-set, press, thread or clamp');
      else if (bound !== undefined && (typeof bound !== 'number' || !Number.isFinite(bound) || bound <= 0 || bound > (fit['kind'] === 'clamp' ? 2 : .5))) shape(problems, join, where + '.fit.maxRadialMm is positive, at most 0.5 mm for insertion fits or 2 mm for an explicitly declared clamp');
      else if (into) out.fit = {kind: fit['kind'] as Fit['kind'], into, ...(typeof bound === 'number' ? {maxRadialMm: bound} : {})};
    }
  }
  if (value['threadedOnto'] !== undefined) {
    const mate = normalizeSelector(value['threadedOnto'], where + '.threadedOnto', problems, join);
    if (mate) out.threadedOnto = mate;
    if (!out.part || how.kind !== 'screw' || out.held || out.short !== undefined || out.part.with || out.part.supplied || how.align || how.rock) shape(problems, join, `${where}.threadedOnto belongs to one loose screwed part, without held, short, supplied members or alignment`);
  }
  if (value['threadedInto'] !== undefined) {
    const mate = normalizeSelector(value['threadedInto'], where + '.threadedInto', problems, join);
    if (mate) out.threadedInto = mate;
    if (!out.part || !['screw', 'place'].includes(how.kind) || (how.kind === 'place' && !out.held) || out.short !== undefined || out.part.with || out.part.supplied || how.align || how.rock || out.threadedOnto) shape(problems, join, `${where}.threadedInto belongs to one headed screw, driven or held, without short, supplied members, alignment or threadedOnto`);
  }
  if (out.part?.with && (how.kind === 'screw' || out.held || how.align)) shape(problems, join, `${where}.part.with: a part supplied with parts installed in it arrives with them as one rigid piece (place, slide or path, optionally rocked), not screwed, held or aligned`);
  if (out.part?.supplied && (how.kind === 'screw' || out.held || how.align)) shape(problems, join, `${where}.part.supplied: a supplied assembly arrives whole as one rigid piece (place, slide or path, optionally rocked), not screwed, held or aligned`);
  if (out.result !== undefined && (how.kind === 'screw' || how.kind === 'stack')) shape(problems, join, `${where}: a unit arrives whole (place, slide or path, optionally open on its hinge), it is not screwed or stacked: its fasteners are inputs of their own`);
  return out;
}

const OCC_NAME_FIELDS = new Set(['occ', 'name', 'path']);
function occName(value: unknown): OccName | null {
  if (!isRecord(value) || Object.keys(value).some(k => !OCC_NAME_FIELDS.has(k)) || typeof value['occ'] !== 'string' || typeof value['name'] !== 'string' || (value['path'] !== undefined && typeof value['path'] !== 'string')) return null;
  return { occ: value['occ'], name: value['name'], ...(typeof value['path'] === 'string' ? { path: value['path'] } : {}) };
}

function normalizeAcceptance(value: unknown): Acceptance | null {
  if (!isRecord(value) || !/^[a-f0-9]{64}$/.test(String(value['identity']))) return null;
  const words = (['reason', 'decision'] as const).flatMap(k => value[k] === undefined ? [] : [[k, typeof value[k] === 'string' ? value[k].trim() : ''] as const]);
  if (!words.length || words.some(([, text]) => !text)) return null;
  const base = { identity: String(value['identity']), ...Object.fromEntries(words) as { reason?: string; decision?: string } };
  if (value['code'] === 'SWEEP_COLLISION') {
    if (Object.keys(value).some(k => !['code', 'identity', 'reason', 'decision', 'mover', 'other', 'phase', 'at', 'extent', 'extentNote'].includes(k))) return null;
    const out: Acceptance = { code: 'SWEEP_COLLISION', ...base };
    for (const key of ['mover', 'other'] as const) if (value[key] !== undefined) { const o = occName(value[key]); if (!o) return null; out[key] = o; }
    if (value['phase'] !== undefined) { if (typeof value['phase'] !== 'string') return null; out.phase = value['phase']; }
    if (value['at'] !== undefined) {
      const at = value['at'];
      if (!isRecord(at) || typeof at['value'] !== 'number' || !Number.isFinite(at['value']) || !['mm', 'deg'].includes(String(at['unit'])) || Object.keys(at).some(k => k !== 'value' && k !== 'unit')) return null;
      out.at = { value: at['value'], unit: at['unit'] as 'mm' | 'deg' };
    }
    if (value['extent'] !== undefined) { if (value['extent'] !== null) return null; out.extent = null; }
    if (value['extentNote'] !== undefined) { if (typeof value['extentNote'] !== 'string') return null; out.extentNote = value['extentNote']; }
    return out;
  }
  return null;
}

function normalizeContext(value: unknown, join: string | undefined, problems: Problem[]): InspectionContext | null {
  if (!isRecord(value)) { shape(problems, join, 'context is {generator: "frame", region, choices?, standoff?, subjects?, reason}'); return null; }
  unknownFields(value, new Set(['generator', 'region', 'choices', 'compare', 'standoff', 'subjects', 'participants', 'buildCells', 'reason']), 'context', problems, join);
  const before = problems.length;
  if (value['generator'] !== undefined && value['generator'] !== FRAME_CONTEXT_GENERATOR) shape(problems, join, `context.generator names the generated design it shows: ${FRAME_CONTEXT_GENERATOR} (the Printer's frame and panels)`);
  if (value['generator'] !== undefined) for (const message of frameContextRegionProblems(value['region'])) shape(problems, join, 'context.' + message);
  else if (['region','choices','compare','standoff','subjects'].some(k=>value[k]!==undefined)) shape(problems,join,'context frame fields need generator: "frame"');
  const cells=value['buildCells'];
  if(cells!==undefined&&(!isRecord(cells)||!Object.keys(cells).length||Object.values(cells).some(m=>!isRecord(m)||!Object.keys(m).length||Object.values(m).some(v=>v!=='need'&&v!=='out'))))shape(problems,join,'context.buildCells names native matrix cells with need or out');
  const participants: ContextParticipant[] = [], ids = new Set<string>();
  if(value['participants']!==undefined){
    if(!Array.isArray(value['participants'])||!value['participants'].length) shape(problems,join,'context.participants is a non-empty list of {id, source, offset?, clip?}');
    else for(const raw of value['participants']){
      if(!isRecord(raw)){shape(problems,join,'context participant must be an object');continue;}
      unknownFields(raw,new Set(['id','source','offset','clip']),'context participant',problems,join);
      const id=raw['id'];if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,48}$/.test(id)||ids.has(id)){shape(problems,join,'context participant id must be unique, 1 to 48 letters, digits, - or _');continue;}ids.add(id);
      const source=normalizeRef(raw['source'],'context.'+id+'.source',problems,join);
      if(source&&'result'in source&&Object.keys(source).some(k=>k!=='result'))shape(problems,join,'context result borrows the whole result; use a part selector for a narrower view');
      const offset=raw['offset'];if(offset!==undefined&&(!Array.isArray(offset)||offset.length!==3||offset.some(v=>typeof v!=='number'||!Number.isFinite(v))))shape(problems,join,'context.'+id+'.offset contains three finite CAD mm values');
      if(raw['clip']!==undefined&&typeof raw['clip']!=='boolean')shape(problems,join,'context.'+id+'.clip is a boolean');
      if(raw['clip']&&value['generator']===undefined)shape(problems,join,'context.'+id+'.clip needs the generated context region');
      if(source)participants.push({id,source,...(offset!==undefined?{offset:offset as [number,number,number]}:{}),...(raw['clip']!==undefined?{clip:raw['clip'] as boolean}:{})});
    }
  }
  if(value['generator']===undefined&&!participants.length)shape(problems,join,'context needs a generator or read-only participants');
  for (const message of frameContextStandoffProblems(value['standoff'])) shape(problems, join, 'context.' + message);
  const choices = value['choices'], compare = value['compare'];
  if (choices !== undefined && (!isRecord(choices) || !Object.keys(choices).length || Object.values(choices).some(v => typeof v !== 'string' || !v))) shape(problems, join, 'context.choices is {question id of the generator\'s tree: value code}');
  if (compare !== undefined && (!isRecord(compare) || !Object.keys(compare).length || Object.values(compare).some(v => typeof v !== 'string' || !v))) shape(problems, join, 'context.compare is {host question id: the value code the compared build has}');
  const subjects = value['subjects'];
  if (subjects !== undefined && (!Array.isArray(subjects) || !subjects.length || subjects.some(v => typeof v !== 'string' || !v))) shape(problems, join, 'context.subjects is a non-empty list of frame roles (vertical, door-vertical, back, ...)');
  if (typeof value['reason'] !== 'string' || !value['reason'].trim()) shape(problems, join, 'context.reason says what the scene shows it for (the source page)');
  if (problems.length > before) return null;
  const region = value['region'] as FrameContextRegion;
  return {
    ...(value['generator']!==undefined?{generator:FRAME_CONTEXT_GENERATOR,region:{ at: region.at, from: [...region.from], to: [...region.to] }}:{}),
    ...(choices !== undefined ? { choices: { ...(choices as Record<string, string>) } } : {}),
    ...(compare !== undefined ? { compare: { ...(compare as Record<string, string>) } } : {}),
    ...(value['standoff'] !== undefined ? { standoff: { ...(value['standoff'] as Partial<Record<PanelRole, number>>) } } : {}),
    ...(subjects !== undefined ? { subjects: [...new Set(subjects as string[])] } : {}),
    ...(participants.length?{participants}:{}),
    ...(cells!==undefined?{buildCells:cells as SceneCells}:{}),
    reason: (value['reason'] as string).trim(),
  };
}

export function normalizeJoin(value: unknown, problems: Problem[]): Join | null {
  if (!isRecord(value)) { shape(problems, undefined, 'a join must be an object'); return null; }
  const id = typeof value['id'] === 'string' ? value['id'] : undefined;
  for (const [field, place] of Object.entries(RETIRED_FIELDS)) if (value[field] !== undefined) shape(problems, id, `${field} is not part of a join: ${place}`);
  unknownFields(Object.fromEntries(Object.entries(value).filter(([k]) => !(k in RETIRED_FIELDS))), JOIN_FIELDS, `join ${id ?? '(new)'}`, problems, id);
  const verb = (value['verb'] ?? 'join') as Verb;
  if (!(VERBS as readonly string[]).includes(verb)) { shape(problems, id, `verb must be one of ${VERBS.join(', ')}`); return null; }
  if (id !== undefined && !/^[A-Za-z0-9_-]{1,48}$/.test(id)) shape(problems, id, `join id ${id} must be 1 to 48 letters, digits, - or _`);
  const out: Join = { id: id ?? '', verb };
  if (value['workingFrame'] !== undefined) {
    const raw=value['workingFrame'];
    if(isRecord(raw)&&raw['offset']!==undefined){
      const offset=raw['offset'],turn=Object.fromEntries(Object.entries(raw).filter(([key])=>key!=='offset'));
      if(!Array.isArray(offset)||offset.length!==3||!offset.every(v=>typeof v==='number'&&Number.isFinite(v))) shape(problems,id,'workingFrame.offset is a finite displacement [x,y,z] in CAD millimetres');
      else if(Object.keys(turn).length){const frame=normalizeWorkingFrame(turn,'workingFrame',problems,id,true);if(frame)out.workingFrame={...frame,offset:offset as Vec3};}
      else out.workingFrame={offset:offset as Vec3};
    }else{
      const frame = normalizeWorkingFrame(raw, 'workingFrame', problems, id, true);
      if (frame) out.workingFrame = frame;
    }
  }
  if (value['base'] !== undefined) {
    const base = normalizeRef(value['base'], 'base', problems, id, true);
    if (base) out.base = base;
  }
  if (value['parts'] !== undefined) {
    if (!Array.isArray(value['parts']) || !value['parts'].length) shape(problems, id, 'parts must be a non-empty list of selectors');
    else out.parts = value['parts'].map((item, i) => normalizeSelector(item, `parts[${i}]`, problems, id, { side: !!out.base })).filter((s): s is Selector => !!s);
  }
  if (value['inputs'] !== undefined) {
    if (!Array.isArray(value['inputs'])) shape(problems, id, 'inputs must be a list');
    else out.inputs = value['inputs'].map((item, i) => normalizeInput(item, `inputs[${i}]`, problems, id)).filter((s): s is Input => !!s);
  }
  if (value['motion'] !== undefined) {
    const motion = value['motion'];
    if (!isRecord(motion) || !['translate','hinge','turn'].includes(String(motion['kind']))) shape(problems, id, 'motion must be translate, hinge, or turn with a physical pivot');
    else if (motion['kind'] === 'translate') {
      unknownFields(motion, new Set(['kind', 'dir', 'distance', 'through', 'when']), 'motion', problems, id);
      if (isVarRef(motion['dir'])) shape(problems, id, 'motion.dir is written as it is: a shared direction is for approaches (how.dir and path moves)');
      const local = typeof motion['dir'] === 'string' && motion['dir'].startsWith('part:');
      const through = motion['through'] !== undefined ? normalizeSelector(motion['through'], 'motion.through', problems, id) : null;
      if (local && !through) shape(problems, id, 'a part: direction names the part of each moving body whose own frame it is in: through');
      if (!local && motion['through'] !== undefined) shape(problems, id, 'motion.through names the part whose own frame a part: direction is in');
      const distance = isRecord(motion['distance']) ? normalizeVarRef(motion['distance'], 'motion.distance', problems, id) : typeof motion['distance'] === 'number' ? motion['distance'] : undefined;
      out.motion = { kind: 'translate', dir: motion['dir'], ...(distance !== undefined && distance !== null ? { distance } : {}), ...(local && through ? { through } : {}) };
    } else if (motion['kind'] === 'turn') {
      unknownFields(motion, new Set(['kind','axis','pivot','angle','when']), 'motion', problems, id);
      const frame = normalizeWorkingFrame({axis:motion['axis'],pivot:motion['pivot'],angle:motion['angle']}, 'motion', problems, id);
      if (frame) out.motion = {kind:'turn',...frame};
    } else {
      unknownFields(motion, new Set(['kind', 'axis', 'through', 'angle', 'when']), 'motion', problems, id);
      const through = motion['through'] !== undefined ? normalizeSelector(motion['through'], 'motion.through', problems, id) : null;
      const angle = motion['angle'];
      if (!through) shape(problems, id, 'a hinge motion names through: the pin or knuckle of the unit its axis passes through');
      if (typeof angle !== 'number' || !Number.isFinite(angle) || angle === 0) shape(problems, id, 'a hinge motion turns by angle: degrees, not 0');
      if (through && typeof angle === 'number') out.motion = { kind: 'hinge', axis: motion['axis'], through, angle };
    }
  }
  if (isRecord(value['motion']) && value['motion']['when'] !== undefined && out.motion) {
    const when = normalizeWhen(value['motion']['when'], 'motion.when', problems, id);
    if (when) out.motion.when = when;
  }
  if (value['distance'] !== undefined) {
    if (verb !== 'unscrew' && verb !== 'retighten') shape(problems, id, 'distance is how far an unscrew backs its fasteners out, or a retighten drives them home');
    else if (typeof value['distance'] !== 'number' || !(value['distance'] > 0)) shape(problems, id, 'distance must be a positive number of millimetres');
    else out.distance = value['distance'];
  }
  if (value['operations'] !== undefined) {
    const ops = value['operations'];
    const ids = new Set<string>();
    if (verb !== 'prepare' && verb !== 'inspect') shape(problems, id, 'operations belong to a prepare (stationary work on its unit) or an inspect (faces it points out)');
    else if (!Array.isArray(ops) || !ops.length) shape(problems, id, 'operations is a non-empty list of {id, faces: [{part, groups}], when?}');
    else {
      out.operations = [];
      ops.forEach((op, k) => {
        const where = `operations[${k}]`;
        if (!isRecord(op) || typeof op['id'] !== 'string' || !/^[A-Za-z0-9_-]{1,60}$/.test(op['id']) || ids.has(op['id']) || !Array.isArray(op['faces']) || !op['faces'].length) { shape(problems, id, `${where} needs a unique id (letters, digits, - or _) and faces: [{part, groups: [face group ids]}]`); return; }
        unknownFields(op, new Set(['id', 'faces', 'when', 'through']), where, problems, id);
        ids.add(op['id']);
        const faces = (op['faces'] as unknown[]).flatMap((f, i) => {
          const part = isRecord(f) ? normalizeSelector(f['part'], `${where}.faces[${i}].part`, problems, id) : null;
          const groups = isRecord(f) ? globList(f['groups']) : null;
          if (!part || !groups) { shape(problems, id, `${where}.faces[${i}] is {part: selector, groups: [face group ids]}`); return []; }
          return [{ part, groups }];
        });
        const when = op['when'] !== undefined ? normalizeWhen(op['when'], `${where}.when`, problems, id) : undefined;
        let through: { reason: string } | undefined;
        if (op['through'] !== undefined) {
          const t = op['through'];
          if (!isRecord(t) || typeof t['reason'] !== 'string' || !t['reason'].trim() || Object.keys(t).some(k => k !== 'reason')) shape(problems, id, `${where}.through is {reason}: why its faces are drawn through the part that hides them`);
          else through = { reason: t['reason'].trim() };
        }
        out.operations?.push({ id: op['id'], faces, ...(when ? { when } : {}), ...(through ? { through } : {}) });
      });
    }
  }
  if (value['context'] !== undefined) {
    const context = normalizeContext(value['context'], id, problems);
    if (verb !== 'prepare' && verb !== 'inspect' && !IN_UNIT.includes(verb)) shape(problems, id, 'context belongs to a prepare, an inspect or a move in a unit (actuate, unscrew, retighten, push): what its scene shows beside the unit');
    else if (context) out.context = context;
  }
  if (value['how'] !== undefined) {
    const approach = (raw: unknown, where: string): How | null => {
      const how = normalizeHow(raw, where, problems, id);
      if (how && (!['place', 'slide', 'path'].includes(how.kind) || how.open || how.align)) { shape(problems, id, `${where}: a given waits at the start of a place, slide or path approach, optionally rocked: never opened on a hinge or aligned`); return null; }
      if (how && how.kind !== 'path' && !(how.dir !== undefined && (isVarRef(how.distance) || (how.distance ?? 0) > 0))) { shape(problems, id, `${where}: a given waits at an authored start: a dir and a positive distance, or a path`); return null; }
      return how;
    };
    const raw = value['how'];
    if (verb !== 'given') shape(problems, id, 'how belongs to a given: the approach its parts wait at the start of, until a push drives them home along it');
    else if (out.workingFrame) shape(problems, id, 'a given waits at the start of its approach, or is worked on turned in its working frame: not both');
    else if (Array.isArray(raw)) {
      const own = raw.map((entry, i): Approach | null => {
        if (!isRecord(entry)) { shape(problems, id, `how[${i}] is {part: a part of the body, how: its approach}`); return null; }
        unknownFields(entry, new Set(['part', 'how']), `how[${i}]`, problems, id);
        const part = normalizeSelector(entry['part'], `how[${i}].part`, problems, id), how = approach(entry['how'], `how[${i}].how`);
        return part && how ? { part, how } : null;
      });
      if (!own.length) shape(problems, id, 'how lists the approach of each body that waits: {part, how}');
      else if (own.every(Boolean)) out.how = own as Approach[];
    } else {
      const how = approach(raw, 'how');
      if (how) out.how = how;
    }
  }
  if (value['returns'] !== undefined) {
    if (verb !== 'actuate') shape(problems, id, 'returns is for an actuate (a motion that goes back), not a ' + verb);
    else out.returns = value['returns'] === true;
  }
  for (const key of ['descriptor', 'initial'] as const) {
    if (value[key] === undefined) continue;
    if (verb !== 'smart') shape(problems, id, `${key} belongs to a smart object (verb smart)`);
    else if (typeof value[key] !== 'string' || !String(value[key]).trim()) shape(problems, id, `${key} must be a non-empty string`);
    else out[key] = String(value[key]).trim();
  }
  if (value['sets'] !== undefined) {
    const sets = value['sets'];
    if (verb !== 'state' && verb !== 'join' && verb !== 'actuate' && verb !== 'push') shape(problems, id, 'sets belongs to a state join, or a join, actuate or push that moves parts as it changes a smart object');
    else if (!isRecord(sets) || !Object.keys(sets).length || Object.values(sets).some(v => typeof v !== 'string' || !v.trim())) shape(problems, id, 'sets is {<smart join id>: <state>}: the state each smart object is put in');
    else out.sets = Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, String(v).trim()]));
  }
  for (const key of ['name', 'chapter'] as const) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string' || !String(value[key]).trim()) shape(problems, id, `${key} must be a non-empty string`);
    else out[key] = String(value[key]).trim();
  }
  if(value['initialVisible']!==undefined){
    if(verb!=='smart'||value['initialVisible']!==true||!out.chapter)shape(problems,id,'initialVisible is true on a smart declaration with a chapter');
    else out.initialVisible=true;
  }
  if (value['walk'] !== undefined) {
    const walk = value['walk'];
    if (walk === 'early') out.walk = 'early';
    else if (isRecord(walk) && Object.keys(walk).every(k => k === 'after' || k === 'scope') && (walk['scope'] === undefined || walk['scope'] === 'step') && typeof walk['after'] === 'string' && walk['after'].trim()) out.walk = { after: walk['after'].trim(), ...(walk['scope'] === 'step' ? { scope: 'step' } : {}) };
    else shape(problems, id, 'walk is early, {after: <join id>} for a whole branch, or {after: <join id>, scope: step} for an individual step in the same chapter');
  }
  if (value['rests'] === null) out.rests = null;
  else if (value['rests'] !== undefined) {
    const rests = value['rests'];
    if (isRecord(rests) && rests['hand'] !== undefined) {
      const viewFace = typeof rests['viewFace'] === 'string' ? rests['viewFace'].toUpperCase() as GizmoFace : undefined;
      if (rests['hand'] !== true || Object.keys(rests).some(k => !['hand', 'reason', 'viewFace'].includes(k)) || typeof rests['reason'] !== 'string' || !rests['reason'].trim() || (rests['viewFace'] !== undefined && (!viewFace || !REST_FACES.includes(viewFace)))) {
        shape(problems, id, 'rests {hand: true, reason} declares held work with no bench underneath. Optional viewFace chooses the displayed up direction, not a supporting face');
      } else out.rests = { hand: true, reason: rests['reason'].trim(), ...(viewFace ? {viewFace} : {}) };
    } else if (isRecord(rests) && isRecord(rests['face'])) {
      unknownFields(rests, new Set(['face', 'reason']), 'rests', problems, id);
      const ref = normalizeVarRef(rests['face'], 'rests.face', problems, id);
      if (ref) out.rests = { face: ref, reason: typeof rests['reason'] === 'string' ? rests['reason'].trim() : '' };
    } else if (!isRecord(rests) || Object.keys(rests).some(k => k !== 'face' && k !== 'reason') || typeof rests['face'] !== 'string' || !REST_FACES.includes(rests['face'].toUpperCase() as GizmoFace) || typeof rests['reason'] !== 'string' || !rests['reason'].trim()) {
      shape(problems, id, `rests is {face, reason}: the face of the unit that rests on the bench (${REST_FACES.join(', ')}) and why, {face: {var: name}} for a shared ground, or {hand: true, reason} for a small unit with no stable face held in the hand`);
    } else out.rests = { face: rests['face'].toUpperCase() as GizmoFace, reason: rests['reason'].trim() };
  }
  if (value['source'] !== undefined) {
    if (!['maintainer', 'connection-inferred', 'proposed', 'placeholder'].includes(String(value['source']))) shape(problems, id, 'source must be maintainer, connection-inferred, proposed or placeholder');
    else out.source = value['source'] as NonNullable<Join['source']>;
  }
  if (value['intent'] !== undefined) {
    const intent = value['intent'];
    if (!isRecord(intent)) shape(problems, id, 'intent must be {reason?, notes?, acceptances?}');
    else {
      unknownFields(intent, new Set(['reason', 'notes', 'decisions', 'acceptances']), 'intent', problems, id);
      out.intent = {};
      for (const key of ['reason', 'notes'] as const) if (intent[key] !== undefined) {
        if (typeof intent[key] !== 'string') shape(problems, id, `intent.${key} must be a string`);
        else out.intent[key] = intent[key];
      }
      if (intent['decisions'] !== undefined) {
        if (!Array.isArray(intent['decisions']) || !intent['decisions'].every(v => typeof v === 'string' && v.trim())) shape(problems, id, 'intent.decisions, kept from stored joins, is a list of strings');
        else out.intent.decisions = [...new Set(intent['decisions'] as string[])];
      }
      if (intent['acceptances'] !== undefined) {
        const items = Array.isArray(intent['acceptances']) ? intent['acceptances'].map(normalizeAcceptance) : null;
        if (!items || items.some(a => !a)) shape(problems, id, 'intent.acceptances are {code: SWEEP_COLLISION, identity (of the exact finding), reason (why it is by design, in plain words)}, with the readable fields of that finding the write fills in. Geometry gaps cannot be accepted');
        else out.intent.acceptances = items as Acceptance[];
      }
    }
  }
  const needs: Record<Verb, { base: boolean; inputs: boolean; parts: boolean }> = {
    join: { base: true, inputs: true, parts: false },
    given: { base: false, inputs: false, parts: true },
    reference: { base: false, inputs: false, parts: true },
    actuate: { base: true, inputs: false, parts: false },
    unscrew: { base: true, inputs: false, parts: true },
    retighten: { base: true, inputs: false, parts: true },
    push: { base: true, inputs: false, parts: true },
    prepare: { base: true, inputs: false, parts: false },
    inspect: { base: false, inputs: false, parts: true },
    smart: { base: false, inputs: false, parts: false },
    state: { base: false, inputs: false, parts: false },
    tool: { base: true, inputs: true, parts: false },
  };
  const need = needs[verb];
  if (need.base && !out.base) shape(problems, id, `a ${verb} needs base: the part or unit it works on`);
  if (verb === 'inspect' && out.base && !('result' in out.base)) shape(problems, id, 'an inspect works on a unit as one of its joins left it, base: {result: <join id>} (placed in that unit\'s chain), or without a base shows its parts on the bench: a part base would start a unit nothing builds');
  else if (verb === 'state' && out.base && !('result' in out.base)) shape(problems, id, 'a state join changes its smart objects on a unit as one of its joins left it, base: {result: <join id>} (placed in that unit\'s chain), or without a base keeps the scene before it: a part base would start a unit nothing builds');
  else if (!need.base && out.base && verb !== 'inspect' && verb !== 'state') shape(problems, id, `a ${verb} has no base`);
  if (need.inputs && !(out.inputs && out.inputs.length)) shape(problems, id, 'a join needs at least one input: what arrives onto the base');
  if (!need.inputs && out.inputs) shape(problems, id, `a ${verb} has no inputs`);
  if (need.parts && !(out.parts && out.parts.length) && !(verb === 'inspect' && out.context) && verb !== 'given') shape(problems, id, `a ${verb} lists its parts`);
  if (!need.parts && out.parts && verb !== 'actuate') shape(problems, id, `a ${verb} has no parts list`);
  if (verb === 'actuate' && !out.motion) shape(problems, id, 'an actuate needs motion');
  if (verb === 'prepare' && !out.operations?.length) shape(problems, id, 'a prepare names its operations: the faces it works on');
  if (verb === 'smart' && (!out.descriptor || !out.initial)) shape(problems, id, 'a smart object names its descriptor and the state it starts in (initial)');
  if (verb === 'state' && !out.sets) shape(problems, id, 'a state join names the states it sets: sets {<smart join id>: <state>}');
  if (verb !== 'tool' && out.inputs?.some(i => i.leave)) shape(problems, id, 'leave describes only the departure of a temporary tool input');
  if (verb === 'tool' && out.inputs?.some(i => !i.part || i.stack || i.held)) shape(problems, id, 'a tool stands in for parts: each input names the parts {part: ...} it stands in for and how the stand-ins go in, no results, stacks or held fasteners');
  if (verb === 'tool' && out.inputs?.some(i => i.part?.with)) shape(problems, id, 'a tool\'s stand-ins are render-only, one per part it stands in for: a part input of a tool names no parts installed in it (with)');
  if (verb === 'tool' && out.inputs?.some(i => i.part?.supplied)) shape(problems, id, 'a tool\'s stand-ins are render-only, one per part it stands in for: a part input of a tool names no supplied assembly it is one body of (supplied)');
  if (verb === 'actuate' && out.base && !('result' in out.base)) shape(problems, id, 'an actuate moves a unit: its base is {result: ...}');
  if (verb === 'push' && out.base && !('result' in out.base)) shape(problems, id, 'a push drives parts that went in short home in their unit: its base is {result: ...} and parts names them');
  if ((verb === 'unscrew' || verb === 'retighten') && out.base && !('result' in out.base)) shape(problems, id, `a ${verb} works on fasteners joined in a unit: its base is {result: ...} and parts names them`);
  if (verb !== 'actuate' && out.motion) shape(problems, id, 'only an actuate has motion');
  if ((verb === 'given' || verb === 'reference' || verb === 'smart') && out.walk) shape(problems, id, `a ${verb} has no walk`);
  if ((verb === 'given' || verb === 'reference') && out.rests) shape(problems, id, `a ${verb} adds no step: it has no rest face`);
  return out;
}

const REST_ID = 'rest';

export const isRest = (join: Pick<Join, 'verb' | 'parts'> | undefined): boolean => join?.verb === 'given' && !join.parts?.length;

export function restJoinOf(graph: Pick<Graph, 'joins'>): Join | null {
  const own = graph.joins.find(isRest);
  if (own) return own;
  return graph.joins.some(j => j.id === REST_ID) ? null : { id: REST_ID, verb: 'given' };
}

const restIsImplicit = (graph: Pick<Graph, 'joins'>): boolean => !graph.joins.some(isRest) && !graph.joins.some(j => j.id === REST_ID);

function namesResult(graph: Pick<Graph, 'joins'> & Partial<Pick<Graph, 'presentation'>>, id: string): boolean {
  if (graph.joins.some(j => resultUses(j).some(u => u.result === id) || (j.context?.participants ?? []).some(p => 'result' in p.source && p.source.result === id))) return true;
  const presentation = graph.presentation;
  return !!presentation && Object.keys(presentation.steps ?? {}).some(step => focusUses({ presentation }, step).includes(id));
}

const withRests = new WeakMap<object, object>();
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

const REST_ROOT = '\u0000rest';

export const buildsUnit = (join: Join): boolean => !!join.base;

function preinstalledForm(join: Join): string | null {
  const parts = join.parts ?? [];
  const seated = parts.filter(p => p.seatedIn);
  if (!seated.length) return null;
  const holder = seated[0]?.seatedIn as Selector;
  const cargo = seated.filter(p => JSON.stringify(p.seatedIn) === JSON.stringify(holder)).map(p => { const { seatedIn: _seatedIn, ...entry } = p; return entry; });
  return JSON.stringify({ part: { ...holder, with: cargo } });
}

export function withRestWritten<G extends Pick<Graph, 'joins'>>(graph: G): G {
  return restIsImplicit(graph) ? { ...graph, joins: [{ id: REST_ID, verb: 'given' }, ...graph.joins] } : graph;
}

export function reverseAuthoringProblems(graph: Pick<Graph, 'joins'>, suppliedForm: (join: Join) => string[] = () => []): Problem[] {
  const { rest, byId, givens, ends } = forwardConstructs(graph);
  const problems: Problem[] = givens.map(join => {
    const preinstalled = preinstalledForm(join), supplied = preinstalled ? [] : suppliedForm(join);
    return {
      code: 'REVERSE_AUTHORING_REQUIRED', join: join.id,
      message: `${join.id} is a given that lists its parts, which starts the guide from loose parts: leave them in the rest of the machine and take them off it`,
      alternatives: [
        `drop ${join.id}: its parts stay in the rest of the machine (${rest}), where no join takes them`,
        preinstalled
          ? `base the joins that used ${join.id} on the part with the parts supplied installed in it, which stay in its unit through later work and installation (${preinstalled}), or on the rest ({"result": "${rest}"}), each taking off what comes off it`
          : `base the joins that used ${join.id} on the rest ({"result": "${rest}"}) or on the part ({"part": ...}), each taking off what comes off it`,
        ...(supplied.length ? [`its parts are one supplied assembly, which comes off and goes in whole: base the joins that used ${join.id} on it, or bring it in as one input, as one of its parts with the others named in supplied, so they stay one rigid piece through later work and installation: ${supplied.join(' or, for the other variant the configurations hold, ')}`] : []),
      ],
    };
  });
  for (const { join, root } of ends) {
    const start = byId.get(root);
    const from = !start ? root : start.base && 'part' in start.base ? `the loose part its chain starts from (${start.id} takes its base from a part)` : `${start.id}, a ${start.verb} its chain starts from`;
    problems.push({
      code: 'REVERSE_AUTHORING_REQUIRED', join: join.id,
      message: `${join.id} is built from loose parts that never come off the assembled machine: its unit starts from ${from}, and no join takes it back into the rest of the machine (${rest})`,
      alternatives: [
        `take it off the rest: base the first join of its chain${start && start.id !== join.id ? ` (${start.id})` : ''} on {"result": "${rest}"}, its inputs what comes off it`,
        `or install its finished unit into a chain off the rest: a join on {"result": "${rest}"} (or a join that continues one) with the input {"result": "${join.id}"}`,
      ],
    });
  }
  return problems;
}

function forwardConstructs(graph: Pick<Graph, 'joins'>): { rest: string; byId: Map<string, Join>; givens: Join[]; disconnected: Join[]; ends: { join: Join; root: string }[] } {
  const restJoin = restJoinOf(graph), rest = restJoin?.id ?? REST_ID;
  const givens = graph.joins.filter(j => j.verb === 'given' && !!j.parts?.length);
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const restIds = new Set([...(restJoin ? [restJoin.id] : []), ...graph.joins.filter(isRest).map(j => j.id)]);
  const rootOf = (join: Join): string | null => {
    const seen = new Set<string>();
    for (let at: Join | undefined = join; at;) {
      if (seen.has(at.id)) return null;
      seen.add(at.id);
      const base = continues(at);
      if (base === null) return at.id;
      if (restIds.has(base)) return REST_ROOT;
      at = byId.get(base);
      if (!at) return null;
    }
    return null;
  };
  const units = graph.joins.filter(buildsUnit);
  const roots = new Map(units.map(j => [j.id, rootOf(j)]));
  const connected = new Set(units.filter(j => roots.get(j.id) === REST_ROOT).map(j => j.id));
  for (const queue = [...connected]; queue.length;) {
    const id = queue.pop() as string;
    const join = byId.get(id);
    if (join) for (const use of resultUses(join)) if (!connected.has(use.result) && byId.has(use.result)) { connected.add(use.result); queue.push(use.result); }
  }
  const taken = new Set(graph.joins.flatMap(j => resultUses(j).map(u => u.result)));
  const disconnected: Join[] = [], ends: { join: Join; root: string }[] = [];
  for (const join of units) {
    const root = roots.get(join.id);
    if (connected.has(join.id) || root === null || root === undefined) continue;
    disconnected.push(join);
    if (!taken.has(join.id)) ends.push({ join, root });
  }
  return { rest, byId, givens, disconnected, ends };
}

export interface ForwardIdentity { identity: string; join: string; subject?: string; what: string }

export function forwardIdentities(graph: Pick<Graph, 'joins'>): ForwardIdentity[] {
  const { byId, givens, disconnected, ends } = forwardConstructs(graph);
  const endOf = new Map<string, string>();
  const takers = new Map<string, string[]>();
  for (const j of graph.joins) for (const use of resultUses(j)) takers.set(use.result, [...(takers.get(use.result) ?? []), j.id]);
  const ended = new Set(ends.map(e => e.join.id));
  for (const join of disconnected) {
    for (let at = join.id, seen = new Set<string>(); !seen.has(at);) {
      seen.add(at);
      if (ended.has(at)) { endOf.set(join.id, at); break; }
      const next = (takers.get(at) ?? []).find(id => byId.has(id));
      if (!next) break;
      at = next;
    }
  }
  return [
    ...givens.map(join => ({ identity: `given|${join.id}`, join: join.id, what: `the given ${join.id}` })),
    ...disconnected.flatMap(join => { const end = endOf.get(join.id); return end ? [{ identity: `chain|${join.id}`, join: end, what: `the join ${join.id} in a chain that never comes off the assembled machine` }] : []; }),
  ];
}

export const baseRefs = (join: Join): Ref[] => join.base ? [join.base] : [];
export const continues = (join: Join): string | null => join.base && 'result' in join.base ? join.base.result : null;
export function resultUses(join: Join): { result: string; role: 'base' | 'input'; index: number; choice: boolean }[] {
  const out: { result: string; role: 'base' | 'input'; index: number; choice: boolean }[] = [];
  if (join.base && 'result' in join.base) out.push({ result: join.base.result, role: 'base', index: -1, choice: join.base.count !== undefined || join.base.in !== undefined || join.base.origin !== undefined });
  (join.inputs ?? []).forEach((input, i) => { if (input.result !== undefined) out.push({ result: input.result, role: 'input', index: i, choice: input.count !== undefined || input.in !== undefined || input.origin !== undefined }); });
  return out;
}

export function nextJoinId(graph: Graph): string {
  let n = graph.joins.length + 1;
  const used = new Set(graph.joins.map(j => j.id));
  while (used.has('j' + n)) n++;
  return 'j' + n;
}

const compiledGlobs = new Map<string, RegExp>();
export function globMatch(pattern: string, text: string): boolean {
  let re = compiledGlobs.get(pattern);
  if (!re) {
    const escaped = pattern.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    re = new RegExp('^' + escaped + '$');
    compiledGlobs.set(pattern, re);
  }
  return re.test(text.toLowerCase());
}

function focusUses(graph: Pick<Graph, 'presentation'>, id: string): string[] {
  const camera = presentationOf(graph, id).camera;
  return [...(camera?.focus ?? []), ...(camera?.cover?.focus ?? []), ...Object.values(camera?.heads ?? {}).flatMap(head => head.focus ?? [])].flatMap(ref => 'result' in ref ? [ref.result] : []);
}

export function presentationReferences(graph: Pick<Graph, 'presentation'>): { from: string; join: string }[] {
  const out: { from: string; join: string }[] = [];
  for (const [id, step] of Object.entries(graph.presentation?.steps ?? {})) {
    out.push({ from: `presentation.steps.${id}`, join: id });
    for (const r of focusUses(graph, id)) out.push({ from: `presentation.steps.${id}.camera`, join: r });
    if (step.camera?.orientationLink) out.push({ from: `presentation.steps.${id}.camera.orientationLink`, join: step.camera.orientationLink.join });
  }
  for (const [name, chapter] of Object.entries(graph.presentation?.chapters ?? {})) for (const choice of coverChoices(chapter.cover)) out.push({ from: `presentation.chapters.${name}.cover`, join: choice.join });
  return out;
}

export function physicalOf(graph: Graph): Json {
  const teaching = Object.fromEntries(Object.entries(graph.presentation?.steps ?? {}).flatMap(([id, s]) => s.teaching ? [[id, s.teaching]] : []));
  return { dataset: graph.dataset, positions: graph.positions, joins: graph.joins.map(j => { const { intent: _intent, ...rest } = j; return rest.rests ? { ...rest, rests: heldInHand(rest.rests) ? { hand: true } : { face: rest.rests.face } } : rest; }), teaching, ...(graph.covers ? { covers: graph.covers } : {}) };
}
