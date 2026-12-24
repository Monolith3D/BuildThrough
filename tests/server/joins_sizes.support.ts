// A guide carries how its parts shift with the size a reader chooses. Opened at a size it must read as the guide the
// compiler makes of the project at that size.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { type BuildGuide, type GuideBuild, type Vec } from '../../core/guide.ts';
import { placeAt } from '../../core/motion.ts';
import type { SizeRecipe } from '../../core/size-recipe.ts';
import { must } from '../../server/checked.ts';
import { compileGraph, type CompileResult } from '../../server/joins/compile.ts';
import type { Graph } from '../../server/joins/model.ts';
import { paramsKey, type Project, type Sample } from '../../server/joins/project.ts';
import { buildModel, type GraphModel } from '../../server/joins/resolve.ts';
import { atSize, readSizeRecipe, Sizes } from '../../server/joins/sizes.ts';
import { root } from './joins_boxes.support.ts';
import { openAt, openGuide } from './opened_guide.support.ts';

export type Size = Record<string, number>;
/** Gives a project of boxes the sizes it is offered in and the recipe that stretches it to them. */
export function withSizes(project: Project, recipe: Omit<SizeRecipe, 'format'>, offered: Record<string, [min: number, max: number]>): Project {
  const reference = must(Object.values(recipe.families)[0], 'a family').size;
  fs.mkdirSync(path.join(root, 'core'), { recursive: true });
  fs.mkdirSync(path.join(root, 'variants', 'projects', 'boxes'), { recursive: true });
  fs.writeFileSync(path.join(root, 'core', 'datasets.registry.json'), JSON.stringify({ datasets: { boxes: { base: 'variants/projects/boxes/', sizes: 'size_recipe.json' } } }));
  fs.writeFileSync(path.join(root, 'variants', 'projects', 'boxes', 'size_recipe.json'), JSON.stringify({ format: 'monolith-size-recipe-v1', ...recipe }));
  project.space.dimensions = Object.entries(reference).map(([id, value]) => { const [min, max] = offered[id] ?? [value, value]; return { id, min, max, step: max - min || 1, default: value }; });
  for (const sample of project.samples) { sample.params = { ...sample.params, ...reference }; sample.key = paramsKey(sample.params); }
  return project;
}

/** The guide of every offered size, what a build of it reads at one of them, and what the compiler makes there. */
export async function sizedGuide(project: Project, graph: Graph): Promise<{ made: CompileResult; model: GraphModel; at: (size: Size, label?: string, spot?: GuideBuild['spot']) => BuildGuide; compiled: (size: Size, label?: string) => Promise<BuildGuide> }> {
  const model = buildModel(project, graph), made = compileGraph(model, Sizes.of(model)), recipe = must(readSizeRecipe(project), 'the size recipe');
  const buildOf = (label?: string): Sample => must(model.samples.find(({ sample }) => label === undefined || sample.label === label), label ?? 'a build').sample;
  return { made, model, at: (size, label, spot) => openGuide(made.guide, { ...openAt(made.guide, model, label).build, size, spot }), compiled: async (size, label) => {
    const build = buildOf(label), sample = atSize(project, recipe, build, size), both = buildModel(project, graph, [build, sample]), own = { ...both, samples: both.samples.slice(1) }, there = compileGraph(own);
    assert.deepEqual(there.errors, []);
    return openAt(there.guide, own);
  } };
}

const plus = (v: Vec | undefined, by: Vec | null): number[] => (v ?? [0, 0, 0]).map((n, i) => n + (by?.[i] ?? 0));
/** Compares every part on every page and every drawn copy of two opened guides, and says how many places were compared. */
export function readAlike(actual: BuildGuide, wanted: BuildGuide, tolerance: number): number {
  const near = (a: readonly number[], b: readonly number[], what: string): void => { assert.ok(a.every((v, i) => Math.abs(v - (b[i] ?? 0)) <= tolerance), `${what}: ${a.join()} is not ${b.join()}`); };
  let places = 0;
  assert.deepEqual(actual.pages.map(page => page.id), wanted.pages.map(page => page.id));
  actual.pages.forEach((page, i) => {
    const other = must(wanted.pages[i], page.id);
    assert.deepEqual([...page.shows].sort(), [...other.shows].sort());
    for (const part of page.shows) for (const ms of [0, page.ms / 2, page.ms]) {
      const [here, there] = [page, other].map(own => placeAt(own, part, ms)) as [ReturnType<typeof placeAt>, ReturnType<typeof placeAt>], what = `${part} on ${page.id} at ${ms}`;
      near(here.at, there.at, what);
      assert.equal(!!here.turn, !!there.turn, what);
      if (here.turn && there.turn) { near(here.turn, there.turn, `the turn of ${what}`); near(here.about, there.about, `the pivot of ${what}`); }
      places++;
    }
  });
  const copiesOf = (guide: BuildGuide) => guide.guide.copies.filter(copy => guide.parts(copy.of).length).map(copy => { const [along, across] = guide.copyShift(copy); return { page: guide.guide.pages[copy.page]?.id, offsets: [plus(copy.offset, along ?? null), plus(copy.rowOffset, across ?? null)] as [number[], number[]] }; });
  const theirs = copiesOf(wanted);
  copiesOf(actual).forEach((copy, i) => { const other = must(theirs[i], `copy ${i}`); assert.equal(copy.page, other.page); near(copy.offsets[0], other.offsets[0], `copy ${i} along`); near(copy.offsets[1], other.offsets[1], `copy ${i} across`); places++; });
  return places;
}
