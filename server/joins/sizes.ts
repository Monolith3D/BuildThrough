import path from 'node:path';
import type { Guide, Vec } from '../../core/guide.ts';
import { recipeFamily, sizedBox, sizedScene, sizeRecipeProblems, type SizeRecipe, type SizeTable } from '../../core/size-recipe.ts';
import { type CopyPattern, copyGridFor, type GuideStep, guideScenes } from './guide.ts';
import { type Problem, type SizedDistance, sizedDistances } from './model.ts';
import type { BuildPages, Lay, Leg, PlayedPage } from './pages.ts';
import { BitBuilder, type PartSet, type PartTable } from './part_set.ts';
import { type Project, paramsKey, readSizes, registryRow, resizedSeat, type Sample, type Seat, sizeRecipeFile, withSceneAssetSeats } from './project.ts';
import { type GraphModel, buildModel } from './resolve.ts';
import { into, memoWeak, sha256 } from './util.ts';
import { round } from './vec.ts';

type Shifts = NonNullable<Guide['sizes']>['shifts'];
type Sized = { dims: string[]; own: GraphModel; at: GraphModel[] };
const ZERO: Vec = [0, 0, 0];

export function readSizeRecipe(project: Project): SizeRecipe | null {
  const file = sizeRecipeFile(registryRow(project.dataset), project.root);
  if (!file) return null;
  const doc = readSizes(file), problems = sizeRecipeProblems(doc);
  if (problems.length) throw new Error(`${path.relative(project.root, file)} is not a size recipe: ${problems.join('; ')}`);
  return doc as SizeRecipe;
}

export function atSize(project: Project, recipe: SizeRecipe, build: Sample, size: Readonly<Record<string, number>>): Sample {
  const scene = sizedScene(recipe, build.params, size), seats = new Map<string, Seat>();
  if (!scene) throw new Error(`the size recipe of ${project.dataset} cannot place ${build.label} at ${JSON.stringify(size)}`);
  for (const id of build.occIds) {
    const base = build.seat(id), box = project.occ.get(id)?.box, sized = box && scene.part(id);
    if (base) seats.set(id, sized ? resizedSeat(base, sizedBox(sized, box), sized.shift) : base);
  }
  const params = { ...build.params, ...scene.size }, key = paramsKey(params);
  return withSceneAssetSeats(project, { ...build, key, params, label: `${build.label} at ${Object.values(scene.size).join('x')}`, evaluation: `the size recipe at ${key}, parts named as at ${build.label}`, seat: id => seats.get(id), reference: build });
}

const recipeText = new WeakMap<SizeRecipe, string>();
const sizedSamples = new WeakMap<Sample, Map<string, Sample>>();
interface Offered { dims: string[]; samples: Sample[] }
type Grid = Readonly<Record<string, number[]>>;
function sizeGrid(project: Project, recipe: SizeRecipe, distances: readonly SizedDistance[] = []): Grid {
  const drawn = Object.values(recipe.families).flatMap(({ size }) => Object.entries(size));
  return Object.fromEntries([...new Set(drawn.map(([dim]) => dim))].map(dim => {
    const { min = 0, max = -1, step = 0 } = project.space.dimensions.find(own => own.id === dim) ?? {}, grid = step > 0 ? Array.from({ length: Math.floor((max - min) / step + 1e-9) + 1 }, (_, n) => min + n * step) : [];
    const written = drawn.flatMap(([id, value]) => id === dim ? [value] : []), ends = max > min ? [min, max] : [], bends = distances.flatMap(({ size, times = 1, plus = 0, least }) => size === dim && times && least !== undefined ? [(least - plus) / times] : []).filter(value => value > min && value < max);
    for (const value of [...written, ...ends, ...bends]) if (!grid.some(known => Math.abs(known - value) < 1e-6)) grid.push(value);
    return [dim, grid.sort((a, b) => a - b)];
  }));
}
function offeredSizes(project: Project, recipe: SizeRecipe, grid: Grid, sample: Sample): Offered | null {
  const key = recipeFamily(recipe, sample.params), family = key && recipe.families[key];
  if (!family) return null;
  const dims = Object.keys(family.size), text = memoWeak(recipeText, recipe, () => sha256(JSON.stringify(recipe)));
  if (dims.some(dim => Number(sample.params[dim] ?? family.size[dim]) !== family.size[dim])) return null;
  const all = dims.reduce<Record<string, number>[]>((list, dim) => list.flatMap(size => (grid[dim] ?? []).map(value => ({ ...size, [dim]: value }))), [{}]);
  return { dims, samples: all.map(size => into(memoWeak(sizedSamples, sample, () => new Map<string, Sample>()), `${text}${JSON.stringify(size)}`, () => atSize(project, recipe, sample, size))) };
}
export function everyBuild(project: Project): Sample[] {
  const recipe = readSizeRecipe(project), grid = recipe && sizeGrid(project, recipe);
  return grid ? project.samples.flatMap(sample => [sample, ...offeredSizes(project, recipe, grid, sample)?.samples ?? []]) : project.samples;
}
export class Sizes {
  readonly grid: Record<string, number[]> = {};
  readonly shifts: Shifts = [];
  readonly problems: Problem[] = [];
  private readonly builds = new Map<string, Sized>();
  private readonly ids = new Map<string, number>();

