interface HTMLDialogElement {
  mUiReturnFocus?: HTMLElement | null;
}

interface Window {
  MonolithUI: Readonly<{
    version: string;
    enhance: (root?: ParentNode | null) => ParentNode;
    select: (tab: HTMLElement) => void;
  }>;
}

(function (global: Window) {
  "use strict";

  const ROW_CLEARANCE_PX = 44;
  const ARROWS = { back: 'M10 3.5 5.5 8l4.5 4.5', forward: 'M6 3.5 10.5 8 6 12.5' };

  const listOf = (tab: Element) => tab.closest<HTMLElement>('[data-m-ui-tabs]');
  const tabsOf = (list: HTMLElement) => Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const enabled = (tab: HTMLButtonElement) => !tab.disabled && tab.getAttribute('aria-disabled') !== 'true';
  const panelOf = (tab: Element) => document.getElementById(tab.getAttribute('aria-controls') || '');

  function markRow(row: HTMLElement): void {
    const before = row.scrollLeft > 2, after = row.scrollLeft + row.clientWidth < row.scrollWidth - 2;
    const wrap = row.parentElement?.matches('.m-ui-tabrow') ? row.parentElement : null;
    for (const element of [row, wrap]) {
      if (!element) continue;
      if (before || after) element.dataset.mUiMore = before && after ? 'both' : before ? 'start' : 'end';
      else delete element.dataset.mUiMore;
    }
  }

  interface RowSlide { target: number; at: number; rearm?: boolean }
  const rowSlides = new WeakMap<HTMLElement, RowSlide>();

  function scrollRow(row: HTMLElement, left: number, smooth: boolean): void {
    const max = Math.max(0, row.scrollWidth - row.clientWidth);
    const target = Math.max(0, Math.min(max, left));
    const prev = rowSlides.get(row);
    const animated = (smooth || !!prev) && !global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const near = Math.abs(target - row.scrollLeft) < 1;
    const rearm = !!prev && animated && near;
    if (animated && (!near || rearm)) {
      const slide: RowSlide = { target, at: performance.now(), ...(rearm ? { rearm: true } : {}) };
      rowSlides.set(row, slide);
      if (rearm) {
        global.requestAnimationFrame(() => global.requestAnimationFrame(() => {
          if (rowSlides.get(row) === slide && slide.rearm) {
            slide.rearm = false;
            if (Math.abs(row.scrollLeft - slide.target) < 1) rowSlides.delete(row);
          }
        }));
      }
    } else rowSlides.delete(row);
    row.scrollTo({ left: target, behavior: animated ? 'smooth' : 'instant' });
  }

  function reveal(item: Element, smooth: boolean): void {
    const row = item.closest<HTMLElement>('[data-m-ui-row]');
    if (!row) return;
    const at = row.scrollLeft, slide = rowSlides.get(row), aim = smooth && slide ? slide.target : at;
    const width = row.clientWidth, box = item.getBoundingClientRect();
    const start = box.left - row.getBoundingClientRect().left + at - ROW_CLEARANCE_PX;
    const end = start + box.width + 2 * ROW_CLEARANCE_PX;
    if (width && (start < aim || end > aim + width)) scrollRow(row, start < aim ? start : Math.min(start, end - width), smooth);
    else if (!smooth && slide) scrollRow(row, at, false);
    markRow(row);
  }

  function turnRow(row: HTMLElement, forward: boolean): void {
    const at = row.scrollLeft, aim = rowSlides.get(row)?.target ?? at, shift = aim - at;
    const view = row.getBoundingClientRect(), left = view.left + ROW_CLEARANCE_PX + shift, right = view.right - ROW_CLEARANCE_PX + shift;
    const boxes = Array.from(row.children, child => child.getBoundingClientRect()).filter(box => box.width);
    const next = forward ? boxes.find(box => box.right > right + 1) : boxes.reverse().find(box => box.left < left - 1);
    if (!next) return;
    const whole = forward ? next.left - left : right - next.right, rest = forward ? next.right - right : left - next.left;
    const step = whole > 1 ? whole : Math.min(rest, right - left);
    scrollRow(row, aim + (forward ? step : -step), true);
  }

  function rowArrow(row: HTMLElement, direction: 'back' | 'forward'): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'm-ui-tabrow__arrow';
    button.dataset.direction = direction;
    button.tabIndex = -1;
    button.setAttribute('aria-hidden', 'true');
    button.innerHTML = '<svg viewBox="0 0 16 16"><path d="' + ARROWS[direction] + '"/></svg>';
    button.addEventListener('click', () => { turnRow(row, direction === 'forward'); });
    return button;
  }

  const rowSizes = new ResizeObserver(entries => {
    for (const entry of entries) if (entry.target instanceof HTMLElement) { rowSlides.delete(entry.target); markRow(entry.target); }
  });

  function enhanceRows(root: ParentNode): void {
    root.querySelectorAll<HTMLElement>('[data-m-ui-row]:not([data-m-ui-row="ready"])').forEach(row => {
      row.dataset.mUiRow = 'ready';
      if (row.matches('.m-ui-tabs')) {
        const wrap = document.createElement('div');
        wrap.className = 'm-ui-tabrow';
        row.before(wrap);
        wrap.append(row, rowArrow(row, 'back'), rowArrow(row, 'forward'));
      }
      const child = (event: Event) => Array.from(row.children).find(item => event.target instanceof Node && item.contains(event.target));
      let settleTimer = 0;
      const clearSlide = () => {
        if (settleTimer) { global.clearTimeout(settleTimer); settleTimer = 0; }
        rowSlides.delete(row);
      };
      row.addEventListener('scroll', () => {
        const slide = rowSlides.get(row);
        if (slide?.rearm && Math.abs(row.scrollLeft - slide.target) >= 1) {
          slide.rearm = false;
          row.scrollTo({ left: slide.target, behavior: 'smooth' });
        } else if (slide && !('onscrollend' in row)) {
          if (settleTimer) global.clearTimeout(settleTimer);
          settleTimer = global.setTimeout(() => { settleTimer = 0; rowSlides.delete(row); }, 150);
        }
        markRow(row);
      }, { passive: true });
      row.addEventListener('scrollend', () => {
        const slide = rowSlides.get(row);
        if (!slide || Math.abs(row.scrollLeft - slide.target) <= 2 || performance.now() - slide.at > 150) clearSlide();
      }, { passive: true });
      row.addEventListener('touchmove', clearSlide, { passive: true });
      row.addEventListener('click', event => { const item = child(event); if (item) reveal(item, true); });
      row.addEventListener('focusin', event => { const item = child(event); if (item?.matches(':focus-visible')) reveal(item, true); });
      row.addEventListener('wheel', event => {
        if (event.ctrlKey) return;
        clearSlide();
        if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
        const at = row.scrollLeft;
        scrollRow(row, at + event.deltaY, false);
        if (row.scrollLeft !== at) event.preventDefault();
      }, { passive: false });
      rowSizes.observe(row);
      markRow(row);
    });
  }

  function choose(tab: HTMLElement): void {
    const list = listOf(tab), shown = panelOf(tab);
    if (!list) return;
    for (const item of tabsOf(list)) {
      item.setAttribute('aria-selected', String(item === tab));
      item.tabIndex = item === tab ? 0 : -1;
      const panel = panelOf(item);
      if (panel && panel !== shown) panel.hidden = true;
    }
    if (shown) shown.hidden = false;
  }

  function select(tab: HTMLElement): void {
    choose(tab);
    reveal(tab, false);
  }

  function enhanceTabs(root: ParentNode): void {
    root.querySelectorAll<HTMLElement>('[data-m-ui-tabs]').forEach(list => {
      if (list.dataset.mUiEnhanced === 'true') return;
      list.dataset.mUiEnhanced = 'true';
      const tabAt = (event: Event) => tabsOf(list).find(tab => enabled(tab) && event.target instanceof Node && tab.contains(event.target));
      list.addEventListener('click', event => {
        const tab = tabAt(event);
        if (tab) choose(tab);
      }, { capture: true });
      list.addEventListener('keydown', event => {
        const vertical = list.getAttribute('aria-orientation') === 'vertical', tabs = tabsOf(list).filter(enabled), tab = tabAt(event);
        const at = tab ? tabs.indexOf(tab) : -1;
        const to = at < 0 ? -1 : event.key === (vertical ? 'ArrowDown' : 'ArrowRight') ? (at + 1) % tabs.length
          : event.key === (vertical ? 'ArrowUp' : 'ArrowLeft') ? (at - 1 + tabs.length) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1;
        const next = tabs[to];
        if (!next) return;
        event.preventDefault();
        next.click();
        next.focus({ preventScroll: true });
      });
      const tabs = tabsOf(list).filter(enabled), first = tabs.find(tab => tab.getAttribute('aria-selected') === 'true') || tabs[0];
      if (first) select(first);
    });
  }

  function enhanceDialogs(root: ParentNode): void {
    root.querySelectorAll<HTMLElement>('[data-m-ui-dialog-open]').forEach(function (trigger) {
      if (trigger.dataset.mUiEnhanced === 'true') return;
      trigger.dataset.mUiEnhanced = 'true';
      trigger.addEventListener('click', function () {
        const dialogId = trigger.getAttribute('data-m-ui-dialog-open');
        const dialog = dialogId ? document.getElementById(dialogId) : null;
        if (dialog instanceof HTMLDialogElement) {
          dialog.mUiReturnFocus = trigger;
          dialog.showModal();
        }
      });
    });
    root.querySelectorAll<HTMLButtonElement>('[data-m-ui-dialog-close]').forEach(function (trigger) {
      if (trigger.dataset.mUiEnhanced === 'true') return;
      trigger.dataset.mUiEnhanced = 'true';
      trigger.addEventListener('click', function () {
        const dialog = trigger.closest<HTMLDialogElement>('dialog');
        if (dialog) dialog.close(trigger.value || 'close');
      });
    });
    root.querySelectorAll<HTMLDialogElement>('dialog.m-ui-dialog').forEach(function (dialog) {
      if (dialog.dataset.mUiCloseEnhanced === 'true') return;
      dialog.dataset.mUiCloseEnhanced = 'true';
      dialog.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || !dialog.open) return;
        event.preventDefault();
        dialog.close('cancel');
      });
      dialog.addEventListener('close', function () {
        if (dialog.mUiReturnFocus) {
          dialog.mUiReturnFocus.focus();
        }
        dialog.mUiReturnFocus = null;
      });
    });
  }

  function enhance(root?: ParentNode | null): ParentNode {
    const scope = root && (root as { querySelectorAll?: ParentNode['querySelectorAll'] }).querySelectorAll ? root : document;
    enhanceRows(scope);
    enhanceTabs(scope);
    enhanceDialogs(scope);
    return scope;
  }

  global.MonolithUI = Object.freeze({ version: '2.2.0', enhance: enhance, select: select });
})(window);
