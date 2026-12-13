import { CONFIGURE_START_NOTE, configureTile } from './configure-tile.js';
import { wireActionTile as wireTile } from '../core/primitives.js';
import { ST } from '../core/state.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { at } from '../core/checked.js';
import { bomItemForOccurrence, bomNativeIssue, configuredBom, generatedPackageFiles } from '../core/bom.js';
import { currentBuildId } from '../core/config-resolve.js';
import { configChoiceRows } from '../core/config-summary.js';
import { copyText } from '../core/builder-copy.js';
import { confirmDialog } from '../core/chrome.js';
import { actionDetailsEl, clearEl, partCollapse, partSectionEl, renderBuildChoiceStripRows, setPageIntro, tileEl } from '../core/primitives.js';
import { guideCoverInner, hasQuestionnaire } from '../core/questionnaire.js';
import { inBuild } from '../core/sequence.js';
import { isNarrationDuplicateTarget, timelineVisible } from '../core/stage-timeline.js';
import { persistReconcile, progForBuild, resumeFrom, stagePhase } from '../core/store.js';
import { currentStageReleaseView } from '../core/stage-release.js';
import { LOCKED_LABEL, UNWRITTEN_GUIDE_INTRO, WITHHELD_PATH_INTRO, WITHHELD_PATH_BOM_INTRO, WITHHELD_PATH_NO_DOWNLOAD_INTRO, WITHHELD_PATH_NOTE, WITHHELD_PATH_TITLE } from '../core/deploy-flags.js';
import { projectSurfacePhase } from '../core/phase-surfaces.js';
import { showLoadingOverlay } from '../core/status-chrome.js';
import { hideLoadOverlayAfterSettled } from '../core/boot.js';
import { esc } from '../core/util.js';
import { dimensionApplies, effectiveDimensionValues, matrixDimensions } from '../core/dimensions.js';
import { fieldInBuild, fieldTab, matrixTabs, tabIncludeField } from '../core/build-lanes.js';
import { buildChoiceCellHTML, buildChoiceRows, choiceStripGroups, deliverablesFacts, deliverablesMeta, partChoiceRows, selectOverviewChoiceRows } from './overview-summary.js';
import type { BomCategory, ModeKeyResult, StageRun } from './reader-surfaces.js';
import type { ReaderContext } from './reader-context.js';
import { projectCrumbs, selectorBuildParts, type BuildPart } from '../core/project-selector.js';
import { contributorGuideHash, onContributorArrived } from '../core/contributors.js';

