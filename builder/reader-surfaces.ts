import '../core/data-transport.js';
import './project-landing.js';
import './configure-tile.js';
import { wireActionTile as wireTile } from '../core/primitives.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { at } from '../core/checked.js';
import { aggregateBom, allFileParts, generatedPackageFiles } from '../core/bom.js';
import '../core/part-names.js';
import '../core/doc-check.js';
import { buildSpecFromMatrix } from '../core/build-resolve.js';
import type { BuildSpec } from '../core/build-resolve.js';
import { buildLabelShort, currentBuildId } from '../core/config-resolve.js';
import '../core/config-summary.js';
import '../core/builder-copy.js';
import '../core/chrome.js';
import { setCrumbs as renderCrumbs, setJourney } from '../core/primitives.js';
import { hasQuestionnaire } from '../core/questionnaire.js';
import '../core/guide-router.js';
import { activeBuild, consumerPreviewVariant, stepAffectsVariant } from '../core/sequence.js';
import { displayedIndexOf, displayedStepIndexes } from '../core/step-chain.js';
import { groupName, resumeFrom } from '../core/store.js';
import { formatBuilderHash, readBuilderRoute, uniqueStageSlugs, type BuilderRoute } from '../core/builder-route.js';
import { BUILDER_DEPLOY, DS_LABELS } from '../core/constants.js';
import '../core/datasets.js';
import { deliverablesEnabled as deployDeliverablesEnabled, guidedSetupEnabled as deployGuidedSetupEnabled } from '../core/deploy-flags.js';
import { isPhaseSurfaceWithheldForBuild, phaseNarration, phaseSurfaceAvailability, projectJourney } from '../core/phase-surfaces.js';
import { currentStageReleaseView } from '../core/stage-release.js';
import '../core/introduction.js';
import '../core/project-thumbnail-sidecar.js';
import { configurableMatrix } from '../core/build-lanes.js';
import '../core/config-ui.js';
import '../core/status-chrome.js';
import '../core/boot.js';
import { cfgCode, esc, prettyBuildId } from '../core/util.js';
import '../core/dimensions.js';
import './overview-summary.js';
import './about-surface.js';
import { stepDownloadOffered } from '../core/step-assembly/client.js';
import { leaveForProjects, projectsHomeAddress } from '../core/projects-home.js';
import type { BomItem } from '../core/bom.js';
import type { FormAnswer, FormQuestion } from '../core/form.js';
import type { TimelineStep } from '../core/stage-timeline.js';
import { createStagesScreen } from './reader-stages.js';
import { createGuideScreen } from './reader-guide.js';
import { createIntroductionScreen } from './reader-introduction.js';
import { createDeliverablesScreen } from './reader-deliverables.js';
import { createAboutScreen } from './reader-about.js';
import { createPrimerScreen } from './reader-primer.js';
import type { ReaderContext } from './reader-context.js';

export type RoutedView = 'builder' | 'guide' | 'intro' | 'config' | 'deliv' | 'about' | 'primer' | 'preview';
export type ModeKeyResult = true | 'handled';
export type ReaderSurfaceId = 'builder' | 'guide' | 'intro' | 'config' | 'deliverables' | 'about' | 'primer' | 'builder-preview';

