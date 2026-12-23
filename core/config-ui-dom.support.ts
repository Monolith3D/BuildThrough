// A DOM just large enough to render core/config-ui.ts headlessly: elements with
// classes, a dataset, inline style, children, the few compound selectors the
// panel queries, the HTML*Element constructors it narrows on, and a
// requestAnimationFrame queue the test flushes by hand so the baseline frame
// (positionThumbs shows the previous state, then animates to the new one) can
// be observed and then settled. Nothing here is used at runtime.
import { at, must } from './checked.js';

class FakeStyle { [key:string]:unknown; setProperty(name:string, value:unknown){ this[name]=value; } }

const dataName=(attr:string)=>attr.replace(/^data-/,'').replace(/-([a-z])/g,(_:string,c:string)=>c.toUpperCase());

type FakeListener=(event: {type:string; preventDefault():void; [key:string]:unknown})=>void;
class FakeElement {
  id?: string;
  tagName: string; children: FakeElement[]; parentNode: FakeElement|null;
  _classes: Set<string>; dataset: Record<string,string>; style: FakeStyle;
  _attrs: Record<string,string>; _listeners: Record<string,FakeListener[]>; _text: string; _html: string;
  onclick: ((event?:unknown)=>unknown)|null; tabIndex: number; type: string;
  value: string; disabled: boolean;
  scrollTop: number; inPage=false;
  constructor(tag:string){
    this.tagName=String(tag).toUpperCase();
    this.children=[]; this.parentNode=null;
    this._classes=new Set(); this.dataset={}; this.style=new FakeStyle();
    this._attrs={}; this._listeners={}; this._text=''; this._html='';
    this.onclick=null; this.tabIndex=0; this.type='';
    // A stepper's box and its two buttons: the value the reader sees and
    // whether an end of the declared range has been reached.
    this.value=''; this.disabled=false;
    // How far this scroller is scrolled: holdScroll walks the parent chain for
    // exactly this, and turning a tab page writes it.
    this.scrollTop=0;
  }
  get parentElement(){ return this.parentNode; }
  get isConnected():boolean{ return this.parentNode?this.parentNode.isConnected:this.inPage; }
  /** Runs the listeners one event type carries, the way the browser would. */
  dispatch(type:string, event:Record<string,unknown>={}){ (this._listeners[type]||[]).slice().forEach(fn=>fn({type, preventDefault(){}, ...event})); }
  get className(){ return [...this._classes].join(' '); }
  set className(value:string){ this._classes=new Set(String(value).split(/\s+/).filter(Boolean)); }
  get classList(){
    const set=this._classes;
    return {
      add:(...names:string[])=>names.forEach(name=>set.add(name)),
      remove:(...names:string[])=>names.forEach(name=>set.delete(name)),
      contains:(name:string)=>set.has(name),
      toggle:(name:string,force?:boolean)=>{ const on=force===undefined?!set.has(name):!!force; if(on) set.add(name); else set.delete(name); return on; }
    };
  }
  get innerHTML(){ return this._html; }
  set innerHTML(value:string){ this._html=String(value); this.children.forEach(child=>{ child.parentNode=null; }); this.children=[]; }
  get textContent(){ return this._text; }
  set textContent(value:string){ this.children.forEach(child=>{ child.parentNode=null; }); this.children=[]; this._text=String(value); }
  appendChild(child:FakeElement){ if(child.parentNode) child.parentNode.removeChild(child); child.parentNode=this; this.children.push(child); return child; }
  removeChild(child:FakeElement){ const index=this.children.indexOf(child); if(index>=0) this.children.splice(index,1); child.parentNode=null; return child; }
  remove(){ if(this.parentNode) this.parentNode.removeChild(this); }
  contains(node:FakeElement|null){ for(let cursor=node; cursor; cursor=cursor.parentNode) if(cursor===this) return true; return false; }
  setAttribute(name:string,value:unknown){ this._attrs[name]=String(value); }
  getAttribute(name:string){ return name in this._attrs?this._attrs[name]:null; }
  removeAttribute(name:string){ delete this._attrs[name]; }
  focus(){ if(globalThis.document) (globalThis.document as unknown as {activeElement:unknown}).activeElement=this; }
  addEventListener(type:string,fn:FakeListener){ (this._listeners[type]||(this._listeners[type]=[])).push(fn); }
  removeEventListener(type:string,fn:FakeListener){ const list=this._listeners[type]||[]; const index=list.indexOf(fn); if(index>=0) list.splice(index,1); }
  getBoundingClientRect(){ return {top:0,left:0,width:this.offsetWidth,height:this.offsetHeight}; }
  // A drawered-shut option has no box, like the stylesheet's flex-basis:0.
  get offsetWidth(){ return this._classes.has('bcollapsed')?0:40; }
  get offsetHeight(){ return 40; }
  get offsetTop(){ return 0; }
  get offsetLeft(){ return 0; }
  get scrollHeight(){ return 40; }
  matches(selector:string){
    const text=String(selector||'').trim();
    if(!text||/[\s#>]/.test(text)) return false;
    const classes=[...text.matchAll(/\.([\w-]+)/g)].map(match=>at(match,1));
    const attrs=[...text.matchAll(/\[([\w-]+)\]/g)].map(match=>at(match,1));
    const tag=text.match(/^[a-z]+/i);
    if(tag&&tag[0].toUpperCase()!==this.tagName) return false;
    return classes.every(name=>this._classes.has(name))
      &&attrs.every(name=>name in this._attrs||(name.startsWith('data-')&&this.dataset[dataName(name)]!==undefined));
  }
  closest(selector:string):FakeElement|null{ return this.matches(selector)?this:this.parentNode?.closest(selector)??null; }
  querySelectorAll(selector:string){
    const out: FakeElement[]=[];
    const walk=(node:FakeElement)=>node.children.forEach(child=>{ if(child.matches(selector)) out.push(child); walk(child); });
    walk(this);
    return out;
  }
  querySelector(selector:string){ return this.querySelectorAll(selector)[0]||null; }
}
/** An element of the fake DOM, as the tests hold it. */
export type FakeDomElement=FakeElement;
class FakeHTMLElement extends FakeElement {}
class FakeHTMLSpanElement extends FakeHTMLElement {}
class FakeHTMLButtonElement extends FakeHTMLElement {}
class FakeHTMLDivElement extends FakeHTMLElement {}
class FakeHTMLInputElement extends FakeHTMLElement {}
const TAGS: Record<string, typeof FakeHTMLElement>={span:FakeHTMLSpanElement, button:FakeHTMLButtonElement, div:FakeHTMLDivElement, input:FakeHTMLInputElement};

/** Installs the fake DOM on globalThis with one host element registered under `hostId`.
 *  It also builds the island HEAD the panel writes into (core/island-head.ts): the `.cfgttl` box,
 *  and its one `.pvTitle` slot, which is all the Configure head has (no title words, no lead
 *  sentence). On a tree that pages its fields the TABS go there - so `dom.tabs` below is
 *  that same slot, and a test that renders no tabs sees it empty, with no children at all.
 *  The head answers to the compound selector core/config-ui.ts looks it up by. */
export function installFakeDom(hostId='cfgSel'){
  // The frame callbacks run with no timestamp, as they always have here.
  const frames: (()=>void)[]=[];
  const createElement=(tag:string)=>new (TAGS[String(tag).toLowerCase()]||FakeHTMLElement)(tag);
  const host=createElement('div');
  host.id=hostId;
  const head=createElement('div');
  head.className='cfgttl island-head';
  const title=createElement('div');
  title.className='pvTitle';
  host.inPage=head.inPage=true;
  head.appendChild(title);
  globalThis.HTMLElement=(FakeHTMLElement) as unknown as typeof globalThis.HTMLElement;
  globalThis.HTMLSpanElement=FakeHTMLSpanElement as unknown as typeof globalThis.HTMLSpanElement;
  globalThis.HTMLButtonElement=FakeHTMLButtonElement as unknown as typeof globalThis.HTMLButtonElement;
  globalThis.HTMLDivElement=FakeHTMLDivElement as unknown as typeof globalThis.HTMLDivElement;
  globalThis.HTMLInputElement=FakeHTMLInputElement as unknown as typeof globalThis.HTMLInputElement;
  const byId: Record<string,FakeElement>={[hostId]:host};
  const bySelector: Record<string,FakeElement>={'#cfgBar .cfgttl':head};
  globalThis.document=({
    activeElement:null,
    createElement,
    getElementById:(id:string)=>byId[id]||null,
    querySelector:(sel:string)=>{
      const text=String(sel);
      if(text in bySelector) return bySelector[text];
      return text.startsWith('#')?(byId[text.slice(1)]||null):null;
    },
    querySelectorAll:()=>[]
  }) as unknown as Document;
  globalThis.window=Object.assign(new EventTarget(),{MonolithUI:{
    enhance:()=>null,
    select:(tab:FakeElement)=>{ must(tab.parentNode,'the tab row').children.forEach(item=>{ item.setAttribute('aria-selected', String(item===tab)); item.tabIndex=item===tab?0:-1; }); }
  }}) as unknown as typeof globalThis.window;
  globalThis.requestAnimationFrame=fn=>{ frames.push(fn as ()=>void); return frames.length; };
  globalThis.cancelAnimationFrame=()=>{};
  return {
    host,
    head,
    /** The head's ONE title slot: the title words, or the tabs that replace them. */
    tabs:title,
    /** Runs every queued frame callback, including the ones a callback queues. */
    flushFrames(){ let guard=0; while(frames.length&&guard++<50){ const batch=frames.splice(0); batch.forEach(fn=>fn()); } },
    pendingFrames(){ return frames.length; }
  };
}

/** The stepper of one dimension: what its box shows and what its two buttons will do. */
export function stepperCell(host:FakeElement, dimId:string){
  const cell=host.querySelectorAll('.cs').find(node=>node.dataset.dimId===dimId);
  if(!cell) return null;
  const input=cell.querySelector('.stepin');
  const button=(cls:string)=>must(cell.querySelector('.stab.'+cls),'the '+cls+' button');
  // Pressing a button calls its handler on the button, as a click would.
  const press=(cls:string)=>{ const target=button(cls); must(target.onclick,'the '+cls+' handler').call(target); };
  const seg=cell.querySelector('.seg');
  return {
    cell,
    input,
    label:must(cell.querySelector('.csl'),'the stepper label').textContent,
    unit:must(cell.querySelector('.stepbox'),'the stepper well').querySelector('em')?.textContent,
    /** The well's children in order, which is the tab order too (the minus
     *  stays on the left side). */
    get order(){ return must(seg,'the stepper buttons').children.map(child=>child.className.replace('stab ','')); },
    get value(){ return must(input,'the stepper box').value; },
    get disabled(){ return {down:button('stepdn').disabled, up:button('stepup').disabled}; },
    down(){ press('stepdn'); },
    up(){ press('stepup'); },
    /** The reader types something and leaves the box. */
    type(text:string|number){ const box=must(input,'the stepper box'); box.value=String(text); box.dispatch('change'); },
    key(name:string){ must(input,'the stepper box').dispatch('keydown', {key:name}); }
  };
}

/** The tabs in the head's title slot: the pages on offer, in strip order, which one is open, and
 *  what a press or a key does to them. A tree with no pages leaves that slot empty, so `[]` and `''` are
 *  what "no tabs" looks like from here - `words` is the slot's text. */
export function tabStrip(slot:FakeElement){
  const list=slot.querySelector('.m-ui-tabs');
  const buttons=slot.querySelectorAll('.m-ui-tab');
  const find=(id:string)=>buttons.find(entry=>entry.dataset.val===id);
  return {
    list,
    words:slot.textContent,
    labels:buttons.map(button=>button.textContent),
    ids:buttons.map(button=>button.dataset.val),
    roles:buttons.map(button=>button.getAttribute('role')),
    /** The roving tab order: only the open page is reachable with one Tab press. */
    tabIndexes:buttons.map(button=>button.tabIndex),
    controls:buttons.map(button=>button.getAttribute('aria-controls')),
    active:buttons.find(button=>button.getAttribute('aria-selected')==='true')?.dataset.val||'',
    click(id:string){ const button=find(id); if(button&&button.onclick) button.onclick(); },
    /** A key pressed while standing on one tab, answered as the shared tabs do (builder/controls.browser.test.ts). */
    key(id:string,name:string){
      const from=buttons.findIndex(entry=>entry.dataset.val===id), count=buttons.length;
      const to=({ArrowRight:(from+1)%count, ArrowLeft:(from-1+count)%count, Home:0, End:count-1} as Record<string,number>)[name];
      buttons[from]?.focus();
      const next=to===undefined?undefined:buttons[to];
      if(next){ next.onclick?.(); next.focus(); }
    }
  };
}

/** The option buttons of one field, in order: value, whether it is drawered shut, whether it is selected. */
export function optionButtons(host:FakeElement, axisId:string){

  const cell=host.querySelectorAll('.cs').find(node=>node.dataset.axisId===axisId);
  if(!cell) return [];
  return cell.querySelectorAll('.stab').map(button=>({
    value:button.dataset.val,
    collapsed:button.classList.contains('bcollapsed'),
    selected:button.classList.contains('on'),
    tabIndex:button.tabIndex,
    click:()=>button.onclick&&button.onclick()
  }));
}
