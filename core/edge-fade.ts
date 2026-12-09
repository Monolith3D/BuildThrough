export const EDGE_FADE_TOLERANCE_PX = 1;

export interface EdgeFadeState { top:boolean; bottom:boolean }

export function edgeFadeTop(scrollTop:number, clientHeight:number, scrollHeight:number):boolean{
  return scrollHeight - clientHeight > EDGE_FADE_TOLERANCE_PX && scrollTop > EDGE_FADE_TOLERANCE_PX;
}

export function edgeFadeBottom(scrollTop:number, clientHeight:number, scrollHeight:number):boolean{
  const max = scrollHeight - clientHeight;
  return max > EDGE_FADE_TOLERANCE_PX && scrollTop < max - EDGE_FADE_TOLERANCE_PX;
}

export function edgeFadeState(scrollTop:number, clientHeight:number, scrollHeight:number):EdgeFadeState{
  return {
    top: edgeFadeTop(scrollTop, clientHeight, scrollHeight),
    bottom: edgeFadeBottom(scrollTop, clientHeight, scrollHeight)
  };
}

const FADE_HOST_SELECTOR = '.island, #cfgBar, .timeline-view-as-panel, #buildPanel';
const SCROLLER_SELECTOR = '.cfg-selector, .island-body, .island-drawer, .cfgtabs';
const ACROSS_SELECTOR = '.cfgtabs';
const PAGE_SCROLLER_SELECTOR = '#buildPanel';
const TOP_CLASS = 'fade-top';
const BOTTOM_CLASS = 'fade-bottom';
const LEFT_CLASS = 'fade-left';
const RIGHT_CLASS = 'fade-right';

const hookedHosts = new WeakSet<Element>();
const hookedScrollers = new WeakSet<Element>();
const measuredChildren = new WeakMap<Element, Set<Element>>();
const pendingHosts = new Set<Element>();
const installedRoots = new WeakSet<ParentNode>();
let bodyWatched = false;
let scanScheduled = false;
let sizes:ResizeObserver|null = null;

function classes(el:Element){ return el.classList; }

function applyFade(el:Element){
  const box = el as HTMLElement;
  const across = box.matches(ACROSS_SELECTOR);
  const at = across ? box.scrollLeft : box.scrollTop;
  const view = across ? box.clientWidth : box.clientHeight;
  const full = across ? box.scrollWidth : box.scrollHeight;
  const before = edgeFadeTop(at, view, full);
  const after = edgeFadeBottom(at, view, full);
  const list = classes(el);
  const beforeClass = across ? LEFT_CLASS : TOP_CLASS;
  const afterClass = across ? RIGHT_CLASS : BOTTOM_CLASS;
  if(list.contains(beforeClass) !== before) list.toggle(beforeClass, before);
  if(list.contains(afterClass) !== after) list.toggle(afterClass, after);
}

function onScroll(event:Event){
  const target = event.currentTarget;
  if(target instanceof Element) applyFade(target);
}

function resizeObserver():ResizeObserver|null{
  if(sizes) return sizes;
  if(typeof ResizeObserver === 'undefined') return null;
  sizes = new ResizeObserver(entries => { for(const entry of entries) scheduleScanFor(entry.target); });
  return sizes;
}

function scheduleScanFor(target:Element){
  const host = target.closest ? target.closest(FADE_HOST_SELECTOR) : null;
  if(host) scheduleScan(host); else scheduleScan(null);
}

function scheduleScan(host:Element|null){
  if(host) pendingHosts.add(host); else pendingHosts.add(document.documentElement);
  if(scanScheduled) return;
  scanScheduled = true;
  const run = ()=>{ scanScheduled = false; flushScans(); };
  if(typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 0);
}

function flushScans(){
  const hosts = Array.from(pendingHosts);
  pendingHosts.clear();
  for(const host of hosts){
    if(host === document.documentElement){ discover(document); continue; }
    if(!host.isConnected) continue;
    syncScrollers(host);
  }
}

function syncChildren(scroller:Element){
  const ro = resizeObserver();
  if(!ro) return;
  let seen = measuredChildren.get(scroller);
  if(!seen){ seen = new Set(); measuredChildren.set(scroller, seen); }
  for(const child of seen){
    if(child.parentNode !== scroller){ ro.unobserve(child); seen.delete(child); }
  }
  let child = scroller.firstElementChild;
  while(child){
    if(!seen.has(child)){ seen.add(child); ro.observe(child); }
    child = child.nextElementSibling;
  }
}

function hookScroller(scroller:Element){
  if(!hookedScrollers.has(scroller)){
    hookedScrollers.add(scroller);
    scroller.addEventListener('scroll', onScroll, {passive:true});
    const ro = resizeObserver();
    if(ro) ro.observe(scroller);
  }
  syncChildren(scroller);
  applyFade(scroller);
}

function syncScrollers(host:Element){
  if(typeof (host as {querySelectorAll?:unknown}|null)?.querySelectorAll !== 'function') return;
  if(typeof host.matches === 'function' && host.matches(PAGE_SCROLLER_SELECTOR)) hookScroller(host);
  const scrollers = host.querySelectorAll(SCROLLER_SELECTOR);
  for(const scroller of scrollers) hookScroller(scroller);
}

function hookHost(host:Element){
  if(!hookedHosts.has(host)){
    hookedHosts.add(host);
    if(typeof MutationObserver !== 'undefined'){
      new MutationObserver(()=>scheduleScan(host)).observe(host, {childList:true, subtree:true});
      new MutationObserver(()=>scheduleScan(host)).observe(host, {attributes:true, attributeFilter:['class']});
    }
  }
  syncScrollers(host);
}

function discover(root:ParentNode){
  if(typeof (root as {querySelectorAll?:unknown}|null)?.querySelectorAll !== 'function') return;
  const self = root as unknown as Element;
  if(self && typeof self.matches === 'function' && self.matches(FADE_HOST_SELECTOR)) hookHost(self);
  const hosts = root.querySelectorAll(FADE_HOST_SELECTOR);
  for(const host of hosts) hookHost(host);
}

export function installEdgeFades(root:ParentNode = document){
  if(typeof document === 'undefined') return;
  if(installedRoots.has(root)) { discover(root); return; }
  installedRoots.add(root);
  discover(root);
  if(!bodyWatched && typeof MutationObserver !== 'undefined' && document.body){
    bodyWatched = true;
    new MutationObserver(()=>scheduleScan(null)).observe(document.body, {childList:true, attributes:true, attributeFilter:['class']});
  }
  if(typeof window !== 'undefined' && typeof window.addEventListener === 'function'){
    window.addEventListener('resize', ()=>scheduleScan(null), {passive:true});
  }
}

if(typeof document !== 'undefined'){
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ()=>installEdgeFades(document), {once:true});
  else installEdgeFades(document);
}
