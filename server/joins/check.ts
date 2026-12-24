import { groundFacesOf } from './ground.ts';
import { overBuilds } from './findings.ts';
import { modelInvariants } from './invariants.ts';
import { baseRefs, type Graph, physicalOf, type Problem, type Selector } from './model.ts';
import { occTable, sharingParts } from './part_set.ts';
import { covered, type Project } from './project.ts';
import { buildMechanics, closeNames, finishModel, type GraphModel, type MechanicsModel, resolveSelector, selectorText } from './resolve.ts';
import { resolveMechanics } from './vars.ts';
import { memoWeak } from './util.ts';
import { presentationProblems } from './views.ts';

export const graphProblems = (model: GraphModel): Problem[] => overBuilds([...model.problems, ...model.samples.flatMap(sm => sm.problems)]);

function unknownParts(project: Project, graph: Graph): Problem[] {
  const out: Problem[] = [], samples = project.samples.filter(s => covered(graph.covers, s));
  const check = (sel: Selector, where: string, join?: string) => {
    if (join !== undefined && sel.position && !graph.positions[sel.position]) return;
    if (join !== undefined && (sel.seatedIn || sel.along)) {
      const { seatedIn, along: _along, ...named } = sel;
      check(named, where, join);
      if (seatedIn) check(seatedIn, where + '.seatedIn', join);
      return;
    }
    if (!samples.some(b => resolveSelector(project, graph, b, sel).length > 0)) out.push({ code: 'UNKNOWN_PART', ...(join !== undefined ? { join } : {}), message: `${where}: ${selectorText(sel)} names no part at any configuration${graph.covers ? ' the guide covers' : ''}`, alternatives: closeNames(project, sel.position ? (graph.positions[sel.position] ?? sel) : sel) });
  };
  for (const j of graph.joins) {
    baseRefs(j).forEach((ref, i) => {
      if ('part' in ref) check(ref.part, Array.isArray(j.base) ? `base[${i}]` : 'base', j.id);
    });
    (j.parts ?? []).forEach((s, i) => check(s, `parts[${i}]`, j.id));
    (j.inputs ?? []).forEach((input, i) => {
      if (input.part) check(input.part, `inputs[${i}]`, j.id);
      (input.stack ?? []).forEach((s, k) => check(s, `inputs[${i}].stack[${k}]`, j.id));
    });
  }
  for (const [name, sel] of Object.entries(graph.positions)) check(sel, `position ${name}`);
  return out;
}

function omittedInUse(model: GraphModel): Problem[] {
  const out: Problem[] = [], seen = new Set<string>();
  for (const sm of model.samples) for (const [id, owner] of sm.owner) {
    if (!model.project.omitted.has(id) || seen.has(owner.join)) continue;
    seen.add(owner.join);
    out.push({ code: 'OMITTED_PART', join: owner.join, sample: sm.sample.label, message: `${owner.join} takes ${model.project.occ.get(id)?.name ?? id} (${id}), which the dataset declares an omitted duplicate representation: the guide joins what it duplicates`, alternatives: ['take it out of the join', 'remove the omission first (remove-omission) if the guide joins this representation'] });
  }
  return out;
}

const unreasoned = (graph: Graph): Problem[] => graph.joins.flatMap(({ id, rests }) => rests && !rests.reason.trim() ? [{ code: 'GROUND_REASON_MISSING', join: id, message: `${id} rests on a face without saying why that one`, alternatives: [`give rests of ${id} its physical reason`] }] : []);

interface Found { problems: Problem[]; errors: Problem[]; warnings: Problem[]; raw: Problem[] }
export class Checked {
  readonly model: GraphModel;
  readonly #own: Problem[];
  readonly kept: Kept;
  #found: Found | null = null;
  constructor(model: GraphModel, own: Problem[], kept: Kept) {
    this.model = model;
    this.#own = own;
    this.kept = kept;
  }
  get problems(): Problem[] { return this.#read().problems; }
  get errors(): Problem[] { return this.#read().errors; }
  get warnings(): Problem[] { return this.#read().warnings; }
  get raw(): Problem[] { return this.#read().raw; }
  get invariants(): ReturnType<typeof modelInvariants> { return this.kept.invariants ??= modelInvariants(this.model); }
  #read(): Found {
    return this.#found ??= (() => {
      const { model } = this, own = this.#own, cameras = [...presentationProblems(model.graph, groundFacesOf(model)), ...unreasoned(model.graph)], problems = [...own, ...graphProblems(model), ...cameras];
      return { problems, errors: problems.filter(p => !p.warning), warnings: problems.filter(p => p.warning), raw: [...own, ...model.problems, ...model.samples.flatMap(sm => sm.problems), ...cameras].filter(p => !p.warning) };
    })();
  }
}
interface Kept { invariants?: ReturnType<typeof modelInvariants> }
const STATES_KEPT = 2;
interface KnownState { project: Project; text: string; base: MechanicsModel; own: Problem[]; kept: Kept; graph: Graph; checked: Checked }
let known: KnownState[] = [];
interface Mechanics { graph: Graph; text: string }
const mechanics = new WeakMap<Graph, Mechanics>();
const mechanicsOf = (authored: Graph): Mechanics => memoWeak(mechanics, authored, () => { const graph = physicalOf(resolveMechanics(authored).graph); return { graph, text: JSON.stringify(graph) }; });

export function checkGraph(project: Project, graph: Graph): Checked {
  const { graph: mechanical, text } = mechanicsOf(graph), sameProject = (one: KnownState): boolean => one.project.dataset === project.dataset && one.project.contentHash === project.contentHash && (one.project.directionalHash ?? '') === (project.directionalHash ?? '');
  known = known.filter(sameProject);
  let state = known.find(one => one.text === text);
  if (!state) {
    checkCounters.fresh++;
    known = known.slice(0, STATES_KEPT - 1);
    const base = sharingParts(() => buildMechanics(project, mechanical), occTable(project)), own = [...unknownParts(project, mechanical), ...omittedInUse(base.model)], kept: Kept = {};
    state = { project, text, base, own, kept, graph, checked: new Checked(finishModel(base, graph), own, kept) };
  } else if (state.graph !== graph) Object.assign(state, { graph, checked: new Checked(finishModel(state.base, graph), state.own, state.kept) });
  known = [state, ...known.filter(one => one !== state)].slice(0, STATES_KEPT);
  return state.checked;
}
export const checkCounters = { fresh: 0 };
