import { bundleLacksData, fetchData, staticBundleId } from '../data-transport.js';
import { CONFIGURATION_STATE } from '../state-configuration.js';
import { MATRIX_STATE } from '../state-matrix.js';
import { currentAssemblySource } from '../assembly-source.js';
import { MODEL_STATE } from '../state-model.js';
import { PROJECT_STATE } from '../state-project.js';
import { cfgCode, occurrenceRegistryKey } from '../util.js';
import { themePrefixed, buildFileStem } from '../build-file-stem.js';
import { THEME } from '../theme.js';
import { bomItemForOccurrence, bomItemInSource, bomLists, itemDisplayName, manifestParts, type BomSource } from '../bom.js';
import { DS_LABELS } from '../projects.js';
import { projectFileLabel } from '../project-selector.js';
import { isLocalHost } from '../deploy-flags.js';
import { isPhaseSurfaceAvailable, isPhaseSurfaceOffered } from '../phase-surfaces.js';
import { activeBuild } from '../sequence.js';
import { partNamesDocument, type PartNamesDocument } from '../part-names.js';
import { chosenGantrySize, sizesMember, sizingBaselineMm, sizingDocument, type SizingDocument } from '../configure-sizing.js';
import { at, must } from '../checked.js';
import { slots, type MemberSlot } from '../member-slots.js';
import { matrixTabs, resolveBuildConfig, type BuildConfig } from '../build-lanes.js';
import { effectiveDimensionValues } from '../dimensions.js';
import { matrixExclusion, selectedMatrixRows, selectedOccurrenceIds } from '../matrix-selection-domain.js';
import { configureGroupHides, wholeBuildTab } from '../configure-hidden.js';
import { memberConfig } from '../pairs.js';
import { hiddenParts, memberStepAlignments, type DatumSpanShift } from '../members.js';
import type { MatrixDocument } from '../matrix-document.js';
import { stepAdapterFor } from './adapters/index.js';
import { configureHidden, RECIPE_LINK, resolvedStepBuild, type ConfigureHidden, type ConfigureSequence, type HiddenPart, type ManifestPart, type MissingSource, type ResolvedStepBuild, type StepAdapter, type StepManifest } from './adapter.js';
import type { MatrixConfig } from '../matrix-selection.js';
import { sourceId, type AssemblyInput, type AssemblyProgress, type AssemblyStats, type BeltPart, type BuildPart, type ExtrusionPart, type Matrix16, type RailPart, type StepSource } from './assembler.js';
import { IDENTITY16, multiply, toRowMajorClean } from './step-structure.js';
import type { KernelProgress, KernelTimings } from './kernel.js';

export const STEP_DOWNLOAD_SURFACE = 'builder.step-download';
export const SOURCE_MIRROR = 'https://raw.githubusercontent.com/';
export const LOCAL_SOURCE_PARAM = 'stepSource';
export const LOCAL_RECIPE_VERSION_PARAM = 'recipeVersion';

export interface StepDownloadProgress {
  phase: 'prepare' | 'kernel' | 'files' | 'read' | 'generate' | 'write';
  fraction: number;
  text: string
}
export interface AssembledStep {
  step: Uint8Array;
  fileName: string;
  size: { x: number; y: number } | null;
  missing: MissingSource[];
  stats: AssemblyStats;
  kernel: KernelTimings & { cold: boolean; instanceMs: number };
  wallMs: number
}
export interface StepAssemblyContext {
  readonly project: string;
  readonly dsKey: string | null;
  readonly dataset: typeof PROJECT_STATE.DS;
  readonly base: string;
  readonly label: string;
  readonly fileName: string;
  readonly matrix: typeof MATRIX_STATE.MAT;
  readonly adapter: StepAdapter;
  readonly config: Readonly<Record<string, unknown>>;
  readonly cfgSize: Readonly<Record<string, number>> | null;
  readonly ownGantry: boolean;
  readonly gantrySize: Readonly<{ x: number; y: number }>;
  readonly sizing: SizingDocument | null;
  readonly build: ResolvedStepBuild | null;
  readonly hidden: ConfigureHidden;
  readonly unlisted?: ReadonlySet<string>;
  readonly parts: readonly ManifestPart[];
  readonly sequence: ConfigureSequence | null;
  readonly smartObjects: unknown;
  readonly groupNames: Readonly<Record<string, string>> | undefined;
  readonly recipeVersion: string | undefined;
  readonly sourceUrl: (url: string) => string | null;
  readonly nameOf: (comp: string, occId?: string) => string;
  readonly members?: readonly { readonly context: StepAssemblyContext; readonly poses: readonly Matrix16[]; readonly datumSpan?: DatumSpanShift }[];
  readonly alignmentError?: string;
}
export interface StepAssemblyOptions {
  fileName?: string;
  snapshot?: StepAssemblyContext | null;
  timeoutMs?: number;
  signal?: AbortSignal
}

