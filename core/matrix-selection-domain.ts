import { must } from './checked.js';
export type MatrixConfig = Record<string,string>;
interface MatrixFileLink { label?:string;url:string }
export interface MatrixRow {
  id?:string;name?:string;kind?:string;source?:string;vkey?:string;sourcePath?:string;section?:string;
  optAxis?:string;optCode?:string;sourceType?:string;supersededBySourcePath?:string;
  when?:Record<string,string[]>;
  cells?:Record<string,Record<string,string>>;occurrences?:string[];
  smartObjects?:string[];
  omitOccurrences?:string[];
  sourceOccurrences?:string[];
  files?:MatrixFileLink[];
}

interface MatrixSelectionSource { axes:readonly {id:string}[];rows?:readonly MatrixRow[] }

export function cellSelected(marks:Readonly<Record<string,string>>|null|undefined,selected:string|undefined):boolean{
  const cells=marks||{};
  const required=Object.keys(cells).filter(code=>cells[code]==='need');
  const excluded=Object.keys(cells).filter(code=>cells[code]==='out');
  return !(selected!==undefined&&excluded.includes(selected))
    &&(!required.length||(selected!==undefined&&required.includes(selected)));
}

export function rowSelected(axes:readonly {id:string}[],row:MatrixRow,config:MatrixConfig):boolean{
  return axes.every(axis=>cellSelected(row.cells?.[axis.id],config[axis.id]));
}

export function cellsSelected(cells:Readonly<Record<string,Readonly<Record<string,string>>>>|undefined,config:Readonly<Record<string,unknown>>):boolean{
  return Object.entries(cells||{}).every(([axis,marks])=>{
    const selected=String(config[axis]??'');
    return marks[selected]!=='out'&&cellSelected(marks,selected);
  });
}

export function rowRuledOut(axes:readonly {id:string}[],row:MatrixRow,config:MatrixConfig):boolean{
  return axes.some(axis=>{
    const selected=config[axis.id];
    return selected!=null&&row.cells?.[axis.id]?.[selected]==='out';
  });
}

export function selectedMatrixRows(matrix:MatrixSelectionSource|null|undefined,config:MatrixConfig):MatrixRow[]{
  if(!matrix||!Array.isArray(matrix.rows)) return [];
  return (matrix.rows as readonly MatrixRow[]).filter(row=>row.kind!=='option'&&rowSelected(matrix.axes,row,config));
}

export function selectedOccurrenceIds(matrix:MatrixSelectionSource|null|undefined,config:MatrixConfig):Set<string>{
  const occurrences=new Set<string>();
  selectedMatrixRows(matrix,config).forEach(row=>{
    (Array.isArray(row.occurrences)?row.occurrences:[]).forEach(occurrence=>{
      const id=String(occurrence||'').trim();
      if(id) occurrences.add(id);
    });
  });
  for(const id of omittedOccurrences(matrix,config)) occurrences.delete(id);
  return occurrences;
}

export function omittedOccurrences(matrix:MatrixSelectionSource|null|undefined,config:MatrixConfig):Set<string>{
  return new Set((matrix?.rows??[]).flatMap(row=>row.kind==='option'&&row.optAxis&&config[row.optAxis]===row.optCode
    &&Object.entries(row.when??{}).every(([axis,values])=>values.includes(config[axis]??'')) ? row.omitOccurrences??[] : []));
}

export interface MatrixExclusion {
  excludedOccurrenceIds:Set<string>;
  decidedSections:Set<string>;
  winnerRows:number;
  losingBoundRows:number;
}

export function matrixExclusion(matrix:MatrixSelectionSource|null|undefined,config:MatrixConfig):MatrixExclusion{
  const rows=matrix&&Array.isArray(matrix.rows)?matrix.rows as readonly MatrixRow[]:[];
  const winners:MatrixRow[]=[],losers:MatrixRow[]=[];
  for(const row of rows){
    if(row.kind==='option') continue;
    (rowSelected(must(matrix,'matrix').axes,row,config)?winners:losers).push(row);
  }
  const decidedSections=new Set(winners.map(row=>String(row.section||'')));
  const winnerIds=new Set<string>();
  winners.forEach(row=>(Array.isArray(row.occurrences)?row.occurrences:[]).forEach(occurrence=>{
    const id=String(occurrence||'').trim(); if(id) winnerIds.add(id);
  }));
  const excludedOccurrenceIds=omittedOccurrences(matrix,config);
  let losingBoundRows=0;
  for(const row of losers){
    const bound=Array.isArray(row.occurrences)?row.occurrences:[];
    if(!bound.length) continue;
    losingBoundRows++;
    bound.forEach(occurrence=>{
      const id=String(occurrence||'').trim();
      if(id&&!winnerIds.has(id)) excludedOccurrenceIds.add(id);
    });
  }
  return {excludedOccurrenceIds,decidedSections,winnerRows:winners.length,losingBoundRows};
}
