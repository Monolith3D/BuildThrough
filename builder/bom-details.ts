import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { MODEL_STATE } from '../core/state-model.js';
import { bomIdentity, bomItemForOccurrence, ownerBomMember } from '../core/bom.js';
import { manifestParts } from '../core/manifest.js';
import { FRAME_KEY_PREFIX } from '../core/frame-build.js';
import { catalogueDetail } from '../core/catalogue.js';
import { EXTERNAL_MARK_HTML, escHTML } from '../core/primitives.js';
import { occurrenceRegistryKey } from '../core/util.js';
import { inBuild } from '../core/sequence.js';
import type { BomItem } from '../core/bom.js';
import type { CatalogueRecord, CatalogueSnapshot } from '../core/catalogue.js';
import type { BuilderRegistryEntry } from '../core/state.js';

interface BomDetailLink { label:string; url:string; meta:string }

export interface BomDetail {
  kind:'part'|'product';
  title:string;
  specification:string;
  description:string;
  notes:string[];
  offers:BomDetailLink[];
  github:BomDetailLink[];
}

const clean=(value:unknown):string=>typeof value==='string'?value.trim():'';
const comparable=(value:string):string=>value.toLowerCase().replace(/\s+/g,' ').trim();

export function safeHttpUrl(value:unknown):string{
  const text=clean(value);
  if(!text) return '';
  try{
    const url=new URL(text);
    if((url.protocol!=='http:'&&url.protocol!=='https:')||url.username||url.password) return '';
    return url.href;
  }catch{ return ''; }
}

export function catalogueRecordFor(snapshot:CatalogueSnapshot|null, ownerProject:string, row:BomItem):CatalogueRecord|null{
  if(!snapshot) return null;
  const projectId=String(row.project||ownerProject||'');
  if(!projectId) return null;
  if(row.kit) return catalogueDetail(snapshot, projectId, {kit:{id:row.kit.id}});
  const own=row.componentId?catalogueDetail(snapshot, projectId, {componentId:row.componentId}):null;
  if(own) return own;
  const folded=new Map<string,CatalogueRecord>();
  for(const id of row.mergedFrom||[]){
    const record=id?catalogueDetail(snapshot, projectId, {componentId:id}):null;
    if(record) folded.set(record.id, record);
  }
  return folded.size===1?[...folded.values()][0]??null:null;
}

function detailLinks<T extends {label:string;url:string}>(list:readonly T[]|undefined, meta:(link:T)=>string):BomDetailLink[]{
  const seen=new Set<string>(), out:BomDetailLink[]=[];
  for(const link of list||[]){
    const url=safeHttpUrl(link.url), label=clean(link.label);
    const facts=meta(link), key=JSON.stringify([url,label,facts]);
    if(!url||!label||seen.has(key)) continue;
    seen.add(key);
    out.push({label,url,meta:facts});
  }
  return out;
}

export function bomDetail(record:CatalogueRecord|null, rowName:string):BomDetail|null{
  if(!record) return null;
  const name=clean(record.name);
  const detail:BomDetail={
    kind:record.kind==='product'?'product':'part',
    title:name&&comparable(name)!==comparable(rowName)?name:'',
    specification:clean(record.specification),
    description:clean(record.description),
    notes:(record.notes||[]).map(clean).filter(Boolean),
    offers:detailLinks(record.offers, offer=>[clean(offer.region), clean(offer.variant), clean(offer.packSize)].filter(Boolean).join(' · ')),
    github:detailLinks(record.githubSources, ()=>''),
  };
  const says=detail.title||detail.specification||detail.description||detail.notes.length
    ||detail.offers.length||detail.github.length;
  return says?detail:null;
}

export interface BomPreviewIndex { unitFor(row:BomItem):string[] }

