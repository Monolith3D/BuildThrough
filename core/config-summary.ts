import { axisValueLabel, buildConfigState, configCode, fieldInBuild, matrixAxes, singleBuildMatrix, sizeKeyed } from './build-lanes.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { routeConfigCode } from './builder-route.js';

interface ConfigValue { code:string;label?:string;default?:boolean;codeParts?:string[] }
interface ConfigAxis { id:string;label?:string;values:ConfigValue[];codeFields?:string[];fromDimensions?:string[] }
interface ConfigMatrix { axes:ConfigAxis[] }
type ConfigSelection=Record<string,string>;
interface ConfigChoiceRow { id:string;label:string;value:string }

export function currentBuildId(){
  if(singleBuildMatrix(MATRIX_STATE.MAT)) return PROJECT_STATE.dsKey || '';
  return (CONFIGURATION_STATE.treeCfg?configCode(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg):'') || routeConfigCode() || PROJECT_STATE.dsKey || '';
}

export function meaningfulConfigValue(value:unknown){
  const text=String(value??'').trim();
  return !!text && !/^0(?:\.0+)?$/.test(text);
}

export function configChoiceRows(matrix:ConfigMatrix|null|undefined, config:ConfigSelection={}):ConfigChoiceRow[]{
  if(!matrix||!Array.isArray(matrix.axes)) return [];
  const state=buildConfigState(matrix,config);
  const seen=new Set<string>(), rows:ConfigChoiceRow[]=[];
  matrixAxes(matrix).forEach(axis=>{
    if(!axis||sizeKeyed(axis)||state.inactiveAxes.has(axis.id)||!fieldInBuild(matrix,axis,state.config)) return;
    const selected=(axis.values||[]).find(value=>value&&value.code===state.config[axis.id]);
    const value=selected&&axisValueLabel(axis,selected,state.config);
    if(!meaningfulConfigValue(value)) return;
    const label=String(axis.label||axis.id||'Option').trim();
    const key=(label+'\n'+String(value).trim()).toLocaleLowerCase();
    if(seen.has(key)) return;
    seen.add(key);
    rows.push({id:axis.id,label,value:String(value).trim()});
  });
  return rows;
}
