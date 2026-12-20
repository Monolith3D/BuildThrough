import { PROJECT_STATE } from './state-project.js';
import { at } from './checked.js';
import { formatBuilderHash, readBuilderRoute, type BuilderRouteView } from './builder-route.js';
import { cfgCode, esc } from './util.js';
import { bindCommand, enterDialogMode, exitDialogMode, refreshDialogOpen, registerCommand, unregisterCommand } from './app-control.js';
import { CLOSE_MARK_HTML } from './primitives.js';

export type DialogButtonType = 'cancel' | 'neutral' | 'primary' | 'danger';
type DialogKeyResult = boolean | 'handled';
type AttributeMap = Record<string, string | number | boolean | null | undefined>;
interface ShareRouteOptions {
  view?: string;
  stage?: number;
  stageSlug?: string;
  step?: number
}
export interface DialogAction {
  label?: string;
  type?: DialogButtonType;
  tone?: string;
  className?: string;
  disabled?: boolean;
  placement?: string;
  closeFirst?: boolean;
  onClick?: (event: Event | undefined, button: HTMLElement, shell: DialogShell) => unknown;
}
export interface DialogShell {
  back: HTMLDivElement;
  close: () => void;
  onKey: (handler: (event: KeyboardEvent) => DialogKeyResult) => void;
  onClose: (handler: () => void) => void;
  show: (focusSelector?: string) => void;
  modeId: string;
  q: (selector: string) => HTMLElement | null;
}

const SHARE_ROUTE_VIEWS = new Set(['projects', 'builder', 'guide', 'config', 'deliv', 'preview']);
const BUILDER_HTML_RE = /(^|\/)builder\.html$/i;
let dlgSeq = 0;
const openDialogs = new Set<() => void>();
export const dismissDialogs = (): void => { [...openDialogs].forEach(dismiss => { dismiss(); }); };

export const DIALOG_BUTTON_TYPES = Object.freeze({ cancel: 'cancel', neutral: 'neutral', primary: 'primary', danger: 'danger' });
const ROLE_CLASS: Record<string, string> = { cancel: 'dcancel', neutral: 'dneutral', primary: 'dok', danger: 'dok danger' };

export function shareLink(_withProgress: boolean, routeOpts: ShareRouteOptions = {}) {
  const code = (typeof cfgCode === 'function' && cfgCode()) || '';
  const current = readBuilderRoute(location);
  const u = new URL(location.href);
  if (BUILDER_HTML_RE.test(u.pathname)) u.searchParams.delete('builder'); else u.searchParams.set('builder', '1');
  ['project', 'c', 'build', 'view', 'stage', 'p'].forEach(k => u.searchParams.delete(k));
  const view = (typeof routeOpts.view === 'string' && SHARE_ROUTE_VIEWS.has(routeOpts.view) ? routeOpts.view : 'builder') as BuilderRouteView;
  u.hash = formatBuilderHash({ project: current.project || PROJECT_STATE.projKey || '', code: code || current.code, view, stage: view === 'preview' ? (routeOpts.stageSlug || current.stage) : '', step: view === 'preview' ? (routeOpts.step || 0) : 0 });
  return u.toString();
}

export function dialogButtonClass(action: DialogAction = {}) {
  const cls = String(action.className || '');
  return ('dbtn ' + (ROLE_CLASS[action.type || inferredButtonType(action, cls)] || 'dneutral') + ' ' + cls).trim();
}
function inferredButtonType(action: DialogAction, cls: string) {
  if (action.tone === 'danger') return 'danger';
  if (/\bdok\b/.test(cls)) return 'primary';
  if (/\bdcancel\b/.test(cls)) return 'cancel';
  return 'neutral';
}

export function dialogActionBar(actions: DialogAction[] = []) {
  const leading: string[] = [], trailing: string[] = [];
  actions.forEach((action, i) => {
    const a = action || {};
    (a.placement === 'start' ? leading : trailing).push('<button type="button" class="' + esc(dialogButtonClass(a)) + '" data-dlg-act="' + i + '"' + (a.disabled ? ' disabled' : '') + '>' + esc(a.label || 'Action') + '</button>');
  });
  return '<div class="dacts">' + (leading.length ? '<div class="dacts-start">' + leading.join('') + '</div>' : '') + (trailing.length ? '<div class="dacts-end">' + trailing.join('') + '</div>' : '') + '</div>';
}