const project = () => String(PROJECT_STATE.projKey || PROJECT_STATE.DS?.project || PROJECT_STATE.dsKey || '');
const urlParams = () => {
  try {
    return new URLSearchParams(String(location.search || ''));
  } catch {
    return new URLSearchParams();
  }
};
const localPage = () => {
  try {
    return typeof location !== 'undefined' && isLocalHost(location.hostname);
  } catch {
    return false;
  }
};
const pageUrl = () => { try { return typeof location !== 'undefined' ? location.href : ''; } catch { return ''; } };

export function githubFile(url: string): { owner: string; repo: string; ref: string; path: string } | null {
  const text = String(url || '');
  const hit = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/.exec(text)
    || /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(text);
  return hit ? { owner: must(hit[1], 'the GitHub owner'), repo: must(hit[2], 'the GitHub repository'), ref: must(hit[3], 'the GitHub branch'), path: must(hit[4], 'the GitHub path') } : null;
}

export function sameSiteFile(url: string, page = pageUrl()): string | null {
  if (!page || githubFile(url)) return null;
  try {
    const resolved = new URL(String(url || '').trim(), page);
    return resolved.origin === new URL(page).origin ? resolved.href : null;
  } catch {
    return null;
  }
}

export function stepSourceUrl(url: string, local = localPage(), asked = urlParams().get(LOCAL_SOURCE_PARAM), page = pageUrl()): string | null {
  const file = githubFile(url);
  if (!file) return sameSiteFile(url, page);
  if (local && asked) return (asked.endsWith('/') ? asked : asked + '/') + file.repo + '/' + file.path;
  return SOURCE_MIRROR + file.owner + '/' + file.repo + '/' + file.ref + '/' + file.path;
}

export function linksStepFiles(matrix: { rows?: readonly { files?: readonly { url?: string }[] }[] } | null | undefined, page = pageUrl()): boolean {
  return (matrix?.rows || []).some(row => (row.files || []).some(file => {
    const url = String(file?.url || '');
    return (/\.(?:step|stp)$/i.test(url) || RECIPE_LINK.test(url)) && !!(githubFile(url) || sameSiteFile(url, page));
  }));
}

const slotKey = (slot: MemberSlot) => slot.ds === PROJECT_STATE.DS ? project() : String(slot.id || slot.ds?.project || slot.ds?.id || '');
const slotStepOffered = (key: string, ds: typeof PROJECT_STATE.DS, mat: typeof MATRIX_STATE.MAT): boolean => {
  const answer = stepAdapterFor(key, ds);
  return !!(key && mat && answer && (answer.sourcesFromTree === false || linksStepFiles(mat))
    && (isPhaseSurfaceOffered(STEP_DOWNLOAD_SURFACE, key) || (isPhaseSurfaceAvailable(STEP_DOWNLOAD_SURFACE, key) && urlParams().has('stepdownload'))));
};
export function stepDownloadOffered(): boolean {
  const matrix = MATRIX_STATE.MAT, c = matrix?.combination, list = slots();
  if (!matrix) return false;
  return c && list.length > 1
    ? list.every(s => !!s.MAT && slotStepOffered(slotKey(s), s.ds, c.members.find(m => m.id === slotKey(s))?.matrix ?? s.MAT))
    : slotStepOffered(project(), PROJECT_STATE.DS, matrix);
}

