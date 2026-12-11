import { ST, type TimerId } from './state.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { at, must } from './checked.js';
import { optExclusions, pickCfgValue } from './config-resolve.js';
import { cfgDetail, cfgDetailId } from './config-detail.js';
import { esc } from './util.js';
import { setDrawerOpen } from './primitives.js';
import { axisValueLabel, fieldOnTab, fieldTab, isIncludeField, matrixTabs, sizeKeyed, tabIncludeField, unstoredSizeKey } from './build-lanes.js';
import type { MatrixAxis, MatrixDimension, MatrixTab } from './build-lanes.js';
import { applySizeKeys, clampDimension, dimensionApplies, dimensionValues, effectiveDimension, effectiveDimensionValues, matrixDimensions, offeredDimensions, stepDimension, unstoredSizeText } from './dimensions.js';
import { contributorProblems, setLiveConfigPages } from './contributors.js';
import { runCommand } from './app-control.js';
import { printerGantrySelection } from './printer-config.js';
import { selectorBuildChoice } from './project-selector.js';

type CfgTarget=string|HTMLElement;
type Orientation='vertical'|'horizontal';
interface ThumbFrame { orientation:Orientation;visible?:boolean;top:number;height:number;left:number;width:number }
interface DetailOptionInput { value:unknown;label?:string;axisLabel?:string;on?:boolean }
type DetailInput=unknown;
interface SegmentOption { value:string;label:string;axisLabel?:string;on?:boolean }
interface ConfigurableAxisState { axis:MatrixAxis;on:boolean }
type FusedSegment=HTMLSpanElement&{_fsKey?:string;_thumbWidth?:number};
type StepperCell=HTMLSpanElement&{_dim?:MatrixDimension};
interface BuildConfigPanelOptions {
  target?:CfgTarget;rerender?:()=>void;preview?:(fit?:boolean)=>void;syncUrl?:()=>void;
  titleTarget?:string|false;
  sizeCommand?:string;
}

const cfgHost = (target:CfgTarget='cfgSel'):HTMLElement|null => typeof target === 'string' ? document.getElementById(target) : target;

function ensureCfgUiState(){
  if(!ST._thumbPrev) ST._thumbPrev = {};
  if(!ST._btnPrev) ST._btnPrev = {};
  if(!ST._detailPrev) ST._detailPrev = {};
  if(!CONFIGURATION_STATE.cfgTab) setConfiguration('cfgTab', {});
}

function fusedOrientation(seg:FusedSegment):Orientation{
  return seg && (seg.dataset.orientation === 'vertical' || seg.classList.contains('vertical')) ? 'vertical' : 'horizontal';
}

function isStepper(seg:HTMLElement|null|undefined){ return !!seg&&seg.classList.contains('stepper'); }

function thumbVisible(thumb:HTMLElement|null, orientation:Orientation){
  return !!(thumb && thumb.style.opacity !== '0' && (orientation === 'vertical' ? thumb.offsetHeight > 2 : thumb.offsetWidth > 2));
}

function readThumbFrame(thumb:HTMLElement, orientation:Orientation):ThumbFrame{
  return orientation === 'vertical'
    ? {orientation, top:thumb.offsetTop, height:thumb.offsetHeight,left:0,width:0}
    : {orientation, left:thumb.offsetLeft, width:thumb.offsetWidth,top:0,height:0};
}

function readSelectedFrame(sel:HTMLElement|null, orientation:Orientation):ThumbFrame{
  if(orientation === 'vertical'){
    return {
      orientation,
      visible:!!(sel && sel.offsetHeight > 0),
      top:sel ? sel.offsetTop : 0,
      height:sel ? sel.offsetHeight : 0,
      left:0,width:0
    };
  }
  return {
    orientation,
    visible:!!(sel && sel.offsetWidth > 0),
    left:sel ? sel.offsetLeft : 0,
    width:sel ? sel.offsetWidth : 0,
    top:0,height:0
  };
}

function framesDiffer(a:ThumbFrame|null|undefined, b:ThumbFrame){
  if(!a || !b || a.orientation !== b.orientation) return true;
  if(a.orientation === 'vertical') return Math.abs(a.top - b.top) > 1 || Math.abs(a.height - b.height) > 1;
  return Math.abs(a.left - b.left) > 1 || Math.abs(a.width - b.width) > 1;
}

function thumbTargetFrame(thumb:HTMLElement, orientation:Orientation):ThumbFrame{
  const px=(value:string)=>parseFloat(value)||0;
  return orientation === 'vertical'
    ? {orientation, top:px(thumb.style.top), height:px(thumb.style.height), left:0, width:0}
    : {orientation, left:px(thumb.style.left), width:px(thumb.style.width), top:0, height:0};
}

function reconcileThumb(seg:FusedSegment){
  if(isStepper(seg)||!seg.isConnected) return;
  const thumb=seg.querySelector('.segthumb'), sel=seg.querySelector('.stab.on');
  if(!(thumb instanceof HTMLElement)) return;
  const orientation=fusedOrientation(seg);
  const next=readSelectedFrame(sel instanceof HTMLElement?sel:null, orientation);
  if(!next.visible||thumb.style.opacity==='0') return;
  if(framesDiffer(thumbTargetFrame(thumb, orientation), next)) setThumbFrame(thumb, next);
}

