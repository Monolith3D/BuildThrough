import type { BuildMatrix, MatrixAxis, MatrixDimension, MatrixTab } from './build-lanes.js';
import type { MatrixRow } from './matrix-selection.js';
import { childPath, isRecord, problemAt, requireArray, requireBoolean, requireEnum, requireFiniteNumber, requireRecord, requireString, requireStringArray } from './doc-check.js';

export interface MatrixSection { id:string;label?:string;sourceType?:string;sourcePath?:string }

export interface MatrixDocument extends BuildMatrix {
  version:number;
  _rev?:number;
  axes:MatrixAxis[];
  rows:MatrixRow[];
  sections:MatrixSection[];
  codeOrder?:string[];
  dimensions?:MatrixDimension[];
  tabs?:MatrixTab[];
  source?:string;
  note?:string;
}

const MATRIX_CELL_MARKS=['need','out'] as const;

function validateAxis(axis:unknown,path:string,tabs:Set<string>):string[]{
  const problems=requireRecord(axis,path);
  if(problems.length) return problems;
  const record=axis as Record<string,unknown>;
  problems.push(...requireString(record.id,childPath(path,'id'),{nonEmpty:true}));
  if(record.label!==undefined) problems.push(...requireString(record.label,childPath(path,'label')));
  problems.push(...validateTabRef(record.tab,childPath(path,'tab'),tabs));
  if(record.codeFields!==undefined) problems.push(...requireStringArray(record.codeFields,childPath(path,'codeFields'),{nonEmpty:true}));
  if(record.fromDimensions!==undefined) problems.push(...requireStringArray(record.fromDimensions,childPath(path,'fromDimensions'),{nonEmpty:true}));
  if(record.labelsWhen!==undefined) problems.push(...requireRecord(record.labelsWhen,childPath(path,'labelsWhen')));
  const valuesPath=childPath(path,'values');
  const valueProblems=requireArray(record.values,valuesPath);
  if(valueProblems.length) return problems.concat(valueProblems);
  const values=record.values as unknown[];
  if(!values.length) problems.push(problemAt(valuesPath,'a field with no values can never be answered'));
  const seen=new Set<string>();
  const sizeCount=Array.isArray(record.fromDimensions)?record.fromDimensions.length:0;
  values.forEach((value,index)=>{
    const valuePath=childPath(valuesPath,index);
    const shape=requireRecord(value,valuePath);
    if(shape.length){ problems.push(...shape); return; }
    const entry=value as Record<string,unknown>;
    const codePath=childPath(valuePath,'code');
    problems.push(...requireString(entry.code,codePath,{nonEmpty:true}));
    if(typeof entry.code==='string'){
      if(seen.has(entry.code)) problems.push(problemAt(codePath,'duplicate value code '+JSON.stringify(entry.code)));
      seen.add(entry.code);
      if(sizeCount){
        const parts=entry.code.split('X');
        if(parts.length!==sizeCount||parts.some(part=>!/^-?\d+(?:\.\d+)?$/.test(part)))
          problems.push(problemAt(codePath,'size-keyed code must be '+sizeCount+' numbers joined by uppercase X: '+JSON.stringify(entry.code)));
      }
    }
    if(entry.label!==undefined) problems.push(...requireString(entry.label,childPath(valuePath,'label')));
    if(entry.default!==undefined) problems.push(...requireBoolean(entry.default,childPath(valuePath,'default')));
    if(entry.codeParts!==undefined) problems.push(...requireStringArray(entry.codeParts,childPath(valuePath,'codeParts')));
  });
  return problems;
}

const TAB_ID_RE=/^[a-z][a-z0-9_]*$/;

