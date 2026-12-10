import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { readBuilderRoute } from '../core/builder-route.js';
import { setPageIntro, type PhaseName } from '../core/primitives.js';
import { resumeFrom } from '../core/store.js';
import type { PrimerLink } from '../core/primer.js';
import { renderPrimer } from './primer-surface.js';
import type { ModeKeyResult } from './reader-surfaces.js';
import type { ReaderContext } from './reader-context.js';

const PRIMER_PHASE: PhaseName = 'Plan';

export function createPrimerScreen(R: ReaderContext): () => void {
  let $: ReaderContext['$'], enterSurface: ReaderContext['enterSurface'], exitSurface: ReaderContext['exitSurface'],
    setDocTitle: ReaderContext['setDocTitle'], projectLabel: ReaderContext['projectLabel'], onPrimerEscape: ReaderContext['onPrimerEscape'],
    api: ReaderContext['api'], setCrumbs: ReaderContext['setCrumbs'], enterBuilder: ReaderContext['enterBuilder'], exitBuilder: ReaderContext['exitBuilder'],
    histPush: ReaderContext['histPush'], histReplace: ReaderContext['histReplace'], gotoProjects: ReaderContext['gotoProjects'], applyView: ReaderContext['applyView'],
    renderBuildChoiceStrip: ReaderContext['renderBuildChoiceStrip'], setProjectJourney: ReaderContext['setProjectJourney'],
    deliverables: ReaderContext['deliverables'], pathWithheld: ReaderContext['pathWithheld'], stageRuns: ReaderContext['stageRuns'],
    playGroup: ReaderContext['playGroup'], hasProjectConfig: ReaderContext['hasProjectConfig'];

  const opened=new Set<string>();
  let wired=false;

  function primerAvailable(): boolean {
    return !!(BUILDER_DOCS_STATE.PRIMER&&$('primerPanel'));
  }

  function primerModeKey(e: KeyboardEvent): ModeKeyResult {
    if(e.key==='Escape'){ onPrimerEscape(api); return true; }
    return 'handled';
  }

  function forBuild(): boolean {
    return !!CONFIGURATION_STATE.configured;
  }

  function stageRun(stage: string) {
    if(!forBuild()||pathWithheld()) return null;
    return stageRuns().find(run=>run.id===stage)||null;
  }
  function linkShown(link: PrimerLink): boolean {
    if(link.href) return true;
    if(link.to==='deliv') return deliverables()&&forBuild();
    if(link.to==='stage') return !!stageRun(link.stage||'');
    return link.to==='config'&&hasProjectConfig();
  }
  function follow(to: string, stage: string): void {
    if(to==='config'){ applyView('config'); histPush('config'); }
    else if(to==='deliv'){ applyView('deliv'); histPush('deliv'); }
    else if(to==='stage'){
      const run=stageRun(stage);
      if(!run) return;
      applyView('builder');
      playGroup(run.g, run.start, run.end, resumeFrom(run.g, run.start, run.end, run.steps) ?? run.start, run.steps);
      histPush('preview', {stage:run.id});
    }
  }

  function wire(): void {
    if(wired) return;
    wired=true;
    const sections=$('primerSections');
    sections?.addEventListener('toggle', e=>{
      const item=e.target instanceof HTMLDetailsElement ? e.target.dataset.item : undefined;
      if(item&&e.target instanceof HTMLDetailsElement) e.target.open ? opened.add(item) : opened.delete(item);
    }, true);
    sections?.addEventListener('click', e=>{
      const button=e.target instanceof Element ? e.target.closest<HTMLButtonElement>('button[data-to]') : null;
      if(button) follow(button.dataset.to||'', button.dataset.stage||'');
    });
    $('primerGo')?.addEventListener('click', ()=>{
      if(forBuild()){ applyView('builder'); histPush('builder'); }
      else { applyView('config'); histPush('config'); }
    });
  }

  function drawPrimer(): void {
    const primer=BUILDER_DOCS_STATE.PRIMER;
    if(!primer) return;
    const build=forBuild();
    if(build!==!!readBuilderRoute(location).code) histReplace('primer');
    renderPrimer(document, primer, {config:build ? CONFIGURATION_STATE.treeCfg : null, linkShown}, opened);
    const go=$('primerGo');
    if(go) go.textContent=build ? 'Open the stages' : 'Configure your build';
    renderBuildChoiceStrip('primerChoiceStrip');
    const strip=$('primerChoiceStrip');
    if(strip&&!build) strip.hidden=true;
  }

  function redrawPrimer(): void {
    if(SURFACES_STATE.primerOn) drawPrimer();
  }

  function enterPrimer(): void {
    const primer=BUILDER_DOCS_STATE.PRIMER;
    if(!primer||!primerAvailable()){ if(!SURFACES_STATE.builderOn) enterBuilder(); return; }
    wire();
    supersedeRoute();
    exitBuilder();
    setSurfaces('guideOn', false);
    setSurfaces('primerOn', true);
    enterSurface('primer', primerModeKey);
    setCrumbs('primerHd', [
      {label:'All projects', onClick:gotoProjects, to:'projects'},
      {label:projectLabel(), onClick:()=>{ applyView('builder'); histPush('builder'); }, to:'builder'},
      {label:primer.title}
    ]);
    setPageIntro('primerHd', primer.title, primer.lead);
    setProjectJourney(PRIMER_PHASE);
    drawPrimer();
    setDocTitle();
  }

  function exitPrimer(): void {
    if(!SURFACES_STATE.primerOn) return;
    exitSurface('primer');
    enterBuilder();
  }
  Object.assign(R, { enterPrimer, exitPrimer, primerAvailable, redrawPrimer });
  return () => { ({ $, enterSurface, exitSurface, setDocTitle, projectLabel, onPrimerEscape, api, setCrumbs, enterBuilder, exitBuilder, histPush, histReplace,
    gotoProjects, applyView, renderBuildChoiceStrip, setProjectJourney, deliverables, pathWithheld, stageRuns, playGroup, hasProjectConfig } = R); };
}
