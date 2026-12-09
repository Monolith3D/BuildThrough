export interface IslandHeadSlot { id?:string; text?:string }

function islandHeadSlotHTML(cls:string, slot:IslandHeadSlot|undefined):string{
  if(!slot) return '';
  return `<div class="${cls}"${slot.id?` id="${slot.id}"`:''}>${slot.text||''}</div>`;
}

export function islandHeadHTML(o:{id?:string; figure?:IslandHeadSlot; kicker?:IslandHeadSlot; counter?:IslandHeadSlot; title:IslandHeadSlot; lead?:IslandHeadSlot}):string{
  return `<div class="cfgttl island-head"${o.id?` id="${o.id}"`:''}>`
    + islandHeadSlotHTML('pvStageNo csl', o.figure)
    + islandHeadSlotHTML('pvStage csl', o.kicker)
    + islandHeadSlotHTML('pvStep', o.counter)
    + islandHeadSlotHTML('pvTitle', o.title)
    + islandHeadSlotHTML('lead', o.lead)
    + '</div>';
}

export const ASSEMBLE_HEAD_HTML=islandHeadHTML({id:'pvHead', figure:{id:'pvStageNo'}, kicker:{id:'pvStage'}, counter:{id:'pvStep'}, title:{id:'pvTitle'}});

export const CONFIGURE_HEAD_HTML=islandHeadHTML({ title:{} });