function validateTabs(doc:Record<string,unknown>):{problems:string[];ids:Set<string>}{
  const ids=new Set<string>();
  if(doc.tabs===undefined) return {problems:[],ids};
  const problems=requireArray(doc.tabs,'tabs');
  if(problems.length) return {problems,ids};
  const tabs=doc.tabs as unknown[];
  tabs.forEach((tab,index)=>{
    const path=childPath('tabs',index);
    const shape=requireRecord(tab,path);
    if(shape.length){ problems.push(...shape); return; }
    const record=tab as Record<string,unknown>;
    const idPath=childPath(path,'id');
    problems.push(...requireString(record.id,idPath,{nonEmpty:true}));
    if(typeof record.id==='string'&&record.id){
      if(!TAB_ID_RE.test(record.id)) problems.push(problemAt(idPath,'must be lower-case letters, digits and underscores starting with a letter: '+JSON.stringify(record.id)));
      else if(ids.has(record.id)) problems.push(problemAt(idPath,'duplicate tab id '+JSON.stringify(record.id)));
      else ids.add(record.id);
    }
    problems.push(...requireString(record.label,childPath(path,'label'),{nonEmpty:true}));
  });
  return {problems,ids};
}

function validateTabRef(value:unknown,path:string,tabs:Set<string>):string[]{
  if(value===undefined) return [];
  const problems=requireString(value,path,{nonEmpty:true});
  if(problems.length) return problems;
  return tabs.has(value as string) ? [] : [problemAt(path,'names a tab the tree does not declare: '+JSON.stringify(value))];
}

function validateSection(section:unknown,path:string):string[]{
  const problems=requireRecord(section,path);
  if(problems.length) return problems;
  const record=section as Record<string,unknown>;
  problems.push(...requireString(record.id,childPath(path,'id'),{nonEmpty:true}));
  for(const field of ['label','sourceType','sourcePath'] as const){
    if(record[field]!==undefined) problems.push(...requireString(record[field],childPath(path,field)));
  }
  return problems;
}

const DIMENSION_ID_RE=/^[a-z][a-z0-9_]*$/;

