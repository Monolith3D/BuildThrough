import { ST } from '../core/state.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { bomItemLinks, configuredBom } from '../core/bom.js';
import { categoryDisplayName } from '../core/part-names.js';
import { dialogFrameHTML, dialogShell } from '../core/chrome.js';
import { loadCatalogue } from '../core/catalogue-client.js';
import { bomDetail, bomDetailHtml, bomPreviewIndex, bomRowForItem, catalogueRecordFor } from './bom-details.js';
import { closeBomPreview, openBomPreview } from './bom-preview.js';
import type { BomItem } from '../core/bom.js';
import type { CatalogueSnapshot } from '../core/catalogue.js';
import type { BomRowFound } from './bom-details.js';

interface PartDialogRequest { item:string; category:string; name:string }

let catalogue:CatalogueSnapshot|null=null;

function ownerProjectId():string{
  return String(PROJECT_STATE.DS?.project||PROJECT_STATE.projKey||PROJECT_STATE.dsKey||'');
}

function quantityText(found:BomRowFound):string{
  const row=found.row;
  if(row.unit) return String(row.quantity??'')+' '+row.unit+' in this build';
  const total=found.total||Number(row.quantity)||0;
  const perKit=found.kitName&&row.perKit&&String(row.perKit)!==String(total) ? ' · '+row.perKit+' in the kit' : '';
  return total ? total+' in this build'+perKit : '';
}

function rowNote(row:BomItem):string{
  return [row.description,row.note].map(value=>String(value||'').trim()).filter(Boolean).join(' · ');
}

function previewUnits(row:BomItem):string[]{
  if(!ST.renderer||document.body.classList.contains('bootfailed')) return [];
  try{ return bomPreviewIndex().unitFor(row); }
  catch(error){ console.warn('[part dialog]', error); return []; }
}

export function catalogueToPaint(painted:CatalogueSnapshot|null, arrived:CatalogueSnapshot|null):CatalogueSnapshot|null{
  if(!arrived) return null;
  return painted&&JSON.stringify(painted)===JSON.stringify(arrived) ? null : arrived;
}

export function openPartDialog(request:PartDialogRequest):boolean{
  let found:BomRowFound|null=null;
  try{ found=bomRowForItem(configuredBom(), request.item, request.category); }
  catch(error){ console.warn('[part dialog]', error); found=null; }
  if(!found) return false;
  const row=found.row, name=request.name||String(row.name||'');
  const units=previewUnits(row);
  const links=bomItemLinks(row).map(source=>({label:source.title||'Source', url:source.url, meta:''}));
  const origin=categoryDisplayName(found.category);
  const sh=dialogShell(dialogFrameHTML({title:name, subtitle:quantityText(found), bodyHTML:'<div class="bomdrawer-in partdlg-in"></div>'}), 'partdlg');
  const host=sh.q('.partdlg-in');
  let open=true;
  const shown=():boolean=>open&&sh.back.isConnected;
  sh.onClose(()=>{ open=false; closeBomPreview(); });
  const paint=(snapshot:CatalogueSnapshot|null, first:boolean):void=>{
    if(!host) return;
    const detail=bomDetail(catalogueRecordFor(snapshot, ownerProjectId(), row), name);
    const html=bomDetailHtml({name, detail, preview:units.length>0, inKit:!!found.kitName, origin, kitName:found.kitName, links, rowNote:rowNote(row)});
    if(first){ host.innerHTML=html; return; }
    const template=document.createElement('div');
    template.innerHTML=html;
    const id=host.querySelector('.bomdrawer-id'), nextId=template.querySelector('.bomdrawer-id');
    const keep=id?.querySelector('.bomdrawer-preview');
    nextId?.querySelector('.bomdrawer-preview')?.replaceWith(...(keep?[keep]:[]));
    host.replaceChildren(...template.childNodes);
  };
  paint(catalogue, true);
  sh.show();
  const canvas=host?.querySelector('canvas.bomdrawer-canvas');
  if(canvas instanceof HTMLCanvasElement&&!openBomPreview(canvas, units, shown)){
    const box=canvas.parentElement;
    if(box) box.hidden=true;
  }
  let painted=catalogue;
  void loadCatalogue().then(snapshot=>{
    if(snapshot) catalogue=snapshot;
    const next=catalogueToPaint(painted, snapshot);
    if(!next||!shown()) return;
    painted=next;
    paint(next, false);
  }).catch(()=>{ });
  return true;
}