function watchThumb(seg:FusedSegment){
  seg.addEventListener('transitionend', event=>{
    const target=event.target;
    if(target instanceof HTMLElement&&target.classList.contains('stab')&&/^(flex|padding)/.test(event.propertyName)) requestAnimationFrame(()=>reconcileThumb(seg));
  });
  if(typeof ResizeObserver!=='function') return;
  new ResizeObserver(()=>{
    const width=seg.clientWidth;
    if(seg._thumbWidth!==undefined&&seg._thumbWidth!==width) requestAnimationFrame(()=>reconcileThumb(seg));
    seg._thumbWidth=width;
  }).observe(seg);
}

function setThumbFrame(thumb:HTMLElement, frame:ThumbFrame){
  if(frame.orientation === 'vertical'){
    thumb.style.left = '0px';
    thumb.style.width = '100%';
    thumb.style.top = frame.top + 'px';
    thumb.style.height = frame.height + 'px';
    return;
  }
  thumb.style.top = '0px';
  thumb.style.height = '';
  thumb.style.left = frame.left + 'px';
  thumb.style.width = frame.width + 'px';
}

export function captureThumbsInto(target:CfgTarget){
  const host = cfgHost(target);
  if(!host) return;
  host.querySelectorAll('.seg.fused').forEach(element => {
    if(!(element instanceof HTMLSpanElement)) return;
    const seg=element as FusedSegment;
    if(isStepper(seg)) return;
    const key = seg._fsKey || seg.dataset.detailKey || '';
    if(!key) return;
    const orientation = fusedOrientation(seg);
    const candidate = seg.querySelector('.segthumb');
    const th=candidate instanceof HTMLElement?candidate:null;
    if(th&&thumbVisible(th, orientation)){
      ST._thumbPrev[key] = readThumbFrame(th, orientation);
    }
    seg.querySelectorAll('.stab').forEach(b => {
      if(!(b instanceof HTMLButtonElement)) return;
      ST._btnPrev[key + '|' + b.dataset.val] = b.classList.contains('bcollapsed');
    });
  });
  host.querySelectorAll('.cfgdetail').forEach(d => {
    if(!(d instanceof HTMLElement)) return;
    if(!(d instanceof HTMLElement)) return;
    if(d.dataset.detailId) ST._detailPrev[d.dataset.detailId] = d.classList.contains('open');
  });
}

export function captureThumbs(target:CfgTarget='cfgSel'){
  ST._thumbPrev = {};
  ST._btnPrev = {};
  ST._detailPrev = {};
  captureThumbsInto(target);
}

function normalizeDetailOption(v:DetailInput):DetailOptionInput{
  return v && typeof v === 'object' ? v as DetailOptionInput : {value:v};
}

function cfgDetailNode(key:string, opt:DetailInput){
  const o = normalizeDetailOption(opt);
  const info = cfgDetail(key, o.value, {option:o.label, field:o.axisLabel});
  if(!info) return null;
  const d = document.createElement('div');
  d.className = 'cfgdetail';
  d.dataset.detailId = cfgDetailId(key, o.value);
  d.setAttribute('aria-hidden', 'true');
  d.innerHTML = '<div class="cfgdt"><span>' + esc(info.field) + '</span><b>' + esc(info.option) + '</b></div>'
    + '<div class="cfgdi">' + esc(info.intro) + '</div><div class="cfgdb">' + esc(info.body) + '</div>'
    + (info.note ? '<div class="cfgdn">' + esc(info.note) + '</div>' : '');
  const editBuilderCopy=ST.hooks&&ST.hooks.editBuilderCopy;
  if(typeof editBuilderCopy === 'function'){
    const bar = document.createElement('div');
    bar.className = 'cfgcopybar';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cfgcopyedit';
    b.textContent = 'Edit copy';
    b.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      editBuilderCopy({
        id:info.id,
        fieldOwner:'builder_copy',
        decisionTreeLinked:!!info.decisionTreeLinked,
        generatedLabels:info.generatedLabels || {field:o.axisLabel || info.field, option:o.label || info.option},
        fallback:info.fallback || {},
        current:{title:info.field, intro:info.intro, body:info.body, note:info.note || ''}
      });
    });
    bar.appendChild(b);
    d.appendChild(bar);
  }
  return d;
}

export function appendCfgDetails(w:HTMLElement, key:string, values:DetailInput[]){
  const seen = new Set<string>();
  values.forEach(v => {
    const o = normalizeDetailOption(v);
    const id = cfgDetailId(key, o.value);
    if(seen.has(id)) return;
    seen.add(id);
    const d = cfgDetailNode(key, o);
    if(d) w.appendChild(d);
  });
}

