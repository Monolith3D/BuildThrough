import type { MatrixRow } from './matrix-selection.js';
import { at, must } from './checked.js';

export type BuildConfig=Record<string,string>;
export interface MatrixValue { code:string;label?:string;default?:boolean;codeParts?:string[] }
export type MatrixLabelRules=Record<string,Record<string,Record<string,string>>>;
export interface MatrixAxis { id:string;label?:string;values:MatrixValue[];codeFields?:string[];labelsWhen?:MatrixLabelRules;tab?:string;fromDimensions?:string[] }
export interface MatrixDimensionBounds { when:Record<string,string[]>;min?:number;max?:number;step?:number;snap?:boolean }
export interface MatrixDimension { id:string;label?:string;unit?:string;min:number;max:number;step:number;default:number;snap?:boolean;when?:Record<string,string[]>;bounds?:MatrixDimensionBounds[];tab?:string;tabs?:string[];surface?:string }
export interface MatrixTab { id:string;label:string;include?:string }
export interface BuildMatrix { axes?:MatrixAxis[];rows?:MatrixRow[];codeOrder?:string[];dimensions?:MatrixDimension[];tabs?:MatrixTab[] }
interface StepGate { when?:{options?:Record<string,string|string[]>} }
interface BuildLane { config:BuildConfig;key:string;token:string|null;label:string;configs:BuildConfig[] }

export function matrixAxes(matrix:BuildMatrix|null|undefined):MatrixAxis[]{
  return matrix&&Array.isArray(matrix.axes)?matrix.axes:[];
}
const axesOf=matrixAxes;

export function matrixTabs(matrix:Pick<BuildMatrix,'tabs'>|null|undefined):MatrixTab[]{
  return matrix&&Array.isArray(matrix.tabs)?matrix.tabs:[];
}

const INCLUDE_FIELD_PREFIX='with_';

export function isIncludeField(matrix:Pick<BuildMatrix,'tabs'>|null|undefined,fieldId:string):boolean{
  return fieldId.startsWith(INCLUDE_FIELD_PREFIX)||matrixTabs(matrix).some(tab=>tab.include===fieldId);
}

export function tabIncludeField(matrix:BuildMatrix|null|undefined,tab:MatrixTab|null|undefined):string|undefined{
  if(!tab) return undefined;
  if(tab.include) return tab.include;
  const derived=INCLUDE_FIELD_PREFIX+tab.id;
  const axes=axesOf(matrix);
  if(axes.some(axis=>axis.id===derived)) return derived;
  return axes.find(axis=>axis.tab===tab.id&&axis.id.startsWith(INCLUDE_FIELD_PREFIX))?.id;
}

export function fieldInBuild(matrix:BuildMatrix|null|undefined,field:{id:string;tab?:string;tabs?:string[]},config:Readonly<Record<string,unknown>>|null|undefined){
  if(isIncludeField(matrix,field.id)) return false;
  const tab=matrixTabs(matrix).find(item=>item.id===fieldTab(matrix,field,config));
  const include=tabIncludeField(matrix,tab);
  return !(include&&String((config||{})[include]??'')==='N');
}

export function fieldTab(matrix:BuildMatrix|null|undefined,field:{tab?:string;tabs?:string[]},config:Readonly<Record<string,unknown>>|null|undefined):string|undefined{
  if(!field.tabs?.length) return field.tab;
  const tabs=matrixTabs(matrix);
  return field.tabs.find(id=>{ const tab=tabs.find(item=>item.id===id); const include=tabIncludeField(matrix,tab); return !!tab&&!(include&&String((config||{})[include]??'')==='N'); })??field.tabs[0];
}

export function fieldOnTab(field:{tab?:string}|null|undefined,tabId:string){
  const own=field&&typeof field.tab==='string'?field.tab:'';
  return !own||own===tabId;
}

export function codeFieldsOf(axis:MatrixAxis|null|undefined):string[]{
  const fields=axis?.codeFields;
  return Array.isArray(fields)?fields.filter(field=>typeof field==='string'&&!!field):[];
}

export function codePositionsOf(axis:MatrixAxis|null|undefined):string[]{
  const fields=codeFieldsOf(axis);
  return fields.length?fields:[String(axis?.id||'')];
}

