import { ST } from './state.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { BUILDER_DOCS_STATE } from './state-builder-docs.js';
import { AUTHORED_STATE } from './state-authored.js';
import { MATRIX_STATE } from './state-matrix.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { MODEL_STATE } from './state-model.js';
import { at } from './checked.js';
import { THEME } from './theme.js';
import { configChoiceRows, currentBuildId } from './config-summary.js';
import { selectedOccurrenceIds } from './matrix-selection.js';
import { buildConfigLabel } from './build-lanes.js';
import { childPath, isRecord, problemAt, requireArray, requireBoolean, requireEnum, requireFiniteNumber, requireRecord, requireString, requireStringArray, requireStringMap } from './doc-check.js';
import type { BuildConfig } from './build-lanes.js';
import { PROJECT_STATE } from './state-project.js';
import { selectorBuildParts } from './project-selector.js';
import { includedContributors, selectedContributorOccurrences } from './contributors.js';
import { effectiveDimensionValues, matrixDimensions } from './dimensions.js';
import { FRAME_KEY_PREFIX, carriesOwnGantry, frameBuild, frameBuildLines, frameGenerated } from './frame-build.js';
import { frameCutFiles } from './frame-dxf.js';
import type { BuildPart } from './project-selector.js';
import { categoryDisplayName, orderHint, partNameKey, partNamesDocument, partOrdering, partShops, shopDisplayName, tablePartName } from './part-names.js';

const BOM_CAT_ORDER=['Parts','Hardware','Motion','Files'];
const ANY_BUILD='*';
const REUSED_CATEGORY='reused';

export interface ExternalLink { title:string;url:string;label?:string }
export interface ExternalLinkInput { title?:string;url?:string;label?:string }
export interface BomItem {
  category?:string;name?:string;componentId?:string;geomId?:string;description?:string;note?:string;quantity?:number;
  url?:string;fileLabel?:string;external_links?:ExternalLinkInput[];items?:BomItem[];
  unit?:string;
  categories?:Record<string,string>;
  kind?:BomRowKind;
  mergedFrom?:string[];
  project?:string;
  section?:string;
  selectors?:string[];
  kit?:{id:string;items:BomItem[]};
  perKit?:number;
  donor?:string;
  cadNames?:string[];
  fileFolder?:string;
}
export interface ManifestPart extends BomItem {
  occId?:string;rel?:string[];comp?:string;path?:string;sourcePath?:string;sec?:string;fgroup?:string;
  cfg?:BuildConfig;ungrouped?:boolean;c?:number[];m?:number[];
}
export interface ManifestEntry {
  parts?:ManifestPart[];variant?:string;doc?:string;
  objects?:Record<string,string>;
}
export type ManifestDocument=Record<string,ManifestEntry>;
export interface BomOccurrenceRef { item:string;unit?:string }
export interface BomCategoryRules { default?:string;order?:string[];rules?:unknown[] }
export type BomRowKind='part'|'assembly';
export const BOM_ROW_KINDS:readonly BomRowKind[]=['part','assembly'];
export interface BomSupply { name?:string;category?:string;unit?:string;quantity?:number;quantityFrom?:string;note?:string;when?:Record<string,string[]> }
export interface BomSizeLaw { mm:number;per?:Record<string,number> }
export interface BomReleasedPrintType { label:string;folder:string;released:{mm:number;file:string}[] }
export interface BomPrints {
  root:string;
  files:Record<string,string>;
  types:Record<string,BomReleasedPrintType>;
  occurrences:Record<string,BomSizeLaw&{type:string}>;
}
export interface BomSizedRules {
  at:Record<string,number>;
  lengths?:Record<string,BomSizeLaw&{supply:string}>;
  sheets?:Record<string,{thicknessMm:number;cut:[BomSizeLaw,BomSizeLaw]}>;
  supplies?:Record<string,{roundUpM?:number}>;
  prints?:BomPrints;
}
export interface BomOccurrenceView { ids:Iterable<string>;itemOf:(id:string)=>string|undefined }
export interface BomDocumentRules {
  version?:number;ignoreComponents?:string[];aliases?:Record<string,string>;
  categories?:BomCategoryRules;supplies?:BomSupply[];
  purchasedComponents?:string[];ignoreContainers?:string[];
  separateParts?:Array<{container:string;component:string;name:string}>;
  sized?:BomSizedRules;
}
export interface BomDocument { schemaVersion?:number;data?:BomItem[];occurrences?:Record<string,BomOccurrenceRef>;rules?:BomDocumentRules }
export type BomSource=BomItem[]|BomDocument;
export interface BomOccurrenceItem { item:string;unit:string;row:BomItem }
interface GeometryMeta { description?:string;note?:string;links?:ExternalLinkInput[] }
type GeometryMetadata=Record<string,GeometryMeta>;
interface BomOccurrenceResult { applied:boolean;reason?:string;matchedOccurrences:number;rows:BomItem[] }

export function prettyBomName(value:unknown){
  const text=String(value||'').replace(/^_+/,'').replace(/_/g,' ').trim();
  return text ? text.charAt(0).toUpperCase()+text.slice(1) : '';
}

function bomSource():BomSource|null{
  const doc=BUILDER_DOCS_STATE._deliv&&BUILDER_DOCS_STATE._deliv.bom;
  if(Array.isArray(doc)) return doc;
  return doc&&typeof doc==='object'?doc:null;
}

export function bomSourceRows(source:BomSource|null|undefined):BomItem[]{
  if(Array.isArray(source)) return source;
  return source&&Array.isArray(source.data)?source.data:[];
}

function bomOccurrences(source:BomSource|null|undefined):Record<string,BomOccurrenceRef>|null{
  if(!source||Array.isArray(source)) return null;
  const occurrences=source.occurrences;
  return occurrences&&typeof occurrences==='object'&&!Array.isArray(occurrences)?occurrences:null;
}

function bomData(){ return bomSourceRows(bomSource()); }

export function bomCategoryFor(item:BomItem|null|undefined, material:string):string|undefined{
  const categories=item&&item.categories;
  if(!categories||typeof categories!=='object') return item&&item.category||undefined;
  const key=String(material||'').trim();
  return (key&&categories[key])||categories[ANY_BUILD]||item.category||undefined;
}

export function bomCategoryOrder(source:BomSource|null|undefined=bomSource()):string[]{
  const order=!Array.isArray(source)&&source&&source.rules&&source.rules.categories&&source.rules.categories.order;
  return Array.isArray(order)&&order.length ? order.map(value=>String(value)) : BOM_CAT_ORDER;
}

export function bomIdentity(item:BomItem|null|undefined){
  return String(item&&item.componentId||item&&item.geomId||item&&item.name||'').trim().toLowerCase();
}

const bomTemplateCache=new WeakMap<BomItem[],Map<string,BomItem>>();
function bomTemplates(rows:BomItem[]):Map<string,BomItem>{
  const cached=bomTemplateCache.get(rows);
  if(cached) return cached;
  const templates=new Map<string,BomItem>();
  rows.forEach(row=>{
    const key=bomIdentity(row);
    if(key&&!templates.has(key)) templates.set(key,row);
  });
  bomTemplateCache.set(rows,templates);
  return templates;
}

export function bomItemForOccurrence(occId:string):BomOccurrenceItem|null{
  const source=bomSource();
  const occurrences=bomOccurrences(source);
  if(!occurrences) return null;
  const id=String(occId||'').replace(/^occ\|/,'').trim();
  const ref=id?occurrences[id]:undefined;
  if(!ref||typeof ref!=='object') return null;
  const item=bomIdentity({componentId:ref.item});
  if(!item) return null;
  const row=bomTemplates(bomSourceRows(source)).get(item);
  if(!row) return null;
  return {item,unit:String(ref.unit||id),row};
}

