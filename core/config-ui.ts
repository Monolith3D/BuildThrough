import { flagHTML, flagsMoved, onFlagArrival, readFlagBuild } from './flags.ts';
import { readBuilderRoute, routeProjects } from './builder-route.ts';
import { projectRecords } from './project-links.ts';
import { ST, type TimerId } from './state.ts';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.ts';
import { MATRIX_STATE } from './state-matrix.ts';
import { PROJECT_STATE } from './state-project.ts';
import { at, must } from './checked.ts';
import { isRecord } from './doc-check.ts';
import { optExclusions, pickCfgValue } from './config-resolve.ts';
import { cfgDetail, cfgDetailId } from './config-detail.ts';
import { cfgCode, esc } from './util.ts';
import { setDrawerOpen } from './primitives.ts';
import { axisValueLabel, fieldOnTab, fieldTab, matrixTabs, sizeKeyed, unstoredSizeKey, type MatrixAxis, type MatrixDimension, type MatrixTab } from './build-lanes.ts';
import { applySizeKeys, clampDimension, dimensionApplies, dimensionValues, effectiveDimension, effectiveDimensionValues, matrixDimensions, readTypedDimension, stepDimension, unstoredSizeText } from './dimensions.ts';
import { runCommand } from './app-control.ts';
import { pluginConfigNotices } from './project-plugins.ts';
import { matches } from './pairs.ts';

type CfgTarget = string | HTMLElement;
type Orientation = 'vertical' | 'horizontal';
interface ThumbFrame {
  orientation: Orientation;
  visible?: boolean;
  top: number;
  height: number;
  left: number;
  width: number
}
interface DetailOptionInput {
  value: unknown;
  label?: string;
  axisLabel?: string;
  on?: boolean;
  lock?: string | undefined
}
interface SegmentOption {
  value: string;
  label: string;
  axisLabel?: string;
  on?: boolean;
  lock?: string | undefined
}
type FusedSegment = HTMLSpanElement & { _fsKey?: string; _thumbWidth?: number };
type StepperCell = HTMLSpanElement & { _dim?: MatrixDimension };
interface BuildConfigPanelOptions {
  target?: CfgTarget;
  rerender?: () => void;
  preview?: (fit?: boolean) => void;
  syncUrl?: () => void;
  titleTarget?: string | false;
  sizeCommand?: string
}

export const LSCONFIG_TAB = 'monolith_builder_config_tab_v1';
const cfgHost = (target: CfgTarget = 'cfgSel'): HTMLElement | null => typeof target === 'string' ? document.getElementById(target) : target;
const htmlEl = (node: Element | null): HTMLElement | null => node instanceof HTMLElement ? node : null;
const segKey = (seg: FusedSegment): string => seg._fsKey || seg.dataset.detailKey || '';
function mkEl<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function ensureCfgUiState() {
  ST._thumbPrev ??= {};
  ST._btnPrev ??= {};
  ST._detailPrev ??= {};
  if (!CONFIGURATION_STATE.cfgTab) setConfiguration('cfgTab', {});
}

const fusedOrientation = (seg: FusedSegment): Orientation => seg && (seg.dataset.orientation === 'vertical' || seg.classList.contains('vertical')) ? 'vertical' : 'horizontal';
function isStepper(seg: HTMLElement | null | undefined) { return !!seg && seg.classList.contains('stepper'); }
const thumbVisible = (thumb: HTMLElement | null, o: Orientation) => !!(thumb && thumb.style.opacity !== '0' && (o === 'vertical' ? thumb.offsetHeight > 2 : thumb.offsetWidth > 2));
const frameOf = (o: Orientation, a: number, b: number, visible?: boolean): ThumbFrame =>
  o === 'vertical' ? { orientation: o, top: a, height: b, left: 0, width: 0, ...(visible !== undefined ? { visible } : {}) } : { orientation: o, left: a, width: b, top: 0, height: 0, ...(visible !== undefined ? { visible } : {}) };
const readThumbFrame = (t: HTMLElement, o: Orientation): ThumbFrame => o === 'vertical' ? frameOf(o, t.offsetTop, t.offsetHeight) : frameOf(o, t.offsetLeft, t.offsetWidth);
const readSelectedFrame = (s: HTMLElement | null, o: Orientation): ThumbFrame =>
  o === 'vertical' ? frameOf(o, s ? s.offsetTop : 0, s ? s.offsetHeight : 0, !!(s && s.offsetHeight > 0)) : frameOf(o, s ? s.offsetLeft : 0, s ? s.offsetWidth : 0, !!(s && s.offsetWidth > 0));
const framesDiffer = (a: ThumbFrame | null | undefined, b: ThumbFrame) =>
  !a || !b || a.orientation !== b.orientation || (a.orientation === 'vertical' ? Math.abs(a.top - b.top) > 1 || Math.abs(a.height - b.height) > 1 : Math.abs(a.left - b.left) > 1 || Math.abs(a.width - b.width) > 1);
