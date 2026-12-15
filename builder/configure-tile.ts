import { escHTML, tileEl, wireActionTile } from '../core/primitives.js';

export const CONFIGURE_START_NOTE = 'Pick the options that fit your build';
export function configureTile({ title, meta = '', facts = '', action, onOpen }: { title: string; meta?: string; facts?: string; action: string; onOpen: () => void }): HTMLElement {
  return wireActionTile(tileEl({ cls: 'cfgtile', name: escHTML(title), meta: escHTML(meta), facts: facts ? escHTML(facts) : null, pv: action }), onOpen);
}