function validateDimension(dimension:unknown,path:string,taken:Set<string>,axes:AxisFacts,tabs:Set<string>):string[]{
  const problems=requireRecord(dimension,path);
  if(problems.length) return problems;
  const record=dimension as Record<string,unknown>;
  problems.push(...validateTabRef(record.tab,childPath(path,'tab'),tabs));
  if(record.tabs!==undefined){
    const listPath=childPath(path,'tabs');
    const listed=requireArray(record.tabs,listPath);
    problems.push(...listed);
    if(!listed.length) (record.tabs as unknown[]).forEach((tab,index)=>problems.push(...validateTabRef(tab,childPath(listPath,index),tabs)));
    if(record.tab!==undefined) problems.push(problemAt(listPath,'names its pages in `tabs` or one page in `tab`, not both'));
  }
  const idPath=childPath(path,'id');
  problems.push(...requireString(record.id,idPath,{nonEmpty:true}));
  if(typeof record.id==='string'&&record.id){
    if(!DIMENSION_ID_RE.test(record.id)) problems.push(problemAt(idPath,'must be lower-case letters, digits and underscores starting with a letter: '+JSON.stringify(record.id)));
    if(taken.has(record.id)) problems.push(problemAt(idPath,'names a field or build-code position the tree already has: '+JSON.stringify(record.id)));
  }
  for(const field of ['label','unit'] as const){
    if(record[field]!==undefined) problems.push(...requireString(record[field],childPath(path,field)));
  }
  if(record.surface!==undefined) problems.push(...requireString(record.surface,childPath(path,'surface'),{nonEmpty:true}));
  const numbers=(['min','max','step','default'] as const).map(field=>{
    const found=requireFiniteNumber(record[field],childPath(path,field));
    problems.push(...found);
    return found.length?null:record[field] as number;
  });
  const [min,max,step,fallback]=numbers;
  if(min!=null&&max!=null&&!(min<max)) problems.push(problemAt(childPath(path,'min'),'must be below max'));
  if(step!=null&&!(step>0)) problems.push(problemAt(childPath(path,'step'),'must be above zero'));
  if(fallback!=null&&min!=null&&max!=null&&(fallback<min||fallback>max)) problems.push(problemAt(childPath(path,'default'),'must be between min and max'));
  if(record.snap!==undefined&&typeof record.snap!=='boolean') problems.push(problemAt(childPath(path,'snap'),'must be true or false'));
  problems.push(...validateWhen(record.when,childPath(path,'when'),axes));
  if(record.bounds!==undefined){
    const boundsPath=childPath(path,'bounds');
    const boundsShape=requireArray(record.bounds,boundsPath);
    problems.push(...boundsShape);
    if(!boundsShape.length) (record.bounds as unknown[]).forEach((entry,index)=>{
      const entryPath=childPath(boundsPath,index);
      const entryShape=requireRecord(entry,entryPath);
      problems.push(...entryShape);
      if(entryShape.length) return;
      const rule=entry as Record<string,unknown>;
      if(!isRecord(rule.when)||!Object.keys(rule.when).length) problems.push(problemAt(childPath(entryPath,'when'),'must name at least one field condition'));
      else problems.push(...validateWhen(rule.when,childPath(entryPath,'when'),axes));
      const rMin=rule.min!==undefined?(requireFiniteNumber(rule.min,childPath(entryPath,'min')).length?null:rule.min as number):min;
      const rMax=rule.max!==undefined?(requireFiniteNumber(rule.max,childPath(entryPath,'max')).length?null:rule.max as number):max;
      if(rule.min!==undefined) problems.push(...requireFiniteNumber(rule.min,childPath(entryPath,'min')));
      if(rule.max!==undefined) problems.push(...requireFiniteNumber(rule.max,childPath(entryPath,'max')));
      if(rule.step!==undefined){
        const stepProblems=requireFiniteNumber(rule.step,childPath(entryPath,'step'));
        problems.push(...stepProblems);
        if(!stepProblems.length&&!((rule.step as number)>0)) problems.push(problemAt(childPath(entryPath,'step'),'must be above zero'));
      }
      if(rule.snap!==undefined&&typeof rule.snap!=='boolean') problems.push(problemAt(childPath(entryPath,'snap'),'must be true or false'));
      if(min!=null&&rMin!=null&&rMin<min) problems.push(problemAt(childPath(entryPath,'min'),'must be within the dimension min'));
      if(max!=null&&rMax!=null&&rMax>max) problems.push(problemAt(childPath(entryPath,'max'),'must be within the dimension max'));
      if(rMin!=null&&rMax!=null&&rMin>rMax) problems.push(problemAt(childPath(entryPath,'min'),'must not exceed max'));
    });
  }
  return problems;
}

interface AxisFacts { codes:Map<string,Set<string>> }

function validateWhen(when:unknown,path:string,axes:AxisFacts):string[]{
  if(when===undefined) return [];
  const problems=requireRecord(when,path);
  if(problems.length) return problems;
  for(const [axisId,listed] of Object.entries(when as Record<string,unknown>)){
    const axisPath=childPath(path,axisId);
    const codes=axes.codes.get(axisId);
    if(!codes){ problems.push(problemAt(axisPath,'names a field the tree does not have')); continue; }
    const listShape=requireStringArray(listed,axisPath,{nonEmpty:true});
    if(listShape.length){ problems.push(...listShape); continue; }
    if(!(listed as string[]).length) problems.push(problemAt(axisPath,'must list at least one value'));
    (listed as string[]).forEach((code,index)=>{
      if(!codes.has(code)) problems.push(problemAt(childPath(axisPath,index),'names a value '+JSON.stringify(axisId)+' does not offer: '+JSON.stringify(code)));
    });
  }
  return problems;
}

