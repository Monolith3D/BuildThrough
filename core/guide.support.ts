import { BuildGuide, GUIDE_FORMAT, type Guide, type GuideBuild, type GuidePage } from './guide.js';
import { setGuide } from './state-guide.js';

type PageFields = Partial<Omit<GuidePage, 'stage' | 'shows' | 'opens' | 'moving' | 'acts'>> & { id: string; stage: string; shows: string[]; opens?: string[]; moving?: string[] };

/** A published guide of the pages a test names. A page moves what it shows and its opening did not, unless `moving` says otherwise. */
export function guideOf(pages: readonly PageFields[], fields: Partial<Guide> = {}): Guide {
  const parts: string[] = [], lists: number[][] = [], stages = [...new Set(pages.map(page => page.stage))];
  const list = (keys: readonly string[]): number => lists.push(keys.map(key => { const at = parts.indexOf(key); return at < 0 ? parts.push(key) - 1 : at; })) - 1;
  const own = pages.map(({ stage, shows, opens = [], moving = shows.filter(key => !opens.includes(key)), ...page }): GuidePage =>
    ({ title: '', ms: 1000, lead: 0, ...page, stage: stages.indexOf(stage), opens: list(opens), shows: list(shows), moving: list(moving) }));
  return { format: GUIDE_FORMAT, rev: 1, parts, lists, atoms: [], hidden: [], carts: [], copies: [], drawn: [], stages: stages.map(label => ({ id: label.toLowerCase(), label, entry: list([]) })), pages: own, ...fields };
}

export function openTestGuide(guide: Guide | null, has: GuideBuild['has'] = () => true): void {
  setGuide('GUIDE', guide);
  setGuide('OPEN', guide && new BuildGuide(guide, { config: {}, has }));
}