export function syncCfgDetailDrawers(target:CfgTarget='cfgSel'){
  ensureCfgUiState();
  const host = cfgHost(target);
  if(!host) return;
  const openId = CONFIGURATION_STATE.cfgDetailKey || '';
  const prev = ST._detailPrev || {};
  host.querySelectorAll('.cfgdetail').forEach(d => {
    if(!(d instanceof HTMLElement)) return;
    const open = d.dataset.detailId === openId;
    const was = prev[d.dataset.detailId||''];
    d.setAttribute('aria-hidden', open ? 'false' : 'true');
    d.inert = !open;
    if(was !== undefined && was !== open){
      d.classList.add('dnoanim');
      d.classList.toggle('open', was);
      d.getBoundingClientRect();
      requestAnimationFrame(() => {
        d.classList.remove('dnoanim');
        d.classList.toggle('open', open);
      });
    } else {
      d.classList.toggle('open', open);
      requestAnimationFrame(() => d.classList.remove('dnoanim'));
    }
  });
  host.querySelectorAll('.seg.fused').forEach(element => {
    if(!(element instanceof HTMLSpanElement)) return;
    const seg=element as FusedSegment;
    const key = seg._fsKey || seg.dataset.detailKey || '';
    const candidate=seg.querySelector('.stab.on');
    const b=candidate instanceof HTMLButtonElement?candidate:null;
    if(!b) return;
    const id=cfgDetailId(key, b.dataset.val);
    const hasDetail=[...host.querySelectorAll<HTMLElement>('.cfgdetail')].some(d=>d.dataset.detailId===id);
    if(hasDetail) b.setAttribute('aria-expanded', id === openId ? 'true' : 'false'); else b.removeAttribute('aria-expanded');
    seg.querySelectorAll('.stab:not(.on)').forEach(x=>x.removeAttribute('aria-expanded'));
    const live=[...seg.querySelectorAll('.stab')].filter(x=>!x.classList.contains('bcollapsed')).length;
    if(live<=1 && !hasDetail && !seg.classList.contains('stepper')) b.tabIndex=-1; else b.removeAttribute('tabindex');
    if(!seg.classList.contains('stepper')) seg.querySelectorAll('.stab').forEach(x=>x.setAttribute('aria-pressed', String(x.classList.contains('on'))));
  });
  ST._detailPrev = {};
}

function toggleCfgDetail(key:string, val:unknown, target:CfgTarget='cfgSel'){
  const id = cfgDetailId(key, val);
  setConfiguration('cfgDetailKey', CONFIGURATION_STATE.cfgDetailKey === id ? '' : id);
  syncCfgDetailDrawers(target);
}

function pickCfgOption(onPick:()=>void){
  setConfiguration('cfgDetailKey', '');
  onPick();
}

function wireCfgDetailHint(seg:FusedSegment, b:HTMLButtonElement, key:string, val:string){
  if(!cfgDetail(key, val)) return;
  let timer: TimerId | null = null;
  let hinted = false;
  const clearTimer = () => {
    if(timer !== null){
      clearTimeout(timer);
      timer = null;
    }
  };
  const arm = () => {
    clearTimer();
    if(hinted || !b.classList.contains('on') || b.classList.contains('bcollapsed') || b.getAttribute('aria-expanded') === 'true') return;
    timer = setTimeout(() => {
      timer = null;
      if(hinted || !b.classList.contains('on') || b.classList.contains('bcollapsed') || b.getAttribute('aria-expanded') === 'true') return;
      const h = b.getBoundingClientRect().height || seg.getBoundingClientRect().height || 40;
      seg.style.setProperty('--cfg-thumb-pulse-outset', Math.max(1, h * .05).toFixed(2) + 'px');
      hinted = true;
      seg.classList.remove('detailhint');
      seg.getBoundingClientRect();
      seg.classList.add('detailhint');
    }, 650);
  };
  const disarm = () => {
    clearTimer();
    hinted = false;
    seg.classList.remove('detailhint');
  };
  b.addEventListener('pointerenter', arm);
  b.addEventListener('focus', arm);
  b.addEventListener('pointerleave', disarm);
  b.addEventListener('blur', disarm);
  seg.addEventListener('animationend', e => {
    if(e.animationName === 'cfgThumbHint') seg.classList.remove('detailhint');
  });
}

export function mkFusedSeg(key:string, options:SegmentOption[], selVal:string|undefined, onPick:(value:string)=>void, target:CfgTarget='cfgSel'){
  const seg = document.createElement('span') as FusedSegment;
  seg.className = 'seg fused';
  watchThumb(seg);
  seg._fsKey = key;
  seg.dataset.detailKey = key;
  const groupLabel = options.find(o => o.axisLabel)?.axisLabel;
  seg.setAttribute('role', 'group');
  if(groupLabel) seg.setAttribute('aria-label', groupLabel);
  const thumb = document.createElement('span');
  thumb.className = 'segthumb noanim';
  seg.appendChild(thumb);
  const lastOn = options.reduce((acc, o, i) => o.on !== false ? i : acc, -1);
  options.forEach((o, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'stab' + (o.value === selVal ? ' on' : '') + (o.on === false ? ' bcollapsed bnoanim' : '') + (i === lastOn ? ' blast' : '');
    b.dataset.val = o.value;
    b.textContent = o.label;
    if(o.on === false){ b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); }
    wireCfgDetailHint(seg, b, key, o.value);
    b.onclick = () => {
      if(o.value === selVal){
        toggleCfgDetail(key, o.value, target);
        return;
      }
      pickCfgOption(() => onPick(o.value));
    };
    seg.appendChild(b);
  });
  const selOn = options.some(o => o.value === selVal && o.on !== false);
  thumb.style.opacity = selOn ? '1' : '0';
  return seg;
}