export function bomPreviewIndex(registry:ReadonlyMap<string,BuilderRegistryEntry>=MODEL_STATE.registry):BomPreviewIndex{
  const byItem=new Map<string,Map<string,string[]>>();
  const add=(item:string, unit:string, id:string):void=>{
    let units=byItem.get(item);
    if(!units){ units=new Map(); byItem.set(item,units); }
    const bodies=units.get(unit);
    if(bodies) bodies.push(id); else units.set(unit,[id]);
  };
  const source=BUILDER_DOCS_STATE._deliv?BUILDER_DOCS_STATE._deliv.bom:null;
  const mapped=!!source&&!Array.isArray(source)&&!!source.occurrences&&typeof source.occurrences==='object';
  const parts=mapped?null:new Map(manifestParts(MODEL_STATE.MANIFEST).map(part=>[String(part.occId||'').trim(),part] as const));
  let selected:Iterable<string>=[];
  try{ selected=ownerBomMember().occurrences; }catch{ selected=[]; }
  for(const raw of selected){
    const id=String(raw||'').replace(/^occ\|/,'').trim();
    if(!id) continue;
    if(mapped){
      const hit=bomItemForOccurrence(id);
      if(hit) add(hit.item,hit.unit,id);
      continue;
    }
    const part=parts?parts.get(id):undefined;
    const item=part?bomIdentity(part):'';
    if(item) add(item,id,id);
  }
  const drawn=(id:string):boolean=>{
    const entry=registry.get(occurrenceRegistryKey(id));
    return !!entry&&!entry.narrationOnly&&Array.isArray(entry.meshes)&&entry.meshes.length>0;
  };
  const supply=BUILDER_DOCS_STATE._deliv?BUILDER_DOCS_STATE._deliv.bom:null;
  const rules=supply&&!Array.isArray(supply)&&supply.rules&&Array.isArray(supply.rules.supplies)?supply.rules.supplies:[];
  const beltRows=new Set(rules.filter(rule=>rule&&rule.quantityFrom==='beltLength'&&rule.name).map(rule=>String(rule.name)));
  let beltKey:string|null|undefined;
  const beltPreviewKey=():string|null=>{
    if(beltKey!==undefined) return beltKey;
    beltKey=null;
    for(const [key,entry] of registry){
      if(entry.narrationOnly||!entry.smartObject||!inBuild(key)) continue;
      if([...entry.smartObject.instances.values()].some(instance=>typeof instance.previewObject==='function')){ beltKey=key; break; }
    }
    return beltKey;
  };
  return {
    unitFor(row){
      if(row.kit||row.project) return [];
      if(beltRows.has(String(row.name||''))){ const key=beltPreviewKey(); return key?[key]:[]; }
      const id=String(row.componentId||'');
      if(id.startsWith(FRAME_KEY_PREFIX)){
        const piece=id.slice(FRAME_KEY_PREFIX.length);
        for(const [key,entry] of registry) if(key.startsWith(FRAME_KEY_PREFIX)&&entry.name===piece&&!entry.narrationOnly&&entry.meshes.length) return [key];
        return [];
      }
      const keys=new Set([bomIdentity(row),...(row.mergedFrom||[]).map(id=>bomIdentity({componentId:id}))].filter(Boolean));
      for(const key of keys){
        const units=byItem.get(key);
        if(!units) continue;
        for(const bodies of units.values()){
          if(bodies.length&&bodies.every(drawn)) return bodies;
        }
      }
      return [];
    }
  };
}

export function bomRowKey(category:string, row:BomItem, kitId=''):string{
  return JSON.stringify([kitId, category, row.project||'', row.kit?'kit:'+row.kit.id:(bomIdentity(row)||String(row.name||''))]);
}

function linkItemHtml(link:BomDetailLink):string{
  return '<li><a href="'+escHTML(link.url)+'" target="_blank" rel="noopener">'+escHTML(link.label)+EXTERNAL_MARK_HTML+'</a>'
    +(link.meta?'<span class="bomdrawer-meta">'+escHTML(link.meta)+'</span>':'')+'</li>';
}

function linkSectionHtml(title:string, links:readonly BomDetailLink[]):string{
  if(!links.length) return '';
  return '<section class="bomdrawer-sec"><h4 class="t-section--sm">'+escHTML(title)+'</h4>'
    +'<ul class="bomdrawer-links">'+links.map(linkItemHtml).join('')+'</ul>'
    +'</section>';
}