export interface ReaderSurfaces {
  activePreviewVariant: () => number;
  applyMatrixBuild: () => unknown;
  applyView: (view: RoutedView) => void;
  buildBomTable: () => void;
  renderBuildChoiceStrip: (hostId?: string) => void;
  buildBuildTiles: () => void;
  buildFilesSection: () => void;
  buildPreflight: () => void;
  nextStageTile: () => {tile: HTMLElement; name: string; number: number} | null;
  stageMembersBefore: (group: string) => number[];
  buildMembers: () => number[];
  currentStageNumber: () => number;
  curDepth: () => number;
  curView: () => RoutedView;
  syncPreviewRoute: () => void;
  downloadPackage: () => Promise<void>;
  enterBuilder: () => void;
  enterDeliverables: () => void;
  enterAbout: () => void;
  enterPrimer: () => void;
  enterGuide: () => void;
  enterIntroduction: () => void;
  exitIntroduction: () => void;
  introductionAvailable: () => boolean;
  primerAvailable: () => boolean;
  redrawPrimer: () => void;
  introductionBack: () => void;
  introductionRouteChanged: () => void;
  thumbsSettled: () => Promise<void>;
  enterRoutePreview: () => boolean;
  exitBuilder: () => void;
  exitDeliverables: () => void;
  exitAbout: () => void;
  exitPrimer: () => void;
  exitGuide: () => void;
  finishInitialRoute: (view: string) => void;
  hasProjectConfig: () => boolean;
  hasResolvedBuild: () => boolean;
  histBack: () => boolean;
  histPush: (view: RoutedView, options?: HistoryOptions) => void;
  histReplace: (view: RoutedView, depth?: number, options?: HistoryOptions) => void;
  initialRouteView: (search: URLSearchParams, fallback: RoutedView, requestedRoute?:BuilderRoute) => RoutedView;
  loadDeliverables: (options?: LoadDeliverablesOptions) => Promise<unknown>;
  previewRouteAvailable: () => boolean;
  preflightCopyId: (buildId: string, section: PreflightSection) => string;
  projectLabel: () => string;
  routeView: (view: string | null) => RoutedView | '';
  setCrumbs: (hostId: string, segments: CrumbSegment[]) => void;
  viewUrl: (view: RoutedView, options?: HistoryOptions) => string;
  wireTile: (element: HTMLElement, onActivate: () => void, locked?: boolean) => HTMLElement;
  gotoProjects: () => void;
}

export interface CrumbSegment {
  label: string;
  onClick?: (() => void) | undefined;
  to?: 'projects' | 'builder';
}

export interface HistoryOptions {
  stage?: string | number;
  step?: number;
}
export interface IntroductionStart { page?: number; code?: string }

export interface ReaderSurfaceLabels {
  configureStart: string;
  deliverablesOpen: string;
  play: string;
  resume: string;
  replay: string;
  done: string;
  jumpTitle: string;
  jumpMessage: (group: string) => string;
  jumpConfirm: string;
}

