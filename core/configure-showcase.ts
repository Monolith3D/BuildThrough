import * as THREE from 'three';
import { ST } from './state.js';
import { PLAYER_STATE } from './state-player.js';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const CONFIG_SHOWCASE_RPM=1;
const CONFIG_SHOWCASE_MANUAL_IDLE_MS=60_000;
const CONFIG_SHOWCASE_SESSION_IDLE_MS=300_000;
const CONFIG_SHOWCASE_RETURN_MS=900;
export const CONFIG_SHOWCASE_STORAGE_KEY='monolith_builder_showcase_spin_v1';
export const CONFIG_SHOWCASE_RADIANS_PER_MS=CONFIG_SHOWCASE_RPM*Math.PI*2/60_000;

const CAD_Z_AXIS=new THREE.Vector3(0,1,0);

interface ConfigureShowcaseView { position:THREE.Vector3;target:THREE.Vector3;up:THREE.Vector3 }
interface ConfigureShowcaseReturn {
  at:number;from:ConfigureShowcaseView;targetFrom:THREE.Vector3;targetTo:THREE.Vector3;home:ConfigureShowcaseView;
  fromDir:THREE.Vector3;fromRadius:number;toRadius:number;turn:THREE.Quaternion;
}
interface ConfigureShowcaseStatus {
  enabled:boolean;active:boolean;manual:boolean;suspended:boolean;returning:boolean;state:string;lastActivityAt:number;
}
interface ConfigureShowcase {
  enter:(at?:number)=>ConfigureShowcaseStatus;exit:()=>ConfigureShowcaseStatus;
  setEnabled:(value:unknown,at?:number)=>ConfigureShowcaseStatus;noteActivity:(at?:number)=>ConfigureShowcaseStatus;
  noteViewportInput:(at?:number)=>ConfigureShowcaseStatus;resume:(at?:number)=>ConfigureShowcaseStatus;
  preserveSpinningView:<T>(run:(()=>T)|null|undefined)=>T|undefined;tick:(at?:number)=>boolean;status:()=>ConfigureShowcaseStatus;
}
interface ConfigureShowcaseOptions {
  enabled?:boolean;manualIdleMs?:number;sessionIdleMs?:number;returnMs?:number;homeView?:()=>ConfigureShowcaseView|null;
}
interface ShowcaseActivityOptions { root?:Document|HTMLElement;controls?:OrbitControls }

function finiteTime(value:unknown){ return Number.isFinite(value)?Number(value):performance.now(); }
function easeOutQuart(q:number){ return 1-Math.pow(1-Math.max(0,Math.min(1,q)),4); }
function viewSnapshot():ConfigureShowcaseView|null{
  if(!ST.camera||!ST.controls) return null;
  return {
    position:ST.camera.position.clone(),
    target:ST.controls.target.clone(),
    up:ST.camera.up.clone()
  };
}
function applyView(view:ConfigureShowcaseView|null|undefined){
  if(!view||!ST.camera||!ST.controls) return false;
  ST.camera.position.copy(view.position);
  ST.controls.target.copy(view.target);
  ST.camera.up.copy(view.up).normalize();
  ST.camera.lookAt(ST.controls.target);
  ST.controls.update();
  return true;
}

export function measureConfigureHomeView(fit:(()=>unknown)|null|undefined){
  if(typeof fit!=='function') return viewSnapshot();
  const live=viewSnapshot();
  if(!live) return null;
  fit();
  const home=viewSnapshot();
  applyView(live);
  return home;
}

export function readConfigureShowcaseEnabled(storage:Pick<Storage,'getItem'>|null=globalThis.localStorage, media:((query:string)=>MediaQueryList)|undefined=globalThis.matchMedia){
  try{
    const raw=storage&&storage.getItem(CONFIG_SHOWCASE_STORAGE_KEY);
    if(raw==='0') return false;
    if(raw==='1') return true;
  }catch(_){ }
  try{ if(typeof media==='function'&&media('(prefers-reduced-motion: reduce)').matches) return false; }catch(_){ }
  return true;
}

