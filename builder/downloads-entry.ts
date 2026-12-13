import { THEME } from '../core/theme.js';
import { builderShellHTML } from './shell.js';
import { bomCsv, bomShopGroups, configuredBom, itemDisplayName } from '../core/bom.js';
import type { BomItem } from '../core/bom.js';
import { buildConfigLabel } from '../core/build-lanes.js';
import { formatBuilderHash, readBuilderRoute, routeConfigCode } from '../core/builder-route.js';
import { applyCfgCode, defCfg, normalizeCfg } from '../core/config-resolve.js';
import { buildConfigPanel } from '../core/config-ui.js';
import { fetchData, readJsonSnapshot, runtimeResourceURL } from '../core/data-transport.js';
import { documentRefusal } from '../core/doc-check.js';
import { downloadPagePath, downloadPageProblems } from '../core/download-page.js';
import type { DownloadFile, DownloadPage } from '../core/download-page.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument } from '../core/matrix-document.js';
import type { MatrixDocument } from '../core/matrix-document.js';
import { categoryDisplayName, orderHint, partOrdering, setPartNames } from '../core/part-names.js';
import { clickDownloadBlob, mountShellHTML, setCrumbs, setJourney, setPageIntro } from '../core/primitives.js';
import { leaveForProjects, projectsHomeAddress } from '../core/projects-home.js';
import { enterMode, handleModeKey, initAppControl } from '../core/app-control.js';
import { setBuilderDocs } from '../core/state-builder-docs.js';
import { CONFIGURATION_STATE, setConfiguration } from '../core/state-configuration.js';
import { MATRIX_STATE, setMatrix } from '../core/state-matrix.js';
import { setProject } from '../core/state-project.js';
import { cfgCode, esc } from '../core/util.js';
import { installAppHeight } from '../core/viewport.js';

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

interface BomLine { category:string;name:string;quantity:string;seller:string;url:string;buy:string }

function bomLines():BomLine[]{
  return configuredBom().flatMap(([category,items])=>bomShopGroups(items).flatMap(([,list])=>list).map((item:BomItem):BomLine=>{
    const ordering=item.kit||item.donor?null:partOrdering(String(item.name||''));
    return {
      category:categoryDisplayName(category),name:itemDisplayName(category,String(item.name||'')),
      quantity:item.quantity==null?'':String(item.quantity)+(item.unit?' '+item.unit:''),
      seller:ordering?.url?ordering.seller||'':'',url:ordering?.url||'',
      buy:[ordering?.option,orderHint(ordering,item.quantity)].filter(Boolean).join(' · '),
    };
  }));
}

function lineCell(line:BomLine):string{
  const offer=line.url?'<a href="'+esc(line.url)+'" target="_blank" rel="noopener">'+esc(line.seller)+'</a>':'';
  const detail=[offer,esc(line.buy)].filter(Boolean).join(' · ');
  return esc(line.name)+(detail?'<span class="dlbuy">'+detail+'</span>':'');
}

