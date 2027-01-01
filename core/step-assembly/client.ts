import { bundleLacksData, fetchData, staticBundleId } from '../data-transport.js';
import type { MATRIX_STATE } from '../state-matrix.js';
import type { Guide } from '../guide.js';
import { currentProjectKey, type PROJECT_STATE } from '../state-project.js';
import { cfgCode } from '../util.js';
import { themePrefixed, buildFileStem } from '../build-file-stem.js';
import { THEME } from '../theme.js';
import { bomItemInSource, bomLists, itemDisplayName, manifestParts } from '../bom.js';
import { labelOf, projectLabels } from '../datasets.js';
import { projectFileLabel } from '../project-selector.js';
import { isLocalHost } from '../deploy-flags.js';
import { isPhaseSurfaceAvailable } from '../phase-surfaces.js';
import { at, must } from '../checked.js';
import { currentBuild, guideOf, type BuildProject } from '../build-projects.js';
import type { PluginContext } from '../project-plugins.js';
import { resolveBuildConfig } from '../build-lanes.js';
import { selectedMatrixRows } from '../matrix-selection-domain.js';
import { hiddenParts, type ConfigureHidden } from '../configure-hidden.js';
import { standsOf, type DatumSpanShift } from '../build-scene.js';
import { stepAdapterFor } from './adapters/index.js';
import { RECIPE_LINK, type HiddenPart, type ManifestPart, type MissingSource, type ResolvedStepBuild, type StepAdapter, type StepManifest } from './adapter.js';
import { lacksParts, sourceId, type AssemblyInput, type AssemblyProgress, type AssemblyStats, type BeltPart, type LongerPart, type BuildPart, type ExtrusionPart, type RailPart, type StepSource } from './assembler.js';
import { IDENTITY16, multiply, type Matrix16 } from '../matrix.js';
import { toRowMajorClean } from './step-structure.js';
import type { KernelProgress, KernelTimings } from './kernel.js';
import { ensureMemberDrawing } from '../generated-member-specs.js';
import { answered, isAbsent, patientReader, type PatientReader } from '../patient-read.js';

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
  readonly dataset: typeof PROJECT_STATE.DS;
  readonly base: string;
  readonly label: string;
  readonly fileName: string;
  readonly matrix: typeof MATRIX_STATE.MAT;
  readonly adapter: StepAdapter;
  readonly config: Readonly<Record<string, unknown>>;
  readonly cfgSize: Readonly<Record<string, number>> | null;
  readonly of: PluginContext;
  readonly build: ResolvedStepBuild | null;
  readonly hidden: ConfigureHidden;
  readonly unlisted?: ReadonlySet<string>;
  readonly parts: readonly ManifestPart[];
  readonly guide: Guide | null;
  readonly smartObjects: unknown;
  readonly groupNames: Readonly<Record<string, string>> | undefined;
  readonly recipeVersion: string | undefined;
  readonly sourceUrl: (url: string) => string | null;
  readonly nameOf: (comp: string, occId?: string) => string;
  readonly members?: readonly { readonly context: StepAssemblyContext; readonly poses: readonly Matrix16[]; readonly datumSpan?: DatumSpanShift }[];
  readonly misplaced?: Error;
}
export interface StepAssemblyOptions {
  fileName?: string;
  snapshot?: StepAssemblyContext | null;
  timeoutMs?: number;
  signal?: AbortSignal
}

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
const pageUrl = () => { try { return globalThis.document?.baseURI || location.href; } catch { return ''; } };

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

const offersStep = ({ id, ds, matrix }: BuildProject): boolean => {
  const adapter = stepAdapterFor(id, ds);
  return !!(id && matrix && adapter && (adapter.sourcesFromTree === false || linksStepFiles(matrix))
    && isPhaseSurfaceAvailable(STEP_DOWNLOAD_SURFACE, id));
};
export const stepDownloadOffered = (): boolean => currentBuild().projects.every(offersStep);

export function stepProjectLabel(key: string, prefix = THEME.prefix): string {
  const label = String(labelOf(key) || key || '').trim();
  return !prefix || themePrefixed(label, prefix) ? label : prefix + ' ' + label;
}

export function buildDownloadStem(): string {
  const key = currentProjectKey(), name = projectFileLabel(key, labelOf(key) || key);
  return buildFileStem(key, cfgCode(), { ...projectLabels(), ...(name ? { [key]: name } : {}) });
}
export const stepDownloadFileName = (): string => buildDownloadStem() + '.step';

async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
  const response = await (staticBundleId() && !/^https?:\/\//i.test(url) ? fetchData(url, (path, options) => fetch(path, { ...options, signal })) : fetch(url, { cache: 'no-store', signal }));
  return answered(response, url.split('/').pop()).json();
}

