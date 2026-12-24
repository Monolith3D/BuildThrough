import fs from 'node:fs';
import path from 'node:path';
import { type DrawnThing, GUIDE_FORMAT, type Guide, type GuideCart, type GuideCopy, type GuidePage, type PageLay, type PageMove, type PageSet } from '../../core/guide.ts';
import { type GizmoFace, viewTurn } from '../../core/gizmo-views.ts';
import { readList } from '../../core/guide-lists.ts';
import { contextGenerator } from '../../core/project-plugins.js';
import { descriptorFields } from '../../core/smart-descriptor.js';
import '../builder_contexts.ts';
import { projectFolder } from '../dataset_documents.ts';
import { continuationProblems, foldedHeadProblems, focusProblems, unknownHeadProblems, uncheckedPlayback } from './compile_lint.ts';
import { singularName } from './copy.ts';
import { PartBook, inOneOrder, type FoldedBuild } from './fold.ts';
import { groundFacesOf, restFaces } from './ground.ts';
import { type CopyPattern, type GuideStep, type StepState, authoredCopyGridProblem, bodyName, copyGridFor, guideScenes } from './guide.ts';
import { type Join, type Problem, type Ref, type ResolvedCamera, benchInspection, borrowsScene, cameraOf, presentationOf, resolvedCamera, teachingOf } from './model.ts';
import { authoredTitle, branchLabel, neutralLabel, sizeNeutralNames, configurationWords } from './names.ts';
import { type Beat, copyTrains, copyTrainsAgreement, stepRowLayout } from './operations.ts';
import { BEAT_MS, BuildPages, factsOf, type Lay, type Leg, type PlayedPage, type TeachingFacts } from './pages.ts';
import { BitBuilder, type PartSet, occTable, sharingParts } from './part_set.ts';
import { BUILDER_ROOT, familyLabel, hardwareOf } from './project.ts';
import { type GraphModel, type SampleModel, resolveSelector, stateMove } from './resolve.ts';
import { type Sizes, SizedPages } from './sizes.ts';
import { addTo, into, isStandIn, occName, occurrenceTarget, realOf, smartDescriptor, smartDescriptors, smartTarget, standInPatternId } from './util.ts';
import { type RowLook, type ViewRow, coverTileProblems, linkProblem, rowLooks, type CameraSource, type CameraSources } from './views.ts';

const LEAD_MS = 500, COPY = 'tmpdup|', PREPARE_COLOR = '#ff2d20';

export interface CompileResult {
  guide: Guide;
  steps: { key: string; join: string; kind: GuideStep['kind']; stage: string; title: string; beats: number; families: string[]; samples: string[] }[];
  pages: ReadonlyMap<string, { step: string; join: string }>;
  builds: { sample: string; pages: number[] }[];
  warnings: Problem[];
  errors: Problem[];
  untitled: Problem[];
  cameras: ReadonlyMap<string, CameraSources>;
  stats: { steps: number; stages: number; moves: number; parts: number; split: number; carts: number }
}
interface Stage { id: string; label: string; steps: GuideStep[] }
interface Row { id: string; step: GuideStep; row: number; stage: number; follows: boolean; page: GuidePage; look: ViewRow; focus: string[] | undefined; coverFocus: string[] | undefined; keepsView: boolean; plays: (build: number) => boolean; shows: (PartSet | undefined)[]; moving: (PartSet | undefined)[] }

const keyOf = (id: string): string => id.includes('|') ? id : occurrenceTarget(id);
const bareOf = (key: string): string => key.startsWith('occ|') ? key.slice(4) : key;
const byKey = (a: string, b: string): number => { const x = keyOf(a), y = keyOf(b); return x < y ? -1 : x > y ? 1 : 0; };
const rowId = (step: string, row: number): string => row ? `${step}_b${row + 1}` : step;
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'chapter';

function guideStages(model: GraphModel, samples: readonly SampleModel[]): Stage[] {
  const stages: Stage[] = [], ids = new Set<string>(), labels = new Map<string, number>();
  for (const step of model.steps) {
    const last = stages.at(-1);
    if (last && last.steps[0]?.stage === step.stage) { last.steps.push(step); continue; }
    const label = model.chapterOf.get(step.join) ?? branchLabel(model, model.chainStart.get(step.join) ?? step.join, undefined, [...samples]), base = `stage_${slug(label)}`, times = (labels.get(label) ?? 0) + 1;
    let id = base;
    for (let n = 2; ids.has(id); n++) id = `${base}_${n}`;
    ids.add(id);
    labels.set(label, times);
    stages.push({ id, label: times > 1 ? `${label} (${times})` : label, steps: [step] });
  }
  return stages;
}

export const compileGraph = (model: GraphModel, sizes: Sizes | null = null): CompileResult => sharingParts(() => new Compiler(model, sizes).run(), occTable(model.project));

class Compiler {
  readonly model: GraphModel;
  readonly sizes: Sizes | null;
  readonly table;
  readonly samples: SampleModel[];
  readonly scenes;
  readonly byId: Map<string, Join>;
  readonly stages: Stage[];
  readonly drawn = new Map<string, { thing: DrawnThing; sets?: string; from?: string }>();
  readonly tools: ReadonlySet<string>;
  readonly patterns: CopyPattern[][];
  readonly book: PartBook;
  readonly builds: (BuildPages | SizedPages)[];
  readonly errors: Problem[] = [];
  readonly warnings: Problem[] = [];
  readonly untitled: Problem[] = [];
  readonly rows: Row[] = [];
  readonly copies: { copy: GuideCopy; stage: number; pattern?: CopyPattern }[] = [];
  readonly teachings = new Map<string, TeachingFacts>();
  readonly states = new Map<string, string>();
  readonly heads = new Map<string, Set<string>>();
  readonly folded = new Set<string>();
  readonly cameras = new Map<string, CameraSources>();
  readonly everywhere = (): boolean => true;
  readonly none: PartSet;
  readonly faces: ReadonlyMap<string, GizmoFace>;

  constructor(model: GraphModel, sizes: Sizes | null) {
    this.model = model;
    this.sizes = sizes;
    this.table = occTable(model.project);
    this.samples = model.samples.filter(sm => sm.sample.stored);
    this.scenes = guideScenes(model);
    this.byId = new Map(model.graph.joins.map(join => [join.id, join]));
    this.stages = guideStages(model, this.samples);
    this.patterns = this.stages.map(stage => [...(this.scenes.patterns.get(stage.steps[0]?.key ?? '')?.values() ?? [])]);
    this.none = this.bits().freeze();
    this.faces = groundFacesOf(model);
    this.listDrawn();
    this.tools = new Set(this.samples.flatMap(({ nodes }) => [...nodes.values()].flatMap(({ join, instances }) => join.verb === 'tool' ? instances.flatMap(unit => unit.arrivals.flatMap(({ occ }) => occ.filter(isStandIn))) : [])));
    this.book = new PartBook(this.samples.map(sm => this.foldedBuild(sm)), this.table, keyOf, (one, other) => { this.alike(Math.min(one, other), Math.max(one, other)); });
    this.builds = this.buildPages();
  }

