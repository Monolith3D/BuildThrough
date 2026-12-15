import { bundleLacksData, fetchData, staticBundleId } from '../data-transport.js';
import { CONFIGURATION_STATE } from '../state-configuration.js';
import { MATRIX_STATE } from '../state-matrix.js';
import { currentAssemblySource } from '../assembly-source.js';
import { MODEL_STATE } from '../state-model.js';
import { PROJECT_STATE } from '../state-project.js';
import { cfgCode } from '../util.js';
import { themePrefixed, buildFileStem } from '../build-file-stem.js';
import { THEME } from '../theme.js';
import { bomItemForOccurrence, itemDisplayName, manifestParts } from '../bom.js';
import { DS_LABELS } from '../projects.js';
import { projectFileLabel } from '../project-selector.js';
import { isLocalHost } from '../deploy-flags.js';
import { isPhaseSurfaceAvailable, isPhaseSurfaceOffered } from '../phase-surfaces.js';
import { activeBuild } from '../sequence.js';
import { partNamesDocument } from '../part-names.js';
import { chosenGantrySize, sizingBaselineMm, sizingDocument, type SizingDocument } from '../configure-sizing.js';
import { must } from '../checked.js';
import { stepAdapterFor } from './adapters/index.js';
import { configureHidden, RECIPE_LINK, resolvedStepBuild, type ConfigureHidden, type ManifestPart, type MissingSource, type ResolvedStepBuild, type StepAdapter } from './adapter.js';
import type { MatrixConfig } from '../matrix-selection.js';
import type { AssemblyProgress, AssemblyStats } from './assembler.js';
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
  readonly parts: readonly ManifestPart[];
  readonly sequence: ReturnType<typeof currentAssemblySource>;
  readonly smartObjects: unknown;
  readonly groupNames: Readonly<Record<string, string>> | undefined;
  readonly recipeVersion: string | undefined;
  readonly sourceUrl: (url: string) => string | null;
  readonly nameOf: (comp: string, occId?: string) => string;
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

export function stepDownloadOffered(): boolean {
  const key = project(), answer = stepAdapterFor(key, PROJECT_STATE.DS);
  if (!key || !MATRIX_STATE.MAT || !answer || (answer.sourcesFromTree !== false && !linksStepFiles(MATRIX_STATE.MAT))) return false;
  return isPhaseSurfaceOffered(STEP_DOWNLOAD_SURFACE, key) || (isPhaseSurfaceAvailable(STEP_DOWNLOAD_SURFACE, key) && urlParams().has('stepdownload'));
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

export function partName(comp: string, occId?: string): string {
  const row = occId ? bomItemForOccurrence(occId)?.row : null;
  return itemDisplayName('', String(row?.name || String(comp || '').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/, '')));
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

export function captureStepAssemblyContext(options: { fileName?: string | undefined } = {}): StepAssemblyContext | null {
  const key = project();
  const dataset = PROJECT_STATE.DS;
  const base = String(dataset?.base || '');
  const matrix = MATRIX_STATE.MAT;
  const answer = stepAdapterFor(key, dataset);
  if (!base || !matrix || !answer) return null;
  const config = Object.freeze({ ...(CONFIGURATION_STATE.treeCfg || {}) });
  const cfgSize = CONFIGURATION_STATE.cfgSize ? Object.freeze({ ...CONFIGURATION_STATE.cfgSize }) : null;
  const rawGantrySize = chosenGantrySize();
  const gantrySize = Object.freeze(rawGantrySize ? { ...rawGantrySize } : { x: sizingBaselineMm(), y: sizingBaselineMm() });
  const active = activeBuild() as { config?: Record<string, unknown>; rows?: string[] } | null;
  const resolved = active?.config && Array.isArray(active.rows) ? { config: { ...active.config }, rows: [...active.rows] } : resolvedStepBuild(config);
  const build: ResolvedStepBuild | null = resolved ? Object.freeze({ config: Object.freeze({ ...resolved.config }), rows: Object.freeze([...resolved.rows]) }) : null;
  const parts = Object.freeze([...(manifestParts(MODEL_STATE.MANIFEST) as unknown as ManifestPart[])]);
  const sequence = currentAssemblySource();
  const capturedHidden = configureHidden((build?.config ?? config) as MatrixConfig, sequence, parts.map(part => part.occId), matrix);
  const hidden: ConfigureHidden = Object.freeze({ outOfBuild: new Set(capturedHidden.outOfBuild), hidden: new Set(capturedHidden.hidden) });
  const rawGroups = partNamesDocument()?.groups;
  const local = localPage();
  const params = urlParams();
  const asked = params.get(LOCAL_SOURCE_PARAM);
  const page = pageUrl();
  const askedVersion = local ? (params.get(LOCAL_RECIPE_VERSION_PARAM) || '').trim() : '';
  const partNamesByOcc = new Map<string, string>();
  for (const part of parts) if (part.occId && !partNamesByOcc.has(part.occId)) partNamesByOcc.set(part.occId, partName(part.comp, part.occId));
  return Object.freeze({
    project: key, dsKey: PROJECT_STATE.dsKey, dataset, base, label: stepProjectLabel(key), fileName: options.fileName || stepDownloadFileName(),
    matrix, adapter: answer, config, cfgSize, ownGantry: !!dataset?.printer?.source, gantrySize, sizing: sizingDocument(), build, hidden, parts,
    sequence, smartObjects: MODEL_STATE.smartObjectDescriptors, groupNames: rawGroups ? Object.freeze({ ...rawGroups }) : undefined,
    recipeVersion: askedVersion || dataset?.recipeVersion || undefined,
    sourceUrl: (url: string): string | null => stepSourceUrl(url, local, asked, page),
    nameOf: (comp: string, occId?: string): string => (occId ? partNamesByOcc.get(occId) : undefined) ?? partName(comp, occId)
  });
}

export async function assembleBuildStep(onProgress: (progress: StepDownloadProgress) => void = () => {}, options: StepAssemblyOptions = {}): Promise<AssembledStep> {
  if (options.signal?.aborted) throw new Error('The STEP download was cancelled.');
  const t0 = performance.now();
  onProgress({ phase: 'prepare', fraction: 0, text: 'Preparing the parts list' });
  const context = 'snapshot' in options ? options.snapshot : captureStepAssemblyContext(options.fileName !== undefined ? { fileName: options.fileName } : {});
  if (!context) throw new Error('Open a build first.');
  const fileName = options.fileName || context.fileName;
  const smart = context.smartObjects ? context.smartObjects : await fetchSmartObjects(context.base);
  const manifest = await context.adapter.manifest({
    ...context, config: { ...context.config }, build: context.build ? { config: { ...context.build.config }, rows: [...context.build.rows] } : null,
    smartObjects: smart, fetchJson: path => fetchJson(path, true)
  });
  const { sources, parts, extrusions, rails } = manifest.input;
  if (!sources.length && !parts.length && !extrusions.length && !rails.length) throw new Error('This build links no published subassembly files to read.');
  if (context.groupNames) manifest.input.groupNames = { ...context.groupNames };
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
  return {
step: done.step as Uint8Array, fileName, size: manifest.size, missing: [...manifest.missing, ...missingFromStats(stats, manifest.input.parts, context.dataset?.kitRepository)], stats,
    kernel: done.kernel as AssembledStep['kernel'], wallMs: Math.round(performance.now() - t0)
};
}
