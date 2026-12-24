import { projectRecords, storedDatasetId } from './project-links.js';
import { PLAYER_STATE } from './state-player.js';
import { GUIDE_STATE, pages } from './state-guide.js';
import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { must } from './checked.js';
import { BUNDLE_VERSION, PROGRESS_STORAGE, PROG_KEY, PROG_V, isBuilderDeploy } from './progress-constants.js';
import { routeConfigCode } from './builder-route.js';
import { isPhaseName } from './primitives.js';
import { cfgCode } from './util.js';
import { singleBuildMatrix } from './build-lanes.js';
import { partnerOf } from './build-projects.js';
import type { BuildGuide, BuildPage, Guide } from './guide.js';
import { readList } from './guide-lists.js';

interface ProgressGroupNode { n: number | null; r: number; fp?: string | undefined }
interface ProgressBuild { tot: number | null; ts: number; groups: Record<string, ProgressGroupNode> }
interface ProgressStore { v: number; builds: Record<string, ProgressBuild>; stamp?: unknown }
interface LiveGroup { n: number; fp: string }
export interface OpenedGuide { project: string; open: BuildGuide | null; guide?: Guide | null }

const shownGuide = (): OpenedGuide => ({ project: PROJECT_STATE.projKey || '', open: GUIDE_STATE.OPEN, guide: GUIDE_STATE.GUIDE });
const buildGuides = (): OpenedGuide[] => MATRIX_STATE.MAT?.combination?.members.map(({ id }) => id === PROJECT_STATE.projKey ? shownGuide() : { project: id, open: null, guide: partnerOf(id)?.guide ?? null }) ?? [shownGuide()];
const storeKey = (project: string): string => MATRIX_STATE.MAT?.combination ? PROG_KEY + '|' + project : PROG_KEY;