export interface ReaderSurfaceOptions {
  prepareView?: (view:RoutedView,resume:()=>void)=>boolean;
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
  onBuilderEscape?: (api: ReaderSurfaces) => void;
  onIntroductionEscape?: () => void;
  enterIntroductionScene?: (start?: IntroductionStart) => {errors: string[]};
  introductionState?: () => {page: number; code: string};
  exitIntroductionScene?: () => void;
  introductionConfiguration?: () => Record<string, string>;
  onGuideEscape?: (api: ReaderSurfaces) => void;
  onDeliverablesEscape?: (api: ReaderSurfaces) => void;
  onAboutEscape?: (api: ReaderSurfaces) => void;
  onPrimerEscape?: (api: ReaderSurfaces) => void;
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

export interface FailureLike {
  kind: string;
  url: string;
  status: string | number;
  message: string;
  name?: string;
  category?: string;
}

export interface ErrorWithStatus extends Error {
  status?: number;
}

export interface FailureDetailsOptions {
  title: string;
  message: string;
  failure: FailureLike;
  retryKind?: string;
  fileIndex?: number | null;
}

export interface StageRun {
  id: string;
  g: string;
  start: number;
  end: number;
  steps: number[];
  members: number[];
}

export interface LoadDeliverablesOptions {
  force?: boolean;
  kind?: 'bom' | 'preflight';
}

export interface PreflightSection {
  id?: string;
  title?: string;
  items?: unknown[];
}
export interface PreflightDocument { preflight:PreflightSection[];bom_mode?:string }

export interface GuideAnswerState {
  answer?: string | string[];
  answers?: string[];
  values?: Record<string, string>;
}

export type GuideAnswerOption = FormAnswer;
export type GuideQuestion = FormQuestion;

export interface BuilderBomItem extends BomItem {
  name: string;
  unit?: string;
}

export type BomCategory = [string, BuilderBomItem[]];

export interface DeliveryFileRow {
  url: string;
  name?: string;
  category?: string;
}

export interface ZipFolder {
  file(name: string, data: string | ArrayBuffer): void;
}

interface ZipArchive extends ZipFolder {
  folder(name: string): ZipFolder;
  generateAsync(options: {type: 'blob'}): Promise<Blob>;
}

export interface ZipConstructor {
  new (): ZipArchive;
}

function hasPreflightEntries(value: unknown): value is {preflight: unknown[]} {
  return Boolean(value && typeof value === 'object' && 'preflight' in value && Array.isArray(value.preflight));
}

export function createReaderSurfaces(options: ReaderSurfaceOptions): ReaderSurfaces {
  const $ = options.$;
  const enterSurface = options.enterSurface;
  const exitSurface = options.exitSurface;
  const loadMatrix = options.loadMatrix || (()=>Promise.resolve(null));
  const setBuild = options.setBuild || (()=>{});
  const enterConfig = options.enterConfig || (()=>{});
  const exitConfig = options.exitConfig || (()=>{});
  const exitGroupPreview = options.exitGroupPreview || (()=>{});
  const playGroup = options.playGroup || (()=>{});
  const getThumbs: (onReady: () => void) => Record<string, string> = options.getThumbs || (()=>({}));
  const getStageThumb: (g: string) => string = options.getStageThumb || (()=>'');
  const captureBuildThumb: () => string = options.captureBuildThumb || (()=>'');
  const setDocTitle = options.setDocTitle || (()=>{});
  const syncBuildUrl = options.syncBuildUrl || syncBuildUrlDefault;
  const ensureGuidePanel = options.ensureGuidePanel || (()=>{});
  const showError = options.showError || ((msg: unknown)=>console.error(msg));
  const buildName = options.buildName || (()=>buildLabelShort() || prettyBuildId(currentBuildId()) || DS_LABELS[PROJECT_STATE.dsKey||''] || '');
  const projectLabel = options.projectLabel || (()=>DS_LABELS[PROJECT_STATE.dsKey||''] || 'Build');
  const historyEnabled = options.historyEnabled !== false;
  const leaveProjects = options.leaveForProjects || (()=>leaveForProjects());
  const onFilesSection = options.onFilesSection || (()=>{});
  const onBuilderEscape = options.onBuilderEscape || (()=>{});
  const onGuideEscape = options.onGuideEscape || (()=>histBack());
  const onDeliverablesEscape = options.onDeliverablesEscape || (()=>histBack());
  const onAboutEscape = options.onAboutEscape || (()=>histBack());
  const onPrimerEscape = options.onPrimerEscape || (()=>histBack());
  const packageWithheld = options.packageWithheld || (()=>isPhaseSurfaceWithheldForBuild('builder.download', String(PROJECT_STATE.projKey||''), CONFIGURATION_STATE.treeCfg));
  const offeredFileParts=()=>packageWithheld() ? [] : allFileParts();
  const offeredWholeBuild=()=>!packageWithheld()&&stepDownloadOffered();
  const guidedSetup = options.guidedSetupEnabled || deployGuidedSetupEnabled;
  const deliverables = options.deliverablesEnabled || (()=>!BUILDER_DEPLOY || deployDeliverablesEnabled());
  const pathWithheld = options.pathWithheld || (()=>isPhaseSurfaceWithheldForBuild('builder.stage-preview', String(PROJECT_STATE.projKey||''), CONFIGURATION_STATE.treeCfg));
  const labels = Object.assign({
    configureStart:'Configure',
    deliverablesOpen:'Open',
    play:'Play',
    resume:'Resume',
    replay:'Replay',
    done:'Done',
    jumpTitle:'Jump ahead?',
    jumpMessage:(g: string)=>'Earlier stages are not finished yet. Open "'+g+'" anyway?',
    jumpConfirm:'Open anyway',
  }, options.labels||{}) satisfies ReaderSurfaceLabels;

  function syncBuildUrlDefault(): void {
    try{
      const code=cfgCode();
      if(!code) return;
      const u=new URL(location.href);
      if(/(^|\/)builder\.html$/i.test(u.pathname)) u.searchParams.delete('builder');
      else u.searchParams.set('builder','1');
      ['project','c','build','view','stage','p'].forEach(k=>u.searchParams.delete(k));
      const current=readBuilderRoute(location);
      u.hash=formatBuilderHash({project:PROJECT_STATE.projKey||current.project, code, view:current.view==='projects'?'builder':current.view, stage:current.stage, step:current.step});
      history.replaceState(history.state,'',u.toString());
    }catch(_){}
  }

  function crumbHref(to: CrumbSegment['to']): string | undefined {
    try{ return to==='projects' ? projectsHomeAddress()||undefined : to==='builder' ? viewUrl('builder') : undefined; }catch(_){ return undefined; }
  }
  function setCrumbs(hostId: string, segs: CrumbSegment[]): void {
    renderCrumbs(hostId, segs.map(s=>({...s, href:crumbHref(s.to)})));
  }

  function hasResolvedBuild(): boolean {
    return !!(MODEL_STATE.BUILD&&((MODEL_STATE.BUILD.vars&&typeof MODEL_STATE.BUILD.vars.size==='number'&&MODEL_STATE.BUILD.vars.size)
      || (MODEL_STATE.BUILD.variants&&typeof MODEL_STATE.BUILD.variants.size==='number'&&MODEL_STATE.BUILD.variants.size)
      || (MODEL_STATE.BUILD.keep&&typeof MODEL_STATE.BUILD.keep.size==='number'&&MODEL_STATE.BUILD.keep.size)));
  }

  function hasProjectConfig(): boolean {
    if(!(PROJECT_STATE.DS&&PROJECT_STATE.DS.matrix)) return false;
    return MATRIX_STATE.MAT ? configurableMatrix(MATRIX_STATE.MAT) : true;
  }

  function currentProjectSurfaceIds(): Set<string> {
    let hasDownload=false, hasPrepare=false;
    if(deliverables()){
      try{ hasDownload=aggregateBom().some(([,items])=>items&&items.length) || offeredFileParts().length>0 || offeredWholeBuild() || (!packageWithheld()&&generatedPackageFiles().length>0); }catch(_){}
      try{ const docs=BUILDER_DOCS_STATE._deliv&&BUILDER_DOCS_STATE._deliv.preflight; hasPrepare=!!(docs&&Object.values(docs).some(entry=>hasPreflightEntries(entry)&&entry.preflight.length)); }catch(_){}
    }
    const ids=new Set<string>([...phaseSurfaceAvailability({
      introduction:introductionListed(),
      guide:!!(guidedSetup()&&hasProjectConfig()&&MATRIX_STATE.MAT&&hasQuestionnaire()&&!introductionGuides()),
      configure:hasProjectConfig(),
      download:hasDownload,
      prepare:hasPrepare,
      stages:!!(SEQUENCE_STATE.SEQ&&Array.isArray(SEQUENCE_STATE.SEQ.steps)&&SEQUENCE_STATE.SEQ.steps.length),
      verify:false
    })].filter((id): id is string=>typeof id==='string'));
    setSurfaces('_phaseSurfaceIds', [...ids]);
    return ids;
  }

  function setProjectJourney(active: string): void {
    const sequence=SEQUENCE_STATE.SEQ;
    const runs=stageRuns().map(run=>({...run,n:run.steps.length,phase:(sequence&&sequence.steps[run.start]?.phase)||''}));
    setJourney(active, projectJourney({surfaceIds:[...currentProjectSurfaceIds()],runs}));
  }

  function phaseIntro(phase: string, fallback: string): string {
    return phaseNarration(phase).intro || fallback;
  }

  function escText(value: unknown): string {
    return esc(String(value == null ? '' : value));
  }

  function applyMatrixBuild(): ReturnType<typeof buildSpecFromMatrix> {
    const spec=buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg);
    if(spec) setBuild(spec);
    return spec;
  }