  bits(parts: Iterable<string> = []): BitBuilder { return new BitBuilder(parts, this.table); }
  teaching(join: string): TeachingFacts { return into(this.teachings, join, () => factsOf(this.model, join, teachingOf(this.model.graph, join, this.byId.get(join)))); }
  plansOf(step: string): (Beat[] | undefined)[] { return this.samples.map(sm => sm.states.get(step)?.plan); }

  private listDrawn(): void {
    const { model, scenes } = this;
    const add = (thing: Omit<DrawnThing, 'initialState'>, state: string, more: { sets?: string; from?: string } = {}): void => { this.drawn.set(thing.key, { thing: { ...thing, initialState: state }, ...more }); };
    for (const join of model.graph.joins) if (join.verb === 'smart') {
      const own = smartDescriptor(model.project, join.descriptor ?? ''), kind = String(own?.kind ?? 'smart'), key = smartTarget(kind, join.id);
      this.states.set(join.id, join.initial ?? '');
      if (scenes.smart.has(key)) add({ key, id: join.id, kind, descriptor: join.descriptor ?? '', ...(own?.role === 'narration' ? { role: 'narration' } : {}) }, join.initial ?? '', { sets: join.id });
    }
    for (const step of model.steps) for (const sm of this.samples) for (const p of sm.states.get(step.key)?.active ? sm.states.get(step.key)?.context?.participants ?? [] : []) if (p.kind === 'smart' && !this.drawn.has(p.target)) {
      add({ key: p.target, id: p.id, kind: p.target.slice(0, p.target.indexOf('|')), descriptor: p.descriptor, role: 'narration' }, '', { from: p.source });
    }
    for (const thing of generatedContexts(model, this.samples)) add(thing, thing.initialState);
  }

  private alike(one: number, other: number): void {
    const [a, b] = [one, other].map(at => this.samples[at]?.sample.label ?? '') as [string, string];
    if (!this.errors.some(p => p.code === 'BUILDS_ALIKE' && p.sample === a)) this.errors.push({ code: 'BUILDS_ALIKE', sample: a, message: `${a} and ${b} make the same choices in the decision matrix and play different pages: no reader could be given the right ones`, alternatives: ['give the matrix the choice that tells them apart', 'cover only one of them'] });
  }

  private foldedBuild({ sample }: SampleModel): FoldedBuild {
    const config = Object.fromEntries(this.model.project.space.axes.map(({ id }) => [id, String(sample.params[id] ?? '')])), own = this.bits(sample.occIds).addAll(sample.narration?.keys() ?? []);
    for (const key of this.drawn.keys()) if (!sample.without?.has(key)) own.add(key);
    for (const part of this.tools) if (sample.occIds.has(realOf(part)) || !!sample.narration?.has(realOf(part))) own.add(part);
    for (const pattern of this.patterns.flat()) if ([...pattern.sources].some(key => sample.occIds.has(bareOf(key)) || !!sample.narration?.has(bareOf(key)))) own.add(COPY + pattern.id);
    return { config, own: own.freeze() };
  }

  private buildPages(): (BuildPages | SizedPages)[] {
    const { model } = this, trainMemo = new Map<Beat, ReturnType<typeof copyTrains>>(), trainsOf = (beat: Beat) => into(trainMemo, beat, () => copyTrains(beat)), agreed = new Map<string, boolean>(), mixed = new Map<string, Set<number>>();
    const hardware = this.bits(hardwareOf(model.project)).freeze(), stepOf = new Map(model.steps.map(step => [step.key, step])), none: ReturnType<typeof copyTrains> = new Map();
    const mixedOf = (key: string): Set<number> => into(mixed, key, () => {
      const out = new Set<number>(), { batchOf } = this.teaching(stepOf.get(key)?.join ?? '');
      for (const plan of this.plansOf(key)) for (const beat of plan ?? []) if (!beat.slot || beat.slot.whole) for (const move of beat.moves) { const batch = batchOf.get(move.input); if (batch !== undefined && !move.ops.every(op => op.movers.every(part => hardware.has(part)))) out.add(batch); }
      return out;
    });
    const facts = {
      model, table: this.table, hardware, beatMs: BEAT_MS, teachingOf: (join: string) => this.teaching(join), nameUnits: (labels: string[]) => neutralLabel(model, labels.map(singularName), true),
      trainsOf: (step: string, beat: Beat) => into(agreed, step, () => copyTrainsAgreement(this.plansOf(step), trainsOf)) ? trainsOf(beat) : none, mixed: (step: string, batch: number) => mixedOf(step).has(batch),
    };
    return this.samples.map(sm => {
      const own = new BuildPages(sm, facts, this.errors), sized = this.sizes?.of(sm.sample);
      return this.sizes && sized ? new SizedPages(own, sized.at.flatMap(({ samples }) => samples.map(at => new BuildPages(at, facts, this.errors))), this.sizes, sized.dims, this.table, this.errors) : own;
    });
  }

  run(): CompileResult {
    const { model, book, sizes } = this;
    this.stages.forEach((stage, at) => { this.writeStage(stage, at); });
    const looks = this.lookAt(), pages = this.rows.map(row => row.page);
    this.layCopies(looks);
    const carts = this.carts();
    this.nameCopies(carts);
    const report = this.report(), hidden = [...model.project.omitted].filter(id => this.samples.some(sm => sm.sample.occIds.has(id) && !sm.owner.has(id)));
    this.lint(looks, report.steps);
    const guide: Guide = {
      format: GUIDE_FORMAT, rev: model.graph.rev, dataset: model.graph.dataset, ...(model.graph.covers ? { covers: model.graph.covers.map(entry => ({ ...entry })) } : {}), parts: book.parts, lists: book.lists, ...(sizes?.shifts.length ? { sizes: { grid: sizes.grid, shifts: sizes.shifts } } : {}), atoms: this.atoms(), hidden: hidden.length ? [{ group: 'grp_omitted_duplicates', of: book.list(hidden) }] : [], carts,
      copies: this.copies.map(({ copy }) => copy), drawn: [...this.drawn.values()].map(({ thing }) => thing),
      stages: this.stages.map(({ id, label, steps }) => { const phase = steps.map(step => presentationOf(model.graph, step.join).phase).find(Boolean); return { id, label, ...(phase ? { phase } : {}), graph: true as const }; }), pages,
    };
    return { guide, ...report, builds: this.samples.map((sm, b) => ({ sample: sm.sample.label, pages: this.rows.flatMap((row, at) => row.plays(b) ? [at] : []) })), warnings: this.warnings, errors: this.errors, untitled: this.untitled, cameras: this.cameras, stats: { steps: pages.length, stages: this.stages.length, moves: pages.reduce((n, page) => n + (page.moves?.length ?? 0), 0), parts: book.parts.length, split: book.split, carts: carts.length } };
  }

