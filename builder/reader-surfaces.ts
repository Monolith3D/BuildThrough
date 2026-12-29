import { flagHTML, onFlagArrival } from '../core/flags.js';
import { setCrumbs as renderCrumbs, setPageIntro, wireActionTile as wireTile, htmlFragmentEl, escHTML, externalLinkHTML, type PhaseName } from '../core/primitives.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { CONFIGURATION_STATE, setConfiguration } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE, beginIntroductionLoad, setBuilderDocs } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { GUIDE_STATE, pages } from '../core/state-guide.js';
import type { BuildGuide } from '../core/guide.js';
import { MODEL_STATE } from '../core/state-model.js';
import { currentProjectKey, PROJECT_STATE, projectLease } from '../core/state-project.js';
import { hasOwnGuide } from '../core/build-projects.js';
import { at } from '../core/checked.js';
import { aggregateBom, allFileParts, generatedPackageFiles, type BomItem } from '../core/bom.js';
import { buildSpecFromMatrix, type BuildSpec } from '../core/build-resolve.js';
import { buildLabelShort, currentBuildId, normalizeCfg } from '../core/config-resolve.js';
import { copyText } from '../core/builder-copy.js';
import { hasQuestionnaire, questionnaire, renderGuideSurface, resetGuideProgress, restoreGuideProgress } from '../core/questionnaire.js';
import { activeGuideQuestions, resolveGuideRecommendation, visibleGuideAnswers } from '../core/guide-router.js';
import { resumeFrom } from '../core/store.js';
import { builderRouteUrl, readBuilderRoute, uniqueStageSlugs, writeAddress, type BuilderRoute } from '../core/builder-route.js';
import { DATASETS, labelOf } from '../core/datasets.js';
import { bundleLacksData, fetchData } from '../core/data-transport.js';
import { deliverablesEnabled as deployDeliverablesEnabled, guidedSetupEnabled as deployGuidedSetupEnabled } from '../core/deploy-flags.js';
import { isPhaseSurfaceAvailable, phaseSurfaceAvailability, projectSurfacePhase } from '../core/phase-surfaces.js';
import { currentStageReleaseView } from '../core/stage-release.js';
import { configurableMatrix } from '../core/dimensions.js';
import { matrixAxes, type BuildMatrix } from '../core/build-lanes.js';
import { choiceOf, introductionConcludes, introductionDocValid, type IntroductionDocument } from '../core/introduction.js';
import { mkFusedSeg } from '../core/config-ui.js';
import { primerGlance, primerParagraphs, primerProblems, primerSections, type PrimerDocument, type PrimerItem, type PrimerLink } from '../core/primer.js';
import { sceneAssetCredits } from '../core/scene-asset-runtime.js';
import { cfgCode, esc, prettyBuildId } from '../core/util.js';
import { stepDownloadOffered } from '../core/step-assembly/client.js';
import { leaveForProjects, safeProjectsHomeAddress } from '../core/projects-home.js';
import type { FormAnswer, FormDocument, FormQuestion } from '../core/form.js';
import { fetchBuilderVersion, renderAbout, type BuilderVersionAnswer } from './about-surface.js';
import type { IntroductionSurface, IntroductionSurfaceOptions } from './introduction-surface.js';
import { runsOf, createStagesScreen } from './reader-stages.js';
import { combinedNoticeProjects, createDeliverablesScreen } from './reader-deliverables.js';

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
export interface LoadDeliverablesOptions { force?: boolean }
export interface BuilderBomItem extends BomItem { name: string; unit?: string }
export type BomCategory = [string, BuilderBomItem[]];

