import { bundleLacksData, runtimeResourceURL } from '../core/data-transport.js';
import { ST } from '../core/state.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE, setBuilderDocs } from '../core/state-builder-docs.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { SETTINGS_STATE } from '../core/state-settings.js';
import { fetchData } from '../core/data-transport.js';
import { readStl, stretchTriangles, writeStl } from '../core/stl-stretch.js';
import { onContributorArrived } from '../core/contributors.js';
import { BOM_DOCUMENT_LABEL, bomCsv, bomDonorId, bomDonorOptions, setBomDonor, bomSections, bomShopGroups, bomItemLinks, currentPublishedBuild, downloadBomIssue, downloadBomRows, generatedPackageFiles, itemDisplayName, packageFolder, validateBomDocument } from '../core/bom.js';
import { PUBLISHED_FILES_NAME, validatePublishedFiles } from '../core/published-files.js';
import type { PublishedFilesDocument } from '../core/published-files.js';
import { categoryDisplayName, orderHint, partOrdering, shopDisplayName } from '../core/part-names.js';
import { documentRefusal } from '../core/doc-check.js';
import { currentBuildId } from '../core/config-resolve.js';
import { copyText } from '../core/builder-copy.js';
import { genQrSvg, shareLink } from '../core/chrome.js';
import { actionDetailsEl, clickDownloadBlob, EXTERNAL_MARK_HTML, FOLDER_MARK_HTML, htmlFragmentEl, setPageIntro, textBlockEl } from '../core/primitives.js';
import { PACKAGE_BOM_FOLDER, PACKAGE_BOM_NAME, PACKAGE_SHEET_NAME } from '../core/constants.js';
import { THEME } from '../core/theme.js';
import { isLocalHost } from '../core/deploy-flags.js';
import { DATASETS } from '../core/datasets.js';
import { projectSurfacePhase } from '../core/phase-surfaces.js';
import { thumbnailUrl } from '../core/project-thumbnail-sidecar.js';
import { esc, monoTerms } from '../core/util.js';
import { assembleBuildStep, buildDownloadStem, captureStepAssemblyContext, stepFailureReason, stepSourceUrl } from '../core/step-assembly/client.js';
import type { StepAssemblyContext } from '../core/step-assembly/client.js';
import { loadCatalogue } from '../core/catalogue-client.js';
import { bomDetail, bomDrawerHtml, bomKitProductHtml, bomPreviewIndex, bomRowKey, catalogueRecordFor, stripBomDetails } from './bom-details.js';
import { closeBomPreview, openBomPreview } from './bom-preview.js';
import { PACKAGE_NOTICE_NAME, packageNoticeText } from './about-surface.js';
import type { BomDocument, BomItem, BomSource } from '../core/bom.js';
import type { CatalogueSnapshot } from '../core/catalogue.js';
import type { BomDetail, BomPreviewIndex } from './bom-details.js';
import type { FailureLike, DeliveryFileRow, FailureDetailsOptions, ModeKeyResult, PreflightDocument, ErrorWithStatus, LoadDeliverablesOptions, BomCategory, BuilderBomItem, ZipConstructor, ZipFolder, PreflightSection } from './reader-surfaces.js';
import type { ReaderContext } from './reader-context.js';