const thumbTargetFrame = (t: HTMLElement, o: Orientation): ThumbFrame => {
  const px = (v: string) => parseFloat(v) || 0;
  return o === 'vertical' ? frameOf(o, px(t.style.top), px(t.style.height)) : frameOf(o, px(t.style.left), px(t.style.width));
};
function setThumbFrame(thumb: HTMLElement, frame: ThumbFrame) {
  if (frame.orientation === 'vertical') {
    thumb.style.left = '0px';
    thumb.style.width = '100%';
    thumb.style.top = frame.top + 'px';
    thumb.style.height = frame.height + 'px';
  }
  else {
    thumb.style.top = '0px';
    thumb.style.height = '';
    thumb.style.left = frame.left + 'px';
    thumb.style.width = frame.width + 'px';
  }
}
function reflowToggle(node: HTMLElement, cls: string, noanim: string, was: boolean | undefined, now: boolean, alwaysToggle = false) {
  if (was !== undefined && was !== now) {
    node.classList.add(noanim);
    node.classList.toggle(cls, was);
    node.getBoundingClientRect();
    requestAnimationFrame(() => {
      node.classList.remove(noanim);
      node.classList.toggle(cls, now);
    });
  } else {
    if (alwaysToggle) node.classList.toggle(cls, now);
    requestAnimationFrame(() => node.classList.remove(noanim));
  }
}
function reconcileThumb(seg: FusedSegment) {
  if (isStepper(seg) || !seg.isConnected) return;
  const thumb = htmlEl(seg.querySelector('.segthumb'));
  const sel = htmlEl(seg.querySelector('.stab.on'));
  if (!thumb) return;
  const o = fusedOrientation(seg), next = readSelectedFrame(sel, o);
  if (next.visible && thumb.style.opacity !== '0' && framesDiffer(thumbTargetFrame(thumb, o), next)) setThumbFrame(thumb, next);
}
function watchThumb(seg: FusedSegment) {
  seg.addEventListener('transitionend', e => {
    if (e.target instanceof HTMLElement && e.target.classList.contains('stab') && /^(flex|padding)/.test(e.propertyName)) requestAnimationFrame(() => reconcileThumb(seg));
  });
  if (typeof ResizeObserver !== 'function') return;
  new ResizeObserver(() => {
    const w = seg.clientWidth;
    if (seg._thumbWidth !== undefined && seg._thumbWidth !== w) requestAnimationFrame(() => reconcileThumb(seg));
    seg._thumbWidth = w;
  }).observe(seg);
}
const forEachFusedSegment = (host: HTMLElement, fn: (seg: FusedSegment) => void) => host.querySelectorAll('.seg.fused').forEach(el => {
  if (el instanceof HTMLSpanElement) fn(el);
});

export function captureThumbsInto(target: CfgTarget) {
  const host = cfgHost(target);
  if (!host) return;
  forEachFusedSegment(host, seg => {
    if (isStepper(seg)) return;
    const key = segKey(seg);
    if (!key) return;
    const o = fusedOrientation(seg), th = htmlEl(seg.querySelector('.segthumb'));
    if (th && thumbVisible(th, o)) ST._thumbPrev[key] = readThumbFrame(th, o);
    seg.querySelectorAll('.stab').forEach(b => {
      if (b instanceof HTMLButtonElement) ST._btnPrev[key + '|' + b.dataset.val] = b.classList.contains('bcollapsed');
    });
  });
  host.querySelectorAll('.cfgdetail').forEach(d => {
    if (d instanceof HTMLElement && d.dataset.detailId) ST._detailPrev[d.dataset.detailId] = d.classList.contains('open');
  });
}
export function captureThumbs(target: CfgTarget = 'cfgSel') {
  ST._thumbPrev = {};
  ST._btnPrev = {};
  ST._detailPrev = {};
  captureThumbsInto(target);
}

const normalizeDetailOption = (v: unknown): DetailOptionInput => v && typeof v === 'object' ? v as DetailOptionInput : { value: v };
function writtenDetail(key: string, o: DetailOptionInput) {
  const info = cfgDetail(key, o.value, { option: o.label, field: o.axisLabel });
  return info.intro || info.body || info.note || typeof ST.hooks?.editBuilderCopy === 'function' ? info : null;
}
export function appendCfgDetails(w: HTMLElement, key: string, values: unknown[]) {
  const seen = new Set<string>(), editBuilderCopy = ST.hooks?.editBuilderCopy;
  for (const v of values) {
    const o = normalizeDetailOption(v), id = cfgDetailId(key, o.value);
    if (seen.has(id)) continue;
    seen.add(id);
    const info = o.lock ? { ...cfgDetail(key, o.value, { option: o.label, field: o.axisLabel }), intro: o.lock, body: '', note: '' } : writtenDetail(key, o);
    if (!info) continue;
    const d = mkEl('div', 'cfgdetail');
    d.dataset.detailId = id;
    d.setAttribute('aria-hidden', 'true');
    d.innerHTML = '<div class="cfgdt"><span>' + esc(info.field) + '</span><b>' + esc(info.option) + '</b></div><div class="cfgdi">' + esc(info.intro) + '</div><div class="cfgdb">' + esc(info.body) + '</div>' + (info.note ? '<div class="cfgdn">' + esc(info.note) + '</div>' : '');
    if (typeof editBuilderCopy === 'function') {
      const bar = mkEl('div', 'cfgcopybar');
      const b = mkEl('button', 'cfgcopyedit', 'Edit copy');
      b.type = 'button';
      b.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        editBuilderCopy({ id: info.id, fieldOwner: 'builder_copy', decisionTreeLinked: !!info.decisionTreeLinked, generatedLabels: info.generatedLabels || { field: o.axisLabel || info.field, option: o.label || info.option }, fallback: info.fallback || {}, current: { title: info.field, intro: info.intro, body: info.body, note: info.note || '' } });
      });
      bar.appendChild(b);
      d.appendChild(bar);
    }
    w.appendChild(d);
  }
}

