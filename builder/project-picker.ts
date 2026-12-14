import { bundleLacksData, fetchData, runtimeResourceURL } from '../core/data-transport.js';
import { formatBuilderHash, readBuilderRoute } from '../core/builder-route.js';
import { installProjectSelectorHooks, platformProject, projectSelectorOffered, projectSelectorOn, type BuildChoice, type SelectorCrumb } from '../core/project-selector.js';
import { builderShellHTML } from './shell.js';
import { clearEl, escHTML as esc, mountShellHTML, setCrumbs, setJourney, setPageIntro, tileEl, wireActionTile } from '../core/primitives.js';
import { enterMode, handleModeKey, initAppControl } from '../core/app-control.js';
import { THEME } from '../core/theme.js';
import { fetchBuilderVersion, renderAbout, type BuilderVersionAnswer } from './about-surface.js';
import { installAppHeight } from '../core/viewport.js';
import { DATASETS } from '../core/datasets.js';
import { PROJECTS } from '../core/projects.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { thumbnailUrl } from '../core/project-thumbnail-sidecar.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { matrixAxes, matrixTabs, tabIncludeField } from '../core/build-lanes.js';
import { must } from '../core/checked.js';
import { DOWNLOADS_SURFACE, downloadPagePath, downloadPageProblems, type DownloadPage } from '../core/download-page.js';
import { configuredSurfaceEnabled } from '../core/phase-surface-policy.js';
import { SETTINGS_STATE } from '../core/state-settings.js';

const BASES_INDEX='variants/_printers/bases.local.json';
interface BasePart { id:string;label:string;note:string;fields:string[];requires:string[];perPrinter?:boolean;guide?:boolean;project?:string;pin?:Record<string,string|string[]>;excludes?:string[];context?:Record<string,string[]> }
interface BaseRecord { label:string;printer:string;parts?:BasePart[] }
type Bases=Record<string,BaseRecord>;
interface BasesIndex { format:'monolith-bases-v1';bases:Bases }

let bases:Bases={};
async function loadBases():Promise<Bases>{
  if(bundleLacksData(BASES_INDEX)){ bases={}; return bases; }
  try{
    const response=await fetchData(BASES_INDEX);
    const doc=response.ok?await response.json() as BasesIndex:null;
    const all=doc&&doc.format==='monolith-bases-v1'&&doc.bases&&typeof doc.bases==='object'?doc.bases:{};
    bases=Object.fromEntries(Object.entries(all).filter(([id])=>projectSelectorOn(id)));
  }catch(_){ bases={}; }
  return bases;
}

type PageTile=Pick<DownloadPage,'project'|'label'|'intro'>;
async function loadPages():Promise<PageTile[]>{
  const surfaces=(SETTINGS_STATE.BUILDER_SETTINGS as {phaseSurfaces?:unknown}|null)?.phaseSurfaces;
  const named=Object.keys(surfaces&&typeof surfaces==='object'?surfaces:{}).filter(project=>!PROJECTS[project]&&configuredSurfaceEnabled(DOWNLOADS_SURFACE,project,surfaces));
  const pages=await Promise.all(named.map(async project=>{
    try{
      const response=await fetchData(downloadPagePath(project));
      const doc:unknown=response.ok?await response.json():null;
      return downloadPageProblems(doc,project).length?null:doc as DownloadPage;
    }catch(_){ return null; }
  }));
  return pages.filter((page):page is DownloadPage=>!!page);
}

interface PickItem { id:string;label:string;note:string;cover:string;part:string;bases:string[];requires:string[];project?:string;opens?:string;excludes?:string[] }

const PARTS_DIR='variants/_printers/parts/';
export function partCoverUrl(base:string,part:string):string{ return runtimeResourceURL(`${PARTS_DIR}${base}-${part}.jpg`); }

