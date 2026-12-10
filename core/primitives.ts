import { at, must } from './checked.js';
import { THEME, type Theme } from './theme.js';

type AttributeValue = string|number|boolean|null|undefined;
type AttributeMap = Record<string,AttributeValue>;

function themeLabel(theme:Theme):string{
  const {name,wordmark}=theme;
  if(wordmark&&name.toLowerCase().startsWith(wordmark.toLowerCase())){
    const rest=name.slice(wordmark.length);
    if(!rest||/^\s/.test(rest)) return rest.trim();
  }
  return name;
}

export function titleHTML(label?:string, cls='t-title', theme:Theme=THEME){
  const shown=label??themeLabel(theme);
  const baked=theme.lockups[shown];
  const phrase=[theme.wordmark,shown].filter(Boolean).join(' ');
  if(baked) return `<span class="${cls} lockup-baked"><span class="lockup" data-lockup="${baked}">${phrase}</span></span>`;
  return theme.wordmark
    ? `<span class="${cls}"><span class="lockup">${theme.wordmark}</span>${shown?' '+shown:''}</span>`
    : `<span class="${cls}"><span class="lockup">${shown}</span></span>`;
}

const HTML_ESCAPES:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
const _escHTML = (s:unknown) => String(s ?? '').replace(/[&<>"']/g, c => must(HTML_ESCAPES[c],'HTML escape for '+c));
export const escHTML=_escHTML;

export function builderPageTopHTML({id, labelId=null, label='', journey=false, actionsHTML='', actionsClass='acts', title, titleClass='ttl t-title', extraClass='', cornerHTML='', theme=THEME}:{id:string;labelId?:string|null;label?:string;journey?:boolean;actionsHTML?:string;actionsClass?:string;title?:string;titleClass?:string;extraClass?:string;cornerHTML?:string;theme?:Theme}){
  const cls='bartop builder-page-top'+(extraClass?' '+_escHTML(extraClass):'');
  return `<div id="${id}" class="${cls}">`
    + titleHTML(title, titleClass, theme)
    + (labelId?`<span id="${labelId}">${_escHTML(label)}</span>`:'')
    + (journey?'<span class="journey"></span>':'')
    + (actionsHTML?`<span class="${_escHTML(actionsClass)}">${actionsHTML}</span>`:'')
    + cornerHTML
    + '</div>';
}

export function builderPageIntroHTML({id, crumbs=false, kicker='', lead=''}:{id:string;crumbs?:boolean;kicker?:string;lead?:string}){
  return `<div id="${id}" class="builder-page-intro">`
    + (crumbs?'<nav class="crumbs" aria-label="Breadcrumb"></nav>':'')
    + `<div class="k">${_escHTML(kicker)}</div><div class="lead">${_escHTML(lead)}</div></div>`;
}

export function mountShellHTML(html:string){
  if(typeof document==='undefined' || !document.body) return null;
  document.body.insertAdjacentHTML('afterbegin', html);
  return document.body.firstElementChild;
}

export function stripLayout(content:readonly number[], width:number, rowPad=28, wrapPad=24):{cols:number; track:'auto'|'equal'}{
  const cells=content.length;
  if(!cells) return {cols:1, track:'equal'};
  if(content.reduce((sum,w)=>sum+w+rowPad,0)<=width) return {cols:cells, track:'auto'};
  const fit=Math.max(1, Math.floor(width/Math.max(1,...content.map(w=>w+wrapPad))));
  return {cols:Math.ceil(cells/Math.ceil(cells/fit)), track:'equal'};
}

const stripLaid=new WeakMap<HTMLElement,string>();

function layoutChoiceStrip(host:HTMLElement){
  const cells=[...host.children] as HTMLElement[], width=host.clientWidth;
  if(!cells.length||!width) return;
  const key=width+'|'+cells.length+'|'+host.textContent;
  if(stripLaid.get(host)===key) return;
  stripLaid.set(host, key);
  const content=cells.map(cell=>Math.ceil(Math.max(0,...[...cell.children].map(child=>(child as HTMLElement).scrollWidth))));
  const style=getComputedStyle(host), pad=(name:string, fallback:number)=>2*(parseFloat(style.getPropertyValue(name))||fallback);
  const {cols,track}=stripLayout(content, width, pad('--strip-row-pad-x',14), pad('--strip-wrap-pad-x',12)), short=cells.length%cols;
  host.style.setProperty('--strip-cols', String(cols));
  host.style.setProperty('--strip-track', track==='auto' ? 'auto' : 'minmax(0,1fr)');
  host.style.setProperty('--strip-last-span', String(short ? cols-short+1 : 1));
  host.classList.toggle('wrapped', track!=='auto');
}

export function renderBuildChoiceStripRows<T>(host:HTMLElement|null|undefined, rows:readonly T[]|null|undefined, cellHTML:(row:T,index:number,array:readonly T[])=>string){
  if(!host) return host;
  host.innerHTML=(rows||[]).map(cellHTML).join('');
  layoutChoiceStrip(host);
  const watched=host as HTMLElement & {_stripObserver?:ResizeObserver};
  if(!watched._stripObserver&&typeof ResizeObserver==='function'){
    watched._stripObserver=new ResizeObserver(()=>layoutChoiceStrip(host));
    watched._stripObserver.observe(host);
  }
  return host;
}

export interface PartCollapse { scope(key:string):void; open(label:string):boolean; set(label:string,open:boolean):void }
export function partCollapse():PartCollapse{
  let scope='';
  const shut=new Set<string>();
  return {
    scope:key=>{ if(key!==scope){ scope=key; shut.clear(); } },
    open:label=>!shut.has(label),
    set:(label,open)=>{ if(open) shut.delete(label); else shut.add(label); }
  };
}

export function partSectionEl(host:HTMLElement,label:string,collapse:PartCollapse,fillStrip?:(strip:HTMLElement)=>void):HTMLElement{
  const doc=host.ownerDocument, open=collapse.open(label);
  const head=doc.createElement('button'); head.type='button'; head.className='build-part-head';
  const body=doc.createElement('div'); body.className='build-part-body'; body.id='build-part-'+String(host.querySelectorAll('.build-part-body').length+1); body.hidden=!open;
  head.setAttribute('aria-expanded', String(open)); head.setAttribute('aria-controls', body.id);
  const name=doc.createElement('span'); name.className='build-part-name'; name.textContent=label; head.appendChild(name);
  head.addEventListener('click',()=>{
    const opening=body.hidden;
    body.hidden=!opening;
    head.setAttribute('aria-expanded', String(opening));
    collapse.set(label, opening);
  });
  host.append(head, body);
  if(fillStrip){
    const strip=doc.createElement('div'); strip.className='build-choice-strip';
    strip.setAttribute('role','group'); strip.setAttribute('aria-label',label+' options');
    body.appendChild(strip);
    fillStrip(strip);
  }
  return body;
}

export function setChromeQuestionSurface(host:HTMLElement|null|undefined, html:string, {flow=false}:{flow?:boolean}={}){
  if(!host) return host;
  host.innerHTML=flow ? '<div class="chrome-flow">'+html+'</div>' : html;
  return host;
}

export const RESET_VIEW_MARK_HTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V5.6A1.6 1.6 0 0 1 5.6 4H9"/><path d="M15 4h3.4A1.6 1.6 0 0 1 20 5.6V9"/><path d="M20 15v3.4a1.6 1.6 0 0 1-1.6 1.6H15"/><path d="M9 20H5.6A1.6 1.6 0 0 1 4 18.4V15"/><circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none"/></svg>';
export const SHARE_MARK_HTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.6 12.2 12.2 8.6"/><path d="M11.5 5.7 13.4 3.8a3.9 3.9 0 0 1 5.6 5.6l-1.9 1.9"/><path d="M9.3 15.1 7.4 17a3.9 3.9 0 0 1-5.6-5.6l1.9-1.9"/><g fill="currentColor" stroke="none"><rect x="13.6" y="13.6" width="2.6" height="2.6" rx=".5"/><rect x="17.8" y="13.6" width="2.6" height="2.6" rx=".5"/><rect x="13.6" y="17.8" width="2.6" height="2.6" rx=".5"/><rect x="17.8" y="17.8" width="2.6" height="2.6" rx=".5"/></g></svg>';

export const EXTERNAL_MARK_HTML='<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.6 3.2h6.2v6.2"/><path d="M20.8 3.2 11 13"/><path d="M18 14.4v4.9a1.5 1.5 0 0 1-1.5 1.5h-11a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 5.5 6.8h4.9"/></svg>';

export const CLOSE_MARK_HTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 5.5 18.5 18.5"/><path d="M18.5 5.5 5.5 18.5"/></svg>';
export const INFO_MARK_HTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.4"/><circle cx="12" cy="7.8" r="1.1" fill="currentColor" stroke="none"/></svg>';
export const DOWNLOAD_MARK_HTML='<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6v10.8"/><path d="M7.6 10 12 14.4 16.4 10"/><path d="M4.2 16.4v2.4a1.6 1.6 0 0 0 1.6 1.6h12.4a1.6 1.6 0 0 0 1.6-1.6v-2.4"/></svg>';

export const FOLDER_MARK_HTML='<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 18.6V6.4a1.6 1.6 0 0 1 1.6-1.6h4.1l2.4 2.8h7.9a1.6 1.6 0 0 1 1.6 1.6v9.4a1.6 1.6 0 0 1-1.6 1.6H4.8a1.6 1.6 0 0 1-1.6-1.6Z"/></svg>';

export function setPageIntro(hostOrId:string|Element, kicker:string|null|undefined, lead:string|null|undefined){
  const host=typeof hostOrId==='string'?document.getElementById(hostOrId):hostOrId;
  if(!host) return;
  const k=host.querySelector('.k'), l=host.querySelector('.lead');
  if(k && kicker!=null) k.textContent=kicker;
  if(l && lead!=null) l.textContent=lead;
}

interface Crumb { label:string; onClick?:(()=>void)|undefined; href?:string|undefined }
export function setCrumbs(hostOrId:string|Element, segs:Crumb[]){
  const host=typeof hostOrId==='string'?document.getElementById(hostOrId):hostOrId;
  if(!host) return;
  const c=host.querySelector('.crumbs');
  if(!c) return;
  const linkHTML=(s:Crumb,idx:number)=>s.href
    ? `<a class="clink" data-ci="${idx}" href="${_escHTML(s.href)}">${_escHTML(s.label)}</a>`
    : `<a class="clink" data-ci="${idx}" role="link" tabindex="0">${_escHTML(s.label)}</a>`;
  c.innerHTML=segs.map((s,idx)=>(idx>0?'<span class="csep">&gt;</span>':'')+(s.onClick?linkHTML(s,idx):`<span class="ccur" aria-current="page">${_escHTML(s.label)}</span>`)).join('');
  c.querySelectorAll<HTMLAnchorElement>('.clink').forEach(a=>{
    a.onclick=e=>{
      if(a.hasAttribute('href')&&(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)) return;
      e.preventDefault();
      const f=at(segs,+String(a.dataset.ci)).onClick; if(f) f();
    };
    if(!a.hasAttribute('href')) a.onkeydown=e=>{ if(e.key==='Enter'){ e.preventDefault(); a.click(); } };
  });
}

export const PHASES = ['Plan', 'Configure', 'Download', 'Prepare', 'Assemble', 'Verify'] as const;
export type PhaseName = (typeof PHASES)[number];
export function isPhaseName(value:unknown):value is PhaseName {
  return typeof value==='string' && (PHASES as readonly string[]).includes(value);
}
export function journeyHTML(active:string, phases:readonly string[]=PHASES){
  const ordered:readonly string[]=Array.isArray(phases) ? PHASES.filter(phase=>phases.includes(phase)) : PHASES;
  const ai=ordered.indexOf(active);
  return ordered.map((lbl,i)=>{ const cls=ai>=0&&i<ai?'jstep done':i===ai?'jstep active':'jstep'; return `<span class="${cls}"${i===ai?' aria-current="step"':''}><span class="jn">${ai>=0&&i<ai?'&#10003;':(i+1)}</span><span class="jlbl">${lbl}</span></span>`; }).join('<span class="jsep"></span>');
}
export function setJourney(active:string, phases:readonly string[]=PHASES){ document.querySelectorAll<HTMLElement>('.journey').forEach(el=>{ el.innerHTML=journeyHTML(active, phases); }); }

interface TileOptions { cls?:string;coverCls?:string;coverStyle?:string;coverInner?:string;ix?:string|number;name?:string;chip?:string|number;meta?:string;facts?:string|null;pv?:string;data?:Record<string,string|number> }
export function tileCaptionHTML(o:{ix?:string|number;name?:string;chip?:string|number}){
  return `<div class="nm">`+(o.ix!=null?`<span class="ix">${o.ix}</span>`:'')+`<span class="gname">${o.name||''}</span>`+(o.chip!=null?`<span class="chip">${o.chip}</span>`:'')+`</div>`;
}
export function tileEl(o:TileOptions){ const t=document.createElement('div'); t.className='btile'+(o.cls?' '+o.cls:'');
  if(o.data) for(const k in o.data) t.dataset[k]=String(o.data[k]);
  t.innerHTML=`<div class="cover${o.coverCls?' '+o.coverCls:''}"${o.coverStyle?` style="${o.coverStyle}"`:''}>${o.coverInner||''}</div>`
    +`<div class="body">${tileCaptionHTML(o)}<div class="meta">${o.meta||''}</div>`
    +(o.facts!=null?`<div class="facts">${o.facts}</div>`:'')+`<div class="pv">${o.pv||''}</div></div>`;
  return t; }

export function textBlockEl(className='', text=''){
  const el=document.createElement('div');
  el.className=className;
  el.textContent=text;
  return el;
}

export function clearEl<T extends Element>(el:T|null|undefined){
  if(el) el.replaceChildren();
  return el;
}

export function htmlFragmentEl(html=''){
  const tpl=document.createElement('template');
  tpl.innerHTML=html || '';
  return tpl.content;
}

interface ActionDetailRow { label?:string; value?:unknown }
export function actionDetailsEl({className='', title='', message='', rows=[], actionLabel='', actionAttrs={}}:{className?:string;title?:string;message?:string;rows?:ActionDetailRow[];actionLabel?:string;actionAttrs?:AttributeMap}={}){
  const details=document.createElement('details');
  details.className='action-details'+(className?' '+className:'');
  details.open=true;
  const summary=document.createElement('summary');
  const head=document.createElement('b');
  head.textContent=title;
  summary.appendChild(head);
  if(message){
    const msg=document.createElement('span');
    msg.textContent=message;
    summary.appendChild(msg);
  }
  details.appendChild(summary);
  const body=document.createElement('div');
  body.className='action-details-body';
  (rows||[]).forEach(row=>{
    const item=document.createElement('div');
    item.className='action-details-row';
    const label=document.createElement('span');
    label.textContent=row&&row.label ? row.label : '';
    const value=document.createElement('code');
    value.textContent=row&&row.value != null ? String(row.value) : '';
    item.append(label, value);
    body.appendChild(item);
  });
  if(actionLabel){
    const actions=document.createElement('div');
    actions.className='action-details-actions';
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='b';
    btn.textContent=actionLabel;
    Object.entries(actionAttrs||{}).forEach(([key,value])=>{
      if(value!=null && value!==false) btn.setAttribute(key, value===true ? '' : String(value));
    });
    actions.appendChild(btn);
    body.appendChild(actions);
  }
  details.appendChild(body);
  return details;
}

export function clickDownloadBlob(blob:Blob, filename='download', revokeMs=2000){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href), revokeMs);
}