function validateRow(row:unknown,path:string,axes:AxisFacts,sections:Set<string>):string[]{
  const problems=requireRecord(row,path);
  if(problems.length) return problems;
  const record=row as Record<string,unknown>;
  problems.push(...requireString(record.id,childPath(path,'id'),{nonEmpty:true}));
  for(const field of ['name','kind','source','vkey','sourcePath','section','optAxis','optCode','sourceType','supersededBySourcePath'] as const){
    if(record[field]!==undefined) problems.push(...requireString(record[field],childPath(path,field)));
  }
  if(typeof record.section==='string'&&record.section&&!sections.has(record.section)){
    problems.push(problemAt(childPath(path,'section'),'names a section the tree does not declare: '+JSON.stringify(record.section)));
  }

  if(typeof record.optAxis==='string'&&record.optAxis){
    const codes=axes.codes.get(record.optAxis);
    if(!codes) problems.push(problemAt(childPath(path,'optAxis'),'names a field the tree does not have: '+JSON.stringify(record.optAxis)));
    else if(typeof record.optCode==='string'&&record.optCode&&!codes.has(record.optCode))
      problems.push(problemAt(childPath(path,'optCode'),'names a value '+JSON.stringify(record.optAxis)+' does not offer: '+JSON.stringify(record.optCode)));
  }

  if(record.when!==undefined){
    if(record.kind!=='option') problems.push(problemAt(childPath(path,'when'),'only option rows can have conditional exclusions'));
    problems.push(...validateWhen(record.when,childPath(path,'when'),axes));
  }

  if(record.occurrences!==undefined) problems.push(...requireStringArray(record.occurrences,childPath(path,'occurrences'),{nonEmpty:true}));
  if(record.smartObjects!==undefined) problems.push(...requireStringArray(record.smartObjects,childPath(path,'smartObjects'),{nonEmpty:true}));

  if(record.files!==undefined){
    const filesPath=childPath(path,'files');
    const shape=requireArray(record.files,filesPath);
    if(shape.length) problems.push(...shape);
    else (record.files as unknown[]).forEach((file,index)=>{
      const filePath=childPath(filesPath,index);
      const fileShape=requireRecord(file,filePath);
      if(fileShape.length){ problems.push(...fileShape); return; }
      const entry=file as Record<string,unknown>;
      problems.push(...requireString(entry.url,childPath(filePath,'url'),{nonEmpty:true}));
      if(entry.label!==undefined) problems.push(...requireString(entry.label,childPath(filePath,'label')));
    });
  }

  if(record.cells!==undefined){
    const cellsPath=childPath(path,'cells');
    const shape=requireRecord(record.cells,cellsPath);
    if(shape.length) problems.push(...shape);
    else for(const [axisId,marks] of Object.entries(record.cells as Record<string,unknown>)){
      const axisPath=childPath(cellsPath,axisId);
      const codes=axes.codes.get(axisId);
      if(!codes){ problems.push(problemAt(axisPath,'marks a field the tree does not have')); continue; }
      const markShape=requireRecord(marks,axisPath);
      if(markShape.length){ problems.push(...markShape); continue; }
      for(const [code,mark] of Object.entries(marks as Record<string,unknown>)){
        const markPath=childPath(axisPath,code);
        if(!codes.has(code)) problems.push(problemAt(markPath,'marks a value '+JSON.stringify(axisId)+' does not offer'));
        problems.push(...requireEnum(mark,markPath,MATRIX_CELL_MARKS));
      }
    }
  }
  return problems;
}

