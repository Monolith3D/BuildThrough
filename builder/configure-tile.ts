import { escHTML, tileEl, wireActionTile } from '../core/primitives.js';

export const CONFIGURE_START_NOTE='Pick the options that fit your printer';

export function configureTile({title,meta='',facts='',action,onOpen}:{
  title:string;meta?:string;facts?:string;action:string;onOpen:()=>void;
}):HTMLElement {
  const tile=tileEl({cls:'cfgtile',coverCls:'cfgcover',
    coverInner:'<span class="opt"></span><span class="opt sel"></span><span class="opt"></span><span class="opt"></span><span class="res"><i class="r1"></i><i class="r2"></i><i class="r3"></i><i class="r4"></i></span>',
    name:escHTML(title),meta:escHTML(meta),facts:facts?escHTML(facts):null,pv:action});
  wireActionTile(tile,onOpen);
  return tile;
}
