import { runtimeResourceURL } from './data-transport.js';
import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { ST } from './state.js';
import { LOOK_STATE, beginLookLoad, setLook } from './state-look.js';
import { AUTHORED_STATE } from './state-authored.js';
import { MODEL_STATE } from './state-model.js';
import { PROJECT_STATE } from './state-project.js';
import { SETTINGS_STATE, setSettings } from './state-settings.js';
import { at } from './checked.js';
import { bundleLacksData, fetchData, staticBundleId } from './data-transport.js';
import { BUILDER_DEPLOY, LSLOOK, LSLOOK_GLOBAL, LSLOOK_LOCK } from './constants.js';
import { readableTransparentMaterial, syncTransparentEdges } from './transparent-material.js';
import { invalidate } from './instance.js';
import { materialSigFromName } from './material-identity.js';
import { highlightBlend, highlightLightness } from './part-highlight.js';
import type { HighlightRGB } from './part-highlight.js';
import { clone, geometryKeyOfEntry } from './util.js';
import { loadResponse } from './save-response.js';
import { childPath, documentRefusal, isRecord, problemAt, requireArray, requireFiniteNumber, requireRecord, requireString, requireStringMap } from './doc-check.js';
import { DEFAULT_LIGHT_SETTINGS, BUILDER_BOUNCE_ELEVATION_DEG, BUILDER_ENVIRONMENT_HEIGHT, BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE, BUILDER_ENVIRONMENT_URL, BUILDER_ENVIRONMENT_WIDTH, BUILDER_LOOK_PROFILE, BUILDER_LOOK_VERSION, buildBuilderEnvironment, environmentNeutralizationGain, environmentTintKey, environmentTintRGB, fallbackEnvironmentScale, kelvinRGB, normalizeLightSettings, builderEnvironmentLuminance, tintEnvironmentData } from './environment.js';
import type { LightSettings, NormalizedLightSettings } from './environment.js';
import type { MaterialBucket, MaterialValues } from './materials.js';
import type { BuilderMaterial } from '../types/studio-three-userdata.js';
import { leaseOf } from './state-lease.js';

interface AppearanceLightSettings extends LightSettings { az?:number;el?:number;shadow?:number;blur?:number }
export interface LookDocument {
  version:number;_rev?:number;exposure?:number;env?:number;
  mats?:Record<string,Partial<MaterialValues>>;materialNames?:Record<string,string>;
  light?:AppearanceLightSettings;lightV?:number;matV?:number;
}
export type MaterialReferenceDocument=LookDocument;
export interface LookLoadStatus { reason:string;detail:string;recoveryAvailable:boolean;blocksSave?:boolean }
interface LookRecoveryRead { draft:LookDocument|null;error:string }
interface LoadLookOptions { requireMaterialReferences?:boolean }
interface StaticLookResult { doc:LookDocument|null;failure:string }

const _hlTint:HighlightRGB=[0,0,0];

function errorMessage(error:unknown){ return error instanceof Error?error.message:String(error||'unknown error'); }

export const LIGHT0={ ...DEFAULT_LIGHT_SETTINGS, az:325, el:40, shadow:0.30, blur:4 };
const GLOBAL_LOOK_DATASET='_global';

export function setupLight(){ const b=new THREE.Box3().setFromObject(ST.spreadRoot); if(b.isEmpty()){ applyLight(); return; }
  const sz=b.getSize(new THREE.Vector3()), diag=Math.max(sz.length(),1);
  ST.lightCenter=b.getCenter(new THREE.Vector3()); ST.lightRadius=diag;
  const sc=ST.keyLight.shadow.camera, h=diag*0.62;
  sc.left=-h; sc.right=h; sc.top=h; sc.bottom=-h; sc.near=0.5; sc.far=diag*3; sc.updateProjectionMatrix();
  if(!ST.groundMat){ ST.groundMat=new THREE.ShadowMaterial({transparent:true, opacity:ST.L.shadow, depthWrite:!BUILDER_DEPLOY});
    const W=Math.max(sz.x,sz.z)*3+200; const ground=new THREE.Mesh(new THREE.PlaneGeometry(W,W), ST.groundMat);
    ground.rotation.x=-Math.PI/2; ground.position.set(ST.lightCenter.x, b.min.y-0.5, ST.lightCenter.z); ground.receiveShadow=true; ground.renderOrder=-1; ST.scene.add(ground); }
  ST.pivot.traverse(o=>{ if('isMesh' in o&&o.isMesh){ Reflect.set(o,'castShadow',true); Reflect.set(o,'receiveShadow',true); } });
  applyLight(); }