async function fetchSmartObjects(base: string, signal: AbortSignal): Promise<unknown> {
  const path = base + 'smart_objects.json';
  if (bundleLacksData(path)) return null;
  const response = await (staticBundleId() ? fetchData(path, (url, options) => fetch(url, { ...options, signal })) : fetch(path, { signal }));
  if (response.status === 404) return null;
  return answered(response, 'smart_objects.json').json();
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

export function missingFromStats(stats: Pick<AssemblyStats, 'unplaced' | 'unfitted'>, parts: readonly { name: string }[]): MissingSource[] {
  const out: MissingSource[] = [];
  const tally = (indices: readonly number[], reason: string) => {
    const counts = new Map<string, number>();
    for (const i of indices) {
      const part = parts[i];
      if (part) counts.set(part.name, (counts.get(part.name) || 0) + 1);
    }
    counts.forEach((count, what) => out.push({ what, count, reason }));
  };
  tally(stats.unplaced, 'no published file carries it');
  tally(stats.unfitted || [], 'no published file holds it in the shape the Builder draws');
  return out;
}

const isIdentity16 = (m: Matrix16): boolean => m.every((v, i) => Math.abs(v - at(IDENTITY16, i)) <= 1e-12);
const applyPose = (pose: Matrix16, m: Matrix16): number[] => isIdentity16(pose) ? [...m] : multiply(pose, m);
const transformPoint = (m: Matrix16, p: readonly number[]): number[] => [0, 4, 8].map(r => at(m, r) * at(p, 0) + at(m, r + 1) * at(p, 1) + at(m, r + 2) * at(p, 2) + at(m, r + 3));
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
  const sources: StepSource[] = [], parts: BuildPart[] = [], extrusions: ExtrusionPart[] = [], rails: RailPart[] = [], belts: BeltPart[] = [], longer: LongerPart[] = [], missing: MissingSource[] = [], hidden: HiddenPart[] = [], groupNames: Record<string, string> = {}, usedIds = new Set<string>();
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
    longer.push(...placeGen(manifest.input.longer ?? []).map(part => ({ ...part, file: idMap.get(part.file) ?? part.file })));
    belts.push(...manifest.input.belts.flatMap(b => poses.map(p => ({ ...b, matrix: applyPose(p, shiftMat(b.matrix)) }))));
    missing.push(...manifest.missing); hidden.push(...manifest.hidden);
  }
  const input: AssemblyInput = { name: entries.map(e => e.context.label).join(' + ') + (size ? ` ${String(size.x)} x ${String(size.y)}` : ''), sources, parts, extrusions, rails, belts, ...(longer.length ? { longer } : {}), ...(groups ? { groups } : {}), ...(Object.keys(groupNames).length ? { groupNames } : {}) };
  return { input, config: Object.assign({}, ...entries.map(e => e.manifest.config)) as Record<string, unknown>, missing, hidden, size };
}
export function captureStepAssemblyContext(options: { fileName?: string | undefined } = {}): StepAssemblyContext | null {
  const local = localPage(), params = urlParams(), asked = params.get(LOCAL_SOURCE_PARAM), page = pageUrl();
  const askedVersion = local ? (params.get(LOCAL_RECIPE_VERSION_PARAM) || '').trim() : '', fileName = options.fileName || stepDownloadFileName();
  const sourceUrl = (url: string): string | null => stepSourceUrl(url, local, asked, page);
  const build = currentBuild(), { projects } = build, cfgSize = Object.freeze({ ...build.size });
  const contextOf = (project: BuildProject): StepAssemblyContext | null => {
    const { id, ds, matrix, guide, partNames, bom } = project, adapter = stepAdapterFor(id, ds);
    if (!ds?.base || !matrix || !adapter) return null;
    const config = resolveBuildConfig(matrix, project.config), parts = manifestParts(project.manifest) as unknown as ManifestPart[], hidden = hiddenParts(build, { ...project, config }, parts);
    const rows = selectedMatrixRows(matrix, config).filter(({ occurrences }) => !occurrences?.length || !occurrences.every(part => hidden.outOfBuild.has(part))).map(row => row.id || row.name).filter((v): v is string => typeof v === 'string' && !!v);
    const names = new Map<string, string>(), nameOf = (comp: string, occId?: string) => itemDisplayName('', String((occId && bomItemInSource(occId, bom)?.row.name) || String(comp || '').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/, '')), partNames);
    for (const { occId, comp } of parts) if (occId && !names.has(occId)) names.set(occId, nameOf(comp, occId));
    return Object.freeze({
      project: id, dataset: ds, base: String(ds.base), label: stepProjectLabel(id), fileName, matrix, adapter, config: Object.freeze({ ...project.config }), cfgSize, of: Object.freeze({ build, project }),
      build: Object.freeze({ config: Object.freeze({ ...config }), rows: Object.freeze(rows) }), hidden: Object.freeze(hidden),
      unlisted: new Set(parts.map(part => part.occId).filter(occId => !bomLists(occId, bom))), parts: Object.freeze([...parts]), guide, smartObjects: project.smartObjects, groupNames: partNames?.groups ? Object.freeze({ ...partNames.groups }) : undefined,
      recipeVersion: askedVersion || ds.recipeVersion || undefined, sourceUrl, nameOf: (comp: string, occId?: string) => (occId ? names.get(occId) : undefined) ?? nameOf(comp, occId),
    });
  };
  const contexts = projects.map(contextOf), lead = contexts[projects.indexOf(guideOf(build))];
  if (!lead || contexts.includes(null)) return null;
  if (projects.length < 2) return lead;
  const { stands, lost } = standsOf(build), [misplaced] = lost.values();
  const members = (contexts as StepAssemblyContext[]).map(context => {
    const stand = stands.get(context.project), poses = stand ? stand.poses?.map(pose => stand.frame.clone().multiply(pose)) ?? [stand.frame] : [];
    return Object.freeze({ context, poses: Object.freeze(poses.map(pose => Object.freeze(toRowMajorClean(pose)))), ...(stand?.span ? { datumSpan: stand.span } : {}) });
  });
  return Object.freeze({ ...lead, members: Object.freeze(members), ...(misplaced ? { misplaced } : {}) });
}
const runAdapterManifest = async (mc: StepAssemblyContext, unread: Set<string>, read: PatientReader): Promise<StepManifest> => mc.adapter.manifest({
  ...mc, unread, config: { ...mc.config }, build: mc.build ? { config: { ...mc.build.config }, rows: [...mc.build.rows] } : null, smartObjects: mc.smartObjects ? mc.smartObjects : await read(({ signal }) => fetchSmartObjects(mc.base, signal)),
  fetchJson: path => read(({ signal }) => fetchJson(path, signal)).catch((error: unknown) => { if (!isAbsent(error)) unread.add(path); throw error; }),
});
function unreadError(lost: readonly { url: string; error?: string | undefined }[], sources: readonly { url: string }[]): Error {
  const urls = new Set(lost.map(({ url }) => url)), of = new Set([...urls, ...sources.map(({ url }) => url)]).size;
  return new Error(urls.size === of ? 'Its part files could not be read.' : `${String(urls.size)} of its ${String(of)} part files could not be read.`, { cause: lost.map(({ url, error }) => url + ': ' + String(error)) });
}

