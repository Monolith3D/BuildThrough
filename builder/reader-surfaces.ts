import { setCrumbs as renderCrumbs, setJourney, setPageIntro, wireActionTile as wireTile, htmlFragmentEl, escHTML, externalLinkHTML, type PhaseName } from '../core/primitives.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE, beginIntroductionLoad, setBuilderDocs } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { PROJECT_STATE, projectLease } from '../core/state-project.js';
import { at } from '../core/checked.js';
import { aggregateBom, allFileParts, generatedPackageFiles, type BomItem } from '../core/bom.js';
import { buildSpecFromMatrix, type BuildSpec } from '../core/build-resolve.js';
import { buildLabelShort, currentBuildId, normalizeCfg } from '../core/config-resolve.js';
import { copyText } from '../core/builder-copy.js';
import { hasQuestionnaire, questionnaire, renderGuideSurface, resetGuideProgress, restoreGuideProgress } from '../core/questionnaire.js';
import { activeGuideQuestions, resolveGuideRecommendation, visibleGuideAnswers } from '../core/guide-router.js';
import { activeBuild, consumerPreviewVariant, stepAffectsVariant } from '../core/sequence.js';
import { displayedIndexOf, displayedStepIndexes } from '../core/step-chain.js';
import { groupName, resumeFrom } from '../core/store.js';
import { builderRouteUrl, readBuilderRoute, uniqueStageSlugs, type BuilderRoute } from '../core/builder-route.js';
import { BUILDER_DEPLOY, DS_LABELS } from '../core/constants.js';
import { DATASETS } from '../core/datasets.js';
import { bundleLacksData, fetchData } from '../core/data-transport.js';
import { deliverablesEnabled as deployDeliverablesEnabled, guidedSetupEnabled as deployGuidedSetupEnabled } from '../core/deploy-flags.js';
import { isPhaseSurfaceAvailable, isPhaseSurfaceUnlisted, isPhaseSurfaceWithheldForBuild, phaseNarration, phaseSurfaceAvailability, projectJourney, projectSurfacePhase } from '../core/phase-surfaces.js';
import { currentStageReleaseView } from '../core/stage-release.js';
import { configurableMatrix, matrixAxes, type BuildMatrix } from '../core/build-lanes.js';
import { compoundAxis, introductionConcludes, introductionDocValid, type IntroductionDocument } from '../core/introduction.js';
import { mkFusedSeg } from '../core/config-ui.js';
import { primerParagraphs, primerProblems, primerSections, type PrimerDocument, type PrimerItem, type PrimerLink } from '../core/primer.js';
import { sceneAssetCredits } from '../core/scene-asset-runtime.js';
import { cfgCode, esc, prettyBuildId } from '../core/util.js';
import { stepDownloadOffered } from '../core/step-assembly/client.js';
import { leaveForProjects, safeProjectsHomeAddress } from '../core/projects-home.js';
import type { FormAnswer, FormDocument, FormQuestion } from '../core/form.js';
import type { TimelineStep } from '../core/stage-timeline.js';
import { fetchBuilderVersion, renderAbout, type BuilderVersionAnswer } from './about-surface.js';
import type { IntroductionSurface, IntroductionSurfaceOptions } from './introduction-surface.js';
import { createStagesScreen } from './reader-stages.js';
import { createDeliverablesScreen } from './reader-deliverables.js';

export type RoutedView = 'builder' | 'guide' | 'intro' | 'config' | 'deliv' | 'about' | 'primer' | 'preview';
export type ModeKeyResult = true | 'handled';
export type ReaderSurfaceId = 'builder' | 'guide' | 'intro' | 'config' | 'deliverables' | 'about' | 'primer' | 'builder-preview';
export interface StageRun {
  id: string;
  g: string;
  start: number;
  end: number;
  steps: number[];
  members: number[]
}
export interface LoadDeliverablesOptions { force?: boolean; kind?: 'bom' | 'preflight' }
export interface BuilderBomItem extends BomItem { name: string; unit?: string }
export type BomCategory = [string, BuilderBomItem[]];
export interface GuideLoadOwnership { signal: AbortSignal; owns: () => boolean }

interface CrumbSegment { label: string; onClick?: (() => void) | undefined; to?: 'projects' | 'builder' }
interface HistoryOptions { stage?: string | number; step?: number }
interface IntroductionStart { page?: number; code?: string }
interface ReaderSurfaceLabels {
  configureStart: string;
  deliverablesOpen: string;
  play: string;
  resume: string;
  replay: string;
  done: string;
  jumpTitle: string;
  jumpMessage: (group: string) => string;
  jumpConfirm: string
}
interface ReaderSurfaceOptions {
  prepareView?: (view: RoutedView, resume: () => void) => boolean;
  $: (id: string) => HTMLElement | null;
  enterSurface: (id: ReaderSurfaceId, onKey: (event: KeyboardEvent) => ModeKeyResult) => void;
  exitSurface: (id: ReaderSurfaceId) => void;
  loadMatrix?: () => Promise<unknown>;
  setBuild?: (spec: BuildSpec | null) => void;
  enterConfig?: () => void;
  exitConfig?: () => void;
  exitGroupPreview?: () => void;
  playGroup?: (group: string, start: number, end: number, from: number, stepIndexes: number[]) => void;
  getThumbs?: (onReady: () => void) => Record<string, string>;
  getStageThumb?: (g: string) => string;
  captureBuildThumb?: () => string;
  setDocTitle?: () => void;
  syncBuildUrl?: () => void;
  ensureGuidePanel?: () => void;
  showError?: (message: unknown) => void;
  buildName?: () => string;
  projectLabel?: () => string;
  historyEnabled?: boolean;
  leaveForProjects?: () => void;
  onFilesSection?: (button: HTMLButtonElement) => void;
  onBuilderEscape?: (api: unknown) => void;
  onIntroductionEscape?: () => void;
  enterIntroductionScene?: (start?: IntroductionStart) => { errors: string[] };
  introductionState?: () => { page: number; code: string };
  exitIntroductionScene?: () => void;
  introductionConfiguration?: () => Record<string, string>;
  onGuideEscape?: (api: unknown) => void;
  onDeliverablesEscape?: (api: unknown) => void;
  onAboutEscape?: (api: unknown) => void;
  onPrimerEscape?: (api: unknown) => void;
  showBuilderCrumbs?: () => boolean;
  showDeliverablesCrumbs?: () => boolean;
  warnDuplicateStage?: boolean;
  labels?: Partial<ReaderSurfaceLabels>;
  runCommand?: (command: string, detail?: unknown) => unknown;
  guidedSetupEnabled?: () => boolean;
  deliverablesEnabled?: () => boolean;
  pathWithheld?: () => boolean;
  packageWithheld?: () => boolean;
}
type ExitToBuilderFlag = 'aboutOn' | 'primerOn' | 'guideOn' | 'introOn' | 'delivOn';