const _ldir=new THREE.Vector3();

function placeLight(light:THREE.DirectionalLight, azDeg:number, elDeg:number, intensity:number){ const az=azDeg*Math.PI/180, el=elDeg*Math.PI/180;
  _ldir.set(Math.cos(el)*Math.sin(az), Math.sin(el), Math.cos(el)*Math.cos(az)).applyQuaternion(ST.camera.quaternion);
  light.position.copy(ST.lightCenter).addScaledVector(_ldir, ST.lightRadius);
  light.target.position.copy(ST.lightCenter); light.target.updateMatrixWorld(); light.intensity=intensity; }

function setLightTemperature(light:THREE.Light, kelvin:number){ const rgb=kelvinRGB(kelvin); light.color.setRGB(at(rgb,0),at(rgb,1),at(rgb,2)); }

let environmentExhausted=false;
export function builderEnvironmentFailed(){ return environmentExhausted; }

function createBuilderEnvironmentTexture(settings:LightSettings){
  const source=ST.environmentSource;
  const tint=environmentTintRGB(settings,source?source.neutralization:null), tr=at(tint,0), tg=at(tint,1), tb=at(tint,2);
  if(source){
    const data=tintEnvironmentData(source.data,[tr,tg,tb]);
    const texture=new THREE.DataTexture(data,source.width,source.height,THREE.RGBAFormat,THREE.HalfFloatType);
    texture.mapping=THREE.EquirectangularReflectionMapping;
    texture.colorSpace=THREE.LinearSRGBColorSpace;
    texture.minFilter=THREE.LinearFilter; texture.magFilter=THREE.LinearFilter; texture.generateMipmaps=false; texture.flipY=true; texture.needsUpdate=true;
    return texture;
  }
  const data=new Uint8Array(BUILDER_ENVIRONMENT_WIDTH*BUILDER_ENVIRONMENT_HEIGHT*4);
  const fit=fallbackEnvironmentScale([tr,tg,tb]);
  for(let y=0;y<BUILDER_ENVIRONMENT_HEIGHT;y++) for(let x=0;x<BUILDER_ENVIRONMENT_WIDTH;x++){
    const lum=(environmentExhausted ? BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE
      : builderEnvironmentLuminance((x+0.5)/BUILDER_ENVIRONMENT_WIDTH,(y+0.5)/BUILDER_ENVIRONMENT_HEIGHT))*fit;
    const i=(y*BUILDER_ENVIRONMENT_WIDTH+x)*4;
    data[i]=Math.round(Math.min(1,lum*tr)*255);
    data[i+1]=Math.round(Math.min(1,lum*tg)*255);
    data[i+2]=Math.round(Math.min(1,lum*tb)*255);
    data[i+3]=255;
  }
  const texture=new THREE.DataTexture(data,BUILDER_ENVIRONMENT_WIDTH,BUILDER_ENVIRONMENT_HEIGHT,THREE.RGBAFormat,THREE.UnsignedByteType);
  texture.mapping=THREE.EquirectangularReflectionMapping;
  texture.colorSpace=THREE.LinearSRGBColorSpace;
  texture.minFilter=THREE.LinearFilter; texture.magFilter=THREE.LinearFilter; texture.generateMipmaps=false; texture.needsUpdate=true;
  return texture;
}

function commitEnvironmentTint(settings:NormalizedLightSettings,key:string){
  const environment=createBuilderEnvironmentTexture(settings);
  const previous=ST.environmentTarget;
  ST.environmentTarget=buildBuilderEnvironment<THREE.WebGLRenderTarget>(ST.pmrem,environment);
  ST.scene.environment=ST.environmentTarget.texture;
  ST._environmentTintKey=key;
  ST._environmentPendingTintKey=null;
  if(previous&&previous!==ST.environmentTarget&&typeof previous.dispose==='function') previous.dispose();
  if(Number.isFinite(ST.needsRender)) invalidate();
  return true;
}

export function applyEnvironmentTint(force=false){
  normalizeLightSettings(ST.L);
  const settings=Object.assign({},ST.L), key=environmentTintKey(settings,ST.environmentSource?ST.environmentSource.neutralization:null);
  if(!force && (ST._environmentTintKey===key||ST._environmentPendingTintKey===key)) return false;
  if(ST._environmentTintTimer){ clearTimeout(ST._environmentTintTimer); ST._environmentTintTimer=null; }
  if(force||typeof setTimeout!=='function') return commitEnvironmentTint(settings,key);
  ST._environmentPendingTintKey=key;
  ST._environmentTintTimer=setTimeout(()=>{
    ST._environmentTintTimer=null;
    commitEnvironmentTint(settings,key);
  },90);
  return true;
}