export function stepProjectLabel(key: string, prefix = THEME.prefix): string {
  const label = String(DS_LABELS[key] || key || '').trim();
  return !prefix || themePrefixed(label, prefix) ? label : prefix + ' ' + label;
}

export function buildDownloadStem(): string {
  const key = project(), name = projectFileLabel(key, DS_LABELS[key] || key);
  return buildFileStem(key, cfgCode(), name ? { ...DS_LABELS, [key]: name } : DS_LABELS);
}
export const stepDownloadFileName = (): string => buildDownloadStem() + '.step';

async function fetchJson(url: string, noStore = false): Promise<unknown> {
  const response = await (staticBundleId() && !/^https?:\/\//i.test(url) ? fetchData(url) : fetch(url, noStore ? { cache: 'no-store' } : {}));
  if (!response.ok) throw new Error(url.split('/').pop() + ' HTTP ' + response.status);
  return response.json();
}

async function fetchSmartObjects(base: string): Promise<unknown> {
  const path = base + 'smart_objects.json';
  if (bundleLacksData(path)) return null;
  const response = await (staticBundleId() ? fetchData(path) : fetch(path));
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('smart_objects.json HTTP ' + response.status);
  return response.json();
}

const DEVELOPER_DETAIL = /https?:\/\/|[\\/]|\b[\w.-]+\.(?:json|step|stp|glb|gltf|wasm|m?js|ts|hdr)\b/i;

export function stepFailureReason(error: unknown): string {
  const raw = String(error instanceof Error ? error.message : error ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return 'The STEP file could not be made.';
  if (DEVELOPER_DETAIL.test(raw)) {
    const status = /\bHTTP (\d{3})\b/.exec(raw);
    return status ? 'A file it needs could not be downloaded (HTTP ' + status[1] + ').' : 'A file it needs could not be read.';
  }
  const sentence = raw.charAt(0).toUpperCase() + raw.slice(1);
  return /[.!?)]$/.test(sentence) ? sentence : sentence + '.';
}

const DEFAULT_JOB_TIMEOUT_MS = 180_000;
interface PendingJob {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  progress: (message: Record<string, unknown>) => void;
  cleanup: () => void
}
let worker: Worker | null = null, nextId = 1;
const pending = new Map<number, PendingJob>();

function retireWorker(error: Error): void {
  const jobs = [...pending.values()];
  pending.clear();
  worker?.terminate();
  worker = null;
  jobs.forEach(job => {
    job.cleanup();
    job.reject(error);
  });
}

function stepWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<Record<string, unknown>>) => {
    const data = event.data || {};
    const id = Number(data.id);
    const job = pending.get(id);
    if (!job) return;
    if (data.type === 'progress') {
      job.progress(data);
      return;
    }
    pending.delete(id);
    job.cleanup();
    if (data.type === 'done') job.resolve(data);
    else job.reject(new Error(String(data.message || 'The STEP file could not be made.')));
  };
  worker.onerror = event => retireWorker(new Error(event.message || 'The STEP worker stopped.'));
  return worker;
}

const PHASES: Record<string, [number, number]> = { prepare: [0, 0.03], kernel: [0.03, 0.35], files: [0.35, 0.62], read: [0.62, 0.82], generate: [0.82, 0.88], write: [0.88, 1] };
const scaled = (phase: string, done: number, total: number) => {
  const [from, to] = PHASES[phase] || [0, 1];
  return from + (to - from) * (total > 0 ? Math.min(1, Math.max(0, done / total)) : 0);
};
const megabytes = (bytes: number) => (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0);

