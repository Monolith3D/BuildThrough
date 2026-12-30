import { projectRecords } from './project-links.ts';
import { PLAYER_STATE } from './state-player.ts';
import { GUIDE_STATE, pages } from './state-guide.ts';
import { MATRIX_STATE } from './state-matrix.ts';
import { PROJECT_STATE } from './state-project.ts';
import { PROG_KEY, PROG_V, isBuilderDeploy } from './progress-constants.ts';
import { routeConfigCode } from './builder-route.ts';
import { isPhaseName } from './primitives.ts';
import { cfgCode } from './util.ts';
import { configurableMatrix, usesProjectBuildKey } from './dimensions.ts';
import type { BuildGuide, BuildPage, Guide, GuidePage } from './guide.ts';
import { readList } from './guide-lists.ts';

interface ProgressGroupNode { n: number; r: number; at?: number; fp?: string | undefined }
interface ProgressBuild { tot: number | null; ts: number; groups: Record<string, ProgressGroupNode> }
interface ProgressStore { v: number; builds: Record<string, ProgressBuild> }
interface LiveGroup { n: number; fp: string }
export interface OpenedGuide { project: string; open: BuildGuide | null }

const members = (): string[] => MATRIX_STATE.MAT?.combination?.members.map(({ id }) => id) ?? [];
const shownGuide = (): OpenedGuide => ({ project: PROJECT_STATE.projKey || '', open: GUIDE_STATE.OPEN });
const buildGuides = (): OpenedGuide[] => { const ids = members(); return ids.length ? ids.map(project => ({ project, open: null })) : [shownGuide()]; };
const storeKey = (project: string): string => [PROG_KEY, ...(members().length ? [members().join('+')] : []), project].join('|');

const cfgCodeForProgress = () => { try { return cfgCode() || ''; } catch (_) { return ''; } };
const buildKey = () => {
  try {
    return (usesProjectBuildKey(MATRIX_STATE.MAT) ? '' : cfgCodeForProgress() || routeConfigCode()) || PROJECT_STATE.projKey || 'build';
  } catch (_) {
    return 'build';
  }
};
const progressKeyReady = () => {
  try {
    const mat = MATRIX_STATE.MAT;
    return !(mat && (mat.axes?.length || configurableMatrix(mat))) || !!cfgCodeForProgress();
  } catch (_) {
    return true;
  }
};
const progressGroups = (b: ProgressBuild | null | undefined): Record<string, ProgressGroupNode> => b?.groups && typeof b.groups === 'object' ? b.groups : {};

const mix = (h: number, n: number) => Math.imul(h ^ n, 16777619), HASH_START = 2166136261;
function hashSig(raw: string) {
  let h = HASH_START;
  for (let i = 0; i < raw.length; i++) h = mix(h, raw.charCodeAt(i));
  return h >>> 0;
}

const phaseOf = (phase: unknown) => isPhaseName(phase) ? phase : 'Assemble';
export const stagePhase = (g: string) => phaseOf(GUIDE_STATE.GUIDE?.stages.find(stage => stage.label === g)?.phase);
export const pagePhase = (page: BuildPage) => phaseOf(page.stage.phase);