function markEnvironmentSource(value:string){ if(typeof document!=='undefined') document.documentElement.dataset.environmentSource=value; }

export const ENVIRONMENT_FAILED_NOTICE='The lighting could not load, so the model is shown in neutral light. Reload the page to try again.';
const ENVIRONMENT_NOTICE_MS=12000;

function showEnvironmentNotice(){
  if(typeof document==='undefined'||!document.body||document.getElementById('environmentNotice')) return;
  const notice=document.createElement('div');
  notice.id='environmentNotice';
  notice.className='m-ui-status environment-notice';
  notice.dataset.mUiState='warning';
  notice.setAttribute('role','status');
  notice.textContent=ENVIRONMENT_FAILED_NOTICE;
  document.body.appendChild(notice);
  if(typeof setTimeout==='function') setTimeout(()=>notice.remove(),ENVIRONMENT_NOTICE_MS);
}

function environmentLoadFailed(){
  environmentExhausted=true;
  markEnvironmentSource('hdr-failed');
  console.error('[builder] HDR environment unavailable after retry: '+(ST.environmentLoadError||'unknown error'));
  if(ST.pmrem&&ST.scene) applyEnvironmentTint(true);
  showEnvironmentNotice();
  return false;
}

export function loadBuilderEnvironment(url:string=BUILDER_ENVIRONMENT_URL):Promise<boolean>{
  if(ST._environmentLoad) return ST._environmentLoad;
  const attempt=(source:string, retry:boolean):Promise<boolean>=>new Promise<boolean>(resolve=>{
    const again=()=>resolve(retry ? attempt(source+(source.includes('?')?'&':'?')+'retry=1', false) : environmentLoadFailed());
    new RGBELoader().setDataType(THREE.HalfFloatType).load(runtimeResourceURL(source),texture=>{
      try{
        const image=texture.image||{};
        if(!image.data||!image.width||!image.height) throw new Error('HDR environment contained no pixel data');
        const pixels={data:new Uint16Array(image.data as unknown as ArrayLike<number>),width:image.width,height:image.height};
        ST.environmentSource={...pixels,neutralization:environmentNeutralizationGain(pixels)};
        ST.environmentSourceKind=`studio-small-08-hdr:${image.width}x${image.height}`;
        markEnvironmentSource(ST.environmentSourceKind);
        texture.dispose();
        applyEnvironmentTint(true);
        resolve(true);
      }catch(error){
        texture.dispose();
        ST.environmentLoadError=errorMessage(error)||'HDR environment failed to initialize';
        console.warn('[builder] '+ST.environmentLoadError);
        again();
      }
    },undefined,error=>{
      ST.environmentLoadError=errorMessage(error)||'HDR environment failed to load';
      markEnvironmentSource('loading-fallback');
      console.warn('[builder] '+ST.environmentLoadError);
      again();
    });
  });
  ST._environmentLoad=attempt(url,true);
  return ST._environmentLoad;
}

export function applyLight(){ normalizeLightSettings(ST.L);
  setLightTemperature(ST.keyLight,ST.L.cameraTemperature);
  setLightTemperature(ST.fillLight,ST.L.cameraTemperature);
  setLightTemperature(ST.rimLight,ST.L.cameraTemperature);
  if(ST.bounceLight) setLightTemperature(ST.bounceLight,ST.L.cameraTemperature);
  applyEnvironmentTint();
  placeLight(ST.keyLight,  ST.L.az, ST.L.el, ST.L.cameraStrength);
  placeLight(ST.fillLight, -ST.L.az, Math.max(10,ST.L.el-25), 0.22*ST.L.cameraStrength);
  placeLight(ST.rimLight, 180, 60, 0.28*ST.L.cameraStrength);
  if(ST.bounceLight) placeLight(ST.bounceLight, ST.L.az, BUILDER_BOUNCE_ELEVATION_DEG, ST.L.bounce||0);
  ST.keyLight.castShadow=false; ST.keyLight.shadow.radius=ST.L.blur;
  if(ST.groundMat) ST.groundMat.opacity=ST.L.shadow;
  lockEnvToCamera(); }