export function partName(comp: string, occId?: string, bom?: BomSource | null, names?: PartNamesDocument | null): string {
  const row = occId ? (bom === undefined ? bomItemForOccurrence(occId) : bomItemInSource(occId, bom))?.row : null;
  return itemDisplayName('', String(row?.name || String(comp || '').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/, '')), names);
}

function isKitSourceUrl(url: string, kitRepository?: string): boolean {
  if (!kitRepository) return false;
  const gh = githubFile(url);
  if (gh) return `${gh.owner}/${gh.repo}`.toLowerCase() === kitRepository.toLowerCase();
  const repo = kitRepository.split('/').pop()?.toLowerCase();
  return !!repo && url.toLowerCase().includes('/' + repo + '/');
}

export function missingFromStats(stats: AssemblyStats, parts: readonly { name: string; shown: boolean; file?: string }[], kitRepository?: string): MissingSource[] {
  const out: MissingSource[] = [];
  const failed = new Set<string>();
  const named = new Set<string>();
  for (const source of stats.sources) if (source.error) {
    failed.add(source.id || source.url);
    if (!named.has(source.url)) {
      named.add(source.url);
      out.push({ what: source.label, file: source.label, kit: isKitSourceUrl(source.url, kitRepository), reason: source.error || 'not read' });
    }
  }
  const tally = (indices: readonly number[], skipFailed: boolean, reason: string) => {
    const counts = new Map<string, number>();
    for (const i of indices) {
      const part = parts[i];
      if (part && (!skipFailed || !(part.file && failed.has(part.file)))) counts.set(part.name, (counts.get(part.name) || 0) + 1);
    }
    counts.forEach((count, what) => out.push({ what, count, reason }));
  };
  tally(stats.unplaced, true, 'no published file carries it');
  tally(stats.unfitted || [], false, 'no published file holds it in the shape the Builder draws');
  return out;
}