interface PartMarks { parts: number[]; lists: number[] }
const live = new WeakMap<BuildGuide, Record<string, LiveGroup>>(), legacy = new WeakMap<BuildGuide, Record<string, string>>(), partMarks = new WeakMap<Guide, PartMarks>();
function partMarksOf(guide: Guide): PartMarks {
  const known = partMarks.get(guide);
  if (known) return known;
  const parts = guide.parts.map(part => hashSig(JSON.stringify([part, guide.drawn.find(({ key }) => key === (typeof part === 'string' ? part : part[0]))])));
  const marks = { parts, lists: guide.lists.map(list => readList(list).reduce((h, at) => mix(h, parts[at] ?? 0), HASH_START)) };
  partMarks.set(guide, marks);
  return marks;
}
const LIST_NUMBERS = new Set(['of', 'standsFor', 'moving', 'acts', 'work']), AROUND_THE_WORK = new Set(['stage', 'page', 'opens', 'shows', 'lead', 'start', 'ms', 'ease', 'view', 'focus', 'keyed', 'rests', 'tile', 'cover', 'approved']);
function legacyPageMark(open: BuildGuide, page: GuidePage): string {
  const { guide } = open, { parts, lists } = partMarksOf(guide), copies = guide.copies.filter(copy => guide.pages[copy.page] === page && open.parts(copy.of).length > 0);
  return JSON.stringify({ drawn: [], ...page, copies }, (name, value: unknown) => {
    if (AROUND_THE_WORK.has(name)) return undefined;
    if (LIST_NUMBERS.has(name)) return lists[value as number];
    if (name === 'order' && Array.isArray(value)) return (value as number[]).map(at => lists[at]);
    if (name === 'drawn') return (value as [number, string, string][]).flatMap(([at, from, to]) => from === to ? [] : [[parts[at], from, to]]);
    if (name === 'on') return parts[value as number];
    if (name === 'by' || name === 'aboutBy') return [value].flat(2).map(at => typeof at === 'number' ? open.shift(at) : JSON.stringify(at));
    return name === 'faces' ? JSON.stringify(value) : value;
  });
}
function legacyGroups(open: BuildGuide | null): Record<string, string> {
  if (!open) return {};
  const known = legacy.get(open);
  if (known) return known;
  const stages = new Map<string, string[]>();
  for (const { stage: { label }, page } of open.pages) stages.set(label, [...stages.get(label) ?? [], legacyPageMark(open, page)]);
  const groups = Object.fromEntries([...stages].map(([g, sigs]) => [g, sigs.length + ':' + hashSig(sigs.join('~')).toString(36)]));
  legacy.set(open, groups);
  return groups;
}
function pageMark(open: BuildGuide, page: GuidePage, keyMark: (key: string) => number, listMark: (list: number) => number): string {
  const { guide } = open;
  const active = <T extends { of: number }>(items: readonly T[] | undefined): T[] | undefined => {
    const kept = items?.filter(({ of }) => open.parts(of).length > 0);
    return kept?.length ? kept : undefined;
  };
  const copies = guide.copies.filter(copy => guide.pages[copy.page] === page && open.parts(copy.of).length > 0)
    .map(({ by, ...copy }) => ({ ...copy, lay: active(copy.lay), ...(by ? { shift: open.copyShift({ ...copy, by }) } : {}) }));
  const activeOrder = page.order?.filter(at => open.parts(at).length > 0);
  const work = {
    drawn: [], ...page,
    lay: active(page.lay), moves: active(page.moves), marks: active(page.marks), sets: active(page.sets),
    order: activeOrder?.length ? activeOrder : undefined, copies,
  };
  return JSON.stringify(work, (name, value: unknown) => {
    if (AROUND_THE_WORK.has(name)) return undefined;
    if (LIST_NUMBERS.has(name)) return listMark(value as number);
    if (name === 'order' && Array.isArray(value)) return (value as number[]).map(listMark);
    if (name === 'drawn') return (value as [number, string, string][]).flatMap(([at, from, to]) => {
      const key = open.part(at);
      return !key || from === to ? [] : [[keyMark(key), from, to]];
    });
    if (name === 'on') {
      const raw = guide.parts[value as number], key = typeof raw === 'string' ? raw : raw?.[0];
      return key ? keyMark(key) : 0;
    }
    if (name === 'by' || name === 'aboutBy') return [value].flat(2).map(at => typeof at === 'number' ? open.shift(at) : JSON.stringify(at));
    return name === 'faces' ? JSON.stringify(value) : value;
  });
}
export function liveGroups(open: BuildGuide | null = GUIDE_STATE.OPEN): Record<string, LiveGroup> {
  if (!open) return {};
  const known = live.get(open);
  if (known) return known;
  const { guide } = open, drawn = new Map(guide.drawn.map(item => [item.key, item]));
  const keys = new Map<string, number>(), lists = new Map<number, number>();
  const keyMark = (key: string): number => {
    let mark = keys.get(key);
    if (mark === undefined) keys.set(key, mark = hashSig(JSON.stringify([key, drawn.get(key)])));
    return mark;
  };
  const listMark = (list: number): number => {
    let mark = lists.get(list);
    if (mark === undefined) {
      const sorted = [...new Set(open.parts(list))].sort();
      mark = sorted.reduce((h, key) => mix(h, keyMark(key)), HASH_START);
      lists.set(list, mark);
    }
    return mark;
  };
  const stages = new Map<string, string[]>();
  for (const { stage: { label }, page } of open.pages) stages.set(label, [...stages.get(label) ?? [], pageMark(open, page, keyMark, listMark)]);
  const groups = Object.fromEntries([...stages].map(([g, sigs]) => [g, { n: sigs.length, fp: sigs.length + ':' + hashSig(sigs.join('~')).toString(36) }]));
  live.set(open, groups);
  return groups;
}

const emptyStore = (): ProgressStore => ({ v: PROG_V, builds: {} });
const progressStorage = (): Storage | null => { try { return localStorage; } catch (_) { return null; } };

function savedStore(raw: unknown): ProgressStore | null {
  const store = raw as Partial<ProgressStore> | null;
  return store && typeof store === 'object' && typeof store.v === 'number' && store.v <= PROG_V && !!store.builds && typeof store.builds === 'object' ? store as ProgressStore : null;
}

export function readStore({ project }: OpenedGuide = shownGuide()): ProgressStore {
  let raw: unknown = null;
  try { raw = JSON.parse(progressStorage()?.getItem(storeKey(project)) || 'null'); } catch (_) { return emptyStore(); }
  const store = savedStore(raw) || emptyStore();
  store.builds = projectRecords(store.builds);
  return store;
}

function writeStore(mut: (store: ProgressStore) => void, guide = shownGuide()) {
  try {
    const area = progressStorage(), name = storeKey(guide.project);
    if (!area) return;
    try {
      const r = JSON.parse(area.getItem(name) || 'null') as { v?: unknown } | null;
      if (r && typeof r === 'object' && typeof r.v === 'number' && r.v > PROG_V) return;
    } catch (_) {}
    const s = readStore(guide), k = buildKey();
    mut(s);
    s.v = PROG_V;
    if (s.builds[k]) s.builds[k].ts = Date.now();
    area.setItem(name, JSON.stringify(s));
  } catch (_) {}
}