export function authoredAppearanceForKeySlot(key:string, sig:string, legacySigs:string[]=[]){
  const e=MODEL_STATE.registry.get(key), gid=geometryKeyOfEntry(e,key);
  const rec=AUTHORED_STATE.AUTHORED&&AUTHORED_STATE.AUTHORED.geometryAppearances&&AUTHORED_STATE.AUTHORED.geometryAppearances[gid];
  const slots=rec&&rec.slots&&typeof rec.slots==='object' ? rec.slots : null;
  if(!slots) return '';
  for(const candidate of [sig,...legacySigs]){ if(candidate&&slots[candidate]) return slots[candidate]; }
  return '';
}

export function applyMaterials(){ MODEL_STATE.matBuckets.forEach((b:MaterialBucket)=>{ b.mats.forEach((m:BuilderMaterial<THREE.MeshStandardMaterial>)=>writeBucketValues(b,m)); });
  if(BUILDER_DEPLOY) ST.pivot.traverse(object=>{ if(object instanceof THREE.Mesh) syncTransparentEdges(object as THREE.Mesh); });
  applyEnvIntensity(); }

export function writeBucketValues(b:MaterialBucket, m:BuilderMaterial<THREE.MeshStandardMaterial>){ const op=b.cur.opacity==null?1:b.cur.opacity; m.color.setRGB(at(b.cur.color,0),at(b.cur.color,1),at(b.cur.color,2));
  m.metalness=b.cur.metal; m.roughness=b.cur.rough; m.opacity=op; m.transparent=op<0.999; m.depthWrite=op>=0.999;
  if(BUILDER_DEPLOY) readableTransparentMaterial(m);
  m.userData.baseColor=[m.color.r,m.color.g,m.color.b];
  m.userData.baseOpacity=m.opacity; m.needsUpdate=true; }

function applyEnvIntensity(){ ST.scene.environmentIntensity=ST.envIntensity; invalidate(); }

function lockEnvToCamera(){ ST._envQ.copy(ST.camera.quaternion); if(ST.envSign<0) ST._envQ.invert(); ST.scene.environmentRotation.setFromQuaternion(ST._envQ); }

export function selEmissive(){ const a=getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()||'rgb(150, 150, 150)';
  if(a!==ST._selEmSrc){ ST._selEmSrc=a; ST._selEm.setStyle(a); const t={h:0,s:0,l:0}; ST._selEm.getHSL(t, THREE.SRGBColorSpace); ST._selEm.setHSL(t.h, Math.min(t.s,0.75), highlightLightness(t.s), THREE.SRGBColorSpace); }
  return ST._selEm; }

export function setPartHighlight(material:BuilderMaterial<THREE.MeshStandardMaterial>, k:number){
  const data=material.userData;
  let base=data.baseColor;
  if(!base){ base=[material.color.r,material.color.g,material.color.b]; data.baseColor=base; }
  if(k<=0){
    if(!data.hlTint) return;
    material.color.setRGB(base[0],base[1],base[2]); material.emissive.setRGB(0,0,0); data.hlTint=0;
    return;
  }
  const accent=selEmissive();
  _hlTint[0]=accent.r; _hlTint[1]=accent.g; _hlTint[2]=accent.b;
  const paint=highlightBlend(base,_hlTint,k);
  material.color.setRGB(paint.color[0],paint.color[1],paint.color[2]);
  material.emissive.setRGB(paint.emissive[0],paint.emissive[1],paint.emissive[2]);
  data.hlTint=k;
}

function normalizeLookSig(sig:unknown){
  const text=String(sig||'');
  if(text.startsWith('n:')) return materialSigFromName(text.slice(2)) || text;
  return text;
}

function migrateLookDocMats(j:LookDocument):Record<string,Partial<MaterialValues>>{
  if(!j||!j.mats||typeof j.mats!=='object') return {};
  if(Number(j.matV)>=7) return j.mats;
  const mats=j.mats;
  const next:Record<string,Partial<MaterialValues>>={}, collisions:string[]=[];
  Object.entries(mats).forEach(([sig,values])=>{
    const ns=normalizeLookSig(sig);
    if(next[ns] && ns!==sig) collisions.push(ns);
    next[ns]=values;
  });
  if(collisions.length) console.info('[builder] migrated look material key collisions:', [...new Set(collisions)]);
  j.mats=next;
  j.matV=7;
  return next;
}

function applyLookMaterials(j:LookDocument){
  const mats=migrateLookDocMats(j);
  const references=SETTINGS_STATE.MATERIAL_REFERENCES||{};
  if(mats && Number(j.matV)>=7) MODEL_STATE.matBuckets.forEach((b:MaterialBucket)=>{
    if(mats[b.sig] && !references[b.sig]) b.cur=Object.assign(clone(b.def), mats[b.sig]);
  });
}