const isIdentity16 = (m: Matrix16): boolean => m.every((v, i) => Math.abs(v - at(IDENTITY16, i)) <= 1e-12);
const applyPose = (pose: Matrix16, m: Matrix16): number[] => isIdentity16(pose) ? [...m] : multiply(pose, m);
const transformPoint = (m: Matrix16, p: readonly number[]): number[] => [0, 4, 8].map(r => at(m, r) * at(p, 0) + at(m, r + 1) * at(p, 1) + at(m, r + 2) * at(p, 2) + at(m, r + 3));
function memberHidden(mat: MatrixDocument, cfg: BuildConfig, parts: readonly ManifestPart[], sequence: ConfigureSequence | null, slotHides: ((key: string) => boolean) | undefined, pairHidden: ReadonlySet<string> | undefined, paths: readonly string[] | undefined): ConfigureHidden {
  const selected = selectedOccurrenceIds(mat, cfg), excluded = matrixExclusion(mat, cfg).excludedOccurrenceIds;
  const hides = sequence ? configureGroupHides(sequence, wholeBuildTab(matrixTabs(mat))) : (slotHides ?? (() => false));
  const outOfBuild = new Set<string>(), hidden = new Set<string>();
  for (const part of parts) if (part.occId) {
    const out = (!!paths && !String(part.path || '').split('+').some(s => paths.includes(s))) || !!pairHidden?.has(part.occId) || (excluded.has(part.occId) && !selected.has(part.occId));
    if (out) outOfBuild.add(part.occId); if (out || hides(occurrenceRegistryKey(part.occId))) hidden.add(part.occId);
  }
  for (const key of new Set([...Object.keys(sequence?.roleGroup || {}), ...(sequence?.groups || []).flatMap(g => g?.members || [])])) if (!key.startsWith('occ|') && hides(key)) hidden.add(key);
  return { outOfBuild, hidden };
}
const axisIndexOf = (axis: 'x' | 'y' | 'z') => axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
const spanDeltaFor = (span: DatumSpanShift | undefined, id: string | readonly string[] | undefined, pt: readonly number[] | undefined): number => {
  if (!span) return 0;
  if (typeof id === 'string' && span.offsets.has(id)) return span.offsets.get(id) ?? 0;
  if (Array.isArray(id)) {
    let found: number | undefined;
    for (const occ of id as readonly string[]) {
      const move = span.offsets.get(occ);
      if (move === undefined) continue;
      if (found !== undefined && Math.abs(found - move) > 0.05) throw new Error('A part crosses both ends.');
      found = move;
    }
    if (found !== undefined) return found;
  }
  const ai = axisIndexOf(span.axis);
  return pt && pt.length > ai ? (at(pt, ai) <= span.mid + 0.05 ? -1 : 1) * span.delta / 2 : 0;
};
const applySpanMatrix = (span: DatumSpanShift | undefined, move: number, m: Matrix16): Matrix16 => {
  if (!span || !move) return m;
  const out = [...m];
  const row = axisIndexOf(span.axis) * 4 + 3;
  out[row] = at(m, row) + move;
  return out;
};
function mergeMemberManifests(entries: readonly { context: StepAssemblyContext; poses: readonly Matrix16[]; datumSpan?: DatumSpanShift; manifest: StepManifest }[]): StepManifest {
  const sources: StepSource[] = [], parts: BuildPart[] = [], extrusions: ExtrusionPart[] = [], rails: RailPart[] = [], belts: BeltPart[] = [], missing: MissingSource[] = [], hidden: HiddenPart[] = [], groupNames: Record<string, string> = {}, usedIds = new Set<string>();
  let groups: AssemblyInput['groups'], size: { x: number; y: number } | null = null;
  for (const { context: mc, poses: rawPoses, datumSpan, manifest } of entries) {
    const poses = rawPoses.length ? rawPoses : [IDENTITY16], first = at(poses, 0), prefix = mc.project + '\u0000', idMap = new Map<string, string>(), fg = manifest.input.groups?.frame ? [manifest.input.groups.frame] : undefined;
    size ||= manifest.size; groups ||= manifest.input.groups; Object.assign(groupNames, mc.groupNames, manifest.input.groupNames);
    const shiftMat = (m: Matrix16, id?: string | readonly string[], center?: readonly number[]) => applySpanMatrix(datumSpan, spanDeltaFor(datumSpan, id, center ?? [at(m, 3), at(m, 7), at(m, 11)]), m);
    for (const source of manifest.input.sources) {
      const rawId = sourceId(source), { seats, seatIds, ...clean } = source;
      let nextId = prefix + rawId;
      for (let n = 2; usedIds.has(nextId); n++) nextId = `${prefix}${rawId}#${String(n)}`;
      usedIds.add(nextId); if (!idMap.has(rawId)) idMap.set(rawId, nextId);
      sources.push({ ...clean, id: nextId, ...(seats ? { seats: poses.flatMap(p => seats.map((s, idx) => applyPose(p, shiftMat(s, seatIds?.[idx])))) } : {}), ...(source.seatAt ? { seatAt: applyPose(first, source.seatAt) } : {}) });
    }
    for (const part of manifest.input.parts) {
      const single = part.placements.length <= 1, pid = single ? part.id : undefined, pCenter = part.center && part.center.length >= 3 ? part.center : undefined;
      parts.push({ ...part, ...(part.file ? { file: idMap.get(part.file) ?? (prefix + part.file) } : {}), ...(part.at ? { at: applyPose(first, part.at) } : {}), ...(pCenter ? { center: isIdentity16(first) ? [...pCenter] : transformPoint(first, pCenter) } : {}), placements: poses.flatMap(pose => part.placements.map(p => applyPose(pose, shiftMat(p, pid, single ? pCenter : undefined)))) });
    }
    const placeGen = <T extends { matrix: Matrix16; group?: readonly string[] }>(list: readonly T[]) => list.flatMap(i => poses.map(p => ({ ...i, matrix: applyPose(p, shiftMat(i.matrix)), ...(i.group || !fg ? {} : { group: fg }) })));
    extrusions.push(...placeGen(manifest.input.extrusions)); rails.push(...placeGen(manifest.input.rails));
    belts.push(...manifest.input.belts.flatMap(b => poses.map(p => ({ ...b, matrix: applyPose(p, shiftMat(b.matrix)) }))));
    missing.push(...manifest.missing); hidden.push(...manifest.hidden);
  }
  const input: AssemblyInput = { name: entries.map(e => e.context.label).join(' + ') + (size ? ` ${String(size.x)} x ${String(size.y)}` : ''), sources, parts, extrusions, rails, belts, ...(groups ? { groups } : {}), ...(Object.keys(groupNames).length ? { groupNames } : {}) };
  return { input, config: Object.assign({}, ...entries.map(e => e.manifest.config)) as Record<string, unknown>, missing, hidden, size };
}
const withUnlisted = (mc: StepAssemblyContext, bom?: BomSource | null): StepAssemblyContext => Object.freeze({ ...mc, unlisted: new Set(mc.parts.map(p => p.occId).filter(id => !bomLists(id, bom))) });
export function captureStepAssemblyContext(options: { fileName?: string | undefined } = {}): StepAssemblyContext | null {
  const matrix = MATRIX_STATE.MAT, local = localPage(), params = urlParams(), asked = params.get(LOCAL_SOURCE_PARAM), page = pageUrl();
  const askedVersion = local ? (params.get(LOCAL_RECIPE_VERSION_PARAM) || '').trim() : '', fileName = options.fileName || stepDownloadFileName();
  const sourceUrl = (url: string): string | null => stepSourceUrl(url, local, asked, page), rawGantrySize = chosenGantrySize();
  const c = matrix?.combination, list = slots(), combined = !!(matrix && c && list.length > 1), fullCfg = CONFIGURATION_STATE.treeCfg || {};
  const effSize = combined ? effectiveDimensionValues(matrix, CONFIGURATION_STATE.cfgSize, fullCfg) : {}, mergedSize = combined ? { ...(CONFIGURATION_STATE.cfgSize || {}), ...effSize } : CONFIGURATION_STATE.cfgSize;
  const cfgSize = mergedSize ? Object.freeze({ ...mergedSize }) : null;
  const gantrySize = Object.freeze(combined ? { x: Number(effSize.build_x ?? rawGantrySize?.x ?? sizingBaselineMm()), y: Number(effSize.build_y ?? rawGantrySize?.y ?? sizingBaselineMm()) } : (rawGantrySize ? { ...rawGantrySize } : { x: sizingBaselineMm(), y: sizingBaselineMm() }));
  const buildContext = (slot: MemberSlot | null, mKey: string, mDs: typeof PROJECT_STATE.DS, mMat: MatrixDocument, mAdapter: StepAdapter, localCfg: Record<string, unknown>, build: ResolvedStepBuild | null, parts: readonly ManifestPart[], hidden: ConfigureHidden, sequence: ConfigureSequence | null, isPrimary: boolean): StepAssemblyContext => {
    const namesDoc = isPrimary ? partNamesDocument() : (slot?.partNames ?? null), rawGroups = namesDoc?.groups, byOcc = new Map<string, string>();
    const resolveName = (comp: string, occId?: string) => isPrimary ? partName(comp, occId) : partName(comp, occId, slot?.bom ?? null, namesDoc);
    for (const part of parts) if (part.occId && !byOcc.has(part.occId)) byOcc.set(part.occId, resolveName(part.comp, part.occId));
    return Object.freeze({ project: mKey, dsKey: isPrimary ? PROJECT_STATE.dsKey : (mDs?.id ?? null), dataset: mDs, base: String(mDs?.base || ''), label: stepProjectLabel(mKey), fileName, matrix: mMat, adapter: mAdapter, config: Object.freeze({ ...localCfg }), cfgSize, ownGantry: combined, gantrySize, sizing: (slot ? sizesMember(slot) : isPrimary) ? sizingDocument() : null, build, hidden: Object.freeze({ outOfBuild: new Set(hidden.outOfBuild), hidden: new Set(hidden.hidden) }), parts: Object.freeze([...parts]), sequence, smartObjects: isPrimary ? MODEL_STATE.smartObjectDescriptors : (slot?.smartObjects ?? null), groupNames: rawGroups ? Object.freeze({ ...rawGroups }) : undefined, recipeVersion: askedVersion || mDs?.recipeVersion || undefined, sourceUrl, nameOf: (comp: string, occId?: string) => (occId ? byOcc.get(occId) : undefined) ?? resolveName(comp, occId) });
  };
  if (combined && matrix && c) {
    const pairHidden = hiddenParts(fullCfg), members: { readonly context: StepAssemblyContext; readonly poses: readonly Matrix16[]; readonly datumSpan?: DatumSpanShift }[] = [];
    let alignments: ReturnType<typeof memberStepAlignments> | null = null, alignmentError: string | undefined, lead: StepAssemblyContext | null = null;
    try { alignments = memberStepAlignments(matrix, fullCfg, CONFIGURATION_STATE.cfgSize); } catch (error) { alignmentError = error instanceof Error ? error.message : String(error); }
    for (const slot of list) {
      const mKey = slotKey(slot), mDs = slot.ds, mAdapter = stepAdapterFor(mKey, mDs), mEntry = c.members.find(m => m.id === mKey), mMat = mEntry?.matrix ?? slot.MAT;
      if (!mDs?.base || !mMat || !mAdapter) return null;
      const isPrimary = mDs === PROJECT_STATE.DS, localCfg = mEntry ? memberConfig(c, mEntry, fullCfg) : { ...(slot.config || {}) }, resolvedCfg = resolveBuildConfig(mMat, localCfg);
      const rows = selectedMatrixRows(mMat, resolvedCfg).map(r => r.id || r.name).filter((v): v is string => typeof v === 'string' && !!v);
      const parts = manifestParts(slot.MANIFEST) as unknown as ManifestPart[], sequence = isPrimary ? currentAssemblySource() : (slot.sequence ?? null), aligned = alignments?.get(mKey);
      const mc = withUnlisted(buildContext(slot, mKey, mDs, mMat, mAdapter, localCfg, Object.freeze({ config: Object.freeze({ ...resolvedCfg }), rows: Object.freeze(rows) }), parts, memberHidden(mMat, resolvedCfg, parts, sequence, slot.hides, pairHidden.get(mKey), aligned?.paths), sequence, isPrimary), isPrimary ? undefined : slot.bom ?? null);
      if (isPrimary) lead = mc; members.push(Object.freeze({ context: mc, poses: Object.freeze((aligned?.poses ?? []).map(p => Object.freeze(toRowMajorClean(p)))), ...(aligned?.datumSpan ? { datumSpan: aligned.datumSpan } : {}) }));
    }
    const baseCtx = lead ?? members[0]?.context ?? null;
    return baseCtx ? Object.freeze({ ...baseCtx, members: Object.freeze(members), ...(alignmentError ? { alignmentError } : {}) }) : null;
  }
  const key = project(), dataset = PROJECT_STATE.DS, answer = stepAdapterFor(key, dataset);
  if (!dataset?.base || !matrix || !answer) return null;
  const active = activeBuild() as { config?: Record<string, unknown>; rows?: string[] } | null;
  const resolved = active?.config && Array.isArray(active.rows) ? { config: { ...active.config }, rows: [...active.rows] } : resolvedStepBuild(fullCfg);
  const parts = manifestParts(MODEL_STATE.MANIFEST) as unknown as ManifestPart[], sequence = currentAssemblySource();
  return withUnlisted(buildContext(null, key, dataset, matrix, answer, fullCfg, resolved ? Object.freeze({ config: Object.freeze({ ...resolved.config }), rows: Object.freeze([...resolved.rows]) }) : null, parts, configureHidden((resolved?.config ?? fullCfg) as MatrixConfig, sequence, parts.map(p => p.occId), matrix), sequence, true));
}
const runAdapterManifest = async (mc: StepAssemblyContext): Promise<StepManifest> => mc.adapter.manifest({ ...mc, config: { ...mc.config }, build: mc.build ? { config: { ...mc.build.config }, rows: [...mc.build.rows] } : null, smartObjects: mc.smartObjects ? mc.smartObjects : await fetchSmartObjects(mc.base), fetchJson: path => fetchJson(path, true) });