export function persistConfigureShowcaseEnabled(enabled:boolean, storage:Pick<Storage,'setItem'>|null=globalThis.localStorage){
  try{ if(storage) storage.setItem(CONFIG_SHOWCASE_STORAGE_KEY,enabled?'1':'0'); return true; }
  catch(_){ return false; }
}

export function syncConfigureShowcaseButton(button:HTMLElement|null|undefined, showcase:ConfigureShowcase|null|undefined){
  if(!button||!showcase) return;
  const status=showcase.status();
  button.classList.toggle('on',status.enabled);
  button.setAttribute('aria-pressed',status.enabled?'true':'false');
  button.title=status.enabled?'Turn showcase rotation off':'Turn showcase rotation on';
}

export function bindConfigureShowcaseActivity(showcase:ConfigureShowcase|null|undefined, options:ShowcaseActivityOptions={}){
  const root=options.root||globalThis.document;
  const controls=options.controls||ST.controls;
  if(!showcase||!root||typeof root.addEventListener!=='function') return ()=>{};
  const activity=()=>showcase.noteActivity();
  const viewport=()=>showcase.noteViewportInput();
  ['pointerdown','keydown','input','change','wheel'].forEach(type=>root.addEventListener(type,activity,{capture:true,passive:type==='wheel'}));
  if(controls&&typeof controls.addEventListener==='function') controls.addEventListener('start',viewport);
  return ()=>{
    ['pointerdown','keydown','input','change','wheel'].forEach(type=>root.removeEventListener(type,activity,{capture:true}));
    if(controls&&typeof controls.removeEventListener==='function') controls.removeEventListener('start',viewport);
  };
}