  private writeStage(stage: Stage, at: number): void {
    for (const chain of chainsOf(stage, join => presentationOf(this.model.graph, join).continues)) {
      const lays = chain.map(() => new Map<string, PageLay[]>()), rowsOf: number[][][] = [], played = chain.map((step, n) => {
        for (const pattern of this.patterns[at] ?? []) if (pattern.createdAtStepKey === step.key) { const sources = this.bits([...pattern.sources].map(bareOf)).freeze(); lays[n]?.set(pattern.id, this.laysOf(this.builds.map(build => build.laysOf(sources)), this.everywhere)); }
        const layout = stepRowLayout(this.plansOf(step.key), this.teaching(step.join).teaching);
        return this.builds.map((build, b) => {
          const pages = build.step(step), plan = build.sm.states.get(step.key)?.plan ?? [], rows = !pages.length ? [] : plan.length ? layout.rowsOf(plan) : [0], back = rows.findIndex((row, i) => i > 0 && row <= (rows[i - 1] ?? -1));
          (rowsOf[n] ??= [])[b] = rows;
          if (back > 0 && !this.errors.some(p => p.code === 'BATCH_ROW_ADMISSION' && p.join === step.join && p.sample === build.sm.sample.label)) this.errors.push({ code: 'BATCH_ROW_ADMISSION', join: step.join, sample: build.sm.sample.label, message: `${step.key} would lay ${build.sm.sample.label}'s beat ${back + 1} on row ${(rows[back] ?? 0) + 1}, at or before its beat ${back} on row ${(rows[back - 1] ?? 0) + 1}, out of the order it was checked in: a beat would be dropped or replayed`, alternatives: ['teach the batches of a concurrent group with no other input between them', 'give the input between them a batch of its own outside the group'] });
          return pages;
        });
      });
      this.builds.forEach((build, b) => { build.carryBack(played.map(own => own[b] as PlayedPage[])); });
      chain.forEach((step, n) => { this.writeStep(step, at, n > 0, played[n] as PlayedPage[][], rowsOf[n] as number[][], lays[n] as Map<string, PageLay[]>); });
    }
  }

  private layOf(text: string, of: number): PageLay { const { about, ...lay } = JSON.parse(text) as Lay; return { of, ...lay, ...(about ? { about: this.spot(about) } : {}) }; }
  private spot(about: NonNullable<Lay['about']>): NonNullable<PageLay['about']> { const { on, ...rest } = about; return { ...rest, ...(on === undefined ? {} : { on: this.book.part(bareOf(on)) }) }; }
  private laysOf(on: readonly (ReadonlyMap<string, PartSet> | undefined)[], asked: (build: number) => boolean): PageLay[] {
    return [...new Set(on.flatMap(lays => [...lays?.keys() ?? []]))].sort().map(text => this.layOf(text, this.book.fold(on.map(lays => lays?.get(text)), asked)));
  }

