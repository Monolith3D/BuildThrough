import { projectRecords, storedDatasetId } from './project-links.js';
import { PLAYER_STATE } from './state-player.js';
import { AUTHORED_STATE } from './state-authored.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { at, must } from './checked.js';
import { BUNDLE_VERSION, PROGRESS_STORAGE, PROG_KEY, PROG_V, isBuilderDeploy } from './progress-constants.js';
import { routeConfigCode } from './builder-route.js';
import { isPhaseName } from './primitives.js';
import { timelineVisible, type TimelineStep, type TimelineSequence } from './stage-timeline.js';
import { consumerPreviewVariant, stepAffectsVariant } from './sequence.js';
import { cfgCode } from './util.js';
import { singleBuildMatrix } from './build-lanes.js';
import type { BuildSpec } from './build-resolve.js';
import type { BuilderRegistryEntry } from './state.js';

interface ProgressGroupNode { n: number | null; r: number; fp?: string | undefined }
interface ProgressBuild { tot: number | null; ts: number; groups: Record<string, ProgressGroupNode> }
interface ProgressStore { v: number; builds: Record<string, ProgressBuild>; stamp?: unknown }
interface LiveGroup { n: number; fp: string }
interface LiveTopology {
  seq: TimelineSequence | null;
  registry: Map<string, BuilderRegistryEntry> | null;
  build: BuildSpec | null;
  key: string;
  entries: { s: TimelineStep; i: number }[];
  groups: Record<string, LiveGroup>
}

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

