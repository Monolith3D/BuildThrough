import { readBuilderRoute } from './builder-route.js';
import { escHTML } from './primitives.js';

export type FlagSurface = 'home_picker' | 'project_card' | 'primer_item' | 'configure_option' | 'configure_note' | 'cad_viewer' | 'project_page' | 'stage' | 'guide_step' | 'assemble_part' | 'bom_row' | 'bom_shop_link' | 'download' | 'download_file' | 'page';

type FlagFact = string | number | readonly string[];

export interface FlagSubject {
  surface: FlagSurface;
  spot: string;
  label: string;
  about?: Readonly<Record<string, FlagFact | undefined>>;
  everyBuild?: boolean;
}

export interface FlagPlace {
  address: string;
  projects: readonly string[];
  build: string;
  guideProject: string;
  guideRev: number;
  bundle: string;
}

export interface FlagReport extends FlagSubject { key: string; place: FlagPlace; touch: boolean }
export type FlagStatus = 'none' | 'waiting' | 'sent' | 'refused';
export interface FlagRecord { status: FlagStatus; reasons: readonly string[]; noted: boolean }

export interface FlagWords {
  ask: string;
  done: string;
  flagged: string;
  again: string;
  waiting: string;
  sent: string;
  refused: string;
  more: string;
  note: string;
  send: string;
  noted: string;
  undo: string;
  undone: string;
  close: string;
  gone: string;
  privacy: string;
}

export interface FlagReceiver {
  words: FlagWords;
  noteMax: number;
  reasons(subject: FlagSubject): readonly { id: string; label: string }[];
  record(key: string): FlagRecord;
  press(report: FlagReport): void;
  add(key: string, more: { reasons?: readonly string[]; note?: string }): void;
  undo(key: string): void;
  onChange(changed: () => void): void;
}

export const FLAG_PARAM = 'at';
const FLAG_MARK = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path class="flagcloth" d="M3.5 3h7.8l-1.5 3.1 1.5 3.1H3.5Z"/><path d="M3.5 2.5v11"/></svg>';

let receiver: FlagReceiver | null = null;
const subjects = new Map<string, FlagSubject>();
export const flagSubject = (key: string): FlagSubject | null => subjects.get(key) ?? null;

export function installFlagReceiver(next: FlagReceiver | null): void {
  if (!next || receiver) return;
  receiver = next;
  if (typeof document === 'undefined') return;
  document.querySelectorAll('.builder-page-intro').forEach(flagPage);
  void import('./flag-panel.js').then(panel => panel.installFlagPanel(next));
}

let shownBuild = (): string => '';
export function readFlagBuild(read: () => string): void { shownBuild = read; }
export function buildNow(): string {
  try { return shownBuild() || readBuilderRoute().code; } catch { return readBuilderRoute().code; }
}

export function flagKey(subject: FlagSubject): string {
  const route = readBuilderRoute();
  return [subject.surface, route.project, subject.about?.project ?? '', subject.everyBuild ? '' : route.project ? buildNow() : '', subject.spot].join(' ');
}

const flagAttrs = (subject: FlagSubject): { key: string; on: boolean; name: string } => {
  const key = flagKey(subject);
  subjects.set(key, subject);
  return { key, on: receiver?.record(key).status !== 'none', name: (receiver?.words.ask ?? '') + ' ' + subject.label };
};

export function flagHTML(subject: FlagSubject, { room, worded = false, cls = '' }: { room: string; worded?: boolean; cls?: string }): string {
  if (!receiver) return '';
  const { key, on, name } = flagAttrs(subject);
  return '<button type="button" class="flagbtn' + (worded ? ' worded' : '') + (on ? ' on' : '') + (cls ? ' ' + cls : '') + '" data-flag="' + escHTML(key) + '" data-flag-spot="' + escHTML(subject.spot) + '" data-flag-room="' + escHTML(room)
    + '" aria-expanded="false" aria-label="' + escHTML(name) + '" title="' + escHTML(on ? receiver.words.again : receiver.words.ask) + '">' + FLAG_MARK + (worded ? '<span>' + escHTML(on ? receiver.words.done : receiver.words.ask) + '</span>' : '') + '</button>';
}

export function showFlagged(button: HTMLElement, on: boolean): void {
  if (!receiver) return;
  button.classList.toggle('on', on);
  button.title = on ? receiver.words.again : receiver.words.ask;
  const word = button.querySelector('span');
  if (word) word.textContent = on ? receiver.words.done : receiver.words.ask;
}

export function aimFlag(button: HTMLElement | null, subject: FlagSubject): void {
  if (!receiver || !button) return;
  const { key, on, name } = flagAttrs(subject);
  if (button.dataset.flag === key) return;
  button.dataset.flag = key;
  button.dataset.flagSpot = subject.spot;
  button.setAttribute('aria-label', name);
  showFlagged(button, on);
  button.dispatchEvent(new CustomEvent('flagaim', { bubbles: true }));
}

const PAGES: Record<string, readonly [FlagSurface, string]> = {
  delivHd: ['download', 'Download page'], primerHd: ['page', 'Before you build'], aboutHd: ['page', 'About'], guideHd: ['page', 'Guided setup'],
};

export function flagPage(host: Element): void {
  if (!receiver) return;
  const [surface, label] = PAGES[host.id] ?? (readBuilderRoute().project ? ['project_page', 'Project page'] as const : ['home_picker', 'Project list'] as const);
  const subject: FlagSubject = { surface, spot: 'page:' + host.id, label }, button = host.querySelector<HTMLElement>('.pageflag');
  if (button) aimFlag(button, subject);
  else (host.querySelector('.k') ?? host).insertAdjacentHTML(host.querySelector('.k') ? 'afterend' : 'beforeend', flagHTML(subject, { room: '.builder-page-intro', worded: true, cls: 'pageflag' }));
}

export function currentFlagKey(button: HTMLElement): string {
  const key = button.dataset.flag || '', subject = subjects.get(key);
  if (!subject) return key;
  const now = flagKey(subject);
  if (now !== key) {
    subjects.set(now, subject);
    button.dataset.flag = now;
  }
  return now;
}

export function stripFlags(root: ParentNode): void {
  root.querySelectorAll('.flagcell, .flagbtn, .flagpanel, .flagline').forEach(el => el.remove());
}

export function flagsMoved(): void { if (receiver) document.dispatchEvent(new CustomEvent('flagaim')); }

let arrival = '';
const openers: ((spot: string) => unknown)[] = [];
export function onFlagArrival(open: (spot: string) => unknown): void { openers.push(open); }
export const flagArrival = (): string => arrival;

export function takeFlagArrival(): void {
  const url = new URL(location.href), spot = url.searchParams.get(FLAG_PARAM);
  if (spot === null) return;
  url.searchParams.delete(FLAG_PARAM);
  history.replaceState(history.state, '', url.href);
  arrival = spot;
}

export function openFlagArrival(): string {
  for (const open of openers) {
    try {
      const today = open(arrival);
      if (typeof today === 'string' && today) arrival = today;
    } catch { continue; }
  }
  return arrival;
}