export function sizeKeyed(axis:MatrixAxis|null|undefined):boolean{
  return Array.isArray(axis?.fromDimensions)&&axis.fromDimensions.length>0;
}

export function unstoredSizeKey(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined):MatrixAxis|null{
  return axesOf(matrix).find(axis=>sizeKeyed(axis)&&config?.[axis.id]!=null&&!(axis.values||[]).some(value=>value.code===config[axis.id]))||null;
}

export function valueCodeParts(axis:MatrixAxis|null|undefined,value:MatrixValue|null|undefined):string[]{
  const width=codePositionsOf(axis).length;
  const codeParts=value?.codeParts;
  const parts=Array.isArray(codeParts)?codeParts.map(part=>String(part)):[];
  return parts.length===width?parts:[String(value?.code??'')];
}

export const SINGLE_BUILD_CODE='ALL';

export function singleBuildMatrix(matrix:BuildMatrix|null|undefined):boolean{
  return !!matrix&&!axesOf(matrix).some(axis=>!sizeKeyed(axis));
}

export function configurableMatrix(matrix:BuildMatrix|null|undefined):boolean{
  return !!matrix&&(axesOf(matrix).some(axis=>!sizeKeyed(axis))||(Array.isArray(matrix.dimensions)&&matrix.dimensions.length>0));
}

export function codeHeadLength(matrix:BuildMatrix|null|undefined):number{
  return singleBuildMatrix(matrix)?1:codePositions(matrix).length;
}

export function codePositions(matrix:BuildMatrix|null|undefined):string[]{
  const own=axesOf(matrix).filter(axis=>!sizeKeyed(axis)).flatMap(axis=>codePositionsOf(axis));
  const codeOrder=matrix?.codeOrder;
  const pinned=Array.isArray(codeOrder)?codeOrder.map(position=>String(position)):[];
  if(!pinned.length) return own;
  const declared=new Set(own), out:string[]=[];
  pinned.forEach(position=>{ if(declared.has(position)&&!out.includes(position)) out.push(position); });
  own.forEach(position=>{ if(!out.includes(position)) out.push(position); });
  return out;
}

export function axisValueLabel(axis:MatrixAxis|null|undefined,value:MatrixValue|null|undefined,config?:BuildConfig|null){
  const rules=axis&&axis.labelsWhen;
  if(rules&&value&&config){
    for(const field of Object.keys(rules)){
      const selected=config[field];
      const renamed=selected!=null&&rules[field]?rules[field][selected]:null;
      if(renamed&&renamed[value.code]) return renamed[value.code];
    }
  }
  return (value&&(value.label||value.code))||'';
}

function optionRows(matrix:BuildMatrix|null|undefined){
  const out=new Map<string,MatrixRow>();
  (matrix&&Array.isArray(matrix.rows)?matrix.rows:[]).forEach(row=>{
    if(row&&row.kind==='option'&&row.optAxis&&row.optCode) out.set(row.optAxis+'|'+row.optCode,row);
  });
  return out;
}

function inactivePlaceholderCode(axis:MatrixAxis|null|undefined){
  const values=axis?.values||[];
  const value=values[0];
  return value&&value.code;
}

export function optionExclusions(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined,
  explain?:(key:string,axis:MatrixAxis)=>void){
  const options=optionRows(matrix);
  const exclusions=new Set<string>();
  for(const axis of axesOf(matrix)){
    const selected=config&&config[axis.id];
    const row=options.get(axis.id+'|'+selected);
    if(!row?.cells||row.when&&!Object.entries(row.when).every(([id,codes])=>codes.includes(config?.[id]??''))) continue;
    for(const target of Object.keys(row.cells)){
      for(const [code,mark] of Object.entries(row.cells[target]||{})){
        if(mark!=='out') continue;
        const key=target+'|'+code;
        if(explain&&!exclusions.has(key)) explain(key,axis);
        exclusions.add(key);
      }
    }
  }
  return exclusions;
}