  function activePreviewVariant(): number {
    return consumerPreviewVariant();
  }

  let stageRunsMemo: {sequence:unknown;registry:unknown;build:unknown;seqRev:number;vi:number;hidden:Set<string>;runs:StageRun[]} | null=null;

  function stageRuns(): StageRun[] {
    const runs: StageRun[]=[];
    const sequence=SEQUENCE_STATE.SEQ;
    if(!sequence||!Array.isArray(sequence.steps)) return runs;
    const vi=activePreviewVariant(), registry=MODEL_STATE.registry, build=activeBuild(), seqRev=SEQUENCE_STATE.seqRev||0;
    const memo=stageRunsMemo;
    const hidden=currentStageReleaseView(String(PROJECT_STATE.projKey||'')).hidden;
    if(memo&&memo.sequence===sequence&&memo.registry===registry&&memo.build===build&&memo.seqRev===seqRev&&memo.vi===vi&&memo.hidden===hidden) return memo.runs;
    let prevG: string | null=null;
    sequence.steps.forEach((s: TimelineStep,i: number)=>{
      const g=groupName(s);
      if(g===prevG) return;
      prevG=g;
      const members: number[]=[];
      for(let j=i;j<sequence.steps.length && groupName(sequence.steps[j])===g;j++){
        if(stepAffectsVariant(at(sequence.steps,j),vi)) members.push(j);
      }
      const steps=displayedStepIndexes(sequence.steps,members);
      if(steps.length&&!hidden.has(String(s.stageId||''))) runs.push({id:String(s.stageId||g),g,start:at(steps,0),end:at(members,members.length-1),steps,members});
    });
    stageRunsMemo={sequence,registry,build,seqRev,vi,hidden,runs};
    return runs;
  }