export async function assembleBuildStep(onProgress: (progress: StepDownloadProgress) => void = () => {}, options: StepAssemblyOptions = {}): Promise<AssembledStep> {
  if (options.signal?.aborted) throw new Error('The STEP download was cancelled.');
  const t0 = performance.now();
  onProgress({ phase: 'prepare', fraction: 0, text: 'Preparing the parts list' });
  const context = 'snapshot' in options ? options.snapshot : captureStepAssemblyContext(options.fileName !== undefined ? { fileName: options.fileName } : {});
  if (!context) throw new Error('Open a build first.');
  if (context.misplaced) throw context.misplaced;
  const fileName = options.fileName || context.fileName;
  const unread = new Set<string>(), read = patientReader();
  const projects = context.members?.length ? context.members.map(entry => entry.context) : [context];
  await Promise.all(projects.map(project => ensureMemberDrawing(project.dataset, read)));
  if (options.signal?.aborted) throw new Error('The STEP download was cancelled.');
  const manifest = context.members?.length
    ? mergeMemberManifests(await Promise.all(context.members.map(async entry => ({ ...entry, manifest: await runAdapterManifest(entry.context, unread, read) }))))
    : await runAdapterManifest(context, unread, read);
  const { sources, parts, extrusions, rails, belts } = manifest.input;
  if (unread.size) throw unreadError([...unread].map(url => ({ url, error: 'it could not be read' })), sources);
  if (![sources, parts, extrusions, rails, belts].some(list => list.length)) throw new Error('This build links no published subassembly files to read.');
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
  const stats = done.stats as AssemblyStats;
  const lost = stats.sources.filter(({ error }) => error), empty = !stats.placedFromFiles && !stats.placedReused && !stats.generated.length;
  if (lost.length && (empty || lacksParts(manifest.input, stats))) throw unreadError(lost, stats.sources);
  if (empty) throw new Error('No published file carries any of its parts.');
  return {
    step: done.step as Uint8Array, fileName, size: manifest.size, missing: [...manifest.missing, ...missingFromStats(stats, manifest.input.parts)], stats,
    kernel: done.kernel as AssembledStep['kernel'], wallMs: Math.round(performance.now() - t0)
};
}
