import { groundFacesOf } from './ground.ts';
import { overBuilds } from './findings.ts';
import type { modelInvariants } from './invariants.ts';
import { baseRefs, type Graph, physicalOf, type Problem, type Selector } from './model.ts';
import { occTable, sharingParts } from './part_set.ts';
import { covered, guideSamples, type Project } from './project.ts';
import { buildMechanics, closeNames, finishModel, type GraphModel, type MechanicsModel, resolveSelector, selectorText } from './resolve.ts';
import type { AuthoringScope } from './scope.ts';
import { resolveMechanics } from './vars.ts';
import { memoWeak } from './util.ts';
import { presentationProblems } from './views.ts';

export const graphProblems = (model: GraphModel): Problem[] => overBuilds([...model.problems, ...model.samples.flatMap(sm => sm.problems)]);

function unknownParts(project: Project, graph: Graph, samples = project.samples.filter(s => covered(graph.covers, s)), onlyJoins?: ReadonlySet<string>): Problem[] {
  const out: Problem[] = [];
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
  for (const j of graph.joins) if (!onlyJoins || onlyJoins.has(j.id)) {
    baseRefs(j).forEach((ref, i) => {
      if ('part' in ref) check(ref.part, Array.isArray(j.base) ? `base[${i}]` : 'base', j.id);
    });
    (j.parts ?? []).forEach((s, i) => check(s, `parts[${i}]`, j.id));
    (j.inputs ?? []).forEach((input, i) => {
      if (input.part) check(input.part, `inputs[${i}]`, j.id);
      (input.stack ?? []).forEach((s, k) => check(s, `inputs[${i}].stack[${k}]`, j.id));
    });
  }
  if (!onlyJoins) for (const [name, sel] of Object.entries(graph.positions)) check(sel, `position ${name}`);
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

const filterChecked = (c: Checked, keep: (p: Problem) => boolean): Checked => ({ ...c, problems: c.problems.filter(keep), errors: c.errors.filter(keep), warnings: c.warnings.filter(keep), raw: c.raw.filter(keep) });
export interface Checked {
  model: GraphModel;
  problems: Problem[];
  errors: Problem[];
  warnings: Problem[];
  raw: Problem[];
  kept: { invariants?: ReturnType<typeof modelInvariants> }
}
const STATES_KEPT = 2;
interface KnownState { dataset: string; content: string; directional: string; text: string; base: MechanicsModel; own: Problem[]; kept: Checked['kept']; graph: Graph; checked: Checked }
let known: KnownState[] = [];
const mechanicalKeys = new WeakMap<Graph, string>();
const mechanicalKey = (graph: Graph): string => memoWeak(mechanicalKeys, graph, () => JSON.stringify([physicalOf(resolveMechanics(graph).graph), graph.presentation?.chapterOrder ?? null, Object.entries(graph.presentation?.steps ?? {}).flatMap(([id, s]) => s.continues || s.labels ? [[id, s.continues, s.labels]] : [])]));
function finishChecked(base: MechanicsModel, own: Problem[], kept: Checked['kept'], graph: Graph): Checked {
  const model = finishModel(base, graph);
  const cameraProblems = [...presentationProblems(model.graph, groundFacesOf(model)), ...unreasoned(model.graph)];
  const problems = [...own, ...graphProblems(model), ...cameraProblems];
  const raw = [...own, ...model.problems, ...model.samples.flatMap(sm => sm.problems), ...cameraProblems].filter(p => !p.warning);
  return { model, problems, errors: problems.filter(p => !p.warning), warnings: problems.filter(p => p.warning), raw, kept };
}
const cloneChecked = (checked: Checked): Checked => ({ ...checked, problems: [...checked.problems], errors: [...checked.errors], warnings: [...checked.warnings], raw: [...checked.raw] });

export function cachedCheckedOf(project: Project, graph: Graph, text = mechanicalKey(graph)): Checked | null {
  const state = known.find(one => one.dataset === project.dataset && one.content === project.contentHash && one.directional === (project.directionalHash ?? '') && one.text === text);
  if (!state) return null;
  if (state.graph !== graph) Object.assign(state, { graph, checked: finishChecked(state.base, state.own, state.kept, graph) });
  known = [state, ...known.filter(one => one !== state)];
  return cloneChecked(state.checked);
}
export function checkGraph(project: Project, graph: Graph): Checked {
  const text = mechanicalKey(graph), hit = cachedCheckedOf(project, graph, text);
  if (hit) return hit;
  known = known.filter(one => one.dataset === project.dataset && one.content === project.contentHash);
  checkCounters.fresh++;
  const base = sharingParts(() => buildMechanics(project, graph), occTable(project));
  const own = [...unknownParts(project, graph), ...omittedInUse(base.model)];
  const kept: Checked['kept'] = {};
  const checked = finishChecked(base, own, kept, graph);
  known = [{ dataset: project.dataset, content: project.contentHash, directional: project.directionalHash ?? '', text, base, own, kept, graph, checked }, ...known].slice(0, STATES_KEPT);
  return cloneChecked(checked);
}
export const checkCounters = { fresh: 0 };

export function scopedCheckGraph(project: Project, graph: Graph, scope: AuthoringScope, exact = false): Checked {
  if (scope.mode === 'full') return checkGraph(project, graph);
  const keep = (p: Problem): boolean => !p.join || scope.joins.has(p.join);
  const hit = exact ? null : cachedCheckedOf(project, graph);
  if (hit) return filterChecked(hit, keep);
  if (scope.samples.length >= guideSamples(project, graph.covers).length) return filterChecked(checkGraph(project, graph), keep);
  const base = sharingParts(() => buildMechanics(project, graph, scope.samples), occTable(project));
  return filterChecked(finishChecked(base, [...unknownParts(project, graph, scope.samples, scope.joins), ...omittedInUse(base.model)], {}, graph), keep);
}