  function stageSlugOf(run: StageRun): string {
    const slugs=uniqueStageSlugs(stageRuns().map(r=>r.g));
    return slugs.get(run.g)||'';
  }

  function runForRouteStage(token: string): StageRun | null {
    const runs=stageRuns(); if(!token) return null;
    const slugs=uniqueStageSlugs(runs.map(r=>r.g));
    const bySlug=runs.find(run=>slugs.get(run.g)===token);
    if(bySlug) return bySlug;
    const stable=runs.find(run=>run.id===token);
    if(stable) return stable;
    const n=Math.floor(Number(token));
    return Number.isFinite(n)&&n>0 ? runs[n-1]||null : null;
  }

  function routeStageRun(): StageRun | null {
    try{ return runForRouteStage(String(readBuilderRoute(location).stage||'').trim()); }catch(_){ return null; }
  }

  function enterRoutePreview(): boolean {
    if(pathWithheld()) return false;
    const run=routeStageRun();
    if(!run) return false;
    const route=readBuilderRoute(location);
    const from=route.step>0&&route.step<=run.steps.length ? at(run.steps,route.step-1) : (resumeFrom(run.g, run.start, run.end, run.steps) ?? run.start);
    playGroup(run.g, run.start, run.end, from, run.steps);
    return true;
  }

  function syncPreviewRoute(): void {
    if(!historyEnabled||!SURFACES_STATE.builderPreview) return;
    try{
      const runs=stageRuns(), run=runs.find(r=>r.g===PLAYER_STATE.builderPlayGroup);
      if(!run) return;
      const current=history.state as {v?:unknown}|null;
      const state=current&&current.v==='preview' ? current
        : readBuilderRoute(location).view==='preview' ? {v:'preview',d:curDepth()} : null;
      if(!state) return;
      const target=viewUrl('preview',{stage:run.id});
      if(location.href!==target) history.replaceState(state,'',target);
    }catch(_){}
  }

  function previewRouteAvailable(): boolean {
    return !!routeStageRun();
  }

  function curView(): RoutedView {
    const b=document.body.classList;
    return b.contains('preview')?'preview':b.contains('config')?'config':b.contains('guide')?'guide':b.contains('intro')?'intro':b.contains('deliv')?'deliv':b.contains('about')?'about':b.contains('primer')?'primer':'builder';
  }

  function curDepth(): number {
    const entry=history.state as {d?:unknown}|null;
    return (entry&&typeof entry.d==='number')?entry.d:0;
  }

  const ROUTED_VIEWS: ReadonlySet<string>=new Set<RoutedView>(['builder','guide','intro','config','deliv','about','primer','preview']);

  function routeView(view: string | null): RoutedView | '' {
    return view&&ROUTED_VIEWS.has(view)?view as RoutedView:'';
  }