export function validateMatrixDocument(doc:unknown):string[]{
  if(!isRecord(doc)) return [problemAt('','decision tree must be an object')];
  const problems:string[]=[];
  problems.push(...requireFiniteNumber(doc.version,'version'));
  if('_rev' in doc&&(!Number.isSafeInteger(doc._rev)||Number(doc._rev)<0)) problems.push(problemAt('_rev','must be a non-negative integer'));

  const tabs=validateTabs(doc);
  problems.push(...tabs.problems);

  const axesProblems=requireArray(doc.axes,'axes');
  problems.push(...axesProblems);
  const axes:AxisFacts={codes:new Map()};
  const positions=new Set<string>();
  if(!axesProblems.length){
    (doc.axes as unknown[]).forEach((axis,index)=>{
      const path=childPath('axes',index);
      problems.push(...validateAxis(axis,path,tabs.ids));
      if(!isRecord(axis)||typeof axis.id!=='string'||!axis.id) return;
      if(axes.codes.has(axis.id)) problems.push(problemAt(childPath(path,'id'),'duplicate field id '+JSON.stringify(axis.id)));
      const codes=new Set<string>();
      if(Array.isArray(axis.values)) axis.values.forEach(value=>{ if(isRecord(value)&&typeof value.code==='string') codes.add(value.code); });
      axes.codes.set(axis.id,codes);
      positions.add(axis.id);
      const fields=Array.isArray(axis.codeFields)?axis.codeFields:[];
      fields.forEach(field=>{ if(typeof field==='string'&&field) positions.add(field); });
    });
  }

  if(doc.dimensions!==undefined){
    const dimensionProblems=requireArray(doc.dimensions,'dimensions');
    problems.push(...dimensionProblems);
    if(!dimensionProblems.length){
      const taken=new Set(positions);
      (doc.dimensions as unknown[]).forEach((dimension,index)=>{
        const path=childPath('dimensions',index);
        problems.push(...validateDimension(dimension,path,taken,axes,tabs.ids));
        if(isRecord(dimension)&&typeof dimension.id==='string'&&dimension.id) taken.add(dimension.id);
      });
    }
  }

  const declared=new Set((Array.isArray(doc.dimensions)?doc.dimensions:[]).map(dimension=>isRecord(dimension)?dimension.id:null));
  (Array.isArray(doc.axes)?doc.axes:[]).forEach((axis,index)=>{
    if(isRecord(axis)&&Array.isArray(axis.fromDimensions)) axis.fromDimensions.forEach((id,at)=>{
      if(!declared.has(id)) problems.push(problemAt(childPath(childPath(childPath('axes',index),'fromDimensions'),at),'names no size the tree declares: '+JSON.stringify(id)));
    });
  });

  const sectionProblems=requireArray(doc.sections,'sections');
  problems.push(...sectionProblems);
  const sectionIds=new Set<string>();
  if(!sectionProblems.length){
    (doc.sections as unknown[]).forEach((section,index)=>{
      const path=childPath('sections',index);
      problems.push(...validateSection(section,path));
      if(!isRecord(section)||typeof section.id!=='string'||!section.id) return;
      if(sectionIds.has(section.id)) problems.push(problemAt(childPath(path,'id'),'duplicate section id '+JSON.stringify(section.id)));
      sectionIds.add(section.id);
    });
  }

  const rowProblems=requireArray(doc.rows,'rows');
  problems.push(...rowProblems);
  if(!rowProblems.length){
    const rowIds=new Set<string>();
    (doc.rows as unknown[]).forEach((row,index)=>{
      const path=childPath('rows',index);
      problems.push(...validateRow(row,path,axes,sectionIds));
      if(!isRecord(row)||typeof row.id!=='string'||!row.id) return;
      if(rowIds.has(row.id)) problems.push(problemAt(childPath(path,'id'),'duplicate row id '+JSON.stringify(row.id)));
      rowIds.add(row.id);
    });
  }

  if(doc.codeOrder!==undefined){
    const orderProblems=requireStringArray(doc.codeOrder,'codeOrder',{nonEmpty:true});
    problems.push(...orderProblems);
    if(!orderProblems.length){
      const seen=new Set<string>();
      (doc.codeOrder as string[]).forEach((position,index)=>{
        if(seen.has(position)) problems.push(problemAt(childPath('codeOrder',index),'repeats code position '+JSON.stringify(position)));
        seen.add(position);
      });
    }
  }

  if(doc.source!==undefined) problems.push(...requireString(doc.source,'source'));
  if(doc.note!==undefined) problems.push(...requireString(doc.note,'note'));
  return problems;
}

export const MATRIX_DOCUMENT_LABEL='Decision tree';
