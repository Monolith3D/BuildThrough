export const EDGE_FADE_TOLERANCE_PX = 1;
export interface EdgeFadeState { top: boolean; bottom: boolean }

export const edgeFadeTop = (scrollTop: number, clientHeight: number, scrollHeight: number): boolean =>
  scrollHeight - clientHeight > EDGE_FADE_TOLERANCE_PX && scrollTop > EDGE_FADE_TOLERANCE_PX;
export const edgeFadeBottom = (scrollTop: number, clientHeight: number, scrollHeight: number): boolean =>
  scrollHeight - clientHeight > EDGE_FADE_TOLERANCE_PX && scrollTop < scrollHeight - clientHeight - EDGE_FADE_TOLERANCE_PX;
export const edgeFadeState = (scrollTop: number, clientHeight: number, scrollHeight: number): EdgeFadeState =>
  ({ top: edgeFadeTop(scrollTop, clientHeight, scrollHeight), bottom: edgeFadeBottom(scrollTop, clientHeight, scrollHeight) });

const FADE_HOST_SELECTOR = '.island, #cfgBar, .timeline-view-as-panel, #buildPanel';
const SCROLLER_SELECTOR = '.cfg-selector, .island-body, .island-drawer, .cfgtabs';
const hookedHosts = new WeakSet<Element>(), hookedScrollers = new WeakSet<Element>();
const measuredChildren = new WeakMap<Element, Set<Element>>();
const pendingHosts = new Set<Element>();
const installedRoots = new WeakSet<ParentNode>();
let bodyWatched = false;
let scanScheduled = false;
let sizes: ResizeObserver | null = null;

function applyFade(el: Element) {
  const box = el as HTMLElement, across = box.matches('.cfgtabs');
  const at = across ? box.scrollLeft : box.scrollTop;
  const view = across ? box.clientWidth : box.clientHeight;
  const full = across ? box.scrollWidth : box.scrollHeight;
  const before = edgeFadeTop(at, view, full), after = edgeFadeBottom(at, view, full);
  const beforeClass = across ? 'fade-left' : 'fade-top';
  const afterClass = across ? 'fade-right' : 'fade-bottom';
  if (el.classList.contains(beforeClass) !== before) el.classList.toggle(beforeClass, before);
  if (el.classList.contains(afterClass) !== after) el.classList.toggle(afterClass, after);
}

const onScroll = (event: Event) => { if (event.currentTarget instanceof Element) applyFade(event.currentTarget); };
function resizeObserver(): ResizeObserver | null {
  if (!sizes && typeof ResizeObserver !== 'undefined')
    sizes = new ResizeObserver(entries => {
      for (const entry of entries) scheduleScan(entry.target.closest?.(FADE_HOST_SELECTOR) || null);
    });
  return sizes;
}

function scheduleScan(host: Element | null) {
  pendingHosts.add(host || document.documentElement);
  if (scanScheduled) return;
  scanScheduled = true;
  const run = () => {
    scanScheduled = false;
    const hosts = [...pendingHosts];
    pendingHosts.clear();
    for (const item of hosts) {
      if (item === document.documentElement) discover(document);
      else if (item.isConnected) syncScrollers(item);
    }
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 0);
}

function hookScroller(scroller: Element) {
  const ro = resizeObserver();
  if (!hookedScrollers.has(scroller)) {
    hookedScrollers.add(scroller);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    ro?.observe(scroller);
  }
  if (ro) {
    let seen = measuredChildren.get(scroller);
    if (!seen) measuredChildren.set(scroller, seen = new Set());
    for (const child of seen) if (child.parentNode !== scroller) {
      ro.unobserve(child);
      seen.delete(child);
    }
    for (let child = scroller.firstElementChild; child; child = child.nextElementSibling)
      if (!seen.has(child)) {
        seen.add(child);
        ro.observe(child);
      }
  }
  applyFade(scroller);
}

function syncScrollers(host: Element) {
  if (typeof (host as { querySelectorAll?: unknown } | null)?.querySelectorAll !== 'function') return;
  if (typeof host.matches === 'function' && host.matches('#buildPanel')) hookScroller(host);
  for (const scroller of host.querySelectorAll(SCROLLER_SELECTOR)) hookScroller(scroller);
}

function hookHost(host: Element) {
  if (!hookedHosts.has(host)) {
    hookedHosts.add(host);
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => scheduleScan(host)).observe(host, { childList: true, subtree: true });
      new MutationObserver(() => scheduleScan(host)).observe(host, { attributes: true, attributeFilter: ['class'] });
    }
  }
  syncScrollers(host);
}

function discover(root: ParentNode) {
  if (typeof (root as { querySelectorAll?: unknown } | null)?.querySelectorAll !== 'function') return;
  const self = root as unknown as Element;
  if (typeof self?.matches === 'function' && self.matches(FADE_HOST_SELECTOR)) hookHost(self);
  for (const host of root.querySelectorAll(FADE_HOST_SELECTOR)) hookHost(host);
}

export function installEdgeFades(root: ParentNode = document) {
  if (typeof document === 'undefined') return;
  const fresh = !installedRoots.has(root);
  installedRoots.add(root);
  discover(root);
  if (!fresh) return;
  if (!bodyWatched && typeof MutationObserver !== 'undefined' && document.body) {
    bodyWatched = true;
    new MutationObserver(() => scheduleScan(null)).observe(document.body, { childList: true, attributes: true, attributeFilter: ['class'] });
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
    window.addEventListener('resize', () => scheduleScan(null), { passive: true });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => installEdgeFades(document), { once: true });
  else installEdgeFades(document);
}