  function viewUrl(view: RoutedView, opts: HistoryOptions = {}): string {
    const u=new URL(location.href), v=routeView(view)||'builder';
    ['project','c','build','view','stage','p'].forEach(k=>u.searchParams.delete(k));
    const current=readBuilderRoute(location);
    let stageSlug='', step=0;
    if(v==='preview'){
      const token=opts.stage!=null ? String(opts.stage).trim() : String(current.stage||'').trim();
      const run=runForRouteStage(token);
      stageSlug=run?stageSlugOf(run):token;
      if(opts.step!=null) step=Math.max(0,Math.floor(Number(opts.step)||0));
      else if(run&&SURFACES_STATE.builderPreview&&PLAYER_STATE.builderPlayGroup===run.g){
        const steps=Array.isArray(PLAYER_STATE.builderPlaySteps)&&PLAYER_STATE.builderPlaySteps.length?PLAYER_STATE.builderPlaySteps:run.steps;
        const shown=SEQUENCE_STATE.SEQ?displayedIndexOf(SEQUENCE_STATE.SEQ.steps,CURSOR_STATE.cur,index=>steps.includes(index)):CURSOR_STATE.cur;
        step=Math.max(0, steps.indexOf(shown)+1);
      }
      else if(run&&current.stage&&runForRouteStage(current.stage)===run) step=current.step;
    }
    let code=(CONFIGURATION_STATE.configured||v==='config') ? (cfgCode()||current.code) : '';
    let page=0;
    if(v==='intro'){
      const st=options.introductionState?options.introductionState():null;
      page=st?st.page+1:0; code=st?st.code:'';
    }
    const route: Partial<BuilderRoute>={project:PROJECT_STATE.projKey||current.project, code, view:v, stage:stageSlug, step, page};
    u.hash=formatBuilderHash(route);
    return u.toString();
  }

  function histReplace(view: RoutedView, depth=curDepth(), opts: HistoryOptions = {}): void {
    if(!historyEnabled) return;
    try{ history.replaceState({v:view,d:depth},'',viewUrl(view, opts)); }catch(_){}
  }

  function histPush(view: RoutedView, opts: HistoryOptions = {}): void {
    if(!historyEnabled) return;
    try{
      if(history.state&&(history.state as {v?:unknown}).v===view){ histReplace(view, curDepth(), opts); return; }
      history.pushState({v:view,d:curDepth()+1},'',viewUrl(view, opts));
    }catch(_){}
  }

  function histBack(): boolean {
    if(!historyEnabled){ applyView('builder'); return true; }
    if(curDepth()<=0){
      applyView('builder');
      histReplace('builder', 0);
      return true;
    }
    try{ history.back(); return true; }catch(_){ return false; }
  }

  function gotoProjects(): void {
    leaveProjects();
  }

  function applyView(requested: RoutedView): void {
    const view: RoutedView=requested==='guide'&&!guidedSetup() ? 'builder' : requested==='intro'&&!introductionAvailable() ? 'builder' : requested==='primer'&&!primerAvailable() ? 'builder' : requested;
    const target: RoutedView=view==='deliv'&&!deliverables() ? 'builder' : view;
    if(options.prepareView?.(target,()=>applyView(target))) return;
    if(curView()===target) return;
    if(SURFACES_STATE.configOn) exitConfig();
    else if(SURFACES_STATE.guideOn) exitGuide();
    else if(SURFACES_STATE.introOn) exitIntroduction();
    else if(SURFACES_STATE.delivOn) exitDeliverables();
    else if(SURFACES_STATE.aboutOn) exitAbout();
    else if(SURFACES_STATE.primerOn) exitPrimer();
    else if(SURFACES_STATE.builderPreview) exitGroupPreview();
    if(target==='builder'){ if(!SURFACES_STATE.builderOn) enterBuilder(); }
    else if(target==='guide'){ if(!SURFACES_STATE.guideOn) enterGuide(); }
    else if(target==='intro'){ if(!SURFACES_STATE.introOn) enterIntroduction(); }
    else if(target==='config'){ if(!SURFACES_STATE.configOn) enterConfig(); }
    else if(target==='deliv'){ if(!SURFACES_STATE.delivOn) enterDeliverables(); }
    else if(target==='about'){ if(!SURFACES_STATE.aboutOn) enterAbout(); }
    else if(target==='primer'){ if(!SURFACES_STATE.primerOn) enterPrimer(); }
    else if(target==='preview'){ if(!enterRoutePreview()) enterBuilder(); }
  }

