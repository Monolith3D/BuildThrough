import { builderRouteUrl, projectPaths, readBuilderRoute, routeProjects } from './builder-route.js';
import { staticBundleId } from './data-transport.js';
import { CLOSE_MARK_HTML, escHTML } from './primitives.js';
import { buildNow, currentFlagKey, flagArrival, flagSubject, openFlagArrival, showFlagged, type FlagPlace, type FlagReceiver, type FlagRecord, type FlagSubject } from './flags.js';
import { GUIDE_STATE } from './state-guide.js';
import { PROJECT_STATE } from './state-project.js';
import { showNotice } from './status-chrome.js';

const ARRIVAL_TRIES = 80, ARRIVAL_WAIT_MS = 150, ARRIVED_MS = 5000, NOTICE_MS = 6000, REDRAW_MS = 1000, ADDRESS_PARAMS = ['guide', 'pick'];
let receiver: FlagReceiver;
let openKey = '';
let panel: HTMLElement | null = null;
let touch = false, noteHeld = false;
let lost: ReturnType<typeof setTimeout> | undefined;
const drafts = new Map<string, string>();

const buttonsOf = (key: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.flagbtn')].filter(b => b.dataset.flag === key);
const shown = (el: HTMLElement): boolean => el.getClientRects().length > 0;
const roomOf = (button: HTMLElement): HTMLElement | null => button.closest<HTMLElement>((button.dataset.flagRoom || '*').replace(/^\+/, '')) ?? button.parentElement;
const seated = (button: HTMLElement): boolean => {
  const room = roomOf(button);
  return !!panel && !!room && (button.dataset.flagRoom?.startsWith('+') ? room.nextElementSibling : panel.parentElement === room ? panel : null) === panel;
};
const noteOf = (): HTMLTextAreaElement | null => panel?.querySelector<HTMLTextAreaElement>('.flagnote') ?? null;

function statusText(record: FlagRecord): string {
  const { words } = receiver;
  return record.status === 'sent' ? words.sent : record.status === 'refused' ? words.refused : words.waiting;
}

function paint(): void {
  if (panel && receiver.record(openKey).status === 'none') { closePanel(); return; }
  document.querySelectorAll<HTMLElement>('.flagbtn').forEach(button => {
    const key = currentFlagKey(button);
    showFlagged(button, receiver.record(key).status !== 'none');
    button.setAttribute('aria-expanded', String(!!panel && key === openKey));
  });
  if (!panel) return;
  const record = receiver.record(openKey);
  const status = panel.querySelector('.flagstatus');
  if (status) status.textContent = statusText(record);
  panel.querySelectorAll<HTMLElement>('[data-flag-reason]').forEach(chip => {
    const on = record.reasons.includes(chip.dataset.flagReason || '');
    chip.classList.toggle('on', on);
    chip.setAttribute('aria-pressed', String(on));
  });
}

function panelHTML(key: string, again: boolean): string {
  const { words } = receiver, subject = flagSubject(key), record = receiver.record(key);
  const reasons = subject ? receiver.reasons(subject) : [];
  return '<div class="flaghead"><b>' + escHTML(again ? words.again : words.flagged) + '</b> <span class="flagstatus" role="status"></span> <button type="button" class="flagundo" data-flag-act="undo">' + escHTML(words.undo) + '</button></div>'
    + '<button type="button" class="flagclose" data-flag-act="close" aria-label="' + escHTML(words.close) + '" title="' + escHTML(words.close) + '">' + CLOSE_MARK_HTML + '</button>'
    + (reasons.length ? '<div class="flagreasons" role="group" aria-label="' + escHTML(words.more) + '">' + reasons.map(r => '<button type="button" class="flagchip" data-flag-reason="' + escHTML(r.id) + '" aria-pressed="false">' + escHTML(r.label) + '</button>').join('') + '</div>' : '')
    + '<div class="flagwrite"><textarea class="flagnote" rows="3" autocomplete="off" enterkeyhint="send" aria-describedby="flagcount" placeholder="' + escHTML(record.noted ? words.noted : words.note) + '" aria-label="' + escHTML(words.note) + '"></textarea><button type="button" class="flagsend" data-flag-act="send" disabled>' + escHTML(words.send) + '</button></div>'
    + '<div class="flagcount" id="flagcount" role="status"></div>'
    + '<div class="flagfoot">' + escHTML(words.privacy) + '</div>';
}

function closePanel(focus = false): void {
  const key = openKey, draft = noteOf()?.value ?? '';
  if (draft) drafts.set(key, draft); else drafts.delete(key);
  panel?.remove();
  panel = null;
  openKey = '';
  paint();
  if (focus) buttonsOf(key).find(shown)?.focus({ preventScroll: true });
}

function seat(button: HTMLElement): void {
  const room = roomOf(button);
  if (panel && room) { if (button.dataset.flagRoom?.startsWith('+')) room.after(panel); else room.append(panel); }
}

function flagPlace(subject: FlagSubject): FlagPlace {
  const guide = subject.surface === 'guide_step' || subject.surface === 'assemble_part' ? GUIDE_STATE.GUIDE : null;
  const route = readBuilderRoute(), build = route.project ? buildNow() : '';
  const url = new URL(builderRouteUrl({ ...route, code: build }, { preserveBuilder: true }));
  const kept = new URLSearchParams();
  for (const name of ADDRESS_PARAMS) {
    const value = url.searchParams.get(name);
    if (value) kept.set(name, value);
  }
  const query = kept.toString();
  return {
    address: (projectPaths() ? url.pathname.slice(1) : url.pathname.split('/').pop() || '') + (query ? '?' + query : '') + url.hash,
    projects: routeProjects(route), build,
    guideProject: guide ? String(PROJECT_STATE.projKey || '') : '',
    guideRev: Number(guide?.rev || 0) || 0,
    bundle: staticBundleId() || '',
  };
}

function reveal(): void {
  if (panel?.parentElement instanceof HTMLDetailsElement) panel.parentElement.open = true;
  panel?.scrollIntoView({ block: 'nearest' });
}

function openPanel(button: HTMLElement, key: string, again: boolean): void {
  if (panel) closePanel();
  openKey = key;
  panel = document.createElement('div');
  panel.className = 'flagpanel';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', button.getAttribute('aria-label') || receiver.words.ask);
  panel.innerHTML = panelHTML(key, again);
  const note = noteOf();
  if (note) note.value = drafts.get(key) ?? '';
  seat(button);
  syncSend();
  paint();
  reveal();
}

const count = (n: number): string => n.toLocaleString('en-US');

function syncSend(): void {
  const note = noteOf(), send = panel?.querySelector<HTMLButtonElement>('.flagsend'), counter = panel?.querySelector<HTMLElement>('.flagcount');
  if (!note || !send || !counter) return;
  const { length } = note.value.trim(), over = length > receiver.noteMax, said = over ? count(length) + ' / ' + count(receiver.noteMax) : '';
  send.disabled = !length || over;
  note.setAttribute('aria-invalid', String(over));
  if (counter.textContent !== said) counter.textContent = said;
}

function press(button: HTMLElement): void {
  const key = currentFlagKey(button), subject = flagSubject(key);
  if (!subject) return;
  const again = receiver.record(key).status !== 'none';
  if (!again) receiver.press({ ...subject, key, place: flagPlace(subject), touch });
  if (panel && openKey === key) {
    const head = panel.querySelector('.flaghead b');
    if (head && again) head.textContent = receiver.words.again;
    paint();
    reveal();
    return;
  }
  openPanel(button, key, again);
}

const over = (): boolean => {
  const ended = receiver.record(openKey).status === 'none';
  if (ended) closePanel();
  return ended;
};

function sendNote(): void {
  const input = noteOf(), note = input?.value.trim();
  if (!input || !note || note.length > receiver.noteMax || over()) return;
  receiver.add(openKey, { note });
  input.value = '';
  input.placeholder = receiver.words.noted;
  syncSend();
}

function toggleReason(id: string): void {
  if (over()) return;
  const reasons = new Set(receiver.record(openKey).reasons);
  if (!reasons.delete(id)) reasons.add(id);
  receiver.add(openKey, { reasons: [...reasons] });
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;
function say(text: string): void {
  showNotice(text);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { showNotice(null); }, NOTICE_MS);
}

function act(kind: string): void {
  if (kind === 'close') closePanel(true);
  else if (kind === 'send') sendNote();
  else if (kind === 'undo') {
    const key = openKey, note = noteOf();
    if (note) note.value = '';
    closePanel(true);
    receiver.undo(key);
    buttonsOf(key).forEach(button => { button.title = receiver.words.undone; });
  }
}

const inFlag = (event: Event): Element | null => event.target instanceof Element ? event.target.closest('.flagbtn, .flagpanel') : null;

function onClick(event: MouseEvent): void {
  const own = inFlag(event), target = event.target;
  if (!own || !(target instanceof Element)) return;
  event.stopPropagation();
  const button = target.closest<HTMLElement>('.flagbtn'), action = target.closest<HTMLElement>('[data-flag-act]'), chip = target.closest<HTMLElement>('[data-flag-reason]');
  if (button) press(button);
  else if (action) act(action.dataset.flagAct || '');
  else if (chip) toggleReason(chip.dataset.flagReason || '');
}

function onKey(event: KeyboardEvent): void {
  const own = inFlag(event);
  if (!own) return;
  const writing = event.target instanceof HTMLTextAreaElement;
  if (event.key === 'Escape' && panel) {
    event.preventDefault();
    event.stopPropagation();
    closePanel(true);
  } else if (writing || event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation();
    if (writing && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendNote();
    } else if (event.repeat && !writing) event.preventDefault();
  }
}

function reseat(): void {
  pointOut();
  if (!panel) return;
  const buttons = buttonsOf(openKey), button = buttons.find(b => shown(b) && seated(b)) ?? buttons.find(shown) ?? buttons[0];
  if (!button) {
    panel.remove();
    lost ??= setTimeout(() => {
      lost = undefined;
      if (panel && !buttonsOf(openKey).length) closePanel();
    }, REDRAW_MS);
    return;
  }
  if (seated(button)) return;
  seat(button);
  if (noteHeld && document.activeElement === document.body) noteOf()?.focus({ preventScroll: true });
  paint();
}

let arrived = '';
const buttonAt = (spot: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>('.flagbtn')].find(b => b.dataset.flagSpot === spot && shown(b));

function pointOut(): void {
  const button = arrived ? buttonAt(arrived) : undefined, room = button && (roomOf(button) ?? button);
  if (!room || room.classList.contains('flagarrived')) return;
  room.classList.add('flagarrived');
  room.scrollIntoView({ block: 'center' });
}

function arrive(): void {
  if (!flagArrival()) return;
  let tries = 0;
  const look = (): void => {
    const failed = document.body.classList.contains('bootfailed'), booted = failed || document.body.classList.contains('booted'), spot = booted ? openFlagArrival() : flagArrival();
    const button = booted ? buttonAt(spot) : undefined;
    if (button) {
      arrived = spot;
      pointOut();
      setTimeout(() => {
        arrived = '';
        document.querySelectorAll('.flagarrived').forEach(el => { el.classList.remove('flagarrived'); });
      }, ARRIVED_MS);
    } else if (failed || (booted && tries++ > ARRIVAL_TRIES)) say(receiver.words.gone);
    else setTimeout(look, ARRIVAL_WAIT_MS);
  };
  look();
}

export function installFlagPanel(next: FlagReceiver): void {
  receiver = next;
  window.addEventListener('pointerdown', event => { touch = event.pointerType === 'touch'; }, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', event => { if (inFlag(event)) event.stopPropagation(); }, true);
  document.addEventListener('focusin', event => { noteHeld = event.target === noteOf(); });
  document.addEventListener('input', event => { if (event.target === noteOf()) syncSend(); });
  document.addEventListener('flagaim', event => {
    if (event.target instanceof HTMLElement && panel && seated(event.target)) closePanel();
    paint();
    if (event.target === document && panel && !buttonsOf(openKey).some(b => !b.closest('[inert]'))) closePanel();
  });
  receiver.onChange(paint);
  new MutationObserver(reseat).observe(document.body, { childList: true, subtree: true });
  paint();
  arrive();
}