export interface ReaderContext {
  options: ReaderSurfaceOptions;
  $: (id: string) => HTMLElement | null;
  enterSurface: (id: ReaderSurfaceId, onKey: (event: KeyboardEvent) => ModeKeyResult) => void;
  exitSurface: (id: ReaderSurfaceId) => void;
  escapeKey: (fn: () => void) => (event: KeyboardEvent) => ModeKeyResult;
  exitToBuilder: (flag: ExitToBuilderFlag, id: ReaderSurfaceId, before?: () => void) => void;
  loadMatrix: () => Promise<unknown>;
  enterConfig: () => void;
  playGroup: (group: string, start: number, end: number, from: number, stepIndexes: number[]) => void;
  getThumbs: (onReady: () => void) => Record<string, string>;
  getStageThumb: (g: string) => string;
  captureBuildThumb: () => string;
  setDocTitle: () => void;
  syncBuildUrl: () => void;
  buildName: () => string;
  projectLabel: () => string;
  onFilesSection: (button: HTMLButtonElement) => void;
  onBuilderEscape: (api: unknown) => void;
  onDeliverablesEscape: (api: unknown) => void;
  packageWithheld: () => boolean;
  offeredFileParts: () => (BomItem & { url: string; fileLabel: string })[];
  offeredWholeBuild: () => boolean;
  guidedSetup: () => boolean;
  deliverables: () => boolean;
  pathWithheld: () => boolean;
  labels: ReaderSurfaceLabels;
  setCrumbs: (hostId: string, segs: CrumbSegment[]) => void;
  hasResolvedBuild: () => boolean;
  hasProjectConfig: () => boolean;
  currentProjectSurfaceIds: () => Set<string>;
  setProjectJourney: (active: string) => void;
  phaseIntro: (phase: string, fallback: string) => string;
  stageRuns: () => StageRun[];
  builtRuns: () => StageRun[];
  histPush: (view: RoutedView, opts?: HistoryOptions) => void;
  gotoProjects: () => void;
  applyView: (requested: RoutedView) => void;
  guideTileState: () => { rows: { label: string; value: string }[]; meta: string; facts: string; pv: string } | null;
  enterGuide: () => void;
  primerAvailable: () => boolean;
  introductionGuides: () => boolean;
  introductionListed: () => boolean;
  enterIntroduction: () => void;
  enterBuilder: () => void;
  exitBuilder: () => void;
  buildBuildTiles: () => void;
  renderBuildChoiceStrip: (hostId?: string) => void;
  markDownloadOpened: () => void;
  loadDeliverables: (opts?: LoadDeliverablesOptions) => Promise<unknown>;
  bomCounts: (cats: readonly BomCategory[]) => { lines: number; parts: number; kitRows: number; kits: number; looseLines: number; looseParts: number };
  bindResilienceActions: () => void;
  enterDeliverables: () => void;
  exitDeliverables: () => void;
  api: unknown;
}

interface GuideSessionOptions<Sequence> {
  identity: () => unknown;
  sequence: () => Sequence | null;
  load: (ownership: GuideLoadOwnership) => Promise<unknown>;
  prepare: (sequence: Sequence) => void;
  loaded: () => void
}
type IntroductionModule = Pick<typeof import('./introduction-surface.js'), 'createIntroductionSurface'>;
type MatrixSource = () => Promise<BuildMatrix | null | undefined>;
export interface PrimerView { config: Readonly<Record<string, unknown>> | null; linkShown: (link: PrimerLink) => boolean }
interface GuideAnswerState {
  answer?: string | string[];
  answers?: string[];
  values?: Record<string, string>;
  id?: unknown
}

const ROUTED_VIEWS: ReadonlySet<string> = new Set<RoutedView>(['builder', 'guide', 'intro', 'config', 'deliv', 'about', 'primer', 'preview']);
const PRIMER_PHASE: PhaseName = 'Plan', noop = () => {};
const hasPreflightEntries = (v: unknown): v is { preflight: unknown[] } => Boolean(v && typeof v === 'object' && 'preflight' in v && Array.isArray(v.preflight));
const hasResolvedBuild = (): boolean => !!(MODEL_STATE.BUILD && [MODEL_STATE.BUILD.vars, MODEL_STATE.BUILD.variants, MODEL_STATE.BUILD.keep].some(s => s && typeof s.size === 'number' && s.size));
const hasProjectConfig = (): boolean => !!PROJECT_STATE.DS?.matrix && (MATRIX_STATE.MAT ? configurableMatrix(MATRIX_STATE.MAT) : true);
const phaseIntro = (phase: string, fallback: string): string => phaseNarration(phase).intro || fallback;
const escapeKey = (fn: () => void): ((e: KeyboardEvent) => ModeKeyResult) => e => e.key === 'Escape' ? (fn(), true) : 'handled';
const activePreviewVariant = (): number => consumerPreviewVariant();
const curView = (): RoutedView => (['preview', 'config', 'guide', 'intro', 'deliv', 'about', 'primer'] as const).find(c => document.body.classList.contains(c)) || 'builder';
const curDepth = (): number => {
  const d = (history.state as { d?: unknown } | null)?.d;
  return typeof d === 'number' ? d : 0;
};
const routeView = (view: string | null): RoutedView | '' => view && ROUTED_VIEWS.has(view) ? view as RoutedView : '';