  static of({ project, graph, samples, problems }: GraphModel): Sizes | null {
    const recipe = readSizeRecipe(project), sizes = new Sizes(), keyOf = ({ code, join }: Problem): string => `${code}|${join ?? ''}`, known = new Set([...problems, ...samples.flatMap(sm => sm.problems)].map(keyOf));
    if (!recipe) return null;
    const grid = sizeGrid(project, recipe, sizedDistances(graph.joins));
    for (const { sample, optionalRoot } of samples) {
      const offered = offeredSizes(project, recipe, grid, sample);
      if (!offered) continue;
      const { dims } = offered;
      for (const dim of dims) sizes.grid[dim] = grid[dim] ?? [];
      const model = buildModel(project, graph, [sample, ...offered.samples], optionalRoot), [own, ...at] = model.samples.map(sm => ({ ...model, samples: [sm] }));
      for (const { problem, at: size } of [...model.problems.map(problem => ({ problem, at: sample.label })), ...model.samples.flatMap(sm => sm.problems.map(problem => ({ problem, at: sm.sample.label })))]) if (!problem.warning && !known.has(keyOf(problem))) { known.add(keyOf(problem)); sizes.problems.push({ ...problem, sample: size }); }
      for (const { key, join } of model.steps) {
        const odd = own?.samples[0]?.states.get(key)?.active ? undefined : at.find(({ samples: [sm] }) => sm?.states.get(key)?.active)?.samples[0];
        if (odd) sizes.problems.push(changesStep(key, join, odd.sample.label, sample.label));
      }
      sizes.builds.set(sample.key, { dims, own: own as GraphModel, at });
    }
    return sizes;
  }

  of(build: Sample): Sized | undefined { return this.builds.get(build.key); }
  shift(dims: readonly string[], own: Vec | undefined, at: readonly (Vec | undefined)[]): number | null {
    if (!own) return null;
    const change = ([0, 1, 2] as const).map(i => at.map(v => round((v?.[i] ?? own[i]) - own[i], 4)));
    if (change.every(values => values.every(v => v === 0))) return null;
    const tables = change.map(values => this.table(dims, values)) as Shifts[number];
    return into(this.ids, JSON.stringify(tables), () => this.shifts.push(tables) - 1);
  }
  private table(dims: readonly string[], values: readonly number[]): SizeTable {
    const counts = dims.map(dim => (this.grid[dim] ?? []).length), stride = (k: number): number => counts.slice(k + 1).reduce((n, count) => n * count, 1);
    const place = (flat: number, k: number): number => Math.floor(flat / stride(k)) % (counts[k] as number), used = dims.map((_, k) => values.some((v, flat) => place(flat, k) + 1 < (counts[k] as number) && Math.abs(v - (values[flat + stride(k)] as number)) > 1e-6));
    return { dims: dims.filter((_, k) => used[k]), values: values.filter((_, flat) => dims.every((_dim, k) => used[k] || place(flat, k) === 0)) };
  }
  copy(build: Sample, pattern: CopyPattern, turn: readonly number[] | undefined): [number | null, number | null] | null {
    const sized = this.of(build), gridOf = (model: GraphModel): Pick<CopyPattern, 'offset' | 'rowOffset'> | undefined => {
      const own = [...guideScenes(model).patterns.values()].flatMap(all => [...all.values()]).find(other => other.createdAtStepKey === pattern.createdAtStepKey && other.kind === pattern.kind && other.copies === pattern.copies && [...other.sources].every(key => pattern.sources.has(key)));
      return own?.layout ? own.layout.authored ?? (turn && copyGridFor(own.layout, own.copies, turn)) ?? own : own;
    };
    if (!sized) return null;
    const own = gridOf(sized.own), at = sized.at.map(gridOf);
    return own ? [this.shift(sized.dims, own.offset, at.map(grid => grid?.offset)), this.shift(sized.dims, own.rowOffset, at.map(grid => grid?.rowOffset))] : null;
  }
}