export function dialogFrameHTML({ title = '', subtitle = '', bodyHTML = '', bodyClass = '', actions = null, actionsHTML = '' }: { title?: string; subtitle?: string; bodyHTML?: string; bodyClass?: string; actions?: DialogAction[] | null; actionsHTML?: string } = {}) {
  const footer = actionsHTML || (Array.isArray(actions) && actions.length ? dialogActionBar(actions) : '');
  return '<header class="dialog-head"><div class="dialog-heading"><h2 class="dtitle">' + esc(title) + '</h2>'
    + (subtitle ? '<p class="dsubtitle">' + esc(subtitle) + '</p>' : '')
    + '</div><button type="button" class="dialog-close" data-dialog-close aria-label="Close">' + CLOSE_MARK_HTML + '</button></header>'
    + '<div class="dialog-body' + (bodyClass ? ' ' + esc(bodyClass) : '') + '" role="document">' + (bodyHTML || '') + '</div>'
    + (footer ? '<footer class="dialog-foot">' + footer + '</footer>' : '');
}

const attrHTML = (name: string, value: unknown) => {
  if (value === false || value == null) return '';
  if (value === true) return ' ' + esc(name);
  return ' ' + esc(name) + '="' + esc(value) + '"';
};
const attrsHTML = (attrs: AttributeMap = {}) => Object.entries(attrs || {}).map(([k, v]) => attrHTML(k, v)).join('');
export const chromeActionBarHTML = (innerHTML: string, className = '') => '<div class="chrome-actions' + (className ? ' ' + esc(className) : '') + '">' + (innerHTML || '') + '</div>';
export const chromeChoiceGroupHTML = (innerHTML: string, className = '') => '<div class="chrome-choice-group' + (className ? ' ' + esc(className) : '') + '">' + (innerHTML || '') + '</div>';

export function chromeQuestionHTML({ title = '', body = '', contentHTML = '', actionsHTML = '', className = '' }: { title?: string; body?: string; contentHTML?: string; actionsHTML?: string; className?: string } = {}) {
  return '<article class="chrome-question' + (className ? ' ' + esc(className) : '') + '"><header class="chrome-question-head"><h3>' + esc(title) + '</h3>'
    + (body ? '<p>' + esc(body) + '</p>' : '') + '</header>'
    + (contentHTML ? '<div class="chrome-question-body">' + contentHTML + '</div>' : '')
    + (actionsHTML ? chromeActionBarHTML(actionsHTML) : '') + '</article>';
}

export function chromeChoiceHTML({ tag = 'button', title = '', note = '', noteLabel = 'Means', detail = '', selected = false, multi = false, mark = null, mode = '', className = '', attrs = {}, extraHTML = '' }: { tag?: string; title?: string; note?: string; noteLabel?: string; detail?: string; selected?: boolean; multi?: boolean; mark?: boolean | null; mode?: string; className?: string; attrs?: AttributeMap; extraHTML?: string } = {}) {
  const t = tag === 'label' ? 'label' : 'button';
  const choiceMode = mode || (multi ? 'multi' : 'single');
  const showMark = mark == null ? choiceMode !== 'none' : !!mark;
  const classes = ['chrome-choice', selected ? 'on' : '', 'mode-' + choiceMode, showMark ? 'marked' : '', className || ''].filter(Boolean).join(' ');
  return '<' + t + (t === 'button' ? ' type="button"' : '') + ' class="' + esc(classes) + '"' + attrsHTML(attrs) + '>'
    + (showMark ? '<span class="chrome-choice-mark" aria-hidden="true"></span>' : '')
    + '<span class="chrome-choice-copy"><b>' + esc(title) + '</b>' + (note ? '<small>' + (noteLabel ? '<span>' + esc(noteLabel) + '</span>' : '') + esc(note) + '</small>' : '') + (detail ? '<em class="chrome-choice-detail">' + esc(detail) + '</em>' : '') + '</span>'
    + (extraHTML || '') + '</' + t + '>';
}

export function chromeInputSuffixHTML({ value = '', suffix = '', className = '', attrs = {} }: { value?: unknown; suffix?: string; className?: string; attrs?: AttributeMap } = {}) {
  return '<span class="chrome-input-suffix' + (className ? ' ' + esc(className) : '') + '"><input' + attrsHTML(attrs) + ' value="' + esc(value) + '">' + (suffix ? '<em>' + esc(suffix) + '</em>' : '') + '</span>';
}

function wireDialogActions(sh: DialogShell, actions: DialogAction[]) {
  actions.forEach((a, i) => {
    const b = sh.q('[data-dlg-act="' + i + '"]');
    if (!b) return;
    const cmd = sh.modeId + ':action:' + i;
    registerCommand(cmd, d => {
      const e = d && typeof d === 'object' && 'event' in d && d.event instanceof Event ? d.event : undefined;
      if (a.closeFirst) sh.close();
      a.onClick?.(e, b, sh);
    });
    sh.onClose(() => unregisterCommand(cmd));
    bindCommand(b, cmd, { keyboard: false, stopPropagation: true });
  });
}