function assignLightSettings(light:AppearanceLightSettings|null|undefined){
  if(!light||typeof light!=='object') return;
  Object.assign(ST.L,normalizeLightSettings(Object.assign({},light)));
  normalizeLightSettings(ST.L);
}

function lightingSource(j:LookDocument):LookDocument{
  const global=SETTINGS_STATE.MATERIAL_REFERENCE_DOC;
  return global && Number(global.lightV)>=9 && global.light ? global : j;
}

function applyLookLighting(doc:LookDocument){
  const j=lightingSource(doc);
  if(!j||Number(j.lightV)<4) return;
  if(Number(j.lightV)>=9){
    if(typeof j.exposure==='number') ST.renderer.toneMappingExposure=j.exposure;
    if(typeof j.env==='number') ST.envIntensity=j.env;
    if(j.light) assignLightSettings(j.light);
    return;
  }
  ST.renderer.toneMappingExposure=BUILDER_LOOK_PROFILE.exposure;
  ST.envIntensity=BUILDER_LOOK_PROFILE.environment;
  Object.assign(ST.L,LIGHT0);
}

function materialReferenceValues(base:MaterialValues, ref:Partial<MaterialValues>|null|undefined):MaterialValues{
  const next:MaterialValues=clone(base);
  if(!ref||typeof ref!=='object') return next;
  if(Array.isArray(ref.color) && ref.color.length===3 && ref.color.every(Number.isFinite)) next.color=ref.color.slice();
  const {metal,rough,opacity}=ref;
  if(typeof metal==='number'&&Number.isFinite(metal)) next.metal=metal;
  if(typeof rough==='number'&&Number.isFinite(rough)) next.rough=rough;
  if(typeof opacity==='number'&&Number.isFinite(opacity)) next.opacity=opacity;
  return next;
}

export function applyMaterialReferences(doc:MaterialReferenceDocument|null|undefined){
  const mats=doc ? migrateLookDocMats(doc) : {};
  setSettings('MATERIAL_REFERENCES', mats||{});
  setSettings('MATERIAL_LIBRARY_NAMES', doc&&doc.materialNames&&typeof doc.materialNames==='object' ? {...doc.materialNames} : {});
  MODEL_STATE.matBuckets.forEach((b:MaterialBucket)=>{
    if(!b.sourceDef) b.sourceDef=clone(b.def);
    const sourceDef=b.sourceDef??b.def;
    b.def=materialReferenceValues(sourceDef, mats&&mats[b.sig]);
    b.cur=clone(b.def);
    const label=SETTINGS_STATE.MATERIAL_LIBRARY_NAMES[b.sig]; if(label) b.label=label;
  });
}

function lookSkeleton():LookDocument{
  return {version:2,_rev:0,exposure:BUILDER_LOOK_PROFILE.exposure,env:BUILDER_LOOK_PROFILE.environment,mats:{},materialNames:{},light:{},lightV:BUILDER_LOOK_VERSION,matV:7};
}

function lookDocValid(doc:unknown):doc is LookDocument{
  return validateLookDocument(doc).length===0;
}

function recoveryReadError(action:string, err:unknown){
  return action+' failed: '+errorMessage(err);
}

function readLookStorageDraft(key:string):LookRecoveryRead{
  const result:LookRecoveryRead={draft:null, error:''};
  if(typeof localStorage==='undefined') return result;
  let raw='';
  try{
    raw=localStorage.getItem(key)||'';
  }catch(e){
    result.error=recoveryReadError('read', e);
    return result;
  }
  if(!raw) return result;
  let doc=null;
  try{
    doc=JSON.parse(raw);
  }catch(e){
    result.error=recoveryReadError('parse', e);
    return result;
  }
  const problems=validateLookDocument(doc);
  if(problems.length) result.error=errorMessage(documentRefusal('Look recovery draft',key,problems));
  else result.draft=doc as LookDocument;
  return result;
}

function readLookRecoveryDraft(){
  return readLookStorageDraft(LSLOOK);
}

function setLookLoadStatus(reason:string, detail:string, draft:LookDocument|null, opts:{blocksSave?:boolean}={}){
  setLook('_lookRecoveryDraft', draft||null);
  setLook('_lookLoadStatus', {reason, detail:detail||'', recoveryAvailable:!!draft, blocksSave:!!opts.blocksSave});
}