const sameStage = (open: BuildGuide | null, stage: string, saved: string | undefined, group: LiveGroup): boolean =>
  !saved || saved === group.fp || saved === legacyGroups(open)[stage];

function reconcileBuild(b: ProgressBuild | null | undefined, open: BuildGuide | null): ProgressBuild {
  const lg = liveGroups(open), liveTot = open?.pages.length ?? 0;
  const out: ProgressBuild = { tot: liveTot, ts: b?.ts || 0, groups: {} };
  if (!b || typeof b !== 'object') return out;
  const stored = progressGroups(b), names = Object.keys(stored);
  if (!names.length || (b.tot != null && b.tot !== liveTot && names.filter(g => lg[g]).length / names.length < 0.5)) return out;
  for (const g of names) {
    const live = lg[g], node = stored[g];
    if (!live || (node && typeof node === 'object' && !sameStage(open, g, node.fp, live))) continue;
    const inStage = (place: unknown): number => Math.max(0, Math.min(Math.floor(Number(place)) || 0, live.n - 1)), r = inStage(node?.r);
    out.groups[g] = { n: live.n, r, at: inStage(node?.at ?? r), fp: live.fp };
  }
  return out;
}

export const progForBuild = (guide: OpenedGuide = shownGuide()) =>
  reconcileBuild(progressKeyReady() ? readStore(guide).builds[buildKey()] || null : null, guide.open);
export function progressForCode(code: unknown) {
  try {
    const key = String(code || '');
    return !!key && buildGuides().some(guide => Object.keys(progressGroups(readStore(guide).builds[key])).length > 0);
  } catch (_) {
    return false;
  }
}

export function recordReach(curIdx: number) {
  if (!isBuilderDeploy() || !progressKeyReady() || !PLAYER_STATE.builderPlayGroup || PLAYER_STATE.builderPlayStart == null || PLAYER_STATE.builderPlayEnd == null) return;
  const start = PLAYER_STATE.builderPlayStart, end = PLAYER_STATE.builderPlayEnd;
  const playSteps = Array.isArray(PLAYER_STATE.builderPlaySteps) && PLAYER_STATE.builderPlaySteps.length ? PLAYER_STATE.builderPlaySteps : Array.from({ length: end - start + 1 }, (_, i) => start + i);
  const rel = playSteps.indexOf(curIdx);
  if (rel < 0) return;
  const n = playSteps.length;
  const k = buildKey();
  const g = PLAYER_STATE.builderPlayGroup;
  const tot = pages().length;
  const live = liveGroups()[g];
  writeStore(s => {
    const b = (s.builds[k] ??= { tot, ts: 0, groups: {} });
    b.tot = tot;
    const known = b.groups[g], e = known && (!live || sameStage(GUIDE_STATE.OPEN, g, known.fp, live)) ? known : (b.groups[g] = { n, r: -1 });
    e.n = n;
    e.fp = live?.fp;
    e.r = Math.max(e.r ?? -1, rel);
    e.at = rel;
  });
}

export function resumeFrom(g: string, start: number, end: number, stepIndexes: number[] | null = null) {
  const steps = Array.isArray(stepIndexes) && stepIndexes.length ? stepIndexes : Array.from({ length: end - start + 1 }, (_, i) => start + i);
  const e = progForBuild().groups[g];
  return !e || e.r >= steps.length - 1 ? steps[0] : steps[e.at ?? e.r];
}

export function persistReconcile() {
  if (!isBuilderDeploy() || !progressKeyReady()) return;
  const k = buildKey();
  if (!readStore().builds[k]) return;
  const pr = progForBuild();
  writeStore(s => {
    if (!s.builds[k]) return;
    if (Object.keys(pr.groups).length) s.builds[k] = { tot: pr.tot, ts: s.builds[k].ts || 0, groups: pr.groups };
    else delete s.builds[k];
  });
}

export function otherBuildsProgress() {
  try {
    const k = buildKey();
    return [...new Set(buildGuides().flatMap(guide => Object.entries(readStore(guide).builds)).filter(([x, build]) => x !== k && Object.keys(progressGroups(build)).length > 0).map(([x]) => x))];
  } catch (_) {
    return [];
  }
}

export function progressSwitchImpact() {
  try {
    const k = buildKey();
    const groups = buildGuides().flatMap(guide => Object.entries(readStore(guide).builds)).flatMap(([x, build]) => x === k ? [] : Object.keys(progressGroups(build)));
    return { keys: otherBuildsProgress(), total: groups.length, groups };
  } catch (_) { return { keys: [], total: 0, groups: [] }; }
}

export const switchProgressToCurrentBuild = (): void => { for (const guide of buildGuides()) writeStore(({ builds }) => { for (const code of Object.keys(builds)) if (code !== buildKey()) delete builds[code]; }, guide); };
