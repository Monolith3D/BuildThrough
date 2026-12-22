// A compiled document as a reader gets it: published, then opened for one build.
import type { BuildMatrix } from '../../core/build-lanes.js';
import { BuildGuide, type BuildPage, type GuideBuild } from '../../core/guide.ts';
import type { SizePlaybackDoc } from '../../core/size-recipe.js';
import { must } from '../../server/checked.ts';
import { publishGuide } from '../../server/publish_guide.ts';
import type { TimelineSequence } from '../../server/sequence/stage-timeline.ts';

export function openGuide(seq: unknown, build: Partial<GuideBuild> = {}, more: { matrix?: BuildMatrix | null; descriptors?: unknown; playback?: SizePlaybackDoc | null } = {}): BuildGuide {
  return new BuildGuide(publishGuide({ sequence: seq as TimelineSequence, ...more }), { has: () => true, config: {}, ...build });
}
export const openPage = (seq: unknown, id: string, ...more: Parameters<typeof openGuide> extends [unknown, ...infer Rest] ? Rest : never): BuildPage => must(openGuide(seq, ...more).find(id), id);
/** Has every one of these parts, named without `occ|`, and everything that is no CAD part. */
export const hasOnly = (parts: Iterable<string>): GuideBuild['has'] => { const own = new Set(parts); return key => !key.startsWith('occ|') || own.has(key.slice(4)); };