const changesStep = (step: string, join: string, at: string, own: string): Problem => ({ code: 'SIZE_CHANGES_STEP', join, sample: at, message: `${step} plays other moves at ${at} than at ${own}: a size can move a part, it cannot change what a step does` });
const shapeOf = (pages: readonly PlayedPage[]): string => JSON.stringify(pages.map(({ follows, legs }) => [follows, legs.map(({ parts, start, ms, turn }) => [[...parts], start, ms, !!turn])]));

export class SizedPages {
  readonly own: BuildPages;
  private readonly at: readonly BuildPages[];
  private readonly sizes: Sizes;
  private readonly dims: readonly string[];
  private readonly table: PartTable;
  private readonly problems: Problem[];

  constructor(own: BuildPages, at: readonly BuildPages[], sizes: Sizes, dims: readonly string[], table: PartTable, problems: Problem[]) {
    this.own = own;
    this.at = at;
    this.sizes = sizes;
    this.dims = dims;
    this.table = table;
    this.problems = problems;
  }
  get sm(): BuildPages['sm'] { return this.own.sm; }
  appears(step: string): boolean { return this.own.appears(step); }
  carryBack(steps: readonly PlayedPage[][]): void { this.own.carryBack(steps); }
  laysOf(parts: PartSet): Map<string, PartSet> { return this.laid(this.own.laysOf(parts), this.at.map(build => build.laysOf(parts))); }

  step(step: GuideStep): PlayedPage[] {
    const pages = this.own.step(step), sized = this.at.map(build => build.step(step)), shape = shapeOf(pages), odd = sized.findIndex(own => shapeOf(own) !== shape);
    if (odd >= 0) {
      this.problems.push(changesStep(step.key, step.join, this.at[odd]?.sm.sample.label ?? '', this.sm.sample.label));
      return pages;
    }
    return pages.map((page, p) => {
      const others = sized.map(own => own[p] as PlayedPage);
      return { ...page, lay: this.laid(page.lay, others.map(({ lay }) => lay)), legs: page.legs.map((leg, i) => this.moved(leg, others.map(({ legs }) => legs[i] as Leg))) };
    });
  }
  private moved(leg: Leg, at: readonly Leg[]): Leg {
    const by = [this.shift(leg.from, at.map(own => own.from)), this.shift(leg.to, at.map(own => own.to)), this.shift(leg.about?.at, at.map(own => own.about?.at)), this.shift(leg.about?.point, at.map(own => own.about?.point))] as NonNullable<Leg['by']>;
    return by.some(shift => shift !== null) ? { ...leg, by } : leg;
  }
  private shift(own: Vec | undefined, at: readonly (Vec | undefined)[]): number | null { return this.sizes.shift(this.dims, own, at); }
  private laid(own: ReadonlyMap<string, PartSet>, at: readonly ReadonlyMap<string, PartSet>[]): Map<string, PartSet> {
    const read = (lays: ReadonlyMap<string, PartSet>): Map<string, Lay> => new Map([...lays].flatMap(([text, parts]) => { const lay = JSON.parse(text) as Lay; return [...parts].map(part => [part, lay] as const); }));
    const here = read(own), there = at.map(read), out = new Map<string, BitBuilder>();
    for (const part of new Set([here, ...there].flatMap(lays => [...lays.keys()]))) {
      const lay = here.get(part) ?? {}, others = there.map(lays => lays.get(part)), by = this.shift(lay.at ?? ZERO, others.map(other => other?.at ?? ZERO)), aboutBy = lay.turn ? (['at', 'point'] as const).map(spot => this.shift(lay.about?.[spot], others.map(other => other?.about?.[spot]))) as NonNullable<Lay['aboutBy']> : [];
      into(out, JSON.stringify({ ...lay, ...(by === null ? {} : { by }), ...(aboutBy.some(shift => shift !== null) ? { aboutBy } : {}) }), () => new BitBuilder(undefined, this.table)).add(part);
    }
    return new Map([...out].map(([text, parts]) => [text, parts.freeze()]));
  }
}