export function manifestParts(manifest:ManifestDocument|null|undefined=MODEL_STATE.MANIFEST):ManifestPart[]{
  return Object.values(manifest&&typeof manifest==='object'?manifest:{})
    .flatMap(entry=>entry&&Array.isArray(entry.parts)?entry.parts:[])
    .filter(part=>part&&typeof part==='object');
}

function normalizeExternalLinks(links:ExternalLinkInput[]|null|undefined):ExternalLink[]{
  const seen=new Set<string>();
  return (Array.isArray(links)?links:[]).map(link=>({
    title:String(link&&link.title||link&&link.label||'Source').trim()||'Source',
    url:String(link&&link.url||'').trim()
  })).filter(link=>{
    if(!link.url||seen.has(link.url)) return false;
    seen.add(link.url);
    return true;
  });
}

function orderingFileLinks(item:BomItem|null|undefined):ExternalLinkInput[]{
  if(!item||item.kit) return [];
  const linksOf=(names:readonly string[])=>names.flatMap(name=>{
    const ordering=partOrdering(name);
    return ordering&&ordering.file?[{title:ordering.fileLabel||'File',url:ordering.file}]:[];
  });
  const selected=linksOf(item.cadNames||[]);
  return selected.length?selected:linksOf([String(item.name||'')]);
}

export function bomItemLinks(item:BomItem|null|undefined){
  return normalizeExternalLinks([
    ...(item&&item.url?[{title:item.fileLabel||'File',url:item.url}]:[]),
    ...(item&&Array.isArray(item.external_links)?item.external_links:[]),
    ...orderingFileLinks(item)
  ]);
}