  function initialRouteView(sp: URLSearchParams, fallback: RoutedView, requestedRoute?:BuilderRoute): RoutedView {
    const route=requestedRoute||readBuilderRoute({hash:(typeof location!=='undefined'&&location.hash)||'', search:'?'+sp.toString()});
    const view=routeView(route.view);
    if(view==='intro') return introductionAvailable()?'intro':'builder';
    if(view==='guide'&&!guidedSetup()) return 'builder';
    if(view==='primer'&&!primerAvailable()) return 'builder';
    if(view==='deliv'&&!deliverables()) return 'builder';
    if(view==='deliv'&&!CONFIGURATION_STATE.configured) return 'builder';
    if(view==='preview'&&!CONFIGURATION_STATE.configured) return 'builder';
    if(view==='preview'&&pathWithheld()) return 'builder';
    if(view==='preview'&&!previewRouteAvailable()) return 'builder';
    return view||fallback;
  }

  function finishInitialRoute(view: string): void {
    const target=routeView(view)||curView();
    applyView(target);
    setSurfaces('_baseView', target);
    histReplace(target, 0);
  }
  const R = { options, $, enterSurface, exitSurface, loadMatrix, enterConfig, playGroup, getThumbs, getStageThumb, captureBuildThumb, setDocTitle,
    syncBuildUrl, ensureGuidePanel, showError, buildName, projectLabel, historyEnabled, onFilesSection,
    onBuilderEscape, onGuideEscape, onDeliverablesEscape, onAboutEscape, onPrimerEscape, packageWithheld, offeredFileParts, offeredWholeBuild,
    guidedSetup, deliverables, pathWithheld, labels, setCrumbs, hasResolvedBuild, hasProjectConfig, currentProjectSurfaceIds, setProjectJourney,
    phaseIntro, escText, stageRuns, histReplace, histPush, gotoProjects, applyView } as ReaderContext;
  const links = [createStagesScreen(R), createGuideScreen(R), createIntroductionScreen(R), createDeliverablesScreen(R), createAboutScreen(R), createPrimerScreen(R)];
  const { thumbsSettled, enterBuilder, exitBuilder, loadDeliverables, buildBomTable, buildFilesSection, downloadPackage, preflightCopyId,
    buildPreflight, enterDeliverables, exitDeliverables, enterAbout, exitAbout, enterPrimer, exitPrimer, primerAvailable, redrawPrimer, enterGuide, exitGuide, introductionAvailable, introductionGuides,
    introductionListed, enterIntroduction, exitIntroduction, introductionBack, introductionRouteChanged, stageMembersBefore, buildMembers,
    currentStageNumber, nextStageTile, buildBuildTiles, renderBuildChoiceStrip } = R;

  const api: ReaderSurfaces = {
    thumbsSettled,
    activePreviewVariant,
    applyMatrixBuild,
    applyView,
    buildBomTable,
    renderBuildChoiceStrip,
    buildBuildTiles,
    buildFilesSection,
    buildPreflight,
    nextStageTile,
    stageMembersBefore,
    buildMembers,
    currentStageNumber,
    curDepth,
    curView,
    syncPreviewRoute,
    downloadPackage,
    enterBuilder,
    enterDeliverables,
    enterAbout,
    enterPrimer,
    enterGuide,
    enterIntroduction,
    exitIntroduction,
    introductionAvailable,
    primerAvailable,
    redrawPrimer,
    introductionBack,
    introductionRouteChanged,
    enterRoutePreview,
    exitBuilder,
    exitDeliverables,
    exitAbout,
    exitPrimer,
    exitGuide,
    finishInitialRoute,
    hasProjectConfig,
    hasResolvedBuild,
    histBack,
    histPush,
    histReplace,
    initialRouteView,
    loadDeliverables,
    previewRouteAvailable,
    preflightCopyId,
    projectLabel,
    routeView,
    setCrumbs,
    viewUrl,
    wireTile,
    gotoProjects,
  };
  R.api = api;
  links.forEach(link => link());
  return api;
}
