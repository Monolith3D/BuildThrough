import { ST } from './state.js';
import { setSurfaces } from './state-surfaces.js';
import { at } from './checked.js';

export interface AppCommand { handler:(detail?:unknown)=>unknown;meta:object }
export interface UiMode {
  id:string;classes:string[];returnTo:((detail:unknown,mode:UiMode)=>void)|null;
  onExit:((detail:unknown,mode:UiMode)=>void)|null;onKey:((event:KeyboardEvent,mode:UiMode)=>ModeKeyResult)|null;
  restoreFocus:(Element&{focus?:()=>void})|null;
}
type ModeKeyResult=boolean|'stop'|'handled'|{preventDefault?:boolean;stopPropagation?:boolean}|null|undefined;
export interface SaveStatus { targets:Set<HTMLElement>;clearTimer:ReturnType<typeof setTimeout>|null;state:string;text:string }
type ControlElement=HTMLElement&{
  value?:unknown;checked?:boolean;
  __appCommandClick?:(event:MouseEvent)=>void;
  __appCommandKey?:((event:KeyboardEvent)=>void)|null;
  __appChangeCommandHandlers?:Record<string,(event:Event)=>void>;
};
type ControlTarget=string|ControlElement|null|undefined;
interface CommandOptions {
  detail?:Record<string,unknown>|((event:Event,element:ControlElement)=>object);preventDefault?:boolean;stopPropagation?:boolean;
  beforeRun?:(event:Event,element:ControlElement)=>void;keyboard?:boolean;event?:string;
}
interface ModeOptions {
  classes?:readonly string[];returnTo?:UiMode['returnTo'];onExit?:UiMode['onExit'];onKey?:UiMode['onKey'];
  restoreFocus?:boolean;onEnter?:(mode:UiMode)=>void;exitDetail?:unknown;
}
export type SurfaceFlag='builderOn'|'configOn'|'delivOn'|'aboutOn'|'primerOn'|'guideOn'|'introOn'|'builderPreview';
interface SurfaceOptions extends ModeOptions { flag?:SurfaceFlag;detail?:unknown;className?:string }

const later=(fn:()=>void)=>{ if(typeof requestAnimationFrame==='function') requestAnimationFrame(fn); else setTimeout(fn,0); };
const elOf=(x:ControlTarget):ControlElement|null=>typeof x==='string' ? document.getElementById(x) : x||null;

function ensureControl(){
  if(!ST.commands) ST.commands=new Map();
  if(!ST.uiModes) ST.uiModes=[];
  if(!ST.saveStatus) ST.saveStatus={targets:new Set(), clearTimer:null, state:'idle', text:''};
  if(typeof ST._dlgOpen==='undefined') ST._dlgOpen=false;
  return ST;
}

export function initAppControl(opts:{saveTargets?:ControlTarget[]}={}){
  ensureControl();
  (opts.saveTargets||[]).forEach(addSaveStatusTarget);
  return ST;
}

export function registerCommand(id:string, handler:(detail?:unknown)=>unknown, meta:object={}){
  ensureControl();
  if(!id || typeof handler!=='function') throw new Error('registerCommand(id, handler) required');
  ST.commands.set(id, {handler, meta});
  return id;
}

export function unregisterCommand(id:string){
  ensureControl();
  return ST.commands.delete(id);
}

export function runCommand(id:string, detail?:unknown){
  ensureControl();
  const cmd=ST.commands.get(id);
  if(!cmd) throw new Error('Unknown command: '+id);
  return cmd.handler(detail);
}

export function bindCommand(target:ControlTarget, id:string, opts:CommandOptions={}){
  ensureControl();
  const el=elOf(target);
  if(!el) return null;
  el.dataset.command=id;
  const detailFor=(e:Event)=>{
    const d=typeof opts.detail==='function' ? opts.detail(e, el) : (opts.detail||{});
    return {...d, event:e, target:el};
  };
  if(el.__appCommandClick) el.removeEventListener('click', el.__appCommandClick);
  if(el.__appCommandKey) el.removeEventListener('keydown', el.__appCommandKey);
  el.__appCommandClick=(e:MouseEvent)=>{
    if(opts.preventDefault!==false) e.preventDefault();
    if(opts.stopPropagation) e.stopPropagation();
    if(typeof opts.beforeRun==='function') opts.beforeRun(e, el);
    runCommand(id, detailFor(e));
  };
  el.addEventListener('click', el.__appCommandClick);
  el.__appCommandKey=null;
  if(opts.keyboard!==false){
    el.__appCommandKey=(e:KeyboardEvent)=>{
      if(e.key==='Enter'||e.key===' '||e.key==='Spacebar'){
        e.preventDefault();
        if(typeof opts.beforeRun==='function') opts.beforeRun(e, el);
        runCommand(id, detailFor(e));
      }
    };
    el.addEventListener('keydown', el.__appCommandKey);
  }
  return el;
}