  private writeStep(step: GuideStep, stage: number, explicit: boolean, played: PlayedPage[][], rowsOf: number[][], lays: ReadonlyMap<string, PageLay[]>): void {
    const { model, book, samples, scenes } = this, join = this.byId.get(step.join) as Join, text = presentationOf(model.graph, step.join), scene = samples.map(sm => scenes.extras.get(sm)?.get(step.key)), states = samples.map(sm => sm.states.get(step.key));
    const starts = this.rows.length, first = !this.rows.some(row => row.stage === stage), copied = step.kind === 'copies', looks = join.verb === 'inspect' || (join.verb === 'actuate' && borrowsScene(join, this.byId));
    const was = new Map(this.states), set = !copied && step.cls === 0 && states.some(state => state?.active) ? [...this.drawn].filter(([, { sets }]) => sets !== undefined && Object.hasOwn(join.sets ?? {}, sets) && states.some(state => Object.hasOwn(state?.smart ?? {}, sets))).map(([key]) => key) : [];
    const stateOf = (key: string, of: ReadonlyMap<string, string>): string => { const { sets, from, thing } = this.drawn.get(key) ?? {}; return of.get(sets ?? from ?? key) ?? thing?.initialState ?? ''; };
    for (const key of set) { const id = this.drawn.get(key)?.sets as string; this.states.set(id, String(join.sets?.[id])); }
    const rows = [...new Set(rowsOf.flat())].sort((a, b) => a - b), numbering = !copied && this.keepsNumbering(join.id) ? this.numberingOf(step) : null;
    if (numbering?.folded.length) {
      this.warnings.push(...foldedHeadProblems(model.graph, join, step.cls, numbering.folded));
      for (const fold of numbering.folded) for (const address of [String(fold), `class${step.cls + 1}:${fold}`]) this.folded.add(`${join.id}|${address}`);
    }
    const marks = join.verb === 'prepare' || join.verb === 'inspect' ? this.marksOf(join) : [], camera = resolvedCamera(cameraOf(model.graph, join));
    if (camera?.orientationLink && linkProblem(model.graph, join)) delete camera.orientationLink;
    let head = -1, title = '';
    rows.forEach((row, n) => {
      const here = played.map((own, b) => { const at = (rowsOf[b] as number[]).indexOf(row); return at < 0 ? undefined : own[at]; }), plays = (b: number): boolean => here[b] !== undefined, opens = first && n === 0;
      const extra = scene.map((own, b) => plays(b) && own?.size ? this.bits(own).freeze() : this.none), shows = here.map((page, b) => page?.shows.union(extra[b] as PartSet));
      const stated = extra.map(own => n === 0 && set.length ? this.bits(set.filter(key => own.has(key))).freeze() : this.none), marked = n === 0 ? marks : [];
      const moving = here.map((page, b) => page && page.legs.reduce((all, leg) => all.addAll(leg.parts), this.bits(stated[b])).freeze()), targets = !copied && join.verb === 'inspect' && join.base && join.parts?.length ? here.map((page, b) => page && this.subject(join, states[b], samples[b] as SampleModel, page)) : null;
      const acts = here.map((page, b) => {
        if (!page) return undefined;
        if (targets) return targets[b];
        const own = this.bits(moving[b]);
        if (join.verb !== 'state') own.deleteAll(stated[b] as PartSet);
        for (const mark of marked) own.addAll(mark.on[b] ?? this.none);
        return own.size ? own.freeze() : stated[b];
      });
      const work = here.map((page, b) => {
        if (!page || acts[b]?.size) return undefined;
        const fresh = this.bits(page.brings).addAll([...extra[b] as PartSet].filter(key => key.startsWith(COPY)));
        return looks || !this.rows.length ? shows[b] : fresh.freeze();
      });
      here.forEach((page, b) => { if (page && !acts[b]?.size && !work[b]?.size) here[b] = shows[b] = undefined; });
      const follows = here.find(page => page)?.follows;
      if (follows === undefined) return;
      if (!follows) {
        head = (numbering ? numbering.of(row) : undefined) ?? head + 1;
        const authored = authoredTitle(model.graph, step, head);
        title = authored.title;
        if (authored.missing) this.untitled.push({ code: 'TITLE_MISSING', join: step.join, message: `${step.join} has no authored title for its ${authored.missing === 'title' ? 'first step' : authored.missing === 'copies' ? 'remaining copies step' : `step ${authored.missing}`}: a step title is always authored, never generated`, alternatives: [`set-text ${step.join} ${authored.missing.replace(/\[\d+\]$/, '')}`] });
      }
      if (!copied && !explicit) addTo(this.heads, join.id, `class${step.cls + 1}:${head}`);
      const id = rowId(step.key, row), lay = this.laysOf(here.map(page => page?.lay), plays), moves = this.moves(here, plays), sets = this.sets(step, row, here, plays), movingList = book.fold(moving, this.everywhere, byKey), actsList = book.fold(acts, this.everywhere, byKey), chained = follows || explicit;
      const listed = book.fold(shows, plays), nameOf = (part: number): string => { const own = book.parts[part] as Guide['parts'][number]; return typeof own === 'string' ? own : own[0]; };
      const drawn = readList(book.lists[listed] as number[]).flatMap((part): [number, string, string][] => { const key = nameOf(part); return this.drawn.has(key) ? [[part, stateOf(key, this.rows.length === starts ? was : this.states), stateOf(key, this.states)]] : []; });
      if (this.rows.length === starts) for (const [pattern, own] of lays) this.addCopy(pattern, stage, starts, step, own);
      for (const part of new Set(here.flatMap(own => [...own?.debut ?? []].filter(isStandIn)))) {
        const id = standInPatternId(part), known = this.copies.find(own => own.copy.id === id);
        if (!known) this.copies.push({ stage, copy: { id, of: book.list([realOf(part)]), page: this.rows.length, copies: 1, offset: [0, 0, 0] } });
        else if (known.stage !== stage && !this.errors.some(p => p.code === 'TOOL_ACROSS_STAGES' && p.join === step.join)) this.errors.push({ code: 'TOOL_ACROSS_STAGES', join: step.join, message: `${occName(model.project, realOf(part))} is still in place as a tool when ${(this.stages[stage] as Stage).label} starts: a tool is taken out in the stage it is put in`, alternatives: ['take the tool out before the stage ends', 'put the steps that need it in the same chapter'] });
      }
      const page: GuidePage = {
        id, stage, title, ...(row === 0 && !copied && text.body ? { text: text.body } : {}), ...(chained ? { follows: true } : {}), ...(looks ? { look: true } : {}),
        ms: Math.max(BEAT_MS, ...here.flatMap(own => own?.legs.map(leg => leg.start + leg.ms) ?? [])), lead: opens ? 0 : LEAD_MS, shows: listed,
        ...(lay.length ? { lay } : {}), ...(moves.length ? { moves } : {}), ...(sets.length ? { sets } : {}), moving: movingList, ...(actsList === movingList ? {} : { acts: actsList }), ...(work.some(own => own?.size) ? { work: book.fold(work, this.everywhere) } : {}),
        ...(marked.length ? { marks: marked.map(mark => ({ id: mark.id, of: book.fold(mark.on.map((own, b) => plays(b) ? own : undefined), plays, byKey), ...(mark.faces.length ? { faces: mark.faces } : {}) })) } : {}), ...(drawn.length ? { drawn } : {}),
      };
      const address = copied ? null : `class${step.cls + 1}:${head}`, own = !address ? undefined : camera?.heads?.[address] ?? (head > 0 ? camera?.heads?.[String(head)] : undefined);
      const firstHead = !follows && !this.rows.some(other => other.step.join === step.join && !other.page.follows && other.id !== id), seen: ResolvedCamera | undefined = own && camera ? { ...camera, ...(own.view !== undefined ? { view: own.view } : {}), ...(own.zoom !== undefined ? { zoom: own.zoom } : {}), reason: own.reason } : camera;
      if (own?.view !== undefined) delete seen?.orientationLink;
      const focus = chained || (camera?.focus === null && firstHead && !own?.focus) ? undefined : this.focus(step, join, own?.focus ?? (firstHead ? camera?.focus : undefined), set, here, extra, states);
      this.rows.push({
        id, step, row, stage, follows: chained, page, plays, shows, moving, focus, coverFocus: camera?.cover?.focus == null ? undefined : this.focus(step, join, camera.cover.focus, set, here, extra, states) ?? [], keepsView: copied && !opens,
        look: { id, stage: (this.stages[stage] as Stage).id, label: (this.stages[stage] as Stage).label, join, follower: chained || copied, ...(copied ? { copies: true } : { camera: seen }), face: this.faces.get(step.join) },
      });
    });
  }

  private subject(join: Join, state: StepState | undefined, sm: SampleModel, page: PlayedPage): PartSet {
    const out = this.bits(), played = state?.played;
    if (!state?.plan.length) for (const part of sm.nodes.get(join.id)?.worked?.get(played?.id ?? '') ?? []) out.add(part);
    else {
      for (const part of [...played?.baseParts ?? [], ...played?.startParts ?? [], ...played?.partsAfter ?? []]) out.add(part);
      for (const part of page.brings) out.add(part);
    }
    return this.bits().addIntersection(out.freeze(), page.shows).freeze();
  }

  private marksOf(join: Join): { id: string; on: (PartSet | undefined)[]; faces: unknown[] }[] {
    const groups = faceGroupsOf(this.model);
    return (join.operations ?? []).flatMap(op => {
      const faces = new Map<string, unknown>(), on = this.samples.map(sm => {
        const own = (sm.nodes.get(join.id)?.preparation ?? []).filter(prepared => prepared.id === op.id).flatMap(prepared => [...prepared.faces]);
        for (const [part, names] of own) for (const name of names) { const group = groups[name], geometry = this.model.project.occ.get(part)?.geomId; if (group && group.geometry === geometry) faces.set(`${part}|${name}`, { target: keyOf(part), geometry: group.geometry, mesh: group.mesh, group: name, color: PREPARE_COLOR, ...(op.through ? { through: true } : {}) }); }
        return own.length ? this.bits(own.map(([part]) => part)).freeze() : undefined;
      });
      return on.some(own => own) ? [{ id: op.id, on, faces: [...faces.values()] }] : [];
    });
  }

