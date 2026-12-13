import { THEME } from '../core/theme.js';
import { builderShellHTML } from './shell.js';
import { bomCsv } from '../core/bom.js';
import { formatBuilderHash, readBuilderRoute, routeConfigCode } from '../core/builder-route.js';
import { applyCfgCode, defCfg, normalizeCfg } from '../core/config-resolve.js';
import { buildConfigPanel } from '../core/config-ui.js';
import { fetchData, readJsonSnapshot, runtimeResourceURL } from '../core/data-transport.js';
import { documentRefusal } from '../core/doc-check.js';
import { downloadPagePath, downloadPageProblems } from '../core/download-page.js';
import type { DownloadFile, DownloadPage } from '../core/download-page.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument } from '../core/matrix-document.js';
import type { MatrixDocument } from '../core/matrix-document.js';
import { setPartNames } from '../core/part-names.js';
import { DOWNLOAD_MARK_HTML, clickDownloadBlob, mountShellHTML, setCrumbs, setJourney, setPageIntro } from '../core/primitives.js';
import { leaveForProjects, projectsHomeAddress } from '../core/projects-home.js';
import { enterMode, enterSurfaceMode, exitSurfaceMode, handleModeKey, initAppControl } from '../core/app-control.js';
import type { BuilderCopyDocument } from '../core/builder-copy.js';
import { setBuilderDocs } from '../core/state-builder-docs.js';
import { setConfiguration } from '../core/state-configuration.js';
import { setMatrix } from '../core/state-matrix.js';
import { setProject } from '../core/state-project.js';
import { cfgCode, esc } from '../core/util.js';
import { installAppHeight } from '../core/viewport.js';
import { CONFIGURE_START_NOTE } from './configure-tile.js';
import { createReaderSurfaces } from './reader-surfaces.js';
import type { ModeKeyResult, ReaderSurfaceId } from './reader-surfaces.js';

const PAGE_LABEL='Download page';
const homeAddress=():string|undefined=>{ try{ return projectsHomeAddress()||undefined; }catch(_){ return undefined; } };
const fileSize=(bytes:number):string=>bytes<1024?bytes+' B':bytes<1048576?Math.round(bytes/1024)+' kB':(bytes/1048576).toFixed(1)+' MB';
const fileStem=(text:string):string=>text.trim().replace(/[^A-Za-z0-9]+/g,'_').replace(/^_+|_+$/g,'');

async function loadPage(project:string):Promise<DownloadPage>{
  const path=downloadPagePath(project), response=await fetchData(path);
  if(!response.ok) throw new Error(PAGE_LABEL+' HTTP '+response.status);
  const fetched:unknown=await readJsonSnapshot(response);
  const problems=downloadPageProblems(fetched,project);
  if(problems.length) throw documentRefusal(PAGE_LABEL,path,problems);
  return fetched as DownloadPage;
}

function filesPanel(files:DownloadFile[]):HTMLElement{
  const card=document.createElement('section');
  card.className='dlcard surface-card';
  card.innerHTML='<h2 class="dlh">Download</h2>'+files.map(file=>{
    const base=file.path.slice(file.path.lastIndexOf('/')+1);
    return '<div class="dlfile"><a class="dlget btn primary" href="'+esc(runtimeResourceURL(file.path))+'" download="'+esc(base)+'">'+esc(file.name)+'</a>'
      +'<p class="dlnote">'+esc(base)+', '+fileSize(file.bytes)+(file.note?'. '+esc(file.note):'')+'</p>'
      +'<p class="dlsum">SHA-256 <code>'+esc(file.sha256)+'</code></p></div>';
  }).join('');
  return card;
}

function notesPanel(page:DownloadPage):HTMLElement|null{
  const sections=page.sections||[], links=page.links||[];
  if(!sections.length&&!links.length) return null;
  const card=document.createElement('section');
  card.className='dlcard dlnotes surface-card';
  card.innerHTML=sections.map(section=>'<h3 class="dlh3">'+esc(section.title)+'</h3><ul>'+section.lines.map(line=>'<li>'+esc(line)+'</li>').join('')+'</ul>').join('')
    +(links.length?'<h3 class="dlh3">Related</h3><ul>'+links.map(link=>'<li><a href="'+esc(link.href)+'">'+esc(link.label)+'</a>'+(link.note?': '+esc(link.note):'')+'</li>').join('')+'</ul>':'');
  return card;
}

function showFiles(page:DownloadPage):void{
  document.body.classList.add('builder','preconfig');
  enterMode('builder',{onKey:()=>'handled'});
  const about=document.getElementById('aboutOpen');
  (about?.closest('.island-corner')||about)?.remove();
  setPageIntro('buildHd','Download',page.intro||'');
  setCrumbs('buildHd',[{label:'All projects',onClick:()=>leaveForProjects(),href:homeAddress()},{label:page.label}]);
  setJourney('Download',['Download']);
  const layout=document.createElement('div'), stage=document.createElement('div');
  layout.className='dlpage dlpage-plain';
  stage.className='dlstage';
  stage.replaceChildren(...[page.files?.length?filesPanel(page.files):null,notesPanel(page)].filter((panel):panel is HTMLElement=>!!panel));
  layout.appendChild(stage);
  document.getElementById('buildTiles')?.replaceChildren(layout);
}