export function mkStepper(dim:MatrixDimension, value:number, onSet:(value:number)=>void, target:CfgTarget='cfgSel'){
  const w = document.createElement('span') as StepperCell;
  w.className = 'cs';
  w.dataset.dimId = dim.id;
  w._dim = dim;
  const name = dim.label||dim.id;
  const lab = document.createElement('span');
  lab.className = 'csl';
  lab.textContent = name;
  w.appendChild(lab);
  const seg = document.createElement('span');
  seg.className = 'seg fused stepper';
  const down = document.createElement('button');
  const up = document.createElement('button');
  const box = document.createElement('span');
  box.className = 'stepbox';
  const input = document.createElement('input');
  input.className = 'stepin';
  input.type = 'text';
  input.setAttribute('inputmode', 'numeric');
  input.setAttribute('pattern', '[0-9]*');
  input.setAttribute('aria-label', name);
  input.value = String(clampDimension(dim, value));
  box.appendChild(input);
  if(dim.unit){
    const unit = document.createElement('em');
    unit.textContent = dim.unit;
    box.appendChild(unit);
  }
  const active = () => w._dim || dim;
  const read = () => clampDimension(active(), input.value);
  const ends = () => {
    const cur = active(), now = read(), locked = cur.min>=cur.max || w.dataset.applies==='0';
    input.disabled = locked;
    down.disabled = locked || now<=cur.min;
    up.disabled = locked || now>=cur.max;
  };
  const commit = (next:number) => {
    const settled = clampDimension(active(), next);
    input.value = String(settled);
    ends();
    setConfiguration('cfgDetailKey', '');
    syncCfgDetailDrawers(target);
    onSet(settled);
  };
  const arm = (b:HTMLButtonElement, cls:string, glyph:string, verb:string, direction:number) => {
    b.type = 'button';
    b.className = 'stab ' + cls;
    b.textContent = glyph;
    b.setAttribute('aria-label', verb + ' ' + name);
    b.onclick = () => commit(stepDimension(active(), read(), direction));
  };
  arm(down, 'stepdn', '−', 'Decrease', -1);
  arm(up, 'stepup', '+', 'Increase', 1);
  input.addEventListener('change', () => commit(read()));
  input.addEventListener('blur', () => commit(read()));
  input.addEventListener('keydown', event => {
    const key = (event).key;
    if(key==='Enter'){ if(event.preventDefault) event.preventDefault(); commit(read()); return; }
    if(key!=='ArrowUp'&&key!=='ArrowDown') return;
    if(event.preventDefault) event.preventDefault();
    commit(stepDimension(active(), read(), key==='ArrowUp' ? 1 : -1));
  });
  seg.appendChild(down);
  seg.appendChild(box);
  seg.appendChild(up);
  w.appendChild(seg);
  ends();
  return w;
}

function syncStepper(cell:HTMLElement, dim:MatrixDimension, value:number, applies=true){
  (cell as StepperCell)._dim = dim;
  const input = cell.querySelector('.stepin');
  if(!(input instanceof HTMLElement)) return;
  const field = input as HTMLElement&{value?:string;disabled?:boolean};
  const settled = clampDimension(dim, value);
  const text = String(settled);
  if(field.value !== text) field.value = text;
  const locked = !applies || dim.min>=dim.max;
  field.disabled = locked;
  cell.dataset.applies = applies?'1':'0';
  cell.dataset.locked = dim.min>=dim.max?'1':'0';
  cell.querySelectorAll('.stab').forEach(button => {
    if(!(button instanceof HTMLElement)) return;
    const b = button as HTMLElement&{disabled?:boolean};
    const up = b.classList.contains('stepup');
    b.disabled = locked || (up ? settled>=dim.max : settled<=dim.min);
  });
}