export function pickItems(all:Bases,projects:string[]=[],pages:PageTile[]=[]):PickItem[]{
  const items:PickItem[]=[];
  const order:string[]=[];
  for(const record of Object.values(all)) for(const part of record.parts||[]) if(!order.includes(part.id)) order.push(part.id);
  for(const partId of order) for(const [base,record] of Object.entries(all)){
    const part=(record.parts||[]).find(item=>item.id===partId);
    if(!part) continue;
    const shared=part.perPrinter?null:items.find(item=>!item.project&&item.id===part.id);
    if(shared){ shared.bases.push(base); continue; }
    const opens=part.project&&PROJECTS[part.project]?part.project:'';
    items.push({id:part.perPrinter?`${base}-${part.id}`:part.id,label:part.perPrinter?`${part.label} for ${record.printer}`:part.label,note:part.note,
      cover:opens?thumbnailUrl(String(DATASETS[PROJECTS[opens]?.sets[0]||'']?.base||''),0):partCoverUrl(base,part.id),part:part.id,bases:[base],requires:part.requires,
      ...(opens?{opens}:{}),...(part.excludes?.length?{excludes:part.excludes}:{})});
  }
  const sources=new Set(Object.keys(all).map(base=>DATASETS[PROJECTS[base]?.sets[0]||'']?.printer?.source||''));
  for(const record of Object.values(all)) for(const part of record.parts||[]) if(part.project) sources.add(part.project);
  for(const project of projects){
    if(platformProject(project)||sources.has(project)) continue;
    const dataset=DATASETS[PROJECTS[project]?.sets[0]||''];
    const base=String(dataset?.base||'');
    items.push({id:project,label:String(PROJECTS[project]?.label||dataset?.label||project),note:String(dataset?.description||''),
      cover:base?thumbnailUrl(base,0):'',part:'',bases:[],requires:[],project});
  }
  for(const page of pages) items.push({id:page.project,label:page.label,note:page.intro||'',cover:'',part:'',bases:[],requires:[],project:page.project});
  return items;
}

function commonBases(picked:PickItem[]):string[]|null{
  let common:string[]|null=null;
  for(const item of picked) if(!item.project) common=(common??item.bases).filter(base=>item.bases.includes(base));
  return common;
}
const listed=(labels:string[])=>labels.length<2?labels.join(''):labels.slice(0,-1).join(', ')+' and '+labels[labels.length-1];
function combinedTitle(labels:string[],printer=''):string{
  return labels.length<2?labels.join(''):`${labels.length} combined projects${printer?` for ${printer}`:''}`;
}
export function pickerCrumbs(labels:string[],printer:string,label:string):SelectorCrumb[]{
  return [{label:combinedTitle(labels,printer)||label,fileLabel:listed(labels)||label}];
}

export function lockReason(item:PickItem,picked:PickItem[],items:PickItem[]):string{
  const others=picked.filter(other=>other.id!==item.id);
  const alone=others.find(other=>other.project);
  if(alone) return `Not with ${alone.label}`;
  if(item.project) return others.length?'Opens on its own':'';
  const common=commonBases(others);
  if(common&&!item.bases.some(base=>common.includes(base))){
    const fits=others.find(other=>!other.bases.some(base=>item.bases.includes(base)));
    return `Not with the ${fits?.label||listed(others.map(other=>other.label))}`;
  }
  const clash=others.find(other=>item.excludes?.includes(other.part)||other.excludes?.includes(item.part));
  if(clash) return `Not with ${clash.label}`;
  const missing=item.requires.filter(need=>!others.some(other=>other.part===need));
  return missing.length?`Needs the ${listed(missing.map(need=>items.find(other=>other.part===need)?.label||need))}`:'';
}

export function admissible(picked:PickItem[],items:PickItem[]):PickItem[]{
  let kept=picked;
  for(;;){
    const next=kept.filter(item=>!lockReason(item,kept,items));
    if(next.length===kept.length) return kept;
    kept=next;
  }
}

export function includeFields(record:BaseRecord,picked:PickItem[]):Record<string,string>{
  const parts=new Set(picked.map(item=>item.part));
  return Object.fromEntries((record.parts||[]).flatMap(part=>part.fields.map(field=>[field,parts.has(part.id)?'Y':'N'])));
}

function includedItems(base:string,config:Readonly<Record<string,unknown>>,items:PickItem[]):PickItem[]{
  const parts=(bases[base]?.parts||[]).filter(part=>part.fields.length&&part.fields.every(field=>config[field]!=='N'));
  return items.filter(item=>!item.project&&item.bases.includes(base)&&parts.some(part=>part.id===item.part));
}