const frozenVisSig = new WeakMap<readonly unknown[], string>();
function visSig(v: unknown) {
  if (!Array.isArray(v) || !v.length) return '';
  const frozen = Object.isFrozen(v), known = frozen ? frozenVisSig.get(v) : undefined;
  if (known !== undefined) return known;
  const sig = [...new Set(v.map(String))].sort().join(',');
  if (frozen) frozenVisSig.set(v, sig);
  return sig;
}
function hashSig(raw: string) {
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

export function stagePhase(g: string) {
  const s = SEQUENCE_STATE.SEQ?.steps?.find(x => groupName(x) === g);
  return s && isPhaseName(s.phase) ? s.phase : 'Assemble';
}

let liveTopologyCache: LiveTopology = { seq: null, registry: null, build: null, key: '', entries: [], groups: {} };
function liveTopology(): LiveTopology {
  const seq = SEQUENCE_STATE.SEQ;
  if (!seq?.steps) return { seq: null, registry: null, build: null, key: '', entries: [], groups: {} };
  const registry = MODEL_STATE.registry || null;
  const build = MODEL_STATE.BUILD || null;
  const vi = consumerPreviewVariant();
  const key = [buildKey(), SEQUENCE_STATE.seqRev || 0, SEQUENCE_STATE.SEQDOC?._rev || 0, AUTHORED_STATE.AUTHORED?._rev || 0, seq.steps.length, registry?.size || 0, vi].join('|');
  if (liveTopologyCache.seq === seq && liveTopologyCache.registry === registry && liveTopologyCache.build === build && liveTopologyCache.key === key) return liveTopologyCache;
  const filter = !!(isBuilderDeploy() && build && registry?.size);
  const entries = seq.steps.map((s, i) => ({ s, i })).filter(({ s }) => !filter || stepAffectsVariant(s, vi));
  const working: Record<string, string[]> = {};
  for (const { s } of entries) {
    const g = groupName(s);
    if (!g) continue;
    (working[g] ??= []).push('s:' + visSig(timelineVisible(seq, s, 'start')) + '|f:' + visSig(timelineVisible(seq, s, 'finish')));
  }
  const groups: Record<string, LiveGroup> = {};
  for (const [g, sigs] of Object.entries(working)) groups[g] = { n: sigs.length, fp: sigs.length ? sigs.length + ':' + hashSig(sigs.join('~')) : '0:0' };
  return (liveTopologyCache = { seq, registry, build, key, entries, groups });
}

const emptyStore = (): ProgressStore => ({ v: PROG_V, builds: {} });
const progressStorage = (): Storage | null => {
  try {
    return PROGRESS_STORAGE === 'session' && typeof sessionStorage !== 'undefined' ? sessionStorage : typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (_) {
    return null;
  }
};
const progressStamp = () => ({ rev: Number((SEQUENCE_STATE.SEQDOC || SEQUENCE_STATE.CONFIGURE_SCENE)?._rev || 0) || 0, bundle: BUNDLE_VERSION });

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

export function readStore(): ProgressStore {
  let raw: unknown = null;
  try { raw = JSON.parse(progressStorage()?.getItem(PROG_KEY) || 'null'); } catch (_) { return emptyStore(); }
  const stamp = (raw && typeof raw === 'object' && (raw as { stamp?: unknown }).stamp) as { rev?: unknown; bundle?: unknown } | undefined;
  if (stamp && typeof stamp === 'object') {
    const now = progressStamp();
    if (Number(stamp.rev) !== now.rev || String(stamp.bundle) !== now.bundle) return emptyStore();
  }
  const store = migrateStore(raw) || emptyStore();
  store.builds = projectRecords(store.builds, storedDatasetId);
  return store;
}

function writeStore(mut: (store: ProgressStore) => void) {
  try {
    const area = progressStorage();
    if (!area) return;
    try {
      const r = JSON.parse(area.getItem(PROG_KEY) || 'null') as { v?: unknown } | null;
      if (r && typeof r === 'object' && typeof r.v === 'number' && r.v > PROG_V) return;
    } catch (_) {}
    const s = readStore(), k = buildKey();
    mut(s);
    s.v = PROG_V;
    s.stamp = progressStamp();
    if (s.builds[k]) s.builds[k].ts = Date.now();
    Object.keys(s.builds).forEach(x => { if (x !== k) delete s.builds[x]; });
    try { area.setItem(PROG_KEY, JSON.stringify(s)); } catch {
      const ks = Object.keys(s.builds).filter(x => x !== k).sort((a, b) => (must(s.builds[a], 'build ' + a).ts || 0) - (must(s.builds[b], 'build ' + b).ts || 0));
      while (ks.length) {
        const oldest = ks.shift();
        if (oldest) delete s.builds[oldest];
        try {
          area.setItem(PROG_KEY, JSON.stringify(s));
          break;
        } catch (_) {}
      }
    }
  } catch (_) {}
}

export const liveGroups = () => liveTopology().groups;

function reconcileBuild(b: ProgressBuild | null | undefined, lg: Record<string, LiveGroup>): ProgressBuild {
  const liveTot = liveTopology().entries.length;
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

export const progForBuild = () => reconcileBuild(progressKeyReady() ? readStore().builds[buildKey()] || null : null, liveGroups());
export function progressForCode(code: unknown) {
  try {
    const key = String(code || '');
    return !!key && Object.keys(progressGroups(readStore().builds[key])).length > 0;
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
  const tot = liveTopology().entries.length;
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
    const s = readStore();
    return Object.keys(s.builds).filter(x => x !== k && Object.keys(progressGroups(s.builds[x])).length > 0);
  } catch (_) {
    return [];
  }
}

export function progressSwitchImpact() {
  try {
    const k = buildKey();
    const s = readStore();
    const keys: string[] = [];
    const groups: string[] = [];
    for (const x of Object.keys(s.builds)) {
      if (x === k) continue;
      const names = Object.keys(progressGroups(s.builds[x]));
      if (names.length) {
        keys.push(x);
        groups.push(...names);
      }
    }
    return { keys, total: groups.length, groups };
  } catch (_) { return { keys: [], total: 0, groups: [] }; }
}

export function switchProgressToCurrentBuild() { try { writeStore(s => { s.builds = {}; }); } catch (_) {} }

export function groupName(s: TimelineStep | null | undefined) {
  if (s?.group != null && s.group !== '') return s.group;
  const id = s?.id || '', m = id.match(/^pdf_(.+)_\d+$/) || id.match(/^(.+)_g\d+$/);
  return m ? at(m, 1).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Steps';
}