export function positionThumbs(target:CfgTarget='cfgSel'){
  ensureCfgUiState();
  const host = cfgHost(target);
  if(!host) return;
  host.querySelectorAll('.seg.fused').forEach(element => {
    if(!(element instanceof HTMLSpanElement)) return;
    const seg=element as FusedSegment;
    if(isStepper(seg)) return;
    const key = seg._fsKey || seg.dataset.detailKey || '';
    const thumbCandidate = seg.querySelector('.segthumb');
    const thumb=thumbCandidate instanceof HTMLElement?thumbCandidate:null;
    if(!thumb) return;
    const orientation = fusedOrientation(seg);
    const selCandidate=seg.querySelector('.stab.on');
    const sel=selCandidate instanceof HTMLElement?selCandidate:null;
    const next = readSelectedFrame(sel, orientation);
    seg.querySelectorAll('.stab').forEach(b => {
      if(!(b instanceof HTMLButtonElement)) return;
      const nowC = b.classList.contains('bcollapsed');
      const wasC = ST._btnPrev[key + '|' + b.dataset.val];
      if(wasC !== undefined && wasC !== nowC){
        b.classList.add('bnoanim');
        b.classList.toggle('bcollapsed', wasC);
        b.getBoundingClientRect();
        requestAnimationFrame(() => {
          b.classList.remove('bnoanim');
          b.classList.toggle('bcollapsed', nowC);
        });
      } else {
        requestAnimationFrame(() => b.classList.remove('bnoanim'));
      }
    });
    if(!next.visible){
      thumb.style.opacity = '0';
      return;
    }
    thumb.style.opacity = '1';
    const prev = ST._thumbPrev[key];
    if(prev && !framesDiffer(prev, next)){
      thumb.classList.add('noanim');
      setThumbFrame(thumb, next);
      requestAnimationFrame(() => thumb.classList.remove('noanim'));
    } else if(prev){
      thumb.classList.add('noanim');
      setThumbFrame(thumb, prev);
      thumb.getBoundingClientRect();
      requestAnimationFrame(() => {
        thumb.classList.remove('noanim');
        setThumbFrame(thumb, next);
      });
    } else {
      thumb.classList.add('noanim');
      setThumbFrame(thumb, next);
      requestAnimationFrame(() => thumb.classList.remove('noanim'));
    }
  });
}

export function repositionThumbs(target:CfgTarget='cfgSel'){
  const host = cfgHost(target);
  if(!host) return;
  host.querySelectorAll('.seg.fused').forEach(element => {
    if(!(element instanceof HTMLSpanElement)) return;
    const seg=element as FusedSegment;
    if(isStepper(seg)) return;
    const thumbCandidate = seg.querySelector('.segthumb');
    const thumb=thumbCandidate instanceof HTMLElement?thumbCandidate:null;
    const selCandidate = seg.querySelector('.stab.on');
    const sel=selCandidate instanceof HTMLElement?selCandidate:null;
    if(!thumb) return;
    const next = readSelectedFrame(sel, fusedOrientation(seg));
    if(!next.visible){
      thumb.style.opacity = '0';
      return;
    }
    thumb.style.opacity = '1';
    thumb.classList.add('noanim');
    setThumbFrame(thumb, next);
    thumb.getBoundingClientRect();
    requestAnimationFrame(() => thumb.classList.remove('noanim'));
  });
}

function setRowOpen(cell:HTMLElement, open:boolean, animate:boolean, marginBottom:string){
  cell.setAttribute('aria-hidden', open?'false':'true');
  ['.stab','.stepin'].forEach(selector=>cell.querySelectorAll(selector).forEach(control=>{
    if(control instanceof HTMLElement) control.tabIndex = open&&!control.classList.contains('bcollapsed') ? 0 : -1;
  }));
  setDrawerOpen(cell, open, {
    animate,
    collapsedClass:'ccollapsed',
    noanimClass:'cnoanim',
    marginBottom,
    duration:340
  });
}

export function configurableAxisStates(axes:MatrixAxis[]|null|undefined, exclusions:Iterable<string>|null|undefined):ConfigurableAxisState[]{
  const ex = exclusions instanceof Set ? exclusions : new Set(exclusions || []);
  return (Array.isArray(axes) ? axes : []).filter(axis => !isIncludeField(null, axis.id) && !sizeKeyed(axis)).map(axis => ({
    axis,
    on:(Array.isArray(axis&&axis.values) ? axis.values : [])
      .some(value => !ex.has(axis.id + '|' + value.code))
  }));
}

export function configurableAxes(axes:MatrixAxis[]|null|undefined, exclusions:Iterable<string>|null|undefined){
  return configurableAxisStates(axes, exclusions).filter(state => state.on).map(state => state.axis);
}

export const LSCONFIG_TAB='monolith_builder_config_tab_v1';

function configTabScope(){ return String(PROJECT_STATE.projKey||PROJECT_STATE.dsKey||'project'); }

function readRememberedTabs():Record<string,string>{
  try{
    if(typeof localStorage==='undefined') return {};
    const raw=JSON.parse(localStorage.getItem(LSCONFIG_TAB)||'{}');
    if(!raw||typeof raw!=='object'||Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter((entry):entry is [string,string]=>typeof entry[1]==='string'));
  }catch(_){ return {}; }
}

function rememberedTab(){
  const scope=configTabScope();
  return String((CONFIGURATION_STATE.cfgTab&&CONFIGURATION_STATE.cfgTab[scope])||readRememberedTabs()[scope]||'');
}

function rememberTab(id:string){
  const scope=configTabScope();
  setConfiguration('cfgTab', {...(CONFIGURATION_STATE.cfgTab||{}), [scope]:id});
  try{
    if(typeof localStorage==='undefined') return;
    localStorage.setItem(LSCONFIG_TAB, JSON.stringify({...readRememberedTabs(), [scope]:id}));
  }catch(_){}
}