function isLookLocked(){
  if(typeof localStorage==='undefined') return false;
  try{ return localStorage.getItem(LSLOOK_LOCK)==='1'; }
  catch(_){ return false; }
}

export function setLookLocked(locked:boolean){
  if(typeof localStorage==='undefined') return;
  try{
    if(locked) localStorage.setItem(LSLOOK_LOCK, '1');
    else localStorage.removeItem(LSLOOK_LOCK);
  }catch(_){}
}

export function reapplyLookMaterials(){
  applyMaterialReferences(SETTINGS_STATE.MATERIAL_REFERENCE_DOC);
  const doc=LOOK_STATE.LOOKDOC;
  if(doc&&doc.mats&&Number(doc.matV)>=6) applyLookMaterials(doc);
  applyMaterials();
}

function applyLookDoc(doc:LookDocument|null|undefined){ const j=doc||lookSkeleton();
  applyLookLighting(j);
  if(j.mats && Number(j.matV)>=6) applyLookMaterials(j);
  normalizeLightSettings(ST.L); ST.L.az=LIGHT0.az; ST.L.el=LIGHT0.el; ST.L.blur=LIGHT0.blur;
}

async function loadStaticLook(dataset:string):Promise<StaticLookResult>{
  if(!dataset) return {doc:null,failure:'missing look dataset'};
  try{
    const path='variants/_look/'+encodeURIComponent(dataset)+'.json';
    const response=await fetchData(path);
    if(!response.ok) return {doc:null,failure:'static look HTTP '+response.status};
    const doc:unknown=await response.json();
    const problems=validateLookDocument(doc);
    return problems.length
      ? {doc:null,failure:errorMessage(documentRefusal(LOOK_DOCUMENT_LABEL,path,problems))}
      : {doc:doc as LookDocument,failure:''};
  }catch(error){
    return {doc:null,failure:errorMessage(error)||'static look failed to load'};
  }
}