const focusNoScroll = (el: HTMLElement) => { try { el.focus({ preventScroll: true }); } catch { el.focus(); } };

export function dialogShell(innerHTML: string, dlgClass = '', onDismiss?: (() => void) | null): DialogShell {
  const back = document.createElement('div');
  back.className = 'dlgback';
  back.innerHTML = `<div class="dlg${dlgClass ? ' ' + dlgClass : ''}" role="dialog" aria-modal="true" tabindex="-1">${innerHTML}</div>`;
  document.body.appendChild(back);
  back.dataset.visible = '1';
  let key: ((event: KeyboardEvent) => DialogKeyResult) | null = null, closing = false;
  const modeId = 'dialog:' + String(++dlgSeq);
  const closeHooks: Array<() => void> = [];
  const q = (selector: string) => back.querySelector<HTMLElement>(selector);
  const panel = q('.dlg');
  if (!panel) throw new Error('Dialog panel unavailable');
  const title = q('.dtitle'), activeEl = document.activeElement;
  const activeOpener = activeEl instanceof HTMLElement && activeEl.isConnected ? activeEl : null;
  const opener = activeOpener?.closest?.('.builder-menu')?.querySelector<HTMLElement>('.builder-menu-btn') ?? activeOpener;
  if (title) {
    title.id = modeId.replace(/[^a-z0-9_-]/gi, '-') + '-title';
    panel.setAttribute('aria-labelledby', title.id);
  }
  const focusable = () => [...back.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')]
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && !el.hidden && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const reveal = (focusSel?: string) => {
    if (closing || !back.parentNode) return;
    back.dataset.visible = '1';
    back.classList.add('show');
    focusNoScroll((focusSel && q(focusSel)) || panel);
  };
  const close = () => {
    if (closing || !back.parentNode) return;
    closing = true;
    openDialogs.delete(dismiss);
    closeHooks.splice(0).forEach(fn => { try { fn(); } catch {} });
    back.dataset.closing = '1';
    exitDialogMode(modeId, { closing: true });
    back.classList.remove('show');
    delete back.dataset.visible;
    setTimeout(() => {
      back.remove();
      refreshDialogOpen();
      if (opener?.isConnected) focusNoScroll(opener);
    }, 160);
  };
  const dismiss = () => { if (onDismiss) onDismiss(); else close(); };
  openDialogs.add(dismiss);
  enterDialogMode(modeId, {
onKey: e => {
      if (e.key === 'Tab') {
        const list = focusable();
        if (!list.length) {
          panel.focus();
          return true;
        }
        const first = at(list, 0);
        const last = at(list, list.length - 1);
        const active = list.findIndex(el => el === document.activeElement);
        if (e.shiftKey && active <= 0) {
          last.focus();
          return true;
        }
        if (!e.shiftKey && (active < 0 || document.activeElement === last)) {
          first.focus();
          return true;
        }
      }
      const handled = key?.(e);
      if (handled) return handled;
      if (e.key === 'Escape') {
        dismiss();
        return true;
      }
      return 'handled';
    }, onExit: () => { if (!closing) close(); }
});
  back.addEventListener('mousedown', e => { if (e.target === back) dismiss(); });
  q('[data-dialog-close]')?.addEventListener('click', dismiss);
  return {
    back, close, modeId, q,
    onKey: fn => { key = fn; },
    onClose: fn => { if (typeof fn === 'function') closeHooks.push(fn); },
    show: focusSel => {
      reveal(focusSel);
      requestAnimationFrame(() => reveal(focusSel));
      setTimeout(() => reveal(focusSel), 40);
    }
  };
}

export function setLookLockControlState(root: HTMLElement | null | undefined, locked: boolean) {
  if (!root) return !!locked;
  root.dataset.lookLocked = locked ? '1' : '0';
  let note = root.querySelector<HTMLElement>('[data-look-lock-note]');
  if (!note && typeof document !== 'undefined') {
    note = document.createElement('div');
    note.className = 'look-lock-note';
    note.setAttribute('data-look-lock-note', '');
    root.insertBefore(note, root.firstChild || null);
  }
  if (note) {
    note.hidden = !locked;
    note.textContent = 'Look locked: global appearance is read-only.';
  }
  root.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement>('input, button, select, textarea').forEach(el => {
    el.disabled = !!locked;
    if (locked) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');
  });
  return !!locked;
}

export function confirmDialog(opts: { confirmType?: DialogButtonType; tone?: string; thirdText?: string; confirmText?: string; title?: string; message?: string } = {}): Promise<'cancel' | 'third' | 'confirm'> {
  return new Promise(resolve => {
    let done: (value: 'cancel' | 'third' | 'confirm') => void = () => {};
    const confirmType = opts.confirmType || (opts.tone === 'danger' ? DIALOG_BUTTON_TYPES.danger : DIALOG_BUTTON_TYPES.primary);
    const actions: DialogAction[] = [
      ...(opts.thirdText ? [{ label: opts.thirdText, type: DIALOG_BUTTON_TYPES.neutral, className: 'dthird', onClick: () => done('third') }] : []),
      { label: opts.confirmText || 'Continue', type: confirmType, onClick: () => done('confirm') }
    ];
    const sh = dialogShell(dialogFrameHTML({ title: opts.title || '', bodyHTML: `<div class="dmsg">${esc(opts.message || '')}</div>`, actions }), '', () => done('cancel'));
    done = v => {
      sh.close();
      resolve(v);
    };
    wireDialogActions(sh, actions);
    sh.onKey(e => {
      if (e.key === 'Escape') {
        done('cancel');
        return true;
      }
      if (e.key === 'Enter') {
        done('confirm');
        return true;
      }
      return 'handled';
    });
    sh.show('.dok');
  });
}

export async function genQrSvg(url: string) {
  const m = await import('../assets/vendor/qrcode-1.5.4.mjs');
  const QR = (m.default || m) as { toString: (url: string, options: object) => Promise<string> | string };
  const token = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  return await QR.toString(url, { type: 'svg', margin: 1, color: { dark: token('--qr-dark', 'rgb(12, 12, 12)'), light: token('--qr-light', 'rgb(255, 255, 255)') } });
}

export function shareDialog(opts: { url?: (withProgress: boolean) => string; route?: ShareRouteOptions } = {}) {
  let shown = false, qrTok = 0;
  const address = typeof opts.url === 'function' ? opts.url(false) : shareLink(false, opts.route || {}), url = () => address;
  const drawQr = () => {
    card.classList.remove('qrhidden');
    card.innerHTML = '<span class="qrslot">Generating&hellip;</span>';
    const my = ++qrTok;
    genQrSvg(url())
      .then(svg => { if (my === qrTok) card.innerHTML = svg; })
      .catch(() => {
        if (my === qrTok) card.innerHTML = '<span class="qrslot">The QR code needs a connection. Use Copy link.</span>';
      });
  };
  const actions: DialogAction[] = [
    {
      label: 'Show QR code', type: DIALOG_BUTTON_TYPES.neutral, className: 'dqr', placement: 'start', onClick: (_e, b) => {
        shown = !shown;
        b.textContent = shown ? 'Hide QR code' : 'Show QR code';
        b.setAttribute('aria-expanded', String(shown));
        if (shown) drawQr();
        else {
          qrTok++;
          card.classList.add('qrhidden');
        }
      }
    },
    {
      label: 'Copy link', type: DIALOG_BUTTON_TYPES.primary, className: 'dcopy', onClick: async (_e, b) => {
        const link = url();
        let ok = false, manual = false;
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(link);
            ok = true;
          }
        } catch {}
        if (!ok) {
          try {
            window.prompt('Copy this link to share the build:', link);
            manual = true;
          } catch {}
        }
        if (manual) return;
        const old = b.textContent;
        b.textContent = ok ? 'Copied ✓' : 'Copy failed';
        setTimeout(() => { b.textContent = old; }, 1400);
      }
    }
  ];
  const body = `<div class="dmsg">This link opens this exact build: continue the assembly, change the options or download the BOM.</div><div class="qrlink"></div><div class="qrcard qrhidden" id="shareQr" role="img" aria-label="QR code of this build's link"></div>`;
  const sh = dialogShell(dialogFrameHTML({ title: 'Share this build', bodyHTML: body, actions }), 'qrdlg');
  const link = sh.q('.qrlink'), qrCard = sh.q('.qrcard');
  if (!link || !qrCard) return sh;
  const card: HTMLElement = qrCard;
  link.innerHTML = esc(url()).replace(/([/-])/g, '$1<wbr>');
  wireDialogActions(sh, actions);
  const qrButton = sh.q('.dqr');
  qrButton?.setAttribute('aria-expanded', 'false');
  qrButton?.setAttribute('aria-controls', 'shareQr');
  sh.onKey(e => {
    if (e.key === 'Escape') {
      sh.close();
      return true;
    }
    return 'handled';
  });
  sh.show('.dcopy');
  return sh;
}
