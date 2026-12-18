import { projectName } from '../core/project-selector.js';
import { THEME } from '../core/theme.js';
import { builderShellHTML } from './shell.js';
import { createBuilderGuideSession, createLazyIntroductionSurface, createReaderSurfaces, loadProjectIntroduction, loadProjectPrimer, type GuideLoadOwnership, type RoutedView } from './reader-surfaces.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as THREE from 'three';
import { ST } from '../core/state.js';
import { PLAYER_STATE, setPlayer } from '../core/state-player.js';
import { CURSOR_STATE, setCursor } from '../core/state-cursor.js';
import { CONFIGURATION_STATE, setConfiguration } from '../core/state-configuration.js';
import { SURFACES_STATE, routeLease, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { allLeases } from '../core/state-lease.js';
import { BUILDER_DOCS_STATE, setBuilderDocs } from '../core/state-builder-docs.js';
import { setAuthored } from '../core/state-authored.js';
import { MATRIX_STATE, setMatrix } from '../core/state-matrix.js';
import { SEQUENCE_STATE, setSequence, beginSequenceLoad } from '../core/state-sequence.js';
import { MODEL_STATE, setModel } from '../core/state-model.js';
import { PROJECT_STATE, projectLease, setProject } from '../core/state-project.js';
import { SETTINGS_STATE } from '../core/state-settings.js';
import { at, must } from '../core/checked.js';
import { initScene } from '../core/scene.js';
import { DATASETS, type DatasetRow } from '../core/datasets.js';
import { hideLoadOverlayAfterSettled, hideLoadOverlayNow, loadContributorDataset, loadDataset, registerContributors, setBuildState } from '../core/boot.js';
import { contextGeneratorByKind, ensureBrowserPlugins, isContextGeneratorKind, sceneGeneratorBoxKey, syncCameraLayers } from '../core/project-plugins.js';
import { setParametricHooks } from '../core/parametric-scene.js';
import { loadBuilderProject } from '../core/builder-project.js';
import { builderSourceRevisions, installBuilderFreshnessGuard } from '../core/builder-source-freshness.js';
import { staticBundleId, jsonSourceHash } from '../core/data-transport.js';
import { fetchConfigureScene } from '../core/configure-storage.js';
import { applyConsumerState } from '../core/consumer-player.js';
import { fitAll, fitStagePreview, forgetFits, layout } from '../core/consumer-fit.js';
import { applyViewComposition, refreshViewComposition } from '../core/viewport-safe.js';
import { captureConfiguredBuildThumb, ensureConsumerBuildThumbs, ensureConsumerStageThumb } from '../core/consumer-thumbs.js';
import { loadMatrix, type BuildSpec } from '../core/build-resolve.js';
import { applyCfgCode, buildLabelShort, currentBuildId, forgetCfgIntent, normalizeCfg } from '../core/config-resolve.js';
import { confirmDialog, shareDialog, shareLink } from '../core/chrome.js';
import { bindCommand, enterSurfaceMode, exitSurfaceMode, handleModeKey, initAppControl, registerCommand, runCommand } from '../core/app-control.js';
import { buildConfigPanel, holdForUnreadSize, repositionThumbs } from '../core/config-ui.js';
import { configurableMatrix } from '../core/build-lanes.js';
import { clampDimension, matrixDimensions } from '../core/dimensions.js';
import { configureSizingBoxKey } from '../core/configure-sizing.js';
import { showErrorBanner, showFatalPage, updateAssetDownloadPill, updateLoadingOverlayProgress, webglOK } from '../core/status-chrome.js';
import { createDownloadTracker, createTrackedGltfLoader, expectedBootAssetKeys, followDownloads, formatByteProgress, normalizeAssetKey, setActiveDownloadTracker, activeDownloadTracker, type DownloadTracker } from '../core/download-progress.js';
import { fetchProjectPayload } from '../core/project-payload.js';
import { initSpaceMouse } from '../core/spacemouse.js';
import { installAppHeight } from '../core/viewport.js';
import { syncIslandCorner } from '../core/island-corner.js';
import { installViewportResetGesture } from '../core/viewport-reset-gesture.js';
import { bindConfigureShowcaseActivity, createConfigureShowcase, measureConfigureHomeView, persistConfigureShowcaseEnabled, readConfigureShowcaseEnabled, syncConfigureShowcaseButton } from '../core/configure-showcase.js';
import { admittedProject } from './project-gallery.js';
import { leaveForProjects } from '../core/projects-home.js';
import { isPhaseSurfaceAvailable, projectJourney, projectSurfacePhase } from '../core/phase-surfaces.js';
import { mountShellHTML, setJourney } from '../core/primitives.js';
import { groupName, otherBuildsProgress, progressForCode, progressSwitchImpact, switchProgressToCurrentBuild } from '../core/store.js';
import { builderRouteUrl, legacyAddressToHash, readBuilderRoute } from '../core/builder-route.js';
import { applyBuildVisibility, playbackVariant } from '../core/sequence.js';
import { clearFaceHighlights } from '../core/face-highlights.js';
import { defaultSEQ, fetchSequenceDoc, migrateGroups, sequenceDocValid } from '../core/sequence-storage.js';
import { canonicalSequence, hydrateTimelineRuntime, sequenceSmartObjects } from '../core/stage-timeline.js';
import { sequenceCarries } from '../core/carts.js';
import { syncNarrationDuplicateRegistry } from '../core/narration-duplicates.js';
import { syncSmartObjectRegistry } from '../core/smart-objects.js';
import { setContributorHooks, syncContributors } from '../core/contributors.js';
import { DS_LABELS, PROJECTS, emptyDataset } from '../core/constants.js';
import { cfgCode, clone, prettyBuildId } from '../core/util.js';
import { requestBuilderFrame, invalidate } from './app-frame-loop.js';
import { stageEndReducedMotion, playMoreOpen, setPlayMore, togglePlayMore } from './app-island.js';
import { updateMoveHighlight } from './app-highlight.js';
import { clearManualJobs, stopPlay, playToggle, playAllToggle, previewPrev, previewNext } from './app-playback.js';
import { go, playGroup, exitGroupPreview, exitPreview } from './app-stage-nav.js';

type SurfaceId = 'builder' | 'guide' | 'intro' | 'config' | 'deliverables' | 'about' | 'primer' | 'builder-preview';
type SurfaceFlag = 'builderOn' | 'configOn' | 'delivOn' | 'aboutOn' | 'primerOn' | 'guideOn' | 'introOn' | 'builderPreview';
type ModeKeyHandler = (event: KeyboardEvent) => boolean | 'handled';

installAppHeight(() => {
  repositionThumbs();
  if (frameCfg()) refitConfigureHome();
});
mountShellHTML(builderShellHTML());
document.body.classList.add('bootgate');
export const $ = (id: string): HTMLElement | null => document.getElementById(id);
initAppControl();

export function setProjectJourney(active: string): void {
  const steps = SEQUENCE_STATE.SEQ && Array.isArray(SEQUENCE_STATE.SEQ.steps) ? SEQUENCE_STATE.SEQ.steps : [];
  setJourney(active, projectJourney({ surfaceIds: SURFACES_STATE._phaseSurfaceIds || [], runs: steps.map((step, index) => ({ g: groupName(step), start: index, end: index, n: 1, phase: step.phase || '' })) }));
}

export let bootComplete = false;
function markBootComplete(): void {
  bootComplete = true;
  document.body.classList.add('booted');
}

function showError(msg: unknown): unknown {
  if (!bootComplete) {
    hideLoadOverlayNow();
    document.body.classList.add('bootfailed');
    return showErrorBanner(msg, { prefix: 'This build could not load: ', recover: { home: () => leaveForProjects() } });
  }
  return showErrorBanner(msg);
}

function unnamedFailure(text: string): boolean {
  const t = text.trim().toLowerCase();
  return !t || t === 'script error' || t === 'script error.' || t === 'promise rejection';
}
function reportRuntimeFailure(text: string, where: string, detail: unknown): unknown {
  if (/ResizeObserver loop/i.test(String(text || ''))) return undefined;
  if (bootComplete && unnamedFailure(text)) {
    try { console.error('[builder] uncaught' + (where ? ' at ' + where : ''), detail || text); } catch (_) {}
    return undefined;
  }
  return showError(text);
}
window.addEventListener('error', e => reportRuntimeFailure((e && e.message) || 'script error', e && e.filename ? e.filename + ':' + (e.lineno || 0) : '', e && e.error));
window.addEventListener('unhandledrejection', e => reportRuntimeFailure(String((e && e.reason && ((e.reason as { message?: unknown }).message || e.reason)) || 'promise rejection'), '', e && e.reason));

const hideLoading = (): unknown => hideLoadOverlayAfterSettled();
const hideLoadingNow = (): void => { hideLoadOverlayNow(); };
const refreshBuild = (): void => {
  if (MODEL_STATE.BUILD) {
    forgetFits();
    setBuild(MODEL_STATE.BUILD);
  }
};

async function loadBuilderSequence(options: GuideLoadOwnership): Promise<{ nSteps: number; source: 'static' | 'durable' }> {
  beginSequenceLoad();
  const loaded = await fetchSequenceDoc(PROJECT_STATE.DS.seq || '', { surface: 'builder', captureIdentity: true, signal: options.signal });
  if (!options.owns()) throw new Error('Assembly load superseded');
  const commit = (sequence: ReturnType<typeof canonicalSequence>, doc: typeof SEQUENCE_STATE.SEQDOC, staticFallback: boolean): void => {
    setSequence('SEQ', sequence);
    setSequence('SEQDOC', doc);
    setSequence('_sequenceStaticFallback', staticFallback);
    setSequence('BUILDER_SOURCE_REVISIONS', builderSourceRevisions(BUILDER_DOCS_STATE.BUILDER_PROJECT, doc));
    migrateGroups(sequence);
    hydrateTimelineRuntime(sequence, { mode: 'reader' });
    if (readBuilderRoute(location).view !== 'config') guideSession.prepare();
    syncSmartObjectRegistry(sequence);
    setSequence('CONFIGURE_SCENE', null);
    setCursor('cur', 0);
  };
  const doc = loaded.doc;
  if (!sequenceDocValid(doc)) {
    if (!doc && !loaded.failure && !staticBundleId()) {
      commit(canonicalSequence(defaultSEQ()), null, false);
      return { nSteps: 0, source: 'durable' };
    }
    throw new Error('Builder sequence unavailable: ' + (loaded.failure || (doc ? 'invalid durable sequence' : 'durable sequence is missing')));
  }
  const sequence = clone(doc.seq);
  if (SEQUENCE_STATE.CONFIGURE_SCENE && await jsonSourceHash(doc) !== SEQUENCE_STATE.CONFIGURE_SCENE.sourceHashes.sequence)
    throw new Error('The assembly instructions changed. Reload Builder before continuing.');
  if (!MATRIX_STATE.MAT && PROJECT_STATE.DS?.matrix && sequenceCarries(sequence)) {
    try {
      await loadMatrix();
    } catch (error) {
      if (!options.owns()) throw new Error('Assembly load superseded');
      throw new Error('Builder sequence unavailable: ' + (error instanceof Error ? error.message : String(error)));
    }
  }
  const contextKinds = new Set(sequenceSmartObjects(sequence).filter(({ record }) => record.context !== undefined || isContextGeneratorKind(record.kind)).map(({ record }) => record.kind));
  for (const kind of contextKinds) {
    await ensureBrowserPlugins('context:' + kind);
    await contextGeneratorByKind(kind)?.prepareBrowser?.({ onReady: refreshBuild, sequence });
  }
  if (!options.owns()) throw new Error('Assembly load superseded');
  commit(sequence, doc, loaded.staticFallback);
  return { nSteps: sequence.steps.length, source: loaded.staticFallback ? 'static' : 'durable' };
}

const guideSession = createBuilderGuideSession({
  identity: () => PROJECT_STATE.DS, sequence: () => SEQUENCE_STATE.SEQ || null, load: loadBuilderSequence, prepare: syncNarrationDuplicateRegistry, loaded: () => {
    if (SURFACES_STATE.configOn) applyCfgPreview(false);
  }
});
const ensureBuilderGuide = () => guideSession.ensure();
window.addEventListener('pagehide', event => {
  if (!event.persisted) {
    supersedeRoute();
    guideSession.dispose();
  }
});

function prepareReaderView(view: RoutedView, resume: () => void): boolean {
  const navigation = supersedeRoute();
  const needsGuide = !(SEQUENCE_STATE.SEQ || PROJECT_STATE.DS.empty || view === 'config' || view === 'about');
  const needsIntroduction = view === 'intro' && !introduction.ready();
  if (!needsGuide && !needsIntroduction) return false;
  const fromHistory = SURFACES_STATE._vnav;
  void Promise.all([needsGuide ? ensureBuilderGuide() : undefined, needsIntroduction ? introduction.load() : undefined]).then(() => {
    if (!navigation.current()) return;
    const previous = SURFACES_STATE._vnav;
    setSurfaces('_vnav', fromHistory);
    try { resume(); } finally { setSurfaces('_vnav', previous); }
  }).catch((error: unknown) => {
    if (!navigation.current()) return;
    histReplace(readerSurfaces.curView(), curDepth());
    showError((error as Error).message || error);
  });
  return true;
}

async function loadBuilderAssembly(): Promise<void> {
  if (readBuilderRoute(location).view === 'config') {
    const project = projectLease(), load = beginSequenceLoad();
    if (!MATRIX_STATE.MAT && PROJECT_STATE.DS.matrix) await loadMatrix();
    if (!MATRIX_STATE.MAT || configurableMatrix(MATRIX_STATE.MAT)) {
      const scene = await fetchConfigureScene(PROJECT_STATE.dsKey || '', MODEL_STATE.MANIFEST, MATRIX_STATE.MAT);
      if (!project.current()) throw new Error('Assembly load superseded');
      if (scene) {
        if (!load.current()) return;
        setSequence('CONFIGURE_SCENE', scene);
        setSequence('SEQ', null);
        setSequence('SEQDOC', null);
        setSequence('BUILDER_SOURCE_REVISIONS', builderSourceRevisions(BUILDER_DOCS_STATE.BUILDER_PROJECT, scene));
        syncSmartObjectRegistry(scene);
        return;
      }
    }
  }
  await guideSession.loadInitial();
}

if (!webglOK()) {
  showFatalPage('This interactive manual needs WebGL, which your browser or device has disabled or does not support.');
  throw new Error('WebGL unavailable');
}

ST.canvas = document.getElementById('c') as HTMLCanvasElement;
initScene(ST.canvas);
initSpaceMouse().catch((error: unknown) => console.warn('SpaceMouse initialization failed', error));
Object.assign(ST, { needsRender: 5, renderCount: 0, _camSig: '', _resizeDirty: true, _frameRequest: 0, _idleFrameTimer: 0, _frameWatchdog: 0, envSign: -1, fitPass: false, _ndCache: { key: null, d: 1 }, _thumbCache: { key: null, thumbs: {} }, _selEm: ST._selEm || new THREE.Color(), _selEmSrc: ST._selEmSrc || '', _dlBusy: false });

export const introduction = createLazyIntroductionSurface({
  panel: () => $('introPanel'), column: () => $('introCol'), nav: () => $('introNav'), cta: () => $('introCta'),
  pages: () => Array.from(document.querySelectorAll<HTMLElement>('#introCol .intro-slide')),
  choiceButtons: () => Array.from(document.querySelectorAll<HTMLElement>('#introCol .intro-paths .stab')),
  reducedMotion: stageEndReducedMotion,
  presentationCode: () => {
    const entry = (SETTINGS_STATE.BUILDER_SETTINGS as { projectPresentation?: Record<string, { thumbnailConfig?: unknown }> } | null | undefined)?.projectPresentation?.[PROJECT_STATE.projKey || ''];
    return typeof entry?.thumbnailConfig === 'string' ? entry.thumbnailConfig : '';
  },
  onState: () => readerSurfaces.introductionRouteChanged(),
});
ST.hooks.requestFrame = requestBuilderFrame;
ST.controls.addEventListener('change', () => invalidate(2));
if (typeof ResizeObserver !== 'undefined' && ST.canvas) {
  const observer = new ResizeObserver(() => {
    ST._resizeDirty = true;
    invalidate(2);
  });
  observer.observe(ST.canvas);
  document.querySelectorAll('#pvIsland,#cfgBar,#introCol').forEach(el => observer.observe(el));
  ST._canvasResizeObserver = observer;
}
export const configureShowcase = createConfigureShowcase({ enabled: readConfigureShowcaseEnabled(), homeView: () => measureConfigureHomeView(fitConfigureView) });
bindConfigureShowcaseActivity(configureShowcase, { root: document, controls: ST.controls });
syncConfigureShowcaseButton($('vcSpin'), configureShowcase);

setModel('BUILD', null);
setModel('matBuckets', []);
setSequence('seqRev', 0);
setMatrix('MAT', null);
setSurfaces('_navTok', 0);
setSurfaces('_vnav', false);
setSurfaces('_baseView', 'builder');
(['delivOn', 'aboutOn', 'primerOn', 'guideOn', 'introOn', 'introScene'] as const).forEach(k => setSurfaces(k, false));
(['INTRO', 'PRIMER', '_deliv', 'FORM'] as const).forEach(k => setBuilderDocs(k, null));
setConfiguration('treeCfg', {});
setConfiguration('guideAnswers', {});
setConfiguration('guideReview', false);
setConfiguration('cfgSize', null);
setAuthored('AUTHORED', { v: 1, _rev: 0, steps: {}, groups: {}, geometryRoles: {}, geometryMeta: {}, geometryAppearances: {}, roleGroup: {}, deletedKeys: {}, inserts: [], _insSeq: 0 });
setPlayer('annoSpan', 1);
setPlayer('hlUnits', []);
setPlayer('_hlPrev', new Set());
setPlayer('_fade', new Map());
setPlayer('animOn', true);
setPlayer('repeatAll', false);
setPlayer('substepsOn', false);
setPlayer('playGate', null);
setPlayer('replayPhase', 0);
setPlayer('replayHome', 1);
setPlayer('replayEndGate', null);
setPlayer('manualJobs', []);
setPlayer('builderPlaySteps', []);
setPlayer('pvTrans', null);
setPlayer('camTween', null);

setProject('projKey', admittedProject(readBuilderRoute(location)));
const bootProject = PROJECT_STATE.projKey ? PROJECTS[PROJECT_STATE.projKey] : undefined;
const bootDsKey = bootProject ? at(bootProject.sets, 0) : '';
setProject('dsKey', bootDsKey);
setProject('DS', DATASETS[bootDsKey] || emptyDataset());
setProject('_manPath', PROJECT_STATE.DS.manifest);
setProject('LS', 'monolith_studio_seq_v4' + PROJECT_STATE.DS.seq);

const loader = createTrackedGltfLoader(new GLTFLoader());
let bootTracking = false;
let stopBootFollow: (() => void) | null = null;
let contributorTracker: DownloadTracker | null = null;
let stopContributorFollow: (() => void) | null = null;
const bootTracker = createDownloadTracker();
const contributorDownloads = new Map<string, string>();
function finishBootDownload(failed = false): void {
  if (!bootTracking) return;
  bootTracking = false;
  stopBootFollow?.();
  stopBootFollow = null;
  if (activeDownloadTracker() === bootTracker) setActiveDownloadTracker(null);
  if (!failed && bootTracker.snapshot().started) {
    bootTracker.pruneSeeded();
    updateLoadingOverlayProgress({ text: 'Preparing the 3D scene\u2026', fraction: 1 });
  }
}

async function loadTrackedContributor(target: typeof loader, id: string, ds: DatasetRow) {
  if (bootTracking || !ds || ds.empty) return loadContributorDataset(target, id, ds);
  if (!contributorTracker) {
    const tracker = createDownloadTracker();
    contributorTracker = tracker;
    setActiveDownloadTracker(tracker);
    stopContributorFollow = followDownloads(tracker, snap => {
      if (!snap.started) return;
      const label = contributorDownloads.size === 1 ? 'Downloading ' + [...contributorDownloads.values()].join('') : 'Downloading 3D assets';
      updateAssetDownloadPill({ text: formatByteProgress(snap.loaded, snap.total, label) || label + '\u2026', fraction: snap.fraction });
    });
  }
  const tracker = contributorTracker;
  contributorDownloads.set(id, String(PROJECTS[id]?.label || DS_LABELS[id] || ds.label || '3D assets'));
  const keys = new Set([ds.lib, ...(ds.libParts || []), ds.manifest, ds.appearances, ds.materialBindings, ds.faceGroups, ds.smartObjects].filter(Boolean).map(normalizeAssetKey));
  void fetchProjectPayload(ds.base).then(payload => {
    if (payload && contributorTracker === tracker) tracker.seed(payload.assets, keys);
  });
  try { return await loadContributorDataset(target, id, ds); } finally {
    contributorDownloads.delete(id);
    if (!contributorDownloads.size) {
      stopContributorFollow?.();
      stopContributorFollow = null;
      if (activeDownloadTracker() === contributorTracker) setActiveDownloadTracker(null);
      contributorTracker = null;
      updateAssetDownloadPill(null);
    }
  }
}

setParametricHooks({ changed: forgetFits, refresh: refreshBuild });
registerContributors(syncContributors);
setContributorHooks({
  loader, loadDataset: loadTrackedContributor, ready: () => {
    refreshBuild();
    if (SURFACES_STATE.configOn) buildCfgBar();
  }
});

function setBuild(spec: BuildSpec | null): void {
  setBuildState(spec);
  if (SURFACES_STATE.configOn) {
    applyConsumerState(CURSOR_STATE.cur, CURSOR_STATE.t);
    return;
  }
  if (SEQUENCE_STATE.SEQ?.steps?.length) go(Math.min(CURSOR_STATE.cur, SEQUENCE_STATE.SEQ.steps.length - 1));
  else {
    applyBuildVisibility();
    fitAll();
    if (ST.renderer) {
      syncCameraLayers(ST.camera);
      ST.renderer.render(ST.scene, ST.camera);
    }
  }
}

export const setDocTitle = () => { document.title = THEME.name; };
export const activePreviewVariant = () => playbackVariant() ?? readerSurfaces.activePreviewVariant();
function syncBuildUrl() {
  try {
    const current = readBuilderRoute(location), code = cfgCode();
    if (current.view === 'intro' || !code || (!CONFIGURATION_STATE.configured && current.view !== 'config')) return;
    history.replaceState(history.state, '', builderRouteUrl({ project: PROJECT_STATE.projKey || current.project, code, view: current.view === 'projects' ? 'builder' : current.view, stage: current.stage, step: current.step }));
  } catch (_) {}
}

const SURFACE_CLASSES: Record<SurfaceId, string> = { builder: 'builder', guide: 'guide', intro: 'intro', config: 'config', deliverables: 'deliv', about: 'about', primer: 'primer', 'builder-preview': 'preview' };
const SURFACE_FLAGS: Record<SurfaceId, SurfaceFlag> = { builder: 'builderOn', guide: 'guideOn', intro: 'introOn', config: 'configOn', deliverables: 'delivOn', about: 'aboutOn', primer: 'primerOn', 'builder-preview': 'builderPreview' };
const SURFACE_IDS = Object.keys(SURFACE_CLASSES) as SurfaceId[];
export const exitSurface = (id: SurfaceId): void => {
  exitSurfaceMode(id, { className: SURFACE_CLASSES[id], flag: SURFACE_FLAGS[id] });
};
export const enterSurface = (id: SurfaceId, onKey: ModeKeyHandler): void => {
  enterSurfaceMode(id, SURFACE_IDS, {
    classes: [SURFACE_CLASSES[id]], flag: SURFACE_FLAGS[id], onKey: event => {
      const r = onKey(event);
      return r === 'handled' ? { preventDefault: false, stopPropagation: false } : r;
    }
  });
};
const configModeKey = (e: KeyboardEvent): true | 'handled' =>
  e.key === 'Escape' ? (runCommand('builder.preview.exit'), true)
    : e.key === 'Enter' && !e.defaultPrevented && !(e.target instanceof Element && e.target.closest('button,input,select,textarea,a,[role="tab"]')) ? (runCommand('builder.config.done'), true) : 'handled';
export const builderPreviewModeKey = (e: KeyboardEvent): boolean => e.key !== 'Escape' ? false : (playMoreOpen() ? setPlayMore(false) : runCommand('builder.preview.exit'), true);

export const readerSurfaces = createReaderSurfaces({
  $, enterSurface, exitSurface, runCommand, loadMatrix: () => loadMatrix(), prepareView: prepareReaderView, setBuild,
  enterConfig, exitConfig: abandonConfig, exitGroupPreview, playGroup,
  getThumbs: ensureConsumerBuildThumbs, getStageThumb: ensureConsumerStageThumb, captureBuildThumb: captureConfiguredBuildThumb,
  setDocTitle, syncBuildUrl, showError, historyEnabled: true,
  buildName: () => buildLabelShort() || prettyBuildId(currentBuildId()) || DS_LABELS[PROJECT_STATE.dsKey || ''] || '',
  projectLabel: () => projectName(String(PROJECT_STATE.projKey || ''), DS_LABELS[PROJECT_STATE.dsKey || ''] || 'Build'),
  onBuilderEscape: () => runCommand('builder.projects.open'), onIntroductionEscape: () => runCommand('builder.introduction.back'),
  enterIntroductionScene: start => BUILDER_DOCS_STATE.INTRO ? introduction.enter(BUILDER_DOCS_STATE.INTRO, start) : { errors: ['no introduction document'] },
  exitIntroductionScene: () => introduction.exit(), introductionConfiguration: () => introduction.configuration(), introductionState: () => introduction.state(),
  onGuideEscape: () => runCommand('builder.guide.back'), onDeliverablesEscape: () => runCommand('builder.deliverables.back'),
  onAboutEscape: () => runCommand('builder.about.back'), onPrimerEscape: () => runCommand('builder.primer.back'),
});

export const enterBuilder = () => { readerSurfaces.enterBuilder(); };
export const exitBuilder = () => { readerSurfaces.exitBuilder(); };
export const histBack = () => readerSurfaces.histBack();
const applyMatrixBuild = () => readerSurfaces.applyMatrixBuild();
const curDepth = () => readerSurfaces.curDepth();
const histReplace = (view: RoutedView, depth?: number) => { readerSurfaces.histReplace(view, depth); };
const initialRouteView = (sp: URLSearchParams, fallback: RoutedView, req?: ReturnType<typeof readBuilderRoute>): RoutedView => readerSurfaces.initialRouteView(sp, fallback, req);
const finishInitialRoute = (view: string) => { readerSurfaces.finishInitialRoute(view); };

function enterConfig() {
  const navigation = supersedeRoute();
  const go2 = () => {
    if (!navigation.current()) return;
    stopPlay();
    setPlayer('unloadHeld', false);
    setPlayer('unison', null);
    setSurfaces('configOn', true);
    setSurfaces('builderOn', false);
    setSurfaces('delivOn', false);
    setSurfaces('guideOn', false);
    setConfiguration('_cfgEntryCode', configCodeNow());
    forgetCfgIntent();
    setConfiguration('_cfgEntryConfigured', !!CONFIGURATION_STATE.configured);
    enterSurface('config', configModeKey);
    setProjectJourney(projectSurfacePhase('builder.configure'));
    buildCfgBar();
    applyCfgPreview(true);
    configureShowcase.enter(performance.now());
    syncConfigureShowcaseButton($('vcSpin'), configureShowcase);
    setDocTitle();
  };
  if (!MATRIX_STATE.MAT) loadMatrix().then(go2).catch((e: unknown) => showError((e as Error).message || e)); else go2();
}

function exitConfig(configured = true, openBuilder = true) {
  if (!SURFACES_STATE.configOn) return;
  configureShowcase.exit();
  guideSession.prepare();
  setConfiguration('configured', configured);
  exitSurface('config');
  try {
    if (ST.camera?.clearViewOffset) {
      ST.camera.clearViewOffset();
      refreshViewComposition();
      applyViewComposition(ST.camera);
    }
  } catch (_) {}
  if (openBuilder) {
    enterBuilder();
    if (!SURFACES_STATE._vnav) histReplace('builder', curDepth());
  }
}

function applyCfgPreview(fit = false): void {
  clearFaceHighlights();
  if (!MATRIX_STATE.MAT) return;
  const framedBox = sceneGeneratorBoxKey(), sizedBox = configureSizingBoxKey();
  if (!configureShowcase.preserveSpinningView(() => applyMatrixBuild())) return;
  if (fit) {
    ST._resizeDirty = true;
    try { fitConfigureView(); } catch (_) {}
  }
  else if (sceneGeneratorBoxKey() !== framedBox || configureSizingBoxKey() !== sizedBox) {
    if (!ST.camera || !ST.controls) { try { fitConfigureView(); } catch (_) {} }
    else {
      const direction = ST.camera.position.clone().sub(ST.controls.target);
      const up = ST.camera.up.clone();
      try {
        fitConfigureView();
        const radius = ST.camera.position.distanceTo(ST.controls.target);
        if (direction.lengthSq() > 0 && radius > 0) {
          ST.camera.position.copy(ST.controls.target).addScaledVector(direction.normalize(), radius);
          ST.camera.up.copy(up);
          ST.camera.lookAt(ST.controls.target);
          ST.controls.update();
        }
      } catch (_) {}
    }
  }
  syncBuildUrl();
}

function setBuilderConfigSize(detail?: unknown): void {
  const key = detail && typeof detail === 'object' && 'key' in detail && typeof detail.key === 'string' ? detail.key : '';
  if (!key) return;
  const value = 'value' in (detail as object) ? (detail as { value?: unknown }).value : undefined;
  const dim = matrixDimensions(MATRIX_STATE.MAT).find(entry => entry.id === key);
  const size = CONFIGURATION_STATE.cfgSize || {};
  setConfiguration('cfgSize', size);
  size[key] = dim ? clampDimension(dim, value, CONFIGURATION_STATE.treeCfg) : Number(value) || 0;
  normalizeCfg();
  buildCfgBar();
  applyCfgPreview();
}

export const frameCfg = (): boolean => {
  try {
    if (!ST.camera) return false;
    const moved = refreshViewComposition();
    applyViewComposition(ST.camera);
    return moved;
  } catch (_) {
    return false;
  }
};
let _cfgFitRetries = 0;
function fitConfigureView() {
  frameCfg();
  const heldAspect = ST.fitAspect;
  delete ST.fitAspect;
  try { fitAll(); } finally { if (heldAspect === undefined) delete ST.fitAspect; else ST.fitAspect = heldAspect; }
  const bar = $('cfgBar');
  if (bar && bar.offsetHeight > 0 && (() => {
    try {
      return getComputedStyle(bar).visibility !== 'hidden';
    } catch (_) {
      return true;
    }
  })()) {
    _cfgFitRetries = 0;
    return;
  }
  if (_cfgFitRetries++ <= 90) requestAnimationFrame(() => { if (SURFACES_STATE.configOn) fitConfigureView(); });
}
export const refitConfigureHome = () => {
  const s = configureShowcase.status();
  if (!s.manual && !s.returning) configureShowcase.preserveSpinningView(() => {
    fitConfigureView();
  });
};
const buildCfgBar = () => {
  buildConfigPanel({ rerender: buildCfgBar, preview: applyCfgPreview, syncUrl: syncBuildUrl, sizeCommand: 'builder.config.size-set' });
};
const configCodeNow = (): string => { try { return cfgCode() || ''; } catch (_) { return ''; } };

async function confirmConfigSwitch(): Promise<'go' | 'switch' | 'discard' | 'keep'> {
  if (configCodeNow() === CONFIGURATION_STATE._cfgEntryCode) return 'go';
  let entryProgress = false;
  try {
    entryProgress = progressForCode(CONFIGURATION_STATE._cfgEntryCode);
  } catch (_) {}
  const impact = entryProgress ? progressSwitchImpact() : { total: 0 };
  if (!impact.total) return 'go';
  const r = await confirmDialog({
    title: 'Switch build?',
    message: 'Your other build still has ' + impact.total + ' stage' + (impact.total === 1 ? '' : 's') + ' in progress. Switching to this configuration clears that progress and starts this build from the beginning.',
    confirmText: 'Switch and clear', thirdText: 'Discard changes', confirmType: 'danger',
  });
  return r === 'confirm' ? 'switch' : r === 'third' ? 'discard' : 'keep';
}

function discardConfigChanges(): void {
  const back = CONFIGURATION_STATE._cfgEntryCode || otherBuildsProgress()[0];
  if (!back) return;
  try { applyCfgCode(back); } catch (_) {}
  try { applyMatrixBuild(); } catch (_) {}
}
function abandonConfig(): void {
  if (!SURFACES_STATE.configOn) return;
  const wasConfigured = !!CONFIGURATION_STATE._cfgEntryConfigured;
  if (configCodeNow() !== CONFIGURATION_STATE._cfgEntryCode) discardConfigChanges();
  if (!wasConfigured) setBuild(null);
  exitConfig(wasConfigured, false);
}
function applyConfigExit(act: 'go' | 'switch' | 'discard' | 'keep'): void {
  if (act === 'keep') return;
  if (act === 'switch') switchProgressToCurrentBuild(); else if (act === 'discard') discardConfigChanges();
  exitConfig();
}
function togglePlayerFlag(flag: 'repeatAll' | 'animOn' | 'substepsOn', buttonId: string): void {
  const next = !PLAYER_STATE[flag];
  setPlayer(flag, next);
  const el = $(buttonId);
  if (el) {
    el.classList.toggle('on', next);
    el.setAttribute('aria-pressed', String(next));
  }
}
function resetView() {
  try {
    if (SURFACES_STATE.configOn) {
      fitConfigureView();
      configureShowcase.resume(performance.now());
      return;
    }
    ST.camera?.clearViewOffset?.();
    applyViewComposition(ST.camera);
    if (SURFACES_STATE.builderPreview) fitStagePreview(CURSOR_STATE.previewVariant); else fitAll();
  } catch (_) {}
}
function toggleConfigureShowcase() {
  const enabled = !configureShowcase.status().enabled;
  configureShowcase.setEnabled(enabled, performance.now());
  persistConfigureShowcaseEnabled(enabled);
  syncConfigureShowcaseButton($('vcSpin'), configureShowcase);
  ST.needsRender = Math.max(Number(ST.needsRender) || 0, 2);
}
async function finishConfig() {
  if (holdForUnreadSize()) return;
  const navigation = supersedeRoute(), action = await confirmConfigSwitch();
  if (action === 'keep' || !navigation.current() || !SURFACES_STATE.configOn) return;
  const selection = configCodeNow();
  try {
    await ensureBuilderGuide();
    if (!navigation.current() || !SURFACES_STATE.configOn || selection !== configCodeNow()) return;
    applyConfigExit(action);
  } catch (error) { if (navigation.current()) showError(error instanceof Error ? error.message : error); }
}
function builderShareRoute(): { view?: string; stageSlug?: string; step?: number } {
  const view = readerSurfaces.curView();
  if (view === 'preview') {
    try {
      const route = readBuilderRoute({ hash: new URL(readerSurfaces.viewUrl('preview')).hash });
      return route.stage ? { view: 'preview', stageSlug: route.stage, step: route.step } : { view: 'builder' };
    }
    catch (_) { return { view: 'builder' }; }
  }
  return ['builder', 'guide', 'config', 'deliv'].includes(view) ? { view } : {};
}

const shortcutPressTimers = new WeakMap<HTMLElement, number>();
const runBuilderShortcut = (command: string, controlId: string): void => {
  const el = $(controlId);
  if (el instanceof HTMLButtonElement && !el.disabled && el.getClientRects().length) {
    const prior = shortcutPressTimers.get(el);
    if (prior) window.clearTimeout(prior);
    el.classList.remove('shortcut-pressed');
    el.getBoundingClientRect();
    el.classList.add('shortcut-pressed');
    shortcutPressTimers.set(el, window.setTimeout(() => {
      el.classList.remove('shortcut-pressed');
      shortcutPressTimers.delete(el);
    }, 180));
  }
  runCommand(command);
};

function wireControls() {
  if (!ST._builderCommandsReady) {
    ST._builderCommandsReady = true;
    const openView = (v: RoutedView) => () => {
      readerSurfaces.applyView(v);
      readerSurfaces.histPush(v);
    };
    ([
      ['builder.play.toggle', playToggle], ['builder.play.all-toggle', playAllToggle], ['builder.step.prev', previewPrev], ['builder.step.next', previewNext],
      ['builder.preview.exit', exitPreview], ['builder.repeat.toggle', () => togglePlayerFlag('repeatAll', 'repeatAll')],
      ['builder.animation.toggle', () => togglePlayerFlag('animOn', 'animTgl')],
      ['builder.substeps.toggle', () => {
        togglePlayerFlag('substepsOn', 'substepTgl');
        clearManualJobs();
        updateMoveHighlight();
      }],
      ['builder.view.reset', resetView], ['builder.showcase.toggle', toggleConfigureShowcase], ['builder.config.done', finishConfig],
      ['builder.config.size-set', setBuilderConfigSize], ['builder.share.open', () => shareDialog({ url: withProgress => shareLink(withProgress, builderShareRoute()) })],
      ['builder.projects.open', () => readerSurfaces.gotoProjects()], ['builder.introduction.back', () => readerSurfaces.introductionBack()],
      ['builder.guide.back', histBack], ['builder.deliverables.back', histBack], ['builder.about.open', openView('about')],
      ['builder.about.back', histBack], ['builder.primer.open', openView('primer')], ['builder.primer.back', histBack],
      ['builder.deliverables.download-package', () => readerSurfaces.downloadPackage()],
    ] as readonly [string, (detail?: unknown) => unknown][]).forEach(([name, fn]) => registerCommand(name, fn));
  }
  syncIslandCorner();
  ([
    ['playBtn', 'builder.play.toggle'], ['playAll', 'builder.play.all-toggle'], ['prev', 'builder.step.prev'], ['next', 'builder.step.next'],
    ['repeatAll', 'builder.repeat.toggle'], ['animTgl', 'builder.animation.toggle'], ['substepTgl', 'builder.substeps.toggle'],
    ['vcReset', 'builder.view.reset'], ['vcSpin', 'builder.showcase.toggle'], ['cfgQr', 'builder.share.open'], ['pvExitTop', 'builder.preview.exit'],
    ['pvReset', 'builder.view.reset'], ['pvQr', 'builder.share.open'], ['introExit', 'builder.introduction.back'], ['cfgDone', 'builder.config.done'],
    ['aboutOpen', 'builder.about.open'], ['dlPkg', 'builder.deliverables.download-package'],
  ] as const).forEach(([id, cmd]) => {
    const el = $(id);
    if (el) bindCommand(el, cmd, { keyboard: false });
  });
  installViewportResetGesture({ surface: document.querySelector('.stage'), viewport: ST.canvas, reset: () => runCommand('builder.view.reset') });
  $('pvMore')?.addEventListener('click', e => {
    e.stopPropagation();
    togglePlayMore();
  });
  document.addEventListener('click', e => {
    if (playMoreOpen() && e.target instanceof Node && $('pvIsland') && !$('pvIsland')?.contains(e.target)) setPlayMore(false);
  });
  function applyAddressRoute() {
    const route = readBuilderRoute(location);
    if (route.view === 'projects') {
      leaveForProjects();
      return;
    }
    if (route.project && route.project !== PROJECT_STATE.projKey) {
      location.reload();
      return;
    }
    const leavingConfigure = SURFACES_STATE.configOn && route.view !== 'config' && route.code === CONFIGURATION_STATE._cfgEntryCode;
    if (route.code && route.view !== 'intro' && ((cfgCode() && route.code !== cfgCode() && !leavingConfigure) || (route.view !== 'config' && !CONFIGURATION_STATE.configured && !SURFACES_STATE.configOn))) {
      location.reload();
      return;
    }
    setSurfaces('_vnav', true);
    try {
      if (route.view === 'preview') {
        if (SURFACES_STATE.builderPreview) exitGroupPreview();
        readerSurfaces.applyView('preview');
      }
      else if (route.view === 'intro' && SURFACES_STATE.introOn) introduction.goTo(Math.max(0, route.page - 1));
      else if (route.view === 'primer' && SURFACES_STATE.primerOn) readerSurfaces.redrawPrimer();
      else readerSurfaces.applyView(route.view);
    } finally { setSurfaces('_vnav', false); }
  }
  window.addEventListener('popstate', e => {
    if (location.hash) {
      applyAddressRoute();
      return;
    }
    setSurfaces('_vnav', true);
    try {
      readerSurfaces.applyView((((e.state as { v?: RoutedView } | null)?.v) || SURFACES_STATE._baseView) as RoutedView);
    } finally {
      setSurfaces('_vnav', false);
    }
  });
  window.addEventListener('hashchange', applyAddressRoute);
  window.addEventListener('resize', () => {
    ST._resizeDirty = true;
    if (SURFACES_STATE.configOn) {
      repositionThumbs();
      frameCfg();
    }
    invalidate(2);
  }, { passive: true });
  document.addEventListener('keydown', e => {
    if (handleModeKey(e) || ST._dlgOpen || ['input', 'textarea', 'select'].includes((e.target instanceof Element ? e.target.tagName : '').toLowerCase())) return;
    if (e.key === 'Escape') {
      if (SURFACES_STATE.builderPreview || SURFACES_STATE.configOn || SURFACES_STATE.delivOn || SURFACES_STATE.aboutOn || SURFACES_STATE.primerOn || SURFACES_STATE.guideOn) runBuilderShortcut('builder.preview.exit', 'pvExitTop');
      else if (SURFACES_STATE.introOn) runCommand('builder.introduction.back');
      else if (SURFACES_STATE.builderOn) runCommand('builder.projects.open');
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      runBuilderShortcut('builder.step.prev', 'prev');
    }
    else if (e.key === 'ArrowRight') {
      e.preventDefault();
      runBuilderShortcut('builder.step.next', 'next');
    }
    else if (e.key === ' ') {
      e.preventDefault();
      runBuilderShortcut('builder.play.toggle', 'playBtn');
    }
    else if (e.key.toLowerCase() === 'a') { runBuilderShortcut('builder.play.all-toggle', 'playAll'); }
    else if (e.key.toLowerCase() === 'r') runBuilderShortcut('builder.repeat.toggle', 'repeatAll');
    else if (e.key.toLowerCase() === 'm') runBuilderShortcut('builder.animation.toggle', 'animTgl');
    else if (e.key.toLowerCase() === 's') runBuilderShortcut('builder.substeps.toggle', 'substepTgl');
  });
}

async function applyInitialRoute() {
  try {
    const translated = legacyAddressToHash(location);
    if (translated) history.replaceState(history.state, '', translated);
  } catch (_) {}
  const sp = new URLSearchParams(location.search);
  const route = readBuilderRoute(location);
  const code = route.code;
  const navigation = allLeases(projectLease(), routeLease());
  setSurfaces('_baseView', 'builder');
  if (route.view === 'config') {
    setConfiguration('configured', !!code);
    return (MATRIX_STATE.MAT ? Promise.resolve(MATRIX_STATE.MAT) : loadMatrix()).then(() => {
      if (!navigation.current()) return;
      finishBootDownload();
      if (MATRIX_STATE.MAT && !configurableMatrix(MATRIX_STATE.MAT)) {
        setConfiguration('configured', true);
        setConfiguration('treeCfg', {});
        applyMatrixBuild();
        enterBuilder();
        finishInitialRoute('builder');
        return;
      }
      enterConfig();
      finishInitialRoute('config');
    });
  }
  if (code && route.view !== 'intro') {
    setConfiguration('configured', true);
    return (MATRIX_STATE.MAT ? Promise.resolve(MATRIX_STATE.MAT) : loadMatrix()).then(() => {
      finishBootDownload();
      applyMatrixBuild();
      if (!navigation.current()) return;
      const view = initialRouteView(sp, 'builder', route);
      if (view === 'builder') enterBuilder();
      finishInitialRoute(view);
    });
  }
  setConfiguration('configured', false);
  const view = initialRouteView(sp, 'builder', route);
  if (view === 'intro') {
    await introduction.load();
    if (!navigation.current()) return;
  }
  else if (view !== 'about' && (MATRIX_STATE.MAT || PROJECT_STATE.DS?.matrix)) {
    try { await (MATRIX_STATE.MAT ? Promise.resolve(MATRIX_STATE.MAT) : loadMatrix()); } catch (_) {}
    if (!navigation.current()) return;
    finishBootDownload();
    if (MATRIX_STATE.MAT && !configurableMatrix(MATRIX_STATE.MAT)) {
      setConfiguration('configured', true);
      setConfiguration('treeCfg', {});
      applyMatrixBuild();
    }
  }
  finishBootDownload();
  if (view === 'builder') enterBuilder();
  finishInitialRoute(view);
  return Promise.resolve();
}

wireControls();
const bootLease = projectLease();
if (PROJECT_STATE.DS && !PROJECT_STATE.DS.empty) {
  const bootDs = PROJECT_STATE.DS;
  bootTracking = true;
  setActiveDownloadTracker(bootTracker);
  stopBootFollow = followDownloads(bootTracker, snap => {
    if (snap.started) updateLoadingOverlayProgress({ text: formatByteProgress(snap.loaded, snap.total, 'Downloading 3D assets') || 'Loading the Builder\u2026', fraction: snap.fraction });
  });
  void fetchProjectPayload(bootDs.base).then(payload => {
    if (payload && bootLease.current() && bootTracking) bootTracker.seed(payload.assets, expectedBootAssetKeys(bootDs, readBuilderRoute(location).view, !!staticBundleId(), String(PROJECT_STATE.dsKey || '')));
  });
}
loadDataset(loader, {
  loadEmptySequence: () => {
    const blank = canonicalSequence(defaultSEQ());
    setSequence('SEQ', blank);
    blank.subassembly = 'Blank manual';
    hydrateTimelineRuntime(blank, { mode: 'reader' });
    setCursor('cur', 0);
  },
  loadProjectData: async () => {
    await loadBuilderProject();
    const project = String(PROJECT_STATE.projKey || PROJECT_STATE.DS?.project || PROJECT_STATE.dsKey || '');
    const base = PROJECT_STATE.DS?.base || '';
    await Promise.all([
      loadProjectIntroduction(isPhaseSurfaceAvailable('builder.introduction', project), base),
      loadProjectPrimer(base, async () => {
        if (!MATRIX_STATE.MAT && PROJECT_STATE.DS?.matrix) {
          try {
            await loadMatrix();
          } catch (_) {}
        }
        return MATRIX_STATE.MAT;
      }),
    ]);
  },
  loadSequence: loadBuilderAssembly, layout, fitAll, requireMaterialReferences: true,
}).then(async () => {
  if (SEQUENCE_STATE.SEQ && (readBuilderRoute(location).view !== 'config' || (MATRIX_STATE.MAT && !configurableMatrix(MATRIX_STATE.MAT)))) go(Math.min(CURSOR_STATE.cur, must(SEQUENCE_STATE.SEQ, 'Builder sequence').steps.length - 1));
  await applyInitialRoute();
  markBootComplete();
  requestBuilderFrame();
  finishBootDownload();
  if (!bootLease.current()) return;
  if (staticBundleId() || (PROJECT_STATE.DS && !PROJECT_STATE.DS.empty && !BUILDER_DOCS_STATE._builderProjectStaticFallback && !SEQUENCE_STATE._sequenceStaticFallback))
    setSequence('_builderFreshnessGuard', installBuilderFreshnessGuard({ dataset: PROJECT_STATE.DS?.seq || '', baseline: () => SEQUENCE_STATE.BUILDER_SOURCE_REVISIONS }));
  await readerSurfaces.thumbsSettled();
  await hideLoading();
}).catch((error: unknown) => {
  finishBootDownload(true);
  hideLoadingNow();
  const e = error as Error, h = $('hudT');
  if (h) h.textContent = 'LOAD ERROR: ' + String(e);
  document.querySelector('.hud')?.classList.add('err');
  console.error(e);
  showError(e.message || e);
});