function rawConfigState(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined){
  const exclusions=optionExclusions(matrix,config);
  const inactiveAxes=new Set<string>();
  axesOf(matrix).forEach(axis=>{
    const values=Array.isArray(axis&&axis.values)?axis.values:[];
    if(values.length&&values.every(value=>exclusions.has(axis.id+'|'+value.code))) inactiveAxes.add(axis.id);
  });
  return {exclusions,inactiveAxes};
}

function allowedValues(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined,axis:MatrixAxis){
  const {exclusions}=rawConfigState(matrix,config);
  const values=axis.values||[];
  const pool=values.filter(value=>!exclusions.has(axis.id+'|'+value.code));
  return pool.length?pool:values;
}

export function resolveAxisValue(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined,axis:MatrixAxis|null|undefined,letters:Record<string,string>){
  if(!axis) return null;
  const pool=allowedValues(matrix,config,axis);
  if(!pool.length) return null;
  const live=codePositionsOf(axis)
    .map((field,index)=>({field,index}))
    .filter(({index})=>new Set(pool.map(value=>valueCodeParts(axis,value)[index])).size>1);
  const matching=pool.filter(value=>live.every(({field,index})=>letters[field]==null||codeCase(valueCodeParts(axis,value)[index])===codeCase(letters[field])));
  const choices=matching.length?matching:pool;
  const current=config?.[axis.id];
  const kept=choices.find(value=>value.code===current);
  return kept?kept.code:at(choices,0).code;
}

function currentLetters(axis:MatrixAxis,config:BuildConfig|null|undefined){
  const value=(axis.values||[]).find(candidate=>candidate.code===config?.[axis.id]);
  const letters:Record<string,string>={};
  if(!value) return letters;
  const parts=valueCodeParts(axis,value);
  codePositionsOf(axis).forEach((field,index)=>{ if(parts[index]!=null) letters[field]=parts[index]; });
  return letters;
}

export function applyCodeFieldLetters(matrix:BuildMatrix|null|undefined,config:BuildConfig,source:Record<string,string|undefined>=config){
  axesOf(matrix).forEach(axis=>{
    const fields=codeFieldsOf(axis);
    if(!fields.length) return;
    const letters=currentLetters(axis,config);
    let named=false;
    fields.forEach(field=>{ const value=source?.[field]; if(value!=null){ letters[field]=String(value); named=true; } });
    if(!named) return;
    const code=resolveAxisValue(matrix,config,axis,letters);
    if(code!=null) config[axis.id]=code;
  });
  return config;
}

export function canonicalBuildConfig(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined):BuildConfig{
  const out:BuildConfig={...(config||{})};
  const unresolved=axesOf(matrix).some(axis=>codeFieldsOf(axis).length&&!(axis.values||[]).some(value=>value.code===out[axis.id]));
  if(unresolved) applyCodeFieldLetters(matrix,out,config||{});
  for(let guard=0; guard<25; guard++){
    const {inactiveAxes}=rawConfigState(matrix,out);
    let changed=false;
    axesOf(matrix).forEach(axis=>{
      if(!inactiveAxes.has(axis.id)) return;
      const fallback=inactivePlaceholderCode(axis);
      if(fallback!=null&&out[axis.id]!==fallback){ out[axis.id]=fallback; changed=true; }
    });
    if(!changed) break;
  }
  return out;
}

function optionRulesOut(row:MatrixRow|undefined,axisId:string,code:string|undefined){
  return !!(!row?.when&&code!=null&&row?.cells?.[axisId]?.[code]==='out');
}

export function resolveBuildConfig(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined,sticky?:string):BuildConfig{
  const axes=axesOf(matrix);
  const out=canonicalBuildConfig(matrix,config);
  if(!axes.length) return out;
  const spelled=axes.filter(sizeKeyed).flatMap(axis=>config?.[axis.id]!=null?[[axis.id,String(config[axis.id])] as const]:[]);
  const settled=resolveChoices(matrix,axes,out,sticky);
  spelled.forEach(([id,code])=>{ settled[id]=code; });
  return settled;
}