const PENDING='monolith.pendingIncludes';
const PENDING_SIZE='monolith.pendingSize';
function setPendingFields(project:string,fields:Record<string,string>):void{
  try{
    localStorage.setItem(PENDING,JSON.stringify({project,fields}));
    const tabs=JSON.parse(localStorage.getItem('monolith_builder_config_tab_v1')||'{}') as Record<string,string>;
    if(tabs&&typeof tabs==='object'&&tabs[project]){ delete tabs[project]; localStorage.setItem('monolith_builder_config_tab_v1',JSON.stringify(tabs)); }
  }catch(_){ }
}
function takePendingFields(project:string):Record<string,string>|null{
  try{
    const raw=JSON.parse(localStorage.getItem(PENDING)||'null') as {project?:string;fields?:Record<string,string>}|null;
    if(!raw||raw.project!==project||!raw.fields) return null;
    localStorage.removeItem(PENDING);
    return raw.fields;
  }catch(_){ return null; }
}
function setPendingSize(project:string,size:Record<string,number>|null|undefined):void{
  try{
    if(!size||!Object.keys(size).length){ localStorage.removeItem(PENDING_SIZE); return; }
    localStorage.setItem(PENDING_SIZE,JSON.stringify({project,size}));
  }catch(_){ }
}
function takePendingSize(project:string):Record<string,number>|null{
  try{
    const raw=JSON.parse(localStorage.getItem(PENDING_SIZE)||'null') as {project?:string;size?:Record<string,unknown>}|null;
    if(!raw||raw.project!==project||!raw.size||typeof raw.size!=='object') return null;
    localStorage.removeItem(PENDING_SIZE);
    const out=Object.fromEntries(Object.entries(raw.size).filter(([,value])=>typeof value==='number'&&Number.isFinite(value))) as Record<string,number>;
    return Object.keys(out).length?out:null;
  }catch(_){ return null; }
}

function pickerAddress(pick:string[]=[]):string{
  if(typeof location==='undefined') return '';
  const url=new URL(location.href);
  ['project','c','build','view','stage','p','base','parts','pick'].forEach(key=>url.searchParams.delete(key));
  if(pick.length) url.searchParams.set('pick',pick.join(','));
  url.hash='';
  return url.toString();
}

function boot(address:string,{replace=false}:{replace?:boolean}={}):void{
  if(replace) history.replaceState(null,'',address); else history.pushState(null,'',address);
  location.reload();
}

function openBuild(base:string,fields:Record<string,string>,replace=false,size?:Record<string,number>|null):void{
  setPendingFields(base,fields);
  setPendingSize(base,size);
  const url=new URL(pickerAddress());
  url.hash=formatBuilderHash({project:base,view:'config'});
  boot(url.toString(),{replace});
}

function openItems(picked:PickItem[]):void{
  const alone=picked.find(item=>item.project)?.project||(picked.length===1?picked[0]?.opens:'');
  if(alone){
    const url=new URL(pickerAddress());
    url.hash=formatBuilderHash({project:alone,view:'builder'});
    boot(url.toString());
    return;
  }
  const base=commonBases(picked)?.[0];
  const record=base?bases[base]:null;
  if(base&&record) openBuild(base,includeFields(record,picked));
}

let allItems:PickItem[]=[];
function openItemsOf(project:string):PickItem[]{
  return includedItems(project,CONFIGURATION_STATE.treeCfg||{},allItems);
}

function printerChoice(project:string,config:Readonly<Record<string,unknown>>):BuildChoice|null{
  const held=includedItems(project,config,allItems);
  if(!held.length||held.some(item=>item.bases.length<2)) return null;
  const options=Object.keys(bases).filter(base=>held.every(item=>item.bases.includes(base)));
  if(options.length<2) return null;
  return {id:'printer',label:'Printer',value:project,options:options.map(base=>({value:base,label:bases[base]?.printer||base})),
    pick:base=>{
      if(base===project||!bases[base]) return;
      const fields=new Set(held.flatMap(item=>bases[project]?.parts?.find(part=>part.id===item.part)?.fields||[]));
      const pages=new Set(matrixTabs(MATRIX_STATE.MAT).filter(tab=>{ const include=tabIncludeField(MATRIX_STATE.MAT,tab); return !!include&&fields.has(include); }).map(tab=>tab.id));
      const answers=Object.fromEntries(matrixAxes(MATRIX_STATE.MAT).filter(axis=>axis.tab&&pages.has(axis.tab)&&typeof config[axis.id]==='string').map(axis=>[axis.id,String(config[axis.id])]));
      openBuild(base,{...answers,...includeFields(must(bases[base],'printer build '+base),held)},true,CONFIGURATION_STATE.cfgSize);
    }};
}

