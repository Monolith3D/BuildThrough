import type { BuildGuide, BuildPage, Guide } from './guide.js';
import { CURSOR_STATE } from './state-cursor.js';
import { generation, type Lease } from './state-lease.js';
import { stateOwner } from './state.js';

interface GuideFields {
  GUIDE: Guide | null;
  OPEN: BuildGuide | null;
  guideRev: number;
  _guideStaticFallback: boolean;
}

const owner = stateOwner<GuideFields>();
export const GUIDE_STATE: Readonly<GuideFields> = owner.state;
export const setGuide = owner.set;

const NO_PAGES: readonly BuildPage[] = Object.freeze([]);
export const pages = (): readonly BuildPage[] => GUIDE_STATE.OPEN?.pages ?? NO_PAGES;
export function displayedStep(index: number): number {
  let at = index;
  while (at > 0 && pages()[at]?.follows) at--;
  return at;
}
export const currentPage = (): BuildPage | null => pages()[CURSOR_STATE.cur] ?? null;

const guideLoads = generation();
export const beginGuideLoad = (): Lease => guideLoads.begin();