function resolveChoices(matrix:BuildMatrix|null|undefined,axes:MatrixAxis[],out:BuildConfig,sticky?:string):BuildConfig{
  const options=optionRows(matrix);
  const stickyAxis=sticky?axes.find(axis=>axis.id===sticky):undefined;
  for(const keep of stickyAxis?[stickyAxis,undefined]:[undefined]){
    for(let guard=0; guard<25; guard++){
      const state=buildConfigState(matrix,out);
      out=state.config;
      let changed=false;
      const kept=keep?out[keep.id]:undefined;
      if(keep&&kept!=null&&!state.inactiveAxes.has(keep.id)&&state.exclusions.has(keep.id+'|'+kept)){
        axes.forEach(axis=>{
          if(axis.id===keep.id||isIncludeField(matrix,axis.id)||!optionRulesOut(options.get(axis.id+'|'+out[axis.id]),keep.id,kept)) return;
          const room=(axis.values||[]).filter(value=>!optionRulesOut(options.get(axis.id+'|'+value.code),keep.id,kept));
          const open=room.filter(value=>!state.exclusions.has(axis.id+'|'+value.code));
          const choice=(open.length?open:room)[0];
          if(choice&&choice.code!==out[axis.id]){ out[axis.id]=choice.code; changed=true; }
        });
        if(changed) continue;
      }
      axes.forEach(axis=>{
        if(axis===keep||state.inactiveAxes.has(axis.id)||!state.exclusions.has(axis.id+'|'+out[axis.id])) return;
        const value=(axis.values||[]).find(candidate=>candidate.code===out[axis.id]);
        const letters:Record<string,string>={};
        if(value) valueCodeParts(axis,value).forEach((part,index)=>{ const field=axis.codeFields?.[index]; if(field) letters[field]=part; });
        const alternate=resolveAxisValue(matrix,out,axis,letters);
        if(alternate!=null&&alternate!==out[axis.id]){ out[axis.id]=alternate; changed=true; }
      });
      if(!changed) break;
    }
    if(buildConfigState(matrix,out).valid) break;
  }
  return out;
}

function codeCase(value:unknown){ return String(value==null?'':value).toUpperCase(); }

export function configCode(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined){
  if(singleBuildMatrix(matrix)) return SINGLE_BUILD_CODE;
  const axes=axesOf(matrix);
  if(!axes.length) return '';
  const letters:Record<string,string>={};
  for(const axis of axes){
    if(sizeKeyed(axis)) continue;
    const positions=codePositionsOf(axis);
    const selected=config?.[axis.id];
    const value=(axis.values||[]).find(candidate=>candidate.code===selected);
    if(value){ valueCodeParts(axis,value).forEach((part,index)=>{ letters[at(positions,index)]=codeCase(part); }); continue; }
    if(codeFieldsOf(axis).length>1||!selected) return '';
    letters[at(positions,0)]=codeCase(selected);
  }
  const order=codePositions(matrix);
  return order.length?order.map(position=>letters[position]).join('-'):'';
}

export function parseConfigCode(matrix:BuildMatrix|null|undefined,code:unknown):BuildConfig|null{
  if(!code) return null;
  const parts=String(code).split('-');
  if(singleBuildMatrix(matrix)) return codeCase(parts[0])===SINGLE_BUILD_CODE?{}:null;
  const axes=axesOf(matrix);
  if(!axes.length) return null;
  const order=codePositions(matrix);
  if(parts.length<order.length) return null;
  const spelled:Record<string,string>={};
  order.forEach((position,index)=>{ spelled[position]=at(parts,index); });
  const out:BuildConfig={};
  const wide:{axis:MatrixAxis;letters:Record<string,string>}[]=[];
  for(const axis of axes){
    if(sizeKeyed(axis)) continue;
    const fields=codePositionsOf(axis);
    const letters:Record<string,string>={};
    fields.forEach(field=>{ letters[field]=must(spelled[field],`build-code position ${field}`); });
    if(fields.length===1){
      const spelledValue=codeCase(letters[at(fields,0)]);
      const value=(axis.values||[]).find(candidate=>codeCase(at(valueCodeParts(axis,candidate),0))===spelledValue);
      if(value) out[axis.id]=value.code;
    } else wide.push({axis,letters});
  }
  wide.forEach(({axis,letters})=>{
    const value=resolveAxisValue(matrix,out,axis,letters);
    if(value!=null) out[axis.id]=value;
  });
  return out;
}