export function syncCfgDetailDrawers(target: CfgTarget = 'cfgSel') {
  ensureCfgUiState();
  const host = cfgHost(target);
  if (!host) return;
  const openId = CONFIGURATION_STATE.cfgDetailKey || '', prev = ST._detailPrev || {};
  const details = [...host.querySelectorAll<HTMLElement>('.cfgdetail')];
  for (const d of details) {
    const open = d.dataset.detailId === openId;
    d.setAttribute('aria-hidden', open ? 'false' : 'true');
    d.inert = !open;
    reflowToggle(d, 'open', 'dnoanim', prev[d.dataset.detailId || ''], open, true);
  }
  forEachFusedSegment(host, seg => {
    const key = segKey(seg);
    const cand = seg.querySelector('.stab.on');
    const b = cand instanceof HTMLButtonElement ? cand : null;
    if (!b) return;
    const id = cfgDetailId(key, b.dataset.val);
    const hasDetail = details.some(d => d.dataset.detailId === id);
    if (hasDetail) b.setAttribute('aria-expanded', id === openId ? 'true' : 'false'); else b.removeAttribute('aria-expanded');
    seg.querySelectorAll<HTMLButtonElement>('.stab').forEach(x => {
      if (x === b) return;
      if (x.getAttribute('aria-disabled')) x.setAttribute('aria-expanded', String(cfgDetailId(key, x.dataset.val) === openId)); else x.removeAttribute('aria-expanded');
    });
    const live = [...seg.querySelectorAll('.stab')].filter(x => !x.classList.contains('bcollapsed')).length;
    if (live <= 1 && !hasDetail && !seg.classList.contains('stepper')) b.tabIndex = -1; else b.removeAttribute('tabindex');
    if (!seg.classList.contains('stepper')) seg.querySelectorAll('.stab').forEach(x => x.setAttribute('aria-pressed', String(x.classList.contains('on'))));
  });
  ST._detailPrev = {};
  flagsMoved();
}

function wireCfgDetailHint(seg: FusedSegment, b: HTMLButtonElement, key: string, val: string) {
  if (!writtenDetail(key, { value: val })) return;
  let timer: TimerId | null = null, hinted = false;
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const skip = () => hinted || !b.classList.contains('on') || b.classList.contains('bcollapsed') || b.getAttribute('aria-expanded') === 'true';
  const arm = () => {
    clearTimer();
    if (skip()) return;
    timer = setTimeout(() => {
      timer = null;
      if (skip()) return;
      const h = b.getBoundingClientRect().height || seg.getBoundingClientRect().height || 40;
      seg.style.setProperty('--cfg-thumb-pulse-outset', Math.max(1, h * .05).toFixed(2) + 'px');
      hinted = true;
      seg.classList.remove('detailhint');
      seg.getBoundingClientRect();
      seg.classList.add('detailhint');
    }, 650);
  };
  const disarm = () => {
    clearTimer();
    hinted = false;
    seg.classList.remove('detailhint');
  };
  b.addEventListener('pointerenter', arm);
  b.addEventListener('focus', arm);
  b.addEventListener('pointerleave', disarm);
  b.addEventListener('blur', disarm);
  seg.addEventListener('animationend', e => {
    if (e.animationName === 'cfgThumbHint') seg.classList.remove('detailhint');
  });
}