interface CrumbSegment { label: string; onClick?: (() => void) | undefined; to?: 'projects' | RoutedView }
interface HistoryOptions { stage?: string | number; step?: number }
interface IntroductionStart { page?: number; code?: string }
interface ReaderSurfaceLabels {
  configureStart: string;
  deliverablesOpen: string;
  play: string;
  resume: string;
  replay: string;
  done: string;
  preassembled: string;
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
  getThumbs?: (onCover: (stage: string, cover: string) => void) => Record<string, string>;
  getStageThumb?: (g: string) => string;
  coversBeside?: (project: string, guide: BuildGuide, onCover: (stage: string, cover: string) => void) => Record<string, string>;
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
  labels?: Partial<ReaderSurfaceLabels>;
  runCommand?: (command: string, detail?: unknown) => unknown;
  guidedSetupEnabled?: () => boolean;
  deliverablesEnabled?: () => boolean;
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
  getThumbs: (onCover: (stage: string, cover: string) => void) => Record<string, string>;
  getStageThumb: (g: string) => string;
  coversBeside: (project: string, guide: BuildGuide, onCover: (stage: string, cover: string) => void) => Record<string, string>;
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
  projectCrumb: () => CrumbSegment;
  onlyWayOn: () => 'config' | 'deliv' | null;
  openProject: () => void;
  takeOnlyBuild: () => void;
  curView: () => RoutedView;
  histReplace: (view: RoutedView) => void;
  setJourney: (active: string) => void;
  stageRuns: () => StageRun[];
  histPush: (view: RoutedView, opts?: HistoryOptions) => void;
  gotoProjects: () => void;
  applyView: (requested: RoutedView) => void;
  guideTileState: () => { rows: { label: string; value: string }[]; meta: string; facts: string; pv: string } | null;
  enterGuide: () => void;
  primerAvailable: () => boolean;
  introductionGuides: () => boolean;
  introductionAvailable: () => boolean;
  enterIntroduction: () => void;
  enterBuilder: () => void;
  exitBuilder: () => void;
  buildBuildTiles: () => void;
  renderBuildChoiceStrip: (hostId?: string) => void;
  loadDeliverables: (opts?: LoadDeliverablesOptions) => Promise<unknown>;
  bomCounts: (cats: readonly BomCategory[]) => { lines: number; parts: number; kitRows: number; kits: number; looseLines: number; looseParts: number };
  bindResilienceActions: () => void;
  forgetFailedLoad: () => void;
  enterDeliverables: () => void;
  exitDeliverables: () => void;
  api: unknown;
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
const hasResolvedBuild = (): boolean => !!MODEL_STATE.BUILD?.rows.length;
const hasProjectConfig = (): boolean => !!PROJECT_STATE.DS?.matrix && (MATRIX_STATE.MAT ? configurableMatrix(MATRIX_STATE.MAT) : true);
const escapeKey = (fn: () => void): ((e: KeyboardEvent) => ModeKeyResult) => e => e.key === 'Escape' ? (fn(), true) : 'handled';
const curView = (): RoutedView => (['preview', 'config', 'guide', 'intro', 'deliv', 'about', 'primer'] as const).find(c => document.body.classList.contains(c)) || 'builder';
const curDepth = (): number => {
  const d = (history.state as { d?: unknown } | null)?.d;
  return typeof d === 'number' ? d : 0;
};
const routeView = (view: string | null): RoutedView | '' => view && ROUTED_VIEWS.has(view) ? view as RoutedView : '';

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

const alone = (): boolean => !MATRIX_STATE.MAT?.combination;
export async function loadProjectIntroduction(available: boolean, base: string): Promise<void> {
  const project = projectLease();
  const load = beginIntroductionLoad();
  const doc = available && alone() ? await loadIntroductionDocument(base) : null;
  if (project.current() && load.current()) setBuilderDocs('INTRO', doc);
}

export async function loadProjectPrimer(available: boolean, base: string, ensureMatrix: MatrixSource = () => Promise.resolve(MATRIX_STATE.MAT), fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  const project = projectLease();
  const root = String(base || '').replace(/\/+$/, '');
  const path = root + '/primer.json';
  let primer: PrimerDocument | null = null;
  if (available && alone() && root && !bundleLacksData(path)) {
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
    const flag = flagHTML({ surface: 'primer_item', spot: 'primer:' + item.id, label: item.title, everyBuild: true, about: { section: item.tag, item: item.id } }, { room: paragraphs.length || links.length ? '+summary' : '.primer-plain' });
    if (!paragraphs.length && !links.length) return '<div class="bomcat primer-plain" data-item="' + escHTML(item.id) + '"><div class="primer-sum">' + head + '</div>' + flag + '</div>';
    return '<details class="bomcat" data-item="' + escHTML(item.id) + '"' + (open.has(item.id) ? ' open' : '') + '><summary>' + head + flag + '</summary><div class="primer-body">'
      + paragraphs.map(p => '<p>' + escHTML(p) + '</p>').join('') + (links.length ? '<div class="primer-links">' + links.map(linkHTML).join('') + '</div>' : '') + '</div></details>';
  };
  const set = (id: string, html: string, secId?: string, has?: boolean) => {
    const el = doc.getElementById(id);
    if (el) el.innerHTML = html;
    const sec = secId ? doc.getElementById(secId) : null;
    if (sec && has !== undefined) sec.hidden = !has;
  };
  set('primerSections', primerSections(primer, view.config).map(s => '<section class="delivsec" data-section="' + escHTML(s.id) + '"><div class="delivhead"><h3>' + escHTML(s.title) + ' <span class="delivc">' + s.items.length + ' topic' + (s.items.length === 1 ? '' : 's') + '</span></h3>' + (s.note ? '<div class="delivnote">' + escHTML(s.note) + '</div>' : '') + '</div>' + s.items.map(itemHTML).join('') + '</section>').join(''));
  const glance = primerGlance(primer, view.config);
  set('primerGlance', glance.map(r => '<div class="pkgrow">' + (!view.config && r.scope ? '<div>' + escHTML(r.label) + '<div class="delivnote">' + escHTML(r.scope) + '</div></div>' : escHTML(r.label)) + '<span>' + escHTML(r.value) + '</span></div>').join(''), 'primerGlanceSec', !!glance.length);
  set('primerHelp', (primer.help || []).map(r => '<div class="pkgrow primer-ask">' + externalLinkHTML(r.href, r.label) + (r.note ? '<div class="delivnote">' + escHTML(r.note) + '</div>' : '') + '</div>').join(''), 'primerHelpSec', !!(primer.help || []).length);
}

onFlagArrival(spot => {
  const item = spot.startsWith('primer:') ? [...document.querySelectorAll<HTMLElement>('#primerSections [data-item]')].find(el => 'primer:' + el.dataset.item === spot) : null;
  if (item instanceof HTMLDetailsElement) item.open = true;
});

function syncBuildUrlDefault(): void {
  try {
    const code = cfgCode();
    if (!code) return;
    const cur = readBuilderRoute(location);
    writeAddress(builderRouteUrl({ project: cur.project || PROJECT_STATE.projKey || '', code, view: cur.view === 'projects' ? 'builder' : cur.view, stage: cur.stage, step: cur.step }));
  } catch (_) {}
}

let stageRunsMemo: { open: unknown; hidden: Set<string>; runs: StageRun[] } | null = null;
function stageRuns(): StageRun[] {
  const { OPEN: open } = GUIDE_STATE, { hidden } = currentStageReleaseView(String(PROJECT_STATE.projKey || ''));
  if (stageRunsMemo && stageRunsMemo.open === open && stageRunsMemo.hidden === hidden) return stageRunsMemo.runs;
  return (stageRunsMemo = { open, hidden, runs: runsOf(pages(), hidden) }).runs;
}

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
const introAxis = (doc: IntroductionDocument, id: string): { label?: string; values: { code: string; label?: string }[] } | null =>
  choiceOf(doc, id) ?? matrixAxes(MATRIX_STATE.MAT).find(a => a.id === id) ?? null;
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
  const coversBeside = options.coversBeside || (() => ({}));
  const captureBuildThumb = options.captureBuildThumb || (() => '');
  const setDocTitle = options.setDocTitle || noop;
  const ensureGuidePanel = options.ensureGuidePanel || noop;
  const syncBuildUrl = options.syncBuildUrl || syncBuildUrlDefault;
  const showError = options.showError || ((msg: unknown) => console.error(msg));
  const buildName = options.buildName || (() => buildLabelShort() || prettyBuildId(currentBuildId()) || labelOf(PROJECT_STATE.projKey));
  const projectLabel = options.projectLabel || (() => labelOf(PROJECT_STATE.projKey) || 'Build');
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
  const packageWithheld = options.packageWithheld || (() => false);
  const offeredFileParts = () => packageWithheld() ? [] : allFileParts();
  const offeredWholeBuild = () => !packageWithheld() && stepDownloadOffered();
  const guidedSetup = options.guidedSetupEnabled || deployGuidedSetupEnabled;
  const deliverables = options.deliverablesEnabled || deployDeliverablesEnabled;
  const pathWithheld = () => !hasOwnGuide(currentProjectKey());
  const labels: ReaderSurfaceLabels = {
    configureStart: 'Configure', deliverablesOpen: 'Open', play: 'Play', resume: 'Resume', replay: 'Replay', done: 'Done', preassembled: 'Pre-assembled',
    jumpTitle: 'Jump ahead?', jumpMessage: (g: string) => 'Earlier stages are not finished yet. Open "' + g + '" anyway?', jumpConfirm: 'Open anyway', ...options.labels,
  };
  const setCrumbs = (hostId: string, segs: CrumbSegment[]): void => renderCrumbs(hostId, segs.map(s => ({
    ...s, href: (() => {
      try {
        return s.to === 'projects' ? safeProjectsHomeAddress() : s.to ? viewUrl(s.to) : undefined;
      } catch (_) {
        return undefined;
      }
    })()
  })));
  const pageAbove = (from: RoutedView): RoutedView | null => (from !== 'deliv' && from !== 'config') || !R.onlyWayOn() ? 'builder' : from === 'deliv' && hasProjectConfig() ? 'config' : null;
  const projectCrumb = (): CrumbSegment => {
    const to = pageAbove(curView());
    return to ? { label: projectLabel(), onClick: () => {
      applyView(to);
      histPush(curView());
    }, to } : { label: projectLabel() };
  };
  const projectCrumbs3 = (leaf: string): CrumbSegment[] => [{ label: 'All projects', onClick: gotoProjects, to: 'projects' }, projectCrumb(), { label: leaf }];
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
  const takeOnlyBuild = (): void => {
    if (!MATRIX_STATE.MAT || hasProjectConfig() || hasResolvedBuild()) return;
    setConfiguration('configured', true);
    applyMatrixBuild();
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
  const introductionGuides = (): boolean => introductionAvailable() && introductionConcludes(BUILDER_DOCS_STATE.INTRO);
  const leaveIntroductionScene = (): void => {
    if (!introSceneOn) return;
    introSceneOn = false;
    options.exitIntroductionScene?.();
  };
  const primerAvailable = (): boolean => !!(BUILDER_DOCS_STATE.PRIMER && $('primerPanel'));

  function currentProjectSurfaceIds(): Set<string> {
    let hasDownload = false;
    if (deliverables()) {
      try {
        hasDownload = aggregateBom().some(([, items]) => items?.length) || offeredFileParts().length > 0 || offeredWholeBuild() || (!packageWithheld() && generatedPackageFiles().length > 0);
      } catch (_) {}
    }
    return new Set<string>([...phaseSurfaceAvailability({
      introduction: introductionAvailable(), guide: !!(guidedSetup() && hasProjectConfig() && MATRIX_STATE.MAT && hasQuestionnaire() && !introductionGuides()),
      configure: hasProjectConfig(), download: hasDownload,
      stages: !!GUIDE_STATE.GUIDE?.pages.length,
    })].filter((id): id is string => typeof id === 'string'));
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
      if (state && location.href !== target) writeAddress(target, state);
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
        let shown = CURSOR_STATE.cur;
        while (pages()[shown]?.follows) shown--;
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
      writeAddress(viewUrl(view, opts), { v: view, d: depth });
    } catch (_) {}
  };
  const histPush = (view: RoutedView, opts: HistoryOptions = {}): void => {
    if (!historyEnabled) return;
    try {
      if ((history.state as { v?: unknown } | null)?.v === view) histReplace(view, curDepth(), opts);
      else writeAddress(viewUrl(view, opts), { v: view, d: curDepth() + 1 }, true);
    } catch (_) {}
  };
  const histBack = (): boolean => {
    if (!historyEnabled || curDepth() <= 0) {
      const above = pageAbove(curView());
      if (!above) gotoProjects();
      else {
        applyView(above);
        if (historyEnabled) histReplace(curView(), 0);
      }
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
      R.openProject();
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
      R.setJourney(guidePhase);
      renderGuideSurface({
        $, setCrumbs, setPageIntro: (id: string, _p: string, intro: string) => setPageIntro(id, guidePhase, intro), setJourney: () => { R.setJourney(guidePhase); }, projectLabel, gotoProjects, goBuilder: () => {
          applyView('builder');
          histPush(curView());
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
      const a = introAxis(doc, id);
      return a?.values?.length ? '<div class="intro-paths cfg-selector" role="group" data-axis="' + esc(id) + '" aria-label="' + esc(String(a.label || id)) + '"></div>' : '';
    }).join('');
    host.replaceChildren(htmlFragmentEl(doc.pages.map((p, i) => '<section class="intro-slide' + (i === 0 ? ' intro-hero' : '') + '" data-page="' + i + '" aria-hidden="' + (i === 0 ? 'false' : 'true') + '">'
      + (i === 0
        ? (p.kicker ? '<div class="k t-kicker--page">' + esc(p.kicker) + '</div>' : '') + '<h1 class="intro-title">' + esc(p.title) + '</h1><div class="intro-body island-body">' + introParagraphsHTML(p.body) + introDeeperHTML(p.deeper) + '</div>'
        : '<div class="k t-kicker--page">' + String(i).padStart(2, '0') + (p.kicker ? ' &middot; ' + esc(p.kicker) : '') + '</div><h2>' + esc(p.title) + '</h2><div class="intro-body island-body">' + (p.selectors ? selectorHTML(p.selectors) : '') + introParagraphsHTML(p.body) + introDeeperHTML(p.deeper) + '</div>')
      + '</section>').join('')));
    host.querySelectorAll<HTMLElement>('.intro-paths[data-axis]').forEach(row => {
      const id = String(row.dataset.axis || ''), axis = introAxis(doc, id);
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
      R.openProject();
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
      R.setJourney(projectSurfacePhase('builder.introduction'));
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
    applyView('builder');
    histPush(curView());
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
    const id = PROJECT_STATE.projKey;
    const row = (id ? DATASETS[id] : undefined) ?? (PROJECT_STATE.DS?.id === id ? PROJECT_STATE.DS : undefined);
    const extraProjects = combinedNoticeProjects(id);
    return {
      projectLabel: projectLabel(), project: { id: id || row?.id, label: extraProjects.length ? row?.label || id || projectLabel() : projectLabel(), repo: row?.repo, repoLicense: row?.repoLicense },
      extraProjects,
      geometryCredits: sceneAssetCredits().map(c => ({ name: c.name, source: c.source, licence: c.licence, text: c.licenseUrl, what: 'Reference geometry used to explain assembly.' })),
      sequenceRevision: GUIDE_STATE.GUIDE?.rev || null, builderVersion,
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
      R.openProject();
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
    R.setJourney(PRIMER_PHASE);
    drawPrimer();
    setDocTitle();
  }
  const exitPrimer = (): void => { exitToBuilder('primerOn', 'primer'); };
  const redrawPrimer = (): void => { if (SURFACES_STATE.primerOn) drawPrimer(); };

  function applyView(requested: RoutedView): void {
    const blocked = (requested === 'guide' && !guidedSetup()) || (requested === 'intro' && !introductionAvailable()) || (requested === 'primer' && !primerAvailable()) || (requested === 'deliv' && !deliverables()) || (requested === 'config' && !hasProjectConfig());
    const target: RoutedView = blocked ? 'builder' : requested;
    if (options.prepareView?.(target, () => applyView(target)) || curView() === target) return;
    ([[SURFACES_STATE.configOn, exitConfig], [SURFACES_STATE.guideOn, exitGuide], [SURFACES_STATE.introOn, exitIntroduction], [SURFACES_STATE.delivOn, () => R.exitDeliverables()], [SURFACES_STATE.aboutOn, exitAbout], [SURFACES_STATE.primerOn, exitPrimer], [SURFACES_STATE.builderPreview, exitGroupPreview]] as const).find(([on]) => on)?.[1]();
    ({
      builder: R.openProject, guide: () => {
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
        if (!enterRoutePreview()) R.openProject();
      },
    } as Record<RoutedView, () => void>)[target]();
  }

  function initialRouteView(sp: URLSearchParams, fallback: RoutedView, requestedRoute?: BuilderRoute): RoutedView {
    const route = requestedRoute || readBuilderRoute({ hash: (typeof location !== 'undefined' && location.hash) || '', pathname: typeof location === 'undefined' ? '' : location.pathname, search: '?' + sp.toString() });
    const view = routeView(route.view);
    if ((view === 'intro' && !introductionAvailable()) || (view === 'guide' && !guidedSetup()) || (view === 'primer' && !primerAvailable())) return 'builder';
    if (view === 'deliv' && (!deliverables() || !CONFIGURATION_STATE.configured)) return 'builder';
    if (view === 'preview' && (!CONFIGURATION_STATE.configured || pathWithheld() || !previewRouteAvailable())) return 'builder';
    return view || fallback;
  }

  function finishInitialRoute(view: string): void {
    const asked = routeView(view) || curView(), target = asked === 'builder' ? curView() : asked;
    applyView(target);
    setSurfaces('_baseView', target);
    histReplace(target, 0);
  }

  const R = {
    options, $, enterSurface, exitSurface, escapeKey, exitToBuilder, loadMatrix, enterConfig, playGroup, getThumbs, getStageThumb, coversBeside,
    captureBuildThumb, setDocTitle, syncBuildUrl, buildName, projectLabel, onFilesSection, onBuilderEscape, onDeliverablesEscape,
    packageWithheld, offeredFileParts, offeredWholeBuild, guidedSetup, deliverables, pathWithheld, labels, setCrumbs, hasResolvedBuild,
    hasProjectConfig, currentProjectSurfaceIds, projectCrumb, stageRuns, histPush, histReplace, curView, takeOnlyBuild, gotoProjects, applyView,
    guideTileState, enterGuide, primerAvailable, introductionGuides, introductionAvailable, enterIntroduction,
  } as ReaderContext;
  const api = {
    ...createStagesScreen(R), ...createDeliverablesScreen(R),
    enterGuide, exitGuide, introductionAvailable, enterIntroduction, exitIntroduction, introductionBack, introductionRouteChanged,
    enterAbout, exitAbout, enterPrimer, exitPrimer, primerAvailable, redrawPrimer, renderBuildChoiceStrip: R.renderBuildChoiceStrip,
    applyMatrixBuild, applyView, curDepth, curView, syncPreviewRoute, enterRoutePreview, finishInitialRoute,
    hasProjectConfig, hasResolvedBuild, histBack, histPush, histReplace, initialRouteView, previewRouteAvailable, projectLabel, setJourney: R.setJourney, routeView, takeOnlyBuild, setCrumbs, viewUrl, wireTile, gotoProjects,
  };
  R.api = api;
  return api;
}