export async function installProjectPicker():Promise<PickItem[]>{
  const pages=loadPages();
  if(projectSelectorOffered()) await loadBases();
  allItems=pickItems(bases,Object.keys(PROJECTS).filter(project=>isProjectEnabled(project)),await pages);
  const pickOf=(project:string)=>{ const held=bases[project]?openItemsOf(project):[]; return held.length>1?held.map(item=>item.id):[]; };
  installProjectSelectorHooks({
    projectsAddress:()=>pickerAddress(pickOf(readBuilderRoute(location).project)),
    leaveForProjects:replace=>boot(pickerAddress(pickOf(readBuilderRoute(location).project)),{replace}),
    crumbs:(project,label)=>pickerCrumbs((bases[project]?openItemsOf(project):[]).map(item=>item.label),bases[project]?.printer||'',label),
    takeIncludes:takePendingFields,
    takeSize:takePendingSize,
    buildChoice:printerChoice,
    buildParts:(project,config)=>{
      const parts=bases[project]?.parts||[];
      if(!parts.length) return null;
      return includedItems(project,config,allItems).map(item=>{
        const part=parts.find(candidate=>candidate.id===item.part);
        const context=Object.fromEntries(Object.entries(part?.context||{}).map(([host,containers])=>[(parts.find(other=>other.id===host)?.fields||[]).join(','),containers]));
        return {label:item.label,fields:part?.fields||[],guide:!!part?.guide,...(part?.project?{project:part.project,pin:part.pin||{},context}:{})};
      });
    },
  });
  window.addEventListener('popstate',()=>{ if(!readBuilderRoute(location).project||document.body.dataset.page==='selector') location.reload(); });
  return allItems;
}

function projectTile(item:PickItem,action:string,onOpen:()=>void,locked:boolean,facts:string):HTMLElement{
  const cover='<span class="project-thumb-fallback" aria-hidden="true">'+esc(item.label.charAt(0).toUpperCase())+'</span>'
    +(item.cover?'<img class="project-thumb" alt="" loading="lazy" src="'+esc(item.cover)+'">':'');
  const tile=tileEl({cls:'stagetile projtile',coverCls:'stagecover projectcover',coverInner:cover,name:esc(item.label),meta:esc(item.note),facts:esc(facts),pv:esc(action)});
  tile.querySelector<HTMLImageElement>('.project-thumb')?.addEventListener('error',event=>(event.target as HTMLElement).remove());
  tile.dataset.item=item.id;
  return wireActionTile(tile,onOpen,locked);
}

const START='Get started';
let pickerKeys=false;
function addressPicks(items:PickItem[]):PickItem[]|null{
  try{
    const raw=new URLSearchParams(location.search).get('pick');
    if(raw===null) return null;
    return admissible(raw.split(',').map(id=>items.find(item=>item.id===id)).filter((item):item is PickItem=>!!item),items);
  }catch(_){ return null; }
}