export async function loadLook(opts:LoadLookOptions={}){
  const epoch=beginLookLoad(), dataset=PROJECT_STATE.DS, datasetKey=String(PROJECT_STATE.DS?.seq||'');
  const load=leaseOf(()=>epoch.current()&&dataset===PROJECT_STATE.DS&&datasetKey===String(PROJECT_STATE.DS?.seq||''));
  let doc:unknown=null;
  let referenceDoc:unknown=null;
  let failure='';
  let referenceFailure='';
  let loadError:unknown=null;
  let staticFallback=false, globalStorageFallback=false, referenceStaticFallback=false;
  let globalReadError='';
  const locked=isLookLocked();
  const lookDataset=locked ? GLOBAL_LOOK_DATASET : (PROJECT_STATE.DS&&PROJECT_STATE.DS.seq||'');
  setLook('lookLocked', locked);
  setLook('_lookLoadStatus', {reason:'loading',detail:'',recoveryAvailable:!!LOOK_STATE._lookRecoveryDraft,blocksSave:true});
  if(!staticBundleId()) try{
    const r=await fetch('/load-look?dataset='+encodeURIComponent(lookDataset||''), {cache:'no-store'});
    if(r.ok){ const j=loadResponse(await r.json()); if(j.ok) doc=j.doc; else failure=j.error||'load-look returned not ok'; }
    else failure='load-look HTTP '+r.status;
  }catch(e){ loadError=e; failure=errorMessage(e)||'load-look failed'; }
  if(!load.current()) return;
  if(!doc && lookDataset && (failure||staticBundleId()) && !bundleLacksData('variants/_look/'+encodeURIComponent(lookDataset)+'.json')){
    const staticLook=await loadStaticLook(lookDataset);
    if(staticLook.doc){ doc=staticLook.doc; failure=''; staticFallback=true; }
    else if(!failure&&staticBundleId()) failure=staticLook.failure;
  }
  if(!load.current()) return;
  if(locked && !doc){
    const globalDraft=readLookStorageDraft(LSLOOK_GLOBAL);
    globalReadError=globalDraft.error||'';
    if(globalDraft.draft){ doc=globalDraft.draft; failure=''; globalStorageFallback=true; }
  }
  if(locked) referenceDoc=doc;
  else {
    if(!staticBundleId()) try{
      const rr=await fetch('/load-look?dataset='+encodeURIComponent(GLOBAL_LOOK_DATASET), {cache:'no-store'});
      if(rr.ok){
        const rj=loadResponse(await rr.json());
        if(rj.ok&&lookDocValid(rj.doc)) referenceDoc=rj.doc;
        else referenceFailure=rj.error||'Builder material library is missing';
      } else referenceFailure='Builder material library HTTP '+rr.status;
    }catch(e){ referenceFailure=errorMessage(e)||'Builder material library failed to load'; }
    if(!load.current()) return;
    if(!referenceDoc){
      const staticReference=await loadStaticLook(GLOBAL_LOOK_DATASET);
      if(staticReference.doc){ referenceDoc=staticReference.doc; referenceFailure=''; referenceStaticFallback=true; }
      else if(!referenceFailure) referenceFailure=staticReference.failure;
    }
  }
  if(!load.current()) return;
  setLook('lookLoadError', loadError);
  setLook('_lookStaticFallback', staticFallback);
  setLook('_lookGlobalStorageFallback', globalStorageFallback);
  setSettings('_materialReferenceStaticFallback', referenceStaticFallback);
  setLook('_lookGlobalReadError', !!globalReadError);
  setLook('_lookGlobalReadDetail', globalReadError);
  setLook('_lookRecoveryDraft', null);
  setLook('_lookRecoveryReadError', false);
  setLook('_lookRecoveryReadDetail', '');
  setLook('_lookLoadStatus', {reason:'loaded', detail:'', recoveryAvailable:false});
  if(doc && !lookDocValid(doc)){
    const recovery=readLookRecoveryDraft();
    setLook('_lookRecoveryReadError', !!recovery.error);
    setLook('_lookRecoveryReadDetail', recovery.error||'');
    setLookLoadStatus('invalid-durable', errorMessage(documentRefusal(LOOK_DOCUMENT_LABEL,'variants/_look/'+(lookDataset||GLOBAL_LOOK_DATASET)+'.json',validateLookDocument(doc))), recovery.draft, {blocksSave:true});
    setLook('LOOKDOC', lookSkeleton());
  } else if(lookDocValid(doc)){
    setLook('LOOKDOC', doc);
    try{ localStorage.setItem(LSLOOK, JSON.stringify(doc)); }catch{}
    if(locked) try{ localStorage.setItem(LSLOOK_GLOBAL, JSON.stringify(doc)); }catch{}
    setLook('_lookRecoveryReadError', false);
    setLook('_lookRecoveryReadDetail', '');
    setLookLoadStatus('loaded', '', null);
  } else {
    const recovery=readLookRecoveryDraft();
    setLook('_lookRecoveryReadError', !!recovery.error);
    setLook('_lookRecoveryReadDetail', recovery.error||'');
    setLookLoadStatus(failure?'load-error':'missing-durable', failure, recovery.draft, {blocksSave:!!failure});
    setLook('LOOKDOC', lookSkeleton());
  }
  if(referenceDoc && lookDocValid(referenceDoc)){
    setSettings('materialReferenceLoadError', '');
    if(typeof document!=='undefined') document.documentElement.dataset.materialLibrary=SETTINGS_STATE._materialReferenceStaticFallback?'static':'api';
    setSettings('MATERIAL_REFERENCE_DOC', referenceDoc);
    applyMaterialReferences(referenceDoc);
    try{ localStorage.setItem(LSLOOK_GLOBAL, JSON.stringify(referenceDoc)); }catch{}
  } else {
    setSettings('materialReferenceLoadError', referenceFailure||'Builder material library is missing');
    if(typeof document!=='undefined') document.documentElement.dataset.materialLibrary='error';
    setSettings('MATERIAL_REFERENCE_DOC', null);
    applyMaterialReferences(null);
  }
  applyLookDoc(LOOK_STATE.LOOKDOC);
  if(opts.requireMaterialReferences===true && !SETTINGS_STATE.MATERIAL_REFERENCE_DOC){
    throw new Error('Builder material library unavailable: '+SETTINGS_STATE.materialReferenceLoadError);
  }
}

export type AppearanceMap=Record<string,string>;
export interface AppearanceCatalog {
  schema:number;
  source?:Record<string,unknown>;
  materials:Record<string,unknown>;
  aliases?:Record<string,string>;
  map?:AppearanceMap;
}
export type AppearanceDocument=AppearanceMap|AppearanceCatalog;

const APPEARANCE_CATALOG_SCHEMA=1;

function isAppearanceCatalog(doc:unknown):doc is AppearanceCatalog{
  return isRecord(doc)&&'schema' in doc;
}