function detailTextHtml(detail:BomDetail|null, lead=''):string{
  const text=lead+(!detail?'':(detail.title?'<div class="bomdrawer-name">'+escHTML(detail.title)+'</div>':'')
    +(detail.specification?'<div class="bomdrawer-spec">'+escHTML(detail.specification)+'</div>':'')
    +(detail.description?'<p class="bomdrawer-desc delivnote">'+escHTML(detail.description)+'</p>':'')
    +(detail.notes.length?'<ul class="bomdrawer-notes">'+detail.notes.map(note=>'<li class="delivnote">'+escHTML(note)+'</li>').join('')+'</ul>':''));
  return text?'<div class="bomdrawer-text">'+text+'</div>':'';
}

function detailLinksHtml(detail:BomDetail, buyTitle:string):string{
  return linkSectionHtml(buyTitle, detail.offers)
    +linkSectionHtml('GitHub source', detail.github);
}

interface BomDetailOptions {
  name:string;
  detail:BomDetail|null;
  preview:boolean;
  inKit:boolean;
  origin?:string;
  kitName?:string;
  links?:readonly BomDetailLink[];
  rowNote?:string;
}

interface BomDrawerOptions extends BomDetailOptions {
  id:string;
  labelId:string;
}

function rowOriginHtml(o:BomDetailOptions):string{
  const from=o.kitName ? 'Part of the '+o.kitName : o.origin||'';
  return from?'<section class="bomdrawer-sec"><h4 class="t-section--sm">Source</h4><p class="bomdrawer-origin delivnote">'+escHTML(from)+'</p></section>':'';
}

export function bomDetailHtml(o:BomDetailOptions):string{
  const detail=o.detail;
  const note=o.rowNote?'<p class="bomdrawer-desc delivnote">'+escHTML(o.rowNote)+'</p>':'';
  const text=detailTextHtml(detail, note);
  const identify=(o.preview?'<div class="bomdrawer-preview"><canvas class="bomdrawer-canvas" role="img" aria-label="'+escHTML('3D view of '+o.name)+'"></canvas></div>':'')+text;
  const sources=((detail?detailLinksHtml(detail, o.inKit?'Sold separately':'Buy this part'):'')||rowOriginHtml(o))+linkSectionHtml('Files', o.links||[]);
  return (identify?'<div class="bomdrawer-id">'+identify+'</div>':'')
    +(sources?'<div class="bomdrawer-src">'+sources+'</div>':'');
}

export function bomDrawerHtml(o:BomDrawerOptions):string{
  return '<tr class="bomdrawer" id="'+escHTML(o.id)+'"><td colspan="3"><div class="bomdrawer-in" role="region" aria-labelledby="'+escHTML(o.labelId)+'">'
    +bomDetailHtml(o)
    +'</div></td></tr>';
}

export interface BomRowFound { row:BomItem; category:string; kitName:string; total:number }

export function bomRowForItem(categories:ReadonlyArray<readonly [string, readonly BomItem[]]>, item:string, category=''):BomRowFound|null{
  const found:BomRowFound[]=[];
  for(const [cat,rows] of categories){
    for(const row of rows){
      if(row.kit){
        for(const member of row.kit.items){
          if(bomIdentity(member)===item) found.push({row:member, category:'kit', kitName:String(row.name||''), total:0});
        }
      } else if(bomIdentity(row)===item) found.push({row, category:cat, kitName:'', total:0});
    }
  }
  const hit=found.find(entry=>category&&entry.category===category)||found[0];
  if(!hit) return null;
  return {...hit, total:found.reduce((sum,entry)=>sum+(Number(entry.row.quantity)||0),0)};
}

export function bomKitProductHtml(detail:BomDetail):string{
  const text=detailTextHtml(detail), sources=detailLinksHtml(detail,'Buy this kit');
  if(!text&&!sources) return '';
  return '<div class="bomkit-product"><div class="bomdrawer-in">'
    +(text?'<div class="bomdrawer-id">'+text+'</div>':'')
    +(sources?'<div class="bomdrawer-src">'+sources+'</div>':'')
    +'</div></div>';
}

export function stripBomDetails(root:ParentNode):void{
  root.querySelectorAll('.bomdrawer, .bomkit-product, .bom3d, .bomlink').forEach(el=>{ el.remove(); });
  root.querySelectorAll('button.bomtoggle').forEach(toggle=>{ toggle.replaceWith(...Array.from(toggle.childNodes)); });
  root.querySelectorAll('tr.is-open').forEach(row=>{ row.classList.remove('is-open'); });
}
