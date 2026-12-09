import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { at } from '../core/checked.js';
import { normalizeCfg } from '../core/config-resolve.js';
import { copyText } from '../core/builder-copy.js';
import { htmlFragmentEl } from '../core/primitives.js';
import { hasQuestionnaire } from '../core/questionnaire.js';
import { readBuilderRoute } from '../core/builder-route.js';
import { isPhaseSurfaceAvailable, isPhaseSurfaceUnlisted, projectSurfacePhase } from '../core/phase-surfaces.js';
import { compoundAxis, introductionConcludes, introductionDocValid } from '../core/introduction.js';
import { matrixAxes } from '../core/build-lanes.js';
import { mkFusedSeg } from '../core/config-ui.js';
import type { IntroductionDocument } from '../core/introduction.js';
import { cfgCode, esc } from '../core/util.js';
import type { ModeKeyResult, IntroductionStart } from './reader-surfaces.js';
import type { ReaderContext } from './reader-context.js';

export function createIntroductionScreen(R: ReaderContext): () => void {
  let options: ReaderContext['options'], $: ReaderContext['$'], enterSurface: ReaderContext['enterSurface'],
    exitSurface: ReaderContext['exitSurface'], loadMatrix: ReaderContext['loadMatrix'], enterConfig: ReaderContext['enterConfig'],
    setDocTitle: ReaderContext['setDocTitle'], showError: ReaderContext['showError'], historyEnabled: ReaderContext['historyEnabled'],
    guidedSetup: ReaderContext['guidedSetup'], hasProjectConfig: ReaderContext['hasProjectConfig'],
    setProjectJourney: ReaderContext['setProjectJourney'],
    enterBuilder: ReaderContext['enterBuilder'], exitBuilder: ReaderContext['exitBuilder'], enterGuide: ReaderContext['enterGuide'],
    histReplace: ReaderContext['histReplace'], histPush: ReaderContext['histPush'],
    gotoProjects: ReaderContext['gotoProjects'];

  let introSceneOn=false;

  function introductionAvailable(): boolean {
    return !!(hasProjectConfig()&&BUILDER_DOCS_STATE.INTRO&&introductionDocValid(BUILDER_DOCS_STATE.INTRO)&&$('introPanel')&&options.enterIntroductionScene
      &&isPhaseSurfaceAvailable('builder.introduction', PROJECT_STATE.projKey||''));
  }

  function introductionGuides(): boolean {
    return introductionListed()&&introductionConcludes(BUILDER_DOCS_STATE.INTRO);
  }

  function introductionListed(): boolean {
    return introductionAvailable()&&!isPhaseSurfaceUnlisted('builder.introduction', PROJECT_STATE.projKey||'');
  }

  function introModeKey(e: KeyboardEvent): ModeKeyResult {
    if(e.key==='Escape'){ if(options.onIntroductionEscape) options.onIntroductionEscape(); else gotoProjects(); return true; }
    return 'handled';
  }

  function leaveIntroductionScene(): void {
    if(!introSceneOn) return;
    introSceneOn=false;
    if(options.exitIntroductionScene) options.exitIntroductionScene();
  }

  function introParagraphsHTML(text: string): string {
    return String(text||'').split(/\n\s*\n/).map(p=>p.trim()).filter(Boolean).map(p=>'<p>'+esc(p)+'</p>').join('');
  }

  function introDeeperHTML(text: string|undefined): string {
    if(!text||!text.trim()) return '';
    return '<div class="intro-deeper"><div class="k t-kicker--page">'+esc(copyText('builder.introduction.deeper','title','Deeper'))+'</div>'+introParagraphsHTML(text)+'</div>';
  }

  function introAxis(id: string): {label?: string; values: {code: string; label?: string}[]} | null {
    const compound=compoundAxis(id);
    if(compound) return {label:compound.label, values:compound.values.map(v=>({code:v.code, label:v.label}))};
    return matrixAxes(MATRIX_STATE.MAT).find(a=>a.id===id)||null;
  }

  function introSelectorHTML(axes: string[]): string {
    return axes.map(id=>{
      const axis=introAxis(id);
      if(!axis||!Array.isArray(axis.values)||!axis.values.length) return '';
      return '<div class="intro-paths cfg-selector" role="group" data-axis="'+esc(id)+'" aria-label="'+esc(String(axis.label||id))+'"></div>';
    }).join('');
  }

  function introSelectorsMount(host: HTMLElement, panel: HTMLElement): void {
    host.querySelectorAll<HTMLElement>('.intro-paths[data-axis]').forEach(row=>{
      const id=String(row.dataset.axis||'');
      const axis=introAxis(id);
      if(!axis||!Array.isArray(axis.values)) return;
      const cell=document.createElement('span');
      cell.className='cs clast';
      cell.dataset.axisId=id;
      const lab=document.createElement('span');
      lab.className='csl';
      lab.textContent=String(axis.label||id);
      cell.appendChild(lab);
      const options=axis.values.map(v=>({value:String(v.code), label:String(v.label||v.code), axisLabel:String(axis.label||id)}));
      cell.appendChild(mkFusedSeg(id, options, undefined, value=>{ panel.dispatchEvent(new CustomEvent('intro-pick', {detail:{axis:id, value}})); }, row));
      row.appendChild(cell);
    });
  }

  function renderIntroductionPage(doc: IntroductionDocument): void {
    const host=$('introPages'), panel=$('introPanel'); if(!host||!panel) return;
    const pad=(n: number)=>String(n).padStart(2,'0');
    const guide=!!(guidedSetup()&&hasProjectConfig()&&MATRIX_STATE.MAT&&hasQuestionnaire()&&!introductionConcludes(doc));
    const last=at(doc.pages,doc.pages.length-1);
    const cta=last.cta||(guide?copyText('builder.tile.guide','title','Guided setup'):copyText('builder.tile.configure','title','Configure your build'));
    host.replaceChildren(htmlFragmentEl(
      doc.pages.map((page,i)=>'<section class="intro-slide'+(i===0?' intro-hero':'')+'" data-page="'+i+'" aria-hidden="'+(i===0?'false':'true')+'">'
        +(i===0
          ?(page.kicker?'<div class="k t-kicker--page">'+esc(page.kicker)+'</div>':'')
            +'<h1 class="intro-title">'+esc(page.title)+'</h1>'
            +'<div class="intro-body island-body">'+introParagraphsHTML(page.body)+introDeeperHTML(page.deeper)+'</div>'
          :'<div class="k t-kicker--page">'+pad(i)+(page.kicker?' &middot; '+esc(page.kicker):'')+'</div>'
            +'<h2>'+esc(page.title)+'</h2>'
            +'<div class="intro-body island-body">'+(page.selectors?introSelectorHTML(page.selectors):'')+introParagraphsHTML(page.body)+introDeeperHTML(page.deeper)+'</div>')
      +'</section>').join('')
    ));
    introSelectorsMount(host, panel);
    ['introNav','introCta'].forEach(id=>{ const old=$(id); if(old) old.remove(); });
    host.appendChild(htmlFragmentEl('<nav class="intro-nav" id="introNav" aria-label="Introduction pages">'
      +doc.pages.map((page,i)=>'<button type="button" data-page="'+i+'" aria-label="'+esc(page.title)+'" aria-current="'+(i===0?'page':'false')+'"></button>').join('')
      +'</nav>'));
    panel.appendChild(htmlFragmentEl('<div class="intro-cta" id="introCta"><button type="button" class="intro-cta-button" id="introStart">'+esc(cta)+'</button></div>'));
    const start=$('introStart');
    const wayIn=()=>{
      const picked=introductionConcludes(doc)&&options.introductionConfiguration?options.introductionConfiguration():null;
      leaveIntroductionScene();
      if(picked&&MATRIX_STATE.MAT){ Object.assign(CONFIGURATION_STATE.treeCfg, picked); normalizeCfg(); }
      if(guide){ enterGuide(); histPush('guide'); } else { enterConfig(); histPush('config'); }
    };
    if(start) start.addEventListener('click', wayIn);
  }

  function enterIntroduction(): void {
    const doc=BUILDER_DOCS_STATE.INTRO;
    if(!introductionAvailable()||!doc){
      if(!SURFACES_STATE.builderOn) enterBuilder();
      return;
    }
    if(options.prepareView?.('intro',()=>enterIntroduction())) return;
    const navigation=supersedeRoute();
    const routeNow=readBuilderRoute(location);
    const go2=()=>{
      if(!navigation.current()) return;
      exitBuilder();
      setSurfaces('introOn', true);
      setSurfaces('configOn', false);
      setSurfaces('delivOn', false);
      setSurfaces('guideOn', false);
      setSurfaces('builderPreview', false);
      enterSurface('intro', introModeKey);
      const phase=projectSurfacePhase('builder.introduction');
      setProjectJourney(phase);
      renderIntroductionPage(doc);
      if(options.enterIntroductionScene){
        const route=routeNow;
        const start: IntroductionStart|undefined = route.view==='intro'&&route.project===PROJECT_STATE.projKey ? {page:Math.max(0,route.page-1), code:route.code}
          : CONFIGURATION_STATE.configured&&cfgCode() ? {code:cfgCode()} : undefined;
        const result=options.enterIntroductionScene(start);
        introSceneOn=true;
        if(result&&result.errors&&result.errors.length) console.warn('[Builder] introduction: '+result.errors.join('; '));
      }
      setDocTitle();
    };
    if(!MATRIX_STATE.MAT) loadMatrix().then(go2).catch(showError);
    else go2();
  }

  function exitIntroduction(): void {
    if(!SURFACES_STATE.introOn) return;
    leaveIntroductionScene();
    exitSurface('intro');
    enterBuilder();
  }

  function introductionBack(): void {
    if(!SURFACES_STATE.introOn){ gotoProjects(); return; }
    exitIntroduction(); histPush('builder');
  }

  function introductionRouteChanged(): void {
    if(!SURFACES_STATE.introOn||!historyEnabled) return;
    const state=history.state as {v?:unknown}|null;
    if(!(state&&state.v==='intro')) return;
    histReplace('intro');
  }
  Object.assign(R, { introductionAvailable, introductionGuides, introductionListed, enterIntroduction, exitIntroduction, introductionBack, introductionRouteChanged });
  return () => { ({ options, $, enterSurface, exitSurface, loadMatrix, enterConfig, setDocTitle, showError, historyEnabled, guidedSetup,
    hasProjectConfig, setProjectJourney, enterBuilder, exitBuilder, enterGuide, histReplace, histPush,
    gotoProjects } = R); };
}