export function buildConfigState(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined){
  const canonical=canonicalBuildConfig(matrix,config);
  const state=rawConfigState(matrix,canonical);
  let valid=true;
  axesOf(matrix).forEach(axis=>{
    const selected=canonical[axis.id];
    if(selected==null) return;
    if(!(axis.values||[]).some(value=>value.code===selected)){ valid=false; return; }
    if(!state.inactiveAxes.has(axis.id)&&state.exclusions.has(axis.id+'|'+selected)) valid=false;
  });
  return {...state,config:canonical,valid};
}

export function buildConfigAllowed(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined){
  return buildConfigState(matrix,config).valid;
}

interface ConfigWitness { config:BuildConfig;first:BuildConfig }

function enumerateConfigWitnesses(matrix:BuildMatrix):ConfigWitness[]{
  const axes=axesOf(matrix);
  const unique=new Map<string,ConfigWitness>();
  function visit(index:number,config:BuildConfig){
    if(index<axes.length){
      const axis=at(axes,index);
      for(const value of axis.values||[]) visit(index+1,{...config,[axis.id]:value.code});
      return;
    }
    const canonical=canonicalBuildConfig(matrix,config);
    if(!buildConfigAllowed(matrix,canonical)) return;
    const key=axes.map(axis=>String(canonical[axis.id]||'')).join('|');
    if(!unique.has(key)) unique.set(key,{config:canonical,first:config});
  }
  visit(0,{});
  return [...unique.values()];
}

interface ConfigBranch { children:Map<string,ConfigBranch>;config?:BuildConfig }

export function optionRuleDependencies(row:MatrixRow):string[]{
  const targets=Object.entries(row.cells??{}).filter(([,marks])=>Object.values(marks??{}).includes('out')).map(([axis])=>axis);
  return targets.length?[...targets,...Object.keys(row.when??{})]:targets;
}

export function matrixBuildConfigs(matrix:BuildMatrix|null|undefined):BuildConfig[]{
  const axes=axesOf(matrix);
  if(!matrix||!axes.length||axes.some(axis=>!(axis.values||[]).length)) return [];
  if(new Set(axes.map(axis=>axis.id)).size!==axes.length||axes.some(axis=>
    typeof axis.id!=='string'||axis.id.includes('|')||(axis.values||[]).some(value=>typeof value.code!=='string'||value.code.includes('|')))){
    return enumerateConfigWitnesses(matrix).map(witness=>witness.config);
  }
  const owners=new Map(axes.map((axis,index)=>[axis.id,index]));
  const parents=axes.map((_,index)=>index);
  function root(index:number):number{ while(at(parents,index)!==index) index=at(parents,index); return index; }
  for(const row of optionRows(matrix).values()){
    const source=owners.get(String(row.optAxis));
    if(source===undefined) continue;
    for(const target of optionRuleDependencies(row)){
      const destination=owners.get(target);
      if(destination!==undefined) parents[root(destination)]=root(source);
    }
  }
  const groups=new Map<number,MatrixAxis[]>();
  axes.forEach((axis,index)=>{ const owner=root(index),group=groups.get(owner)||[]; group.push(axis); groups.set(owner,group); });
  if(groups.size===1) return enumerateConfigWitnesses(matrix).map(witness=>witness.config);

  const groupAxes=[...groups.values()],axisGroup=new Map<string,number>(),cursors:ConfigBranch[]=[];
  groupAxes.forEach((members,groupIndex)=>{
    const ids=new Set(members.map(axis=>axis.id));
    members.forEach(axis=>axisGroup.set(axis.id,groupIndex));
    const branch:ConfigBranch={children:new Map()};
    const scoped={axes:members,rows:(Array.isArray(matrix?.rows)?matrix.rows:[]).filter(row=>row&&row.kind==='option'&&ids.has(String(row.optAxis)))};
    for(const witness of enumerateConfigWitnesses(scoped)){
      let cursor=branch;
      for(const axis of members){
        const code=must(witness.first[axis.id],`witness code of ${axis.id}`);
        let child=cursor.children.get(code);
        if(!child){ child={children:new Map()}; cursor.children.set(code,child); }
        cursor=child;
      }
      cursor.config=witness.config;
    }
    cursors.push(branch);
  });
  const result:BuildConfig[]=[],config=Object.fromEntries(axes.map(axis=>[axis.id,'']));
  function combine(index:number){
    if(index===axes.length){ result.push({...config}); return; }
    const axisId=at(axes,index).id,groupIndex=must(axisGroup.get(axisId),`group of ${axisId}`),parent=at(cursors,groupIndex);
    for(const child of parent.children.values()){
      cursors[groupIndex]=child;
      if(child.config) for(const axis of at(groupAxes,groupIndex)) config[axis.id]=must(child.config[axis.id],`canonical code of ${axis.id}`);
      combine(index+1);
    }
    cursors[groupIndex]=parent;
  }
  combine(0);
  return result;
}