  private sets(step: GuideStep, row: number, here: readonly (PlayedPage | undefined)[], plays: (build: number) => boolean): PageSet[] {
    const copied = row === 0 ? [...(this.scenes.sets.get(step.key)?.values() ?? [])].map(pattern => ({ id: pattern.id, of: this.book.ordered([...pattern.sources].map(bareOf).sort(byKey)), ...(pattern.name ? { name: `${pattern.copies}x ${pattern.name}` } : {}) })) : [];
    const kinds = [...new Set(here.flatMap(page => [...page?.callouts.keys() ?? []]))], { labels } = this.teaching(step.join);
    const units = row === 0 ? [...new Map(this.samples.flatMap((sm, b) => { const unit = plays(b) ? this.appearing(sm, step) : null; return unit ? [unit] : []; }))].map(([id, name]) => ({ id: unitCartId(id), of: this.book.fold(this.samples.map(sm => { const unit = sm.nodes.get(step.join)?.instances.find(own => own.id === id); return unit && this.bits(unit.partsAfter).freeze(); }), plays, byKey), name, cart: true as const })) : [];
    return [...copied, ...kinds.map(kind => ({ id: `${rowId(step.key, row)} ${kind}`, of: this.book.fold(here.map(page => page && this.bits(page.callouts.get(kind)).freeze()), plays, byKey), name: labels[kind] ?? '' })), ...units];
  }
  private appearing(sm: SampleModel, step: GuideStep): [string, string] | null {
    const unit = sm.states.get(step.key)?.played, build = this.builds[this.samples.indexOf(sm)];
    if (!unit || unit.id.startsWith(`${step.join}#`) || !unit.baseParts.length || !build?.appears(step.key)) return null;
    const name = bodyName(sm, unit.id, step.join, this.model.walk);
    return name ? [unit.id, singularName(name)] : null;
  }

  private moves(here: readonly (PlayedPage | undefined)[], plays: (build: number) => boolean): PageMove[] {
    const slots = slotNames(here), found = new Map<string, { move: Omit<PageMove, 'of'>; about: Leg['about']; on: (PartSet | undefined)[]; queue: string }>(), orders: string[][] = [], queues = new Map<string, Map<string, string[]>>();
    const named = (b: number, name: string): string => name.replace(/^([my])(\d+)/, (_, kind: string, slot: string) => kind + slots(b, Number(slot)));
    here.forEach((page, b) => {
      const order: string[] = [];
      for (const { parts, about, still: _still, how, cart, slot, pool, ...rest } of page?.legs ?? []) {
        const { order: listed, ...ways } = how ?? {}, queue = `${named(b, pool ?? cart ?? '')} ${rest.start}`;
        if (listed) into(queues, queue, () => new Map<string, string[]>()).set(listed.join(), listed);
        const move = { ...rest, ...(how ? { how: { ...ways, ...(listed ? { order: 0 } : {}) } } : {}), ...(cart ? { cart: named(b, cart) } : {}), ...(slot ? { slot: named(b, slot) } : {}), ...(pool ? { pool: named(b, pool) } : {}) } as Omit<PageMove, 'of'>;
        const name = JSON.stringify([move, about]), entry = into(found, name, () => ({ move, about, on: [], queue }));
        entry.on[b] = entry.on[b]?.union(parts) ?? parts;
        if (!order.includes(name)) order.push(name);
      }
      if (order.length) orders.push(order);
    });
    return (inOneOrder(orders) ?? [...found.keys()]).map(name => {
      const { move, about, on, queue } = found.get(name) as NonNullable<ReturnType<typeof found.get>>, listed = [...queues.get(queue)?.values() ?? []];
      return { of: this.book.fold(here.map((_, b) => on[b]), plays, byKey), ...move, ...(about ? { about: this.spot(about) } : {}), ...(move.how?.order === undefined ? {} : { how: { ...move.how, order: this.book.ordered(inOneOrder(listed) ?? listed.flat()) } }) };
    });
  }

  private focus(step: GuideStep, join: Join, authored: readonly Ref[] | null | undefined, set: readonly string[], here: readonly (PlayedPage | undefined)[], extra: readonly PartSet[], states: readonly (StepState | undefined)[]): string[] | undefined {
    if (authored) return [...new Set(authored.flatMap(ref => this.refParts(ref, step)))].flatMap(key => [key, ...this.twins(key, set)]);
    if (step.kind !== 'copies') return undefined;
    if (states.some(state => state?.represented?.length)) return [];
    const smart = [...new Set(extra.flatMap(own => [...own].filter(key => Object.hasOwn(join.sets ?? {}, this.drawn.get(key)?.sets ?? ''))))], fresh = [...new Set(here.flatMap(page => [...page?.brings ?? []].map(keyOf)))].sort();
    return fresh.length ? [...fresh, ...smart] : smart;
  }
  private refParts(ref: Ref, step: GuideStep): string[] {
    const { model } = this, smart = 'result' in ref ? [...this.drawn].find(([, { sets }]) => sets === ref.result)?.[0] : undefined;
    if (smart) return [smart, ...this.samples.flatMap(sm => (sm.states.get(step.key)?.context?.participants ?? []).flatMap(p => p.kind === 'smart' && 'result' in ref && p.source === ref.result ? [p.target] : []))].slice(-1);
    const own = 'result' in ref ? model.samples.flatMap(sm => (sm.nodes.get(ref.result)?.instances ?? []).filter(inst => !ref.in || inst.origin.some(id => resolveSelector(model.project, model.graph, sm.sample, { name: '*', in: ref.in as string[] }).includes(id))).flatMap(inst => inst.partsAfter)) : model.samples.flatMap(sm => resolveSelector(model.project, model.graph, sm.sample, ref.part));
    const keys = new Set(own.map(keyOf)), views = new Set<string>();
    for (const sm of this.samples) for (const p of sm.states.get(step.key)?.context?.participants ?? []) if ((p.kind === 'occurrence' && p.sources.some(id => keys.has(keyOf(id)))) || (p.kind === 'generated' && 'result' in ref && ref.result === step.join)) views.add(p.target);
    return [...(views.size ? views : keys)];
  }
  private twins(key: string, set: readonly string[]): string[] {
    const table = smartDescriptors(this.model.project), own = this.drawn.get(key)?.thing, active = set.flatMap(other => this.drawn.get(other)?.thing ?? []);
    if (!own || active.some(other => other.descriptor === own.descriptor && other.key !== key)) return [];
    const twins = active.filter(other => other.kind === own.kind && other.descriptor !== own.descriptor && descriptorFields(table, other.descriptor)?.focusTwinOf === own.descriptor && !this.book.meet(key, other.key));
    return twins.length === 1 && twins[0] ? [twins[0].key] : [];
  }