export function createBuilderGuideSession<Sequence>(options: GuideSessionOptions<Sequence>) {
  let disposed = false, prepared: { identity: unknown; sequence: Sequence } | null = null;
  let pending: { identity: unknown; promise: Promise<void>; prepareOnReady: boolean; cancel: (reason: Error) => void } | null = null;
  function prepare(): void {
    if (disposed) return;
    const identity = options.identity(), sequence = options.sequence();
    if (sequence === null || (prepared && prepared.identity === identity && prepared.sequence === sequence)) return;
    options.prepare(sequence);
    prepared = { identity, sequence };
  }
  function load(interactive: boolean): Promise<void> {
    if (disposed) return Promise.reject(new Error('Assembly session disposed'));
    const identity = options.identity();
    if (pending && pending.identity !== identity) pending.cancel(new Error('Assembly load superseded'));
    if (options.sequence() !== null) {
      if (interactive) prepare();
      return Promise.resolve();
    }
    if (pending && pending.identity === identity) {
      pending.prepareOnReady ||= interactive;
      return pending.promise;
    }
    const controller = new AbortController();
    let current = true;
    let cancel: (reason: Error) => void = noop;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const owns = () => current && !disposed && options.identity() === identity;
    const stopped = new Promise<never>((_r, reject) => {
      cancel = reason => {
        current = false;
        clearTimeout(timer);
        controller.abort();
        reject(reason);
      };
      if (interactive) timer = setTimeout(() => cancel(new Error('Loading assembly instructions timed out. Please try again.')), 30000);
    });
    const request = Promise.race([
      Promise.resolve().then(() => {
        if (!owns()) throw new Error('Assembly load superseded');
        return options.load({ signal: controller.signal, owns });
      }),
      stopped,
    ]).then(() => {
      if (!owns()) throw new Error('Assembly load superseded');
      if (pending?.promise === request && pending.prepareOnReady) {
        prepare();
        options.loaded();
      }
    }).finally(() => {
      current = false;
      clearTimeout(timer);
      if (pending?.promise === request) pending = null;
    });
    pending = { identity, promise: request, prepareOnReady: interactive, cancel };
    return request;
  }
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    pending?.cancel(new Error('Assembly session disposed'));
    pending = null;
    prepared = null;
  };
  return { loadInitial: () => load(false), ensure: () => load(true), prepare, dispose };
}

export function createLazyIntroductionSurface(options: IntroductionSurfaceOptions, loadModule: () => Promise<IntroductionModule> = () => import('./introduction-surface.js')): IntroductionSurface & { load: () => Promise<void>; ready: () => boolean } {
  let surface: IntroductionSurface | null = null, pending: Promise<void> | null = null;
  return {
    ready: () => surface !== null,
    load: () => surface ? Promise.resolve() : (pending ??= Promise.resolve().then(loadModule).then(mod => {
      surface = mod.createIntroductionSurface(options);
    }).finally(() => {
      pending = null;
    })),
    enter: (doc, start) => surface ? surface.enter(doc, start) : { errors: ['Introduction is not ready'] },
    exit: () => surface?.exit(), tick: now => surface?.tick(now) ?? false, active: () => surface?.active() ?? false,
    page: () => surface?.page() ?? 0, goTo: i => surface?.goTo(i), configuration: () => surface?.configuration() ?? {}, state: () => surface?.state() ?? { page: 0, code: '' },
  };
}

export async function loadIntroductionDocument(base: string): Promise<IntroductionDocument | null> {
  const root = String(base || '').replace(/\/+$/, '');
  const path = root + '/introduction.json';
  if (!root || bundleLacksData(path)) return null;
  try {
    const response = await fetchData(path);
    if (!response.ok) return null;
    const doc: unknown = await response.json();
    return introductionDocValid(doc) ? doc : null;
  } catch (_) { return null; }
}

export async function loadProjectIntroduction(available: boolean, base: string): Promise<void> {
  const project = projectLease();
  const load = beginIntroductionLoad();
  const doc = available ? await loadIntroductionDocument(base) : null;
  if (project.current() && load.current()) setBuilderDocs('INTRO', doc);
}

export async function loadProjectPrimer(available: boolean, base: string, ensureMatrix: MatrixSource = () => Promise.resolve(MATRIX_STATE.MAT), fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  const project = projectLease();
  const root = String(base || '').replace(/\/+$/, '');
  const path = root + '/primer.json';
  let primer: PrimerDocument | null = null;
  if (available && root && !bundleLacksData(path)) {
    try {
      const response = await fetchData(path, fetchImpl);
      if (response.ok) {
        const doc: unknown = await response.json();
        const problems = primerProblems(doc, await ensureMatrix());
        if (problems.length) console.warn('[primer] ' + path + ' is left out: ' + problems.join('; '));
        else primer = doc as PrimerDocument;
      }
    } catch (error) { console.warn('[primer] ' + path + ' could not be read', error); }
  }
  if (project.current()) setBuilderDocs('PRIMER', primer);
}

export function renderPrimer(doc: Document, primer: PrimerDocument, view: PrimerView, open: ReadonlySet<string>): void {
  const linkHTML = (l: PrimerLink): string => l.href ? externalLinkHTML(l.href, l.label)
    : '<button type="button" data-to="' + escHTML(l.to || '') + '"' + (l.stage ? ' data-stage="' + escHTML(l.stage) + '"' : '') + '>' + escHTML(l.label) + '</button>';
  const itemHTML = (item: PrimerItem): string => {
    const links = (item.links || []).filter(view.linkShown);
    const paragraphs = primerParagraphs(item.body);
    const head = '<span class="primer-head"><span class="bcname">' + escHTML(item.tag) + '</span><span class="primer-title">' + escHTML(item.title) + '</span><span class="delivnote">' + escHTML(item.short) + '</span></span>' + (!view.config && item.scope ? '<span class="bccount">' + escHTML(item.scope) + '</span>' : '');
    if (!paragraphs.length && !links.length) return '<div class="bomcat primer-plain" data-item="' + escHTML(item.id) + '"><div class="primer-sum">' + head + '</div></div>';
    return '<details class="bomcat" data-item="' + escHTML(item.id) + '"' + (open.has(item.id) ? ' open' : '') + '><summary>' + head + '</summary><div class="primer-body">'
      + paragraphs.map(p => '<p>' + escHTML(p) + '</p>').join('') + (links.length ? '<div class="primer-links">' + links.map(linkHTML).join('') + '</div>' : '') + '</div></details>';
  };
  const set = (id: string, html: string, secId?: string, has?: boolean) => {
    const el = doc.getElementById(id);
    if (el) el.innerHTML = html;
    const sec = secId ? doc.getElementById(secId) : null;
    if (sec && has !== undefined) sec.hidden = !has;
  };
  set('primerSections', primerSections(primer, view.config).map(s => '<section class="delivsec" data-section="' + escHTML(s.id) + '"><div class="delivhead"><h3>' + escHTML(s.title) + ' <span class="delivc">' + s.items.length + ' topic' + (s.items.length === 1 ? '' : 's') + '</span></h3>' + (s.note ? '<div class="delivnote">' + escHTML(s.note) + '</div>' : '') + '</div>' + s.items.map(itemHTML).join('') + '</section>').join(''));
  set('primerGlance', (primer.glance || []).map(r => '<div class="pkgrow">' + escHTML(r.label) + '<span>' + escHTML(r.value) + '</span></div>').join(''), 'primerGlanceSec', !!(primer.glance || []).length);
  set('primerHelp', (primer.help || []).map(r => '<div class="pkgrow primer-ask">' + externalLinkHTML(r.href, r.label) + (r.note ? '<div class="delivnote">' + escHTML(r.note) + '</div>' : '') + '</div>').join(''), 'primerHelpSec', !!(primer.help || []).length);
}

