import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { routeConfigCode } from './builder-route.js';
import { cfgCode } from './util.js';
import { buildConfigLabel, isIncludeField, optionExclusions, parseConfigCode, resolveBuildConfig, singleBuildMatrix, sizeKeyed } from './build-lanes.js';
import type { BuildConfig } from './build-lanes.js';
import { applySizeKeys, clampDimension, dimensionTail, matrixDimensions, parseDimensionCode } from './dimensions.js';
import { upgradePrinterCode } from './printer-config.js';
import type * as THREE from 'three';

export interface CapturedVariantPart { vis:boolean;pos:THREE.Vector3[] }

export function defCfg():BuildConfig{ const config:BuildConfig={}; (MATRIX_STATE.MAT?MATRIX_STATE.MAT.axes:[]).forEach(axis=>{ const values=axis.values||[], fallback=values.find(value=>value.default)||values[0]; if(fallback) config[axis.id]=fallback.code; }); return config; }
export function optExclusions(){ return optionExclusions(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg); }
export function normalizeCfg(sticky?:string){ if(!MATRIX_STATE.MAT) return;
  applySizeKeys(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg,CONFIGURATION_STATE.cfgSize);
  const resolved=resolveBuildConfig(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg,sticky);
  MATRIX_STATE.MAT.axes.forEach(axis=>{ const code=resolved[axis.id]; if(code!=null&&code!==CONFIGURATION_STATE.treeCfg[axis.id]) CONFIGURATION_STATE.treeCfg[axis.id]=code; });
  applySizeKeys(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg,CONFIGURATION_STATE.cfgSize); }
let cfgIntent:BuildConfig|null=null, cfgIntentLeft='';
export function forgetCfgIntent(){ cfgIntent=null; }
export function pickCfgValue(axisId:string,value:string){
  if(isIncludeField(MATRIX_STATE.MAT,axisId)) return CONFIGURATION_STATE.treeCfg;
  if(!cfgIntent||JSON.stringify(CONFIGURATION_STATE.treeCfg)!==cfgIntentLeft) cfgIntent={...CONFIGURATION_STATE.treeCfg};
  cfgIntent[axisId]=value;
  CONFIGURATION_STATE.treeCfg[axisId]=value; normalizeCfg(axisId);
  restoreCfgIntent(axisId);
  if(MATRIX_STATE.MAT) applySizeKeys(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg,CONFIGURATION_STATE.cfgSize);
  cfgIntentLeft=JSON.stringify(CONFIGURATION_STATE.treeCfg);
  return CONFIGURATION_STATE.treeCfg; }
function restoreCfgIntent(picked:string){ const matrix=MATRIX_STATE.MAT; if(!matrix||!cfgIntent) return;
  for(const axis of matrix.axes){
    const wanted=cfgIntent[axis.id];
    if(axis.id===picked||sizeKeyed(axis)||wanted==null||wanted===CONFIGURATION_STATE.treeCfg[axis.id]) continue;
    const candidate={...CONFIGURATION_STATE.treeCfg,[axis.id]:wanted};
    const resolved=resolveBuildConfig(matrix,candidate);
    if(matrix.axes.every(other=>resolved[other.id]===candidate[other.id])) CONFIGURATION_STATE.treeCfg[axis.id]=wanted;
  } }
export function buildLabel(){ return MATRIX_STATE.MAT?buildConfigLabel(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg):''; }
export function buildLabelShort(){ return buildLabel(); }
export function applyCfgCode(code:unknown){
  if(PROJECT_STATE.DS?.generated==='frame'&&MATRIX_STATE.MAT) code=upgradePrinterCode(MATRIX_STATE.MAT,code);
  const parsed=parseConfigCode(MATRIX_STATE.MAT,code); if(!parsed) return false;
  forgetCfgIntent();
  Object.assign(CONFIGURATION_STATE.treeCfg,parsed);
  if(matrixDimensions(MATRIX_STATE.MAT).length){
    const resolved=resolveBuildConfig(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg);
    setConfiguration('cfgSize', {...(CONFIGURATION_STATE.cfgSize||{}),...parseDimensionCode(MATRIX_STATE.MAT,dimensionTail(MATRIX_STATE.MAT,code),resolved)});
  }
  normalizeCfg(); return true; }
export function cfgCodeHonoured(code:unknown){
  if(PROJECT_STATE.DS?.generated==='frame'&&MATRIX_STATE.MAT) code=upgradePrinterCode(MATRIX_STATE.MAT,code);
  const parsed=parseConfigCode(MATRIX_STATE.MAT,code); if(!parsed) return false;
  const tail=dimensionTail(MATRIX_STATE.MAT,code);
  return (MATRIX_STATE.MAT?.axes||[]).every(axis=>sizeKeyed(axis)||parsed[axis.id]!==undefined)
    && Object.entries(parsed).every(([axis,value])=>CONFIGURATION_STATE.treeCfg[axis]===value)
    && matrixDimensions(MATRIX_STATE.MAT).every((dim,index)=>{ const spelled=tail[index];
      const raw=spelled==null||String(spelled).trim()==='' ? NaN : Number(spelled);
      return !Number.isFinite(raw) || clampDimension(dim,raw,CONFIGURATION_STATE.treeCfg)===Math.round(raw); }); }
export function currentBuildId(){ return (singleBuildMatrix(MATRIX_STATE.MAT) ? '' : cfgCode() || routeConfigCode()) || PROJECT_STATE.dsKey || ''; }