function showConfigured(project:string,page:DownloadPage,configure:NonNullable<DownloadPage['configure']>):void{
  const problems=validateMatrixDocument(configure.matrix);
  if(problems.length) throw documentRefusal(MATRIX_DOCUMENT_LABEL,downloadPagePath(project),problems);
  setMatrix('MAT',configure.matrix as MatrixDocument);
  setConfiguration('treeCfg',defCfg());
  normalizeCfg();
  const code=routeConfigCode();
  if(code) applyCfgCode(code);
  setConfiguration('configured',true);
  setPartNames(configure.partNames);
  const copy=(configure.copy as BuilderCopyDocument|undefined)||{version:1,_rev:0,records:{}};
  setBuilderDocs('BUILDER_COPY',page.intro?{...copy,records:{...copy.records,'builder.page.download-bom':{...copy.records['builder.page.download-bom'],intro:page.intro}}}:copy);
  setBuilderDocs('_deliv',{bom:configure.bom as never,preflight:{},sourceFailed:false,failures:{}});
  const classes:Record<ReaderSurfaceId,string>={builder:'builder',guide:'guide',intro:'intro',config:'config',deliverables:'deliv',about:'about',primer:'primer','builder-preview':'preview'};
  const surfaces=createReaderSurfaces({
    $:id=>document.getElementById(id),
    enterSurface:(id,onKey:(event:KeyboardEvent)=>ModeKeyResult)=>{ enterSurfaceMode(id,[id],{classes:[classes[id]],onKey:event=>{ const result=onKey(event); return result==='handled'?{preventDefault:false,stopPropagation:false}:result; }}); },
    exitSurface:id=>{ exitSurfaceMode(id,{className:classes[id]}); },
    historyEnabled:false,
    projectLabel:()=>page.label,
    setDocTitle:()=>{ document.title=page.label+' | '+THEME.name; },
    deliverablesEnabled:()=>true,
    packageWithheld:()=>true,
    showDeliverablesCrumbs:()=>false,
    onDeliverablesEscape:()=>leaveForProjects(),
  });
  document.getElementById('pkgCol')?.remove();
  const column=document.createElement('div'), card=document.createElement('section'), options=document.getElementById('cfgSel');
  column.className='delivcol delivcol-side';
  card.className='delivsec';
  card.id='cfgSec';
  card.innerHTML='<div class="delivhead"><h3>Configure your build</h3><div class="delivnote">'+esc(CONFIGURE_START_NOTE)+'</div></div>';
  if(!options) throw new Error('The Configure options host is missing');
  card.appendChild(options);
  const csv=document.createElement('button');
  csv.type='button';
  csv.className='cfgdone is-lit';
  csv.id='dlBom';
  csv.innerHTML='Download BOM (.csv)'+DOWNLOAD_MARK_HTML;
  csv.onclick=()=>{
    const chosen=cfgCode();
    clickDownloadBlob(new Blob([bomCsv()],{type:'text/csv;charset=utf-8'}),(fileStem(page.label)||fileStem(project)||'build')+(chosen?'-'+chosen:'')+'-BOM.csv');
  };
  card.appendChild(csv);
  column.appendChild(card);
  if(page.files?.length) column.appendChild(filesPanel(page.files));
  const notes=notesPanel(page);
  if(notes) column.appendChild(notes);
  document.getElementById('delivBody')?.appendChild(column);
  surfaces.enterDeliverables();
  setCrumbs('delivHd',[{label:'All projects',onClick:()=>leaveForProjects(),href:homeAddress()},{label:page.label}]);
  const syncUrl=():void=>{
    const url=new URL(location.href);
    url.hash=formatBuilderHash({project,code:cfgCode(),view:'deliv'});
    history.replaceState(history.state,'',url.toString());
  };
  const counted=():void=>{ surfaces.renderBuildChoiceStrip('delivChoiceStrip'); surfaces.buildBomTable(); };
  const rerender=():void=>{ buildConfigPanel({target:options,titleTarget:false,rerender,preview:counted,syncUrl}); };
  rerender();
}

export async function bootDownloads(project:string):Promise<void>{
  const page=await loadPage(project), configure=page.configure;
  setProject('projKey',project);
  setProject('dsKey',project);
  mountShellHTML(builderShellHTML());
  document.body.classList.add('bootgate');
  installAppHeight();
  initAppControl();
  document.addEventListener('keydown',event=>{ handleModeKey(event); });
  document.title=page.label+' | '+THEME.name;
  if(configure) showConfigured(project,page,configure);
  else showFiles(page);
  const opened=JSON.stringify({...readBuilderRoute(location),code:'',view:''});
  window.addEventListener('hashchange',()=>{ if(JSON.stringify({...readBuilderRoute(location),code:'',view:''})!==opened) location.reload(); });
  document.body.classList.add('booted');
  document.getElementById('loadOverlay')?.remove();
}