export function renderProjectPicker(items:PickItem[]):void{
  mountShellHTML(builderShellHTML());
  document.body.classList.add('bootgate','builder');
  document.body.dataset.page='selector';
  installAppHeight();
  initAppControl();
  const combinable=items.some(item=>!item.project);
  setPageIntro('buildHd','Projects',!items.length?'No project is being served. Start the Builder with --projects <folder> to serve one.':combinable?'Tap a project to open it, or select several to configure them together.':'Tap a project to open it.');
  setCrumbs('buildHd',[]);
  setJourney('Plan');
  const host=document.getElementById('buildTiles');
  if(!host) throw new Error('The Builder shell has no tile grid');
  const fromAddress=combinable?addressPicks(items):null;
  let selecting=fromAddress!==null;
  let picked:PickItem[]=fromAddress||[];
  let refocus='', aboutOpen=false, builderVersion:BuilderVersionAnswer|undefined, versionAsk:Promise<BuilderVersionAnswer>|null=null;
  if(!pickerKeys){ pickerKeys=true; document.addEventListener('keydown',event=>{ handleModeKey(event); }); }
  const about=document.getElementById('aboutOpen');
  const showAbout=()=>renderAbout(document,{projectLabel:'',sequenceRevision:null,builderVersion});
  const closeAbout=()=>{ aboutOpen=false; document.body.classList.remove('about'); document.body.classList.add('builder'); document.title=THEME.name; about?.focus(); };
  if(about) about.onclick=()=>{
    aboutOpen=true;
    document.body.classList.remove('builder');
    document.body.classList.add('about');
    setCrumbs('aboutHd',[{label:'All projects',onClick:closeAbout},{label:'About'}]);
    setPageIntro('aboutHd','About','Which Builder this is, and the licences of the open-source code and assets it runs on.');
    showAbout();
    document.title='About | '+THEME.name;
    if(builderVersion===undefined) void (versionAsk??=fetchBuilderVersion()).then(answer=>{ builderVersion=answer; if(aboutOpen) showAbout(); });
  };
  enterMode('builder',{onKey:event=>{
    if(event.key==='Escape'&&aboutOpen){ closeAbout(); return true; }
    if(event.key==='Escape'&&selecting){ selecting=false; picked=[]; draw(); return true; }
    return 'handled';
  }});
  const toggle=(item:PickItem)=>{
    picked=picked.some(other=>other.id===item.id)?admissible(picked.filter(other=>other.id!==item.id),items):[...picked,item];
    refocus=item.id;
    draw();
  };
  const pill=(label:string,cls:string,onClick:()=>void)=>{
    const button=document.createElement('button');
    button.type='button';
    button.className='pick-pill '+cls;
    button.textContent=label;
    button.onclick=onClick;
    return button;
  };
  const draw=()=>{
    clearEl(host);
    if(combinable){
      const bar=document.createElement('div');
      bar.className='pick-bar';
      if(!selecting) bar.appendChild(pill('Select multiple','is-lit',()=>{ selecting=true; draw(); }));
      else{
        bar.appendChild(pill('Cancel','is-quiet',()=>{ selecting=false; picked=[]; draw(); }));
        const count=document.createElement('span');
        count.className='pick-count';
        count.setAttribute('role','status');
        count.textContent=picked.length?`${picked.length} selected`:'Select the projects to configure together';
        bar.appendChild(count);
        if(picked.length) bar.appendChild(pill(picked.length>1?'Configure together':'Configure','is-lit pick-go',()=>openItems(picked)));
      }
      host.appendChild(bar);
    }
    for(const item of items){
      const on=picked.some(other=>other.id===item.id);
      const reason=selecting?(on?'':lockReason(item,picked,items)):lockReason(item,[],items);
      const locked=!!reason;
      const action=selecting?(on?'Selected':locked?'Locked':'Select'):locked?'Locked':START;
      const tile=projectTile(item,action,()=>{ if(selecting) toggle(item); else openItems([item]); },locked,reason);
      tile.classList.toggle('picked',on);
      if(selecting){
        tile.setAttribute('aria-pressed',on?'true':'false');
        const check=document.createElement('span');
        check.className='pick-check';
        check.setAttribute('aria-hidden','true');
        tile.querySelector('.cover')?.appendChild(check);
      }
      host.appendChild(tile);
    }
    host.classList.toggle('selecting',selecting);
    if(refocus){ host.querySelector<HTMLElement>(`[data-item="${refocus}"]`)?.focus(); refocus=''; }
    try{
      const url=new URL(pickerAddress(picked.map(item=>item.id)));
      if(selecting&&!picked.length) url.searchParams.set('pick','');
      if(url.href!==location.href) history.replaceState(history.state,'',url.href);
    }catch(_){ }
  };
  if(items.length) draw();
  document.body.classList.add('booted');
  document.getElementById('loadOverlay')?.remove();
}