function syncBuildUrlDefault(): void {
  try {
    const code = cfgCode();
    if (!code) return;
    const cur = readBuilderRoute(location);
    history.replaceState(history.state, '', builderRouteUrl({ project: cur.project || PROJECT_STATE.projKey || '', code, view: cur.view === 'projects' ? 'builder' : cur.view, stage: cur.stage, step: cur.step }));
  } catch (_) {}
}

let stageRunsMemo: { sequence: unknown; registry: unknown; build: unknown; seqRev: number; vi: number; hidden: Set<string>; built: StageRun[]; shown: StageRun[] } | null = null;
function runsForBuild(): { built: StageRun[]; shown: StageRun[] } {
  const runs: StageRun[] = [], sequence = SEQUENCE_STATE.SEQ;
  if (!sequence || !Array.isArray(sequence.steps)) return { built: runs, shown: runs };
  const vi = activePreviewVariant();
  const registry = MODEL_STATE.registry;
  const build = activeBuild();
  const seqRev = SEQUENCE_STATE.seqRev || 0;
  const hidden = currentStageReleaseView(String(PROJECT_STATE.projKey || '')).hidden;
  const memo = stageRunsMemo;
  if (memo && memo.sequence === sequence && memo.registry === registry && memo.build === build && memo.seqRev === seqRev && memo.vi === vi && memo.hidden === hidden) return memo;
  let prevG: string | null = null;
  sequence.steps.forEach((s: TimelineStep, i: number) => {
    const g = groupName(s);
    if (g === prevG) return;
    prevG = g;
    const members: number[] = [];
    for (let j = i; j < sequence.steps.length && groupName(sequence.steps[j]) === g; j++)
      if (stepAffectsVariant(at(sequence.steps, j), vi)) members.push(j);
    const steps = displayedStepIndexes(sequence.steps, members);
    if (steps.length) runs.push({ id: String(s.stageId || g), g, start: at(steps, 0), end: at(members, members.length - 1), steps, members });
  });
  stageRunsMemo = { sequence, registry, build, seqRev, vi, hidden, built: runs, shown: runs.filter(run => !hidden.has(run.id)) };
  return stageRunsMemo;
}
const stageRuns = (): StageRun[] => runsForBuild().shown;
const builtRuns = (): StageRun[] => runsForBuild().built;

const stageSlugOf = (run: StageRun): string => uniqueStageSlugs(stageRuns().map(r => r.g)).get(run.g) || '';
function runForRouteStage(token: string): StageRun | null {
  const runs = stageRuns();
  if (!token) return null;
  const slugs = uniqueStageSlugs(runs.map(r => r.g));
  const hit = runs.find(run => slugs.get(run.g) === token) || runs.find(run => run.id === token);
  if (hit) return hit;
  const n = Math.floor(Number(token));
  return Number.isFinite(n) && n > 0 ? runs[n - 1] || null : null;
}
const routeStageRun = (): StageRun | null => {
  try {
    return runForRouteStage(String(readBuilderRoute(location).stage || '').trim());
  } catch (_) {
    return null;
  }
};
const previewRouteAvailable = (): boolean => !!routeStageRun();

const introParagraphsHTML = (text: string): string => String(text || '').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).map(p => '<p>' + esc(p) + '</p>').join('');
const introDeeperHTML = (text: string | undefined): string => text?.trim() ? '<div class="intro-deeper"><div class="k t-kicker--page">' + esc(copyText('builder.introduction.deeper', 'title', 'Deeper')) + '</div>' + introParagraphsHTML(text) + '</div>' : '';
function introAxis(id: string): { label?: string; values: { code: string; label?: string }[] } | null {
  const c = compoundAxis(id);
  return c ? { label: c.label, values: c.values.map(v => ({ code: v.code, label: v.label })) } : matrixAxes(MATRIX_STATE.MAT).find(a => a.id === id) || null;
}
function guideSelectedLabels(question: FormQuestion, qn: FormDocument): string[] {
  const answers = CONFIGURATION_STATE.guideAnswers || {}, raw = question ? answers[question.id] : null;
  const state: GuideAnswerState = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : raw ? { answer: raw } : {};
  if (question?.type === 'multi') {
    const selected = Array.isArray(state.answers) ? state.answers : Array.isArray(state.answer) ? state.answer : [];
    const visible = new Map(visibleGuideAnswers(question, qn, answers).map(a => [a.id, a]));
    return selected.map(id => visible.get(String(id))).filter((a): a is FormAnswer => Boolean(a)).map(a => a.label || a.id);
  }
  if (question?.type === 'text') {
    const values = state.values && typeof state.values === 'object' ? state.values : {};
    const filled = (Array.isArray(question.fields) ? question.fields : []).filter(f => f?.id && values[f.id]).map(f => values[f.id]);
    return filled.length ? [filled.join(' x ') + (question.unit ? ' ' + question.unit : '')] : [];
  }
  const answer = visibleGuideAnswers(question, qn, answers).find(a => a.id === (state.answer || state.id || ''));
  return answer ? [answer.label || answer.id] : [];
}

