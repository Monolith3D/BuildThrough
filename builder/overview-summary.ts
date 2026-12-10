import { meaningfulConfigValue } from '../core/config-summary.js';
import type { MatrixDimension } from '../core/build-lanes.js';

interface BuildChoiceRow {
  id?: string | number | null | undefined;
  label?: string | number | null | undefined;
  shortLabel?: string | number | null | undefined;
  value?: string | number | boolean | null | undefined;
  shortValue?: string | number | boolean | null | undefined;
  mobileValue?: string | number | boolean | null | undefined;
  titleLabel?: string | number | null | undefined;
  titleValue?: string | number | boolean | null | undefined;
}

interface BuildChoiceSize {
  xRail?: number | string | null;
  yRail?: number | string | null;
}

interface DeliverablesStats {
  files?: number | string | null;
  lines?: number | string | null;
  kits?: number | string | null;
  kitRows?: number | string | null;
  preflight?: number | string | null;
}

function escHtml(value: unknown): string {
  return String(value == null ? '' : value).replace(/[&<>"']/g, char=>({
    '&':'&amp;',
    '<':'&lt;',
    '>':'&gt;',
    '"':'&quot;',
    "'":'&#39;'
  } satisfies Record<string, string>)[char] ?? char);
}

export function buildChoiceCellHTML(row: BuildChoiceRow | null | undefined): string {
  const id=escHtml(row&&row.id);
  const label=escHtml((row&&row.shortLabel)||(row&&row.label));
  const value=escHtml((row&&row.shortValue)||(row&&row.value));
  const mobileValue=escHtml((row&&row.mobileValue)||(row&&row.shortValue)||(row&&row.value));
  const titleLabel=escHtml((row&&row.titleLabel)||(row&&row.label)||(row&&row.shortLabel));
  const titleValue=escHtml((row&&row.titleValue)||(row&&row.value)||(row&&row.shortValue));
  const title=titleLabel+': '+titleValue;
  return '<span class="build-choice-cell" data-axis="'+id+'" title="'+title+'" aria-label="'+title+'"><b>'+label+'</b><span data-mobile-value="'+mobileValue+'">'+value+'</span></span>';
}

export function buildChoiceSizeRow(size: BuildChoiceSize | null | undefined): BuildChoiceRow | null {
  const x=size&&Number(size.xRail);
  const y=size&&Number(size.yRail);
  if(!x||!y) return null;
  const value=x===y ? x+' mm' : x+' x '+y+' mm';
  return {
    id:'dimensions',
    label:'Dimensions',
    shortLabel:'Size',
    value,
    shortValue:value,
    mobileValue:x===y?String(x):x+'x'+y,
    titleValue:value
  };
}

function buildChoiceDimensionRows(
  dimensions: readonly MatrixDimension[] | null | undefined,
  size: Readonly<Record<string, number>> | null | undefined,
): BuildChoiceRow[] {
  return (dimensions||[]).filter(dim=>dim&&dim.id).map(dim=>{
    const held=size?Number(size[dim.id]):NaN;
    const value=Number.isFinite(held)?held:Number(dim.default)||0;
    const unit=dim.unit?' '+dim.unit:'';
    const label=dim.label||dim.id;
    return {
      id:dim.id,
      label,
      shortLabel:label,
      value:value+unit,
      shortValue:value+unit,
      mobileValue:String(value),
      titleValue:value+unit
    };
  });
}

export function buildChoiceRows(
  configRows: readonly BuildChoiceRow[] | null | undefined,
  _cfg: Readonly<Record<string, unknown>> = {},
  size: BuildChoiceSize | Readonly<Record<string, number>> | null = null,
  dimensions: readonly MatrixDimension[] | null | undefined = null,
): BuildChoiceRow[] {
  const rows: BuildChoiceRow[]=(configRows||[]).filter(row=>row&&meaningfulConfigValue(row.value)).map(row=>({
    id:String(row.id||row.label||''),
    label:row.label||row.id||'Option',
    shortLabel:row.shortLabel||row.label||row.id||'Option',
    value:row.value,
    shortValue:row.shortValue||row.value,
    mobileValue:row.mobileValue||row.shortValue||row.value,
    titleLabel:row.titleLabel,
    titleValue:row.titleValue
  }));
  const declared=buildChoiceDimensionRows(dimensions, size as Record<string, number>|null);
  if(declared.length) return rows.concat(declared);
  const sizeRow=buildChoiceSizeRow(size);
  if(sizeRow) rows.push(sizeRow);
  return rows;
}

export function selectOverviewChoiceRows(
  rows: readonly BuildChoiceRow[] | null | undefined,
  preferredIds: readonly (string | number)[] = [],
  limit=8,
): BuildChoiceRow[] {
  const available=(rows||[]).filter((row): row is BuildChoiceRow=>!!row);
  const byId=new Map<string, BuildChoiceRow>(available.map(row=>[String(row.id||''), row]));
  const selected: BuildChoiceRow[]=[];
  const seen=new Set<BuildChoiceRow>();
  preferredIds.forEach(id=>{
    const row=byId.get(String(id));
    if(row&&!seen.has(row)){
      selected.push(row);
      seen.add(row);
    }
  });
  available.forEach(row=>{
    if(!seen.has(row)){
      selected.push(row);
      seen.add(row);
    }
  });
  return selected.slice(0, Math.max(0, limit));
}

export function partChoiceRows<P, R extends BuildChoiceRow>(rows: readonly R[], parts: readonly P[], partOf: (id: string)=>P | undefined): {shared: R[]; parts: {part: P; rows: R[]}[]} {
  const kept=rows.filter(row=>row.id!=='parts');
  return {shared:kept.filter(row=>!partOf(String(row.id))), parts:parts.map(part=>({part, rows:kept.filter(row=>partOf(String(row.id))===part)}))};
}

export function choiceStripGroups<R>(split: {shared: R[]; parts: {part: {label: string}; rows: R[]}[]}, sectioned: boolean): {label: string; rows: R[]}[] | null {
  if(sectioned) return null;
  return [{label:'Whole build', rows:split.shared}, ...split.parts.map(({part, rows})=>({label:part.label, rows}))].filter(group=>group.rows.length>0);
}

export function deliverablesMeta(stats: DeliverablesStats = {}): string {
  const files=Number(stats.files)||0, kits=Number(stats.kits)||0, lines=Math.max(0,(Number(stats.lines)||0)-(stats.kitRows==null ? kits : Number(stats.kitRows)||0));
  return files+' file'+(files===1?'':'s')+' · '+lines+' distinct item'+(lines===1?'':'s')+(kits?' · '+kits+' kit'+(kits===1?'':'s'):'');
}

export function deliverablesFacts(mode: string): string {
  return mode==='supplemental' ? 'Supplemental BOM' : 'Configured BOM';
}