export function liveConfigTabs(tabs:MatrixTab[], fields:{tab?:string|undefined;on:boolean}[]):MatrixTab[]{
  return tabs.filter(tab=>fields.some(field=>field.on&&field.tab===tab.id));
}

export function activeConfigTab(live:MatrixTab[]){
  if(live.length<2) return '';
  const held=rememberedTab();
  if(live.some(tab=>tab.id===held)) return held;
  return at(live,0).id;
}

export function configTabButtonId(tabId:string){ return 'cfgtab-'+tabId; }

export function mkConfigTabs(tabs:MatrixTab[], activeId:string, panelId:string, onPick:(id:string)=>void){
  const list=document.createElement('div');
  list.className='cfgtabs';
  list.setAttribute('role','tablist');
  list.setAttribute('aria-label','Configuration pages');
  const turn=(index:number)=>{
    const tab=tabs[(index+tabs.length)%tabs.length];
    if(tab&&tab.id!==activeId) onPick(tab.id);
  };
  tabs.forEach((tab,index)=>{
    const b=document.createElement('button');
    b.type='button';
    b.className='cfgtab';
    b.id=configTabButtonId(tab.id);
    b.dataset.val=tab.id;
    b.textContent=tab.label;
    b.setAttribute('role','tab');
    const open=tab.id===activeId;
    b.setAttribute('aria-selected',open?'true':'false');
    if(panelId) b.setAttribute('aria-controls',panelId);
    b.tabIndex=open?0:-1;
    b.onclick=()=>turn(index);
    b.addEventListener('keydown',event=>{
      const key=(event).key;
      if(key!=='ArrowRight'&&key!=='ArrowLeft'&&key!=='ArrowDown'&&key!=='ArrowUp'&&key!=='Home'&&key!=='End') return;
      event.preventDefault();
      if(key==='Home') turn(0);
      else if(key==='End') turn(tabs.length-1);
      else turn(index+(key==='ArrowRight'||key==='ArrowDown'?1:-1));
    });
    list.appendChild(b);
  });
  return list;
}

export function tabRowScrollTo(scrollLeft:number, width:number, start:number, end:number, pad:number){
  if(start-pad<scrollLeft) return Math.max(0,start-pad);
  if(end+pad>scrollLeft+width) return Math.min(start-pad,end+pad-width);
  return scrollLeft;
}

function revealOpenTab(strip:HTMLElement){
  const tab=strip.querySelector('.cfgtab[aria-selected="true"]');
  if(!(tab instanceof HTMLElement)||!strip.isConnected) return;
  const row=strip.getBoundingClientRect(), box=tab.getBoundingClientRect();
  if(!row.width) return;
  const pad=parseFloat(getComputedStyle(strip).scrollPaddingInlineStart)||0;
  const start=box.left-row.left+strip.scrollLeft;
  strip.scrollLeft=tabRowScrollTo(strip.scrollLeft,strip.clientWidth,start,start+box.width,pad);
}

function focusIsIn(node:Element){
  try{
    const active=typeof document==='undefined'?null:document.activeElement;
    return !!active&&node.contains(active);
  }catch(_){ return false; }
}

export function renderConfigHead(head:Element, live:MatrixTab[], activeTab:string, panelId:string, onPick:(id:string)=>void){
  head.classList.toggle('hastabs', !!activeTab);
  const slot=head.querySelector('.pvTitle');
  if(!slot) return;
  if(!activeTab){
    slot.textContent='';
    return;
  }
  const held=focusIsIn(slot);
  const prior=slot.querySelector('.cfgtabs');
  const kept=prior?prior.scrollLeft:0;
  slot.textContent='';
  const strip=mkConfigTabs(live,activeTab,panelId,onPick);
  slot.appendChild(strip);
  strip.scrollLeft=kept;
  revealOpenTab(strip);
  requestAnimationFrame(()=>revealOpenTab(strip));
  if(!held) return;
  strip.querySelectorAll('.cfgtab').forEach(button=>{
    if(button instanceof HTMLElement&&button.getAttribute('aria-selected')==='true') button.focus();
  });
}

function holdScroll(host:HTMLElement){
  const held:{node:HTMLElement;top:number}[]=[];
  for(let node:HTMLElement|null=host; node; node=node.parentElement){
    if(node.scrollTop>0) held.push({node,top:node.scrollTop});
  }
  const restore=()=>held.forEach(({node,top})=>{ if(node.scrollTop!==top) node.scrollTop=top; });
  return ()=>{ if(!held.length) return; restore(); requestAnimationFrame(restore); };
}