  private lookAt(): RowLook[] {
    const { graph } = this.model, admission = this.rows.map(row => ({ key: row.id, samples: this.samples.flatMap((sm, b) => row.plays(b) ? [sm.sample.label] : []) }));
    const { looks, problems } = rowLooks(this.rows.map(row => row.look), graph.presentation.home, { chapters: graph.presentation.chapters, admission });
    for (const p of problems) (p.warning ? this.warnings : this.errors).push(p);
    this.rows.forEach((row, i) => {
      const before = this.rows[i - 1]?.stage === row.stage ? looks[i - 1]?.view : undefined;
      if (row.keepsView && !row.follows && before?.z !== undefined) { const { z: _z, ...view } = before, look = looks[i] as RowLook; Object.assign(look, { view, own: true, from: { ...look.from, zoom: { from: 'copies', step: row.id } } }); const next = looks[i + 1]; if (next && this.rows[i + 1]?.stage === row.stage && !next.own && next.from.direction.from !== 'linked') { next.view = before; next.own = true; } }
    });
    let carried: string[] | undefined, aim: CameraSource = { from: 'everything', step: null };
    this.rows.forEach((row, i) => {
      const { view, own, tile, cover, from } = looks[i] as RowLook, page = row.page, { face } = row.look;
      if (this.rows[i - 1]?.stage !== row.stage) { carried = undefined; aim = { from: 'everything', step: null }; }
      carried = row.focus ?? carried;
      if (row.focus) aim = row.focus.length ? { from: row.step.kind === 'copies' ? 'copies' : 'written', step: row.id } : { from: 'everything', step: null };
      this.cameras.set(row.id, { ...from, aim: { ...aim, from: aim.step === null || aim.step === row.id ? aim.from : 'carried' } });
      const focus = carried?.length ? this.book.list(carried.map(bareOf)) : undefined, coverFocus = row.coverFocus === undefined ? focus : row.coverFocus.length ? this.book.list(row.coverFocus.map(bareOf)) : undefined, coverView = cover ?? view;
      Object.assign(page, view ? { view } : {}, focus === undefined ? {} : { focus }, row.focus !== undefined || own ? { keyed: true } : {}, face && face !== 'BOTTOM' ? { rests: face } : {}, tile ? { tile: true } : {}, (row.coverFocus !== undefined || cover) && (coverFocus !== focus || JSON.stringify(coverView) !== JSON.stringify(view)) ? { cover: { ...(coverView ? { view: coverView } : {}), ...(coverFocus === undefined ? {} : { focus: coverFocus }) } } : {});
    });
    return looks;
  }

  private addCopy(id: string, stage: number, page: number, step: GuideStep, lay: PageLay[]): void {
    const pattern = this.patterns[stage]?.find(own => own.id === id) as CopyPattern, sources = [...pattern.sources].map(bareOf), { copies, offset, columns, rowOffset, slot, destinations, kind, clip, standsFor } = pattern, name = this.scenes.sets.get(step.key)?.get(id)?.name;
    this.copies.push({ stage, pattern, copy: {
      id, of: this.book.ordered(sources.sort(byKey)), ...(name ? { name: `${copies}x ${name}` } : {}), ...(lay.length ? { lay } : {}), page, copies, offset,
      ...(kind === 'context' || destinations ? {} : { ...(columns ? { columns } : {}), rowOffset, slot }), ...(destinations ? { destinations } : {}), ...(standsFor.size ? { standsFor: this.book.ordered([...standsFor].sort().map(bareOf)) } : {}), ...(kind === 'context' ? { context: true as const } : {}), ...(clip ? { clip } : {}),
    } });
  }
  private layCopies(looks: readonly RowLook[]): void {
    for (const { copy, pattern } of this.copies) if (pattern) {
      const { layout, copies, createdAtStepKey: step } = pattern, view = looks[copy.page]?.view, turn = view && viewTurn(view), problem = layout && authoredCopyGridProblem(layout, copies);
      if (problem) this.errors.push({ code: 'COPY_LAYOUT_INVALID', message: `${step}: ${problem}` });
      if (layout) {
        const grid = layout.authored ?? (turn && copyGridFor(layout, copies, turn)) ?? pattern;
        Object.assign(copy, { offset: grid.offset, columns: grid.columns, rowOffset: grid.rowOffset });
        if (!(grid.columns > 0)) for (const field of ['columns', 'rowOffset', 'slot'] as const) delete copy[field];
      }
      const by = this.book.apart(this.samples.map(({ sample }) => this.sizes?.copy(sample, pattern, turn) ?? undefined)).filter(({ value }) => value.some(shift => shift !== null));
      if (by.length) copy.by = by.map(({ value: [along, across], only }) => [along, across, ...(only ? [only] : [])] as NonNullable<GuideCopy['by']>[number]);
    }
  }

  private nameCopies(carts: readonly GuideCart[]): void {
    const { book } = this, named = (list: number | undefined): string => JSON.stringify([...new Set(readList(book.lists[list ?? -1] ?? []).map(at => { const part = book.parts[at] as Guide['parts'][number]; return typeof part === 'string' ? part : part[0]; }))].sort());
    const units = carts.flatMap(({ name, at }) => name ? [{ name, parts: named(at[0]?.[1]) }] : []);
    for (const { copy } of this.copies) if (copy.standsFor !== undefined) {
      const parts = named(copy.standsFor), names = new Set(units.flatMap(unit => unit.parts === parts ? [unit.name] : []));
      if (names.size === 1) copy.title = [...names][0] as string;
    }
  }

  private carts(): GuideCart[] {
    const { samples, model, byId } = this, pagesOf = new Map<string, number[]>(), now = samples.map(() => new Map<string, BitBuilder>()), labels = new Map<string, string>(), carts = new Map<string, GuideCart['at']>(), owners = samples.map(sm => soleUnits(sm, model.walk));
    this.rows.forEach((row, at) => { into(pagesOf, row.step.join, () => []).push(at); });
    for (const join of model.walk) {
      const pages = pagesOf.get(join) ?? [], [at] = pages, verb = byId.get(join)?.verb, landings: { page: number; own: Map<string, BitBuilder>; unit: string; receiver: string }[] = [], started = new Set<string>();
      if (at === undefined || verb === 'given' || verb === 'reference' || benchInspection(byId.get(join))) continue;
      samples.forEach((sm, b) => {
        const node = sm.nodes.get(join);
        if (!node?.exists) return;
        for (const unit of node.instances) {
          if (node.join.name) labels.set(unit.id, node.join.name);
          const own = now[b] as Map<string, BitBuilder>, parts = into(own, unit.id, () => this.bits(restOf(sm, unit.id).filter(part => owners[b]?.get(part) === unit.id)));
          for (const part of [...unit.startParts, ...unit.arrivals.flatMap(arrival => arrival.kind === 'unit' || stateMove(arrival) ? [] : arrival.occ)]) if (owners[b]?.get(part) === unit.id) parts.add(part);
          for (const arrival of unit.arrivals) if (arrival.kind === 'unit' && arrival.unit && arrival.unit !== unit.id) landings.push({ page: pages.filter(page => arrival.occ.some(part => this.rows[page]?.moving[b]?.has(part))).at(-1) ?? at, own, unit: arrival.unit, receiver: unit.id });
          started.add(unit.id);
        }
      });
      for (const page of pages) {
        const touched = new Map([...page === at ? started : []].map(unit => [unit, new Set<string | null>([null])]));
        for (const { own, unit, receiver } of landings.filter(landing => landing.page === page)) {
          own.get(receiver)?.addAll(own.get(unit) ?? []);
          into(touched, receiver, () => new Set([null]));
          into(touched, unit, () => new Set()).add(receiver);
        }
        for (const [unit, receivers] of touched) for (const receiver of receivers) into(carts, unit, () => []).push([page, this.book.fold(now.map(own => own.get(unit)?.freeze())), receiver]);
      }
    }
    const kept = new Set([...carts].flatMap(([unit, at]) => labels.has(unit) && at.some(([, of]) => this.book.lists[of]?.length) ? [unit] : []));
    for (const unit of kept) for (const [, , parent] of carts.get(unit) ?? []) if (parent) kept.add(parent);
    return [...carts].flatMap(([unit, at]) => kept.has(unit) ? [{ id: unitCartId(unit), ...(labels.has(unit) ? { name: labels.get(unit) as string, unit: true as const } : {}), at: at.filter(([, of, parent], i) => i === 0 || of !== at[i - 1]?.[1] || parent !== at[i - 1]?.[2]).map(([page, of, parent]) => [page, of, parent && unitCartId(parent)] as GuideCart['at'][number]) }] : []);
  }