interface DrawerElement extends HTMLElement {
  _drawerTe?:((event:TransitionEvent)=>void)|null;
  _drawerTo?:ReturnType<typeof setTimeout>|null;
  _drawerOpenTarget?:boolean;
}

function drawerCancel(el:DrawerElement){
  if(el._drawerTe){ el.removeEventListener('transitionend', el._drawerTe); el._drawerTe=null; }
  if(el._drawerTo){ clearTimeout(el._drawerTo); el._drawerTo=null; }
}

function drawerEnd(el:DrawerElement, duration:number, cb:()=>void){
  drawerCancel(el);
  const fin=()=>{ drawerCancel(el); cb(); };
  el._drawerTe=e=>{ if(e.target===el && e.propertyName==='height') fin(); };
  el.addEventListener('transitionend', el._drawerTe);
  el._drawerTo=setTimeout(fin, duration);
}

function clearDrawerInline(el:DrawerElement){
  el.style.height='';
  el.style.marginBottom='';
  el.style.opacity='';
  el.style.overflow='';
}

interface DrawerOptions { collapsedClass?:string;noanimClass?:string;marginBottom?:string;duration?:number;animate?:boolean }
export function setDrawerOpen(el:DrawerElement|null|undefined, open:boolean, opts:DrawerOptions={}){
  if(!el) return;
  open=!!open;
  el.inert=!open;
  if(el._drawerTo&&el._drawerOpenTarget===open) return;
  el._drawerOpenTarget=open;
  const collapsedClass=opts.collapsedClass||'collapsed';
  const noanimClass=opts.noanimClass||'noanim';
  const marginBottom=opts.marginBottom||'0px';
  const duration=opts.duration||360;
  drawerCancel(el);
  if(!opts.animate){
    el.classList.add(noanimClass);
    el.classList.toggle(collapsedClass, !open);
    clearDrawerInline(el);
    el.getBoundingClientRect();
    requestAnimationFrame(()=>el.classList.remove(noanimClass));
    return;
  }
  if(open){
    el.classList.add(noanimClass);
    el.classList.remove(collapsedClass);
    el.style.overflow='hidden';
    el.style.height='auto';
    const box=typeof getComputedStyle==='function'?getComputedStyle(el):null;
    const edges=box&&box.boxSizing!=='border-box'
      ?parseFloat(box.paddingTop)+parseFloat(box.paddingBottom)+parseFloat(box.borderTopWidth)+parseFloat(box.borderBottomWidth):0;
    const measured=box?el.getBoundingClientRect().height-(Number.isFinite(edges)?edges:0):NaN;
    const h=Number.isFinite(measured)&&measured>0?measured:el.scrollHeight;
    el.style.height='0px';
    el.style.marginBottom='0px';
    el.style.opacity='0';
    el.getBoundingClientRect();
    requestAnimationFrame(()=>{
      el.classList.remove(noanimClass);
      el.style.height=h+'px';
      el.style.marginBottom=marginBottom;
      el.style.opacity='1';
    });
    drawerEnd(el, duration, ()=>clearDrawerInline(el));
  } else {
    el.classList.add(noanimClass);
    el.classList.remove(collapsedClass);
    el.style.overflow='hidden';
    el.style.height=el.scrollHeight+'px';
    el.style.marginBottom=marginBottom;
    el.style.opacity='1';
    el.getBoundingClientRect();
    requestAnimationFrame(()=>{
      el.classList.remove(noanimClass);
      el.style.height='0px';
      el.style.marginBottom='0px';
      el.style.opacity='0';
    });
    drawerEnd(el, duration, ()=>{ el.classList.add(collapsedClass); clearDrawerInline(el); });
  }
}

export function wireActionTile(el: HTMLElement, onActivate: () => void, locked = false): HTMLElement {
    if(locked){
      el.classList.add('locked');
      el.setAttribute('aria-disabled','true');
      return el;
    }
    el.setAttribute('role','button');
    el.tabIndex=0;
    el.onclick=onActivate;
    el.addEventListener('keydown', e=>{
      if(e.key==='Enter'||e.key===' '||e.key==='Spacebar'){
        e.preventDefault();
        onActivate();
      }
    });
    return el;
  }