export function mkFusedSeg(key: string, options: SegmentOption[], selVal: string | undefined, onPick: (value: string) => void, target: CfgTarget = 'cfgSel') {
  const seg = mkEl('span', 'seg fused') as FusedSegment;
  watchThumb(seg);
  seg._fsKey = key;
  seg.dataset.detailKey = key;
  seg.setAttribute('role', 'group');
  const groupLabel = options.find(o => o.axisLabel)?.axisLabel;
  if (groupLabel) seg.setAttribute('aria-label', groupLabel);
  const thumb = mkEl('span', 'segthumb noanim');
  seg.appendChild(thumb);
  const lastOn = options.reduce((acc, o, i) => o.on !== false ? i : acc, -1);
  options.forEach((o, i) => {
    const b = mkEl('button', 'stab' + (o.value === selVal ? ' on' : '') + (o.on === false ? ' bcollapsed bnoanim' : '') + (i === lastOn ? ' blast' : ''), o.label);
    b.type = 'button';
    b.dataset.val = o.value;
    if (o.lock) {
      b.classList.remove('bcollapsed');
      b.setAttribute('aria-disabled', 'true');
      b.title = o.lock;
      b.setAttribute('aria-label', o.label + '. ' + o.lock);
    } else if (o.on === false) {
      b.tabIndex = -1;
      b.setAttribute('aria-hidden', 'true');
    }
    wireCfgDetailHint(seg, b, key, o.value);
    b.onclick = () => {
      if (o.lock || o.value === selVal) {
        const id = cfgDetailId(key, o.value);
        setConfiguration('cfgDetailKey', CONFIGURATION_STATE.cfgDetailKey === id ? '' : id);
        syncCfgDetailDrawers(target);
        return;
      }
      setConfiguration('cfgDetailKey', '');
      onPick(o.value);
    };
    seg.appendChild(b);
  });
  thumb.style.opacity = options.some(o => o.value === selVal && o.on !== false) ? '1' : '0';
  return seg;
}

export function mkStepper(dim: MatrixDimension, value: number, onSet: (value: number) => void, target: CfgTarget = 'cfgSel') {
  const w = mkEl('span', 'cs') as StepperCell, name = dim.label || dim.id;
  w.dataset.dimId = dim.id;
  w._dim = dim;
  w.appendChild(mkEl('span', 'csl', name));
  const seg = document.createElement('span');
  seg.className = 'seg fused stepper';
  const down = document.createElement('button');
  const up = document.createElement('button');
  const box = mkEl('span', 'stepbox');
  const input = mkEl('input', 'stepin');
  input.type = 'text';
  input.setAttribute('inputmode', 'numeric');
  input.setAttribute('pattern', '[0-9]*');
  input.setAttribute('aria-label', name);
  input.value = String(clampDimension(dim, value));
  w.dataset.value = input.value;
  box.appendChild(input);
  if (dim.unit) box.appendChild(mkEl('em', undefined, dim.unit));
  const note = mkEl('span', 'csnote');
  note.setAttribute('role', 'status');
  note.hidden = true;
  const say = (text: string, refused = false) => {
    note.textContent = text;
    note.hidden = !text;
    if (refused) note.dataset.refused = '1'; else delete note.dataset.refused;
    delete note.dataset.held;
  };
  const active = () => w._dim || dim, read = () => clampDimension(active(), readTypedDimension(active(), input.value) ?? Number(w.dataset.value));
  const ends = () => {
    const cur = active();
    const now = read();
    const locked = cur.min >= cur.max || w.dataset.applies === '0';
    input.disabled = locked;
    down.disabled = locked || now <= cur.min;
    up.disabled = locked || now >= cur.max;
  };
  const commit = (next: number, why = '') => {
    const settled = clampDimension(active(), next);
    input.value = String(settled);
    w.dataset.value = input.value;
    say(why);
    ends();
    setConfiguration('cfgDetailKey', '');
    syncCfgDetailDrawers(target);
    onSet(settled);
  };
  const arm = (b: HTMLButtonElement, cls: string, glyph: string, verb: string, dir: number) => {
    b.type = 'button';
    b.className = 'stab ' + cls;
    b.textContent = glyph;
    b.setAttribute('aria-label', verb + ' ' + name);
    b.onclick = () => commit(stepDimension(active(), read(), dir));
  };
  arm(down, 'stepdn', '−', 'Decrease', -1);
  arm(up, 'stepup', '+', 'Increase', 1);
  const typed = () => {
    const text = input.value.trim();
    if (text === w.dataset.value) return;
    const cur = active(), unit = cur.unit ? ' ' + cur.unit : '', wanted = text ? readTypedDimension(cur, text) : null;
    input.value = w.dataset.value || '';
    if (wanted === null) {
      say(text ? `Type a number${cur.unit ? ' of ' + cur.unit : ''}, for example ${w.dataset.value}.` : '', !!text);
      return;
    }
    const settled = clampDimension(cur, wanted);
    commit(settled, wanted < cur.min || wanted > cur.max ? `${name} goes from ${cur.min} to ${cur.max}${unit}.`
      : settled !== Math.round(wanted) ? `${name} comes in steps of ${cur.step}${unit}.` : '');
  };
  input.addEventListener('change', typed);
  input.addEventListener('blur', typed);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault?.();
      typed();
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault?.();
      commit(stepDimension(active(), read(), event.key === 'ArrowUp' ? 1 : -1));
    }
  });
  seg.appendChild(down);
  seg.appendChild(box);
  seg.appendChild(up);
  w.appendChild(seg);
  w.appendChild(note);
  ends();
  return w;
}