export function isDownloadableFileUrl(value:unknown){
  const text=String(value||'').trim();
  if(!text) return false;
  try{
    const url=new URL(text, 'https://builder.invalid/');
    const host=url.hostname.toLowerCase(), path=decodeURIComponent(url.pathname);
    if(host==='raw.githubusercontent.com') return true;
    if(host==='github.com'&&(/\/blob\//i.test(path)||/\/raw\//i.test(path)||/\/releases\/download\//i.test(path))) return true;
    return /\.(?:3mf|csv|dxf|dwg|f3d|gcode|iges|igs|json|pdf|step|stp|stl|txt|zip)$/i.test(path);
  }catch(_){ return false; }
}

function enrichBomRow(row:BomItem, geometryMeta:GeometryMetadata={}):BomItem{
  const geometryKey=row.geomId||row.componentId||'';
  const meta=geometryMeta&&typeof geometryMeta==='object'
    ? geometryMeta[geometryKey]||{}
    : {};
  const externalLinks=normalizeExternalLinks([
    ...(row&&Array.isArray(row.external_links)?row.external_links:[]),
    ...(meta&&Array.isArray(meta.links)?meta.links:[])
  ]);
  const next={...row};
  if(!next.description&&meta.description) next.description=String(meta.description);
  if(!next.note&&meta.note) next.note=String(meta.note);
  if(externalLinks.length) next.external_links=externalLinks;
  return next;
}

const occurrenceNameCache=new WeakMap<object,Map<string,string>>();
function occurrenceNames(manifest:ManifestDocument|null|undefined):Map<string,string>{
  if(!manifest||typeof manifest!=='object') return new Map();
  const cached=occurrenceNameCache.get(manifest);
  if(cached) return cached;
  const names=new Map<string,string>();
  manifestParts(manifest).forEach(part=>{
    const id=String(part.occId||'').trim(), comp=String(part.comp||'').replace(/:\d+$/,'').trim();
    if(id&&comp) names.set(id,comp);
  });
  occurrenceNameCache.set(manifest,names);
  return names;
}

export function bomRowsForOccurrences(source:BomSource|null|undefined, manifest:ManifestDocument|null|undefined, occurrenceIds:Iterable<string>|null|undefined, geometryMeta:GeometryMetadata={}, material:string=''):BomOccurrenceResult{
  const selected=new Set([...(occurrenceIds||[])].map(value=>String(value||'').replace(/^occ\|/,'').trim()).filter(Boolean));
  if(!selected.size) return {applied:false,reason:'decision-tree-occurrences-missing',matchedOccurrences:0,rows:[]};
  const sourceRows=bomSourceRows(source);
  if(!sourceRows.length) return {applied:false,reason:'bom-source-empty',matchedOccurrences:0,rows:[]};
  if(!sourceRows.some(row=>row&&(row.componentId||row.geomId))) return {applied:false,reason:'bom-native-identity-missing',matchedOccurrences:0,rows:[]};
  const counts=new Map<string,number>();
  const cadNames=new Map<string,Set<string>>();
  let matchedOccurrences=0;
  const occurrences=bomOccurrences(source);
  if(occurrences){
    const units=new Map<string,Set<string>>();
    const names=occurrenceNames(manifest);
    selected.forEach(id=>{
      const ref=occurrences[id];
      if(!ref||typeof ref!=='object') return;
      const key=bomIdentity({componentId:ref.item});
      if(!key) return;
      matchedOccurrences++;
      let set=units.get(key);
      if(!set){ set=new Set<string>(); units.set(key,set); }
      set.add(String(ref.unit||id));
      const name=names.get(id);
      if(name){
        let named=cadNames.get(key);
        if(!named){ named=new Set<string>(); cadNames.set(key,named); }
        named.add(name);
      }
    });
    units.forEach((set,key)=>counts.set(key,set.size));
  } else {
    manifestParts(manifest).forEach(part=>{
      if(!selected.has(String(part.occId||'').trim())) return;
      matchedOccurrences++;
      const key=bomIdentity(part);
      if(key) counts.set(key,(counts.get(key)||0)+1);
    });
  }
  if(!matchedOccurrences) return {applied:false,reason:'manifest-occurrence-mismatch',matchedOccurrences:0,rows:[]};
  const templates=bomTemplates(sourceRows);
  const configured=[...counts.entries()].flatMap(([key,quantity])=>{
    const row=templates.get(key);
    if(!row) return [];
    const category=bomCategoryFor(row,material);
    const named=[...(cadNames.get(key)||[])].sort();
    const others=named.some(name=>partNameKey(name)!==partNameKey(String(row.name||'')))?{cadNames:named}:{};
    return [{...enrichBomRow(row,geometryMeta),quantity,...(category?{category}:{}),...others}];
  });
  if(!configured.length) return {applied:false,reason:'bom-identity-mismatch',matchedOccurrences,rows:[]};
  return {applied:true,matchedOccurrences,rows:configured};
}

const BOM_ISSUE_MESSAGES:Record<string,string>={
  'decision-tree-occurrences-missing':'The selected decision-tree rows do not contain imported part occurrences.',
  'bom-source-empty':'The imported project has no generated BOM source.',
  'bom-native-identity-missing':'The generated BOM is missing stable component or geometry IDs.',
  'manifest-occurrence-mismatch':'The selected decision-tree occurrences do not match the imported assembly manifest.',
  'bom-identity-mismatch':'The selected manifest parts do not match the generated BOM identities.'
};

export function bomNativeIssue(){ return ST._bomNativeIssue||null; }

function bomExcludedMembers():Set<string>{
  const out=new Set<string>();
  (SEQUENCE_STATE.SEQ&&SEQUENCE_STATE.SEQ.groups||[]).forEach(group=>{
    if(!group||!(group as {bomExclude?:boolean}).bomExclude) return;
    (group.members||[]).forEach(member=>out.add(String(member).replace(/^occ\|/,'')));
  });
  return out;
}

export function totalBeltLength(xRail:number, yRail:number){
  const x=Number(xRail)||0, y=Number(yRail)||0;
  return x>0&&y>0 ? Math.ceil((4*(x+y)+600)/1000) : 0;
}

export type ExactBeltLength=number|{unavailable:string}|null;

let exactBeltLength:(()=>ExactBeltLength)|null=null;
export function setExactBeltLength(provider:(()=>ExactBeltLength)|null){ exactBeltLength=provider; }

export const SUPPLY_QUANTITY_UNAVAILABLE='Quantity unavailable for this build.';

type SupplyQuantity={quantity:number}|{unavailable:string};

const SUPPLY_QUANTITIES:Record<string,()=>SupplyQuantity>={
  beltLength:()=>{
    const exact=exactBeltLength?exactBeltLength():null;
    if(typeof exact==='number'&&exact>0) return {quantity:exact};
    if(exact!==null&&typeof exact==='object') return {unavailable:exact.unavailable||SUPPLY_QUANTITY_UNAVAILABLE};
    const rule=totalBeltLength(Number(CONFIGURATION_STATE.cfgSize&&CONFIGURATION_STATE.cfgSize.xRail)||0, Number(CONFIGURATION_STATE.cfgSize&&CONFIGURATION_STATE.cfgSize.yRail)||0);
    return rule>0 ? {quantity:rule} : {unavailable:''};
  }
};

const lengthText=(mm:number)=>String(Math.round(mm*1000)/1000);
function printedStraights(prints:BomPrints,at:Record<string,number>,size:Readonly<Record<string,unknown>>|null|undefined,view:BomOccurrenceView):Map<string,BomItem[]>{
  const groups=new Map<string,Map<string,{type:string;mm:number;count:number}>>();
  for(const raw of view.ids){
    const id=String(raw).replace(/^occ\|/,''), law=prints.occurrences[id], item=view.itemOf(id);
    if(!law||!item||!prints.types[law.type]) continue;
    const mm=Math.round(sizeLawMm(law,at,size)*1000)/1000, key=law.type+'|'+lengthText(mm);
    const byItem=groups.get(item)||new Map<string,{type:string;mm:number;count:number}>();
    const group=byItem.get(key)||{type:law.type,mm,count:0};
    group.count++; byItem.set(key,group); groups.set(item,byItem);
  }
  const out=new Map<string,BomItem[]>();
  groups.forEach((byItem,item)=>out.set(item,[...byItem.values()].sort((a,b)=>a.mm-b.mm).map(({type,mm,count})=>{
    const kind=prints.types[type] as BomReleasedPrintType;
    const released=kind.released.find(entry=>Math.abs(entry.mm-mm)<0.01);
    const line:BomItem={name:`${kind.label} ${lengthText(mm)} mm`,quantity:count,fileLabel:'STL',fileFolder:kind.folder};
    if(released) return {...line,url:prints.root+released.file,description:`Printed to ${lengthText(mm)} mm: ${released.file.split('/').pop()}.`};
    return {...line,note:`No released STL matches ${lengthText(mm)} mm.`};
  })));
  return out;
}

export function sizeLawMm(law:BomSizeLaw,at:Record<string,number>,size:Readonly<Record<string,unknown>>|null|undefined):number{
  let mm=law.mm;
  for(const [dim,per] of Object.entries(law.per||{})){
    const value=size&&typeof size[dim]==='number'&&Number.isFinite(size[dim])?size[dim]:at[dim];
    if(typeof value==='number'&&typeof at[dim]==='number') mm+=per*(value-at[dim]);
  }
  return mm;
}
const cutMm=(mm:number)=>String(Math.round(mm));

export function sizedBomRows(rows:BomItem[],sized:BomSizedRules|null|undefined,size:Readonly<Record<string,unknown>>|null|undefined,view?:BomOccurrenceView):{rows:BomItem[];lengths:Map<string,number>}{
  const lengths=new Map<string,number>();
  if(!sized) return {rows,lengths};
  const out:BomItem[]=[];
  const rowOf=new Map<string,string>();
  rows.forEach(row=>[row.componentId,...(row.mergedFrom||[])].forEach(id=>{ if(id&&row.componentId) rowOf.set(id,row.componentId); }));
  const straights=sized.prints&&view?printedStraights(sized.prints,sized.at,size,{ids:[...view.ids],itemOf:id=>{ const item=view.itemOf(id); return item?rowOf.get(item)||item:undefined; }}):null;
  for(const row of rows){
    const name=String(row.name||'');
    const made=straights?.get(String(row.componentId||''));
    if(made){ out.push(...made.map(line=>{ const {mergedFrom:_m,cadNames:_c,...rest}=row; const own=`${String(row.componentId||'')}@${String(line.name||line.url||'')}`; return {...rest,...line,componentId:own,geomId:own}; })); continue; }
    const file=sized.prints?.files[name];
    if(sized.prints&&file){ out.push({...row,url:sized.prints.root+file,fileLabel:'STL'}); continue; }
    const strip=sized.lengths?.[name];
    if(strip){
      lengths.set(strip.supply,(lengths.get(strip.supply)||0)+(Number(row.quantity)||0)*sizeLawMm(strip,sized.at,size));
      continue;
    }
    const sheet=sized.sheets?.[name];
    if(sheet){
      const [a,b]=sheet.cut.map(law=>sizeLawMm(law,sized.at,size));
      out.push({...row,description:`${sheet.thicknessMm} mm sheet, cut to ${cutMm(Math.max(a??0,b??0))} × ${cutMm(Math.min(a??0,b??0))} mm`});
      continue;
    }
    out.push(row);
  }
  return {rows:out,lengths};
}

function sizedSupply(name:string,measured:ReadonlyMap<string,number>,sized:BomSizedRules|null):SupplyQuantity{
  const mm=measured.get(name)||0;
  if(!(mm>0)) return {unavailable:''};
  const step=sized?.supplies?.[name]?.roundUpM||0.1;
  return {quantity:Math.round(Math.ceil(mm/1000/step-1e-9)*step*1000)/1000};
}

export function supplyRows(source:BomSource|null|undefined=bomSource(), cfg:Record<string,unknown>|null|undefined=CONFIGURATION_STATE.treeCfg,measured:ReadonlyMap<string,number>=new Map()):BomItem[]{
  const supplies=!source||Array.isArray(source)||!source.rules ? [] : source.rules.supplies;
  const sized=!source||Array.isArray(source)||!source.rules ? null : source.rules.sized||null;
  if(!Array.isArray(supplies)) return [];
  const config=cfg||{};
  return supplies.filter(supply=>supply&&supply.name&&supply.category&&Object.entries(supply.when||{}).every(
    ([axis,codes])=>Array.isArray(codes)&&codes.map(String).includes(String(config[axis]??''))
  )).map(supply=>{
    const compute=supply.quantityFrom==='sizedLength'?()=>sizedSupply(String(supply.name),measured,sized):supply.quantityFrom?SUPPLY_QUANTITIES[supply.quantityFrom]:undefined;
    const answer:SupplyQuantity=supply.quantity!==undefined?{quantity:supply.quantity}:compute?compute():{unavailable:''};
    const row:BomItem={category:String(supply.category),name:String(supply.name)};
    if('quantity' in answer&&answer.quantity>0){
      row.quantity=answer.quantity;
      if(supply.unit) row.unit=String(supply.unit);
      return row;
    }
    const reason='unavailable' in answer?answer.unavailable:'';
    const note=[reason,supply.note?String(supply.note):''].filter(Boolean).join(' ');
    row.note=note||SUPPLY_QUANTITY_UNAVAILABLE;
    return row;
  });
}

export interface BomMember {
  project:string;
  source:BomSource|null;
  manifest:ManifestDocument|null;
  occurrences:Iterable<string>;
  geometryMeta:GeometryMetadata;
  material:string;
  cfg:Record<string,unknown>|null;
}

export function ownerBomMember():BomMember{
  const excluded=bomExcludedMembers();
  const supplyAxis=partNamesDocument()?.supplyAxis;
  return {
    project:'',
    source:bomSource(),
    manifest:MODEL_STATE.MANIFEST,
    occurrences:[...(selectedOccurrenceIds(CONFIGURATION_STATE.treeCfg)||[])].filter(id=>!excluded.has(String(id).replace(/^occ\|/,''))),
    geometryMeta:AUTHORED_STATE.AUTHORED&&AUTHORED_STATE.AUTHORED.geometryMeta||{},
    material:supplyAxis?String(CONFIGURATION_STATE.treeCfg?.[supplyAxis]??''):'',
    cfg:CONFIGURATION_STATE.treeCfg
  };
}

export function memberBomRows(member:BomMember):BomItem[]{
  const configured=bomRowsForOccurrences(member.source,member.manifest,member.occurrences,member.geometryMeta,member.material);
  if(!member.project) ST._bomNativeIssue=configured.applied?null:{
    code:configured.reason,
    message:BOM_ISSUE_MESSAGES[configured.reason||'']||'The configured BOM could not be generated from imported project data.'
  };
  if(!configured.applied) return [];
  const occurrenceMap=bomOccurrences(member.source);
  const view:BomOccurrenceView={ids:member.occurrences,itemOf:id=>occurrenceMap?.[id]?.item};
  const activeSize=matrixDimensions(MATRIX_STATE.MAT).length?effectiveDimensionValues(MATRIX_STATE.MAT,CONFIGURATION_STATE.cfgSize,CONFIGURATION_STATE.treeCfg):CONFIGURATION_STATE.cfgSize;
  const sized=sizedBomRows(configured.rows,!member.source||Array.isArray(member.source)?null:member.source.rules?.sized,activeSize,view);
  const rows=[...sized.rows,...supplyRows(member.source,member.cfg,sized.lengths)];
  return member.project?rows.map(row=>({...row,project:member.project})):rows;
}

function buildParts():BuildPart[]|null{ return selectorBuildParts(String(PROJECT_STATE.projKey||''),CONFIGURATION_STATE.treeCfg||{}); }

function currentFrameBuild(){
  if(!frameGenerated()) return null;
  try{ return frameBuild(MATRIX_STATE.MAT,CONFIGURATION_STATE.treeCfg||{},CONFIGURATION_STATE.cfgSize,{ownGantry:carriesOwnGantry()}); }
  catch(_){ return null; }
}
const partOf=(parts:BuildPart[],include:string)=>parts.find(part=>part.fields.includes(include));

export function currentBomRows():BomItem[]{
  const parts=buildParts();
  if(!parts) return memberBomRows(ownerBomMember());
  const guide=parts.find(part=>part.guide);
  if(!guide) ST._bomNativeIssue=null;
  const own=guide?memberBomRows(ownerBomMember()).map(row=>({...row,section:guide.label})):[];
  const build=currentFrameBuild();
  const frame=build?frameBuildLines(build).flatMap(line=>{
    const part=partOf(parts,line.include);
    return part?[{name:line.name,quantity:line.quantity,category:'self-sourced',componentId:FRAME_KEY_PREFIX+(line.piece||line.name),section:part.label}]:[];
  }):[];
  const mods=includedContributors().flatMap(({part,contributor})=>memberBomRows({project:String(part.project),source:contributor.bom,manifest:contributor.slot.MANIFEST,
    occurrences:selectedContributorOccurrences(contributor),geometryMeta:{},material:'',cfg:contributor.config}).map(row=>({...row,section:part.label})));
  return [...own,...frame,...mods];
}

export interface GeneratedPackageFile { folder:string;name:string;text:string }
export function generatedPackageFiles():GeneratedPackageFile[]{
  const parts=buildParts(), build=parts?currentFrameBuild():null;
  if(!parts||!build) return [];
  return frameCutFiles(build).flatMap(file=>{
    const part=partOf(parts,file.include);
    return part?[{folder:part.label+'/DXFs',name:file.name,text:file.text}]:[];
  });
}

export function compositionBomRows(members:BomMember[]):BomItem[]{
  return members.flatMap(member=>memberBomRows(member));
}

export function compositionCategoryOrder(members:BomMember[]):string[]{
  const order:string[]=[];
  members.forEach(member=>bomCategoryOrder(member.source).forEach(category=>{ if(!order.includes(category)) order.push(category); }));
  return order.length?order:BOM_CAT_ORDER;
}

export function aggregateBom(rows:BomItem[]=currentBomRows(), order:string[]=bomCategoryOrder()){
  const categories=new Map<string,Map<string,BomItem>>();
  const add=(item:BomItem)=>{
    if(!item||!item.category||!item.name) return;
    let byName=categories.get(item.category);
    if(!byName){ byName=new Map(); categories.set(item.category,byName); }
    const key=(item.section?item.section+'|':'')+(item.project?item.project+'|':'')+String(item.componentId||item.geomId||item.name);
    const existing=byName.get(key);
    if(existing && (existing.quantity!=null||item.quantity!=null)) existing.quantity=(existing.quantity||0)+(item.quantity||0);
    else if(!existing) byName.set(key,{...item});
  };
  const walk=(items:BomItem[]=[])=>(items||[]).forEach(item=>{ add(item); if(Array.isArray(item.items)) walk(item.items); });
  walk(rows);
  const ordered:Array<[string,BomItem[]]>=[];
  const seen=new Set<string>();
  const push=(category:string)=>{
    const items=categories.get(category);
    if(!items) return;
    seen.add(category);
    ordered.push([category,[...items.values()].sort((a,b)=>String(a.name).localeCompare(String(b.name)))]);
  };
  order.forEach(push);
  [...categories.keys()].forEach(category=>{ if(!seen.has(category)) push(category); });
  return ordered;
}

function categoryBesideKits(item:BomItem,material:string):string{
  const resolved=bomCategoryFor(item,material);
  if(resolved&&resolved!=='kit') return resolved;
  const any=item.categories&&typeof item.categories==='object'?item.categories[ANY_BUILD]:undefined;
  if(any&&any!=='kit') return any;
  const source=bomSource();
  const fallback=!Array.isArray(source)&&source&&source.rules&&source.rules.categories&&source.rules.categories.default;
  return typeof fallback==='string'&&fallback?fallback:'self-sourced';
}

function matchesBomConfig(when:Record<string,string[]>|undefined,config:Record<string,unknown>):boolean{
  return Object.entries(when||{}).every(([axis,codes])=>Array.isArray(codes)&&codes.map(String).includes(String(config[axis]??'')));
}

const selectedDonors=new Map<string,string>();

export function bomDonorOptions(cfg:Record<string,unknown>|null|undefined=CONFIGURATION_STATE.treeCfg){
  return (partNamesDocument()?.donors||[]).filter(donor=>matchesBomConfig(donor.when,cfg||{}));
}

export function bomDonorId(){
  const group=partNamesDocument()?.donors?.[0]?.id;
  return group ? selectedDonors.get(group)||'' : '';
}

export function setBomDonor(id:string){
  const group=partNamesDocument()?.donors?.[0]?.id;
  if(group) selectedDonors.set(group,id);
}

export function bomWithKits(categories:Array<[string,BomItem[]]>,cfg:Record<string,unknown>|null|undefined=CONFIGURATION_STATE.treeCfg):Array<[string,BomItem[]]>{
  const table=partNamesDocument(), kits=table?.kits||[], config=cfg||{};
  const supply=table?.supplyAxis?String(config[table.supplyAxis]??''):'', platform=table?.platformAxis?String(config[table.platformAxis]??''):'';
  const applies=kits.filter(kit=>(!kit.material||kit.material===supply)&&matchesBomConfig(kit.when,config));
  const donor=bomDonorOptions(config).find(option=>option.id===bomDonorId());
  if(!applies.length&&!donor) return categories;
  const stock=new Map(donor?.parts.filter(part=>matchesBomConfig(part.when,config)).map(part=>[part.name,part.quantity]));
  const countable=(item:BomItem)=>!item.unit;
  const need=new Map<string,number>();
  categories.forEach(([,items])=>items.forEach(item=>{
    if(!countable(item)) return;
    const name=String(item.name||'');
    need.set(name,(need.get(name)||0)+(Number(item.quantity)||0));
  }));
  const contentsOf=(kit:typeof applies[number])=>(platform?kit.contents?.[platform]:undefined)||kit.contents?.['*']||{};
  const counted=applies.map(kit=>{
    const contents=contentsOf(kit);
    const driver=kit.countBy?new RegExp(kit.countBy):null;
    let count=1;
    Object.entries(contents).forEach(([name,perKit])=>{
      if(driver&&driver.test(name)&&need.get(name)) count=Math.max(count,Math.ceil((need.get(name)||0)/perKit));
    });
    return {kit,contents,count,members:[] as BomItem[]};
  });
  const drawOrder=[...counted.filter(entry=>entry.kit.when),...counted.filter(entry=>!entry.kit.when)];
  const rows:BomItem[]=[];
  categories.forEach(([category,items])=>items.forEach(item=>{
    if(item.kit) return;
    const name=String(item.name||'');
    let remaining=countable(item)?Number(item.quantity)||0:0;
    if(countable(item)) drawOrder.forEach(entry=>{
      const perKit=entry.contents[name];
      if(!perKit||remaining<=0) return;
      const held=entry.members.find(member=>member.name===name);
      const take=Math.min(remaining,perKit*entry.count-(held?Number(held.quantity)||0:0));
      if(take<=0) return;
      if(held) held.quantity=(Number(held.quantity)||0)+take;
      else entry.members.push({...item,category:'kit',quantity:take,perKit});
      remaining-=take;
    });
    if(!countable(item)||item.quantity==null){ rows.push({...item,category}); return; }
    const available=stock.get(name)||0;
    const reused=Math.min(remaining,available);
    if(reused>0&&donor&&!item.project&&category!==REUSED_CATEGORY){
      rows.push({...item,category:REUSED_CATEGORY,quantity:reused,donor:donor.label});
      stock.set(name,available-reused);
      remaining-=reused;
    }
    if(remaining>0) rows.push({...item,quantity:remaining,category:category==='kit'||bomCategoryFor(item,supply)==='kit'?categoryBesideKits(item,supply):category});
  }));
  const lines=counted.filter(entry=>entry.members.length).map(entry=>({
    category:'kit',name:(platform?entry.kit.name[platform]:undefined)||entry.kit.name['*']||entry.kit.id,quantity:entry.count,
    kit:{id:entry.kit.id,items:entry.members.sort((a,b)=>String(a.name).localeCompare(String(b.name)))}
  }));
  const order=categories.map(([category])=>category);
  bomCategoryOrder().forEach(category=>{ if(!order.includes(category)) order.push(category); });
  if(donor&&!order.includes(REUSED_CATEGORY)) order.push(REUSED_CATEGORY);
  const out=aggregateBom(rows,order);
  if(!lines.length) return out;
  const kitIndex=out.findIndex(([category])=>category==='kit');
  if(kitIndex>=0) out[kitIndex]=['kit',[...lines,...at(out,kitIndex)[1]]];
  else{
    const place=order.indexOf('kit');
    const before=out.findIndex(([category])=>order.indexOf(category)>place);
    out.splice(before<0?out.length:before,0,['kit',lines]);
  }
  return out;
}

export function inKitSubassembly(rel:readonly string[]|null|undefined,pattern:string|RegExp|null|undefined=partNamesDocument()?.kitSubassembly):boolean{
  if(!pattern) return false;
  const match=pattern instanceof RegExp?pattern:new RegExp(pattern);
  return (rel||[]).slice(0,-1).some(name=>match.test(String(name||'')));
}

let unitCategoryMemo:{key:string;source:unknown;manifest:unknown;table:unknown;map:Map<string,string>}|null=null;

export function bomUnitCategories(cfg:Record<string,unknown>|null|undefined=CONFIGURATION_STATE.treeCfg,installOrder:readonly string[]=[]):Map<string,string>{
  const member=ownerBomMember();
  const source=member.source, manifest=member.manifest, table=partNamesDocument();
  const key=bomDonorId()+'|'+JSON.stringify(cfg||{})+'|'+installOrder.join(',');
  if(unitCategoryMemo&&unitCategoryMemo.key===key&&unitCategoryMemo.source===source&&unitCategoryMemo.manifest===manifest&&unitCategoryMemo.table===table) return unitCategoryMemo.map;
  const map=new Map<string,string>();
  const occurrences=bomOccurrences(source);
  const plain=aggregateBom(memberBomRows(member));
  const split=bomWithKits(plain,cfg);
  if(occurrences&&split!==plain){
    const supplied=new Map<string,number>(), reused=new Map<string,number>(), remainder=new Map<string,string>();
    split.forEach(([category,items])=>items.forEach(item=>{
      if(item.kit) item.kit.items.forEach(part=>supplied.set(String(part.name),(supplied.get(String(part.name))||0)+(Number(part.quantity)||0)));
      else if(item.donor) reused.set(String(item.name),(reused.get(String(item.name))||0)+(Number(item.quantity)||0));
      else remainder.set(String(item.name),category);
    }));
    const templates=bomTemplates(bomSourceRows(source));
    const used=new Map<string,number>();
    const clean=(raw:unknown)=>String(raw||'').replace(/^occ\|/,'').trim();
    const inBuild=new Set([...(member.occurrences||[])].map(clean));
    const guideOrder=[...new Set([...installOrder.map(clean).filter(id=>inBuild.has(id)),...inBuild])];
    const relById=new Map(manifestParts(manifest).map(part=>[String(part.occId||''),part.rel||[]]));
    const kitSub=table?.kitSubassembly?new RegExp(table.kitSubassembly):null;
    const ordered=kitSub?[...guideOrder.filter(id=>inKitSubassembly(relById.get(id),kitSub)),...guideOrder.filter(id=>!inKitSubassembly(relById.get(id),kitSub))]:guideOrder;
    ordered.forEach(id=>{
      const ref=occurrences[id];
      if(!ref||typeof ref!=='object') return;
      const row=templates.get(bomIdentity({componentId:ref.item}));
      if(!row) return;
      const unit=String(ref.unit||id);
      if(map.has(unit)) return;
      const name=String(row.name||'');
      const nth=(used.get(name)||0)+1;
      used.set(name,nth);
      const fromKit=supplied.get(name)||0;
      const category=nth<=fromKit?'kit':nth<=fromKit+(reused.get(name)||0)?REUSED_CATEGORY:remainder.get(name)||String(bomCategoryFor(row,member.material)||'');
      map.set(unit,category);
    });
  }
  unitCategoryMemo={key,source,manifest,table,map};
  return map;
}

export interface BomSection { label:string;categories:Array<[string,BomItem[]]> }
export function bomSections(rows:BomItem[]=currentBomRows()):BomSection[]{
  const labels=[...new Set(rows.map(row=>row.section||''))];
  if(!labels.length) labels.push('');
  const guide=buildParts()?.find(part=>part.guide)?.label;
  return labels.map(label=>{
    const categories=aggregateBom(rows.filter(row=>(row.section||'')===label));
    return {label,categories:!label||label===guide?bomWithKits(categories):categories};
  });
}
export function configuredBom():Array<[string,BomItem[]]>{ return bomSections().flatMap(section=>section.categories); }

export function allFileParts(){
  const seen=new Set<string>(), files:Array<BomItem&{url:string;fileLabel:string}>=[];
  aggregateBom().flatMap(([category,items])=>items.map(item=>({category,...item}))).forEach(item=>{
    bomItemLinks(item).forEach(link=>{
      if(seen.has(link.url)) return;
      if(link.url!==item.url&&!isDownloadableFileUrl(link.url)) return;
      seen.add(link.url);
      files.push({...item,url:link.url,fileLabel:link.title});
    });
  });
  return files;
}

export function linkedBomIdentities():Set<string>{
  const out=new Set<string>();
  if(!bomData().length) return out;
  aggregateBom().forEach(([,items])=>items.forEach(item=>{
    if(!bomItemLinks(item).length) return;
    const identity=bomIdentity(item);
    if(identity) out.add(identity);
  }));
  return out;
}

export function itemDisplayName(_category:string, name:string){
  return tablePartName(name)||prettyBomName(name);
}

export function bomShopGroups<T extends BomItem>(items:T[]):Array<[string,T[]]>{
  const shopOf=(item:T):string=>item.kit||item.donor?'':String(partOrdering(String(item.name||''))?.shop||'');
  if(!items.some(item=>shopOf(item))) return [['',items]];
  const groups=new Map<string,T[]>([['',[]]]);
  partShops().forEach(shop=>groups.set(shop.id,[]));
  items.forEach(item=>{ groups.get(shopOf(item))?.push(item); });
  const shown=(item:T):string=>itemDisplayName('',String(item.name||''));
  return [...groups.entries()].filter(([,list])=>list.length>0)
    .map(([shop,list])=>[shop,[...list].sort((a,b)=>shown(a).localeCompare(shown(b),undefined,{numeric:true}))]);
}

export function bomCsv(){
  const quote=(value:unknown)=>{
    const raw=String(value==null?'':value);
    const text=typeof value==='string'&&(/^[\t\r ]*[=+\-@]|^[\t\r]/.test(raw))?'\''+raw:raw;
    return /[",\n\r]/.test(text)?'"'+text.replace(/"/g,'""')+'"':text;
  };
  const groups=configuredBom();
  const unquantified=(row:BomItem)=>row.quantity==null&&!!row.note;
  const everyRow=groups.flatMap(([,items])=>items.flatMap(item=>[item,...(item.kit?.items||[])]));
  const withNote=everyRow.some(unquantified);
  const withUnit=everyRow.some(row=>!!row.unit);
  const withOrdering=everyRow.some(row=>!!partOrdering(String(row.name||'')));
  const withOffer=everyRow.some(row=>!row.donor&&!!partOrdering(String(row.name||''))?.url);
  const withProject=everyRow.some(row=>!!row.section);
  const withDonor=everyRow.some(row=>!!row.donor);
  const header=[...(withProject?['Project']:[]),'Part Name','Quantity','Category','Kit','Per Kit','Source',...(withOrdering?['Where to buy',...(withOffer?['Seller','Offer link','Option']:[]),'Order','Specification']:[]),...(withUnit?['Unit']:[]),...(withNote?['Note']:[]),...(withDonor?['Donor']:[])];
  const lines=[header.map(quote).join(',')];
  const ordered=(row:BomItem)=>{
    const ordering=row.donor?null:partOrdering(String(row.name||''));
    return [ordering?.shop?shopDisplayName(ordering.shop):'',...(withOffer?[ordering?.seller||'',ordering?.url||'',ordering?.option||'']:[]),orderHint(ordering,row.quantity),ordering?.spec||''];
  };
  const line=(row:BomItem,category:string,kit:string)=>lines.push([...(withProject?[row.section||'']:[]),itemDisplayName(category,String(row.name||'')),row.quantity,categoryDisplayName(category),kit,
    row.perKit??'',bomItemLinks(row).map(link=>link.url).join(' | '),...(withOrdering?ordered(row):[]),...(withUnit?[row.unit??'']:[]),...(withNote?[unquantified(row)?row.note:'']:[]),...(withDonor?[row.donor??'']:[])].map(quote).join(','));
  groups.forEach(([category,items])=>bomShopGroups(items).forEach(([,list])=>list.forEach(item=>{
    line(item,category,'');
    (item.kit?.items||[]).forEach(member=>line(member,category,String(item.name||'')));
  })));
  return lines.join('\r\n');
}

export function packageFolder(row:BomItem|null|undefined):string{
  const folder=fileKindFolder(row);
  return row?.section ? row.section+'/'+folder : folder;
}
function fileKindFolder(row:BomItem|null|undefined):string{
  if(row&&row.fileFolder) return row.fileFolder;
  const category=String(row&&row.category||'');
  const type=category+' '+String(row&&row.url||'');
  if(/DXF/i.test(type)) return 'DXFs';
  if(/(STL|3MF)/i.test(type)) return 'STLs';
  if(/(STEP|STP|IGES|IGS|F3D|CAD)/i.test(type)){
    const made=category&&!/(STEP|STP|IGES|IGS|F3D|CAD)/i.test(category) ? categoryDisplayName(category).trim() : '';
    return made ? 'CAD/'+made.charAt(0).toUpperCase()+made.slice(1) : 'CAD';
  }
  return 'Docs';
}

export function configTxt(){
  let output=THEME.name+' build: '+(buildConfigLabel(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg||{})||currentBuildId()||'Unconfigured')+'\n\n';
  configChoiceRows(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg||{}).forEach(row=>{ output+=row.label+': '+row.value+'\n'; });
  return output;
}

export function validateManifestDocument(doc:unknown):string[]{
  if(!isRecord(doc)) return [problemAt('','project manifest must be an object of variant key -> variant')];
  const entries=Object.entries(doc);
  if(!entries.length) return [problemAt('','project manifest declares no variants, so the project has no geometry to show')];
  const problems:string[]=[];
  for(const [vkey,entry] of entries){
    const path=childPath('',vkey);
    const shape=requireRecord(entry,path);
    if(shape.length){ problems.push(...shape); continue; }
    const record=entry as Record<string,unknown>;
    if(record.variant!==undefined) problems.push(...requireString(record.variant,childPath(path,'variant')));
    if(record.doc!==undefined) problems.push(...requireString(record.doc,childPath(path,'doc')));
    if(record.objects!==undefined) problems.push(...requireStringMap(record.objects,childPath(path,'objects')));
    if(record.parts===undefined) continue;
    const partsPath=childPath(path,'parts');
    const partsShape=requireArray(record.parts,partsPath);
    if(partsShape.length){ problems.push(...partsShape); continue; }
    (record.parts as unknown[]).forEach((part,index)=>{ problems.push(...validateManifestPart(part,childPath(partsPath,index))); });
  }
  return problems;
}

function requireNumberTuple(value:unknown,path:string,length:number):string[]{
  const shape=requireArray(value,path);
  if(shape.length) return shape;
  const list=value as unknown[];
  if(list.length!==length) return [problemAt(path,'must have '+length+' numbers, not '+list.length)];
  const problems:string[]=[];
  list.forEach((entry,index)=>{ problems.push(...requireFiniteNumber(entry,childPath(path,index))); });
  return problems;
}

function validateManifestPart(part:unknown,path:string):string[]{
  const problems=requireRecord(part,path);
  if(problems.length) return problems;
  const record=part as Record<string,unknown>;
  for(const field of ['occId','comp','componentId','geomId','name','path','sourcePath','sec','fgroup'] as const){
    if(record[field]!==undefined) problems.push(...requireString(record[field],childPath(path,field)));
  }
  if(record.rel!==undefined) problems.push(...requireStringArray(record.rel,childPath(path,'rel')));
  if(record.ungrouped!==undefined) problems.push(...requireBoolean(record.ungrouped,childPath(path,'ungrouped')));
  if(record.cfg!==undefined) problems.push(...requireStringMap(record.cfg,childPath(path,'cfg')));
  if(record.m!==undefined) problems.push(...requireNumberTuple(record.m,childPath(path,'m'),16));
  if(record.c!==undefined) problems.push(...requireNumberTuple(record.c,childPath(path,'c'),3));
  if(record.meshFrame!==undefined){
    const framePath=childPath(path,'meshFrame');
    const frameShape=requireRecord(record.meshFrame,framePath);
    if(frameShape.length) problems.push(...frameShape);
    else{
      const frame=record.meshFrame as Record<string,unknown>;
      problems.push(...requireNumberTuple(frame.matrixMm,childPath(framePath,'matrixMm'),16));
      for(const field of ['geometryId','geometryHash','referenceHash'] as const){
        problems.push(...requireString(frame[field],childPath(framePath,field),{nonEmpty:true}));
      }
      if(record.m===undefined) problems.push(problemAt(framePath,'a mesh frame needs the occurrence matrix `m` of its own part'));
    }
  }
  return problems;
}

function validateBomRow(row:unknown,path:string,{schema2}:{schema2:boolean}):string[]{
  const problems=requireRecord(row,path);
  if(problems.length) return problems;
  const record=row as Record<string,unknown>;
  for(const field of ['name','category','componentId','geomId','description','note','url','fileLabel'] as const){
    if(record[field]!==undefined) problems.push(...requireString(record[field],childPath(path,field)));
  }
  if(record.quantity!==undefined) problems.push(...requireFiniteNumber(record.quantity,childPath(path,'quantity')));
  if(record.categories!==undefined) problems.push(...requireStringMap(record.categories,childPath(path,'categories')));
  if(record.mergedFrom!==undefined) problems.push(...requireStringArray(record.mergedFrom,childPath(path,'mergedFrom'),{nonEmpty:true}));
  if(record.selectors!==undefined) problems.push(...requireStringArray(record.selectors,childPath(path,'selectors')));
  if(record.kind!==undefined) problems.push(...requireEnum(record.kind,childPath(path,'kind'),BOM_ROW_KINDS));
  if(schema2&&!bomIdentity(record)) problems.push(problemAt(path,'has no componentId, geomId or name, so no occurrence can be counted under it'));
  if(record.external_links!==undefined){
    const linksPath=childPath(path,'external_links');
    const shape=requireArray(record.external_links,linksPath);
    if(shape.length) problems.push(...shape);
    else (record.external_links as unknown[]).forEach((link,index)=>{
      const linkPath=childPath(linksPath,index);
      const linkShape=requireRecord(link,linkPath);
      if(linkShape.length){ problems.push(...linkShape); return; }
      const entry=link as Record<string,unknown>;
      problems.push(...requireString(entry.url,childPath(linkPath,'url'),{nonEmpty:true}));
      for(const field of ['title','label'] as const){
        if(entry[field]!==undefined) problems.push(...requireString(entry[field],childPath(linkPath,field)));
      }
    });
  }
  if(record.items!==undefined){
    const itemsPath=childPath(path,'items');
    const shape=requireArray(record.items,itemsPath);
    if(shape.length) problems.push(...shape);
    else (record.items as unknown[]).forEach((item,index)=>{ problems.push(...validateBomRow(item,childPath(itemsPath,index),{schema2:false})); });
  }
  return problems;
}

function validateSizeLaw(law:unknown,path:string):string[]{
  const shape=requireRecord(law,path);
  if(shape.length) return shape;
  const record=law as Record<string,unknown>;
  const problems=requireFiniteNumber(record.mm,childPath(path,'mm'));
  if(record.per!==undefined){
    const perShape=requireRecord(record.per,childPath(path,'per'));
    if(perShape.length) problems.push(...perShape);
    else for(const [dim,value] of Object.entries(record.per as Record<string,unknown>)) problems.push(...requireFiniteNumber(value,childPath(childPath(path,'per'),dim)));
  }
  return problems;
}
function validateSizedRules(sized:unknown,path:string):string[]{
  const shape=requireRecord(sized,path);
  if(shape.length) return shape;
  const record=sized as Record<string,unknown>;
  const problems:string[]=[];
  const atShape=requireRecord(record.at,childPath(path,'at'));
  if(atShape.length) problems.push(...atShape);
  else for(const [dim,value] of Object.entries(record.at as Record<string,unknown>)) problems.push(...requireFiniteNumber(value,childPath(childPath(path,'at'),dim)));
  const each=(field:string,check:(entry:Record<string,unknown>,entryPath:string)=>string[])=>{
    if(record[field]===undefined) return;
    const fieldPath=childPath(path,field), fieldShape=requireRecord(record[field],fieldPath);
    if(fieldShape.length){ problems.push(...fieldShape); return; }
    for(const [name,entry] of Object.entries(record[field] as Record<string,unknown>)){
      const entryPath=childPath(fieldPath,name), entryShape=requireRecord(entry,entryPath);
      problems.push(...(entryShape.length?entryShape:check(entry as Record<string,unknown>,entryPath)));
    }
  };
  each('lengths',(entry,entryPath)=>[...validateSizeLaw(entry,entryPath),...requireString(entry.supply,childPath(entryPath,'supply'),{nonEmpty:true})]);
  each('sheets',(entry,entryPath)=>{
    const out=requireFiniteNumber(entry.thicknessMm,childPath(entryPath,'thicknessMm'));
    if(!Array.isArray(entry.cut)||entry.cut.length!==2) return [...out,problemAt(childPath(entryPath,'cut'),'must be two size laws')];
    return [...out,...entry.cut.flatMap((law,index)=>validateSizeLaw(law,childPath(childPath(entryPath,'cut'),index)))];
  });
  each('supplies',(entry,entryPath)=>{
    if(entry.roundUpM===undefined) return [];
    const roundPath=childPath(entryPath,'roundUpM');
    const p=requireFiniteNumber(entry.roundUpM,roundPath);
    return p.length||Number(entry.roundUpM)>0?p:[problemAt(roundPath,'must be above zero')];
  });
  if(record.prints!==undefined){
    const printsPath=childPath(path,'prints'), printsShape=requireRecord(record.prints,printsPath);
    if(printsShape.length) problems.push(...printsShape);
    else{
      const prints=record.prints as Record<string,unknown>;
      problems.push(...requireString(prints.root,childPath(printsPath,'root')));
      if(prints.files!==undefined) problems.push(...requireStringMap(prints.files,childPath(printsPath,'files'),{nonEmptyValues:true}));
      const typesPath=childPath(printsPath,'types'), typesShape=requireRecord(prints.types,typesPath);
      if(typesShape.length) problems.push(...typesShape);
      else for(const [typeId,entry] of Object.entries(prints.types as Record<string,unknown>)){
        const entryPath=childPath(typesPath,typeId), entryShape=requireRecord(entry,entryPath);
        if(entryShape.length){ problems.push(...entryShape); continue; }
        const kind=entry as Record<string,unknown>;
        problems.push(...requireString(kind.label,childPath(entryPath,'label'),{nonEmpty:true}));
        problems.push(...requireString(kind.folder,childPath(entryPath,'folder'),{nonEmpty:true}));
        const relPath=childPath(entryPath,'released'), relShape=requireArray(kind.released,relPath);
        if(relShape.length) problems.push(...relShape);
        else (kind.released as unknown[]).forEach((item,index)=>{
          const itemPath=childPath(relPath,index), itemShape=requireRecord(item,itemPath);
          if(itemShape.length){ problems.push(...itemShape); return; }
          const rec=item as Record<string,unknown>;
          problems.push(...requireFiniteNumber(rec.mm,childPath(itemPath,'mm')));
          problems.push(...requireString(rec.file,childPath(itemPath,'file'),{nonEmpty:true}));
        });
      }
      const occPath=childPath(printsPath,'occurrences'), occShape=requireRecord(prints.occurrences,occPath);
      if(occShape.length) problems.push(...occShape);
      else for(const [occId,entry] of Object.entries(prints.occurrences as Record<string,unknown>)){
        const entryPath=childPath(occPath,occId), entryShape=requireRecord(entry,entryPath);
        if(entryShape.length){ problems.push(...entryShape); continue; }
        const rec=entry as Record<string,unknown>;
        problems.push(...validateSizeLaw(rec,entryPath),...requireString(rec.type,childPath(entryPath,'type'),{nonEmpty:true}));
      }
    }
  }
  return problems;
}

function validateBomRules(rules:unknown,path:string):string[]{
  const problems=requireRecord(rules,path);
  if(problems.length) return problems;
  const record=rules as Record<string,unknown>;
  if(record.version!==undefined) problems.push(...requireFiniteNumber(record.version,childPath(path,'version')));
  if(record.ignoreComponents!==undefined) problems.push(...requireStringArray(record.ignoreComponents,childPath(path,'ignoreComponents'),{nonEmpty:true}));
  if(record.purchasedComponents!==undefined){
    const purchasedPath=childPath(path,'purchasedComponents');
    problems.push(...requireStringArray(record.purchasedComponents,purchasedPath,{nonEmpty:true}));
    if(Array.isArray(record.purchasedComponents)) record.purchasedComponents.forEach((name,index)=>{
      if(typeof name==='string'&&name.trim().startsWith('_')) problems.push(problemAt(childPath(purchasedPath,index),'purchased component names must not start with an underscore'));
    });
  }
  if(record.ignoreContainers!==undefined) problems.push(...requireStringArray(record.ignoreContainers,childPath(path,'ignoreContainers'),{nonEmpty:true}));
  if(record.aliases!==undefined) problems.push(...requireStringMap(record.aliases,childPath(path,'aliases'),{nonEmptyValues:true}));
  if(record.separateParts!==undefined){
    const separatePath=childPath(path,'separateParts');
    const shape=requireArray(record.separateParts,separatePath);
    if(shape.length) problems.push(...shape);
    else (record.separateParts as unknown[]).forEach((entry,index)=>{
      const entryPath=childPath(separatePath,index);
      const entryShape=requireRecord(entry,entryPath);
      if(entryShape.length){ problems.push(...entryShape); return; }
      for(const field of ['container','component','name'] as const) problems.push(...requireString((entry as Record<string,unknown>)[field],childPath(entryPath,field),{nonEmpty:true}));
    });
  }
  if(record.categories!==undefined){
    const catPath=childPath(path,'categories');
    const shape=requireRecord(record.categories,catPath);
    if(shape.length) problems.push(...shape);
    else{
      const categories=record.categories as Record<string,unknown>;
      if(categories.default!==undefined) problems.push(...requireString(categories.default,childPath(catPath,'default'),{nonEmpty:true}));
      if(categories.order!==undefined) problems.push(...requireStringArray(categories.order,childPath(catPath,'order'),{nonEmpty:true}));
      if(categories.rules!==undefined) problems.push(...requireArray(categories.rules,childPath(catPath,'rules')));
    }
  }
  if(record.sized!==undefined) problems.push(...validateSizedRules(record.sized,childPath(path,'sized')));
  if(record.supplies!==undefined){
    const suppliesPath=childPath(path,'supplies');
    const shape=requireArray(record.supplies,suppliesPath);
    if(shape.length) problems.push(...shape);
    else (record.supplies as unknown[]).forEach((supply,index)=>{
      const supplyPath=childPath(suppliesPath,index);
      const supplyShape=requireRecord(supply,supplyPath);
      if(supplyShape.length){ problems.push(...supplyShape); return; }
      const entry=supply as Record<string,unknown>;
      problems.push(...requireString(entry.name,childPath(supplyPath,'name'),{nonEmpty:true}));
      for(const field of ['category','unit','quantityFrom','note'] as const){
        if(entry[field]!==undefined) problems.push(...requireString(entry[field],childPath(supplyPath,field)));
      }
      if(entry.quantity!==undefined&&(!Number.isSafeInteger(entry.quantity)||Number(entry.quantity)<=0||entry.quantityFrom!==undefined)){
        problems.push(problemAt(childPath(supplyPath,'quantity'),'must be a positive integer without quantityFrom'));
      }
      if(entry.when!==undefined){
        const whenPath=childPath(supplyPath,'when');
        const whenShape=requireRecord(entry.when,whenPath);
        if(whenShape.length) problems.push(...whenShape);
        else for(const [axis,codes] of Object.entries(entry.when as Record<string,unknown>)){
          problems.push(...requireStringArray(codes,childPath(whenPath,axis),{nonEmpty:true}));
        }
      }
    });
  }
  return problems;
}

export function validateBomDocument(doc:unknown):string[]{
  if(Array.isArray(doc)){
    const problems:string[]=[];
    doc.forEach((row,index)=>{ problems.push(...validateBomRow(row,childPath('',index),{schema2:false})); });
    return problems;
  }
  if(!isRecord(doc)) return [problemAt('','BOM must be an object or an array of rows')];
  const problems:string[]=[];
  if(doc.schemaVersion!==undefined) problems.push(...requireFiniteNumber(doc.schemaVersion,'schemaVersion'));
  const dataShape=requireArray(doc.data,'data');
  problems.push(...dataShape);
  const identities=new Set<string>();
  if(!dataShape.length){
    (doc.data as unknown[]).forEach((row,index)=>{
      problems.push(...validateBomRow(row,childPath('data',index),{schema2:true}));
      if(isRecord(row)){ const id=bomIdentity(row); if(id) identities.add(id); }
    });
  }
  if(doc.occurrences!==undefined){
    const occPath='occurrences';
    const shape=requireRecord(doc.occurrences,occPath);
    if(shape.length) problems.push(...shape);
    else{
      let dangling=0;
      for(const [occId,ref] of Object.entries(doc.occurrences as Record<string,unknown>)){
        const refPath=childPath(occPath,occId);
        const refShape=requireRecord(ref,refPath);
        if(refShape.length){ problems.push(...refShape); continue; }
        const entry=ref as Record<string,unknown>;
        problems.push(...requireString(entry.item,childPath(refPath,'item'),{nonEmpty:true}));
        if(entry.unit!==undefined) problems.push(...requireString(entry.unit,childPath(refPath,'unit'),{nonEmpty:true}));
        if(identities.size&&typeof entry.item==='string'&&entry.item&&!identities.has(bomIdentity({componentId:entry.item}))){
          dangling++;
          if(dangling<=5) problems.push(problemAt(childPath(refPath,'item'),'names a row the BOM does not carry: '+JSON.stringify(entry.item)));
        }
      }
      if(dangling>5) problems.push(problemAt(occPath,(dangling-5)+' further occurrences name rows the BOM does not carry'));
    }
  }
  if(doc.rules!==undefined) problems.push(...validateBomRules(doc.rules,'rules'));
  return problems;
}

export const MANIFEST_DOCUMENT_LABEL='Project manifest';
export const BOM_DOCUMENT_LABEL='Bill of materials';