export function enterMode(id:string, opts:ModeOptions={}):UiMode{
  ensureControl();
  if(!id) throw new Error('enterMode(id) required');
  const existing=ST.uiModes.find((m:UiMode)=>m.id===id);
  if(existing) return existing;
  const mode:UiMode={
    id,
    classes:[...(opts.classes||[])],
    returnTo:opts.returnTo||null,
    onExit:opts.onExit||null,
    onKey:opts.onKey||null,
    restoreFocus:opts.restoreFocus===false ? null : document.activeElement
  };
  ST.uiModes.push(mode);
  mode.classes.forEach(c=>document.body.classList.add(c));
  if(opts.onEnter) opts.onEnter(mode);
  return mode;
}

export function exitMode(id:string, detail?:unknown){
  ensureControl();
  const idx=[...ST.uiModes].reverse().findIndex(m=>m.id===id);
  if(idx<0) return null;
  const real=ST.uiModes.length-1-idx;
  const mode=at(ST.uiModes.splice(real,1),0);
  mode.classes.forEach((c:string)=>document.body.classList.remove(c));
  if(mode.onExit) mode.onExit(detail, mode);
  if(mode.returnTo){ const returnTo=mode.returnTo; later(()=>returnTo(detail, mode)); }
  else if(mode.restoreFocus && typeof mode.restoreFocus.focus==='function'){ const restoreFocus=mode.restoreFocus; later(()=>{ try{ restoreFocus.focus?.(); }catch(_){} }); }
  return mode;
}

export function enterExclusiveMode(id:string, exclusiveIds:readonly string[]=[], opts:ModeOptions={}){
  ensureControl();
  (exclusiveIds||[]).forEach(other=>{ if(other!==id) exitMode(other, opts.exitDetail); });
  return enterMode(id, opts);
}

export function enterSurfaceMode(id:string, surfaceIds:readonly string[]=[], opts:SurfaceOptions={}){
  const flag=opts.flag||null, onEnter=opts.onEnter, onExit=opts.onExit;
  return enterExclusiveMode(id, surfaceIds, {
    ...opts,
    onEnter:mode=>{ if(flag) setSurfaces(flag, true); if(onEnter) onEnter(mode); },
    onExit:(detail, mode)=>{ if(flag) setSurfaces(flag, false); if(onExit) onExit(detail, mode); }
  });
}

export function exitSurfaceMode(id:string, opts:SurfaceOptions={}){
  const mode=exitMode(id, opts.detail);
  if(mode) return mode;
  (opts.classes||[opts.className]).filter((c):c is string=>!!c).forEach(c=>document.body.classList.remove(c));
  if(opts.flag) setSurfaces(opts.flag, false);
  return null;
}

export function enterDialogMode(id:string, opts:ModeOptions={}){
  ensureControl();
  ST._dlgOpen=true;
  return enterMode(id, opts);
}

export function exitDialogMode(id:string, detail?:unknown){
  return exitMode(id, detail);
}

export function refreshDialogOpen(){
  ensureControl();
  let visible=false;
  try{ visible=!!document.querySelector('.dlgback:not([data-closing])'); }catch(_){}
  ST._dlgOpen=visible || ST.uiModes.some((m:UiMode)=>String(m.id||'').startsWith('dialog:'));
  return ST._dlgOpen;
}

export function handleModeKey(e:KeyboardEvent){
  ensureControl();
  for(let i=ST.uiModes.length-1;i>=0;i--){
    const mode=at(ST.uiModes,i);
    if(typeof mode.onKey!=='function') continue;
    const handled=mode.onKey(e, mode);
    if(handled){
      const obj=handled && typeof handled==='object' ? handled : null;
      const prevent = handled===true || (obj && obj.preventDefault!==false);
      const stop = handled===true || handled==='stop' || (obj && obj.stopPropagation!==false);
      if(prevent && e && typeof e.preventDefault==='function') e.preventDefault();
      if(stop && e && typeof e.stopPropagation==='function') e.stopPropagation();
      return true;
    }
  }
  return false;
}

export function addSaveStatusTarget(target:ControlTarget){
  ensureControl();
  const el=elOf(target);
  if(!el) return null;
  ST.saveStatus.targets.add(el);
  renderSaveStatus();
  return el;
}

function renderSaveStatus(){
  ensureControl();
  ST.saveStatus.targets.forEach((el:HTMLElement)=>{
    if(!el || !el.isConnected) return;
    el.textContent=ST.saveStatus.text||'';
    el.dataset.saveState=ST.saveStatus.state||'idle';
  });
}