export function holdForUnreadSize(): boolean {
  const note = typeof document === 'undefined' ? null : document.querySelector<HTMLElement>('.cs .csnote[data-refused="1"]:not([data-held])');
  if (!note) return false;
  note.dataset.held = '1';
  note.closest('.cs')?.querySelector<HTMLInputElement>('.stepin')?.focus();
  return true;
}

function syncStepper(cell: HTMLElement, dim: MatrixDimension, value: number, applies = true) {
  (cell as StepperCell)._dim = dim;
  const input = htmlEl(cell.querySelector('.stepin'));
  if (!input) return;
  const field = input as HTMLInputElement;
  const settled = clampDimension(dim, value);
  const text = String(settled);
  const locked = !applies || dim.min >= dim.max;
  cell.dataset.value = text;
  if (field.value !== text) {
    field.value = text;
    const note = htmlEl(cell.querySelector('.csnote'));
    if (note) {
      note.hidden = true;
      delete note.dataset.refused;
    }
  }
  field.disabled = locked;
  cell.dataset.applies = applies ? '1' : '0';
  cell.dataset.locked = dim.min >= dim.max ? '1' : '0';
  cell.querySelectorAll('.stab').forEach(b => {
    if (b instanceof HTMLElement) (b as HTMLElement & { disabled?: boolean }).disabled = locked || (b.classList.contains('stepup') ? settled >= dim.max : settled <= dim.min);
  });
}

export function positionThumbs(target: CfgTarget = 'cfgSel') {
  ensureCfgUiState();
  const host = cfgHost(target);
  if (!host) return;
  forEachFusedSegment(host, seg => {
    if (isStepper(seg)) return;
    const key = segKey(seg);
    const thumb = htmlEl(seg.querySelector('.segthumb'));
    if (!thumb) return;
    const next = readSelectedFrame(htmlEl(seg.querySelector('.stab.on')), fusedOrientation(seg));
    seg.querySelectorAll('.stab').forEach(b => {
      if (b instanceof HTMLButtonElement) reflowToggle(b, 'bcollapsed', 'bnoanim', ST._btnPrev[key + '|' + b.dataset.val], b.classList.contains('bcollapsed'));
    });
    if (!next.visible) {
      thumb.style.opacity = '0';
      return;
    }
    thumb.style.opacity = '1';
    thumb.classList.add('noanim');
    const prev = ST._thumbPrev[key];
    if (prev && framesDiffer(prev, next)) {
      setThumbFrame(thumb, prev);
      thumb.getBoundingClientRect();
      requestAnimationFrame(() => {
        thumb.classList.remove('noanim');
        setThumbFrame(thumb, next);
      });
    }
    else {
      setThumbFrame(thumb, next);
      requestAnimationFrame(() => thumb.classList.remove('noanim'));
    }
  });
}

export function repositionThumbs(target: CfgTarget = 'cfgSel') {
  const host = cfgHost(target);
  if (!host) return;
  forEachFusedSegment(host, seg => {
    if (isStepper(seg)) return;
    const thumb = htmlEl(seg.querySelector('.segthumb'));
    if (!thumb) return;
    const next = readSelectedFrame(htmlEl(seg.querySelector('.stab.on')), fusedOrientation(seg));
    if (!next.visible) {
      thumb.style.opacity = '0';
      return;
    }
    thumb.style.opacity = '1';
    thumb.classList.add('noanim');
    setThumbFrame(thumb, next);
    thumb.getBoundingClientRect();
    requestAnimationFrame(() => thumb.classList.remove('noanim'));
  });
}

function setRowOpen(cell: HTMLElement, open: boolean, animate: boolean, marginBottom: string) {
  cell.setAttribute('aria-hidden', open ? 'false' : 'true');
  ['.stab', '.stepin'].forEach(selector => cell.querySelectorAll(selector).forEach(control => {
    if (control instanceof HTMLElement) control.tabIndex = open && !control.classList.contains('bcollapsed') ? 0 : -1;
  }));
  setDrawerOpen(cell, open, {
    animate,
    collapsedClass: 'ccollapsed',
    noanimClass: 'cnoanim',
    marginBottom,
    duration: 340
  });
}

export function configurableAxisStates(axes: MatrixAxis[] | null | undefined, exclusions: Iterable<string> | null | undefined): { axis: MatrixAxis; on: boolean }[] {
  const ex = exclusions instanceof Set ? exclusions : new Set(exclusions || []);
  return (Array.isArray(axes) ? axes : []).filter(a => !sizeKeyed(a))
    .map(axis => ({ axis, on: !axis.inherited && (Array.isArray(axis?.values) ? axis.values : []).some(v => !ex.has(axis.id + '|' + v.code)) }));
}

