// A compiled guide as a reader gets it: opened for one build.
import { BuildGuide, type BuildPage, type Guide, type GuideBuild, type PartState, type Vec } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { openBuild } from '../../server/joins/camera_check.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';

/** The guide of one build of a model, named by its label (its first build when none is named). */
export const openAt = (guide: Guide, model: GraphModel, label?: string): BuildGuide => openBuild(guide, must(model.samples.find(sm => label === undefined || sm.sample.label === label), label ?? 'a build'));
export const openGuide = (guide: Guide, build: Partial<GuideBuild> = {}): BuildGuide => new BuildGuide(guide, { has: () => true, config: {}, ...build });
export const openPage = (guide: Guide, id: string, build: Partial<GuideBuild> = {}): BuildPage => must(openGuide(guide, build).find(id), id);
/** Has every one of these parts, named without `occ|`, and everything that is no CAD part. */
export const hasOnly = (parts: Iterable<string>): GuideBuild['has'] => { const own = new Set(parts); return key => !key.startsWith('occ|') || own.has(key.slice(4)); };
/** The straight moves of a part on a page, each as where it goes from and to. */
export const linesOf = (page: BuildPage, part: string): [Vec, Vec][] => page.movesOf(part).flatMap(({ from, to }) => from && to ? [[from, to]] : []);
/** Where a part stands before anything on the page moves, and after everything has. */
export const standsOf = (page: BuildPage, part: string): [PartState, PartState] => [page.start(part), page.end(part)];