export function createConfigureShowcase(options:ConfigureShowcaseOptions={}):ConfigureShowcase{
  let enabled=options.enabled!==false;
  let active=false, manual=false, suspended=false, returning:ConfigureShowcaseReturn|null=null;
  let lastActivityAt=0, lastTickAt=0;
  const manualIdleMs=Number(options.manualIdleMs)||CONFIG_SHOWCASE_MANUAL_IDLE_MS;
  const sessionIdleMs=Number(options.sessionIdleMs)||CONFIG_SHOWCASE_SESSION_IDLE_MS;
  const returnMs=Number(options.returnMs)||CONFIG_SHOWCASE_RETURN_MS;

  function status(){
    const state=!enabled?'disabled':!active?'inactive':suspended?'suspended':manual?'manual':returning?'returning':'spinning';
    return {enabled,active,manual,suspended,returning:!!returning,state,lastActivityAt};
  }
  function publish(){
    const value=status();
    if(typeof document!=='undefined'&&document.documentElement){
      document.documentElement.dataset.configureShowcase=value.state;
      document.documentElement.dataset.configureShowcaseEnabled=value.enabled?'true':'false';
    }
    return value;
  }
  function enter(at=performance.now()){
    at=finiteTime(at);
    active=true; manual=false; suspended=false; returning=null;
    lastActivityAt=at; lastTickAt=at;
    return publish();
  }
  function exit(){
    active=false; manual=false; suspended=false; returning=null; lastTickAt=0;
    return publish();
  }
  function setEnabled(value:unknown, at=performance.now()){
    enabled=!!value; at=finiteTime(at);
    manual=false; suspended=false; returning=null; lastActivityAt=at; lastTickAt=at;
    return publish();
  }
  function noteActivity(at=performance.now()){
    if(!active) return status();
    at=finiteTime(at);
    const wasSuspended=suspended;
    lastActivityAt=at; lastTickAt=at; suspended=false;
    return wasSuspended?publish():status();
  }
  function noteViewportInput(at=performance.now()){
    noteActivity(at);
    if(active&&enabled){ manual=true; returning=null; }
    return publish();
  }
  function resume(at=performance.now()){
    noteActivity(at);
    manual=false; returning=null;
    return publish();
  }
  function preserveSpinningView<T>(run:(()=>T)|null|undefined):T|undefined{
    if(typeof run!=='function') return undefined;
    const preserved=status().state==='spinning'?viewSnapshot():null;
    try{ return run(); }
    finally{
      if(preserved&&ST.camera&&ST.controls){
        const direction=preserved.position.clone().sub(preserved.target);
        const fittedRadius=ST.camera.position.distanceTo(ST.controls.target);
        if(direction.lengthSq()>0&&fittedRadius>0){
          direction.normalize();
          ST.camera.position.copy(ST.controls.target).addScaledVector(direction,fittedRadius);
          ST.camera.up.copy(CAD_Z_AXIS);
          ST.camera.lookAt(ST.controls.target);
          ST.controls.update();
        }
      }
    }
  }
  function beginReturn(at:number){
    const home=typeof options.homeView==='function'?options.homeView():null;
    const from=viewSnapshot();
    if(!home||!from){ manual=false; returning=null; lastTickAt=at; return false; }
    const fromOffset=from.position.clone().sub(from.target), toOffset=home.position.clone().sub(home.target);
    const fromRadius=fromOffset.length(), toRadius=toOffset.length();
    if(!(fromRadius>0)||!(toRadius>0)){ manual=false; returning=null; lastTickAt=at; return false; }
    const fromDir=fromOffset.multiplyScalar(1/fromRadius), toDir=toOffset.multiplyScalar(1/toRadius);
    returning={
      at,from,targetFrom:from.target.clone(),targetTo:home.target.clone(),home,
      fromDir,fromRadius,toRadius,
      turn:new THREE.Quaternion().setFromUnitVectors(fromDir,toDir)
    };
    manual=false;
    publish();
    return true;
  }
  function tick(at=performance.now()){
    at=finiteTime(at);
    if(!active||!enabled||!ST.camera||!ST.controls||PLAYER_STATE.camTween||PLAYER_STATE.pvTrans) return false;
    if(at-lastActivityAt>=sessionIdleMs){
      if(!suspended){ suspended=true; returning=null; publish(); }
      lastTickAt=at;
      return false;
    }
    if(suspended) return false;
    if(manual){
      lastTickAt=at;
      if(at-lastActivityAt<manualIdleMs) return false;
      beginReturn(at);
    }
    if(returning){
      const q=Math.max(0,Math.min(1,(at-returning.at)/returnMs)), k=easeOutQuart(q);
      const target=returning.targetFrom.clone().lerp(returning.targetTo,k);
      const turn=new THREE.Quaternion().identity().slerp(returning.turn,k);
      const dir=returning.fromDir.clone().applyQuaternion(turn).normalize();
      const radius=returning.fromRadius+(returning.toRadius-returning.fromRadius)*k;
      ST.controls.target.copy(target);
      ST.camera.position.copy(target).addScaledVector(dir,radius);
      ST.camera.up.copy(returning.from.up).lerp(returning.home.up,k).normalize();
      ST.camera.lookAt(ST.controls.target);
      ST.controls.update();
      if(q>=1){ applyView(returning.home); returning=null; lastTickAt=at; publish(); }
      return true;
    }
    const dt=Math.max(0,Math.min(100,at-lastTickAt));
    lastTickAt=at;
    if(!(dt>0)) return false;
    const offset=ST.camera.position.clone().sub(ST.controls.target);
    if(!(offset.lengthSq()>0)) return false;
    offset.applyAxisAngle(CAD_Z_AXIS,CONFIG_SHOWCASE_RADIANS_PER_MS*dt);
    ST.camera.position.copy(ST.controls.target).add(offset);
    ST.camera.up.copy(CAD_Z_AXIS);
    ST.camera.lookAt(ST.controls.target);
    ST.controls.update();
    return true;
  }

  publish();
  return {enter,exit,setEnabled,noteActivity,noteViewportInput,resume,preserveSpinningView,tick,status};
}
