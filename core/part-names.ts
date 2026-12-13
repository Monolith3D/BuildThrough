import { isRecord } from './doc-check.js';
import { bundleLacksData, fetchData } from './data-transport.js';

interface PartKitDocument {
  id:string;
  name:Record<string,string>;
  material?:string;
  when?:Record<string,string[]>;
  contents?:Record<string,Record<string,number>>;
  countBy?:string;
}
interface PartOrdering {
  spec?:string;
  shop?:string;
  pack?:number;
  hint?:string;
  file?:string;
  fileLabel?:string;
  seller?:string;
  url?:string;
  option?:string;
}
interface PartShop { id:string; name:string }
interface PartDonor {
  id:string;
  label:string;
  when?:Record<string,string[]>;
  parts:Array<{name:string;quantity:number;when?:Record<string,string[]>}>;
}

export interface PartNamesDocument {
  version:number;
  names:Record<string,string>;
  callouts?:Record<string,string>;
  kitSubassembly?:string;
  supplyAxis?:string;
  platformAxis?:string;
  kits?:PartKitDocument[];
  donors?:PartDonor[];
  categories?:Record<string,string>;
  groups?:Record<string,string>;
  ordering?:Record<string,PartOrdering>;
  shops?:PartShop[];
}

let table:PartNamesDocument|null=null;

export function partNameKey(comp:string):string{
  return String(comp||'').replace(/:\d+$/,'').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/,'').replace(/\s+\(\d+\)$/,'').trim();
}

function validKitContents(contents:unknown):boolean{
  if(!contents||typeof contents!=='object'||Array.isArray(contents)) return false;
  return Object.values(contents).every((parts:unknown)=>!!parts&&typeof parts==='object'&&!Array.isArray(parts)
    &&Object.values(parts).every(count=>Number.isInteger(count)&&(count as number)>0));
}

const filledText=(value:unknown):boolean=>typeof value==='string'&&!!value.trim();

function validShops(shops:unknown):shops is PartShop[]{
  if(!Array.isArray(shops)) return false;
  const ids=new Set<string>();
  return shops.every(shop=>{
    if(!shop||typeof shop!=='object'||!filledText((shop as PartShop).id)||!filledText((shop as PartShop).name)) return false;
    if(ids.has((shop as PartShop).id)) return false;
    ids.add((shop as PartShop).id);
    return true;
  });
}

function validOfferUrl(url:unknown):boolean{
  if(typeof url!=='string'||!filledText(url)||/\s/.test(url)) return false;
  try{
    const parsed=new URL(url);
    return parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&parsed.hostname.includes('.');
  }catch(_){ return false; }
}

function validOrdering(ordering:unknown,shops:PartShop[]|undefined):boolean{
  if(!ordering||typeof ordering!=='object'||Array.isArray(ordering)) return false;
  const known=new Set((shops||[]).map(shop=>shop.id));
  return Object.values(ordering).every((entry:unknown)=>{
    if(!entry||typeof entry!=='object'||Array.isArray(entry)) return false;
    const value=entry as PartOrdering;
    if(value.spec!==undefined&&!filledText(value.spec)) return false;
    if(value.hint!==undefined&&!filledText(value.hint)) return false;
    if(value.shop!==undefined&&(!filledText(value.shop)||!known.has(value.shop))) return false;
    if(value.pack!==undefined&&!(Number.isInteger(value.pack)&&value.pack>1)) return false;
    if(value.file!==undefined&&!filledText(value.file)) return false;
    if(value.fileLabel!==undefined&&(!filledText(value.fileLabel)||value.file===undefined)) return false;
    if(value.url!==undefined&&!(validOfferUrl(value.url)&&filledText(value.seller))) return false;
    if(value.seller!==undefined&&value.url===undefined) return false;
    if(value.option!==undefined&&(!filledText(value.option)||value.url===undefined)) return false;
    return true;
  });
}