export async function assembleBuildStep(onProgress: (progress: StepDownloadProgress) => void = () => {}, options: StepAssemblyOptions = {}): Promise<AssembledStep> {
  if (options.signal?.aborted) throw new Error('The STEP download was cancelled.');
  const t0 = performance.now();
  onProgress({ phase: 'prepare', fraction: 0, text: 'Preparing the parts list' });
  const context = 'snapshot' in options ? options.snapshot : captureStepAssemblyContext(options.fileName !== undefined ? { fileName: options.fileName } : {});
  if (!context) throw new Error('Open a build first.');
  if (context.alignmentError) throw new Error(context.alignmentError);
  const fileName = options.fileName || context.fileName;
  const manifest = context.members?.length
    ? mergeMemberManifests(await Promise.all(context.members.map(async entry => ({ ...entry, manifest: await runAdapterManifest(entry.context) }))))
    : await runAdapterManifest(context);
  const { sources, parts, extrusions, rails } = manifest.input;
  if (!sources.length && !parts.length && !extrusions.length && !rails.length) throw new Error('This build links no published subassembly files to read.');
  if (!context.members?.length && context.groupNames) manifest.input.groupNames = { ...context.groupNames };
  if (options.signal?.aborted) throw new Error('The STEP download was cancelled.');
  const id = nextId++, timeoutMs = options.timeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const signal = options.signal;
    const onAbort = () => retireWorker(new Error('The STEP download was cancelled.'));
    const timer = timeoutMs > 0 ? setTimeout(() => retireWorker(new Error('The STEP file took too long to build.')), timeoutMs) : undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(id, {
resolve, reject, cleanup, progress: message => {
        const phase = String(message.phase || '');
        if (phase === 'kernel') {
          const p = message as unknown as KernelProgress;
          onProgress({ phase: 'kernel', fraction: scaled('kernel', p.loaded, p.total), text: 'Downloading the CAD engine · ' + megabytes(p.loaded) + ' of ' + megabytes(p.total) + ' MB, the first time only' });
          return;
        }
        const p = message as unknown as AssemblyProgress;
        const text = phase === 'files' ? 'Fetching the CAD files · ' + p.done + ' of ' + p.total + ', ' + megabytes(p.bytes || 0) + ' MB'
          : phase === 'read' ? 'Reading the part files · ' + p.done + ' of ' + p.total
            : phase === 'generate' ? 'Drawing the frame and belts' : 'Writing the STEP file';
        onProgress({ phase: phase as StepDownloadProgress['phase'], fraction: scaled(phase, p.done, p.total), text });
      }
});
    try { stepWorker().postMessage({ type: 'assemble', id, input: manifest.input }); }
    catch (error) {
      pending.delete(id);
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
  const stats = done.stats as AssemblyStats, kitRepo = context.members?.find(m => m.context.dataset?.kitRepository)?.context.dataset?.kitRepository ?? context.dataset?.kitRepository;
  return {
step: done.step as Uint8Array, fileName, size: manifest.size, missing: [...manifest.missing, ...missingFromStats(stats, manifest.input.parts, kitRepo)], stats,
    kernel: done.kernel as AssembledStep['kernel'], wallMs: Math.round(performance.now() - t0)
};
}