const configTabScope = () => String(PROJECT_STATE.projKey || 'project');
function readRememberedTabs(): Record<string, string> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw: unknown = JSON.parse(localStorage.getItem(LSCONFIG_TAB) || '{}');
    return isRecord(raw) ? projectRecords(Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'))) : {};
  } catch (_) { return {}; }
}
const rememberedTab = () => {
  const scope = configTabScope();
  return String(CONFIGURATION_STATE.cfgTab?.[scope] || readRememberedTabs()[scope] || '');
};
function rememberTab(id: string) {
  const scope = configTabScope();
  setConfiguration('cfgTab', { ...(CONFIGURATION_STATE.cfgTab || {}), [scope]: id });
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LSCONFIG_TAB, JSON.stringify({ ...readRememberedTabs(), [scope]: id }));
  } catch (_) {}
}

export const liveConfigTabs = (tabs: MatrixTab[], fields: { tab?: string | undefined; on: boolean }[]): MatrixTab[] => tabs.filter(t => fields.some(f => f.on && f.tab === t.id));
export function activeConfigTab(live: MatrixTab[]) {
  if (live.length < 2) return '';
  const held = rememberedTab();
  return live.some(t => t.id === held) ? held : at(live, 0).id;
}
export const configTabButtonId = (tabId: string) => 'cfgtab-' + tabId;

function mkConfigTabs(tabs: MatrixTab[], activeId: string, panelId: string) {
  const list = mkEl('div', 'm-ui-tabs');
  list.dataset.mUiRow = list.dataset.mUiTabs = '';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', 'Configuration pages');
  for (const tab of tabs) {
    const b = mkEl('button', 'm-ui-tab', tab.label);
    b.type = 'button';
    b.id = configTabButtonId(tab.id);
    b.dataset.val = tab.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(tab.id === activeId));
    if (panelId) b.setAttribute('aria-controls', panelId);
    list.appendChild(b);
  }
  return list;
}

export function renderConfigHead(head: Element, live: MatrixTab[], activeTab: string, panelId: string, onPick: (id: string) => void) {
  head.classList.toggle('hastabs', !!activeTab);
  const slot = head.querySelector('.pvTitle');
  if (!slot) return;
  if (!activeTab) {
    slot.textContent = '';
    return;
  }
  const pages = JSON.stringify(live.map(tab => [tab.id, tab.label])), prior = htmlEl(slot.querySelector('.m-ui-tabs'));
  const kept = prior?.dataset.pages === pages ? prior : null, strip = kept || mkConfigTabs(live, activeTab, panelId);
  const held = !kept && slot.contains(document.activeElement), left = prior?.scrollLeft || 0;
  if (!kept) {
    strip.dataset.pages = pages;
    slot.textContent = '';
    slot.appendChild(strip);
    window.MonolithUI.enhance(slot);
    strip.scrollLeft = left;
  }
  strip.querySelectorAll<HTMLElement>('.m-ui-tab').forEach(tab => {
    const id = tab.dataset.val || '';
    tab.onclick = () => { if (id !== activeTab) onPick(id); };
    if (id !== activeTab || kept && tab.getAttribute('aria-selected') === 'true') return;
    window.MonolithUI.select(tab);
    if (!kept) requestAnimationFrame(() => { if (strip.isConnected && tab.getAttribute('aria-selected') === 'true') window.MonolithUI.select(tab); });
    if (held) tab.focus({ preventScroll: true });
  });
}