export function createReaderSurfaces(options: ReaderSurfaceOptions) {
  const { $, enterSurface, exitSurface } = options;
  const loadMatrix = options.loadMatrix || (() => Promise.resolve(null));
  const setBuild = options.setBuild || noop;
  const enterConfig = options.enterConfig || noop;
  const exitConfig = options.exitConfig || noop;
  const exitGroupPreview = options.exitGroupPreview || noop;
  const playGroup = options.playGroup || noop;
  const getThumbs = options.getThumbs || (() => ({}));
  const getStageThumb = options.getStageThumb || (() => '');
  const captureBuildThumb = options.captureBuildThumb || (() => '');
  const setDocTitle = options.setDocTitle || noop;
  const ensureGuidePanel = options.ensureGuidePanel || noop;
  const syncBuildUrl = options.syncBuildUrl || syncBuildUrlDefault;
  const showError = options.showError || ((msg: unknown) => console.error(msg));
  const buildName = options.buildName || (() => buildLabelShort() || prettyBuildId(currentBuildId()) || DS_LABELS[PROJECT_STATE.dsKey || ''] || '');
  const projectLabel = options.projectLabel || (() => DS_LABELS[PROJECT_STATE.dsKey || ''] || 'Build');
  const historyEnabled = options.historyEnabled !== false;
  const gotoProjects = (): void => {
    (options.leaveForProjects || (() => leaveForProjects()))();
  };
  const onFilesSection = options.onFilesSection || noop;
  const onBuilderEscape = options.onBuilderEscape || noop;
  const backEscape = () => histBack();
  const onGuideEscape = options.onGuideEscape || backEscape;
  const onDeliverablesEscape = options.onDeliverablesEscape || backEscape;
  const onAboutEscape = options.onAboutEscape || backEscape;
  const onPrimerEscape = options.onPrimerEscape || backEscape;
  const packageWithheld = options.packageWithheld || (() => isPhaseSurfaceWithheldForBuild('builder.download', String(PROJECT_STATE.projKey || ''), CONFIGURATION_STATE.treeCfg));
  const offeredFileParts = () => packageWithheld() ? [] : allFileParts();
  const offeredWholeBuild = () => !packageWithheld() && stepDownloadOffered();
  const guidedSetup = options.guidedSetupEnabled || deployGuidedSetupEnabled;
  const deliverables = options.deliverablesEnabled || (() => !BUILDER_DEPLOY || deployDeliverablesEnabled());
  const pathWithheld = options.pathWithheld || (() => isPhaseSurfaceWithheldForBuild('builder.stage-preview', String(PROJECT_STATE.projKey || ''), CONFIGURATION_STATE.treeCfg));
  const labels: ReaderSurfaceLabels = {
    configureStart: 'Configure', deliverablesOpen: 'Open', play: 'Play', resume: 'Resume', replay: 'Replay', done: 'Done',
    jumpTitle: 'Jump ahead?', jumpMessage: (g: string) => 'Earlier stages are not finished yet. Open "' + g + '" anyway?', jumpConfirm: 'Open anyway', ...options.labels,
  };
  const setCrumbs = (hostId: string, segs: CrumbSegment[]): void => renderCrumbs(hostId, segs.map(s => ({
    ...s, href: (() => {
      try {
        return s.to === 'projects' ? safeProjectsHomeAddress() : s.to === 'builder' ? viewUrl('builder') : undefined;
      } catch (_) {
        return undefined;
      }
    })()
  })));
  const projectCrumbs3 = (leaf: string): CrumbSegment[] => [{ label: 'All projects', onClick: gotoProjects, to: 'projects' }, {
    label: projectLabel(), onClick: () => {
      applyView('builder');
      histPush('builder');
    }, to: 'builder'
  }, { label: leaf }];
  const exitToBuilder = (flag: ExitToBuilderFlag, id: ReaderSurfaceId, before?: () => void): void => {
    if (!SURFACES_STATE[flag]) return;
    before?.();
    exitSurface(id);
    R.enterBuilder();
  };
  const applyMatrixBuild = () => {
    const spec = buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg);
    if (spec) setBuild(spec);
    return spec;
  };
  const withMatrix = (run: () => void): void => {
    const nav = supersedeRoute(), go = () => { if (nav.current()) run(); };
    if (!MATRIX_STATE.MAT) loadMatrix().then(go).catch(showError); else go();
  };

  let introSceneOn = false;
  let builderVersion: BuilderVersionAnswer | undefined;
  let builderVersionAsk: Promise<BuilderVersionAnswer> | null = null;
  let primerWired = false;
  const primerOpened = new Set<string>();
  const introductionAvailable = (): boolean => !!(hasProjectConfig() && BUILDER_DOCS_STATE.INTRO && introductionDocValid(BUILDER_DOCS_STATE.INTRO) && $('introPanel') && options.enterIntroductionScene && isPhaseSurfaceAvailable('builder.introduction', PROJECT_STATE.projKey || ''));
  const introductionListed = (): boolean => introductionAvailable() && !isPhaseSurfaceUnlisted('builder.introduction', PROJECT_STATE.projKey || '');
  const introductionGuides = (): boolean => introductionListed() && introductionConcludes(BUILDER_DOCS_STATE.INTRO);
  const leaveIntroductionScene = (): void => {
    if (!introSceneOn) return;
    introSceneOn = false;
    options.exitIntroductionScene?.();
  };
  const primerAvailable = (): boolean => !!(BUILDER_DOCS_STATE.PRIMER && $('primerPanel'));

  function currentProjectSurfaceIds(): Set<string> {
    let hasDownload = false, hasPrepare = false;
    if (deliverables()) {
      try {
        hasDownload = aggregateBom().some(([, items]) => items?.length) || offeredFileParts().length > 0 || offeredWholeBuild() || (!packageWithheld() && generatedPackageFiles().length > 0);
      } catch (_) {}
      try {
        const docs = BUILDER_DOCS_STATE._deliv?.preflight;
        hasPrepare = !!(docs && Object.values(docs).some(e => hasPreflightEntries(e) && e.preflight.length));
      } catch (_) {}
    }
    const ids = new Set<string>([...phaseSurfaceAvailability({
      introduction: introductionListed(), guide: !!(guidedSetup() && hasProjectConfig() && MATRIX_STATE.MAT && hasQuestionnaire() && !introductionGuides()),
      configure: hasProjectConfig(), download: hasDownload, prepare: hasPrepare,
      stages: !!(SEQUENCE_STATE.SEQ && Array.isArray(SEQUENCE_STATE.SEQ.steps) && SEQUENCE_STATE.SEQ.steps.length), verify: false,
    })].filter((id): id is string => typeof id === 'string'));
    setSurfaces('_phaseSurfaceIds', [...ids]);
    return ids;
  }

  function setProjectJourney(active: string): void {
    const seq = SEQUENCE_STATE.SEQ;
    setJourney(active, projectJourney({ surfaceIds: [...currentProjectSurfaceIds()], runs: stageRuns().map(run => ({ ...run, n: run.steps.length, phase: seq?.steps[run.start]?.phase || '' })) }));
  }

  function enterRoutePreview(): boolean {
    const run = pathWithheld() ? null : routeStageRun();
    if (!run) return false;
    const route = readBuilderRoute(location);
    playGroup(run.g, run.start, run.end, route.step > 0 && route.step <= run.steps.length ? at(run.steps, route.step - 1) : (resumeFrom(run.g, run.start, run.end, run.steps) ?? run.start), run.steps);
    return true;
  }

  function syncPreviewRoute(): void {
    if (!historyEnabled || !SURFACES_STATE.builderPreview) return;
    try {
      const run = stageRuns().find(r => r.g === PLAYER_STATE.builderPlayGroup);
      if (!run) return;
      const cur = history.state as { v?: unknown } | null;
      const state = cur?.v === 'preview' ? cur : readBuilderRoute(location).view === 'preview' ? { v: 'preview', d: curDepth() } : null;
      const target = state ? viewUrl('preview', { stage: run.id }) : '';
      if (state && location.href !== target) history.replaceState(state, '', target);
    } catch (_) {}
  }

  function viewUrl(view: RoutedView, opts: HistoryOptions = {}): string {
    const v = routeView(view) || 'builder', current = readBuilderRoute(location);
    let stageSlug = '', step = 0;
    if (v === 'preview') {
      const token = opts.stage != null ? String(opts.stage).trim() : String(current.stage || '').trim();
      const run = runForRouteStage(token);
      stageSlug = run ? stageSlugOf(run) : token;
      if (opts.step != null) step = Math.max(0, Math.floor(Number(opts.step) || 0));
      else if (run && SURFACES_STATE.builderPreview && PLAYER_STATE.builderPlayGroup === run.g) {
        const steps = Array.isArray(PLAYER_STATE.builderPlaySteps) && PLAYER_STATE.builderPlaySteps.length ? PLAYER_STATE.builderPlaySteps : run.steps;
        const shown = SEQUENCE_STATE.SEQ ? displayedIndexOf(SEQUENCE_STATE.SEQ.steps, CURSOR_STATE.cur, index => steps.includes(index)) : CURSOR_STATE.cur;
        step = Math.max(0, steps.indexOf(shown) + 1);
      } else if (run && current.stage && runForRouteStage(current.stage) === run) step = current.step;
    }
    let code = (CONFIGURATION_STATE.configured || v === 'config') ? (cfgCode() || current.code) : '';
    let page = 0;
    if (v === 'intro') {
      const st = options.introductionState?.() ?? null;
      page = st ? st.page + 1 : 0;
      code = st ? st.code : '';
    }
    return builderRouteUrl({ project: current.project || PROJECT_STATE.projKey || '', code, view: v, stage: stageSlug, step, page }, { preserveBuilder: true });
  }

  const histReplace = (view: RoutedView, depth = curDepth(), opts: HistoryOptions = {}): void => {
    if (historyEnabled) try {
      history.replaceState({ v: view, d: depth }, '', viewUrl(view, opts));
    } catch (_) {}
  };
  const histPush = (view: RoutedView, opts: HistoryOptions = {}): void => {
    if (!historyEnabled) return;
    try {
      if ((history.state as { v?: unknown } | null)?.v === view) histReplace(view, curDepth(), opts);
      else history.pushState({ v: view, d: curDepth() + 1 }, '', viewUrl(view, opts));
    } catch (_) {}
  };
  const histBack = (): boolean => {
    if (!historyEnabled || curDepth() <= 0) {
      applyView('builder');
      if (historyEnabled) histReplace('builder', 0);
      return true;
    }
    try {
      history.back();
      return true;
    } catch (_) { return false; }
  };

  function guideTileState(): { rows: { label: string; value: string }[]; meta: string; facts: string; pv: string } | null {
    const qn = questionnaire();
    if (CONFIGURATION_STATE.configured) return null;
    restoreGuideProgress();
    const answers = CONFIGURATION_STATE.guideAnswers || {};
    if (!qn || !Object.keys(answers).length) return null;
    const rows = activeGuideQuestions(qn, answers, { phase: 'all' }).map(q => ({ label: q.short || q.label || q.id, value: guideSelectedLabels(q, qn).join(' / ') })).filter(r => r.value);
    if (!rows.length) return null;
    const rec = CONFIGURATION_STATE.guideRecommendation || resolveGuideRecommendation({ form: qn, guideAnswers: answers });
    return { rows, meta: rec?.status === 'needs_review' ? 'Needs review' : rec?.routeLabel || at(rows, 0).value || 'Answers saved', facts: rows.length + ' answer' + (rows.length === 1 ? '' : 's') + ' saved', pv: 'Review' };
  }

  function enterGuide(): void {
    if (!guidedSetup()) {
      if (!SURFACES_STATE.builderOn) R.enterBuilder();
      return;
    }
    withMatrix(() => {
      ensureGuidePanel();
      R.exitBuilder();
      setSurfaces('guideOn', true);
      setSurfaces('configOn', false);
      setSurfaces('delivOn', false);
      setSurfaces('builderPreview', false);
      if (CONFIGURATION_STATE.configured) resetGuideProgress();
      enterSurface('guide', escapeKey(() => onGuideEscape(R.api)));
      const guidePhase = projectSurfacePhase('builder.guide');
      setProjectJourney(guidePhase);
      renderGuideSurface({
        $, setCrumbs, setPageIntro: (id: string, _p: string, intro: string) => setPageIntro(id, guidePhase || 'Plan', phaseIntro(guidePhase, intro)), setJourney: () => setProjectJourney(guidePhase), projectLabel, gotoProjects, goBuilder: () => {
          exitGuide();
          histPush('builder');
        }, goConfig: () => {
          enterConfig();
          histPush('config');
        }
      });
      setDocTitle();
    });
  }
  const exitGuide = (): void => { exitToBuilder('guideOn', 'guide'); };

  function renderIntroductionPage(doc: IntroductionDocument): void {
    const host = $('introPages');
    const panel = $('introPanel');
    if (!host || !panel) return;
    const guide = !!(guidedSetup() && hasProjectConfig() && MATRIX_STATE.MAT && hasQuestionnaire() && !introductionConcludes(doc));
    const cta = at(doc.pages, doc.pages.length - 1).cta || (guide ? copyText('builder.tile.guide', 'title', 'Guided setup') : copyText('builder.tile.configure', 'title', 'Configure your build'));
    const selectorHTML = (axes: string[]) => axes.map(id => {
      const a = introAxis(id);
      return a?.values?.length ? '<div class="intro-paths cfg-selector" role="group" data-axis="' + esc(id) + '" aria-label="' + esc(String(a.label || id)) + '"></div>' : '';
    }).join('');
    host.replaceChildren(htmlFragmentEl(doc.pages.map((p, i) => '<section class="intro-slide' + (i === 0 ? ' intro-hero' : '') + '" data-page="' + i + '" aria-hidden="' + (i === 0 ? 'false' : 'true') + '">'
      + (i === 0
        ? (p.kicker ? '<div class="k t-kicker--page">' + esc(p.kicker) + '</div>' : '') + '<h1 class="intro-title">' + esc(p.title) + '</h1><div class="intro-body island-body">' + introParagraphsHTML(p.body) + introDeeperHTML(p.deeper) + '</div>'
        : '<div class="k t-kicker--page">' + String(i).padStart(2, '0') + (p.kicker ? ' &middot; ' + esc(p.kicker) : '') + '</div><h2>' + esc(p.title) + '</h2><div class="intro-body island-body">' + (p.selectors ? selectorHTML(p.selectors) : '') + introParagraphsHTML(p.body) + introDeeperHTML(p.deeper) + '</div>')
      + '</section>').join('')));
    host.querySelectorAll<HTMLElement>('.intro-paths[data-axis]').forEach(row => {
      const id = String(row.dataset.axis || ''), axis = introAxis(id);
      if (!axis || !Array.isArray(axis.values)) return;
      const cell = Object.assign(document.createElement('span'), { className: 'cs clast' });
      cell.dataset.axisId = id;
      cell.append(Object.assign(document.createElement('span'), { className: 'csl', textContent: String(axis.label || id) }),
        mkFusedSeg(id, axis.values.map(v => ({ value: String(v.code), label: String(v.label || v.code), axisLabel: String(axis.label || id) })), undefined, value => {
          panel.dispatchEvent(new CustomEvent('intro-pick', { detail: { axis: id, value } }));
        }, row));
      row.appendChild(cell);
    });
    ['introNav', 'introCta'].forEach(id => { $(id)?.remove(); });
    host.appendChild(htmlFragmentEl('<nav class="intro-nav" id="introNav" aria-label="Introduction pages">' + doc.pages.map((p, i) => '<button type="button" data-page="' + i + '" aria-label="' + esc(p.title) + '" aria-current="' + (i === 0 ? 'page' : 'false') + '"></button>').join('') + '</nav>'));
    panel.appendChild(htmlFragmentEl('<div class="intro-cta" id="introCta"><button type="button" class="intro-cta-button" id="introStart">' + esc(cta) + '</button></div>'));
    $('introStart')?.addEventListener('click', () => {
      const picked = introductionConcludes(doc) && options.introductionConfiguration ? options.introductionConfiguration() : null;
      leaveIntroductionScene();
      if (picked && MATRIX_STATE.MAT) {
        Object.assign(CONFIGURATION_STATE.treeCfg, picked);
        normalizeCfg();
      }
      if (guide) {
        enterGuide();
        histPush('guide');
      } else {
        enterConfig();
        histPush('config');
      }
    });
  }

  function enterIntroduction(): void {
    const doc = BUILDER_DOCS_STATE.INTRO;
    if (!introductionAvailable() || !doc) {
      if (!SURFACES_STATE.builderOn) R.enterBuilder();
      return;
    }
    if (options.prepareView?.('intro', () => enterIntroduction())) return;
    const routeNow = readBuilderRoute(location);
    withMatrix(() => {
      R.exitBuilder();
      setSurfaces('introOn', true);
      setSurfaces('configOn', false);
      setSurfaces('delivOn', false);
      setSurfaces('guideOn', false);
      setSurfaces('builderPreview', false);
      enterSurface('intro', escapeKey(() => {
        if (options.onIntroductionEscape) options.onIntroductionEscape();
        else gotoProjects();
      }));
      setProjectJourney(projectSurfacePhase('builder.introduction'));
      renderIntroductionPage(doc);
      if (options.enterIntroductionScene) {
        const start: IntroductionStart | undefined = routeNow.view === 'intro' && routeNow.project === PROJECT_STATE.projKey ? { page: Math.max(0, routeNow.page - 1), code: routeNow.code }
          : CONFIGURATION_STATE.configured && cfgCode() ? { code: cfgCode() } : undefined;
        const result = options.enterIntroductionScene(start);
        introSceneOn = true;
        if (result?.errors?.length) console.warn('[Builder] introduction: ' + result.errors.join('; '));
      }
      setDocTitle();
    });
  }
  const exitIntroduction = (): void => { exitToBuilder('introOn', 'intro', leaveIntroductionScene); };
  const introductionBack = (): void => {
    if (!SURFACES_STATE.introOn) {
      gotoProjects();
      return;
    }
    exitIntroduction();
    histPush('builder');
  };
  const introductionRouteChanged = (): void => {
    if (SURFACES_STATE.introOn && historyEnabled && (history.state as { v?: unknown } | null)?.v === 'intro') histReplace('intro');
  };

  const enterSubPage = (flag: 'aboutOn' | 'primerOn', id: 'about' | 'primer', hd: string, title: string, lead: string, onEsc: (api: unknown) => void): void => {
    supersedeRoute();
    R.exitBuilder();
    setSurfaces('guideOn', false);
    setSurfaces(flag, true);
    enterSurface(id, escapeKey(() => onEsc(R.api)));
    setCrumbs(hd, projectCrumbs3(title));
    setPageIntro(hd, title, lead);
  };
  function aboutFacts() {
    const doc = (SEQUENCE_STATE.SEQDOC || SEQUENCE_STATE.CONFIGURE_SCENE) as { _rev?: unknown; graphRev?: unknown } | null | undefined;
    const rev = Number(doc?._rev);
    const graphRev = Number(doc?.graphRev);
    const row = PROJECT_STATE.dsKey ? DATASETS[PROJECT_STATE.dsKey] : undefined;
    return {
      projectLabel: projectLabel(), project: { label: projectLabel(), repo: row?.repo, repoLicense: row?.repoLicense },
      geometryCredits: sceneAssetCredits().map(c => ({ name: c.name, source: c.source, licence: c.licence, text: c.licenseUrl, what: 'Reference geometry used to explain assembly.' })),
      sequenceRevision: Number.isFinite(rev) && rev > 0 ? rev : null, graphRevision: Number.isInteger(graphRev) && graphRev >= 0 ? graphRev : null, builderVersion,
    };
  }
  function enterAbout(): void {
    enterSubPage('aboutOn', 'about', 'aboutHd', 'About', 'Which Builder this is, which revision of the assembly sequence it plays, and the licences of the code and the geometry.', onAboutEscape);
    renderAbout(document, aboutFacts());
    setDocTitle();
    if (builderVersion === undefined) void (builderVersionAsk ??= fetchBuilderVersion()).then(v => {
      builderVersion = v;
      if (SURFACES_STATE.aboutOn) renderAbout(document, aboutFacts());
    });
  }
  const exitAbout = (): void => { exitToBuilder('aboutOn', 'about'); };

  const primerStageRun = (stage: string) => CONFIGURATION_STATE.configured && !pathWithheld() ? stageRuns().find(r => r.id === stage) || null : null;
  function drawPrimer(): void {
    const primer = BUILDER_DOCS_STATE.PRIMER;
    if (!primer) return;
    const build = !!CONFIGURATION_STATE.configured;
    if (build !== !!readBuilderRoute(location).code) histReplace('primer');
    renderPrimer(document, primer, { config: build ? CONFIGURATION_STATE.treeCfg : null, linkShown: l => l.href ? true : l.to === 'deliv' ? deliverables() && build : l.to === 'stage' ? !!primerStageRun(l.stage || '') : l.to === 'config' && hasProjectConfig() }, primerOpened);
    const go = $('primerGo');
    if (go) go.textContent = build ? 'Open the stages' : 'Configure your build';
    R.renderBuildChoiceStrip('primerChoiceStrip');
    const strip = $('primerChoiceStrip');
    if (strip && !build) strip.hidden = true;
  }
  function enterPrimer(): void {
    const primer = BUILDER_DOCS_STATE.PRIMER;
    if (!primer || !primerAvailable()) {
      if (!SURFACES_STATE.builderOn) R.enterBuilder();
      return;
    }
    if (!primerWired) {
      primerWired = true;
      const sections = $('primerSections');
      sections?.addEventListener('toggle', e => {
        if (e.target instanceof HTMLDetailsElement && e.target.dataset.item) e.target.open ? primerOpened.add(e.target.dataset.item) : primerOpened.delete(e.target.dataset.item);
      }, true);
      sections?.addEventListener('click', e => {
        const btn = e.target instanceof Element ? e.target.closest<HTMLButtonElement>('button[data-to]') : null;
        const to = btn?.dataset.to || '';
        if (to === 'config' || to === 'deliv') {
          applyView(to);
          histPush(to);
        }
        else if (to === 'stage') {
          const run = primerStageRun(btn?.dataset.stage || '');
          if (run) {
            applyView('builder');
            playGroup(run.g, run.start, run.end, resumeFrom(run.g, run.start, run.end, run.steps) ?? run.start, run.steps);
            histPush('preview', { stage: run.id });
          }
        }
      });
      $('primerGo')?.addEventListener('click', () => {
        const v: RoutedView = CONFIGURATION_STATE.configured ? 'builder' : 'config';
        applyView(v);
        histPush(v);
      });
    }
    enterSubPage('primerOn', 'primer', 'primerHd', primer.title, primer.lead, onPrimerEscape);
    setProjectJourney(PRIMER_PHASE);
    drawPrimer();
    setDocTitle();
  }
  const exitPrimer = (): void => { exitToBuilder('primerOn', 'primer'); };
  const redrawPrimer = (): void => { if (SURFACES_STATE.primerOn) drawPrimer(); };

  function applyView(requested: RoutedView): void {
    const blocked = (requested === 'guide' && !guidedSetup()) || (requested === 'intro' && !introductionAvailable()) || (requested === 'primer' && !primerAvailable()) || (requested === 'deliv' && !deliverables());
    const target: RoutedView = blocked ? 'builder' : requested;
    if (options.prepareView?.(target, () => applyView(target)) || curView() === target) return;
    ([[SURFACES_STATE.configOn, exitConfig], [SURFACES_STATE.guideOn, exitGuide], [SURFACES_STATE.introOn, exitIntroduction], [SURFACES_STATE.delivOn, () => R.exitDeliverables()], [SURFACES_STATE.aboutOn, exitAbout], [SURFACES_STATE.primerOn, exitPrimer], [SURFACES_STATE.builderPreview, exitGroupPreview]] as const).find(([on]) => on)?.[1]();
    ({
      builder: () => {
        if (!SURFACES_STATE.builderOn) R.enterBuilder();
      }, guide: () => {
        if (!SURFACES_STATE.guideOn) enterGuide();
      },
      intro: () => {
        if (!SURFACES_STATE.introOn) enterIntroduction();
      }, config: () => {
        if (!SURFACES_STATE.configOn) enterConfig();
      },
      deliv: () => {
        if (!SURFACES_STATE.delivOn) R.enterDeliverables();
      }, about: () => {
        if (!SURFACES_STATE.aboutOn) enterAbout();
      },
      primer: () => {
        if (!SURFACES_STATE.primerOn) enterPrimer();
      }, preview: () => {
        if (!enterRoutePreview()) R.enterBuilder();
      },
    } as Record<RoutedView, () => void>)[target]();
  }

  function initialRouteView(sp: URLSearchParams, fallback: RoutedView, requestedRoute?: BuilderRoute): RoutedView {
    const route = requestedRoute || readBuilderRoute({ hash: (typeof location !== 'undefined' && location.hash) || '', search: '?' + sp.toString() });
    const view = routeView(route.view);
    if ((view === 'intro' && !introductionAvailable()) || (view === 'guide' && !guidedSetup()) || (view === 'primer' && !primerAvailable())) return 'builder';
    if (view === 'deliv' && (!deliverables() || !CONFIGURATION_STATE.configured)) return 'builder';
    if (view === 'preview' && (!CONFIGURATION_STATE.configured || pathWithheld() || !previewRouteAvailable())) return 'builder';
    return view || fallback;
  }

  function finishInitialRoute(view: string): void {
    const target = routeView(view) || curView();
    applyView(target);
    setSurfaces('_baseView', target);
    histReplace(target, 0);
  }

  const R = {
    options, $, enterSurface, exitSurface, escapeKey, exitToBuilder, loadMatrix, enterConfig, playGroup, getThumbs, getStageThumb,
    captureBuildThumb, setDocTitle, syncBuildUrl, buildName, projectLabel, onFilesSection, onBuilderEscape, onDeliverablesEscape,
    packageWithheld, offeredFileParts, offeredWholeBuild, guidedSetup, deliverables, pathWithheld, labels, setCrumbs, hasResolvedBuild,
    hasProjectConfig, currentProjectSurfaceIds, setProjectJourney, phaseIntro, stageRuns, builtRuns, histPush, gotoProjects, applyView,
    guideTileState, enterGuide, primerAvailable, introductionGuides, introductionListed, enterIntroduction,
  } as ReaderContext;
  const api = {
    ...createStagesScreen(R), ...createDeliverablesScreen(R),
    enterGuide, exitGuide, introductionAvailable, enterIntroduction, exitIntroduction, introductionBack, introductionRouteChanged,
    enterAbout, exitAbout, enterPrimer, exitPrimer, primerAvailable, redrawPrimer, renderBuildChoiceStrip: R.renderBuildChoiceStrip,
    activePreviewVariant, applyMatrixBuild, applyView, curDepth, curView, syncPreviewRoute, enterRoutePreview, finishInitialRoute,
    hasProjectConfig, hasResolvedBuild, histBack, histPush, histReplace, initialRouteView, previewRouteAvailable, projectLabel, routeView, setCrumbs, viewUrl, wireTile, gotoProjects,
  };
  R.api = api;
  return api;
}