export function buildConfigPanel(opts:BuildConfigPanelOptions={}){
  const host = cfgHost(opts.target || 'cfgSel');
  if(!host || !MATRIX_STATE.MAT) return;
  host.classList.add('cfg-selector');
  const rerender = typeof opts.rerender === 'function' ? opts.rerender : buildConfigPanel;
  const preview = typeof opts.preview === 'function' ? opts.preview : (() => {});
  const syncUrl = typeof opts.syncUrl === 'function' ? opts.syncUrl : (() => {});
  captureThumbs(host);
  const keepScroll = holdScroll(host);
  const ex = optExclusions(), axById:Record<string,MatrixAxis> = {};
  MATRIX_STATE.MAT.axes.forEach(a => { axById[a.id] = a; });
  const ttl = opts.titleTarget===false ? null : document.querySelector(opts.titleTarget||'#cfgBar .cfgttl');
  const dims = matrixDimensions(MATRIX_STATE.MAT);
  if(dims.length) setConfiguration('cfgSize', {...(CONFIGURATION_STATE.cfgSize||{}), ...dimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize)});
  const tabs = matrixTabs(MATRIX_STATE.MAT);
  const inBuild = tabs.filter(tab => {
    const include = tabIncludeField(MATRIX_STATE.MAT, tab);
    return !include || CONFIGURATION_STATE.treeCfg?.[include] !== 'N';
  });
  const leftOut = new Set(tabs.filter(tab => !inBuild.includes(tab)).map(tab => tab.id));
  const allCells = configurableAxisStates(MATRIX_STATE.MAT.axes.filter(axis => !isIncludeField(MATRIX_STATE.MAT, axis.id) && !sizeKeyed(axis)), ex);
  const allDimStates = offeredDimensions(MATRIX_STATE.MAT).map(dim => ({dim:dim.tabs ? {...dim, tab:fieldTab(MATRIX_STATE.MAT, dim, CONFIGURATION_STATE.treeCfg)||''} : dim, on:dimensionApplies(dim, CONFIGURATION_STATE.treeCfg)}));
  const live = ttl ? liveConfigTabs(inBuild, [
    ...allCells.map(state => ({tab:state.axis.tab, on:state.on})),
    ...allDimStates.map(state => ({tab:state.dim.tab, on:state.on}))
  ]) : [];
  const activeTab = activeConfigTab(live);
  if(ttl) setLiveConfigPages(live.map(tab=>tab.id));
  if(ttl) setConfiguration('cfgPreviewTab', {...(CONFIGURATION_STATE.cfgPreviewTab||{}),[configTabScope()]:activeTab});
  const onPage = (field:{tab?:string}) => activeTab ? fieldOnTab(field, activeTab) : !leftOut.has(field.tab||'');
  const cells = allCells.filter(state => onPage(state.axis));
  const dimStates = allDimStates.filter(state => onPage(state.dim));
  const shownDims = dimStates.map(state => state.dim);
  const cfgSig = 'matrix:' + MATRIX_STATE.MAT.axes.map(a => a.id).join('|') + (dims.length ? '+dim:' + dims.map(d => d.id).join('|') : '') + (activeTab ? '+tab:' + activeTab : '');
  if(host.dataset.cfgSig !== cfgSig){
    host.innerHTML = '';
    host.dataset.cfgSig = cfgSig;
  }
  const pickAxis = (axisId:string, val:string) => {
    pickCfgValue(axisId, val);
    rerender();
    preview();
  };
  const setDim = (id:string, value:number) => {
    if(opts.sizeCommand){ runCommand(opts.sizeCommand, {key:id, value}); return; }
    setConfiguration('cfgSize', {...(CONFIGURATION_STATE.cfgSize||{}), [id]:value});
    applySizeKeys(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize);
    rerender();
    preview();
  };
  const mkAxis = (a:MatrixAxis, existing:HTMLElement|null=null):HTMLElement|null => {
    if(!a) return null;
    const w = existing || document.createElement('span');
    w.className = 'cs';
    w.dataset.axisId = a.id;
    w.innerHTML = '';
    const lab = document.createElement('span');
    lab.className = 'csl';
    lab.textContent = a.label||a.id;
    w.appendChild(lab);
    const segOpts:SegmentOption[] = a.values.map(v => ({label:must(axisValueLabel(a, v, CONFIGURATION_STATE.treeCfg),'axis value label'), value:v.code, axisLabel:a.label||a.id, on:!ex.has(a.id + '|' + v.code)}));
    w.appendChild(mkFusedSeg(a.id, segOpts, CONFIGURATION_STATE.treeCfg[a.id], val => pickAxis(a.id, val), host));
    appendCfgDetails(w, a.id, segOpts);
    return w;
  };
  if(ttl) renderConfigHead(ttl, live, activeTab, host.id||'', id => {
    rememberTab(id);
    host.scrollTop = 0;
    rerender();
    preview(true);
  });
  if(activeTab){
    host.setAttribute('role', 'tabpanel');
    host.setAttribute('aria-labelledby', configTabButtonId(activeTab));
  } else {
    host.removeAttribute('role');
    host.removeAttribute('aria-labelledby');
  }
  const lastOpenDim = dimStates.reduce((last,state,index)=>state.on?index:last,-1);
  const liveAxes = new Set(cells.map(cell => cell.axis.id));
  const existingCells = new Map<string,HTMLElement>();
  host.querySelectorAll('.cs[data-axis-id]').forEach(cell => {
    if(!(cell instanceof HTMLElement)||!cell.dataset.axisId) return;
    if(liveAxes.has(cell.dataset.axisId)) existingCells.set(cell.dataset.axisId,cell); else cell.remove();
  });
  const firstBuild = !existingCells.size;
  const lastOpen = cells.reduce((last,cell,index)=>cell.on?index:last,-1);
  cells.forEach((state,index) => {
    const prior = existingCells.get(state.axis.id)||null;
    const wasOpen = prior ? prior.dataset.on !== '0' : state.on;
    const wasLast = !!prior&&prior.classList.contains('clast');
    const cell = (!prior||state.on ? mkAxis(state.axis,prior) : prior);
    if(!cell) return;
    const isLast = state.on&&index===lastOpen&&lastOpenDim<0;
    cell.classList.toggle('clast',isLast);
    host.appendChild(cell);
    const animateAxis = !firstBuild&&!!prior&&wasOpen!==state.on;
    const marginBottom = state.on ? (isLast?'0px':'13px') : (wasLast?'0px':'13px');
    setRowOpen(cell,state.on,animateAxis,marginBottom);
    cell.dataset.on = state.on?'1':'0';
  });
  const existingDims = new Map<string,HTMLElement>();
  host.querySelectorAll('.cs[data-dim-id]').forEach(cell => {
    if(!(cell instanceof HTMLElement)||!cell.dataset.dimId) return;
    if(shownDims.some(dim => dim.id===cell.dataset.dimId)) existingDims.set(cell.dataset.dimId,cell); else cell.remove();
  });
  if(shownDims.length){
    const sizes = effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg);
    dimStates.forEach(({dim,on},index) => {
      const eff = effectiveDimension(dim, CONFIGURATION_STATE.treeCfg);
      const prior = existingDims.get(dim.id)||null;
      const wasOpen = prior ? prior.dataset.on !== '0' : on;
      const wasLast = !!prior&&prior.classList.contains('clast');
      const shown = on ? must(sizes[dim.id],'size of '+dim.id) : clampDimension(eff, CONFIGURATION_STATE.cfgSize?.[dim.id]);
      const cell = prior || mkStepper(eff, shown, value => setDim(dim.id, value), host);
      syncStepper(cell, eff, shown, on);
      const isLast = on&&index===lastOpenDim;
      cell.classList.toggle('clast', isLast);
      host.appendChild(cell);
      const animateDim = !firstBuild&&!!prior&&wasOpen!==on;
      const marginBottom = on ? (isLast?'0px':'13px') : (wasLast?'0px':'13px');
      setRowOpen(cell,on,animateDim,marginBottom);
      cell.dataset.on = on?'1':'0';
    });
  }
  host.querySelector('[data-printer-clearance]')?.remove();
  host.querySelector('[data-size-unstored]')?.remove();
  host.querySelector('[data-contributor-problem]')?.remove();
  const unstored = unstoredSizeKey(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg);
  if(unstored && shownDims.length){
    const notice=document.createElement('div');notice.className='cfgdn';
    notice.dataset.sizeUnstored=unstored.id;notice.setAttribute('role','status');
    notice.textContent=unstoredSizeText(String(PROJECT_STATE.DS?.label||'project'),String(CONFIGURATION_STATE.treeCfg[unstored.id]),unstored.values.map(value=>value.code));
    host.appendChild(notice);
  }
  const problems = contributorProblems();
  if(problems.length){
    const notice=document.createElement('div');notice.className='cfgdn';
    notice.dataset.contributorProblem='1';notice.setAttribute('role','status');
    notice.textContent=problems.join(' ');
    host.appendChild(notice);
  }
  const activeTabEntry = live.find(tab => tab.id === activeTab);
  if(PROJECT_STATE.DS?.generated==='frame'&&activeTabEntry&&MATRIX_STATE.MAT.axes.some(axis=>(axis.id==='family'||axis.id==='type'||axis.id==='shortshaft')&&axis.tab===activeTab)){
    const warnings=printerGantrySelection(CONFIGURATION_STATE.treeCfg||{},MATRIX_STATE.MAT).warnings;
    if(warnings.length){
      const notice=document.createElement('div');notice.className='cfgdn';
      notice.dataset.printerClearance='';notice.setAttribute('role','status');
      notice.textContent=warnings.join(' ');host.appendChild(notice);
    }
  }
  host.querySelector('[data-build-choice]')?.remove();
  const choice = selectorBuildChoice(PROJECT_STATE.projKey||'', CONFIGURATION_STATE.treeCfg||{});
  if(choice){
    const row = document.createElement('span');
    row.className = 'cs';
    row.dataset.buildChoice = choice.id;
    const lab = document.createElement('span');
    lab.className = 'csl';
    lab.textContent = choice.label;
    row.appendChild(lab);
    row.appendChild(mkFusedSeg('build-choice-'+choice.id, choice.options.map(option => ({label:option.label, value:option.value, axisLabel:choice.label, on:true})), choice.value, value => choice.pick(value), host));
    row.style.marginBottom = '13px';
    host.prepend(row);
  }
  positionThumbs(host);
  syncCfgDetailDrawers(host);
  keepScroll();
  syncUrl();
}