function validDonors(donors:unknown):donors is PartDonor[]{
  if(!Array.isArray(donors)) return false;
  const validWhen=(when:unknown)=>when===undefined||isRecord(when)
    &&Object.values(when).every(codes=>Array.isArray(codes)&&codes.length>0&&codes.every(filledText));
  const ids=new Set<unknown>();
  return donors.every((donor:unknown)=>{
    if(!isRecord(donor)||!filledText(donor.id)||ids.has(donor.id)||!filledText(donor.label)||!validWhen(donor.when)) return false;
    ids.add(donor.id);
    const names=new Set<unknown>();
    return Array.isArray(donor.parts)&&donor.parts.every((part:unknown)=>{
      if(!isRecord(part)||!filledText(part.name)||names.has(part.name)||typeof part.quantity!=='number'||
        !Number.isSafeInteger(part.quantity)||part.quantity<=0||!validWhen(part.when)) return false;
      names.add(part.name);
      return true;
    });
  });
}

function validPattern(pattern:unknown):boolean{
  if(typeof pattern!=='string'||!pattern) return false;
  try{ new RegExp(pattern); return true; }catch(_){ return false; }
}

export function validPartNamesDocument(doc:unknown):doc is PartNamesDocument{
  if(!doc||typeof doc!=='object'||Array.isArray(doc)) return false;
  const value=doc as Partial<PartNamesDocument>;
  if(typeof value.version!=='number'||!value.names||typeof value.names!=='object') return false;
  if(!Object.values(value.names).every(name=>typeof name==='string'&&name.trim())) return false;
  if(value.callouts!==undefined&&(!isRecord(value.callouts)||!Object.values(value.callouts).every(filledText))) return false;
  if(value.kitSubassembly!==undefined&&!validPattern(value.kitSubassembly)) return false;
  if(value.supplyAxis!==undefined&&!filledText(value.supplyAxis)) return false;
  if(value.platformAxis!==undefined&&!filledText(value.platformAxis)) return false;
  if(value.categories!==undefined&&(typeof value.categories!=='object'||!Object.values(value.categories).every(name=>typeof name==='string'&&name.trim()))) return false;
  if(value.groups!==undefined&&(typeof value.groups!=='object'||!Object.values(value.groups).every(name=>typeof name==='string'&&name.trim()))) return false;
  if(value.kits!==undefined&&(!Array.isArray(value.kits)||!value.kits.every(kit=>kit&&typeof kit.id==='string'&&kit.name&&typeof kit.name==='object'&&(kit.material===undefined||typeof kit.material==='string')
    &&(kit.contents===undefined||validKitContents(kit.contents))&&(kit.countBy===undefined||validPattern(kit.countBy))))) return false;
  if(value.donors!==undefined&&!validDonors(value.donors)) return false;
  if(value.shops!==undefined&&!validShops(value.shops)) return false;
  if(value.ordering!==undefined&&!validOrdering(value.ordering,value.shops)) return false;
  return true;
}

export function setPartNames(doc:unknown):void{ table=validPartNamesDocument(doc)?doc:null; }
export function partNamesDocument():PartNamesDocument|null{ return table; }

export function tablePartName(comp:string):string|null{
  if(!table) return null;
  return table.names[partNameKey(comp)]||null;
}

export function calloutPartName(comp:string):string|null{
  if(!table?.callouts) return null;
  const key=String(comp||'').trim();
  return table.callouts[key]||table.callouts[partNameKey(key)]||null;
}

export function partOrdering(comp:string):PartOrdering|null{
  const key=partNameKey(comp);
  return table?.ordering&&Object.hasOwn(table.ordering,key)?table.ordering[key]||null:null;
}

export function partShops():PartShop[]{ return table?.shops||[]; }

export function shopDisplayName(id:string):string{
  return partShops().find(shop=>shop.id===id)?.name||String(id||'');
}

export function orderHint(ordering:PartOrdering|null|undefined,quantity:number|null|undefined):string{
  if(!ordering) return '';
  const count=Number(quantity);
  let pack='';
  if(ordering.pack&&Number.isFinite(count)&&count>0){
    const packs=Math.ceil(count/ordering.pack);
    pack='Order '+packs+' pack'+(packs===1?'':'s')+' of '+ordering.pack;
  }
  return [pack,ordering.hint||''].filter(Boolean).join('. ');
}

export function categoryDisplayName(category:string):string{
  return table?.categories?.[String(category||'')]||String(category||'');
}

export async function loadPartNames(base:string,present=true):Promise<void>{
  table=null;
  const root=String(base||'').replace(/\/?$/,'/'), path=root+'part_names.json';
  if(!base||!present||bundleLacksData(path)) return;
  try{
    const response=await fetchData(path);
    if(response.ok) setPartNames(await response.json());
  }catch(_){ }
}