function holdScroll(host: HTMLElement) {
  const held: { node: HTMLElement; top: number }[] = [];
  for (let node: HTMLElement | null = host; node; node = node.parentElement) if (node.scrollTop > 0) held.push({ node, top: node.scrollTop });
  const restore = () => held.forEach(({ node, top }) => { if (node.scrollTop !== top) node.scrollTop = top; });
  return () => {
    if (held.length) {
      restore();
      requestAnimationFrame(restore);
    }
  };
}
function mountConfigRow(host: HTMLElement, prior: HTMLElement | null, on: boolean, isLast: boolean, firstBuild: boolean, buildCell: (existing: HTMLElement | null) => HTMLElement | null) {
  const wasOpen = prior ? prior.dataset.on !== '0' : on;
  const wasLast = !!prior && prior.classList.contains('clast');
  const cell = buildCell(prior);
  if (!cell) return;
  cell.classList.toggle('clast', isLast);
  host.appendChild(cell);
  setRowOpen(cell, on, !firstBuild && !!prior && wasOpen !== on, (on ? isLast : wasLast) ? '0px' : '13px');
  cell.dataset.on = on ? '1' : '0';
}
function collectExistingCells(host: HTMLElement, selector: string, attr: 'axisId' | 'dimId', keep: (id: string) => boolean): Map<string, HTMLElement> {
  const map = new Map<string, HTMLElement>();
  host.querySelectorAll(selector).forEach(cell => {
    const id = cell instanceof HTMLElement ? cell.dataset[attr] : undefined;
    if (!id) return;
    if (keep(id)) map.set(id, cell as HTMLElement); else cell.remove();
  });
  return map;
}
const configTab = (): string => document.querySelector<HTMLElement>('#cfgBar .m-ui-tab[aria-selected="true"]')?.dataset.val || '';
const addFlag = (host: HTMLElement, flag: string): void => { if (flag) host.insertAdjacentHTML('beforeend', flag); };
readFlagBuild(() => {
  const { view } = readBuilderRoute();
  return view === 'config' || (CONFIGURATION_STATE.configured && view !== 'intro') ? cfgCode() : '';
});
const tabProject = (tab: string): string => routeProjects(readBuilderRoute()).find(id => id === tab) ?? '';
function flagChoices(cell: HTMLElement, tab: string, axis: MatrixAxis, options: readonly SegmentOption[]) {
  const label = axis.label || axis.id, choices = options.filter(o => o.on !== false).map(o => o.label);
  const details = [...cell.querySelectorAll<HTMLElement>('.cfgdetail')];
  for (const { value, label: shown } of options) {
    const head = details.find(d => d.dataset.detailId === cfgDetailId(axis.id, value))?.querySelector<HTMLElement>('.cfgdt');
    if (head) addFlag(head, flagHTML({ surface: 'configure_option', spot: 'option:' + tab + '|' + axis.id + '|' + value, label: label + ', ' + shown, everyBuild: true, about: { project: tabProject(tab), option: axis.id, value, choices } }, { room: '.cfgdetail' }));
  }
}
onFlagArrival(spot => {
  const tab = /^(?:option|note):([^|]+)\|/.exec(spot)?.[1];
  if (tab && tab !== configTab()) document.getElementById(configTabButtonId(tab))?.click();
  const detail = [...document.querySelectorAll<HTMLElement>('.cfg-selector .cfgdetail')].find(d => d.querySelector<HTMLElement>('.flagbtn')?.dataset.flagSpot === spot);
  const host = detail?.closest<HTMLElement>('.cfg-selector');
  if (!detail || !host) return;
  setConfiguration('cfgDetailKey', detail.dataset.detailId || '');
  syncCfgDetailDrawers(host);
});
function appendConfigNotice(host: HTMLElement, tab: string, dataKey: string, dataVal: string, text: string) {
  const notice = mkEl('div', 'cfgdn', text);
  addFlag(notice, flagHTML({ surface: 'configure_note', spot: 'note:' + tab + '|' + dataKey + ':' + dataVal, label: text, about: { project: tabProject(tab), notice: dataKey + ':' + dataVal } }, { room: '.cfgdn' }));
  notice.dataset[dataKey] = dataVal;
  notice.setAttribute('role', 'status');
  host.appendChild(notice);
}