  private atoms(): Guide['atoms'] {
    const { model, samples } = this, atomOf = new Map<string, string>(), atoms = new Map<string, Set<string>>(), add = (atom: string, parts: readonly string[]): void => { for (const part of parts) if (!atomOf.has(part)) { atomOf.set(part, atom); into(atoms, atom, () => new Set()).add(part); } };
    const looks = (id: string): boolean => this.byId.get(id)?.verb === 'inspect', walk = [...model.walk.filter(id => !looks(id)), ...model.walk.filter(looks)], nameOf = (id: string): string => (model.project.occ.get(id)?.name ?? id).replace(/(?!^)__.*$/, '');
    for (const sm of samples) for (const id of walk) for (const unit of sm.nodes.get(id)?.exists ? sm.nodes.get(id)?.instances ?? [] : []) {
      add(`${id} base`, unit.startParts);
      for (const arrival of unit.arrivals) if (arrival.kind !== 'unit' && !stateMove(arrival)) add(`${id} ${arrival.input}`, arrival.occ);
    }
    return [...atoms.values()].flatMap(parts => {
      const read = sizeNeutralNames(model.project.space, [...parts].map(nameOf), configurationWords(model.project)), of = (id: string): string => read.get(nameOf(id)) ?? id, kinds = new Set(read.values()).size;
      return kinds < 2 || (kinds === 2 && samples.some(sm => new Set([...parts].filter(id => sm.sample.occIds.has(id)).map(of)).size > 1)) ? [[this.book.list(parts), neutralLabel(model, read.keys(), true)] as [number, string]] : [];
    });
  }

  private readonly numberings = new Map<string, HeadNumbering | null>();
  private numberingOf(step: GuideStep): HeadNumbering | null {
    return into(this.numberings, step.key, () => {
      const states = this.samples.flatMap(sm => { const state = sm.states.get(step.key); return state?.authoredPlan ? [state] : []; });
      if (!states.length) return null;
      const now = stepRowLayout(this.plansOf(step.key), this.teaching(step.join).teaching), before = stepRowLayout(states.map(state => state.authoredPlan), presentationOf(this.model.graph, step.join).teaching), toBefore = new Map<number, number>(), goesOn = { before: new Map<number, boolean>(), now: new Map<number, boolean>() };
      let last = 0, rows = 0;
      for (const state of states) {
        const old = state.authoredPlan ?? [], oldRows = before.rowsOf(old), newRows = now.rowsOf(state.plan);
        old.forEach((beat, i) => { const row = oldRows[i] as number; last = Math.max(last, row); if (row > 0 && !goesOn.before.has(row)) goesOn.before.set(row, beat.continues); });
        state.plan.forEach((beat, i) => {
          const row = newRows[i] as number, first = beat.moves[0], same = first ? old.findIndex(other => other.moves.some(move => move.ops[0] === first.ops[0] && move.phase === first.phase)) : -1;
          rows = Math.max(rows, row + 1);
          if (row > 0 && !goesOn.now.has(row)) goesOn.now.set(row, beat.continues);
          if (same >= 0 && !toBefore.has(row)) toBefore.set(row, oldRows[same] as number);
        });
      }
      const headAt: number[] = [];
      for (let row = 0, head = -1; row <= last; row++) headAt[row] = goesOn.before.get(row) ? head : ++head;
      const heads = Array.from({ length: rows }, (_, row) => row).filter(row => !goesOn.now.get(row)), numbers = heads.map(row => toBefore.has(row) ? headAt[toBefore.get(row) as number] : undefined);
      if (!numbers.every((n, i) => n !== undefined && (i === 0 || n > (numbers[i - 1] as number)))) return null;
      const of = new Map(heads.map((row, i) => [row, numbers[i] as number])), shown = new Set(headAt);
      return { of: row => of.get(row), folded: [...shown].filter(head => head > 0 && !numbers.includes(head)).sort((a, b) => a - b), authored: shown };
    });
  }
  private readonly kept = new Map<string, boolean>();
  private keepsNumbering(join: string): boolean {
    return into(this.kept, join, () => {
      const own = presentationOf(this.model.graph, join).heads ?? [];
      if (!own.length) return false;
      const numbered = this.model.steps.filter(step => step.join === join && step.kind !== 'copies').flatMap(step => this.numberingOf(step) ?? []);
      return numbered.some(n => n.folded.length) && numbered.every(n => [...n.authored].every(head => head === 0 || !!own[head - 1]));
    });
  }

  private report(): Pick<CompileResult, 'steps' | 'pages'> {
    const out: CompileResult['steps'] = [], pages = new Map<string, { step: string; join: string }>();
    this.rows.forEach((row, at) => {
      const head = out.at(-1), follows = row.page.follows && row.row > 0 && this.rows[at - 1]?.step === row.step && !this.headOf(row);
      pages.set(row.id, { step: follows && head ? head.key : row.id, join: row.step.join });
      if (follows && head) { head.beats++; return; }
      const here = this.samples.filter((_, b) => row.plays(b));
      out.push({ key: row.id, join: row.step.join, kind: row.step.kind, stage: (this.stages[row.stage] as Stage).id, title: row.page.title, beats: 1, families: [...new Set(here.map(sm => familyLabel(sm.sample.family)))], samples: here.map(sm => sm.sample.label) });
    });
    return { steps: out, pages };
  }
  private headOf(row: Row): boolean { return !this.samples.some(sm => { const plan = sm.states.get(row.step.key)?.plan ?? []; return plan.some((beat, i) => beat.continues && stepRowLayout(this.plansOf(row.step.key), this.teaching(row.step.join).teaching).rowsOf(plan)[i] === row.row); }); }

  private lint(looks: readonly RowLook[], report: CompileResult['steps']): void {
    const { model, samples } = this, rows = this.rows;
    this.errors.push(...uncheckedPlayback(model, samples, step => { const layout = stepRowLayout(this.plansOf(step.key), this.teaching(step.join).teaching); return plan => layout.rowsOf(plan); }));
    const found = focusProblems(samples, rows.map(row => ({ join: row.step.join, focus: row.focus, inherits: row.focus === undefined && !row.follows && row.step.kind !== 'copies', stage: row.stage, cover: row.coverFocus, shows: row.shows })));
    this.errors.push(...found.errors);
    this.warnings.push(...found.warnings);
    this.errors.push(...this.sizes?.problems ?? []);
    const continued = continuationProblems(model.graph, rows.map(row => ({ join: row.step.join, stage: row.stage, follows: row.follows })), restFaces(model.graph, model.chapterOf));
    this.errors.push(...continued.errors);
    this.warnings.push(...continued.warnings);
    this.errors.push(...unknownHeadProblems(model.graph, report, this.heads, this.folded));
    const authored = new Set(Object.entries(model.graph.presentation.steps ?? {}).flatMap(([id, step]) => step.camera?.cover?.view !== undefined ? [id] : []));
    this.errors.push(...coverTileProblems(rows.flatMap((row, i) => looks[i]?.tile ? [{ id: row.id, join: row.step.join, stage: (this.stages[row.stage] as Stage).label, view: looks[i]?.cover ?? row.page.view }] : []), authored));
  }
}