export function createStagesScreen(R: ReaderContext): () => void {
  let options: ReaderContext['options'], $: ReaderContext['$'], enterSurface: ReaderContext['enterSurface'],
    exitSurface: ReaderContext['exitSurface'], loadMatrix: ReaderContext['loadMatrix'], enterConfig: ReaderContext['enterConfig'],
    playGroup: ReaderContext['playGroup'], getThumbs: ReaderContext['getThumbs'], getStageThumb: ReaderContext['getStageThumb'],
    setDocTitle: ReaderContext['setDocTitle'], syncBuildUrl: ReaderContext['syncBuildUrl'], buildName: ReaderContext['buildName'],
    projectLabel: ReaderContext['projectLabel'], onBuilderEscape: ReaderContext['onBuilderEscape'], packageWithheld: ReaderContext['packageWithheld'],
    offeredFileParts: ReaderContext['offeredFileParts'],
    guidedSetup: ReaderContext['guidedSetup'], deliverables: ReaderContext['deliverables'], pathWithheld: ReaderContext['pathWithheld'],
    labels: ReaderContext['labels'], api: ReaderContext['api'], setCrumbs: ReaderContext['setCrumbs'],
    hasResolvedBuild: ReaderContext['hasResolvedBuild'], hasProjectConfig: ReaderContext['hasProjectConfig'],
    currentProjectSurfaceIds: ReaderContext['currentProjectSurfaceIds'], setProjectJourney: ReaderContext['setProjectJourney'],
    phaseIntro: ReaderContext['phaseIntro'], escText: ReaderContext['escText'], guideTileState: ReaderContext['guideTileState'],
    stageRuns: ReaderContext['stageRuns'], loadDeliverables: ReaderContext['loadDeliverables'], countedParts: ReaderContext['countedParts'],
    bindResilienceActions: ReaderContext['bindResilienceActions'], enterDeliverables: ReaderContext['enterDeliverables'],
    enterGuide: ReaderContext['enterGuide'], introductionGuides: ReaderContext['introductionGuides'],
    introductionListed: ReaderContext['introductionListed'], enterIntroduction: ReaderContext['enterIntroduction'], histPush: ReaderContext['histPush'], gotoProjects: ReaderContext['gotoProjects'],
    primerAvailable: ReaderContext['primerAvailable'], applyView: ReaderContext['applyView'];

  const collapsedParts=partCollapse();

  function summaryCfg(): Record<string, string> {
    return Object.assign({}, CONFIGURATION_STATE.treeCfg||{});
  }

  function configRows(): ReturnType<typeof configChoiceRows> {
    return configChoiceRows(MATRIX_STATE.MAT,summaryCfg());
  }

  function appliedDimensions(): ReturnType<typeof matrixDimensions> {
    return matrixDimensions(MATRIX_STATE.MAT).filter(dim=>dimensionApplies(dim,CONFIGURATION_STATE.treeCfg)&&fieldInBuild(MATRIX_STATE.MAT,dim,CONFIGURATION_STATE.treeCfg));
  }

  function compactConfigRows(): ReturnType<typeof buildChoiceRows> {
    const dims=appliedDimensions();
    const size=dims.length ? effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg) : CONFIGURATION_STATE.cfgSize;
    const rows=buildChoiceRows(configRows(), summaryCfg(), size, dims);
    const pair=dims.length===2&&(dims[0]?.unit||'')===(dims[1]?.unit||'') ? dims.map(dim=>rows.find(row=>row.id===dim.id)) : [];
    const [a,b]=pair;
    if(a&&b){
      const unit=dims[0]?.unit ? ' '+dims[0].unit : '';
      const x=String(a.mobileValue), y=String(b.mobileValue), value=x+' \u00d7 '+y+unit;
      rows.splice(rows.indexOf(a),1); rows.splice(rows.indexOf(b),1);
      rows.unshift({id:'size', label:'Build size', shortLabel:'Size', value, shortValue:value, mobileValue:x+'\u00d7'+y, titleValue:value});
    }
    const included=matrixTabs(MATRIX_STATE.MAT).filter(tab=>{ const include=tabIncludeField(MATRIX_STATE.MAT,tab); return !!include&&String(summaryCfg()[include]??'')!=='N'; }).map(tab=>tab.label);
    if(included.length){
      const value=included.length<2?included.join(''):included.slice(0,-1).join(', ')+' and '+included[included.length-1];
      rows.unshift({id:'parts', label:'Parts', shortLabel:'Parts', value, shortValue:value, mobileValue:value, titleValue:value});
    }
    return selectOverviewChoiceRows(rows, ['parts','size','material','type','drive','belt','protrusion','xend','yend'], rows.length);
  }

  type ChoiceRow=ReturnType<typeof compactConfigRows>[number];
  function partedChoiceRows(rows: ChoiceRow[], parts: BuildPart[]): ReturnType<typeof partChoiceRows<BuildPart, ChoiceRow>> {
    const tabs=matrixTabs(MATRIX_STATE.MAT), dims=matrixDimensions(MATRIX_STATE.MAT), axes=MATRIX_STATE.MAT?.axes||[];
    const tabOf=(id: string): string=>{ const dim=dims.find(item=>item.id===(id==='size' ? appliedDimensions()[0]?.id : id)); return axes.find(axis=>axis.id===id)?.tab??(dim ? fieldTab(MATRIX_STATE.MAT, dim, CONFIGURATION_STATE.treeCfg) : undefined)??''; };
    const partOf=(id: string)=>{ const include=tabIncludeField(MATRIX_STATE.MAT,tabs.find(tab=>tab.id===tabOf(id))); return include ? parts.find(part=>part.fields.includes(include)) : undefined; };
    return partChoiceRows(rows, parts, partOf);
  }

  function buildParts(): BuildPart[] | null {
    return selectorBuildParts(String(PROJECT_STATE.projKey||''), CONFIGURATION_STATE.treeCfg||{});
  }

  function showChoiceStrip(host: HTMLElement, shown: boolean): void {
    host.hidden=!shown;
    host.onclick=null;
    host.onkeydown=null;
    host.removeAttribute('tabindex');
    host.removeAttribute('title');
    if(shown){ host.setAttribute('role','group'); host.setAttribute('aria-label','Selected build options'); }
    else{ clearEl(host); host.removeAttribute('role'); host.removeAttribute('aria-label'); }
  }

  function renderBuildChoiceStrip(hostId='buildChoiceStrip', sectioned=false): void {
    const host=$(hostId);
    if(!host) return;
    const rows=(CONFIGURATION_STATE.configured||hasResolvedBuild()) ? compactConfigRows() : [];
    const parts=rows.length ? buildParts() : null;
    const split=parts ? partedChoiceRows(rows, parts) : null;
    const groups=split ? choiceStripGroups(split, sectioned) : null;
    const flat=split ? split.shared : rows;
    host.classList.toggle('parted', !!groups);
    showChoiceStrip(host, groups ? groups.length>0 : flat.length>0);
    if(host.hidden) return;
    if(!groups){ renderBuildChoiceStripRows(host, flat, buildChoiceCellHTML); return; }
    clearEl(host);
    for(const group of groups){
      const head=document.createElement('div'); head.className='build-choice-part'; head.textContent=group.label;
      const strip=document.createElement('div'); strip.className='build-choice-strip';
      host.append(head, strip);
      renderBuildChoiceStripRows(strip, group.rows, buildChoiceCellHTML);
    }
  }

  function configTileState(): {title: string; meta: string; facts: null; pv: string} | null {
    if(!CONFIGURATION_STATE.configured||!MATRIX_STATE.MAT) return null;
    const tileTitle=copyText('builder.tile.configure', 'title', 'Configure your build');
    const tileNote=copyText('builder.tile.configure', 'note', 'Review selected options');
    return {
      title:tileTitle,
      meta:tileNote,
      facts:null,
      pv:'Reconfigure'
    };
  }

  function ensureDeliverablesTileData(): void {
    if(BUILDER_DOCS_STATE._deliv||ST._delivTileLoadPending||ST._delivTileLoadFailed) return;
    ST._delivTileLoadPending=true;
    loadDeliverables().then(()=>{
      ST._delivTileLoadPending=false;
      ST._delivTileLoadFailed=false;
      if(SURFACES_STATE.builderOn) buildBuildTiles();
    }).catch(()=>{
      ST._delivTileLoadPending=false;
      ST._delivTileLoadFailed=true;
      if(SURFACES_STATE.builderOn) buildBuildTiles();
    });
  }

  function deliverablesTileState(): {title: string; meta: string; facts: string | null; pv: string} | null {
    const tileTitle=copyText('builder.tile.prepare', 'title', 'Download');
    if(packageWithheld()) return {title:tileTitle, meta:'', facts:null, pv:labels.deliverablesOpen};
    if(!BUILDER_DOCS_STATE._deliv && ST._delivTileLoadPending){
      return {
        title:tileTitle,
        meta:'Loading the files and the bill of materials…',
        facts:null,
        pv:labels.deliverablesOpen
      };
    }
    if(!BUILDER_DOCS_STATE._deliv && ST._delivTileLoadFailed){
      return {
        title:tileTitle,
        meta:'The download did not load. Open to try again',
        facts:null,
        pv:labels.deliverablesOpen
      };
    }
    if(!BUILDER_DOCS_STATE._deliv) return null;
    if(BUILDER_DOCS_STATE._deliv.sourceFailed){
      const failureKinds=Object.keys(BUILDER_DOCS_STATE._deliv.failures||{});
      const label=failureKinds.includes('bom') ? 'The bill of materials did not load. Open to try again' : 'Part of the download did not load. Open to try again';
      return {
        title:tileTitle,
        meta:label,
        facts:null,
        pv:labels.deliverablesOpen
      };
    }
    const cats=configuredBom() as BomCategory[];
    const nativeIssue=bomNativeIssue();
    if(nativeIssue){
      return {
        title:tileTitle,
        meta:'The bill of materials has a problem. Open to see it',
        facts:null,
        pv:labels.deliverablesOpen
      };
    }
    const files=offeredFileParts().length+(packageWithheld()?0:generatedPackageFiles().length);
    const lines=cats.reduce((a,[,items])=>a+items.length,0);
    const parts=cats.reduce((a,[,items])=>a+items.reduce((s,it)=>s+countedParts(it),0),0);
    const id=currentBuildId();
    const pf=BUILDER_DOCS_STATE._deliv.preflight&&BUILDER_DOCS_STATE._deliv.preflight[id]&&Array.isArray(BUILDER_DOCS_STATE._deliv.preflight[id].preflight) ? BUILDER_DOCS_STATE._deliv.preflight[id].preflight : [];
    const mode=BUILDER_DOCS_STATE._deliv.preflight&&BUILDER_DOCS_STATE._deliv.preflight[id]&&BUILDER_DOCS_STATE._deliv.preflight[id].bom_mode;
    const kitItems=cats.flatMap(([,items])=>items.filter(it=>!!(it as {kit?: unknown}).kit));
    const kits=kitItems.reduce((s,it)=>s+(Number((it as {quantity?: unknown}).quantity)||1),0);
    const stats={files, lines, kits, kitRows:kitItems.length, parts, preflight:pf.length, mode};
    return {
      title:tileTitle,
      meta:deliverablesMeta(stats),
      facts:deliverablesFacts(mode||'selected_config'),
      pv:labels.deliverablesOpen
    };
  }

  function builderModeKey(e: KeyboardEvent): ModeKeyResult {
    if(e.key==='Escape'){
      onBuilderEscape(api);
      return true;
    }
    return 'handled';
  }

  let thumbCoverWait: Promise<void>|null=null;
  function thumbsCapturing(): boolean {
    const cache=ST._thumbCache;
    return !!(CONFIGURATION_STATE.configured&&cache&&cache.running&&!cache.complete);
  }
  function coverUntilThumbs(): Promise<void> {
    if(thumbCoverWait) return thumbCoverWait;
    if(!thumbsCapturing()) return Promise.resolve();
    const cache=ST._thumbCache, startedAt=Date.now();
    showLoadingOverlay();
    const overlay=document.getElementById('loadOverlay');
    const text=overlay?.querySelector<HTMLElement>('.lo-txt'), bar=overlay?.querySelector<HTMLElement>('.lo-bar span');
    const total=document.querySelectorAll('#buildTiles .stagetile').length;
    const track=bar?.parentElement;
    const count=(made: number): void=>{
      if(!text||!bar) return;
      const said='Rendering the stage covers \u00b7 '+made+' of '+total+'\u2026';
      if(text.textContent!==said) text.textContent=said;
      bar.classList.add('counted'); bar.style.width=Math.max(4, Math.round(100*made/total))+'%';
      track?.setAttribute('aria-valuenow', String(made));
    };
    if(total&&text&&bar){
      text.setAttribute('aria-live','polite');
      track?.setAttribute('role','progressbar'); track?.setAttribute('aria-label','Stage covers');
      track?.setAttribute('aria-valuemin','0'); track?.setAttribute('aria-valuemax',String(total));
      count(0);
    }
    thumbCoverWait=new Promise<void>(resolve=>{
      const tick=()=>{
        const done=ST._thumbCache!==cache||!cache.running||cache.complete||!SURFACES_STATE.builderOn||SURFACES_STATE.configOn||SURFACES_STATE.builderPreview||Date.now()-startedAt>20000;
        if(total) count(done ? total : Math.min(total, Object.keys(cache.thumbs||{}).length));
        if(!done){ setTimeout(tick,120); return; }
        thumbCoverWait=null;
        void hideLoadOverlayAfterSettled();
        resolve();
      };
      setTimeout(tick,120);
    });
    return thumbCoverWait;
  }
  function thumbsSettled(): Promise<void> { return thumbCoverWait||Promise.resolve(); }

  function enterBuilder(): void {
    bindResilienceActions();
    setSurfaces('builderOn', true);
    setSurfaces('guideOn', false);
    const bn=$('buildName');
    if(bn) bn.textContent=buildName();
    buildBuildTiles();
    void coverUntilThumbs();
    if(options.showBuilderCrumbs ? options.showBuilderCrumbs() : true){
      setCrumbs('buildHd', [{label:'All projects', onClick:gotoProjects, to:'projects'}, ...projectCrumbs(PROJECT_STATE.projKey, projectLabel())]);
    }
    enterSurface('builder', builderModeKey);
    syncBuildUrl();
    setDocTitle();
  }

  function exitBuilder(): void {
    exitSurface('builder');
  }

  interface StageTileContext { thumbs: Record<string, string>; progress: {groups: Record<string, {r: number}>}; index: number; reachable: boolean }

  function stageTileEl(run: StageRun, ctx: StageTileContext): {tile: HTMLElement; isDone: boolean} | null {
    const sequence=SEQUENCE_STATE.SEQ;
    if(!sequence||!sequence.steps) return null;
    const {g,start:i,end,steps}=run;
    const n=steps.length;
    const sub=at(sequence.steps,i).title||'', th=ctx.thumbs[g];
    const runs=stageRuns(), atRun=runs.findIndex(r=>r.g===run.g&&r.start===run.start), bomed=!!(BUILDER_DOCS_STATE._deliv?.bom as {occurrences?:unknown}|undefined)?.occurrences;
    const priorVis=new Set(runs.slice(0,Math.max(0,atRun)).flatMap(earlier=>timelineVisible(sequence,at(sequence.steps,earlier.end),'finish')));
    const parts=timelineVisible(sequence,at(sequence.steps,end),'finish').filter((key: string)=>{
      const entry=MODEL_STATE.registry.get(key);
      return !!entry&&!entry.narrationOnly&&!isNarrationDuplicateTarget(key)&&inBuild(key)&&!priorVis.has(key)&&(!bomed||!entry.occId||!!bomItemForOccurrence(entry.occId));
    }).length;
    const node=ctx.progress.groups[g], r=node?Math.min(node.r,n-1):-1;
    const isDone=!!(node&&n>0&&r>=n-1), isPartial=!!(node&&!isDone&&r>=0);
    const seqLocked=!ctx.reachable&&!node;
    const isReady=!isDone&&!isPartial&&!seqLocked;
    const pct=n>0?Math.round(100*(isDone?n:Math.max(0,r+1))/n):0;
    const pv=seqLocked?'Locked':isDone?labels.replay:isPartial?labels.resume+' <span class="pvcount">'+(r+1)+' / '+n+'</span>':labels.play;
    const tile=tileEl({ cls:['stagetile',isReady&&'ready',isDone&&'done',isPartial&&'inprogress',seqLocked&&'seqlocked'].filter(Boolean).join(' '),
      coverCls:'stagecover', coverStyle:'--stage-progress:'+pct+'%;--stage-segment:'+(100/Math.max(1,n)).toFixed(4)+'%', coverInner:(th?'<span class="stage-thumb" style="background-image:url('+th+')"></span>':'')+'<span class="bar"></span>',
      ix:String(ctx.index), name:esc(g), chip:isDone?labels.done:(seqLocked?'Locked · ':'')+n+' step'+(n===1?'':'s'), meta:esc(sub), facts:parts?parts+' part'+(parts===1?'':'s'):null, pv, data:{grp:g,start:i,end:end} });
    wireTile(tile, ()=>{ void (async ()=>{
      if(seqLocked){
        const ok=await confirmDialog({title:labels.jumpTitle, message:labels.jumpMessage(g), confirmText:labels.jumpConfirm});
        if(ok!=='confirm') return;
      }
      playGroup(g,i,end,resumeFrom(g,i,end,steps) ?? i,steps);
      histPush('preview', {stage:run.id});
    })(); });
    return {tile, isDone};
  }

  function stageMembersBefore(group: string): number[] {
    const runs=stageRuns(), at=runs.findIndex(run=>run.g===group);
    if(at<0) return [];
    return runs.slice(0,at).flatMap(run=>run.members.slice());
  }

  function buildMembers(): number[] {
    return stageRuns().flatMap(run=>run.members.slice());
  }

  function currentStageNumber(): number {
    if(!SURFACES_STATE.builderPreview) return 0;
    return stageRuns().findIndex(run=>run.g===PLAYER_STATE.builderPlayGroup)+1;
  }

  function nextStageTile(): {tile: HTMLElement; name: string; number: number} | null {
    if(!SURFACES_STATE.builderPreview||pathWithheld()) return null;
    const runs=stageRuns(), at=runs.findIndex(run=>run.g===PLAYER_STATE.builderPlayGroup);
    const run=at>=0 ? runs[at+1] : null;
    if(!run) return null;
    const pr=progForBuild() as {groups: Record<string, {r: number}>};
    const reachable=runs.slice(0,at).every(earlier=>{
      const node=pr.groups[earlier.g], total=earlier.steps.length;
      return !!(node&&total>0&&Math.min(node.r,total-1)>=total-1);
    });
    const thumbs:Record<string,string>={...((ST._thumbCache&&ST._thumbCache.thumbs)||{})};
    if(!thumbs[run.g]){ const th=getStageThumb(run.g); if(th) thumbs[run.g]=th; }
    const built=stageTileEl(run, {thumbs, progress:pr, index:at+2, reachable});
    return built ? {tile:built.tile, name:run.g, number:at+2} : null;
  }

  let treeFailure: {dataset: typeof PROJECT_STATE.DS; reason: string} | null=null;

  function currentTreeFailure(): string {
    if(treeFailure&&treeFailure.dataset!==PROJECT_STATE.DS) treeFailure=null;
    return treeFailure ? treeFailure.reason : '';
  }

  function ensureTreeForTiles(): void {
    if(MATRIX_STATE.MAT||ST._guideLoadPending||currentTreeFailure()) return;
    const dataset=PROJECT_STATE.DS;
    ST._guideLoadPending=true;
    loadMatrix().then(()=>{
      ST._guideLoadPending=false;
      if(SURFACES_STATE.builderOn) buildBuildTiles();
    },(error: unknown)=>{
      ST._guideLoadPending=false;
      if(PROJECT_STATE.DS!==dataset) return;
      console.error('[tiles] the decision tree could not load',error);
      treeFailure={dataset, reason:error instanceof Error&&error.message ? error.message : String(error||'unknown error')};
      if(SURFACES_STATE.builderOn) buildBuildTiles();
    });
  }

  function treeFailureEl(reason: string): HTMLElement {
    const panel=actionDetailsEl({className:'deliv-failure tree-failure', title:'Build options unavailable', message:reason});
    const actions=document.createElement('div');
    actions.className='action-details-actions';
    const retry=document.createElement('button');
    retry.type='button';
    retry.className='b';
    retry.textContent='Retry';
    retry.setAttribute('data-tree-retry','');
    retry.addEventListener('click',()=>{
      treeFailure=null;
      buildBuildTiles();
    });
    actions.appendChild(retry);
    (panel.lastElementChild||panel).appendChild(actions);
    return panel;
  }

  function buildBuildTiles(): void {
    const host=$('buildTiles'); if(!host) return; clearEl(host);
    const hasConfig=hasProjectConfig();
    if(hasConfig && !MATRIX_STATE.MAT) ensureTreeForTiles();
    const treeReason=hasConfig && !MATRIX_STATE.MAT ? currentTreeFailure() : '';
    if(treeReason){
      host.appendChild(treeFailureEl(treeReason));
      return;
    }
    const surfaceIds=currentProjectSurfaceIds();
    const hasGuide=guidedSetup() && hasConfig && MATRIX_STATE.MAT && hasQuestionnaire() && !introductionGuides() && surfaceIds.has('builder.guide') && !!projectSurfacePhase('builder.guide');
    const unconfig=hasConfig&&!CONFIGURATION_STATE.configured;
    document.body.classList.toggle('preconfig', unconfig);
    let activePhase=unconfig?(projectSurfacePhase('builder.configure')||projectSurfacePhase('builder.guide')):projectSurfacePhase('builder.stage-tiles');
    const buildIntro=unconfig ? copyText('builder.page.configure', 'intro', hasGuide ? 'Use guided setup to choose the options that fit your project, or open Configure to choose directly.' : 'Start by configuring your build. Your choices generate the stages, the files and the BOM.') : copyText('builder.page.assemble', 'intro', 'Pick a stage to preview. Each tile plays that part of the build.');
    setPageIntro('buildHd', activePhase||'', phaseIntro(activePhase, buildIntro));
    const unwritten=!!(SEQUENCE_STATE.SEQ&&Array.isArray(SEQUENCE_STATE.SEQ.steps)&&!SEQUENCE_STATE.SEQ.steps.length);
    const withheld=(!hasConfig||CONFIGURATION_STATE.configured)&&(unwritten||pathWithheld());
    const sequence=SEQUENCE_STATE.SEQ;
    const staged=!withheld&&!(hasConfig&&(!CONFIGURATION_STATE.configured||!hasResolvedBuild()))&&!!sequence?.steps;
    renderBuildChoiceStrip('buildChoiceStrip', staged);
    const entry=document.createElement('div'); entry.className='buildentry';
    if(introductionListed()){
      const introTitle=copyText('builder.tile.introduction', 'title', 'Introduction');
      const introNote=copyText('builder.tile.introduction', 'note', 'What it is, and which build fits');
      const it=tileEl({ cls:'guidetile introtile', coverCls:'guidecover',
        coverInner:guideCoverInner(),
        name:escText(introTitle), meta:escText(introNote), pv:'Read' });
      wireTile(it, ()=>{ enterIntroduction(); histPush('intro'); }); entry.appendChild(it);
    }
    const primer=BUILDER_DOCS_STATE.PRIMER;
    if(primer&&primerAvailable()){
      const pt=tileEl({ cls:'guidetile primertile', coverCls:'guidecover', coverInner:guideCoverInner(),
        name:escText(primer.title), meta:escText('What to decide, buy and check first'), pv:'Read' });
      wireTile(pt, ()=>{ applyView('primer'); histPush('primer'); }); entry.appendChild(pt);
    }
    if(hasGuide){
      const gs=guideTileState();
      const guideTitle=copyText('builder.tile.guide', 'title', 'Guided setup');
      const guideNote=copyText('builder.tile.guide', 'note', 'No answers assumed');
      const gt=tileEl({ cls:'guidetile', coverCls:'guidecover',
        coverInner:guideCoverInner(),
        name:escText(guideTitle), meta:escText(gs?gs.meta:guideNote), facts:gs?escText(gs.facts):null, pv:gs?gs.pv:'Start' });
      wireTile(gt, ()=>{ enterGuide(); histPush('guide'); }); entry.appendChild(gt);
    }
    if(hasConfig){
      const cs=configTileState();
      const cfgTitle=(cs&&cs.title) || copyText('builder.tile.configure', 'title', 'Configure your build');
      const ct=configureTile({
        title:cfgTitle, meta:cs?cs.meta:copyText('builder.tile.configure', 'note', CONFIGURE_START_NOTE), facts:cs?.facts||'', action:cs?cs.pv:(CONFIGURATION_STATE.configured?'Reconfigure':labels.configureStart),
        onOpen:()=>{ enterConfig(); histPush('config'); } });
      if(unconfig) ct.classList.add('entry-lead');
      entry.appendChild(ct);
    }
    let entryPlaced=false;
    if(entry.children.length){
      host.appendChild(entry);
      entryPlaced=true;
    }
    const appendDeliverablesTile=(): void=>{
      const delivOffered=deliverables();
      if(delivOffered) ensureDeliverablesTileData();
      const ds=delivOffered?deliverablesTileState():null;
      const delivTitle=(ds&&ds.title) || copyText('builder.tile.prepare', 'title', 'Download');
      const dt=tileEl({ cls:'delivtile', coverCls:'delivcover',
        coverInner:'<span class="sheet"><i class="hdr"></i><i class="zip"></i><span class="row r1"><i class="tick"></i><i class="line"></i><i class="qty"></i></span><span class="row r2"><i class="tick"></i><i class="line"></i><i class="qty"></i></span><span class="row r3"><i class="tick"></i><i class="line"></i><i class="qty"></i></span><span class="row r4"><i class="tick"></i><i class="line"></i><i class="qty"></i></span><i class="rule"></i><i class="tot"></i><i class="totq"></i></span>',
        name:escText(delivTitle), meta:escText(ds?ds.meta:copyText('builder.tile.prepare', 'note', 'Files, BOM & your config')), facts:ds?escText(ds.facts):null, pv:delivOffered?labels.deliverablesOpen:LOCKED_LABEL });
      wireTile(dt, ()=>{ enterDeliverables(); histPush('deliv'); }, !delivOffered);
      if(delivOffered&&!downloadOpened()) dt.classList.add('entry-lead');
      entry.appendChild(dt);
    };
    const downloadPending=deliverables()&&!!PROJECT_STATE.DS?.derived?.bom&&!BUILDER_DOCS_STATE._deliv;
    const downloadIssue=deliverables()&&(!!BUILDER_DOCS_STATE._deliv?.sourceFailed||(!!BUILDER_DOCS_STATE._deliv&&!!bomNativeIssue()));
    if(withheld){
      const withheldPath=!unwritten;
      const downloadShown=surfaceIds.has('builder.download')||downloadPending||downloadIssue;
      if(withheldPath&&hasResolvedBuild()&&downloadShown){
        appendDeliverablesTile();
        if(!entryPlaced){ host.appendChild(entry); entryPlaced=true; }
      }
      const toDownload=withheldPath&&surfaceIds.has('builder.download')&&!downloadOpened();
      if(toDownload) activePhase=projectSurfacePhase('builder.download')||activePhase;
      const [introId, introFallback]=!downloadShown
        ? ['builder.page.withheld-path-no-download', WITHHELD_PATH_NO_DOWNLOAD_INTRO]
        : packageWithheld()
          ? ['builder.page.withheld-path-bom', WITHHELD_PATH_BOM_INTRO]
          : ['builder.page.withheld-path', WITHHELD_PATH_INTRO];
      setPageIntro('buildHd', activePhase||'', unwritten ? UNWRITTEN_GUIDE_INTRO : copyText(introId, 'intro', introFallback));
      const st=tileEl({ cls:'soontile', coverCls:'stagecover',
        name:escText(copyText('builder.tile.withheld-path', 'title', WITHHELD_PATH_TITLE)),
        meta:unwritten ? '' : escText(copyText('builder.tile.withheld-path', 'note', WITHHELD_PATH_NOTE)), pv:LOCKED_LABEL });
      wireTile(st, ()=>{}, true); host.appendChild(st);
      setProjectJourney(activePhase);
      return;
    }
    if(!staged){ setProjectJourney(activePhase); return; }
    const downloadLocked=!deliverables()&&(hasConfig||!!PROJECT_STATE.DS?.derived?.bom);
    if(surfaceIds.has('builder.download')||downloadPending||downloadIssue||downloadLocked){
      appendDeliverablesTile();
      if(!entryPlaced){ host.appendChild(entry); entryPlaced=true; }
    }
    const thumbs=getThumbs(()=>{ if(SURFACES_STATE.builderOn&&!SURFACES_STATE.builderPreview&&!SURFACES_STATE.configOn) buildBuildTiles(); });
    const pr=progForBuild() as {groups: Record<string, {r: number}>}; persistReconcile();
    const mustDownload=(surfaceIds.has('builder.download')||downloadPending)&&!downloadOpened();
    const parts=buildParts();
    const guidePart=parts?.find(part=>part.guide);
    const partRows=parts ? partedChoiceRows(compactConfigRows(), parts).parts : [];
    const rowsOf=(part: BuildPart): ChoiceRow[]=>partRows.find(group=>group.part===part)?.rows||[];
    collapsedParts.scope(String(PROJECT_STATE.projKey||'')+'|'+String(currentBuildId()||''));
    const partSection=(part: BuildPart): HTMLElement=>{
      const rows=rowsOf(part);
      return partSectionEl(host, part.label, collapsedParts, rows.length ? strip=>renderBuildChoiceStripRows(strip, rows, buildChoiceCellHTML) : undefined);
    };
    let guideBody: HTMLElement | null=null;
    const stageHost=(): HTMLElement=>guidePart ? (guideBody??=partSection(guidePart)) : host;
    let gi=0, reachable=!mustDownload, firstOpenPhase: string | null=null, progressPhase: string | null=null;
    const seenStage=new Set<string>();
    let anyStage=false, allDone=true;
    stageRuns().forEach(run=>{
      const g=run.g;
      gi++;
      if(options.warnDuplicateStage && seenStage.has(g)) console.warn('[progress] non-adjacent duplicate stage name - its progress is shared across runs (per-name store vs per-run tile):', g);
      seenStage.add(g);
      const built=stageTileEl(run, {thumbs, progress:pr, index:gi, reachable});
      if(!built) return;
      anyStage=true;
      if(!built.isDone){ allDone=false; if(!firstOpenPhase) firstOpenPhase=stagePhase(g); }
      const node=pr.groups[g];
      if(built.isDone||(node&&typeof node.r==='number'&&node.r>=0)) progressPhase=stagePhase(g);
      stageHost().appendChild(built.tile);
      if(!built.isDone) reachable=false;
    });
    if(currentStageReleaseView(String(PROJECT_STATE.projKey||'')).comingSoon){
      allDone=false;
      const st=tileEl({ cls:'soontile', coverCls:'stagecover',
        name:escText(copyText('builder.tile.withheld-path', 'title', WITHHELD_PATH_TITLE)),
        meta:escText(copyText('builder.tile.withheld-path', 'note', WITHHELD_PATH_NOTE)), pv:LOCKED_LABEL });
      wireTile(st, ()=>{}, true); stageHost().appendChild(st);
    }
    if(guidePart&&!guideBody&&rowsOf(guidePart).length) partSection(guidePart);
    (parts||[]).filter(part=>part!==guidePart).forEach(part=>{
      const own=part.project?contributorGuideHash(part):'';
      const body=partSection(part);
      if(own){
        const tile=tileEl({ cls:'stagetile', coverCls:'stagecover', name:escText(part.label+' guide'), meta:escText('Opens its stages for this build'), pv:'Open' });
        wireTile(tile, ()=>{ const url=new URL(location.href); url.hash=own; history.pushState(null,'',url.toString()); location.reload(); });
        body.appendChild(tile);
        return;
      }
      const note=document.createElement('p'); note.className='build-part-note'; note.textContent='No assembly guide yet. Its parts and cut files are in Download.';
      body.appendChild(note);
    });
    if(anyStage) activePhase=allDone?(projectSurfacePhase('builder.verify')||projectSurfacePhase('builder.stage-tiles')):(progressPhase||firstOpenPhase||projectSurfacePhase('builder.stage-tiles'));
    if(mustDownload&&!progressPhase) activePhase=projectSurfacePhase('builder.download')||activePhase;
    setProjectJourney(activePhase);
    const downloadFirstIntro=packageWithheld()
      ? copyText('builder.page.bom-first', 'intro', 'Review your parts list in Download first. The stages open after it.')
      : phaseIntro(activePhase, copyText('builder.page.download-first', 'intro', 'Download your package first: the files, the BOM and your configuration. The stages open after it.'));
    setPageIntro('buildHd', activePhase||'', mustDownload&&!progressPhase ? downloadFirstIntro : phaseIntro(activePhase, buildIntro));
  }

  function downloadKey(): string { return 'monolith.builder.download-opened:'+String(PROJECT_STATE.projKey||'')+':'+String(currentBuildId()||''); }
  function downloadOpened(): boolean { try{ return localStorage.getItem(downloadKey())==='1'; }catch(_){ return false; } }
  function markDownloadOpened(): void { try{ localStorage.setItem(downloadKey(), '1'); }catch(_){ } }
  Object.assign(R, { renderBuildChoiceStrip, thumbsSettled, enterBuilder, exitBuilder, stageMembersBefore, buildMembers, currentStageNumber, nextStageTile, buildBuildTiles, markDownloadOpened });
  onContributorArrived(()=>{ if(SURFACES_STATE.builderOn) buildBuildTiles(); });
  return () => { ({ options, $, enterSurface, exitSurface, loadMatrix, enterConfig, playGroup, getThumbs, getStageThumb, setDocTitle, syncBuildUrl,
    buildName, projectLabel, onBuilderEscape, packageWithheld, offeredFileParts, guidedSetup, deliverables, pathWithheld, labels,
    api, setCrumbs, hasResolvedBuild, hasProjectConfig, currentProjectSurfaceIds, setProjectJourney, phaseIntro, escText, guideTileState, stageRuns,
    loadDeliverables, countedParts, bindResilienceActions, enterDeliverables, enterGuide, introductionGuides, introductionListed, enterIntroduction,
    histPush, gotoProjects, primerAvailable, applyView } = R); };
}