function bomPanel(page:DownloadPage):HTMLElement{
  const lines=bomLines(), build=buildConfigLabel(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg||{})||'', code=cfgCode();
  const pieces=configuredBom().reduce((sum,[,items])=>sum+items.reduce((count,item)=>count+(item.unit||typeof item.quantity!=='number'?0:item.quantity),0),0);
  const name=fileStem(page.label)+(code?'-'+code:'')+'-BOM.csv';
  const card=document.createElement('section');
  card.className='dlcard surface-card';
  card.dataset['build']=code;
  card.innerHTML='<h2 class="dlh">Bill of materials</h2>'
    +'<p class="dlfor">For this build: <b>'+esc(build||code)+'</b></p>'
    +'<p class="dlcount"><b>'+lines.length+'</b> lines, <b>'+pieces+'</b> pieces'+(code?' <span class="dlcode">'+esc(code)+'</span>':'')+'</p>'
    +'<button type="button" class="dlget btn primary">Download BOM (.csv)</button>'
    +'<p class="dlnote">'+esc(name)+'. The file is made from the choices on this page when you download it.</p>'
    +'<div class="dllist" role="table" aria-label="Lines in this bill of materials">'
    +lines.map((line,at)=>(line.category!==lines[at-1]?.category?'<div class="dlcat" role="row"><span role="columnheader">'+esc(line.category)+'</span></div>':'')
      +'<div class="dlrow" role="row"><span role="cell">'+lineCell(line)+'</span><span role="cell" class="dlqty">'+esc(line.quantity)+'</span></div>').join('')+'</div>';
  const button=card.querySelector<HTMLButtonElement>('.dlget');
  if(button) button.onclick=()=>clickDownloadBlob(new Blob([bomCsv()],{type:'text/csv;charset=utf-8'}),name);
  return card;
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

export async function bootDownloads(project:string):Promise<void>{
  const page=await loadPage(project), configure=page.configure;
  setProject('projKey',project);
  setProject('dsKey',project);
  if(configure){
    const problems=validateMatrixDocument(configure.matrix);
    if(problems.length) throw documentRefusal(MATRIX_DOCUMENT_LABEL,downloadPagePath(project),problems);
    setMatrix('MAT',configure.matrix as MatrixDocument);
    setConfiguration('treeCfg',defCfg());
    normalizeCfg();
    const code=routeConfigCode();
    if(code) applyCfgCode(code);
    setPartNames(configure.partNames);
    setBuilderDocs('_deliv',{bom:configure.bom as never,preflight:{},sourceFailed:false,failures:{}});
  }
  mountShellHTML(builderShellHTML());
  document.body.classList.add('bootgate','builder','preconfig','downloads-only');
  installAppHeight();
  initAppControl();
  document.addEventListener('keydown',event=>{ handleModeKey(event); });
  enterMode('builder',{onKey:()=>'handled'});
  document.title=page.label+' | '+THEME.name;
  const about=document.getElementById('aboutOpen');
  (about?.closest('.island-corner')||about)?.remove();
  const phase=configure?'Configure':'Download';
  setPageIntro('buildHd',phase,page.intro||(configure?'Configure your build and download its bill of materials, counted for your choices. Printed, made and cut-to-file parts are listed by name and count. Their files follow when the CAD of this project is released.':''));
  setCrumbs('buildHd',[{label:'All projects',onClick:()=>leaveForProjects(),href:homeAddress()},{label:page.label}]);
  setJourney(phase,[phase]);
  const host=document.getElementById('buildTiles');
  if(!host) throw new Error('The page host is missing');
  const layout=document.createElement('div'), stage=document.createElement('div');
  layout.className='dlpage'+(configure?'':' dlpage-plain');
  stage.className='dlstage';
  layout.appendChild(stage);
  const draw=():void=>{
    const panels=[configure?bomPanel(page):null,page.files?.length?filesPanel(page.files):null,notesPanel(page)].filter((panel):panel is HTMLElement=>!!panel);
    stage.replaceChildren(...panels);
  };
  if(configure){
    const options=document.createElement('aside'), list=document.createElement('span');
    options.className='dlopts surface-card';
    options.innerHTML='<h2 class="dlh">Configure your build</h2>';
    list.id='dlSel';
    options.appendChild(list);
    layout.appendChild(options);
    const syncUrl=():void=>{
      const url=new URL(location.href);
      url.hash=formatBuilderHash({project,code:cfgCode(),view:'builder'});
      history.replaceState(history.state,'',url.toString());
    };
    const rerender=():void=>{ buildConfigPanel({target:list,titleTarget:false,rerender,preview:draw,syncUrl}); };
    host.replaceChildren(layout);
    rerender();
  } else host.replaceChildren(layout);
  draw();
  const opened=JSON.stringify({...readBuilderRoute(location),code:''});
  window.addEventListener('hashchange',()=>{ if(JSON.stringify({...readBuilderRoute(location),code:''})!==opened) location.reload(); });
  document.body.classList.add('booted');
  document.getElementById('loadOverlay')?.remove();
}