const cfgCodeForProgress = () => { try { return cfgCode() || ''; } catch (_) { return ''; } };
const buildKey = () => {
  try {
    return (singleBuildMatrix(MATRIX_STATE.MAT) ? '' : cfgCodeForProgress() || routeConfigCode()) || PROJECT_STATE.dsKey || 'build';
  } catch (_) {
    return 'build';
  }
};
const progressKeyReady = () => {
  try {
    return !(MATRIX_STATE.MAT && Array.isArray(MATRIX_STATE.MAT.axes) && MATRIX_STATE.MAT.axes.length) || !!cfgCodeForProgress();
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

const live = new WeakMap<BuildGuide, Record<string, LiveGroup>>(), listSigs = new WeakMap<Guide, number[]>();
function listSigsOf(guide: Guide): number[] {
  const known = listSigs.get(guide);
  if (known) return known;
  const parts = guide.parts.map(part => hashSig(JSON.stringify(part))), lists = guide.lists.map(list => readList(list).reduce((h, at) => mix(h, parts[at] ?? 0), HASH_START));
  listSigs.set(guide, lists);
  return lists;
}
export function liveGroups(open: BuildGuide | null = GUIDE_STATE.OPEN): Record<string, LiveGroup> {
  if (!open) return {};
  const known = live.get(open);
  if (known) return known;
  const lists = listSigsOf(open.guide), stages = new Map<string, string[]>();
  for (const { id, stage: { label }, page: { shows, opens = shows } } of open.pages) stages.set(label, [...stages.get(label) ?? [], [id, lists[opens], lists[shows]].join('|')]);
  const groups = Object.fromEntries([...stages].map(([g, sigs]) => [g, { n: sigs.length, fp: sigs.length + ':' + hashSig(sigs.join('~')).toString(36) }]));
  live.set(open, groups);
  return groups;
}

const emptyStore = (): ProgressStore => ({ v: PROG_V, builds: {} });
const progressStorage = (): Storage | null => {
  try {
    return PROGRESS_STORAGE === 'session' && typeof sessionStorage !== 'undefined' ? sessionStorage : typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (_) {
    return null;
  }
};
const progressStamp = (guide: Guide | null = GUIDE_STATE.GUIDE) => ({ rev: Number(guide?.rev || 0) || 0, bundle: BUNDLE_VERSION });

function migrateStore(raw: unknown): ProgressStore | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { v?: unknown; builds?: unknown } & Record<string, unknown>;
  if (typeof r.v === 'number') return r.v <= PROG_V && r.builds && typeof r.builds === 'object' ? r as ProgressStore : null;
  if (!Object.values(r).some(e => !!e && typeof e === 'object' && 'done' in e && Array.isArray(e.done))) return null;
  const out = emptyStore();
  for (const [k, v] of Object.entries(r)) {
    if (!v || typeof v !== 'object' || !('done' in v) || !Array.isArray(v.done)) continue;
    const groups: Record<string, ProgressGroupNode> = {};
    v.done.forEach(g => {
      const name = String(g || '');
      if (name) groups[name] = { n: null, r: -1 };
    });
    out.builds[k] = { tot: null, ts: 0, groups };
  }
  return out;
}

export function readStore({ project, open, guide = open?.guide }: OpenedGuide = shownGuide()): ProgressStore {
  let raw: unknown = null;
  try { raw = JSON.parse(progressStorage()?.getItem(storeKey(project)) || 'null'); } catch (_) { return emptyStore(); }
  const stamp = (raw && typeof raw === 'object' && (raw as { stamp?: unknown }).stamp) as { rev?: unknown; bundle?: unknown } | undefined;
  if (stamp && typeof stamp === 'object') {
    const now = progressStamp(guide);
    if (Number(stamp.rev) !== now.rev || String(stamp.bundle) !== now.bundle) return emptyStore();
  }
  const store = migrateStore(raw) || emptyStore();
  store.builds = projectRecords(store.builds, storedDatasetId);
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
    s.stamp = progressStamp(guide.guide);
    if (s.builds[k]) s.builds[k].ts = Date.now();
    Object.keys(s.builds).forEach(x => { if (x !== k) delete s.builds[x]; });
    try { area.setItem(name, JSON.stringify(s)); } catch {
      const ks = Object.keys(s.builds).filter(x => x !== k).sort((a, b) => (must(s.builds[a], 'build ' + a).ts || 0) - (must(s.builds[b], 'build ' + b).ts || 0));
      while (ks.length) {
        const oldest = ks.shift();
        if (oldest) delete s.builds[oldest];
        try {
          area.setItem(name, JSON.stringify(s));
          break;
        } catch (_) {}
      }
    }
  } catch (_) {}
}

function reconcileBuild(b: ProgressBuild | null | undefined, lg: Record<string, LiveGroup>, liveTot: number): ProgressBuild {
  const out: ProgressBuild = { tot: liveTot, ts: b?.ts || 0, groups: {} };
  if (!b || typeof b !== 'object') return out;
  const stored = progressGroups(b), names = Object.keys(stored);
  if (!names.length || (b.tot != null && b.tot !== liveTot && names.filter(g => lg[g]).length / names.length < 0.5)) return out;
  for (const g of names) {
    const live = lg[g], node = stored[g];
    if (!live || (node && typeof node === 'object' && node.fp && node.fp !== live.fp)) continue;
    const r = !node || typeof node !== 'object' ? 0 : node.n == null ? live.n - 1 : Math.max(0, Math.min(Number.isFinite(Math.floor(Number(node.r))) ? Math.floor(Number(node.r)) : 0, live.n - 1));
    out.groups[g] = { n: live.n, r, fp: live.fp };
  }
  return out;
}

export const progForBuild = (guide: OpenedGuide = shownGuide()) => reconcileBuild(progressKeyReady() ? readStore(guide).builds[buildKey()] || null : null, liveGroups(guide.open), guide.open?.pages.length ?? 0);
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
    const e = (b.groups[g] ??= { n, r: -1 });
    e.n = n;
    e.fp = live?.fp;
    e.r = Math.max(e.r ?? -1, rel);
  });
}

export function resumeFrom(g: string, start: number, end: number, stepIndexes: number[] | null = null) {
  const steps = Array.isArray(stepIndexes) && stepIndexes.length ? stepIndexes : Array.from({ length: end - start + 1 }, (_, i) => start + i);
  const e = progForBuild().groups[g];
  return !e || e.r == null || e.r <= 0 || e.r >= steps.length - 1 ? steps[0] : steps[Math.min(steps.length - 1, e.r + 1)];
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

export const switchProgressToCurrentBuild = (): void => { for (const guide of buildGuides()) writeStore(() => {}, guide); };