export function createDeliverablesScreen(R: ReaderContext): () => void {
  let options: ReaderContext['options'], $: ReaderContext['$'], enterSurface: ReaderContext['enterSurface'],
    exitSurface: ReaderContext['exitSurface'], captureBuildThumb: ReaderContext['captureBuildThumb'], setDocTitle: ReaderContext['setDocTitle'],
    buildName: ReaderContext['buildName'], projectLabel: ReaderContext['projectLabel'], onFilesSection: ReaderContext['onFilesSection'],
    onDeliverablesEscape: ReaderContext['onDeliverablesEscape'], packageWithheld: ReaderContext['packageWithheld'],
    offeredFileParts: ReaderContext['offeredFileParts'], offeredWholeBuild: ReaderContext['offeredWholeBuild'],
    deliverables: ReaderContext['deliverables'], api: ReaderContext['api'], setCrumbs: ReaderContext['setCrumbs'],
    setProjectJourney: ReaderContext['setProjectJourney'], renderBuildChoiceStrip: ReaderContext['renderBuildChoiceStrip'],
    enterBuilder: ReaderContext['enterBuilder'], exitBuilder: ReaderContext['exitBuilder'], buildBuildTiles: ReaderContext['buildBuildTiles'],
    markDownloadOpened: ReaderContext['markDownloadOpened'], histPush: ReaderContext['histPush'],
    gotoProjects: ReaderContext['gotoProjects'];

  function errorStatus(error: unknown): string | number {
    if(!error || typeof error!=='object' || !('status' in error)) return '';
    const status=error.status;
    return typeof status==='string'||typeof status==='number' ? status : '';
  }

  function errorMessage(error: unknown): string {
    const message=error&&typeof error==='object'&&'message' in error ? error.message : '';
    return String(message || error || 'fetch failed');
  }

  function fetchFailure(kind: string, url: string, err: unknown, status: string | number = ''): FailureLike {
    return {
      kind,
      url:url||'',
      status:status || errorStatus(err),
      message:errorMessage(err)
    };
  }

  function delivFailures(): Record<string, FailureLike> {
    setBuilderDocs('_delivFailures', BUILDER_DOCS_STATE._delivFailures || {});
    return BUILDER_DOCS_STATE._delivFailures;
  }

  function setDelivFailure(kind: string, failure: FailureLike): void {
    delivFailures()[kind]=failure;
  }

  function clearDelivFailure(kind: string): void {
    if(BUILDER_DOCS_STATE._delivFailures) delete BUILDER_DOCS_STATE._delivFailures[kind];
  }

  function getDelivFailure(kind: string): FailureLike | null {
    return BUILDER_DOCS_STATE._delivFailures && BUILDER_DOCS_STATE._delivFailures[kind] || null;
  }

  function hasDelivFailures(): boolean {
    return !!(BUILDER_DOCS_STATE._delivFailures && Object.keys(BUILDER_DOCS_STATE._delivFailures).length);
  }

  function failureRows(failure: FailureLike | null): Array<{label: string; value: string | number}> {
    if(!failure) return [];
    return [
      {label:'File', value:failure.url || 'unknown'},
      {label:'Status', value:failure.status || failure.message || 'failed'}
    ];
  }

  function packagedFileName(row: DeliveryFileRow): string {
    const own=(row as {fileName?: unknown}).fileName;
    const leaf=typeof own==='string'&&own ? fileName(own) : fileName(row.url);
    if((row as {published?: unknown}).published) return leaf;
    const qty=Number((row as {quantity?: unknown}).quantity);
    return Number.isFinite(qty)&&qty>=1 ? Math.round(qty)+'x_'+leaf : leaf;
  }

  function rawFileUrl(url: string): string {
    return stepSourceUrl(url) ?? String(url||'').replace('github.com','raw.githubusercontent.com').replace('/blob/','/');
  }

  function fileName(url: string): string {
    try{
      const leaf=decodeURIComponent(new URL(String(url||''),location.href).pathname.split('/').pop()||'file');
      return leaf.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_')||'file';
    }catch(_){ return 'file'; }
  }

  function failureDetails({title, message, failure, retryKind}: FailureDetailsOptions): HTMLElement {
    return actionDetailsEl({
      className:'deliv-failure',
      title,
      message,
      rows:failureRows(failure),
      actionLabel:'Retry',
      actionAttrs:{'data-deliv-retry':retryKind}
    });
  }

  function markMissingFileRows(root: ParentNode, failedUrls: ReadonlySet<string>): void {
    root.querySelectorAll('tr.pkgmissing').forEach(row=>row.classList.remove('pkgmissing'));
    root.querySelectorAll('.pkgmissing-note').forEach(note=>note.remove());
    root.querySelectorAll('td.filescell a[href], .bomdrawer-links a[href]').forEach(anchor=>{
      if(!failedUrls.has(anchor.getAttribute('href')||'')) return;
      const row=anchor.closest('td.filescell') ? anchor.closest('tr') : null;
      if(row) row.classList.add('pkgmissing');
      const note=document.createElement('span');
      note.className='pkgmissing-note';
      note.textContent='not downloaded';
      if(anchor.parentElement) anchor.parentElement.appendChild(note);
    });
  }

  interface PackageReport { dataset: typeof PROJECT_STATE.DS; build: string; failures: FailureLike[]; stepNote: string }
  let packageReport: PackageReport | null=null;
  const packageBuild=(): Pick<PackageReport,'dataset'|'build'>=>({dataset:PROJECT_STATE.DS, build:currentBuildId()});

  function currentPackageReport(): PackageReport | null {
    const now=packageBuild();
    if(packageReport&&(packageReport.dataset!==now.dataset||packageReport.build!==now.build)) packageReport=null;
    return packageReport;
  }

  function renderFilesFailures(): void {
    const report=currentPackageReport();
    const failures=report ? report.failures : [];
    const body=$('delivBody');
    if(body) markMissingFileRows(body, new Set(failures.map(failure=>String(failure.url||''))));
    const host=$('filesFailures');
    if(!host) return;
    host.replaceChildren(...filesFailureLines(failures.length, report ? report.stepNote : ''));
  }

  function filesFailureLines(failedCount: number, stepNote: string): HTMLElement[] {
    return [
      ...(failedCount ? [textBlockEl('delivmiss', missingCountLine(failedCount))] : []),
      ...(stepNote ? [textBlockEl('delivmiss', stepNote)] : [])
    ];
  }

  function missingCountLine(count: number): string {
    return count===1
      ? 'One file could not be downloaded and is not in the zip.'
      : count+' files could not be downloaded and are not in the zip.';
  }

  function deliverablesModeKey(e: KeyboardEvent): ModeKeyResult {
    if(e.key==='Escape'){
      onDeliverablesEscape(api);
      return true;
    }
    return 'handled';
  }

  async function loadDeliverableItem(kind:'bom', url:string|undefined, force:boolean, owns:()=>boolean):Promise<BomSource>;
  async function loadDeliverableItem(kind:'preflight', url:string|undefined, force:boolean, owns:()=>boolean):Promise<Record<string,PreflightDocument>>;
  async function loadDeliverableItem(kind:'bom'|'preflight', url:string|undefined, force:boolean, owns:()=>boolean):Promise<BomSource|Record<string,PreflightDocument>> {
    if(!url){
      if(owns()) clearDelivFailure(kind);
      return kind==='bom' ? [] : {};
    }
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const deadline=new Promise<never>((_resolve,reject)=>{
      timer=setTimeout(()=>{
        reject(new Error('Request timed out after 30 seconds'));
        controller.abort();
      },30000);
    });
    const read=async()=>{
      const fetchImpl:typeof fetch=(path,options)=>fetch(path,{...options,...(force?{cache:'no-store' as const}:{}),signal:controller.signal});
      const r=await fetchData(url,fetchImpl);
      if(!r.ok){
        const err: ErrorWithStatus=new Error('HTTP '+r.status);
        err.status=r.status;
        throw err;
      }
      return r.json();
    };
    try{
      const j=await Promise.race([read(),deadline]);
      if(kind==='bom'){
        const problems=validateBomDocument(j);
        if(problems.length) throw documentRefusal(BOM_DOCUMENT_LABEL, url, problems);
        if(owns()) clearDelivFailure(kind);
        if(j&&typeof j==='object'&&!Array.isArray(j)&&'data' in j) return j as BomDocument;
        return (Array.isArray(j)?j:[]) as BomItem[];
      }
      if(owns()) clearDelivFailure(kind);
      return (j||{});
    }catch(e){
      if(owns()) setDelivFailure(kind, fetchFailure(kind, url, e));
      return kind==='bom' ? [] : {};
    }finally{
      clearTimeout(timer);
    }
  }

  async function loadPublished(force: boolean, owns: ()=>boolean): Promise<PublishedFilesDocument|null> {
    const base=String(PROJECT_STATE.DS?.base||'');
    if(!base) return null;
    const url=base+PUBLISHED_FILES_NAME;
    if(bundleLacksData(url)) return null;
    try{
      const fetchImpl:typeof fetch=(path,init)=>fetch(path,{...init,...(force?{cache:'no-store' as const}:{})});
      const response=await fetchData(url,fetchImpl);
      if(response.status===404) return null;
      if(!response.ok){
        const err: ErrorWithStatus=new Error('HTTP '+response.status);
        err.status=response.status;
        throw err;
      }
      const doc: unknown=await response.json();
      const problems=validatePublishedFiles(doc);
      if(problems.length) throw documentRefusal('published files', url, problems);
      return doc as PublishedFilesDocument;
    }catch(e){
      if(owns()) setDelivFailure('bom', fetchFailure('bom', url, e));
      return null;
    }
  }

  let delivPending:{dataset:typeof PROJECT_STATE.DS;key:string;promise:Promise<unknown>}|null=null;
  const delivSourceKey=()=>JSON.stringify(PROJECT_STATE.DS?.derivedPaths||{});
  async function loadDeliverables(opts: LoadDeliverablesOptions = {}): Promise<unknown> {
    const dataset=PROJECT_STATE.DS, key=delivSourceKey();
    while(delivPending&&delivPending.dataset===dataset&&delivPending.key===key){
      await delivPending.promise;
      if(PROJECT_STATE.DS!==dataset||delivSourceKey()!==key) return null;
      if(!opts.force&&BUILDER_DOCS_STATE._deliv) return BUILDER_DOCS_STATE._deliv;
    }
    if(BUILDER_DOCS_STATE._deliv && !opts.force) return BUILDER_DOCS_STATE._deliv;
    const paths={...dataset?.derivedPaths}, current=BUILDER_DOCS_STATE._deliv || {};
    const request={dataset,key,promise:Promise.resolve<unknown>(null)};
    delivPending=request;
    const owns=()=>delivPending===request&&PROJECT_STATE.DS===dataset&&delivSourceKey()===key;
    request.promise=(async()=>{
      const bomAndPublished=async(): Promise<[BomSource, PublishedFilesDocument|null]>=>{
        const bom=await loadDeliverableItem('bom',paths.bom,!!opts.force,owns);
        return [bom, await loadPublished(!!opts.force,owns)];
      };
      const [[bom,published],pf]=await Promise.all([
        opts.kind && opts.kind!=='bom' ? Promise.resolve<[BomSource, PublishedFilesDocument|null]>([current.bom||[], current.published??null]) : bomAndPublished(),
        opts.kind && opts.kind!=='preflight' ? Promise.resolve(current.preflight||{}) : loadDeliverableItem('preflight',paths.preflight,!!opts.force,owns)
      ]);
      if(!owns()) return null;
      setBuilderDocs('_deliv', {bom, preflight:pf, published, sourceFailed:hasDelivFailures(), failures:delivFailures()});
      return BUILDER_DOCS_STATE._deliv;
    })();
    try{ return await request.promise; }
    finally{ if(delivPending===request) delivPending=null; }
  }

  const kitCountText=(n: number): string=>n+' kit'+(n===1?'':'s');
  function countedParts(item: {quantity?: unknown; unit?: unknown}): number {
    return item.unit ? 0 : (Number(item.quantity)||0);
  }

  interface BomRowDetail { units: string[]; detail: BomDetail | null; name: string; inKit: boolean; index: number; origin: string; kitName: string; links: {label: string; url: string; meta: string}[] }
  const bomRows=new Map<string,BomRowDetail>();
  let openBomKey: string | null=null;
  let bomDisclosureHost: HTMLElement | null=null;
  let bomFresh=true;
  const NO_PREVIEW: BomPreviewIndex={ unitFor: ()=>[] };
  const BOM_LINK_MARK='<span class="bomlink" role="img" aria-label="Links inside"><svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6.6 9.4a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.9.9M9.4 6.6a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.9-.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>';
  const nameWithMark=(name: string, mark: string): string=>{
    const cut=name.trimEnd().search(/\S+$/);
    return cut>0 ? esc(name.slice(0,cut))+'<span class="bomtail">'+esc(name.slice(cut).trimEnd())+mark+'</span>' : '<span class="bomtail">'+esc(name)+mark+'</span>';
  };
  const BOM_3D_CUBE='<span class="bom3d" role="img" aria-label="3D view"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5z"/><path d="M2.5 5 8 8.2 13.5 5M8 8.2v6"/></svg></span>';

  let catalogue: CatalogueSnapshot | null=null;
  onContributorArrived(()=>{ if(SURFACES_STATE.delivOn&&BUILDER_DOCS_STATE._deliv){ buildBomTable(); buildFilesSection(); } });
  function askCatalogue(): void {
    void loadCatalogue().then(snapshot=>{
      if(!snapshot||JSON.stringify(snapshot)===JSON.stringify(catalogue)) return;
      catalogue=snapshot;
      if(SURFACES_STATE.delivOn&&BUILDER_DOCS_STATE._deliv) buildBomTable();
    }).catch(()=>{ });
  }

  function ownerProjectId(): string {
    return String(PROJECT_STATE.DS?.project||PROJECT_STATE.projKey||PROJECT_STATE.dsKey||'');
  }

  function bomPreviews(): BomPreviewIndex {
    if(!ST.renderer||document.body.classList.contains('bootfailed')) return NO_PREVIEW;
    try{ return bomPreviewIndex(); }
    catch(error){ console.warn('[bom details]', error); return NO_PREVIEW; }
  }

  function bomToggleFor(host: HTMLElement, key: string): HTMLButtonElement | null {
    for(const toggle of host.querySelectorAll<HTMLButtonElement>('button[data-bom-toggle]')){
      if(toggle.getAttribute('data-bom-toggle')===key) return toggle;
    }
    return null;
  }

  function bomDrawerOf(host: HTMLElement, key: string): Element | null {
    const next=bomToggleFor(host,key)?.closest('tr')?.nextElementSibling;
    return next&&next.classList.contains('bomdrawer') ? next : null;
  }

  function closeBomRow(host: HTMLElement, key: string): void {
    if(openBomKey===key) openBomKey=null;
    closeBomPreview();
    const toggle=bomToggleFor(host,key);
    if(!toggle) return;
    const drawer=bomDrawerOf(host,key);
    if(drawer&&document.activeElement&&drawer.contains(document.activeElement)) toggle.focus({preventScroll:true});
    if(drawer) drawer.remove();
    toggle.closest('tr')?.classList.remove('is-open');
    toggle.setAttribute('aria-expanded','false');
    toggle.removeAttribute('aria-controls');
  }

  function setBomRowOpen(host: HTMLElement, key: string, open: boolean, keepPlace=true): void {
    const toggle=bomToggleFor(host,key);
    const before=keepPlace&&toggle ? toggle.getBoundingClientRect().top : null;
    if(openBomKey!==null&&(open||openBomKey===key)) closeBomRow(host, openBomKey);
    const entry=bomRows.get(key), row=toggle?.closest('tr');
    if(open&&toggle&&entry&&row){
      host.querySelectorAll<HTMLDetailsElement>('details.bomkitlist[open]').forEach(kit=>{ if(!kit.contains(row)) kit.open=false; });
      const drawerId='bomdrawer-'+entry.index;
      row.insertAdjacentHTML('afterend', bomDrawerHtml({id:drawerId, labelId:toggle.id, name:entry.name, detail:entry.detail, preview:entry.units.length>0, inKit:entry.inKit, origin:entry.origin, kitName:entry.kitName, links:entry.links}));
      const drawerRow=row.nextElementSibling, report=currentPackageReport();
      if(drawerRow&&report) markMissingFileRows(drawerRow, new Set(report.failures.map(failure=>String(failure.url||''))));
      row.classList.add('is-open');
      toggle.setAttribute('aria-expanded','true');
      toggle.setAttribute('aria-controls',drawerId);
      openBomKey=key;
      const canvas=row.nextElementSibling?.querySelector('canvas.bomdrawer-canvas');
      if(canvas instanceof HTMLCanvasElement&&!openBomPreview(canvas, entry.units)){
        const box=canvas.parentElement;
        if(box) box.hidden=true;
      }
    }
    if(before!==null&&toggle&&toggle.isConnected){
      const scroller=host.closest<HTMLElement>('.builder-page'), moved=toggle.getBoundingClientRect().top-before;
      if(scroller&&Math.abs(moved)>0.5) scroller.scrollTop+=moved;
    }
  }

  function bindBomDisclosures(host: HTMLElement): void {
    if(bomDisclosureHost===host) return;
    bomDisclosureHost=host;
    host.addEventListener('click', event=>{
      const target=event.target instanceof Element ? event.target : null;
      const own=target ? target.closest('button[data-bom-toggle]') : null;
      const row=!own&&target&&!target.closest('a,button,input,select,textarea,summary') ? target.closest('tr') : null;
      const toggle=own||(row ? row.querySelector('button[data-bom-toggle]') : null);
      if(!(toggle instanceof HTMLButtonElement)||!host.contains(toggle)) return;
      setBomRowOpen(host, toggle.getAttribute('data-bom-toggle')||'', toggle.getAttribute('aria-expanded')!=='true');
    });
    host.addEventListener('toggle', event=>{
      const kit=event.target;
      if(!(kit instanceof HTMLDetailsElement)||!kit.classList.contains('bomkitlist')) return;
      const drawer=openBomKey!==null ? bomDrawerOf(host, openBomKey) : null;
      if(kit.open){
        host.querySelectorAll<HTMLDetailsElement>('details.bomkitlist[open]').forEach(other=>{ if(other!==kit) other.open=false; });
        if(openBomKey!==null&&!(drawer&&kit.contains(drawer))) closeBomRow(host, openBomKey);
      } else if(openBomKey!==null&&drawer&&kit.contains(drawer)) closeBomRow(host, openBomKey);
    }, true);
  }

  interface BomTableState { cats: Set<string>; kits: Set<string>; open: string | null; focus: string | null; focusKit: string | null }

  function bomTableState(host: HTMLElement): BomTableState {
    const active=document.activeElement;
    let focus: string | null=null, focusKit: string | null=null;
    if(active&&host.contains(active)){
      const toggle=active.closest('[data-bom-toggle]');
      if(toggle) focus=toggle.getAttribute('data-bom-toggle');
      else if(active.closest('tr.bomdrawer')) focus=openBomKey;
      else focusKit=active.closest('tr.bomkit')?.getAttribute('data-bom-key')??null;
    }
    return {
      cats:new Set([...host.querySelectorAll('details.bomcat[open]')].map(el=>el.getAttribute('data-bom-cat')||'')),
      kits:new Set([...host.querySelectorAll('details.bomkitlist[open]')].map(el=>el.closest('tr.bomkit')?.getAttribute('data-bom-key')||'')),
      open:openBomKey,
      focus,
      focusKit,
    };
  }

  function restoreBomTableState(host: HTMLElement, kept: BomTableState): void {
    host.querySelectorAll<HTMLDetailsElement>('details.bomcat').forEach(el=>{ if(kept.cats.has(el.getAttribute('data-bom-cat')||'')) el.open=true; });
    let kitSummary: HTMLElement | null=null;
    for(const row of host.querySelectorAll('tr.bomkit')){
      const key=row.getAttribute('data-bom-key')||'', kit=row.querySelector('details.bomkitlist');
      if(kit instanceof HTMLDetailsElement&&kept.kits.has(key)) kit.open=true;
      const summary=row.querySelector('summary');
      if(key===kept.focusKit&&summary instanceof HTMLElement) kitSummary=summary;
    }
    if(kept.open!==null&&bomRows.has(kept.open)) setBomRowOpen(host, kept.open, true, false);
    const toggle=kept.focus!==null ? bomToggleFor(host, kept.focus) : null;
    const refocus=toggle||kitSummary;
    if(refocus) refocus.focus({preventScroll:true});
  }

  let donorPick='';
  function appendBomDonorControl(note:HTMLElement): void {
    const donors=bomDonorOptions(), first=donors[0];
    if(!first) return;
    const chosen=bomDonorId(), on=donors.some(donor=>donor.id===chosen);
    if(on) donorPick=chosen;
    const control=document.createElement('div');
    control.id='bomDonorControl';
    const tick=document.createElement('label');
    tick.className='chrome-tick';
    const box=document.createElement('input'), mark=document.createElement('span');
    Object.assign(box,{type:'checkbox',id:'bomDonorChoice',className:'chrome-choice-native',checked:on});
    mark.className='chrome-choice-mark';
    mark.setAttribute('aria-hidden','true');
    tick.append(box,mark);
    const text=document.createElement('label');
    text.htmlFor=box.id;
    text.textContent='Reuse parts from my'+(donors.length===1?' '+first.label:'');
    control.append(tick,text);
    const select=donors.length>1?document.createElement('select'):null;
    if(select){
      select.id='bomDonorRevision';
      select.setAttribute('aria-label','Which printer');
      donors.forEach(donor=>select.add(new Option(donor.label,donor.id)));
      select.value=donors.some(donor=>donor.id===donorPick)?donorPick:first.id;
      control.append(select);
    }
    const apply=(focus:string)=>{
      donorPick=select?.value||first.id;
      setBomDonor(box.checked?donorPick:'');
      buildBomTable();
      $(focus)?.focus({preventScroll:true});
    };
    box.addEventListener('change',()=>apply(box.id));
    select?.addEventListener('change',()=>{ if(box.checked) apply(select.id); else donorPick=select.value; });
    [box,select].forEach(field=>{ if(field) field.disabled=ST._dlBusy; });
    if(on){
      const hint=document.createElement('p');
      hint.textContent='Check that the parts listed under Reused are available and in working condition.';
      control.append(hint);
    }
    note.append(control);
  }

  function buildBomTable(): void {
    const host=$('bomTable'), note=$('bomNote'), cnt=$('bomCount');
    if(!host) return;
    bindBomDisclosures(host);
    const kept=bomFresh ? null : bomTableState(host);
    bomFresh=false;
    if(openBomKey!==null) closeBomRow(host, openBomKey);
    closeBomPreview();
    bomRows.clear();
    const failure=getDelivFailure('bom');
    if(failure){
      host.replaceChildren(failureDetails({
        title:'Bill of materials unavailable',
        message:'The bill of materials could not be fetched.',
        failure,
        retryKind:'bom'
      }));
      if(cnt) cnt.textContent='';
      if(note) note.textContent='This list updates automatically from the parts in your selected configuration.';
      return;
    }
    const sections=bomSections(downloadBomRows());
    const cats=sections.flatMap(section=>section.categories) as BomCategory[];
    const nativeIssue=downloadBomIssue();
    if(nativeIssue){
      host.replaceChildren(actionDetailsEl({
        className:'deliv-failure',
        title:'BOM could not be generated',
        message:nativeIssue.message
      }));
      if(cnt) cnt.textContent='Needs attention';
      if(note) note.textContent='';
      return;
    }
    const id=currentBuildId(), preflight=BUILDER_DOCS_STATE._deliv?.preflight, mode=(preflight&&preflight[id]&&preflight[id].bom_mode)||'selected_config';
    const lines=cats.reduce((a,[,its])=>a+its.length,0), parts=cats.reduce((a,[,its])=>a+its.reduce((s,it)=>s+countedParts(it),0),0);
    const kitRows=cats.reduce((a,[,its])=>a+its.filter(it=>!!it.kit).length,0);
    const kits=cats.reduce((a,[,its])=>a+its.filter(it=>!!it.kit).reduce((s,it)=>s+(Number(it.quantity)||1),0),0);
    const looseLines=lines-kitRows, looseParts=parts-cats.reduce((a,[,its])=>a+its.filter(it=>!!it.kit).reduce((s,it)=>s+countedParts(it),0),0);
    if(cnt) cnt.textContent=looseLines+' distinct item'+(looseLines===1?'':'s')+' · '+looseParts+' part'+(looseParts===1?'':'s')+(kits?' · '+kits+' kit'+(kits===1?'':'s'):'');
    if(note) note.replaceChildren(htmlFragmentEl(mode==='supplemental'
      ? 'This dataset marks these rows as supplemental to the primary package.'
      : 'This list updates automatically from the parts in your selected configuration.'));
    if(note) appendBomDonorControl(note);
    const previews=bomPreviews(), owner=ownerProjectId();
    let drawers=0;
    const kitNames=new Map<string,string>();
    let scope='';
    const rowHtml=(it: BuilderBomItem, cat: string, kitId=''): string=>{
      const link=bomItemLinks(it).map(source=>'<a href="'+esc(source.url)+'" target="_blank" rel="noopener">'+esc(source.title||'Source')+EXTERNAL_MARK_HTML+'</a>').join(' ');
      const qty = it.quantity!=null ? (it.unit?it.quantity+' '+esc(it.unit):it.quantity+'x') : '';
      const perKit=it.perKit&&String(it.perKit)!==String(it.quantity) ? it.quantity+' used \u00b7 '+it.perKit+' in the kit' : '';
      const ordering=it.kit||it.donor ? null : partOrdering(String(it.name||''));
      const detail=[perKit,it.donor,orderHint(ordering,it.quantity),ordering?.spec,it.description,it.note].filter(Boolean).map(value=>esc(value)).join(' · ');
      const key=bomRowKey(scope+cat,it,kitId), name=itemDisplayName(cat,it.name);
      const tickText=String(name)+[it.perKit ? it.perKit+' per kit' : '',it.description,it.note].filter(Boolean).map(value=>String(value)).join(' - ');
      const info=bomDetail(catalogueRecordFor(catalogue, owner, it), it.kit ? it.name : name);
      if(it.kit){
        const members=it.kit.items as BuilderBomItem[];
        const held=members.reduce((a,member)=>a+countedParts(member),0);
        const listedIn=it.kit.id;
        kitNames.set(listedIn, it.name);
        return '<tr class="bomkit" data-bom-key="'+esc(key)+'"><td class="qty">'+qty+'</td><td colspan="2" data-tick="'+esc(it.name)+'"><details class="bomkitlist"><summary><span class="kitname">'+esc(it.name)+'</span>'
          +'<span class="kitcount">'+members.length+' distinct item'+(members.length===1?'':'s')+' · '+held+' part'+(held===1?'':'s')+'</span></summary>'
          +(info?bomKitProductHtml(info):'')
          +'<table class="bom"><tbody>'+members.map(member=>rowHtml(member,cat,listedIn)).join('')+'</tbody></table></details></td></tr>';
      }
      const units=previews.unitFor(it);
      const links=bomItemLinks(it);
      const opens=units.length>0||info!==null||links.length>0;
      if(opens) bomRows.set(key,{units,detail:info,name,inKit:kitId!=='',index:++drawers,origin:cats.length>1 ? categoryDisplayName(cat) : '',kitName:kitNames.get(kitId)||'',
        links:links.map(source=>({label:source.title||'Source', url:source.url, meta:''}))});
      const label=opens
        ? '<button type="button" class="bomtoggle" id="bomtoggle-'+drawers+'" aria-expanded="false" data-bom-toggle="'+esc(key)+'">'+(units.length ? BOM_3D_CUBE : '')+'<span class="bomname">'+(links.length ? nameWithMark(name, BOM_LINK_MARK) : esc(name))+'</span></button>'
        : esc(name);
      return '<tr'+(opens?' class="bomrow"':'')+'><td class="qty">'+qty+'</td><td data-tick="'+esc(tickText)+'">'+label+(detail?'<div class="delivnote">'+detail+'</div>':'')+'</td><td class="filescell">'+link+'</td></tr>';
    };
    const categoryHtml=([cat,its]: BomCategory): string=>{
      const q=its.reduce((a,it)=>a+countedParts(it),0);
      const allKits=its.length>0&&its.every(it=>!!it.kit);
      const count = cat==='CAD assembly (.STEP)' ? its.length+' assembl'+(its.length===1?'y':'ies')
        : allKits ? kitCountText(its.reduce((s,it)=>s+(Number(it.quantity)||1),0))
        : its.length+' distinct item'+(its.length===1?'':'s')+' · '+q+' part'+(q===1?'':'s');
      const body=bomShopGroups(its).map(([shop,list])=>(shop?'<tr class="bomshop"><th colspan="3" scope="colgroup">'+esc(shopDisplayName(shop))+'</th></tr>':'')
        +list.map(it=>rowHtml(it,cat)).join('')).join('');
      return '<details class="bomcat" data-bom-cat="'+esc(scope+cat)+'"><summary><span class="bcname">'+esc(categoryDisplayName(cat))+'</span><span class="bccount">'+count+'</span></summary><table class="bom"><tbody>'+body+'</tbody></table></details>';
    };
    host.replaceChildren(htmlFragmentEl(sections.map(section=>{
      scope=section.label?section.label+'|':'';
      const body=(section.categories as BomCategory[]).map(categoryHtml).join('');
      if(!section.label) return body;
      const items=section.categories.reduce((a,[,its])=>a+its.length,0);
      return '<section class="bompart"><h3 class="bompart-head"><span>'+esc(section.label)+'</span><span class="bccount">'+items+' distinct item'+(items===1?'':'s')+'</span></h3>'+body+'</section>';
    }).join('')));
    if(kept) restoreBomTableState(host, kept);
  }

  function buildPackageCard(): void {
    const list=$('pkgList'), cnt=$('pkgCount');
    if(!list) return;
    if(packageWithheld()){ list.replaceChildren(); if(cnt) cnt.textContent=''; return; }
    const plural=(n: number, word: string): string=>n+' '+word+(n===1?'':'s');
    const folders=new Map<string,number>();
    offeredFileParts().forEach(file=>{
      const folder=packageFolder(file);
      folders.set(folder, (folders.get(folder)||0)+1);
    });
    if(!currentPublishedBuild()) folders.set(PACKAGE_BOM_FOLDER, 1);
    generatedPackageFiles().forEach(file=>folders.set(file.folder, (folders.get(file.folder)||0)+1));
    const wholeBuild=offeredWholeBuild();
    if(wholeBuild) folders.set(STEP_FOLDER, (folders.get(STEP_FOLDER)||0)+1);
    const ordered=[...folders.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
    const report=currentPackageReport(), missing=new Map<string,number>();
    if(report){
      report.failures.forEach(failure=>{ const folder=packageFolder({category:String(failure.category||''), url:String(failure.url||''), published:failure.published===true, folder:String(failure.folder||'')}); missing.set(folder,(missing.get(folder)||0)+1); });
      if(wholeBuild&&report.stepNote) missing.set(STEP_FOLDER,(missing.get(STEP_FOLDER)||0)+1);
    }
    const folderNote=(folder: string, count: number): string=>
      wholeBuild&&folder===STEP_FOLDER ? (count===1 ? 'the whole build, one STEP file' : plural(count,'file')+', with the whole build') : plural(count,'file');
    const folderRow=(folder: string, count: number): string=>{
      const gone=Math.min(missing.get(folder)||0, count);
      const cls=gone===count ? ' pkgmissing' : '', note=!gone ? folderNote(folder,count) : gone===count ? 'not downloaded' : (count-gone)+' of '+plural(count,'file');
      return '<div class="pkgrow pkgfolder'+cls+'">'+FOLDER_MARK_HTML+esc(folder)+'<span>'+esc(note)+'</span></div>';
    };
    list.replaceChildren(htmlFragmentEl(
      '<div class="pkgrow">'+esc(PACKAGE_SHEET_NAME)+'<span>open this first</span></div>'
      +'<div class="pkgrow">checklist.js<span>the sheet\'s tick boxes</span></div>'
      +'<div class="pkgrow">'+esc(PACKAGE_NOTICE_NAME)+'<span>where the files come from, and their licences</span></div>'
      +ordered.map(([folder,count])=>folderRow(folder,count)).join('')));
    if(cnt) cnt.textContent=plural(ordered.filter(([folder,count])=>(missing.get(folder)||0)<count).length+3, 'item');
  }

  function showPackageOffer(held: boolean): void {
    const column=$('pkgCol');
    if(column) column.hidden=held;
  }

  function buildFilesSection(): void {
    const btn=$('dlPkg') as HTMLButtonElement | null;
    if(!btn) return;
    const held=packageWithheld();
    showPackageOffer(held);
    if(held) buildPackageCard();
    const failure=getDelivFailure('bom');
    if(failure){
      setPackageProgress(held?'':'Retry loading the bill of materials to prepare the package.', null, false, false, true);
      btn.disabled=true;
      onFilesSection(btn);
      renderFilesFailures();
      return;
    }
    const files=offeredFileParts();
    const nativeIssue=downloadBomIssue();
    if(nativeIssue){
      setPackageProgress(held?'':'Resolve the BOM issue before packaging files.', null);
      btn.disabled=true;
      onFilesSection(btn);
      renderFilesFailures();
      return;
    }
    buildPackageCard();
    const packable=files.length>0||offeredWholeBuild()||generatedPackageFiles().length>0;
    if(!ST._dlBusy) setPackageProgress(packable||held?'':'No linked files for this build.', null);
    btn.disabled=!packable||!!ST._dlBusy;
    onFilesSection(btn);
    renderFilesFailures();
  }

  function setPackageProgress(text: string, fraction: number | null, creep=false, warn=false, quiet=false): void {
    const prog=$('dlProg'), rail=$('dlRail');
    if(prog){ prog.textContent=text; prog.classList.toggle('warn', warn); prog.classList.toggle('quiet', quiet&&!warn); }
    if(!rail) return;
    if(fraction==null){ rail.hidden=true; rail.classList.remove('creep'); return; }
    const pct=Math.max(0, Math.min(1, fraction))*100;
    rail.hidden=false;
    rail.classList.toggle('creep', creep);
    rail.classList.toggle('warn', warn);
    rail.style.setProperty('--dl-progress', pct.toFixed(2)+'%');
    rail.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  const DL_LIB=0.05, DL_STEP_TO=0.7, DL_FETCH_TO=0.82, DL_ZIP_CREEP=0.985;
  const STEP_FOLDER='CAD';

  const SHEET_REWORDS: ReadonlyArray<readonly [string,string]>=[
    ['This list updates automatically from the parts in your selected configuration.',
     'Every part this configuration resolved to, as it stood when this sheet was made.']
  ];

  interface SheetSnapshot {
    readonly stylesheetHrefs: readonly string[];
    readonly head: HTMLElement | null;
    readonly body: HTMLElement | null;
    readonly strip: HTMLElement | null;
    readonly mark: HTMLElement | null;
    readonly lockupId: string;
    readonly lockupHref: string;
    readonly thumbShot: string;
    readonly thumbFallbackUrl: string;
    readonly projectLabel: string;
    readonly buildName: string;
    readonly buildId: string;
  }

  interface BuildSnapshot {
    readonly dataset: typeof PROJECT_STATE.DS;
    readonly datasetKey: string;
    readonly projectLabel: string;
    readonly buildId: string;
    readonly stem: string;
    readonly rows: readonly DeliveryFileRow[];
    readonly wholeBuild: boolean;
    readonly generated: readonly ReturnType<typeof generatedPackageFiles>[number][];
    readonly bomCsvText: string;
    readonly published: boolean;
    readonly noticeText: string;
    readonly publicLink: string;
    readonly stepFileName: string;
    readonly stepContext: StepAssemblyContext | null;
    readonly zipFileName: string;
    readonly sheet: SheetSnapshot;
  }

  function captureSheetSnapshot(label: string, activeBuildId: string): SheetSnapshot {
    const stylesheetHrefs=[...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
      .filter(el=>{ try{ return new URL(el.href, location.href).origin===location.origin; }catch(_){ return false; } })
      .map(el=>el.href);
    const lift=(id: string): HTMLElement | null=>{
      const el=$(id);
      return el ? el.cloneNode(true) as HTMLElement : null;
    };
    const head=lift('delivHd');
    const crumbs=head&&head.querySelector('.crumbs');
    if(crumbs) crumbs.remove();
    const body=lift('delivBody');
    const side=body&&body.querySelector('.delivcol-side');
    if(side) side.remove();
    const strip=lift('delivChoiceStrip');
    const live=$('delivTop')?.querySelector<HTMLElement>('.lockup-baked');
    const mark=live ? live.cloneNode(true) as HTMLElement : null;
    const art=live?.querySelector<HTMLElement>('.lockup[data-lockup]');
    const lockupId=art?.dataset.lockup||'';
    const lockupHref=art&&typeof getComputedStyle==='function' ? (/^url\("(.+)"\)$/.exec(getComputedStyle(art).backgroundImage)?.[1]||'') : '';
    const thumbShot=(()=>{ try{ return captureBuildThumb(); }catch(_){ return ''; } })();
    const ds=String(PROJECT_STATE.dsKey||PROJECT_STATE.projKey||'');
    const base=DATASETS[ds]&&String(DATASETS[ds].base||'').replace(/\/?$/, '/');
    const thumbFallbackUrl=base ? thumbnailUrl(base, (SETTINGS_STATE.BUILDER_SETTINGS&&SETTINGS_STATE.BUILDER_SETTINGS._rev)||0) : '';
    return Object.freeze({
      stylesheetHrefs:Object.freeze(stylesheetHrefs), head, body, strip, mark, lockupId, lockupHref,
      thumbShot, thumbFallbackUrl, projectLabel:label, buildName:buildName(), buildId:activeBuildId
    });
  }

  function captureBuildSnapshot(): BuildSnapshot | null {
    const rows=(offeredFileParts() as DeliveryFileRow[]).map(row=>({...row}));
    const wholeBuild=offeredWholeBuild();
    const generated=packageWithheld() ? [] : generatedPackageFiles().map(file=>({...file}));
    if(!rows.length&&!wholeBuild&&!generated.length) return null;
    const dataset=PROJECT_STATE.DS;
    const datasetKey=String(PROJECT_STATE.dsKey||'');
    const label=projectLabel();
    const buildId=currentBuildId();
    const stem=buildDownloadStem();
    const stepFileName=stem+'.step';
    const stepContext=wholeBuild ? captureStepAssemblyContext({fileName:stepFileName}) : null;
    const source=datasetKey ? DATASETS[datasetKey] : undefined;
    return Object.freeze({
      dataset, datasetKey, projectLabel:label, buildId, stem,
      rows:Object.freeze(rows), wholeBuild, generated:Object.freeze(generated),
      bomCsvText:bomCsv(),
      published:!!currentPublishedBuild(),
      noticeText:packageNoticeText({label, repo:source&&source.repo, repoLicense:source&&source.repoLicense}, rows.map(row=>row.url)),
      publicLink:publicBuildLink(),
      stepFileName,
      stepContext,
      zipFileName:stem+'-files.zip',
      sheet:captureSheetSnapshot(label, buildId)
    });
  }

  async function packagePageHtml(sheet: SheetSnapshot, link: string, qrSvg: string, checklist: string,
                                 failedUrls: ReadonlySet<string> = new Set(), stepNote=''): Promise<string> {
    const css=(await Promise.all(sheet.stylesheetHrefs.map(href=>
      fetch(href).then(r=>r.ok?r.text():'').catch(()=>'')))).join('\n');
    const head=sheet.head, body=sheet.body, strip=sheet.strip, mark=sheet.mark;
    const markCss=await (async ()=>{
      const svg=sheet.lockupHref ? await fetch(sheet.lockupHref).then(r=>r.ok?r.text():'').catch(()=>'') : '';
      if(!svg) return '';
      return '.lockup[data-lockup="'+sheet.lockupId+'"]{background-image:url("data:image/svg+xml;utf8,'
        +encodeURIComponent(svg)+'")}';
    })();
    if(mark&&!markCss) mark.remove();
    const proj=document.createElement('div');
    proj.className='pkgproj';
    const projTitle=document.createElement('h1');
    projTitle.className='pkgproj-title';
    projTitle.textContent=sheet.projectLabel;
    proj.appendChild(projTitle);
    const thumbData=sheet.thumbShot||await (async ()=>{
      try{
        if(!sheet.thumbFallbackUrl) return '';
        const res=await fetch(sheet.thumbFallbackUrl);
        if(!res.ok) return '';
        const blob=await res.blob();
        return await new Promise<string>(resolve=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(String((reader.result as string|null)||''));
          reader.onerror=()=>resolve('');
          reader.readAsDataURL(blob);
        });
      }catch(_){ return ''; }
    })();
    if(thumbData){
      const cover=document.createElement('div');
      cover.className='cover stagecover';
      const img=document.createElement('img');
      img.className='project-thumb';
      img.src=thumbData;
      img.alt='';
      cover.appendChild(img);
      proj.appendChild(cover);
    }
    const share=document.createElement('div');
    share.className='pkgshare';
    const qrHost=document.createElement('div');
    qrHost.className='qrcard';
    if(qrSvg) qrHost.innerHTML=qrSvg;
    const linkHost=document.createElement('a');
    linkHost.className='qrlink';
    linkHost.href=link;
    linkHost.textContent=link;
    const copy=document.createElement('button');
    copy.type='button';
    copy.className='dbtn pkgcopy';
    copy.textContent='Copy link';
    copy.dataset.copy=link;
    if(mark&&markCss) share.appendChild(mark);
    const top=document.createElement('div');
    top.className='pkgtop surface-card';
    const way=document.createElement('div');
    way.className='pkgway';
    if(qrSvg) way.appendChild(qrHost);
    way.appendChild(linkHost);
    way.appendChild(copy);
    top.appendChild(proj);
    top.appendChild(way);
    share.appendChild(top);
    [head, body].forEach(root=>{
      if(!root) return;
      root.querySelectorAll('.action-details').forEach(panel=>panel.remove());
      root.querySelector('#bomDonorControl')?.remove();
      stripBomDetails(root);
      markMissingFileRows(root, failedUrls);
      const bomSec=root.querySelector('#bomSec');
      const lines=filesFailureLines(failedUrls.size, stepNote);
      if(bomSec&&lines.length){ const missHost=document.createElement('div'); missHost.id='filesFailures'; missHost.replaceChildren(...lines); bomSec.appendChild(missHost); }
      root.querySelectorAll('.delivnote').forEach(noteEl=>{
        const live=(noteEl.textContent||'').trim();
        const swap=SHEET_REWORDS.find(([from])=>from===live);
        if(swap) noteEl.textContent=swap[1];
      });
    });
    const out=(el: HTMLElement | null): string=>el?el.outerHTML:'';
    const title=[sheet.projectLabel, sheet.buildName].filter(Boolean).join(' | ')||THEME.prefix||THEME.name;
    return '<!doctype html>\n<html lang="en" class="dev-pointer pkgsheet">'
      +'<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      +'<title>'+esc(title)+'</title><style>'+css+'\n'
      +markCss
      +'</style></head>'
      +'<body class="m-ui-root deliv"'
      +(sheet.buildId?' data-package-build="'+esc(sheet.buildId)+'"':'')+'>'
      +'<div class="app"><div class="stage">'
      +'<div id="delivPanel" class="builder-page">'
      +out(share)+out(head)+out(strip)+out(body)
      +'</div></div></div>'
      +'<script>document.querySelectorAll("[data-copy]").forEach(function(b){'
      +'b.addEventListener("click",function(){var t=b.getAttribute("data-copy");'
      +'var say=function(ok){var o=b.textContent;b.textContent=ok?"Copied \\u2713":"Copy failed";'
      +'setTimeout(function(){b.textContent=o;},1400);};'
      +'if(navigator.clipboard&&navigator.clipboard.writeText){'
      +'navigator.clipboard.writeText(t).then(function(){say(true);},function(){say(false);});return;}'
      +'try{window.prompt("Copy this link:",t);say(true);}catch(e){say(false);}});});<\/script>'
      +(checklist?'<script src="checklist.js"><\/script>':'')
      +'</body></html>\n';
  }

  function publicBuildLink(): string {
    try{
      const here=new URL(shareLink(false, {view:'builder'}));
      if(here.protocol==='https:'&&!isLocalHost(here.hostname)) return here.toString();
      const home=new URL(THEME.publicOrigin);
      home.pathname=here.pathname; home.search=here.search; home.hash=here.hash;
      return home.toString();
    }catch(_){ return ''; }
  }

  async function downloadPackage(): Promise<void> {
    if(ST._dlBusy) return;
    const snapshot=captureBuildSnapshot();
    if(!snapshot) return;
    const btn=$('dlPkg') as HTMLButtonElement | null;
    const setP=(text: string, fraction: number | null = null, creep=false, warn=false): void=>setPackageProgress(text, fraction, creep, warn);
    const {rows, wholeBuild, generated}=snapshot;
    ST._dlBusy=true;
    if(btn) btn.disabled=true;
    const donorFields=document.querySelectorAll<HTMLInputElement|HTMLSelectElement>('#bomDonorControl :is(input,select)');
    donorFields.forEach(field=>{ field.disabled=true; });
    const restoreControls=()=>{
      if(btn) btn.disabled=false;
      ST._dlBusy=false;
      donorFields.forEach(field=>{ field.disabled=false; });
    };
    setP('Preparing the package…', DL_LIB);
    let JSZip: ZipConstructor;
    try{
      const moduleBoundary=await import('../assets/vendor/jszip-3.10.1.mjs') as {default?: ZipConstructor} & Partial<ZipConstructor>;
      JSZip=moduleBoundary.default || moduleBoundary as ZipConstructor;
    }
    catch{ setP('The package could not be prepared. Check the connection and press Download package again.', null, false, true); restoreControls(); return; }
    try{
      const zip=new JSZip();
      const fetchFrom=wholeBuild ? DL_STEP_TO : DL_LIB;
      let stepNote='', stepMade=false;
      if(wholeBuild){
        try{
          const made=await assembleBuildStep(
            progress=>setP(progress.text+'…', DL_LIB+(DL_STEP_TO-DL_LIB)*progress.fraction),
            {fileName:snapshot.stepFileName, snapshot:snapshot.stepContext}
          );
          zip.folder(STEP_FOLDER).file(made.fileName, made.step.slice().buffer);
          stepMade=true;
        }catch(error){
          console.error('[package] the whole-build STEP could not be made',error);
          stepNote='The whole-build STEP could not be made, so it is not in the zip. '+stepFailureReason(error);
        }
      }
      const folderFor=(row: DeliveryFileRow): ZipFolder=>zip.folder(packageFolder(row));
      const failed: FailureLike[]=[]; let done=0; const total=rows.length, CONC=3, TIMEOUT=30000;
      const bases=new Map<string,Promise<ArrayBuffer>>();
      const baseOf=(url: string, signal: AbortSignal): Promise<ArrayBuffer>=>{
        let got=bases.get(url);
        if(!got){
          got=fetch(rawFileUrl(url),{signal}).then(resp=>{
            if(!resp.ok){ const err: ErrorWithStatus=new Error('HTTP '+resp.status); err.status=resp.status; throw err; }
            return resp.arrayBuffer();
          });
          bases.set(url,got);
        }
        return got;
      };
      const fetchOne=async (row: DeliveryFileRow): Promise<void>=>{
        const ctrl=new AbortController(), to=setTimeout(()=>ctrl.abort(),TIMEOUT);
        const made=(row as {generate?: {base:string;axis:number;cuts:number[];deltaMm:number}}).generate;
        if(made){
          try{
            const base=readStl(await baseOf(made.base, ctrl.signal));
            folderFor(row).file(packagedFileName(row), writeStl(stretchTriangles(base, made.axis, made.cuts, made.deltaMm), THEME.name+': '+String(row.name||'')).slice().buffer);
          }
          catch(e){ failed.push(Object.assign(fetchFailure('file', row.url, e), {name:row.name||fileName(row.url), category:row.category||''})); }
          finally{ clearTimeout(to); done++; setP('Fetching the files · '+done+' of '+total+'…', fetchFrom+(DL_FETCH_TO-fetchFrom)*(done/total)); }
          return;
        }
        try{
          const resp=await fetch(rawFileUrl(row.url),{signal:ctrl.signal});
          if(!resp.ok){
            const err: ErrorWithStatus=new Error('HTTP '+resp.status);
            err.status=resp.status;
            throw err;
          }
          folderFor(row).file(packagedFileName(row), await resp.arrayBuffer());
        }
        catch(e){ failed.push(Object.assign(fetchFailure('file', row.url, e), {name:row.name||fileName(row.url), category:row.category||'', ...((row as {published?: unknown}).published ? {published:true, folder:String((row as {folder?: unknown}).folder||'')} : {})})); }
        finally{ clearTimeout(to); done++; setP('Fetching the files · '+done+' of '+total+'…', fetchFrom+(DL_FETCH_TO-fetchFrom)*(done/total)); }
      };
      for(let i=0;i<rows.length;i+=CONC) await Promise.all(rows.slice(i,i+CONC).map(fetchOne));
      if(!snapshot.published) zip.file(PACKAGE_BOM_FOLDER+'/'+PACKAGE_BOM_NAME, snapshot.bomCsvText);
      zip.file(PACKAGE_NOTICE_NAME, snapshot.noticeText);
      generated.forEach(file=>zip.folder(file.folder).file(file.name, file.text));
      const link=snapshot.publicLink;
      const qrSvg=link ? await genQrSvg(link).catch(()=>'') : '';
      const checklist=await fetch(runtimeResourceURL('assets/package/checklist.js'))
        .then(r=>r.ok?r.text():'').catch(()=>'');
      if(checklist) zip.file('checklist.js', checklist);
      const failedUrls=new Set(failed.map(miss=>String(miss.url||'')));
      zip.file(PACKAGE_SHEET_NAME, await packagePageHtml(snapshot.sheet, link, qrSvg, checklist, failedUrls, stepNote));
      setP('Packing the files…', DL_ZIP_CREEP, true);
      const blob=await zip.generateAsync({type:'blob'});
      clickDownloadBlob(blob, snapshot.zipFileName);
      const count=(total-failed.length)+(stepMade?1:0)+generated.length;
      const missing=failed.length;
      setP('Downloaded \u00b7 the build sheet, the BOM and '+count+' file'+(count===1?'':'s')+'.', 1, false, missing>0);
      packageReport={dataset:snapshot.dataset, build:snapshot.buildId, failures:failed, stepNote};
      renderFilesFailures();
      buildPackageCard();
    }catch(e){ setP('The download did not finish ('+errorMessage(e)+'). Press Download package to try again.', null, false, true); }
    finally{ restoreControls(); }
  }

  async function retryDeliverable(kind: 'bom' | 'preflight'): Promise<void> {
    const host=kind==='bom' ? $('bomTable') : $('preflightList');
    if(host) host.replaceChildren(textBlockEl('delivnote', 'Retrying the '+(kind==='bom'?'BOM':'checks')+'…'));
    await loadDeliverables({force:true, kind});
    buildBomTable();
    buildPreflight();
    buildFilesSection();
    if(SURFACES_STATE.builderOn) buildBuildTiles();
  }

  function bindResilienceActions(): void {
    const root=document.body as HTMLBodyElement & {_builderResilienceBound?: boolean};
    if(!root || root._builderResilienceBound) return;
    root._builderResilienceBound=true;
    root.addEventListener('click', e=>{
      const target=e.target instanceof Element ? e.target : null;
      const retry=target&&target.closest('[data-deliv-retry]');
      if(retry){
        e.preventDefault();
        const kind=retry.getAttribute('data-deliv-retry');
        if(kind==='bom'||kind==='preflight') void retryDeliverable(kind);
        return;
      }
    });
  }

  function preflightCopyId(buildId: string, section: PreflightSection): string {
    const sid=String(section&&section.id||section&&section.title||'section').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'section';
    return 'preflight.'+String(buildId||'build')+'.'+sid;
  }

  function buildPreflight(): void {
    const host=$('preflightList'); if(!host) return;
    const failure=getDelivFailure('preflight');
    if(failure){
      host.replaceChildren(failureDetails({
        title:'Prepare checks source unavailable',
        message:'The preflight checklist could not be fetched.',
        failure,
        retryKind:'preflight'
      }));
      return;
    }
    const id=currentBuildId();
    const e=BUILDER_DOCS_STATE._deliv&&BUILDER_DOCS_STATE._deliv.preflight&&BUILDER_DOCS_STATE._deliv.preflight[id], pf: PreflightSection[]=(e&&e.preflight)||[];
    if(!pf.length){ host.replaceChildren(textBlockEl('delivnote', 'Prepare checks unavailable for this build.')); return; }
    host.replaceChildren(htmlFragmentEl(pf.map(s=>{
      const note=copyText(preflightCopyId(id, s), 'note', '');
      return '<div class="preflight-sec"><div class="pft">'+esc(s.title||'')+'</div><ul>'+(s.items||[]).map(i=>'<li><i class="tick" aria-hidden="true"></i><span>'+esc(monoTerms(i))+'</span></li>').join('')+'</ul>'+(note?'<div class="delivnote">'+esc(note)+'</div>':'')+'</div>';
    }).join('')));
  }

  function enterDeliverables(): void {
    if(!deliverables()){
      if(!SURFACES_STATE.builderOn) enterBuilder();
      return;
    }
    bindResilienceActions();
    supersedeRoute();
    exitBuilder();
    setSurfaces('guideOn', false);
    setSurfaces('delivOn', true);
    markDownloadOpened();
    enterSurface('deliverables', deliverablesModeKey);
    bomFresh=true;
    askCatalogue();
    const activePhase=projectSurfacePhase('builder.download');
    setProjectJourney(activePhase);
    renderBuildChoiceStrip('delivChoiceStrip');
    const dn=$('delivName'); if(dn) dn.textContent=buildName();
    const deliverableIntro=()=>packageWithheld()
      ? copyText('builder.page.download-bom', 'intro', 'The parts list for your selected configuration.')
      : 'Everything your configuration needs, generated from the resolved build.';
    setPageIntro('delivHd', activePhase||'Download', deliverableIntro());
    if(options.showDeliverablesCrumbs ? options.showDeliverablesCrumbs() : true){
      setCrumbs('delivHd', [
        {label:'All projects', onClick:gotoProjects, to:'projects'},
        {label:projectLabel(), onClick:()=>{ exitDeliverables(); histPush('builder'); }, to:'builder'},
        {label:'Download'}
      ]);
    }
    if(BUILDER_DOCS_STATE._deliv&&BUILDER_DOCS_STATE._deliv.sourceFailed) setBuilderDocs('_deliv', null);
    if(!BUILDER_DOCS_STATE._deliv){ const bt=$('bomTable'), pf=$('preflightList'); if(bt) bt.replaceChildren(textBlockEl('delivnote', 'Loading the bill of materials…')); if(pf) pf.textContent='';
      const pl=$('pkgList'), dl=$('dlPkg') as HTMLButtonElement | null;
      if(pl) pl.replaceChildren();
      const pc=$('pkgCount'); if(pc) pc.textContent='';
      if(dl){ dl.disabled=true; setPackageProgress('The package opens once the bill of materials has loaded.', null, false, false, true); } }
    setDocTitle();
    ST._delivTileLoadFailed=false;
    void loadDeliverables().then(()=>{ if(SURFACES_STATE.delivOn){
      buildBomTable(); buildPreflight(); buildFilesSection();
      const phase=projectSurfacePhase('builder.download');
      setProjectJourney(phase);
      setPageIntro('delivHd', phase||'Download', deliverableIntro());
    } });
  }

  function exitDeliverables(): void {
    if(!SURFACES_STATE.delivOn) return;
    closeBomPreview();
    exitSurface('deliverables');
    enterBuilder();
  }
  Object.assign(R, { loadDeliverables, countedParts, buildBomTable, buildFilesSection, downloadPackage, bindResilienceActions, preflightCopyId, buildPreflight, enterDeliverables, exitDeliverables });
  return () => { ({ options, $, enterSurface, exitSurface, captureBuildThumb, setDocTitle, buildName, projectLabel, onFilesSection,
    onDeliverablesEscape, packageWithheld, offeredFileParts, offeredWholeBuild, deliverables, api, setCrumbs, setProjectJourney,
    renderBuildChoiceStrip, enterBuilder, exitBuilder, buildBuildTiles, markDownloadOpened, histPush, gotoProjects } = R); };
}