export function buildConfigKey(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined){
  const canonical=canonicalBuildConfig(matrix,config);
  return axesOf(matrix).map(axis=>String(canonical[axis.id]||'')).join('|');
}

export function buildConfigLabel(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined){
  const state=buildConfigState(matrix,config);
  return axesOf(matrix).filter(axis=>!state.inactiveAxes.has(axis.id)&&fieldInBuild(matrix,axis,state.config)).map(axis=>{
    const value=(axis.values||[]).find(candidate=>candidate.code===state.config[axis.id]);
    return axisValueLabel(axis,value,state.config)||state.config[axis.id]||'';
  }).filter(Boolean).join(' · ');
}

export function buildOverrideToken(matrix:BuildMatrix|null|undefined,configOrKey:BuildConfig|string){
  const key=typeof configOrKey==='string'?configOrKey:buildConfigKey(matrix,configOrKey);
  return 'build:'+key;
}

export function occurrenceRelevantAxes(matrix:BuildMatrix|null|undefined,occurrenceId:unknown){
  const wanted=String(occurrenceId||'').trim(), relevant=new Set<string>();
  if(!wanted) return [];
  (matrix&&Array.isArray(matrix.rows)?matrix.rows:[]).forEach(row=>{
    if(!row||row.kind==='option'||!Array.isArray(row.occurrences)||!row.occurrences.some(value=>String(value||'').trim()===wanted)) return;
    axesOf(matrix).forEach(axis=>{
      const marks=row.cells&&row.cells[axis.id];
      if(marks&&Object.values(marks).some(mark=>mark==='need'||mark==='out')) relevant.add(axis.id);
    });
  });
  return axesOf(matrix).map(axis=>axis.id).filter(axis=>relevant.has(axis));
}

export function projectOccurrenceBuildLanes(matrix:BuildMatrix|null|undefined,configs:BuildConfig[]|null|undefined,relevantAxes:Iterable<string>|null|undefined):BuildLane[]{
  const rows=(Array.isArray(configs)?configs:[]).map(config=>canonicalBuildConfig(matrix,config));
  if(!rows.length) return [];
  const allowed=new Set(relevantAxes||[]);
  const varying=axesOf(matrix).filter(axis=>allowed.has(axis.id)&&new Set(rows.map(config=>config[axis.id])).size>1);
  if(!varying.length) return [{config:{},key:'',token:null,label:'All builds',configs:rows}];
  const lanes=new Map<string,BuildLane>();
  rows.forEach(fullConfig=>{
    const config:BuildConfig=Object.fromEntries(varying.flatMap(axis=>{ const code=fullConfig[axis.id]; return code===undefined?[]:[[axis.id,code] as const]; }));
    const key=varying.map(axis=>String(config[axis.id]||'')).join('|');
    let lane=lanes.get(key);
    if(!lane){
      const label=varying.map(axis=>{
        const value=(axis.values||[]).find(candidate=>candidate.code===config[axis.id]);
        return axisValueLabel(axis,value,fullConfig)||config[axis.id]||'';
      }).filter(Boolean).join(' · ');
      lane={config,key,token:buildOverrideToken(matrix,config),label:label||'Build',configs:[]};
      lanes.set(key,lane);
    }
    lane.configs.push(fullConfig);
  });
  return [...lanes.values()];
}