export function appearanceMap(doc:unknown):AppearanceMap{
  if(!isRecord(doc)) return {};
  const source=isAppearanceCatalog(doc) ? doc.map : doc;
  if(!isRecord(source)) return {};
  const map:AppearanceMap={};
  for(const [key,value] of Object.entries(source)) if(typeof value==='string') map[key]=value;
  return map;
}

export function validateAppearanceDocument(doc:unknown):string[]{
  if(!isRecord(doc)) return [problemAt('','appearances must be an object')];
  if(!isAppearanceCatalog(doc)){
    const problems:string[]=[];
    for(const [component,material] of Object.entries(doc)){
      problems.push(...requireString(material,childPath('',component),{nonEmpty:true}));
    }
    return problems;
  }
  const problems:string[]=[];
  problems.push(...requireFiniteNumber(doc.schema,'schema'));
  if(typeof doc.schema==='number'&&doc.schema!==APPEARANCE_CATALOG_SCHEMA){
    problems.push(problemAt('schema','appearance catalog schema must be '+APPEARANCE_CATALOG_SCHEMA+', not '+doc.schema));
  }
  if(doc.source!==undefined) problems.push(...requireRecord(doc.source,'source'));
  const materialsShape=requireRecord(doc.materials,'materials');
  problems.push(...materialsShape);
  if(!materialsShape.length){
    const materials=doc.materials;
    if(!Object.keys(materials).length) problems.push(problemAt('materials','an appearance catalog with no materials describes nothing'));
    for(const [name,definition] of Object.entries(materials)) problems.push(...requireRecord(definition,childPath('materials',name)));
  }
  if(doc.aliases!==undefined) problems.push(...requireStringMap(doc.aliases,'aliases',{nonEmptyValues:true}));
  if(doc.map!==undefined){
    const mapShape=requireStringMap(doc.map,'map',{nonEmptyValues:true});
    problems.push(...mapShape);
    if(!mapShape.length&&!materialsShape.length){
      const materials=doc.materials;
      for(const [component,material] of Object.entries(doc.map as Record<string,string>)){
        if(!(material in materials)) problems.push(problemAt(childPath('map',component),'names a material the catalog does not define: '+JSON.stringify(material)));
      }
    }
  }
  return problems;
}

export function validateLookDocument(doc:unknown):string[]{
  if(!isRecord(doc)) return [problemAt('','look must be an object')];
  const problems:string[]=[];
  problems.push(...requireFiniteNumber(doc.version,'version'));
  if(doc._rev!==undefined&&!(Number.isInteger(doc._rev)&&(doc._rev as number)>=0)){
    problems.push(problemAt('_rev','must be a revision count: a non-negative whole number'));
  }
  for(const field of ['exposure','env','lightV','matV'] as const){
    if(doc[field]!==undefined&&doc[field]!==null) problems.push(...requireFiniteNumber(doc[field],field));
  }
  if(doc.materialNames!==undefined&&doc.materialNames!==null) problems.push(...requireStringMap(doc.materialNames,'materialNames'));
  if(doc.light!==undefined&&doc.light!==null){
    const lightShape=requireRecord(doc.light,'light');
    problems.push(...lightShape);
    if(!lightShape.length) for(const [key,value] of Object.entries(doc.light as Record<string,unknown>)){
      problems.push(...requireFiniteNumber(value,childPath('light',key)));
    }
  }
  if(doc.mats!==undefined&&doc.mats!==null){
    const matsShape=requireRecord(doc.mats,'mats');
    problems.push(...matsShape);
    if(!matsShape.length) for(const [signature,values] of Object.entries(doc.mats as Record<string,unknown>)){
      const path=childPath('mats',signature);
      const shape=requireRecord(values,path);
      if(shape.length){ problems.push(...shape); continue; }
      const material=values as Record<string,unknown>;
      if(material.color!==undefined){
        const colorPath=childPath(path,'color');
        const colorShape=requireArray(material.color,colorPath);
        if(colorShape.length) problems.push(...colorShape);
        else{
          const color=material.color as unknown[];
          if(color.length!==3) problems.push(problemAt(colorPath,'must be three linear channels, not '+color.length));
          else color.forEach((channel,index)=>{ problems.push(...requireFiniteNumber(channel,childPath(colorPath,index))); });
        }
      }
      for(const field of ['metal','rough','opacity'] as const){
        if(material[field]!==undefined) problems.push(...requireFiniteNumber(material[field],childPath(path,field)));
      }
    }
  }
  return problems;
}

export const APPEARANCE_DOCUMENT_LABEL='Project appearances';
const LOOK_DOCUMENT_LABEL='Look';
