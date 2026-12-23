import { cardFilmPath, type CardFilm } from '../core/card-films.js';
import { fetchData } from '../core/data-transport.js';

// Picture n of a film from its start is also picture n from its end. Letting go jumps to the same picture in the
// backward part and plays on from there, so no browser has to run a video in reverse. A film that goes one way round
// has "round", the seconds of that round. A short rest on the still picture and the backward first half follow it.
const WAIT = 140, REST = 260, FADE = 200, HOMEWARD = 1.6, STUCK = 1500, LAST = .1;

interface Player { card: HTMLElement; leave(): void; resume(): void; drop(): void }
interface Entry { card: HTMLElement; cover: HTMLElement; project: string; film: CardFilm; middle?: boolean }
const covers = new Map<Element, Entry>(), players = new Map<HTMLElement, Player>();
let current: Player | null = null, timer = 0, middle: IntersectionObserver | null = null;

const calm = (): MediaQueryList => matchMedia('(prefers-reduced-motion: reduce)');
const saving = (): boolean => !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;

function createPlayer({ card, cover, project, film }: Entry): Player {
  const video = Object.assign(document.createElement('video'), { className: 'project-film', muted: true, playsInline: true, preload: 'auto', tabIndex: -1 });
  video.setAttribute('aria-hidden', 'true');
  let url = '', homeward = false, backward = false, shown = false, gone = false, at = -1, since = 0;
  const round = (): number => film.round ?? video.duration;
  const run = (): void => { video.play().catch(() => { drop(); }); };
  const turn = (): void => {
    video.currentTime = Math.max(0, Math.min(video.duration - .01, video.duration - video.currentTime + 1 / 60));
    backward = !backward;
  };
  const drop = (): void => {
    if (gone) return;
    gone = true;
    players.delete(card);
    if (current === player) current = null;
    video.pause();
    video.classList.remove('is-shown');
    setTimeout(() => { video.remove(); if (url) URL.revokeObjectURL(url); }, FADE + 40);
  };
  const watch = (now: number): void => {
    if (gone) return;
    if (!card.isConnected || (homeward && video.currentTime >= video.duration - LAST)) { drop(); return; }
    if (video.currentTime !== at) { at = video.currentTime; since = now; } else if (now - since > STUCK) { drop(); return; }
    if (!backward && film.round && !video.seeking && video.currentTime >= film.round) {
      if (homeward) { drop(); return; }
      video.currentTime = 0;
    }
    requestAnimationFrame(watch);
  };
  const show = (): void => {
    if (gone) return;
    shown = true;
    video.classList.add('is-shown');
    requestAnimationFrame(watch);
  };
  const player: Player = {
    card, drop,
    leave: () => {
      if (homeward || gone) return;
      homeward = true;
      if (!shown) { drop(); return; }
      if (!backward && video.currentTime < round() / 2) turn();
      video.playbackRate = HOMEWARD;
    },
    resume: () => {
      if (!homeward) return;
      homeward = false;
      video.playbackRate = 1;
      if (backward) turn();
    },
  };
  video.addEventListener('ended', () => {
    if (homeward) { drop(); return; }
    backward = false;
    video.currentTime = 0;
    run();
  });
  video.addEventListener('playing', () => { if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(show); else show(); }, { once: true });
  video.addEventListener('error', drop, { once: true });
  cover.append(video);
  players.set(card, player);
  void fetchData(cardFilmPath(project)).then(async response => {
    if (!response.ok) throw new Error(`${project} film HTTP ${response.status}`);
    const film = await response.blob();
    if (gone) return;
    url = URL.createObjectURL(film);
    video.src = url;
    run();
  }).catch(drop);
  return player;
}

function release(): void {
  clearTimeout(timer);
  const player = current;
  current = null;
  player?.leave();
}
function play(entry: Entry): void {
  if (current?.card === entry.card) return;
  release();
  if (calm().matches || saving() || document.hidden || !entry.card.isConnected) return;
  const running = players.get(entry.card);
  running?.resume();
  current = running ?? createPlayer(entry);
}
function soon(entry: Entry, wait = WAIT): void {
  clearTimeout(timer);
  timer = window.setTimeout(play, players.has(entry.card) ? 0 : wait, entry);
}
function left(card: HTMLElement): void {
  clearTimeout(timer);
  if (current?.card === card) release();
}
// Where nothing hovers, the card in the middle of the screen plays once scrolling rests. An observer sees that also inside
// a frame that the page around it scrolls. Its first word on a card is only where the card is, so nothing plays on arrival.
function crossedMiddle(changes: IntersectionObserverEntry[]): void {
  let moved = false;
  for (const { target, isIntersecting } of changes) {
    const entry = covers.get(target);
    if (!entry) continue;
    moved ||= entry.middle !== undefined;
    entry.middle = isIntersecting;
  }
  if (!moved || !matchMedia('(hover: none)').matches) return;
  const entry = [...covers.values()].find(candidate => candidate.middle);
  if (entry) soon(entry, REST); else release();
}
function dropAll(): void {
  clearTimeout(timer);
  for (const player of [...players.values()]) player.drop();
}
function watchPage(): IntersectionObserver {
  document.addEventListener('visibilitychange', () => { if (document.hidden) dropAll(); });
  calm().addEventListener('change', () => { if (calm().matches) dropAll(); });
  return new IntersectionObserver(crossedMiddle, { rootMargin: '-49% 0px -49% 0px' });
}

export function installCardFilm(card: HTMLElement, cover: HTMLElement, project: string, film: CardFilm): void {
  const entry: Entry = { card, cover, project, film };
  middle ??= watchPage();
  for (const [old, { card: gone }] of covers) if (!gone.isConnected) { middle.unobserve(old); covers.delete(old); }
  covers.set(cover, entry);
  middle.observe(cover);
  card.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') soon(entry); });
  card.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') left(card); });
  card.addEventListener('focusin', e => { if ((e.target as Element).matches(':focus-visible')) soon(entry); });
  card.addEventListener('focusout', e => { if (!card.contains(e.relatedTarget as Node | null)) left(card); });
}