function overrideTokenCodes(token:unknown){
  const text=String(token||'');
  return text.startsWith('build:')?text.slice(6).split('|'):null;
}

export function buildOverrideTokenMatches(matrix:BuildMatrix|null|undefined,token:unknown,config:BuildConfig|null|undefined){
  const codes=overrideTokenCodes(token);
  if(!codes) return false;
  const active=canonicalBuildConfig(matrix,config);
  return axesOf(matrix).every((axis,index)=>!codes[index]||codes[index]===String(active[axis.id]||''));
}

export function selectBuildOverrideToken(matrix:BuildMatrix|null|undefined,config:BuildConfig|null|undefined,tokens:unknown[]|null|undefined){
  let best:unknown=null, specificity=-1;
  (tokens||[]).forEach(token=>{
    const codes=overrideTokenCodes(token);
    if(!codes||!buildOverrideTokenMatches(matrix,token,config)) return;
    const score=codes.filter(Boolean).length;
    if(score>specificity||(score===specificity&&String(token)<String(best||'\uffff'))){ best=token; specificity=score; }
  });
  return best;
}

export function stepMatchesConfig(step:StepGate|null|undefined,config:BuildConfig|null|undefined){
  const options=step&&step.when&&step.when.options;
  if(!options||typeof options!=='object'||Array.isArray(options)) return true;
  return Object.entries(options).every(([axis,wanted])=>{
    const values=Array.isArray(wanted)?wanted:[wanted];
    const selected=config?.[axis];
    return selected!==undefined&&values.includes(selected);
  });
}

export function stepOptionValues(step:StepGate|null|undefined,matrix:BuildMatrix|null|undefined,axisId:string):string[]{
  const axis=axesOf(matrix).find(candidate=>candidate.id===axisId);
  if(!axis) return [];
  const all=(axis.values||[]).map(value=>value.code);
  const raw=step&&step.when&&step.when.options&&step.when.options[axisId];
  if(raw==null) return all;
  const wanted=new Set(Array.isArray(raw)?raw:[raw]);
  return all.filter(code=>wanted.has(code));
}

export function setStepOptionEnabled(step:StepGate|null|undefined,matrix:BuildMatrix|null|undefined,axisId:string,code:string,enabled:boolean){
  if(!step||!matrix) return false;
  const axis=axesOf(matrix).find(candidate=>candidate.id===axisId);
  if(!axis||(axis.values||[]).every(value=>value.code!==code)) return false;
  const all=(axis.values||[]).map(value=>value.code);
  const selected=new Set(stepOptionValues(step,matrix,axisId));
  if(enabled) selected.add(code); else selected.delete(code);
  if(!selected.size) return false;
  const options:Record<string,string|string[]>={...((step.when&&step.when.options)||{})};
  const values=all.filter(value=>selected.has(value));
  if(values.length===all.length) delete options[axisId];
  else options[axisId]=values.length===1?at(values,0):values;
  if(Object.keys(options).length) step.when={options};
  else delete step.when;
  return true;
}

export function clearStepBuildGate(step:StepGate|null|undefined){
  if(!step||!step.when) return false;
  delete step.when;
  return true;
}

export function stepBuildSummary(step:StepGate|null|undefined,matrix:BuildMatrix|null|undefined){
  const options=step&&step.when&&step.when.options;
  if(!options||typeof options!=='object'||Array.isArray(options)||!Object.keys(options).length) return 'All builds';
  const labels:string[]=[];
  axesOf(matrix).forEach(axis=>{
    if(options[axis.id]==null) return;
    const wanted=new Set(Array.isArray(options[axis.id])?options[axis.id]:[options[axis.id]]);
    const values=(axis.values||[]).filter(value=>wanted.has(value.code)).map(value=>value.label||value.code);
    if(values.length) labels.push(values.join(' / '));
  });
  Object.keys(options).filter(axis=>!axesOf(matrix).some(candidate=>candidate.id===axis)).forEach(axis=>{
    const raw=options[axis], values=Array.isArray(raw)?raw:[raw];
    labels.push(values.join(' / '));
  });
  return labels.join(' · ')||'All builds';
}