export function buildConfigPanel(opts: BuildConfigPanelOptions = {}) {
  const host = cfgHost(opts.target || 'cfgSel');
  if (!host || !MATRIX_STATE.MAT) return;
  host.classList.add('cfg-selector');
  const rerender = typeof opts.rerender === 'function' ? opts.rerender : buildConfigPanel;
  const preview = typeof opts.preview === 'function' ? opts.preview : () => {};
  const syncUrl = typeof opts.syncUrl === 'function' ? opts.syncUrl : () => {};
  captureThumbs(host);
  const keepScroll = holdScroll(host);
  const ex = optExclusions();
  const ttl = opts.titleTarget === false ? null : document.querySelector(opts.titleTarget || '#cfgBar .cfgttl');
  const dims = matrixDimensions(MATRIX_STATE.MAT);
  if (dims.length) setConfiguration('cfgSize', { ...(CONFIGURATION_STATE.cfgSize || {}), ...dimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize) });
  const tabs = matrixTabs(MATRIX_STATE.MAT);
  const allCells = configurableAxisStates(MATRIX_STATE.MAT.axes, ex);
  const allDimStates = dims.map(d => ({ dim: d.tabs ? { ...d, tab: fieldTab(MATRIX_STATE.MAT, d) || '' } : d, on: dimensionApplies(d, CONFIGURATION_STATE.treeCfg) }));
  const live = ttl && MATRIX_STATE.MAT.combination ? tabs : ttl ? liveConfigTabs(tabs, [...allCells.map(s => ({ tab: s.axis.tab, on: s.on })), ...allDimStates.map(s => ({ tab: s.dim.tab, on: s.on }))]) : [];
  const activeTab = activeConfigTab(live);
  const onPage = (field: { tab?: string }) => !activeTab || fieldOnTab(field, activeTab);
  const cells = allCells.filter(s => onPage(s.axis));
  const dimStates = allDimStates.filter(s => onPage(s.dim));
  const shownDims = dimStates.map(s => s.dim);
  const cfgSig = 'matrix:' + MATRIX_STATE.MAT.axes.map(a => a.id).join('|') + (dims.length ? '+dim:' + dims.map(d => d.id).join('|') : '') + (activeTab ? '+tab:' + activeTab : '');
  if (host.dataset.cfgSig !== cfgSig) {
    host.innerHTML = '';
    host.dataset.cfgSig = cfgSig;
  }
  const setDim = (id: string, value: number) => {
    if (opts.sizeCommand) {
      runCommand(opts.sizeCommand, { key: id, value });
      return;
    }
    setConfiguration('cfgSize', { ...(CONFIGURATION_STATE.cfgSize || {}), [id]: value });
    applySizeKeys(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize);
    rerender();
    preview();
  };
  const mkAxis = (a: MatrixAxis, existing: HTMLElement | null = null): HTMLElement | null => {
    if (!a) return null;
    const w = existing || document.createElement('span');
    w.className = 'cs';
    w.dataset.axisId = a.id;
    w.innerHTML = '';
    w.appendChild(mkEl('span', 'csl', a.label || a.id));
    const segOpts: SegmentOption[] = a.values.map(v => ({ label: must(axisValueLabel(a, v, CONFIGURATION_STATE.treeCfg), 'axis value label'), value: v.code, axisLabel: a.label || a.id, on: !ex.has(a.id + '|' + v.code), lock: MATRIX_STATE.MAT?.constraints?.find(rule => rule.cells[a.id]?.[v.code] && matches(rule.when, CONFIGURATION_STATE.treeCfg))?.reason }));
    w.appendChild(mkFusedSeg(a.id, segOpts, CONFIGURATION_STATE.treeCfg[a.id], val => {
      pickCfgValue(a.id, val);
      rerender();
      preview();
    }, host));
    appendCfgDetails(w, a.id, segOpts);
    flagChoices(w, activeTab, a, segOpts);
    return w;
  };
  if (ttl) renderConfigHead(ttl, live, activeTab, host.id || '', id => {
    rememberTab(id);
    host.scrollTop = 0;
    rerender();
    preview(true);
  });
  if (activeTab) {
    host.setAttribute('role', 'tabpanel');
    host.setAttribute('aria-labelledby', configTabButtonId(activeTab));
  }
  else {
    host.removeAttribute('role');
    host.removeAttribute('aria-labelledby');
  }
  const lastOpenDim = dimStates.reduce((last, s, i) => s.on ? i : last, -1);
  const liveAxes = new Set(cells.map(c => c.axis.id));
  const existingCells = collectExistingCells(host, '.cs[data-axis-id]', 'axisId', id => liveAxes.has(id));
  const firstBuild = !existingCells.size;
  const lastOpen = cells.reduce((last, c, i) => c.on ? i : last, -1);
  cells.forEach((s, i) => mountConfigRow(host, existingCells.get(s.axis.id) || null, s.on, s.on && i === lastOpen && lastOpenDim < 0, firstBuild, prior => !prior || s.on ? mkAxis(s.axis, prior) : prior));
  const existingDims = collectExistingCells(host, '.cs[data-dim-id]', 'dimId', id => shownDims.some(d => d.id === id));
  if (shownDims.length) {
    const sizes = effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg);
    dimStates.forEach(({ dim, on }, i) => {
      const eff = effectiveDimension(dim, CONFIGURATION_STATE.treeCfg);
      const shown = on ? must(sizes[dim.id], 'size of ' + dim.id) : clampDimension(eff, CONFIGURATION_STATE.cfgSize?.[dim.id]);
      mountConfigRow(host, existingDims.get(dim.id) || null, on, on && i === lastOpenDim, firstBuild, prior => {
        const cell = prior || mkStepper(eff, shown, v => setDim(dim.id, v), host);
        syncStepper(cell, eff, shown, on);
        return cell;
      });
    });
  }
  for (const sel of ['[data-plugin-notice]', '[data-size-unstored]', '[data-member-problem]', '[data-build-choice]']) host.querySelectorAll(sel).forEach(el => el.remove());
  const unstored = unstoredSizeKey(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg);
  if (unstored && shownDims.length) appendConfigNotice(host, activeTab, 'sizeUnstored', unstored.id, unstoredSizeText(String(PROJECT_STATE.DS?.label || 'project'), String(CONFIGURATION_STATE.treeCfg[unstored.id]), unstored.values.map(v => v.code)));
  const reasons = new Set((MATRIX_STATE.MAT.constraints ?? []).flatMap(rule => matches(rule.when, CONFIGURATION_STATE.treeCfg) && cells.some(({ axis, on }) => on && rule.cells[axis.id]) ? [rule.reason] : []));
  if (activeTab && ![...cells, ...dimStates].some(({ on }) => on)) reasons.add('No options left to choose here, because the rest of your build already sets them.');
  if (reasons.size) appendConfigNotice(host, activeTab, 'memberProblem', '1', [...reasons].join(' '));
  for (const notice of pluginConfigNotices({ dataset: PROJECT_STATE.DS, matrix: MATRIX_STATE.MAT, config: CONFIGURATION_STATE.treeCfg || {}, activeTab, liveTabs: live })) {
    appendConfigNotice(host, activeTab, 'pluginNotice', notice.key, notice.text);
  }
  positionThumbs(host);
  syncCfgDetailDrawers(host);
  keepScroll();
  syncUrl();
}