interface HeadNumbering { of: (row: number) => number | undefined; folded: number[]; authored: ReadonlySet<number> }

function chainsOf(stage: Stage, continues: (join: string) => string | undefined): GuideStep[][] {
  const chains: GuideStep[][] = [], goesOn = new Map<string, boolean>();
  let last = '';
  for (const step of stage.steps) {
    const own = into(goesOn, step.join, () => !!last && continues(step.join) === last);
    if (own) (chains.at(-1) as GuideStep[]).push(step); else chains.push([step]);
    last = step.join;
  }
  return chains;
}

function slotNames(here: readonly (PlayedPage | undefined)[]): (build: number, slot: number) => number {
  const lead = new Map<string, string>(), root = (part: string): string => { let at = part; while (lead.get(at) !== at) at = lead.get(at) ?? at; return at; };
  const firsts = here.map(page => {
    const slots = new Map<number, string>();
    for (const { cart, slot, parts } of page?.legs ?? []) {
      const at = /^m(\d+)/.exec(slot ?? cart ?? '')?.[1];
      if (at !== undefined) for (const part of parts) {
        if (!lead.has(part)) lead.set(part, part);
        const a = root(into(slots, Number(at), () => part)), b = root(part);
        if (a !== b) lead.set(b, a);
      }
    }
    return slots;
  });
  const orders = firsts.map(slots => [...slots].sort(([a], [b]) => a - b).map(([, part]) => root(part))), order = orders.some(own => new Set(own).size < own.length) ? null : inOneOrder(orders);
  return (build, slot) => { const part = order && firsts[build]?.get(slot); return part ? order.indexOf(root(part)) : slot; };
}

function restOf(sm: SampleModel, unit: string): readonly string[] {
  const node = sm.nodes.get(unit.split('#')[0] ?? '');
  return node?.join.verb === 'given' && !node.join.parts?.length ? node.instances.find(own => own.id === unit)?.startParts ?? [] : [];
}

function soleUnits(sm: SampleModel, walk: readonly string[]): Map<string, string> {
  const owner = new Map<string, string>(), own = (part: string, unit: string): void => { if (isStandIn(part)) return; if (!owner.has(part)) owner.set(part, unit); else if (owner.get(part) !== unit) owner.set(part, ''); };
  for (const id of walk) {
    const node = sm.nodes.get(id);
    if (node?.join.verb === 'given') for (const unit of node.instances) for (const part of restOf(sm, unit.id)) own(part, unit.id);
    else if (node?.exists && node.join.verb !== 'reference' && !benchInspection(node.join)) for (const unit of node.instances) {
      if (unit.id.startsWith(`${id}#`)) for (const part of unit.startParts) own(part, unit.id);
      for (const arrival of unit.arrivals) if (arrival.kind !== 'unit' && !stateMove(arrival)) for (const part of arrival.occ) own(part, unit.id);
    }
  }
  return owner;
}

const unitCartId = (unit: string): string => 'unit_' + [...unit].map(ch => /[A-Za-z0-9]/.test(ch) ? ch : `_${(ch.codePointAt(0) ?? 0).toString(16)}_`).join('');

const faceGroupFiles = new Map<string, Record<string, { geometry: string; mesh: number }>>();
const faceGroupsOf = (model: GraphModel): Record<string, { geometry: string; mesh: number }> => into(faceGroupFiles, path.join(projectFolder(model.project.root || BUILDER_ROOT, model.project.dataset), 'face_groups.json'), () => {
  try {
    return (JSON.parse(fs.readFileSync(path.join(projectFolder(model.project.root || BUILDER_ROOT, model.project.dataset), 'face_groups.json'), 'utf8')) as { groups?: Record<string, { geometry: string; mesh: number }> }).groups ?? {};
  } catch {
    return {};
  }
});

function generatedContexts(model: GraphModel, samples: readonly SampleModel[]): DrawnThing[] {
  const dimensions = new Set(model.project.space.dimensions.map(d => d.id)), names = model.project.space.axes.map(axis => axis.id);
  return model.graph.joins.flatMap(join => {
    const declared = join.context, gen = declared?.generator && declared.region !== undefined ? contextGenerator(declared.generator) : null, step = model.steps.find(own => own.join === join.id)?.key ?? '';
    if (!declared?.generator || !gen) return [];
    const resolved = samples.flatMap(sm => { const own = sm.states.get(step)?.active ? sm.nodes.get(join.id)?.context?.participants.find(p => p.kind === 'generated') : undefined; return own?.kind === 'generated' ? [{ params: sm.sample.params, target: own.target, input: own.frame.input }] : []; });
    if (!resolved[0]) return [];
    const clashes = (axes: readonly string[]): number => resolved.reduce((n, a, i) => n + resolved.slice(i + 1).filter(b => axes.every(axis => String(a.params[axis]) === String(b.params[axis])) && JSON.stringify(a.input) !== JSON.stringify(b.input)).length, 0);
    const axes = Object.values(gen.hostAxes ?? {}).filter(axis => names.includes(axis)), left = names.filter(axis => !dimensions.has(axis) && !axes.includes(axis));
    while (clashes(axes) && left.length) { const best = left.reduce((b, axis) => clashes([...axes, axis]) < clashes([...axes, b]) ? axis : b); axes.push(best); left.splice(left.indexOf(best), 1); }
    const inputs = new Map<string, { when: Record<string, Set<string>>; input: unknown }>();
    for (const { params, input } of resolved) { const entry = into(inputs, JSON.stringify(input), () => ({ when: Object.fromEntries(axes.map(axis => [axis, new Set<string>()])), input })); for (const axis of axes) entry.when[axis]?.add(String(params[axis] ?? '')); }
    const compiled = gen.compileRecord({ generator: declared.generator, region: declared.region, ...(declared.choices ? { choices: declared.choices } : {}), ...(declared.compare ? { compare: declared.compare } : {}), ...(declared.standoff ? { standoff: declared.standoff } : {}), ...(declared.subjects ? { subjects: declared.subjects } : {}) },
      [...inputs.values()].map(({ when, input }) => ({ when: Object.fromEntries(Object.entries(when).map(([axis, codes]) => [axis, [...codes].sort()])), input })));
    return [{ key: resolved[0].target, id: join.id, kind: gen.smartKind, descriptor: gen.id, role: 'narration' as const, initialState: compiled.initialState, context: compiled.context }];
  });
}
