import { sharingParts } from './part_set.ts';
import fs from 'node:fs';
import { acceptanceHistoryDigest } from './acceptance_history.ts';
import path from 'node:path';
import type { Acceptance, ForwardIdentity, Graph, Join, Problem, Ref, Selector, StepPresentation } from './model.ts';
import { labelKey, GRAPH_FORMAT, Refused, baseRefs, continues, emptyGraph, normalizeCamera, normalizeJoin, normalizeCovers, normalizeProjectAcceptance, normalizeVar, resolvedCamera, cameraOf, normalizePresentation, normalizeSelector, normalizeStepPresentation, normalizeTeaching, nextJoinId, physicalOf, presentationOf, presentationReferences, resultUses, isRest, globMatch, restJoinOf, reverseAuthoringProblems, forwardIdentities, withRestWritten } from './model.ts';
import type { Params, Project, Sample } from './project.ts';
import { BUILDER_ROOT, Unevaluated, covered, familyLabel, guideSamples, hardwareOf, loadProject, matrixFileOf, modelsAt, paramsKey, pickSamples, registryRow, rowFolder } from './project.ts';
import { EvaluationFailed, listEvaluations, runEvaluation } from './evaluate.ts';
import { fileSha, occtPython } from './solidcraft.ts';
import { buildSources } from './engine.ts';
import { declareDeflection, deflectionRev, listDeflections, removeDeflection } from './facts.ts';
import { declareOmission, listOmissions, removeOmission } from './omissions.ts';
import { smartDescriptors } from './smart.ts';
import type { GraphModel, MechanicsModel, SampleModel } from './resolve.ts';
import { buildMechanics, buildModel, closeNames, finishModel, partsText, resolveSelector, selectorText, dirText, looseInstanceProblems, forwardMemberIdentities, structure, suppliedFormOf } from './resolve.ts';
import { builderBeatMs, compileGraph, layoutCopyGrids, partNamesOf } from './compile.ts';
import type { CompileResult } from './compile.ts';
import { sizeFiles, sizePlayback } from './sizes.ts';
import { coverTileProblems, notCoverProblem, notGizmoProblem, presentationProblems, storedRuleBreakingViews, writtenCamera } from './views.ts';
import { groundFacesOf } from './ground.ts';
import { gizmoView } from '../../core/gizmo-views.ts';
import { localView, referenceProblems, referencesOf, resolveMechanics } from './vars.ts';
import { checkInvariants, modelInvariants, violationKey, asProblem, type InvariantReport, type Violation } from './invariants.ts';
import type { SizePlayback } from './sizes.ts';
import { assertAuthoredCopy, authoredCopyOffences, copyContext, effectiveCopyContext, partNamesFile, PART_NAMES_MARKER, validateCopy, validateCopyString, type CopyContext, type CopyOffence } from './copy.ts';
import { frameCopies } from './camera_check.ts';
import { GATE_RULES, gateAgainstServed, gateCompiledGuide, type GateFailure } from './gate.ts';
import { StaleRevision, commitGraph, graphAt, projectRevisionFloor, raiseRevisionMark, readGraph, readGraphState, readSequenceRevision, seedRevisionMark, storePaths, storedGraphSha, withStoreLock, writeOutput, preserveIntent } from './store.ts';
import { readReceipts } from './audit.ts';
import { appendReportReceipt, compileSummary, gateSummary, reportReceipt } from './revision_reports.ts';
import { FullOutputError, fullOutputCap, fullOutputPath, writeCappedJson } from '../check_output.ts';
import { withLock } from './locks.ts';
import { commitLock } from '../files.ts';
import { factsFileOf, partFactsDir } from '../part_facts.ts';
import { datasetDocument, localRegistryFile } from '../dataset_documents.ts';
import crypto from 'node:crypto';
import { cachedAnswers, checkJoins, closeSession, freeDirections, geometryStatus, keptProofScope, proofOf, physicalIssues, acceptedPhysicalIssue, acceptedBy, saidOf, type CheckProgress, type PhysicalIssue } from './geometry.ts';
import { CHECKER_VERSION } from '../checker_version.ts';
import { differences, instanceKey, windowKey } from './repeat.ts';
import { backgroundProofEnabled, proofIdle, proofQueue, runProof, scheduleProof } from './proof.ts';
import type { Vec3 } from './vec.ts';
import { round, roundVec, boxSize } from './vec.ts';
import { must } from '../checked.ts';
import { lookJoins, renderJoin, renderSamples, renderScope, inheritedCameraProblem, type LookProgress } from './render.ts';
import { affectedCamerasOf, affectedStagesOf, cameraEditedJoins, stageContinuityOf, stageDigest, staleCamerasOf, zoomWithoutFocusLint } from '../frames/camera_contract.ts';
import { cameraData } from './camera_data.ts';
import { hardwareLint, type LintFinding } from './hardware_lint.ts';
import { playedOverlaps } from './played_overlap.ts';
import { restLint, viewJoinFacts } from './rest_lint.ts';
import { areaFolderRel, builderFile, sourceFile } from '../project_files.ts';

type Json = Record<string, unknown>;
export interface Request extends Json { op: string; dataset?: string }
export interface Answer extends Json { ok: boolean; op: string; ms: Record<string, number> }

export const WRITE_OPS = new Set(['add', 'edit', 'delete', 'move', 'set-position', 'set-var', 'set-covers', 'set-acceptance', 'set-text', 'set-camera', 'set-teaching', 'set-label', 'set-narration', 'set-presentation', 'batch']);
export const LOOKUP_OPS = new Set(['part', 'catalog', 'uses', 'facts', 'inventory', 'motions']);
export const OPS = {
  read: ['graph', 'configuration', 'facts', 'catalog', 'brief', 'camera', 'walk', 'report', 'check', 'geometry-status', 'scene', 'invariants', 'gate', 'uses', 'part', 'inventory', 'motions'],
  write: ['add', 'edit', 'delete', 'move', 'set-position', 'set-var', 'set-covers', 'set-acceptance', 'set-text', 'set-camera', 'set-teaching', 'set-label', 'set-narration', 'set-presentation', 'batch', 'build', 'compile', 'renumber', 'seed', 'evaluate', 'declare-deflection', 'remove-deflection', 'declare-omission', 'remove-omission'],
};

const clock = (): number => performance.now();
const ms = (t0: number): number => Math.round((clock() - t0) * 10) / 10;

function problemKey(p: Problem): string { return `${p.code}|${p.join ?? ''}|${p.sample ?? ''}|${p.subject ?? p.message.replace(/ (in|at) [A-Z][\w]* \d+x\d+x\d+/g, '')}`; }
function newForwardProblems(before: readonly ForwardIdentity[], after: readonly ForwardIdentity[], problems: () => Problem[], migrating: boolean): Problem[] {
  const standing = new Set(before.map(f => f.identity));
  const fresh = after.filter(f => !standing.has(f.identity));
  if (!fresh.length) return [];
  const all = problems(), at = (join: string, subject?: string): string => `${join}|${subject ?? ''}`;
  const byProblem = new Map<string, string[]>();
  for (const f of fresh) byProblem.set(at(f.join, f.subject), [...(byProblem.get(at(f.join, f.subject)) ?? []), f.what]);
  return [...byProblem].map(([key, whats]) => {
    const problem = all.find(p => at(p.join ?? '', p.subject) === key) ?? { code: 'REVERSE_AUTHORING_REQUIRED', join: key.split('|')[0] as string, message: `${key.split('|')[0]} adds to the guide from loose parts` };
    if (!migrating) return problem;
    const named = [...new Set(whats)];
    return { ...problem, message: `${problem.message}. New with this write: ${named.slice(0, 5).join('; ')}${named.length > 5 ? ` and ${named.length - 5} more` : ''}. A write to a graph still being migrated may keep or remove the forward problems that stood, never add one` };
  });
}

function migrationOf(graph: Graph, model: GraphModel, supplied: (j: Join) => string[], always: boolean): { migration?: { complete: boolean; todo: Problem[] } } {
  const todo = [...reverseAuthoringProblems(graph, supplied), ...looseInstanceProblems(model)];
  return todo.length || always ? { migration: { complete: !todo.length, todo } } : {};
}
export function graphProblems(model: GraphModel): Problem[] {
  const seen = new Set<string>();
  const out: Problem[] = [];
  const push = (p: Problem) => {
    const k = `${p.code}|${p.join ?? ''}|${p.message.replace(/\(occ_[0-9a-f]+\)/g, '').replace(/ (in|at) [A-Z][\w]* \d+x\d+x\d+/g, '')}`;
    if (seen.has(k)) {
      const prior = out.find(q => `${q.code}|${q.join ?? ''}|${q.message.replace(/\(occ_[0-9a-f]+\)/g, '').replace(/ (in|at) [A-Z][\w]* \d+x\d+x\d+/g, '')}` === k);
      if (prior && p.sample && prior.sample && !prior.sample.split(', ').includes(p.sample)) prior.sample += ', ' + p.sample;
      return;
    }
    seen.add(k);
    out.push({ ...p });
  };
  model.problems.forEach(push);
  for (const b of model.samples) b.problems.forEach(push);
  return out;
}

function samplesOf(project: Project, wanted: unknown): Sample[] {
  try {
    return pickSamples(project, wanted);
  } catch (error) {
    if (error instanceof Unevaluated) {
      const evaluate = project.evaluator ? [`evaluate it first: {"op": "evaluate", "config": ${JSON.stringify(error.params)}} (minutes, once)`] : [];
      throw new Refused([{ code: 'UNEVALUATED', message: error.message, alternatives: [...evaluate, ...error.nearest.map(label => `config: "${label}"`)] }]);
    }
    throw new Refused([{ code: 'UNKNOWN_CONFIG', message: error instanceof Error ? error.message : String(error), alternatives: project.samples.slice(0, 8).map(s => `config: "${s.label}"`) }]);
  }
}

function unknownParts(project: Project, graph: Graph): Problem[] {
  const out: Problem[] = [];
  const samples = project.samples.filter(s => covered(graph.covers, s));
  const check = (sel: Selector, join: string, where: string) => {
    if (sel.position && !graph.positions[sel.position]) return;
    if (sel.seatedIn) {
      const named: Selector = { ...sel };
      delete named.seatedIn;
      check(named, join, where);
      check(sel.seatedIn, join, where + '.seatedIn');
      return;
    }
    if (sel.along) {
      const named: Selector = { ...sel };
      delete named.along;
      check(named, join, where);
      return;
    }
    const found = samples.some(b => resolveSelector(project, graph, b, sel).length > 0);
    if (!found) out.push({ code: 'UNKNOWN_PART', join, message: `${where}: ${selectorText(sel)} names no part at any configuration${graph.covers ? ' the guide covers' : ''}`, alternatives: closeNames(project, sel.position ? (graph.positions[sel.position] ?? sel) : sel) });
  };
  for (const j of graph.joins) {
    baseRefs(j).forEach((ref, i) => { if ('part' in ref) check(ref.part, j.id, Array.isArray(j.base) ? `base[${i}]` : 'base'); });
    (j.parts ?? []).forEach((s, i) => check(s, j.id, `parts[${i}]`));
    (j.inputs ?? []).forEach((input, i) => {
      if (input.part) check(input.part, j.id, `inputs[${i}]`);
      (input.stack ?? []).forEach((s, k) => check(s, j.id, `inputs[${i}].stack[${k}]`));
    });
  }
  for (const [name, sel] of Object.entries(graph.positions)) {
    const found = samples.some(b => resolveSelector(project, graph, b, sel).length > 0);
    if (!found) out.push({ code: 'UNKNOWN_PART', message: `position ${name}: ${selectorText(sel)} names no part at any configuration${graph.covers ? ' the guide covers' : ''}`, alternatives: closeNames(project, sel) });
  }
  return out;
}

export interface Checked { model: GraphModel; problems: Problem[]; errors: Problem[]; warnings: Problem[]; raw: Problem[]
kept: { invariants?: ReturnType<typeof modelInvariants> } }
let lastChecked: {
  dataset: string; content: string; directional: string; text: string;
  base: MechanicsModel; own: Problem[]; kept: Checked['kept'];
  graph: Graph; checked: Checked;
} | null = null;
function mechanicalKey(graph: Graph): string {
  const continued = Object.entries(graph.presentation?.steps ?? {}).flatMap(([id, s]) => s.continues ? [[id, s.continues]] : []);
  return JSON.stringify([physicalOf(resolveMechanics(graph).graph), graph.presentation?.chapterOrder ?? null, continued]);
}
function finishChecked(base: MechanicsModel, own: Problem[], kept: Checked['kept'], graph: Graph): Checked {
  const model = finishModel(base, graph);
  const cameraProblems = presentationProblems(model.graph, groundFacesOf(model));
  const problems = [...own, ...graphProblems(model), ...cameraProblems];
  const raw = [...own, ...model.problems, ...model.samples.flatMap(sm => sm.problems), ...cameraProblems].filter(p => !p.warning);
  return { model, problems, errors: problems.filter(p => !p.warning), warnings: problems.filter(p => p.warning), raw, kept };
}
function cloneChecked(checked: Checked): Checked {
  return { ...checked, problems: [...checked.problems], errors: [...checked.errors], warnings: [...checked.warnings], raw: [...checked.raw] };
}
export function checkGraph(project: Project, graph: Graph): Checked {
  const text = mechanicalKey(graph);
  if (lastChecked && lastChecked.dataset === project.dataset && lastChecked.content === project.contentHash && lastChecked.directional === (project.directionalHash ?? '') && lastChecked.text === text) {
    if (lastChecked.graph === graph) return cloneChecked(lastChecked.checked);
    const checked = finishChecked(lastChecked.base, lastChecked.own, lastChecked.kept, graph);
    lastChecked.graph = graph;
    lastChecked.checked = checked;
    return cloneChecked(checked);
  }
  lastChecked = null;
  checkCounters.fresh++;
  const base = sharingParts(() => buildMechanics(project, graph));
  const own = [...unknownParts(project, graph), ...omittedInUse(base.model)];
  const kept: Checked['kept'] = {};
  const checked = finishChecked(base, own, kept, graph);
  lastChecked = { dataset: project.dataset, content: project.contentHash, directional: project.directionalHash ?? '', text, base, own, kept, graph, checked };
  return cloneChecked(checked);
}
export const checkCounters = { fresh: 0 };

function omittedInUse(model: GraphModel): Problem[] {
  const out: Problem[] = [];
  const seen = new Set<string>();
  for (const sm of model.samples) for (const [id, owner] of sm.owner) {
    if (!model.project.omitted.has(id) || seen.has(owner.join)) continue;
    seen.add(owner.join);
    out.push({ code: 'OMITTED_PART', join: owner.join, sample: sm.sample.label, message: `${owner.join} takes ${model.project.occ.get(id)?.name ?? id} (${id}), which the dataset declares an omitted duplicate representation: the guide joins what it duplicates`, alternatives: ['take it out of the join', 'remove the omission first (remove-omission) if the guide joins this representation'] });
  }
  return out;
}

function resolveResultName(graph: Graph, name: string, model: GraphModel | null): string | Problem {
  if (graph.joins.some(j => j.id === name) || restJoinOf(graph)?.id === name) return name;
  const named = graph.joins.filter(j => j.name === name || (model && model.samples.some(b => b.nodes.get(j.id)?.label === name)));
  if (!named.length) return { code: 'UNKNOWN_RESULT', message: `no join or branch is called ${name}`, alternatives: [...new Set(graph.joins.map(j => j.name).filter((n): n is string => !!n))].slice(0, 8) };
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  let tip = named[named.length - 1]?.id ?? name;
  const seen = new Set<string>();
  const uses = structure(graph).uses;
  for (;;) {
    const next = (uses.get(tip) ?? []).find(u => u.role === 'base' && continues(byId.get(u.join) as Join) === tip);
    if (!next || seen.has(next.join)) break;
    seen.add(tip);
    tip = next.join;
  }
  return tip;
}

function canonicalJoin(graph: Graph, raw: unknown, model: GraphModel | null, id?: string): Join {
  const problems: Problem[] = [];
  const join = normalizeJoin(raw, problems);
  if (!join || problems.length) throw new Refused(problems);
  join.id = id ?? (join.id || nextJoinId(graph));
  const fix = (value: string): string => {
    const found = resolveResultName(graph, value, model);
    if (typeof found !== 'string') throw new Refused([{ ...found, join: join.id }]);
    return found;
  };
  const fixRef = (ref: Ref): Ref => 'result' in ref ? { ...ref, result: fix(ref.result) } : ref;
  if (join.base) join.base = fixRef(join.base);
  for (const input of join.inputs ?? []) if (input.result !== undefined) input.result = fix(input.result);
  return join;
}

function stepPresentation(graph: Graph, id: string, change: (step: StepPresentation) => void, model: GraphModel | null): Graph {
  const step: StepPresentation = structuredClone(presentationOf(graph, id));
  change(step);
  const fixRef = (ref: Ref): Ref => {
    if (!('result' in ref)) return ref;
    const found = resolveResultName(graph, ref.result, model);
    if (typeof found !== 'string') throw new Refused([{ ...found, join: id }]);
    return { ...ref, result: found };
  };
  if (step.camera?.focus) step.camera.focus = step.camera.focus.map(fixRef);
  if (step.camera?.cover?.focus) step.camera.cover.focus = step.camera.cover.focus.map(fixRef);
  for (const head of Object.values(step.camera?.heads ?? {})) if (head.focus) head.focus = head.focus.map(fixRef);
  for (const key of Object.keys(step) as (keyof StepPresentation)[]) if (step[key] === undefined) delete step[key];
  const steps = { ...(graph.presentation.steps ?? {}) };
  if (Object.keys(step).length) steps[id] = step; else delete steps[id];
  return { ...graph, presentation: { ...graph.presentation, steps } };
}

export function unknownJoin(graph: Graph, id: string, op: string): Problem {
  const shape = /^(?:_\d+)?(?:_copies)?(?:_b\d+)?$/;
  const join = graph.joins.map(j => j.id).filter(j => id.startsWith(`js_${j}`) && shape.test(id.slice(j.length + 3))).sort((a, b) => b.length - a.length)[0];
  if (join === undefined) return { code: 'UNKNOWN_JOIN', message: `no join ${id}`, alternatives: graph.joins.slice(-8).map(j => j.id) };
  const reach = op === 'set-camera'
    ? `a later head is addressed inside its camera, camera.heads {"<n>": {view?, zoom?, focus?, reason}}, n its number in heads from 1 ("class<k>:<n>" for identity class k alone). A camera link names the source join it follows, never ${join} itself (camera.orientationLink {join: "<source join>", transform: "identity" | "mirror-yz"}), and each head follows the source head of the same order`
    : op === 'camera' || op === 'camera-data' || op === 'frame' || op === 'render'
      ? `it answers for every displayed step of ${join}${op === 'camera' || op === 'camera-data' ? ', each by its key, and set-camera ' + join + ' with camera.heads sets a later head\'s camera' : ''}`
      : `a later head's title is in its heads (set-text ${join} heads) and its camera in camera.heads (set-camera ${join})`;
  return { code: 'UNKNOWN_JOIN', join, message: `no join ${id}: ${id} is a displayed step of join ${join}, and ${op} takes the join id ${join}: ${reach}`, alternatives: [join] };
}

function applyOp(graph: Graph, op: Request, model: GraphModel | null, copy?: CopyOffence[]): { graph: Graph; touched: string[]; presentation?: string[]; promotion?: Json } {
  if (model && copy) { if (op.op !== 'batch') copy.push(...authoredCopyOffences(op, model.project, graph, model)); }
  else if (model) assertAuthoredCopy(op, model.project, graph, model);
  const next: Graph = JSON.parse(JSON.stringify(graph)) as Graph;
  const find = (id: unknown): number => {
    const index = next.joins.findIndex(j => j.id === id);
    if (index < 0) throw new Refused([unknownJoin(next, String(id), String(op.op))]);
    return index;
  };
  switch (op.op) {
    case 'add': {
      const join = canonicalJoin(next, op['join'], model);
      if (next.joins.some(j => j.id === join.id)) throw new Refused([{ code: 'DUPLICATE_ID', message: `a join ${join.id} already exists`, alternatives: [nextJoinId(next)] }]);
      next.joins.push(join);
      return { graph: next, touched: [join.id] };
    }
    case 'edit': {
      const index = find(op['id']);
      const current = next.joins[index] as Join;
      const set = op['set'];
      if (!set || typeof set !== 'object') throw new Refused([{ code: 'BAD_SHAPE', message: 'edit needs set: {field: value} (null removes a field)' }]);
      const merged: Json = { ...current };
      for (const [k, v] of Object.entries(set as Json)) {
        if (k === 'id') throw new Refused([{ code: 'BAD_SHAPE', message: 'a join id never changes' }]);
        if (v === null) delete merged[k];
        else merged[k] = v;
      }
      next.joins[index] = canonicalJoin(next, merged, model, current.id);
      preserveIntent(graph, next, op['replaceIntent'] === true);
      return { graph: next, touched: [current.id] };
    }
    case 'delete': {
      const index = find(op['id']);
      const id = (next.joins[index] as Join).id;
      const users = [...next.joins.filter(j => resultUses(j).some(u => u.result === id) || (typeof j.walk === 'object' && j.walk.after === id)).map(u => u.id),
        ...presentationReferences(next).filter(r => r.join === id && r.from !== `presentation.steps.${id}`).map(r => r.from)];
      if (users.length) throw new Refused([{ code: 'RESULT_IN_USE', join: id, message: `the result of ${id} is used by ${users.join(', ')}`, alternatives: [`delete or edit ${users.join(', ')} first`] }]);
      next.joins.splice(index, 1);
      if (next.presentation.steps?.[id]) { const steps = { ...next.presentation.steps }; delete steps[id]; next.presentation = { ...next.presentation, steps }; }
      preserveIntent(graph, next, op['replaceIntent'] === true);
      return { graph: next, touched: [id] };
    }
    case 'move': {
      const index = find(op['id']);
      const join = next.joins[index] as Join;
      const after = String(op['after'] ?? '');
      if (restJoinOf(next)?.id !== after) find(after);
      const oldBase = continues(join);
      if (after === join.id) throw new Refused([{ code: 'CYCLE', join: join.id, message: 'a join cannot follow itself' }]);
      const relink = (j: Join, to: string): void => { if (j.base && 'result' in j.base) j.base = { ...j.base, result: to }; };
      if (!oldBase && join.verb === 'inspect' && !join.base) {
        const newSuccessor = next.joins.find(j => j !== join && continues(j) === after);
        const placed: Json = { ...join, base: { result: after } };
        delete placed['walk'];
        next.joins[index] = canonicalJoin(next, placed, model, join.id);
        if (newSuccessor) relink(newSuccessor, join.id);
        return { graph: next, touched: [join.id, ...(newSuccessor ? [newSuccessor.id] : [])] };
      }
      if (!oldBase) {
        const branch = join.verb === 'join' || join.verb === 'tool' || join.verb === 'prepare';
        throw new Refused([{ code: 'NOT_IN_CHAIN', join: join.id, message: branch ? `${join.id} starts a branch from its base part, so it has no place in a chain to move` : `${join.id} is a ${join.verb}: it has no base, so it is in no unit's chain`,
          alternatives: branch ? [`to continue the unit ${after} leaves, edit its base to {result: "${after}"} (its base part then arrives as an input) and the base of the join that continued ${after} to {result: "${join.id}"}`] : [] }]);
      }
      const successor = next.joins.find(j => continues(j) === join.id);
      if (successor) relink(successor, oldBase);
      const newSuccessor = next.joins.find(j => j !== join && continues(j) === after);
      relink(join, after);
      if (newSuccessor) relink(newSuccessor, join.id);
      return { graph: next, touched: [join.id, ...(successor ? [successor.id] : []), ...(newSuccessor ? [newSuccessor.id] : [])] };
    }
    case 'set-text': {
      const id = must(next.joins[find(op['id'])], 'join').id;
      const graph2 = stepPresentation(next, id, step => {
        if (op['title'] !== undefined) { if (op['title'] === null) delete step.title; else step.title = String(op['title']); }
        if (op['copies'] !== undefined) { if (op['copies'] === null) delete step.copies; else step.copies = String(op['copies']); }
        if (op['body'] !== undefined) { if (op['body'] === null) delete step.body; else step.body = String(op['body']); }
        for (const key of ['heads', 'classes'] as const) if (op[key] !== undefined) {
          const list = op[key];
          if (list === null) { delete step[key]; continue; }
          if (!Array.isArray(list) || !list.length || list.some(t => typeof t !== 'string' || !t.trim())) throw new Refused([{ code: 'BAD_SHAPE', join: id, message: `set-text ${key} is a list of step titles, one for each step in order, or null` }]);
          step[key] = (list as string[]).map(t => t.trim());
        }
      }, model);
      return { graph: graph2, touched: [], presentation: [id] };
    }
    case 'set-camera': {
      const id = must(next.joins[find(op['id'])], 'join').id;
      const problems: Problem[] = [];
      const normalized = op['camera'] === null ? null : normalizeCamera(op['camera'], id, problems);
      const camera = normalized && !problems.length ? writtenCamera(normalized, id, problems) : normalized;
      if (problems.length) throw new Refused(problems);
      const ownsView = camera && (camera.view !== undefined || camera.zoom !== undefined || camera.orientationLink
        || Object.values(camera.heads ?? {}).some(head => head.view !== undefined || head.zoom !== undefined));
      const inherited = ownsView ? inheritedCameraProblem(next, id) : null;
      if (inherited) throw new Refused([inherited]);
      const graph2 = stepPresentation(next, id, step => { if (camera === null) delete step.camera; else step.camera = camera; }, model);
      preserveIntent(graph, graph2, op['replaceIntent'] === true);
      return { graph: graph2, touched: [], presentation: [id] };
    }
    case 'set-teaching': {
      const id = must(next.joins[find(op['id'])], 'join').id;
      const problems: Problem[] = [];
      const graph2 = stepPresentation(next, id, step => { if (op['teaching'] === null) delete step.teaching; else { const t = normalizeTeaching(op['teaching'], id, problems); if (t) step.teaching = t; } }, model);
      if (problems.length) throw new Refused(problems);
      return { graph: graph2, touched: [], presentation: [id] };
    }
    case 'set-label': {
      const id = must(next.joins[find(op['id'])], 'join').id;
      const input = labelKey(op['input']), text = op['label'];
      if (input === null || (text !== null && (typeof text !== 'string' || (!text.trim() && !(input === 'motion' && text === '')) || text.length > 60))) throw new Refused([{ code: 'BAD_SHAPE', join: id, message: 'set-label needs input: an input index, motion, batch:n or concurrent:n, and label: the callout\'s words for it (1 to 60 characters), or an empty motion label for native part names/counts, or null' }]);
      const graph2 = stepPresentation(next, id, step => { const labels = { ...(step.labels ?? {}) }; if (text === null) delete labels[String(input)]; else labels[String(input)] = (text).trim(); if (Object.keys(labels).length) step.labels = labels; else delete step.labels; }, model);
      return { graph: graph2, touched: [], presentation: [id] };
    }
    case 'set-narration': {
      const id = must(next.joins[find(op['id'])], 'join').id;
      const problems: Problem[] = [];
      const graph2 = stepPresentation(next, id, step => {
        for (const key of ['phase', 'continues'] as const) if (op[key] !== undefined) {
          if (op[key] === null) { delete step[key]; continue; }
          const checked = normalizeStepPresentation({ [key]: op[key] }, id, problems);
          if (key === 'phase' && checked.phase) step.phase = checked.phase;
          if (key === 'continues' && checked.continues) step.continues = checked.continues;
        }
      }, model);
      if (problems.length) throw new Refused(problems);
      return { graph: graph2, touched: [], presentation: [id] };
    }
    case 'set-presentation': {
      const value = op['presentation'];
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['title', 'home', 'chapters', 'chapterOrder', 'steps'].includes(k))) throw new Refused([{ code: 'BAD_SHAPE', message: 'set-presentation needs presentation: {title?, home?, chapters?, chapterOrder?: [chapter names], steps?: {join: {spacing?, layout?}}} (null removes one). A step\'s own presentation has its own operation: set-text for its titles, set-camera for its camera, set-teaching for its batches' }]);
      const problems: Problem[] = [];
      const { steps, ...guide } = value as Json;
      let graph2: Graph = next;
      const stepped: string[] = [];
      if (steps !== undefined) {
        if (!steps || typeof steps !== 'object' || Array.isArray(steps) || Object.values(steps).some(s => !s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s as Json).some(k => k !== 'spacing' && k !== 'layout'))) throw new Refused([{ code: 'BAD_SHAPE', message: 'presentation.steps is {join id: {spacing?, layout?}}: the gap between the copies its copies step lays out, in mm or {var: name}, null to remove' }]);
        for (const [id, step] of Object.entries(steps as Json)) {
          find(id);
          for (const field of ['spacing', 'layout'] as const) if (Object.hasOwn(step as Json, field)) {
            const value = (step as Json)[field];
            const checked = value === null ? {} : normalizeStepPresentation({ [field]: value }, id, problems);
            graph2 = stepPresentation(graph2, id, s => { if (value === null) delete s[field]; else if (field === 'spacing' && checked.spacing !== undefined) s.spacing = checked.spacing; else if (field === 'layout' && checked.layout) s.layout = checked.layout; }, model);
          }
          stepped.push(id);
        }
      }
      const merged: Json = { ...graph2.presentation };
      for (const [k, v] of Object.entries(guide)) { if (v === null) delete merged[k]; else if (k !== 'chapters') merged[k] = v; }
      const written = guide['chapters'];
      if (written !== undefined && written !== null) {
        if (!written || typeof written !== 'object' || Array.isArray(written)) throw new Refused([{ code: 'BAD_SHAPE', message: 'presentation.chapters is {chapter name: {camera?, cover?} or null}: the chapters it names change, the rest stay, and null removes one (chapters: null removes them all)' }]);
        const chapters: Json = { ...((graph2.presentation.chapters ?? {}) as Json) };
        for (const [name, pref] of Object.entries(written as Json)) {
          if (pref === null) { delete chapters[name]; continue; }
          if (!pref || typeof pref !== 'object' || Array.isArray(pref)) { chapters[name] = pref; continue; }
          const entry: Json = { ...((chapters[name] ?? {}) as Json) };
          for (const [field, v] of Object.entries(pref as Json)) { if (v === null) delete entry[field]; else entry[field] = v; }
          chapters[name] = entry;
        }
        merged['chapters'] = chapters;
      }
      const presentation = normalizePresentation(merged, problems);
      if (written && typeof written === 'object' && !problems.length) for (const [chapter, pref] of Object.entries(presentation.chapters ?? {})) if (pref.camera && ((written as Json)[chapter] as Json | null | undefined)?.['camera']) pref.camera = writtenCamera(pref.camera, undefined, problems, `chapters.${chapter}.camera`);
      if (problems.length) throw new Refused(problems);
      graph2 = { ...graph2, presentation };
      preserveIntent(graph, graph2, op['replaceIntent'] === true);
      return { graph: graph2, touched: [], presentation: [...['title', 'home', 'chapters', 'chapterOrder'].filter(k => k in guide), ...stepped] };
    }
    case 'set-position': {
      const name = String(op['name'] ?? '');
      if (!/^[\w .()-]{1,60}$/.test(name)) throw new Refused([{ code: 'BAD_SHAPE', message: 'a position name is 1 to 60 letters, digits, spaces or ._()-' }]);
      if (op['selector'] === null) {
        const users = next.joins.filter(j => JSON.stringify(j).includes(`"position":"${name}"`));
        if (users.length) throw new Refused([{ code: 'POSITION_IN_USE', message: `position ${name} is used by ${users.map(u => u.id).join(', ')}` }]);
        delete next.positions[name];
        return { graph: next, touched: [] };
      }
      const problems: Problem[] = [];
      const sel = normalizeSelector(op['selector'], `position ${name}`, problems);
      if (!sel || problems.length) throw new Refused(problems);
      if (sel.position) throw new Refused([{ code: 'BAD_SHAPE', message: 'a position is defined by name, in or occ, not by another position' }]);
      next.positions[name] = sel;
      return { graph: next, touched: next.joins.filter(j => JSON.stringify(j).includes(`"position":"${name}"`)).map(j => j.id) };
    }
    case 'set-covers': {
      if (op['covers'] === null) { delete next.covers; return { graph: next, touched: [] }; }
      const problems: Problem[] = [];
      const covers = normalizeCovers(op['covers'], problems);
      if (!covers) throw new Refused(problems);
      if (model) {
        const axes = model.project.space.axes, stored = model.project.samples.filter(s => s.stored);
        for (const entry of covers) {
          for (const [id, value] of Object.entries(entry)) {
            const axis = axes.find(a => a.id === id);
            if (!axis) problems.push({ code: 'BAD_SHAPE', message: `covers: ${id} is not a family of ${next.dataset} (families: ${axes.map(a => a.id).join(', ')})` });
            else if (!axis.values.includes(value)) problems.push({ code: 'BAD_SHAPE', message: `covers: ${id} is one of ${axis.values.join(', ')}, not ${value}` });
          }
          if (!problems.length && !stored.some(s => covered([entry], s))) problems.push({ code: 'UNKNOWN_CONFIG', message: `covers: no stored configuration of ${next.dataset} has ${JSON.stringify(entry)}` });
        }
      }
      if (problems.length) throw new Refused(problems);
      next.covers = covers;
      return { graph: next, touched: [] };
    }
    case 'set-acceptance': {
      const name = typeof op['name'] === 'string' ? op['name'].trim() : '', held = next.acceptances ?? [];
      const problems: Problem[] = [];
      const wide = op['acceptance'] === null ? null : normalizeProjectAcceptance(name, op['acceptance'], problems);
      if (problems.length) throw new Refused(problems);
      if (!wide && !held.some(a => a.name === name)) throw new Refused([{ code: 'BAD_SHAPE', message: `set-acceptance: no project-wide acceptance ${name || 'of that name'} to remove (the graph has: ${held.map(a => a.name).join(', ') || 'none'})` }]);
      const acceptances = !wide ? held.filter(a => a.name !== name) : held.some(a => a.name === name) ? held.map(a => a.name === name ? wide : a) : [...held, wide];
      const graph2: Graph = { ...next, acceptances };
      if (!acceptances.length) delete graph2.acceptances;
      preserveIntent(graph, graph2, op['replaceIntent'] === true);
      return { graph: graph2, touched: [] };
    }
    case 'set-var': {
      const name = String(op['name'] ?? '');
      const users = (g: Graph) => referencesOf(g).filter(r => r.name === name);
      const reach = (g: Graph) => ({ touched: [...new Set(users(g).filter(r => r.scope === 'join').map(r => r.join))], presentation: [...new Set(users(g).filter(r => r.scope === 'presentation').map(r => r.join))] });
      if (op['value'] === null) {
        if (users(next).length) throw new Refused([{ code: 'VAR_IN_USE', message: `${name} is used by ${users(next).map(u => `${u.join} ${u.path}`).join(', ')}`, alternatives: ['point those fields at a literal or another value first'] }]);
        if (!next.vars?.[name]) throw new Refused([{ code: 'UNKNOWN_VAR', message: `no shared value ${name}` }]);
        const vars = { ...next.vars };
        delete vars[name];
        const graph2: Graph = { ...next, vars };
        if (!Object.keys(vars).length) delete graph2.vars;
        preserveIntent(graph, graph2, op['replaceIntent'] === true);
        return { graph: graph2, touched: [] };
      }
      const problems: Problem[] = [];
      const value = normalizeVar({ type: op['type'], value: op['value'], why: op['why'], ...(op['from'] !== undefined ? { from: op['from'] } : {}) }, name, problems);
      if (!value || problems.length) throw new Refused(problems);
      if (value.from !== undefined) find(value.from);
      const existing = next.vars?.[name];
      if (existing && existing.type !== value.type && users(next).length) throw new Refused([{ code: 'VAR_IN_USE', message: `${name} is a ${existing.type} its users read: a value of another type is another name` }]);
      let promotion: Json | undefined;
      let rebind: 'view' | 'zoom' | undefined;
      if ((value.type === 'view' || value.type === 'zoom') && value.from !== undefined) {
        const exemplar = next.joins.find(j => j.id === value.from), own = exemplar ? resolvedCamera(cameraOf(next, exemplar)) : undefined;
        const given = String(value.value);
        const local = value.type === 'view' && model ? localView(buildModel(model.project, next), value.from, given) : null;
        if (value.type === 'view' && local) value.value = local.value;
        const exact = value.type === 'zoom' ? own?.zoom === value.value
          : !!local?.exact && typeof own?.view === 'string' && JSON.stringify(gizmoView(own.view)) === JSON.stringify(gizmoView(given));
        if (exact) rebind = value.type;
        promotion = exact ? { exemplar: value.from, rebound: `camera.${value.type}` }
          : { exemplar: value.from, rebound: false, why: (value.type === 'view' ? own?.view : own?.zoom) === undefined ? `${value.from} authors no camera.${value.type}: it carries on the one before it, and a reference would pin it (its later heads can change), so pin it with set-camera first, then promote` : value.type === 'view' && !local ? `no gizmo view names it in the frame of ${value.from}'s receiving part, so it is kept as given and read in each receiver's frame` : `it does not resolve back to ${value.from}'s own camera.${value.type}` };
      }
      let graph2: Graph = { ...next, vars: { ...next.vars, [name]: value } };
      if (rebind && value.from !== undefined) { const field = rebind; graph2 = stepPresentation(graph2, value.from, step => { step.camera = { ...step.camera, [field]: { var: name } }; }, model); }
      preserveIntent(graph, graph2, op['replaceIntent'] === true);
      return { graph: graph2, ...reach(graph2), ...(promotion ? { promotion } : {}) };
    }
    case 'batch': {
      const ops = op['ops'];
      if (!Array.isArray(ops) || !ops.length) throw new Refused([{ code: 'BAD_SHAPE', message: 'batch needs ops: [write requests]' }]);
      let cur = next;
      const touched: string[] = [], presented: string[] = [], promotions: Json[] = [];
      ops.forEach((sub, i) => {
        if (!sub || typeof sub !== 'object' || !WRITE_OPS.has(String((sub as Json)['op'])) || (sub as Json)['op'] === 'batch') {
          throw new Refused([{ code: 'BAD_SHAPE', message: `batch op ${i} is not a write (${[...WRITE_OPS].filter(o => o !== 'batch').join(', ')})` }]);
        }
        try {
          const offences: CopyOffence[] = [];
          const r = applyOp(cur, sub as Request, model, copy && offences);
          copy?.push(...offences.map(p => ({ ...p, message: `batch op ${i}: ${p.message}` })));
          cur = r.graph;
          touched.push(...r.touched);
          presented.push(...(r.presentation ?? []));
          if (r.promotion) promotions.push({ op: i, ...r.promotion });
        } catch (error) {
          if (error instanceof Refused) throw new Refused(error.problems.map(p => ({ ...p, message: `batch op ${i}: ${p.message}` })));
          throw error;
        }
      });
      return { graph: cur, touched, presentation: presented, ...(promotions.length ? { promotion: promotions.length === 1 ? promotions[0] as Json : { batch: promotions } } : {}) };
    }
    default:
      throw new Refused([{ code: 'UNKNOWN_OP', message: `unknown op ${op.op}`, alternatives: [...OPS.read, ...OPS.write] }]);
  }
}

function compactJoin(j: Join): Json {
  return JSON.parse(JSON.stringify(j)) as Json;
}

const takenByJoin = (b: SampleModel, id: string): boolean => { const owner = b.owner.get(id); return !!owner && !isRest(b.nodes.get(owner.join)?.join); };

function sampleSummary(model: GraphModel, b: SampleModel): Json {
  const steps = model.walk.filter(id => b.nodes.get(id)?.exists).length;
  const inventory=b.sample.occIds;
  const owned = [...inventory].filter(id => takenByJoin(b, id)).length;
  const omitted = [...inventory].filter(id => model.project.omitted.has(id) && !takenByJoin(b, id)).length;
  return { sample: b.sample.label, family: familyLabel(b.sample.family), parts: inventory.size, covered: owned + omitted, missing: inventory.size - owned - omitted, omitted, joinsPresent: steps };
}

function familySummaries(model: GraphModel, extra: (b: SampleModel) => Json = () => ({})): Json[] {
  const families = [...new Set(model.samples.map(b => b.sample.family))];
  return families.map(family => ({ family: familyLabel(family), samples: model.samples.filter(b => b.sample.family === family).map(b => ({ ...sampleSummary(model, b), ...extra(b) })) }));
}

function missingParts(project: Project, b: SampleModel, limit = 40): Json[] {
  const counts = new Map<string, { n: number; example: string }>();
  for (const id of b.sample.occIds) {
    if (takenByJoin(b, id) || project.omitted.has(id)) continue;
    const occ = project.occ.get(id);
    if (!occ) continue;
    const scope = occ.path.slice(1, -1).map(s => s.replace(/:\d+$/, '')).join(' > ');
    const k = `${occ.name} in ${scope}`;
    const prior = counts.get(k);
    counts.set(k, { n: (prior?.n ?? 0) + 1, example: prior?.example ?? id });
  }
  return [...counts].sort((a, b2) => b2[1].n - a[1].n).slice(0, limit).map(([k, v]) => ({ parts: k, count: v.n, example: v.example }));
}

function describeArrival(project: Project, a: { kind: string; occ: string[]; dir: Vec3 | null; distance: number; legs: Vec3[]; screw: boolean; order: number; unit: string | null; input: number }): Json {
  return {
    input: a.input, kind: a.kind, parts: partsText(project, a.occ), count: a.occ.length, occ: [...a.occ],
    ...(a.dir ? { dir: dirText(a.dir) } : {}), distance: round(a.distance, 1), order: a.order,
    ...(a.unit ? { unit: a.unit } : {}), ...(a.screw ? { screw: true } : {}),
  };
}

function membersOf(project: Project, inst: { startParts: string[]; baseParts: string[]; arrivals: { occ: string[] }[]; partsAfter: string[] }): Json {
  const inherited = [...new Set([...inst.startParts, ...inst.baseParts])];
  const added = [...new Set(inst.arrivals.flatMap(a => a.occ))];
  const byName = new Map<string, string[]>();
  for (const p of inst.partsAfter) { const n = project.occ.get(p)?.name ?? p; byName.set(n, [...(byName.get(n) ?? []), p]); }
  return {
    count: inst.partsAfter.length, occ: [...inst.partsAfter], inherited, added,
    byName: [...byName].map(([name, occ]) => ({ name, count: occ.length, occ })),
  };
}

async function brief(project: Project, graph: Graph, req: Request, t: Record<string, number>): Promise<Json> {
  let id = String(req['join'] ?? '');
  let target = id && restJoinOf(graph)?.id === id ? withRestWritten(graph) : graph;
  if (req['join'] && typeof req['join'] === 'object') {
    const t0 = clock();
    const base = buildModel(project, graph);
    const proposed = canonicalJoin(graph, req['join'], base, 'proposed');
    target = { ...graph, joins: [...graph.joins, proposed] };
    id = 'proposed';
    t['normalize'] = ms(t0);
  } else if (!target.joins.some(j => j.id === id)) throw new Refused([unknownJoin(graph, id, 'brief')]);
  const t1 = clock();
  const checked = checkGraph(project, target);
  t['model'] = ms(t1);
  const samples = samplesOf(project, req['config']);
  const out: Json[] = [];
  for (const b of modelsAt(checked.model.samples, samples)) {
    const node = b.nodes.get(id);
    if (!node?.exists) { out.push({ sample: b.sample.label, exists: false }); continue; }
    const instances: Json[] = [];
    const involved = new Set<string>();
    for (const inst of node.instances) {
      const present = b.present.get(`${id}|${inst.id}`) ?? new Set<string>();
      inst.startParts.forEach(p => involved.add(p));
      inst.arrivals.forEach(a => a.occ.forEach(p => involved.add(p)));
      instances.push({
        id: inst.id, frame: b.frames.get(inst.id)?.kind ?? 'seat',
        ...(b.frames.get(inst.id)?.kind === 'bench' ? { benchOffset: roundVec(b.frames.get(inst.id)?.offset ?? [0, 0, 0], 1) } : {}),
        base: partsText(project, [...inst.startParts, ...inst.baseParts]).slice(0, 400),
        present: { count: present.size, parts: partsText(project, present).slice(0, 600) },
        arrivals: inst.arrivals.map(a => describeArrival(project, a)),
        members: membersOf(project, inst),
      });
    }
    const facts: Json[] = [];
    const byName = new Map<string, string[]>();
    for (const p of involved) {
      const occ = project.occ.get(p);
      if (occ) byName.set(occ.name, [...(byName.get(occ.name) ?? []), p]);
    }
    for (const [name, ids] of byName) {
      const occ = project.occ.get(ids[0] ?? ''), at = b.sample.seat(ids[0] ?? '');
      if (!occ || !at) continue;
      facts.push({
        name, count: ids.length, size: roundVec(boxSize(at.box), 1),
        ...(at.fastener ? { fastener: { axis: dirText(at.fastener.axis), head: at.fastener.head ? dirText(at.fastener.head) : null, ...(at.fastener.inferredHead ? { inferredHead: dirText(at.fastener.inferredHead), headFrom: at.fastener.headFrom } : {}) } } : {}),
        ...(occ.deflection ? { deflects: occ.deflection } : {}),
        seats: ids.slice(0, 8).map(i => roundVec(b.sample.seat(i)?.center ?? [0, 0, 0], 1)),
      });
    }
    const connections: Json[] = [];
    const seenC = new Set<string>();
    for (const p of involved) for (const c of project.connectionsOf.get(p) ?? []) {
      if (seenC.has(c.id)) continue;
      seenC.add(c.id);
      if (connections.length >= 24) continue;
      connections.push({ id: c.id, status: c.status, pattern: c.pattern, members: c.members.map(m => ({ name: project.occ.get(m.occId)?.name, role: m.role, occ: m.occId, joinedIn: b.owner.get(m.occId)?.join ?? null })) });
    }
    const entry: Json = { sample: b.sample.label, family: familyLabel(b.sample.family), exists: true, label: node.label, chapter: node.chapter, instances, facts, connections, connectionCount: seenC.size, suggest: suggestions(project, b, id) };
    entry['copies'] = {
      classes: b.copies.classes.get(id) ?? [],
      instances: node.instances.flatMap(inst => { const w = b.copies.instances.get(instanceKey(id, inst.id)); return w ? [{ instance: inst.id, of: w.of, parts: w.mapping.size }] : []; }),
      attachments: node.instances.flatMap(inst => [...new Set(inst.arrivals.map(a => a.order))].flatMap(order => { const w = b.copies.windows.get(windowKey(id, inst.id, order)); return w ? [{ instance: inst.id, window: order, of: w.of, parts: w.mapping.size }] : []; })),
    };
    if (req['geometry'] === true) {
      const t2 = clock();
      const free = await freeDirections(project, b, id, { timeoutMs: Number(req['timeoutMs'] ?? 300000), bench: req['bench'] === true });
      entry['freeDirections'] = free;
      t[`freeDirections:${b.sample.label}`] = ms(t2);
    }
    out.push(entry);
  }
  const problems = checked.problems.filter(p => p.join === id);
  const refs = referencesOf(target), vars = refs.filter(r => r.join === id).map(r => ({ field: r.path, var: r.name, users: refs.filter(x => x.name === r.name).length }));
  return { join: compactJoin(target.joins.find(j => j.id === id) as Join), samples: out, problems, ...(vars.length ? { vars } : {}), ...(id !== 'proposed' ? { proof: proofSummary(project, checked, id) } : {}) };
}

function joinsNamed(graph: Graph, model: GraphModel, req: Request, op: string): string[] {
  if (typeof req['chapter'] === 'string') {
    const ids = model.walk.filter(id => model.chapterOf.get(id) === req['chapter']);
    if (!ids.length) throw new Refused([{ code: 'UNKNOWN_CHAPTER', message: `no join is in chapter ${req['chapter']}`, alternatives: [...new Set(model.chapterOf.values())].filter(c => c).map(String) }]);
    return ids;
  }
  const ids = Array.isArray(req['ids']) ? (req['ids'] as unknown[]).map(String) : req['id'] !== undefined ? [String(req['id'])] : [];
  if (!ids.length) throw new Refused([{ code: 'UNKNOWN_JOIN', message: `${op} names ids: [join ids], or chapter` }]);
  const unknown = ids.filter(id => !graph.joins.some(j => j.id === id));
  if (unknown.length) throw new Refused(unknown.map(id => unknownJoin(graph, id, op)));
  return ids;
}

const kindOf = (name: string): string => name.replace(/:\d+$/, '').replace(/\s*\(\d+\)$/, '').replace(/(?<!\d)\d{3}(?=mm|_|$)/g, '*');

export function inventoryOf(project: Project, samples: readonly Sample[], filter?: string): Json[] {
  const hardware = hardwareOf(project);
  type Kind = { each: Map<string, { count: number; hardware: boolean }>; perConfiguration: Record<string, number>; named: Map<string, string[]> };
  const kinds = new Map<string, Kind>();
  for (const sample of samples) {
    const groups = new Map<string, string[]>();
    for (const id of sample.occIds) {
      const occ = project.occ.get(id);
      if (occ && occ.path.length > 1) groups.set(occ.path.slice(0, -1).join(' > '), [...(groups.get(occ.path.slice(0, -1).join(' > ')) ?? []), id]);
    }
    for (const [parent, ids] of groups) {
      const leaf = (parent.split(' > ').pop() ?? '').replace(/:\d+$/, '');
      if (filter && !globMatch(filter, leaf)) continue;
      const kind: Kind = kinds.get(kindOf(leaf)) ?? { each: new Map(), perConfiguration: {}, named: new Map() };
      kinds.set(kindOf(leaf), kind);
      kind.perConfiguration[sample.label] = (kind.perConfiguration[sample.label] ?? 0) + 1;
      const named = kind.named.get(leaf) ?? [];
      if (!named.includes(sample.label)) kind.named.set(leaf, [...named, sample.label]);
      const counts = new Map<string, number>();
      for (const id of ids) counts.set(kindOf(project.occ.get(id)?.name ?? id), (counts.get(kindOf(project.occ.get(id)?.name ?? id)) ?? 0) + 1);
      for (const [name, count] of counts) {
        const member = kind.each.get(name) ?? { count: 0, hardware: false };
        member.count = Math.max(member.count, count);
        member.hardware ||= ids.some(id => hardware.has(id) && kindOf(project.occ.get(id)?.name ?? '') === name);
        kind.each.set(name, member);
      }
    }
  }
  return [...kinds].sort(([a], [b]) => a.localeCompare(b)).map(([kind, k]) => ({
    kind, each: [...k.each].map(([name, m]) => ({ name, count: m.count, ...(m.hardware ? { hardware: true } : {}) })),
    perConfiguration: k.perConfiguration, named: Object.fromEntries(k.named),
  }));
}

function countedRows(rows: readonly Json[]): Json[] {
  const counted = new Map<string, Json>();
  for (const row of rows) { const key = JSON.stringify(row), seen = counted.get(key); if (seen) seen['count'] = Number(seen['count']) + 1; else counted.set(key, { ...row, count: 1 }); }
  return [...counted.values()];
}

export function motionsOf(model: GraphModel, ids: readonly string[], samples: readonly SampleModel[]): Json[] {
  return samples.map(sm => ({ sample: sm.sample.label, joins: ids.map(id => {
    const node = sm.nodes.get(id);
    if (!node?.exists) return { join: id, exists: false };
    const classes = sm.copies.classes.get(id) ?? [], [first] = node.instances;
    return {
      join: id, instances: node.instances.length, classes: classes.length,
      inputs: countedRows((first?.arrivals ?? []).map(a => ({ input: a.input, kind: a.kind, parts: partsText(model.project, a.occ), ...(a.dir ? { dir: dirText(a.dir) } : {}), distance: round(a.distance, 2), legs: a.legs.length }))),
      differs: classes.slice(1).flatMap(cls => {
        const other = node.instances.find(i => i.id === cls[0]);
        return first && other ? [{ instance: other.id, differs: differences(model, sm, id, first.partsAfter, other.partsAfter, first.origin[0] ?? '', other.origin[0] ?? '').differs }] : [];
      }),
    };
  }) }));
}

function suggestions(project: Project, b: SampleModel, id: string): string[] {
  const out: string[] = [];
  const node = b.nodes.get(id);
  if (!node) return out;
  for (const inst of node.instances.slice(0, 1)) for (const a of inst.arrivals) {
    for (const p of a.occ.slice(0, 1)) {
      const occ = project.occ.get(p), at = b.sample.seat(p);
      if (at?.fastener?.head && a.kind !== 'screw' && a.kind !== 'unit') out.push(`inputs[${a.input}] ${occ?.name} is a fastener: how {kind: "screw"} arrives along ${dirText(at.fastener.head)}`);
      const cs = (project.connectionsOf.get(p) ?? []).filter(c => c.members.some(m => m.occId === p && m.role === 'fastener'));
      for (const c of cs.slice(0, 1)) {
        const clamped = c.members.filter(m => m.role !== 'fastener').map(m => project.occ.get(m.occId)?.name).filter(Boolean);
        out.push(`inputs[${a.input}] ${occ?.name} ${c.status} connection: clamps or threads into ${clamped.join(', ')}. Those must be present first (or arrive as a stack)`);
      }
    }
  }
  return [...new Set(out)].slice(0, 12);
}

export function walkChapters(model: Pick<GraphModel, 'walk' | 'chapterOf' | 'chainStart'>): { chapter: string | null; branch?: string; unnamed?: true; last?: true; joins: number }[] {
  const rows = new Map<string, { chapter: string | null; branch?: string; unnamed?: true; last?: true; joins: number }>();
  for (const id of model.walk) {
    const chapter = model.chapterOf.get(id) ?? null, branch = model.chainStart.get(id) ?? id, key = chapter ?? `\u0000${branch}`;
    const row = rows.get(key) ?? (chapter === null ? { chapter, branch, unnamed: true as const, joins: 0 } : { chapter, joins: 0 });
    row.joins++;
    rows.set(key, row);
  }
  const out = [...rows.values()], last = [...out].reverse().find(r => r.chapter !== null);
  if (last) last.last = true;
  return out;
}

function proofSummary(project: Project, checked: Checked, only?: string): Json {
  const q = proofQueue(project.dataset);
  const families = keptProofScope(checked.kept, () => proofOf(project, checked.model, q.unchecked)).map(f => {
    const joins = f.joins.filter(j => !only || j.join === only).map(j => j.status === 'pending' && q.pending.includes(j.join) ? { ...j, why: q.running ? 'being proven' : 'queued to be proven' } : j);
    const count = (status: string): number => joins.filter(j => j.status === status).length;
    return { family: f.family, checkedAt: f.checkedAt, proven: count('proven'), collision: count('collision'), unchecked: count('unchecked'), pending: count('pending'), joins: only ? joins : joins.filter(j => j.status !== 'proven') };
  });
  return { background: backgroundProofEnabled(), running: q.running, ...(q.last ? { last: q.last } : {}), families };
}

async function proveLatest(dataset: string): Promise<{ rev: number; unchecked: Map<string, string> }> {
  const project = await loadProject(dataset);
  const graph = readGraph(dataset);
  const checked = checkGraph(project, graph);
  const r = await checkJoins(project, checked.model, checked.model.walk, [...project.checkSamples.keys()], { timeoutMs: 3600000, arrivalTimeoutMs: 600000 });
  const unchecked = new Map<string, string>();
  for (const x of (r['results'] as { family: string; join: string; status: string; arrivals: { reason?: string }[]; notRun?: boolean }[])) {
    if (x.status === 'unchecked') unchecked.set(`${x.family}|${x.join}`, x.notRun ? 'not run within the budget' : (x.arrivals.find(a => a.reason)?.reason ?? 'unchecked').slice(0, 200));
  }
  return { rev: graph.rev, unchecked };
}

export function proofInputIdentity(project: Project): string {
  const row = registryRow(project.dataset, project.root), base = rowFolder(row, project.root);
  const paths = storePaths(project.dataset, project.root);
  const files = new Set<string>([
    builderFile(project.root, 'registry'), localRegistryFile(builderFile(project.root, 'registry')), sourceFile(project.root, String(row.manifest)),
    matrixFileOf(row, project.root),
    factsFileOf(project.root, project.dataset), project.deflectionFile,
    path.join(base, 'derived/bbox_index.json'), path.join(partFactsDir(project.root, project.dataset), 'configuration.json'),
    path.join(base, 'fusion_identity.json'),
    path.join(base, 'cad_sources.json'),
    path.join(paths.dir, 'deflections.json'), path.join(paths.dir, 'omissions.json'),
    paths.history,
    ...listEvaluations(project.root, project.dataset).map(e => e.measure),
  ]);
  const engine = process.env['STUDIO_GEOMETRY_ENGINE'];
  if (engine && engine !== 'opencascade' && engine !== 'solidcraft') files.add(engine.includes('#') ? engine.slice(0, engine.lastIndexOf('#')) : engine);
  const missing: string[] = [];
  for (const sample of project.checkSamples.values()) {
    try { const source = buildSources(project, sample); for (const file of [...source.files, ...(source.inputs ?? [])]) files.add(file); }
    catch (error) { missing.push(error instanceof Error ? error.message : String(error)); }
  }
  const digests = [...files].sort().map(file => {
    if (file === paths.history) return [file, acceptanceHistoryDigest(file)];
    try { return [file, fileSha(file)]; } catch { return [file, 'missing']; }
  });
  return crypto.createHash('sha256').update(JSON.stringify([CHECKER_VERSION, digests, missing])).digest('hex');
}

export function fillAcceptances(before: Graph, after: Graph, model: GraphModel, current: PhysicalIssue[] | (() => PhysicalIssue[])): Problem[] {
  let read: PhysicalIssue[] | undefined;
  const findings = (): PhysicalIssue[] => read ??= typeof current === 'function' ? current() : current;
  const key = (a: Acceptance): string => JSON.stringify(a);
  const occ = (id: string): { occ: string; name: string; path: string } => { const o = model.project.occ.get(id.replace(/^occ\|/, '')); return { occ: id.replace(/^occ\|/, ''), name: o?.name ?? id, path: (o?.path ?? []).join(' > ') }; };
  const problems: Problem[] = [];
  for (const join of after.joins) {
    const was = new Set((before.joins.find(j => j.id === join.id)?.intent?.acceptances ?? []).map(key));
    join.intent?.acceptances?.forEach((a, i, list) => {
      if (was.has(key(a))) return;
      const issue = findings().find(f => f.identity === a.identity && f.code === a.code && f.join === join.id);
      if (!issue) { problems.push({ code: 'ACCEPTANCE_UNMATCHED', join: join.id, message: `${join.id} accepts ${a.code} ${a.identity.slice(0, 12)}, which is not a current finding of it: an acceptance names the exact finding it accepts` }); return; }
      const op = model.samples.find(sm => sm.sample.label === issue.sample)?.operations.get(join.id)?.find(o => o.key === issue.operation);
      const turn = op?.phases.find(ph => ph.label === issue.phase)?.kind === 'turn';
      const readable: Record<string, unknown> = { mover: occ(issue.parts[0] ?? ''), other: occ(issue.parts[1] ?? ''), phase: issue.phase ?? '', at: { value: issue.at ?? 0, unit: turn ? 'deg' : 'mm' }, extent: null, extentNote: 'the sweep does not measure contact extent: at is where along the phase contact begins' };
      const written = a as unknown as Record<string, unknown>;
      const differs = Object.keys(readable).filter(k => written[k] !== undefined && JSON.stringify(written[k]) !== JSON.stringify(readable[k]));
      if (differs.length) { problems.push({ code: 'ACCEPTANCE_UNMATCHED', join: join.id, message: `${join.id}'s acceptance of ${a.identity.slice(0, 12)} says ${differs.join(', ')} other than its finding: leave them out, the write fills them from the finding` }); return; }
      list[i] = { ...a, ...readable };
    });
  }
  return problems;
}

function freshReferenceProblems(before: Graph, after: Graph): Problem[] {
  const standing = new Set(referenceProblems(before).map(p => p.message));
  return referenceProblems(after).filter(p => !standing.has(p.message));
}

export function resolveGraph(project: Project, graph: Graph): { checked: Checked } | { unresolved: Problem } {
  try {
    return { checked: checkGraph(project, graph) };
  } catch (error) {
    if (error instanceof Refused) throw error;
    return { unresolved: { code: 'GRAPH_UNRESOLVED', message: `the graph cannot be resolved: ${error instanceof Error ? error.message : String(error)}`, alternatives: ['change or undo the joins this write touched, then read graph again'] } };
  }
}

type FindingKind = 'forward' | 'graph' | 'reference' | 'invariant' | 'unresolved' | 'copy' | 'acceptance' | 'title' | 'camera' | 'compile' | 'lint';
export interface Finding extends Problem { kind: FindingKind; steps: string[]; measured: string; expected: string; verify: string }
function findingOf(problem: Problem, kind: FindingKind, model: GraphModel | null): Finding {
  const offence = problem as Partial<CopyOffence>, field = offence.where?.path ?? '';
  const named = /^joins\["([^"]+)"\]/.exec(field)?.[1] ?? offence.where?.step ?? '';
  const join = model?.graph.joins.some(j => j.id === named) ? named : model?.steps.find(st => st.key === named)?.join;
  const p = !problem.join && kind === 'copy' && join ? { ...problem, join } : problem;
  const steps = p.join ? [...new Set((model?.steps ?? []).filter(st => st.join === p.join).map(st => st.key))] : [];
  const invariant = /^INVARIANT_(\d)_/.exec(p.code)?.[1];
  const on = `${p.join ? ` on ${p.join}` : ''}${p.sample ? ` at ${p.sample}` : ''}`;
  const [measured, expected, verify] =
    kind === 'forward' ? ['built from loose parts', 'comes off the rest of the machine', 'report: migration.todo no longer names it, and compile reads the graph']
    : kind === 'reference' ? [p.code === 'VAR_TYPE' ? 'a shared value of another type' : 'a shared value graph.vars does not define', 'a shared value of the field\'s type', 'graph: the reference resolves']
    : kind === 'invariant' ? ['violated', `invariant ${invariant ?? '?'} holds`, `invariants: no ${p.code.replace(/^INVARIANT_\d_/, '')} violation${p.join ? ` on ${p.join}` : ''}`]
    : kind === 'unresolved' ? ['no model', 'the graph resolves', 'graph: the read answers without an error']
    : kind === 'copy' ? [`${offence.rule ?? p.code}: ${JSON.stringify(offence.value ?? '')}`, offence.suggestion ?? 'copy the copy guard admits', `gate: copy lists no ${offence.rule ?? p.code} at ${field || 'this field'}`]
    : kind === 'acceptance' ? [/other than its finding/.test(p.message) ? 'readable fields other than its finding' : 'names no current finding of the join', 'the exact current finding it accepts', `check ${p.join ?? 'the join'}: its findings include the accepted identity, then write again`]
    : kind === 'title' ? ['no authored title', 'an authored step title', `compile: findings no longer lists TITLE_MISSING${on}`]
    : kind === 'camera' ? ['containment needs another zoom', 'the protected camera keeps its zoom', `compile: findings no longer lists ${p.code}${on}`]
    : kind === 'compile' ? [p.code, 'no compile error', `compile: findings no longer lists ${p.code}${on}`]
    : kind === 'lint' ? [(p as LintFinding).measured, (p as LintFinding).expected, (p as LintFinding).verify]
    : [p.code, 'no graph error', `graph: problems no longer lists ${p.code}${on}`];
  return { ...p, kind, steps, measured, expected, verify };
}

export type Progress = CheckProgress | CompileProgress | LookProgress;
export type CompileProgress = { phase: 'compile'; step: string; ms: number };

export async function handle(req: Request, hooks: { onProgress?: (p: Progress) => void } = {}): Promise<Answer> {
  const onProgress = hooks.onProgress;
  const t0 = clock();
  const timings: Record<string, number> = {};
  const op = String(req.op ?? '');
  const answer = (body: Json): Answer => ({ ok: true, op, ...body, ms: { ...timings, total: ms(t0) } });
  try {
    if (op === 'publish' || op === 'adopt' || op === 'write-sequence' || op === 'install-preview') {
      throw new Refused([{ code: 'RENAMED_OP', message: 'Use build (joins_build) to compile and write the Builder sequence', alternatives: ['build'] }]);
    }
    if (op === 'ops') return answer({ ops: OPS });
    const dataset = String(req.dataset ?? '');
    if (op === 'seed') {
      const file = req['file'];
      if (typeof file !== 'string' || !fs.existsSync(file)) throw new Refused([{ code: 'BAD_SHAPE', message: 'seed names file: the served sequence file whose revision the project has had' }]);
      if (!/^[A-Za-z0-9_-]+$/.test(dataset)) throw new Refused([{ code: 'BAD_SHAPE', message: `dataset ${dataset} is not a dataset id` }]);
      return answer({ dataset, file: path.resolve(file), ...seedRevisionMark(dataset, file, 'seed') });
    }
    const tp = clock();
    const project = await loadProject(dataset);
    timings['project'] = ms(tp);
    const tg = clock();
    const store = readGraphState(dataset), graph = store.graph, pinnedGraphSha = store.sha256;
    timings['read'] = ms(tg);
    if (WRITE_OPS.has(op)) {
      const expected = req['expectedRev'];
      if (typeof expected !== 'number') throw new Refused([{ code: 'STALE_REVISION', message: `every write names expectedRev, the revision it was made against (now ${graph.rev})` }]);
      if (expected !== graph.rev) throw new StaleRevision(graph.rev, expected);
      const reason = typeof req['reason'] === 'string' ? req['reason'].trim() : '';
      if (!reason) throw new Refused([{ code: 'WRITE_REASON_REQUIRED', message: 'Every graph write records reason: the physical purpose or presentation intent of this change' }]);
      const tb = clock();
      let before = ((read: ReturnType<typeof resolveGraph>) => 'checked' in read ? read.checked : null)(resolveGraph(project, graph));
      const resolvedBefore = !!before;
      timings['checkBefore'] = ms(tb);
      const inputIdentity = proofInputIdentity(project);
      const copy: CopyOffence[] = [];
      const applied = applyOp(graph, req, before?.model ?? null, copy), touched = applied.touched;
      const stood = new Set(storedRuleBreakingViews(graph).values());
      const added = [...storedRuleBreakingViews(applied.graph)].filter(([, view]) => !stood.has(view));
      if (added.length) throw new Refused(added.map(([at, view]) => (at.endsWith('.cover.view') ? notCoverProblem : notGizmoProblem)(at, JSON.parse(view), undefined, true)));
      if (keptGuide?.project.dataset === dataset) keptGuide = null;
      const supplied = (j: Join): string[] => suppliedFormOf(project, applied.graph, j);
      const tr = clock();
      const standingForward = forwardIdentities(graph), standingMembers = before ? forwardMemberIdentities(before.model) : [];
      const migrating = standingForward.length > 0 || standingMembers.length > 0;
      const found: { problem: Problem; kind: FindingKind }[] = [];
      const add = (kind: FindingKind, problems: readonly Problem[]): void => { for (const problem of problems) found.push({ problem, kind }); };
      const forwardJoins = newForwardProblems(standingForward, forwardIdentities(applied.graph), () => reverseAuthoringProblems(applied.graph, supplied), migrating);
      add('forward', forwardJoins);
      timings['reverse'] = ms(tr);
      const references = freshReferenceProblems(graph, applied.graph);
      add('reference', references);
      const enforced = (r: InvariantReport) => r.violations.filter(x => x.invariant !== 3 && x.invariant !== 4);
      const invariantsAt = (c: Checked, g: Graph): InvariantReport => checkInvariants(c.model, g, {}, c.kept.invariants ??= modelInvariants(c.model));
      const standing = new Set((before?.raw ?? []).map(problemKey));
      const standingViolations = new Set(before ? enforced(invariantsAt(before, graph)).map(violationKey) : []);
      const partsBefore = (before?.model.samples ?? []).flatMap(sm => touched.flatMap(id => (sm.nodes.get(id)?.instances ?? []).flatMap(instance => instance.partsAfter)));
      const stagesBefore = before ? stageDigest(before.model) : null;
      before = null;
      const afterRead = resolveGraph(project, applied.graph), checked = 'checked' in afterRead ? afterRead.checked : null;
      const keys = { problems: references.map(problemKey), invariants: [] as string[] };
      if (!checked) add('unresolved', [(afterRead as { unresolved: Problem }).unresolved]);
      else {
        const tl = clock();
        add('forward', newForwardProblems(standingMembers, forwardMemberIdentities(checked.model), () => [...reverseAuthoringProblems(applied.graph, supplied), ...looseInstanceProblems(checked.model)], migrating).filter(p => !forwardJoins.some(f => f.join === p.join)));
        timings['reverse'] += ms(tl);
        const fresh = checked.raw.filter(p => !standing.has(problemKey(p)));
        add('graph', fresh);
      }
      const freshViolationsOf = (r: InvariantReport) => enforced(r).filter(x => !standingViolations.has(violationKey(x)));
      const violations = (fresh: Violation[]): void => { add('invariant', fresh.map(asProblem)); keys.invariants.push(...fresh.map(violationKey)); };
      if (checked) violations(freshViolationsOf(invariantsAt(checked, applied.graph)).filter(x => x.invariant !== 5));
      if (checked) copy.push(...authoredCopyOffences({}, project, graph, checked.model, [...touched, ...(applied.presentation ?? [])]));
      add('copy', copy);
      const physical: Json = { status: 'unchecked', measured: [] };
      const unmatched: Problem[] = [];
      if (checked) {
        unmatched.push(...fillAcceptances(graph, applied.graph, checked.model, () => {
          const current = physicalIssues(proofOf(project, checked.model, proofQueue(dataset).unchecked));
          physical['accepted'] = current.flatMap(issue => {
            const by = acceptedPhysicalIssue(checked.model, issue);
            return by ? [{ ...issue, ...(by.acceptanceEvidence ? { acceptanceEvidence: by.acceptanceEvidence } : {}), accepted: saidOf(by.acceptance) }] : [];
          });
          return current;
        }));
        add('acceptance', unmatched);
        violations(freshViolationsOf(invariantsAt(checked, applied.graph)).filter(x => x.invariant === 5));
      }
      keys.problems.push(...unmatched.map(problemKey));
      const latest = await loadProject(dataset);
      if (latest.contentHash !== project.contentHash) throw new Refused([{ code: 'PROOF_INPUTS_CHANGED', message: 'Physical inputs changed during the write, nothing was written' }]);
      const record: Json = { op, reason, replaceIntent: req['replaceIntent'] === true || (op === 'batch' && Array.isArray(req['ops']) && req['ops'].some((s: Json) => s['replaceIntent'] === true)), touched: [] as string[], presentationTouched: applied.presentation ?? [], anchors: {} };
      if (keys.problems.length || keys.invariants.length) record['draft'] = { findings: [], invariants: keys.invariants, ...(keys.problems.length ? { problems: keys.problems } : {}) };
      const committed = commitGraph(dataset, expected, current => {
        if (JSON.stringify(current) !== JSON.stringify(graph) || proofInputIdentity(project) !== inputIdentity) throw new Refused([{ code: 'PROOF_INPUTS_CHANGED', message: 'The graph or physical inputs changed during the write, nothing was written' }]);
        record['touched'] = touched;
        const parts = new Set<string>(partsBefore);
        for (const sm of checked?.model.samples ?? []) for (const id of touched) for (const instance of sm.nodes.get(id)?.instances ?? []) for (const p of instance.partsAfter) parts.add(p);
        record['anchors'] = { joins: touched, parts: [...parts].sort(), positions: Object.keys({ ...graph.positions, ...applied.graph.positions }).filter(k => JSON.stringify(graph.positions[k]) !== JSON.stringify(applied.graph.positions[k])), presentation: applied.presentation ?? [] };
        record['physical'] = physical;
        record['physicalInputs'] = inputIdentity;
        return applied.graph;
      }, record);
      if (checked) scheduleProof(dataset, touched, () => proveLatest(dataset));
      const tm = clock();
      const migration = checked ? migrationOf(applied.graph, checked.model, supplied, false) : {};
      timings['migration'] = ms(tm);
      const findingModel = checked?.model ?? (resolvedBefore ? checkGraph(project, graph).model : null);
      const findings = found.map(f => findingOf(f.problem, f.kind, findingModel));
      const tlint = clock();
      const camEdited = cameraEditedJoins(graph, applied.graph, applied.presentation ?? []);
      const affectedCameras = affectedCamerasOf(applied.graph, checked?.model ?? null, camEdited, graph);
      const staleCameras = staleCamerasOf(graph, applied.graph, checked?.model ?? null, touched, camEdited);
      const stagesAfter = checked ? stageDigest(checked.model) : null;
      const affectedStages = stagesBefore && stagesAfter ? affectedStagesOf(stagesBefore, stagesAfter, touched) : [];
      const stageContinuity = stagesAfter ? stageContinuityOf(stagesAfter, stagesBefore) : [];
      const lint = checked ? lintFindings([...hardwareLint(checked.model, touched, applied.graph), ...zoomWithoutFocusLint(applied.graph, camEdited, checked.model)], checked.model) : [];
      timings['lint'] = ms(tlint);
      return answer({
        rev: committed.rev, touched, ...(applied.promotion ? { promotion: applied.promotion } : {}), ...(affectedCameras.length ? { affectedCameras } : {}), ...(staleCameras.length ? { staleCameras } : {}), ...(affectedStages.length ? { affectedStages } : {}), ...(stageContinuity.length ? { stageContinuity } : {}), warnings: checked?.warnings ?? [], standing: checked?.errors ?? [], ...migration, physical,
        findings, ...(lint.length ? { lint } : {}),
        ...(checked ? { summary: familySummaries(checked.model), stale: await geometryStatus(project, checked.model, touched) } : {}),
        proof: physical['status'],
      });
    }
    const firstCovered = graph.covers && req['config'] === undefined ? guideSamples(project, graph.covers)[0]?.key : undefined;
    if ((await import('./reads.ts')).READ_OPS.has(op)) return answer(await (await import('./reads.ts')).geometryRead(project, () => checkGraph(project, graph).model, firstCovered ? { ...req, config: firstCovered } : req, timings));
    switch (op) {
      case 'invariants': {
        const checked = checkGraph(project, graph);
        const report = invariantsOf(checked.model, graph);
        const limit = req['full'] === true ? Infinity : Math.max(0, Number(req['limit'] ?? 200));
        const { ok: holds, ...rest } = report;
        return answer({ ...rest, holds, graphFormat: GRAPH_FORMAT, violations: report.violations.slice(0, limit), violationCount: report.violations.length });
      }
      case 'graph': {
        const checked = checkGraph(project, graph);
        const names = [...new Set([...project.occ.values()].map(o => o.name))].sort();
        const acceptances = (graph.acceptances ?? []).map(a => ({ ...a, covers: names.filter(n => a.components.some(c => globMatch(c, n))) }));
        return answer({ rev: graph.rev, format: GRAPH_FORMAT, graph, ...(store.missingStore ? { missingStore: true } : {}), ...(store.warning ? { warning: store.warning, existingArtifacts: store.artifacts } : {}), ...(acceptances.length ? { acceptances } : {}), walk: checked.model.walk, chapters: walkChapters(checked.model), problems: checked.problems, summary: familySummaries(checked.model), proof: proofSummary(project, checked) });
      }
      case 'scene': {
        const { parametricScene, paramsFromCode } = await import('./scene.ts');
        const raw = req['config'];
        const params = typeof raw === 'string' && !raw.includes('=') ? await paramsFromCode(project, raw) : samplesOf(project, raw)[0]?.params;
        if (!params) throw new Refused([{ code: 'UNKNOWN_CONFIG', message: 'scene needs one configuration' }]);
        try {
          const scene = await parametricScene(project, params);
          return answer(req['meshes'] === false ? { ...scene, meshes: Object.fromEntries(Object.entries(scene.meshes).map(([k, m]) => [k, { vertices: m.vertices, triangles: m.triangles }])) } : scene);
        } catch (error) {
          if (error instanceof Unevaluated) throw new Refused([{ code: 'UNEVALUATED', message: error.message, alternatives: project.evaluator ? [`evaluate it first: {"op": "evaluate", "config": ${JSON.stringify(error.params)}} (minutes, once)`] : [] }]);
          throw error;
        }
      }
      case 'configuration': {
        return answer({
          space: project.space,
          samples: project.samples.map(b => ({
            label: b.label, config: b.key, family: familyLabel(b.family), params: b.params, stored: b.stored, evaluation: b.evaluation, parts: b.occIds.size,
            ...(b.stored ? { builderCode: b.code } : { reference: b.geometry?.reference, unmapped: b.geometry?.unmapped.length ?? 0, matchResidualMm: b.geometry?.residualMm, modelDeviations: b.geometry?.deviations ?? [] }),
          })),
          checkedAt: Object.fromEntries([...project.checkSamples].map(([family, sample]) => [familyLabel(family), sample.label])),
          ...(graph.covers ? { covers: graph.covers, covered: [...project.checkSamples].filter(([, sample]) => covered(graph.covers, sample)).map(([, sample]) => sample.label) } : {}),
          evaluator: project.evaluator ? { kind: project.evaluator.kind, evaluations: listEvaluations(project.root, dataset).map(e => e.params) } : null,
        });
      }
      case 'catalog': {
        const b = samplesOf(project, req['config'] ?? firstCovered ?? project.samples[0]?.key)[0] as Sample;
        const sel: Selector = {};
        if (typeof req['name'] === 'string') sel.name = req['name'];
        if (req['in'] !== undefined) sel.in = Array.isArray(req['in']) ? req['in'] as string[] : [String(req['in'])];
        if (typeof req['parent'] === 'string') sel.parent = req['parent'];
        if (!sel.name) sel.name = '*';
        const ids = resolveSelector(project, graph, b, sel);
        const checked = checkGraph(project, graph);
        const [bm] = modelsAt(checked.model.samples, [b]);
        const rows = new Map<string, { n: number; joined: number; example: string; size: Vec3 }>();
        for (const id of ids) {
          const occ = project.occ.get(id), at = b.seat(id);
          if (!occ || !at) continue;
          const scope = occ.path.slice(1, -1).map(s => s.replace(/:\d+$/, '')).join(' > ');
          const k = `${occ.name}  @ ${scope}`;
          const r = rows.get(k) ?? { n: 0, joined: 0, example: id, size: roundVec(boxSize(at.box), 1) };
          r.n++;
          if (bm?.owner.has(id)) r.joined++;
          rows.set(k, r);
        }
        return answer({ sample: b.label, matches: ids.length, narrationSources:[...new Set([...project.occ.values()].flatMap(o=>o.narration?[o.narration.descriptor]:[]))], rows: [...rows].map(([k, r]) => ({ part: k, count: r.n, joined: r.joined, example: r.example, size: r.size })) });
      }
      case 'inventory': {
        const samples = req['config'] !== undefined ? samplesOf(project, req['config']) : project.samples.filter(s => s.stored && covered(graph.covers, s));
        return answer({ kinds: inventoryOf(project, samples, typeof req['filter'] === 'string' ? req['filter'] : undefined) });
      }
      case 'motions': {
        const model = checkGraph(project, graph).model, ids = joinsNamed(graph, model, req, op);
        return answer({ rev: graph.rev, samples: motionsOf(model, ids, req['config'] !== undefined ? modelsAt(model.samples, samplesOf(project, req['config'])) : model.samples.slice(0, 1)) });
      }
      case 'camera':
      case 'camera-data':
      case 'look':
      case 'render':
      case 'frame': {
        const mode = op === 'camera' ? String(req['mode'] ?? 'data')
          : op === 'camera-data' || op === 'frame' ? 'data'
          : op === 'render' ? 'motion'
          : req['appearance'] === true || req['tint'] === false ? 'appearance' : 'shots';
        if (mode !== 'data' && mode !== 'shots' && mode !== 'appearance' && mode !== 'motion') {
          throw new Refused([{ code: 'BAD_SHAPE', message: `unknown camera mode ${mode}: use data, shots, appearance, or motion`, alternatives: ['mode: "data"', 'mode: "shots"', 'mode: "appearance"', 'mode: "motion"'] }]);
        }
        if (mode === 'motion' || op === 'frame') {
          if (req['chapter'] !== undefined && req['id'] === undefined && req['ids'] === undefined) {
            throw new Refused([{ code: 'BAD_SHAPE', message: `${op === 'camera' ? 'camera mode "motion"' : op} takes one join id, not chapter: use camera mode "shots" or "data" for a chapter`, alternatives: ['{"op": "camera", "mode": "shots", "dataset": "<dataset>", "chapter": "<chapter>"}', '{"op": "camera", "mode": "data", "dataset": "<dataset>", "chapter": "<chapter>"}'] }]);
          }
          const ids = Array.isArray(req['ids']) ? (req['ids'] as unknown[]).map(String) : [String(req['id'] ?? '')];
          if (!ids.length) throw new Refused([{ code: 'UNKNOWN_JOIN', message: 'no join named' }]);
          if (ids.length > 1) throw new Refused([{ code: 'BAD_SHAPE', message: `${op} takes one join id, got ${ids.length} (${ids.slice(0, 6).join(', ')}): use camera mode "shots" or "data" for multiple joins`, alternatives: ['{"op": "camera", "mode": "shots", "dataset": "<dataset>", "ids": [...]}', `call ${op} with one id at a time`] }]);
          const unknown = ids.filter(id => !graph.joins.some(j => j.id === id));
          if (unknown.length) throw new Refused(unknown.map(id => unknownJoin(graph, id, op)));
          const only = req['config'] === 'all' ? 'all' as const : req['config'] !== undefined ? samplesOf(project, req['config']) : undefined;
          const built = await compileNow(project, graph, timings, { untitled: 'allow', proof: false, keep: true, ...(onProgress ? { onProgress } : {}) });
          const tr = clock();
          if (op === 'frame') {
            const joinId = ids[0] ?? '', model = checkGraph(project, graph).model;
            const playing = renderSamples(project, built.meta.steps.filter(s => s.join === joinId));
            const { samples } = renderScope(joinId, playing, 'data', only);
            const data = await cameraData(project, ids, built, model, samples);
            timings['camera'] = ms(tr);
            return answer({ mode: 'data', ...data });
          }
          const rendered = await renderJoin(project, ids[0] ?? '', built, req['cover'] === true, { tint: req['tint'] !== false && req['appearance'] !== true, ...(only ? { only } : {}) });
          timings['render'] = ms(tr);
          return answer(rendered);
        }
        const model = checkGraph(project, graph).model, ids = joinsNamed(graph, model, req, op);
        const built = await compileNow(project, graph, timings, { untitled: 'allow', proof: false, keep: true, ...(onProgress ? { onProgress } : {}) });
        if (mode === 'data') {
          const wanted = new Set(ids);
          const samples = req['config'] !== undefined ? samplesOf(project, req['config']) : renderSamples(project, built.meta.steps.filter(s => wanted.has(s.join)));
          const tc = clock();
          const data = await cameraData(project, ids, built, model, samples);
          timings['cameraData'] = ms(tc);
          return answer({ mode: 'data', ...data });
        }
        const only = req['config'] !== undefined ? samplesOf(project, req['config']) : undefined;
        const tl = clock();
        const looked = await lookJoins(project, ids, built, model, onProgress, only, req['shots'] !== false, mode === 'appearance' ? false : req['tint'] !== false && req['appearance'] !== true);
        timings['look'] = ms(tl);
        return answer(looked);
      }
      case 'brief': return answer({ ...await brief(project, graph, req, timings), ops: OPS, authoringLoop: 'AUTHORING.md, The loop: write a chapter in one batch, look, fix, measure.' });
      case 'uses': {
        const join = req['join'] === undefined ? undefined : String(req['join']);
        const read = join !== undefined && restJoinOf(graph)?.id === join ? withRestWritten(graph) : graph;
        if (join !== undefined && !read.joins.some(j => j.id === join)) throw new Refused([unknownJoin(graph, join, 'uses')]);
        const { usesOf } = await import('./uses.ts');
        const name = typeof req['var'] === 'string' ? req['var'] : undefined;
        return answer({ rev: graph.rev, ...usesOf(checkGraph(project, read).model, read, { ...(join !== undefined ? { join } : {}), ...(name !== undefined ? { var: name } : {}), ...(typeof req['limit'] === 'number' ? { limit: req['limit'] } : {}), ...(typeof req['cursor'] === 'number' ? { cursor: req['cursor'] } : {}) }) });
      }
      case 'part': {
        if (typeof req['part'] !== 'string' || !req['part']) throw new Refused([{ code: 'BAD_SHAPE', message: 'part names a CAD name (a glob) or an occurrence id' }]);
        const { partIds, partOf } = await import('./part.ts');
        const ids = partIds(project, req['part']);
        if (!ids.length) throw new Refused([{ code: 'UNKNOWN_PART', message: `${req['part']} names no part of ${dataset}`, alternatives: ['joins_read mode:"catalog" lists the CAD names'] }]);
        const names = new Set(ids.map(id => project.occ.get(id)?.name));
        if (names.size > 1) throw new Refused([{ code: 'AMBIGUOUS_PART', message: `${req['part']} names ${names.size} CAD names: name one part type or one occurrence`, alternatives: [...names].slice(0, 8).map(String) }]);
        const placed = req['config'] !== undefined ? samplesOf(project, req['config']) : [...project.checkSamples.values()].filter(s => covered(graph.covers, s));
        return answer({ rev: graph.rev, ...partOf(checkGraph(project, graph).model, graph, ids, typeof req['limit'] === 'number' ? req['limit'] : undefined, placed) });
      }
      case 'walk': {
        const checked = checkGraph(project, graph);
        const compiled = compileGraph(checked.model, { beatMs: await builderBeatMs() });
        return answer({ rev: graph.rev, steps: compiled.steps, stats: compiled.stats });
      }
      case 'report': {
        const checked = checkGraph(project, graph);
        const asked = new Set(modelsAt(checked.model.samples, samplesOf(project, req['config'])));
        const families = familySummaries(checked.model, b => asked.has(b) ? { missingParts: missingParts(project, b) } : {});
        return answer({ rev: graph.rev, problems: checked.problems, ...migrationOf(graph, checked.model, j => suppliedFormOf(project, graph, j), true), families, proof: proofSummary(project, checked) });
      }
      case 'check': {
        let target = graph, touched: string[] = [];
        if (req['propose'] !== undefined) {
          const ops = req['propose'];
          if (!Array.isArray(ops) || !ops.length) throw new Refused([{ code: 'BAD_SHAPE', message: 'propose needs a list of write requests (add, edit, delete, move, set-position, batch)' }]);
          const base = checkGraph(project, graph);
          let cur = graph;
          for (const [i, sub] of ops.entries()) {
            if (!sub || typeof sub !== 'object' || !WRITE_OPS.has(String((sub as Json)['op']))) throw new Refused([{ code: 'BAD_SHAPE', message: `propose op ${i} is not a graph write (${[...WRITE_OPS].join(', ')})` }]);
            try {
              const r = applyOp(cur, sub as Request, base.model);
              cur = r.graph;
              touched.push(...r.touched);
            } catch (error) {
              if (error instanceof Refused) throw new Refused(error.problems.map(p => ({ ...p, message: `propose op ${i}: ${p.message}` })));
              throw error;
            }
          }
          const badRefs = freshReferenceProblems(graph, cur);
          if (badRefs.length) throw new Refused(badRefs);
          const standing = new Set(base.errors.map(problemKey));
          const fresh = checkGraph(project, cur).errors.filter(p => !standing.has(problemKey(p)));
          if (fresh.length) throw new Refused(fresh);
          target = cur;
          touched = [...new Set(touched)];
        }
        const checked = checkGraph(project, target);
        if (req['propose'] !== undefined) assertAuthoredCopy({}, project, graph, checked.model, touched);
        if (req['geometry'] === false) return answer({ rev: graph.rev, proposed: true, committed: false, touched, proposedGraph: target, physical: { status: 'incomplete', measured: [] }, problems: checked.problems });
        const families = [...new Set(samplesOf(project, req['config']).map(s => s.family))];
        const joins = typeof req['chapter'] === 'string' ? joinsNamed(target, checked.model, req, 'check') : Array.isArray(req['joins']) ? (req['joins'] as unknown[]).map(String) : req['join'] !== undefined ? [String(req['join'])] : touched.length ? touched.filter(id => checked.model.walk.includes(id)) : checked.model.walk;
        const tc = clock();
        const result = await runProof(dataset, joins, () => checkJoins(project, checked.model, joins, families, { timeoutMs: Number(req['timeoutMs'] ?? 600000), arrivalTimeoutMs: Number(req['arrivalTimeoutMs'] ?? 600000), force: req['force'] === true, ...(onProgress ? { onProgress } : {}) }));
        timings['geometry'] = ms(tc);
        return answer({ rev: graph.rev, ...(req['propose'] !== undefined ? { proposed: true, committed: false, touched, proposedGraph: target } : {}), ...result });
      }
      case 'gate': {
        const ti = clock();
        const invariants = invariantsOf(checkGraph(project, graph).model, graph);
        timings['invariants'] = ms(ti);
        const limit = Math.max(0, Number(req['limit'] ?? 50));
        const lists: Json = {};
        const gated = (out: Json) => {
          appendReportReceipt(storePaths(dataset).history, 'gate', graph.rev, pinnedGraphSha, gateSummary(out));
          if (req['full'] !== true) return answer(out);
          try {
            const file = fullOutputPath(null, `joins-gate-${dataset}`, 'gate.json', process.env, [BUILDER_ROOT]);
            return answer({ ...out, full: { path: file, bytes: writeCappedJson(file, fullOutputCap(req['fullCapMb'] ?? null), { rev: graph.rev, ...lists }), note: 'single-use: read it, then delete it' } });
          } catch (error) {
            if (error instanceof FullOutputError) throw new Refused([{ code: 'FULL_OUTPUT_REFUSED', message: error.message }]);
            throw error;
          }
        };
        lists['invariants'] = invariants.violations;
        const invariantPart = { ok: invariants.ok, invariants: invariants.invariants, violations: invariants.violations.length, first: invariants.violations.slice(0, limit), information: invariants.information };
        let built: Awaited<ReturnType<typeof compileNow>>;
        try { built = await compileNow(project, graph, timings); }
        catch (error) {
          if (!(error instanceof Refused)) throw error;
          lists['compiled'] = error.problems;
          return gated({ rev: graph.rev, graphFormat: GRAPH_FORMAT, admitted: false, invariants: invariantPart, compiled: { ok: false, refused: error.problems.length, first: error.problems.slice(0, limit) } });
        }
        const copy = built.meta.findings.filter(f => f.kind === 'copy') as (Finding & CopyOffence)[], found = built.meta.findings.filter(f => f.kind !== 'copy');
        if (found.length) lists['compiled'] = found;
        const tq = clock();
        const report = await gateCompiledGuide(built.doc, graph, project, undefined, { doc: built.doc, steps: built.meta.steps });
        timings['gate'] = ms(tq);
        const byRule = (list: { rule: string }[], rules: readonly string[]): Record<string, number> => Object.fromEntries(rules.map((r): [string, number] => [r, list.filter(x => x.rule === r).length]).filter(([, n]) => n || rules === GATE_RULES));
        Object.assign(lists, { copy, failures: report.failures, findings: report.findings });
        return gated({
          rev: graph.rev, graphFormat: GRAPH_FORMAT, admitted: invariants.ok && !found.length && !copy.length && report.ok, invariants: invariantPart, sequenceSha: report.sequenceSha, steps: built.meta.steps.length,
          ...(found.length ? { compiled: { ok: false, findings: found.length, first: found.slice(0, limit) } } : {}),
          copy: { ok: !copy.length, offences: copy.length, byRule: byRule(copy, [...new Set(copy.map(o => o.rule))]), first: copy.slice(0, limit) },
          gate: {
            ok: report.ok, status: report.status, rules: report.rules, failures: report.failures.length, findings: report.findings.length,
            byRule: byRule(report.failures, GATE_RULES), first: report.failures.slice(0, limit),
            unproven: report.findings.filter(f => f.severity === 'unproven').slice(0, limit),
            accepted: report.findings.filter(f => f.accepted).slice(0, limit),
          },
        });
      }
      case 'geometry-status': {
        const checked = checkGraph(project, graph);
        return answer({ rev: graph.rev, stale: await geometryStatus(project, checked.model, checked.model.walk), proof: proofSummary(project, checked) });
      }
      case 'compile': {
        if (req['report'] !== undefined && !['full', 'summary'].includes(String(req['report']))) throw new Refused([{ code: 'BAD_SHAPE', message: 'compile report is full or summary' }]);
        if (req['rev'] !== undefined && req['rev'] !== graph.rev) {
          const rev = Number(req['rev']);
          if (req['write'] !== false) throw new Refused([{ code: 'BAD_SHAPE', message: 'compile of a past revision regenerates its report and writes nothing: pass write: false' }]);
          const past = Number.isInteger(rev) ? graphAt(dataset, graph, rev) : null;
          if (!past) throw new Refused([{ code: 'UNKNOWN_REVISION', message: `${dataset} has no revision ${String(req['rev'])} its history can read back (it is at ${graph.rev})` }]);
          const kept = req['report'] === 'full' ? null : reportReceipt(storePaths(dataset).history, 'compile', rev, past.sha256);
          if (kept) return answer({ rev, kept: true, ...kept });
          const regenerated = await compileNow(project, { ...past.graph, rev }, timings, req['arrivals'] !== false ? { arrivals: 'all' } : {});
          return answer({ rev, regenerated: true, ...(req['report'] === 'full' ? regenerated.meta : compileSummary(regenerated.meta)) });
        }
        if (req['arrivals'] !== undefined && typeof req['arrivals'] !== 'boolean') throw new Refused([{ code: 'BAD_SHAPE', message: 'compile arrivals is true or false' }]);
        const built = await compileNow(project, graph, timings, { keep: true, ...(onProgress ? { onProgress } : {}), ...(req['arrivals'] !== false ? { arrivals: 'all' as const } : {}) });
        if (req['sizes'] !== undefined && typeof req['sizes'] !== 'boolean') throw new Refused([{ code: 'BAD_SHAPE', message: 'compile sizes is true or false' }]);
        if (req['sizes'] === true && req['write'] === false) throw new Refused([{ code: 'BAD_SHAPE', message: 'compile sizes: true writes the size playback, so it needs write' }]);
        const sizes = req['sizes'] === true ? await sizesNow(project, graph, timings, built.copyViews) : null;
        const paths = storePaths(dataset);
        const sizeFile = path.join(path.dirname(paths.sequence), 'size_playback.json');
        const t4 = clock();
        const summary = compileSummary(built.meta);
        if (req['write'] !== false) {
          withStoreLock(dataset, (current, currentSha) => {
            if (current.rev !== graph.rev || currentSha !== pinnedGraphSha) {
              throw new Refused([{ code: 'STALE_REVISION', message: `the graph moved to revision ${current.rev} while revision ${graph.rev} was being compiled: nothing was written`, alternatives: ['compile again'] }]);
            }
            writeOutput(paths.sequence, built.doc);
            writeOutput(paths.report, summary);
            if (sizes) writeOutput(sizeFile, sizes.doc);
            appendReportReceipt(paths.history, 'compile', graph.rev, pinnedGraphSha, summary);
          });
        }
        timings['write'] = ms(t4);
        return answer({ rev: graph.rev, sequence: req['write'] !== false ? paths.sequence : null, ...(sizes ? { sizePlayback: sizeFile } : {}), ...(req['report'] === 'full' ? built.meta : summary) });
      }
      case 'facts': {
        const answers = cachedAnswers(dataset);
        const deflections = listDeflections(project).map(d => {
          const names = new Set(d.components);
          let pairs = 0;
          const examples = new Set<string>();
          for (const r of answers) for (const a of r.arrivals) for (const pair of a.deflectionExcused) {
            const [m = '', c = ''] = pair.split(' x ');
            if (names.has(m) || names.has(c)) { pairs++; if (examples.size < 6) examples.add(pair); }
          }
          return { ...d, excusedPairs: pairs, examples: [...examples] };
        });
        const omissions = listOmissions(project);
        return answer({ file: project.deflectionFile, rev: deflectionRev(project), deflections, omissionsRev: omissions.rev, omissions: omissions.omissions, fasteners: [...project.occ.values()].filter(o => o.fastener).length, connections: project.connections.length });
      }
      case 'declare-deflection':
      case 'remove-deflection': {
        const tf = clock();
        const result = op === 'declare-deflection' ? declareDeflection(project, req) : removeDeflection(project, req);
        timings['write'] = ms(tf);
        const reloaded = await loadProject(dataset);
        const checked = checkGraph(reloaded, graph);
        scheduleProof(dataset, checked.model.walk, () => proveLatest(dataset));
        return answer({ ...result, file: reloaded.deflectionFile, stale: await geometryStatus(reloaded, checked.model, checked.model.walk) });
      }
      case 'declare-omission':
      case 'remove-omission': {
        const tf = clock();
        const owners = new Map<string, string>();
        for (const sm of checkGraph(project, graph).model.samples) for (const [id, owner] of sm.owner) if (!owners.has(id) && !isRest(sm.nodes.get(owner.join)?.join)) owners.set(id, owner.join);
        const result = op === 'declare-omission'
          ? declareOmission(project, req, id => owners.get(id) ?? null, pattern => closeNames(project, { name: pattern }), Object.keys(smartDescriptors(project)))
          : removeOmission(project, req);
        timings['write'] = ms(tf);
        const reloaded = await loadProject(dataset);
        const checked = checkGraph(reloaded, graph);
        return answer({ ...result, summary: familySummaries(checked.model) });
      }
      case 'evaluate': {
        if (!project.evaluator) throw new Refused([{ code: 'NO_EVALUATOR', message: `${dataset} names no parametric model in ${areaFolderRel('joins')}${dataset}/configuration.json` }]);
        const raw = req['config'];
        const order = [...project.space.axes.map(a => a.id), ...project.space.dimensions.map(d => d.id)];
        const params: Params = {};
        const bad: string[] = [];
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const id of order) {
          const v = (raw as Json)[id];
          const axis = project.space.axes.find(a => a.id === id), dim = project.space.dimensions.find(d => d.id === id);
          if (axis) { if (axis.values.includes(String(v))) params[id] = String(v); else bad.push(`${id} is one of ${axis.values.join(', ')}`); }
          if (dim) { const n = Number(v); if (Number.isFinite(n) && n >= dim.min && n <= dim.max && (n - dim.min) % dim.step === 0) params[id] = n; else bad.push(`${id} is ${dim.min} to ${dim.max} in steps of ${dim.step}`); }
        } else bad.push(`config is {${order.join(', ')}}`);
        if (bad.length) throw new Refused([{ code: 'UNKNOWN_CONFIG', message: `evaluate needs one whole configuration: ${bad.join(', ')}` }]);
        const key = paramsKey(params);
        if (listEvaluations(project.root, dataset).some(e => paramsKey(e.params) === key)) {
          const sample = project.samples.find(b => b.key === key);
          return answer({ config: key, cached: true, sample: sample?.label ?? null, stored: sample?.stored ?? false });
        }
        await proofIdle(dataset);
        await closeSession();
        const te = clock();
        let run: { dir: string; ms: number; log: string };
        try {
          run = await runEvaluation(project.root, dataset, project.evaluator, params, order, { python: occtPython(), minFreeGb: Number(process.env['JOINS_EVALUATE_FREE_GB'] ?? 6), timeoutMs: 1800000 });
        } catch (error) {
          if (error instanceof EvaluationFailed) throw new Refused([{ code: 'EVALUATION_FAILED', message: error.message }]);
          throw error;
        }
        timings['evaluate'] = ms(te);
        const reloaded = await loadProject(dataset);
        const sample = reloaded.samples.find(b => b.key === key);
        return answer({
          config: key, cached: false, dir: run.dir,
          sample: sample ? { label: sample.label, stored: sample.stored, parts: sample.occIds.size, ...(sample.geometry ? { reference: sample.geometry.reference, unmapped: sample.geometry.unmapped, matchResidualMm: sample.geometry.residualMm, modelDeviations: sample.geometry.deviations, offset: sample.geometry.offset } : {}) } : null,
          note: sample ? undefined : 'evaluated, and kept: it becomes a sample once its family has a stored configuration the model was also evaluated at',
        });
      }
      case 'renumber': {
        if (req['expectedRev'] !== graph.rev) throw new Refused([{ code: 'STALE_REVISION', message: `renumber names expectedRev, the graph revision it renumbers (now ${graph.rev})`, alternatives: [`resend with expectedRev ${graph.rev}`] }]);
        const floor = projectRevisionFloor(dataset);
        const reason = typeof req['reason'] === 'string' && req['reason'].trim() ? req['reason'].trim() : `Renumber the store above the project's revision ${floor.rev}: each project has one revision number that only goes up.`;
        const committed = commitGraph(dataset, graph.rev, current => structuredClone(current), { op: 'renumber', reason, replaceIntent: false, touched: [], presentationTouched: [], anchors: {} }, BUILDER_ROOT, { onlyBelowFloor: true });
        return answer({ rev: committed.rev, renumbered: committed.renumbered ?? null, floor: floor.rev, sources: floor.sources, ...(floor.ignored.length ? { ignored: floor.ignored } : {}) });
      }
      case 'build': {
        if (req['expectedRev'] !== graph.rev) throw new Refused([{ code: 'STALE_REVISION', message: `build names expectedRev, the graph revision it builds (now ${graph.rev})`, alternatives: [`resend with expectedRev ${graph.rev}`] }]);
        const compiledNow = await compileNow(project, graph, timings);
        const built = { ...compiledNow, sizes: req['sizes'] === false ? null : await sizesNow(project, graph, timings, compiledNow.copyViews, true) };
        const marker = authorityFile(dataset);
        const autoAdopt = fs.existsSync(marker) ? undefined : { marker, authority: { format: 'monolith-join-authority-v1', dataset, sequence: `${areaFolderRel('sequence')}${dataset}.json`, adoptedRev: graph.rev, adoptedAt: new Date().toISOString(), replaces: null } };
        const staleSizesFile = req['sizes'] === false ? (process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${project.dataset}.size_playback.json`) : sizeFiles(project).playback) : undefined;
        const written = await writeSequenceNow(dataset, graph, built, timings, autoAdopt, staleSizesFile);
        return answer({ rev: graph.rev, ...written });
      }
      default:
        throw new Refused([{ code: 'UNKNOWN_OP', message: `unknown op ${op}`, alternatives: [...OPS.read, ...OPS.write] }]);
    }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, op, refused: true, problems: error.problems, ms: { ...timings, total: ms(t0) } };
    if (error instanceof StaleRevision) return { ok: false, op, refused: true, problems: [{ code: 'STALE_REVISION', message: error.message, alternatives: [`read the graph again (rev ${error.current}) and resend with expectedRev ${error.current}`] }], ms: { ...timings, total: ms(t0) } };
    return { ok: false, op, error: error instanceof Error ? error.message : String(error), ms: { ...timings, total: ms(t0) } };
  }
}

function openFindings(project: Project, graph: Graph): Problem[] {
  const findings = new Set<string>(), keys = new Set<string>(), problems = new Set<string>();
  for (const { receipt } of readReceipts(storePaths(graph.dataset).history)) {
    for (const id of receipt?.draft?.findings ?? []) findings.add(id);
    for (const key of receipt?.draft?.invariants ?? []) keys.add(key);
    for (const key of receipt?.draft?.problems ?? []) problems.add(key);
  }
  if (!findings.size && !keys.size && !problems.size) return [];
  const accepting = [...problems].some(k => k.startsWith('ACCEPTANCE_UNMATCHED|'));
  const model = findings.size || keys.size || accepting ? checkGraph(project, graph).model : null;
  const issues = model && (findings.size || accepting) ? physicalIssues(proofOf(project, model, proofQueue(graph.dataset).unchecked)) : [];
  const physical = issues.filter(f => findings.has(f.identity));
  const invariants = model && keys.size ? checkInvariants(model, graph).violations.filter(v => keys.has(violationKey(v))) : [];
  const standing = [...referenceProblems(graph),
    ...(model && accepting ? fillAcceptances({ ...graph, joins: [] }, structuredClone(graph), model, issues) : [])];
  const references = problems.size ? standing.filter(p => problems.has(problemKey(p))) : [];
  const open = 'found by a write and still in the graph';
  return [...physical.map(f => ({ code: 'FINDING_OPEN', join: f.join, message: `${f.code}: ${f.message} (${f.sample} / ${f.join}), ${open}`, alternatives: ['fix it and write again'] })),
    ...invariants.map(v => ({ ...asProblem(v), code: 'FINDING_OPEN', message: `${asProblem(v).message}, ${open}` })),
    ...references.map(p => ({ ...p, code: 'FINDING_OPEN', message: `${p.code}: ${p.message}, ${open}` }))];
}

function invariantsOf(model: GraphModel, graph: Graph): InvariantReport {
  return checkInvariants(model, graph, { history: storePaths(graph.dataset).history, storedSha: storedGraphSha(graph.dataset) });
}

const authorityFile = (dataset: string): string => path.join(storePaths(dataset).dir, 'authority.json');

async function sizesNow(project: Project, graph: Graph, timings: Record<string, number>, copyViews: Readonly<Record<string, readonly number[]>>, preview = false): Promise<{ doc: SizePlayback; file: string } | null> {
  const t = clock();
  const doc = await sizePlayback(project, graph, { beatMs: await builderBeatMs(), offGrid: [Object.fromEntries(project.space.dimensions.map(d => [d.id, d.min + d.step * 1.5 + 7]))], copyViews });
  timings['sizes'] = ms(t);
  if (!doc) return null;
  const problems = Object.entries(doc.families).flatMap(([family, row]) => row.problems.map(message => ({ code: 'SIZE_COMPILE_FAILED', message: `${family}: ${message}` })));
  if (problems.length && !preview) throw new Refused(problems);
  const file = process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${project.dataset}.size_playback.json`) : sizeFiles(project).playback;
  return { doc, file };
}

async function writeSequenceNow(dataset: string, graph: Graph, built: { doc: Json; meta: Json & { steps: CompileResult['steps']; standing: Problem[]; findings: Finding[] }; partNames: Record<string, string>; copy: CopyContext; inputs: string; sizes: { doc: SizePlayback; file: string } | null }, timings: Record<string, number>, adopting?: { marker: string; authority: Json }, clearSizesFile?: string): Promise<Json> {
  const project = await loadProject(dataset);
  const model = checkGraph(project, graph).model;
  const paths = storePaths(dataset);
  const target = process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${dataset}.json`) : datasetDocument(BUILDER_ROOT, dataset, 'sequence');
  const destination = (): { bytes: Buffer | null; rev: unknown; served: number | null; sha: string | null } => {
    const bytes = fs.existsSync(target) && fs.statSync(target).isFile() ? fs.readFileSync(target) : null;
    const read = bytes ? readSequenceRevision(target, dataset) : null;
    return { bytes, rev: read?.fileRev, served: read?.rev ?? null, sha: bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : null };
  };
  const stale = (now: { rev: unknown; sha: string | null }, want: { rev: unknown; sha256: string | null }): Refused => new Refused([{ code: 'STALE_DESTINATION', message: `${target} is _rev ${String(now.rev)} sha256 ${String(now.sha)}, not the expected _rev ${String(want.rev)} sha256 ${String(want.sha256)}: nothing was written`, alternatives: ['build again'] }]);
  const replaced = destination();
  let servedDoc: unknown = null;
  try { servedDoc = replaced.bytes ? JSON.parse(replaced.bytes.toString('utf8')) : null; } catch { /* no guide */ }
  if (servedDoc !== null && !(await validateSequence(servedDoc)).ok) servedDoc = null;
  const servedSizes = built.sizes && fs.existsSync(built.sizes.file) ? (() => { try { return JSON.parse(fs.readFileSync(built.sizes.file, 'utf8')) as Json; } catch { return { families: {} }; } })() : built.sizes ? { families: {} } : null;
  const tq = clock();
  const gate = gateAgainstServed({ doc: built.doc, compiledCopy: { doc: built.doc, steps: built.meta.steps }, sizePlayback: built.sizes ? built.sizes.doc : null }, { doc: servedDoc, sizePlayback: servedSizes }, graph, project, model);
  timings['gate'] = ms(tq);
  const t1 = clock();
  const out = await withLock(paths.lock.replace(/\.lock$/, '.write-sequence.lock'), async () => {
    const now = readGraph(dataset);
    if (now.rev !== graph.rev) throw new Refused([{ code: 'STALE_REVISION', message: `the graph moved to revision ${now.rev} while revision ${graph.rev} was being written: nothing was written`, alternatives: [`build with expectedRev ${now.rev}`] }]);
    if (JSON.stringify(now) !== JSON.stringify(graph) || proofInputIdentity(await loadProject(dataset)) !== built.inputs) throw new Refused([{ code: 'PROOF_INPUTS_CHANGED', message: 'The graph or physical inputs changed after compilation, nothing was written' }]);
    return commitLock(target, () => {
      const now = destination();
      if (now.sha !== replaced.sha) throw stale(now, { rev: replaced.rev, sha256: replaced.sha });
      const files = [paths.report, paths.sequence, target, ...(built.sizes ? [built.sizes.file] : clearSizesFile ? [clearSizesFile] : []), ...(adopting ? [adopting.marker] : [])];
      const before = files.map(file => ({ file, bytes: fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file) : null }));
      try {
        const servedRev = destination().served;
        if (servedRev !== null && servedRev > graph.rev) throw new Refused([{ code: 'REVISION_BELOW_SERVED', message: `${target} is _rev ${servedRev}, above graph revision ${graph.rev}: a project's revision only goes up, nothing was written`, alternatives: [`renumber with expectedRev ${graph.rev} (or write the graph) to take a revision above it, then build again`] }]);
        const graphSha256 = storedGraphSha(dataset);
        const written = { ...built.doc, _rev: graph.rev };
        raiseRevisionMark(dataset, graph.rev, 'build');
        const sha = crypto.createHash('sha256').update(JSON.stringify(written)).digest('hex');
        const summary = compileSummary({ ...built.meta, sequenceSha: sha, sequenceFile: path.relative(BUILDER_ROOT, target).split(path.sep).join('/') });
        writeOutput(paths.report, summary);
        appendReportReceipt(paths.history, 'compile', graph.rev, graphSha256, summary);
        writeOutput(paths.sequence, built.doc);
        writeOutput(target, written);
        if (built.sizes) writeOutput(built.sizes.file, built.sizes.doc);
        else if (clearSizesFile && fs.existsSync(clearSizesFile) && fs.statSync(clearSizesFile).isFile()) fs.rmSync(clearSizesFile);
        const wroteMarker = !!adopting && !fs.existsSync(adopting.marker);
        if (wroteMarker) writeOutput(adopting.marker, adopting.authority);
        const names = writePartNames(dataset, built.partNames);
        const sizes = built.sizes ? {
          file: path.relative(BUILDER_ROOT, built.sizes.file).split(path.sep).join('/'),
          families: Object.fromEntries(Object.entries(built.sizes.doc.families).map(([f, x]) => [f, {
            moves: x.moves.length, points: Object.keys(x.tracks).length + Object.values(x.poses).reduce((n, v) => n + Object.keys(v).length, 0),
            offGridMm: x.offGridMm, problems: x.problems,
          }])),
        } : null;
        return { sequence: target, sequenceSha: sha, sequenceRev: written['_rev'], graphRev: graph.rev, ...(wroteMarker ? { adopted: adopting.marker } : {}), partNames: names, sizes };
      } catch (error) {
        for (const { file, bytes } of before) {
          try {
            if (bytes) fs.writeFileSync(file, bytes);
            else if (fs.existsSync(file) && fs.statSync(file).isFile()) fs.rmSync(file);
          } catch { /* the error below says what failed */ }
        }
        if (error instanceof Refused) throw error;
        throw new Refused([{ code: 'SEQUENCE_WRITE_FAILED', message: `writing ${dataset} failed and every file was put back as it was: ${error instanceof Error ? error.message : String(error)}`, alternatives: ['fix the cause and build again'] }]);
      }
    });
  }, 120000);
  timings['write'] = ms(t1);
  const physical = built.meta['physical'] as { status: string; findings: { code?: string }[]; accepted: { projectWide?: unknown }[] };
  const byCode = (list: { code?: unknown }[]) => list.reduce<Record<string, number>>((n, f) => ({ ...n, [String(f.code)]: (n[String(f.code)] ?? 0) + 1 }), {});
  const counted = (list: { code?: unknown }[]) => ({ count: list.length, byCode: byCode(list) });
  const gateList = (list: GateFailure[]) => ({ ...counted(list), failures: list.slice(0, 50).map(f => ({ rule: f.rule, code: f.code, stage: f.stage, step: f.step, part: f.part, ...(f.severity ? { severity: f.severity } : {}) })) });
  const invariants = invariantsOf(model, graph), open = openFindings(project, graph);
  return { ...out, steps: built.meta.steps.length, standing: built.meta.standing, report: paths.report,
    gate: { status: gate.report.status, served: gate.served, new: gateList(gate.added), carried: gateList(gate.carried), fixed: gateList(gate.fixed) },
    invariants: { ok: invariants.ok, ...counted(invariants.violations.map(x => ({ code: `INVARIANT_${x.invariant}_${x.code}` }))) },
    findings: { compiled: counted(built.meta.findings), open: { count: open.length, first: open.slice(0, 50) }, physical: { status: physical.status, ...counted(physical.findings), accepted: physical.accepted.length, ...(physical.accepted.some(a => a.projectWide) ? { acceptedProjectWide: physical.accepted.filter(a => a.projectWide).length } : {}) }, warnings: counted((built.meta['warnings'] ?? []) as { code?: unknown }[]) } };
}

function writePartNames(dataset: string, names: Record<string, string>): Json {
  const file = partNamesFile(dataset);
  const marker = PART_NAMES_MARKER;
  let current: Json | null = null;
  try { current = JSON.parse(fs.readFileSync(file, 'utf8')) as Json; } catch { current = null; }
  if (current && !(typeof current['generated'] === 'string' && current['generated'].startsWith('written by the join graph '))) return { written: false, file: path.relative(BUILDER_ROOT, file), reason: 'the project has its own part name table', names: Object.keys(names).length };
  if (!Object.keys(names).length) return { written: false, names: 0 };
  writeOutput(file, { version: 1, generated: marker, names });
  return { written: true, file: path.relative(BUILDER_ROOT, file), names: Object.keys(names).length };
}

interface Guide { checked: Checked; compiled: Omit<CompileResult, 'doc'>; text: string; partNames: Record<string, string>; copy: CopyContext; copyViews: Record<string, number[]>; offences: CopyOffence[]; forward: Problem[]; loose: Problem[] }
let keptGuide: { project: Project; graph: string; inputs: string; beatMs: number; guide: Guide } | null = null;

async function guideOf(project: Project, graph: Graph, inputs: string, keep: boolean, done: (step: string, t: number) => void, _onProgress?: (p: Progress) => void): Promise<{ guide: Guide; doc: Json }> {
  const graphText = JSON.stringify(graph), beatMs = await builderBeatMs();
  if (keep && keptGuide && keptGuide.project === project && keptGuide.graph === graphText && keptGuide.inputs === inputs && keptGuide.beatMs === beatMs) { done('kept', clock()); return { guide: keptGuide.guide, doc: JSON.parse(keptGuide.guide.text) as Json }; }
  if (keep) keptGuide = null;
  const forward = reverseAuthoringProblems(graph, j => suppliedFormOf(project, graph, j));
  const tc = clock();
  const checked = checkGraph(project, graph);
  done('check', tc);
  const loose = looseInstanceProblems(checked.model).filter(p => !forward.some(f => f.join === p.join));
  const t2 = clock();
  const compiled = sharingParts(() => compileGraph(checked.model, { beatMs }));
  const tt = clock();
  frameCopies(compiled.doc, new Set(compiled.cameraSlots.filter(s => s.keepsView).map(s => s.key)));
  const copyViews = layoutCopyGrids(compiled.doc, compiled.copyLayouts);
  const coverAuthored = new Set(Object.entries(checked.model.graph.presentation.steps ?? {}).flatMap(([id, step]) => step.camera?.cover?.view !== undefined ? [id] : []));
  compiled.errors.push(...coverTileProblems(compiled.doc, new Map(compiled.steps.map(st => [st.key, st.join])), coverAuthored));
  done('cameras', tt);
  const partNames = partNamesOf(checked.model);
  const copy = copyContext(project, checked.model, compiled);
  const copyCheck = effectiveCopyContext(graph.dataset, partNames, copy);
  const unitNames = graph.joins.flatMap(j => j.name ? validateCopyString(j.name, { path: `joins[${JSON.stringify(j.id)}].name`, step: j.id }, copyCheck, false, 'name') : []);
  const offences = [...validateCopy(compiled.doc, copyCheck), ...unitNames];
  done('compile', t2);
  const seq = compiled.doc['seq'] as Json;
  const stages = Object.fromEntries(Object.keys((seq['stageTimelines'] ?? {}) as Json).map(id => [id, { joinGraphRev: graph.rev }]));
  const doc: Json = { ...compiled.doc, seq: { ...seq, authority: { ...(seq['authority'] as Json), joinGraphRev: graph.rev, stages } } };
  const t3 = clock();
  const validation = await validateSequence(doc);
  done('validate', t3);
  if (!validation.ok) throw new Refused(validation.problems.map(m => ({ code: 'SEQUENCE_INVALID', message: m })));
  const { doc: _doc, ...rest } = compiled;
  const guide: Guide = { checked, compiled: rest, text: keep ? JSON.stringify(doc) : '', partNames, copy, copyViews, offences, forward, loose };
  if (keep) keptGuide = { project, graph: graphText, inputs, beatMs, guide };
  return { guide, doc };
}

async function compileNow(project: Project, graph: Graph, timings: Record<string, number>, opts: { untitled?: 'allow'; proof?: false; keep?: true; onProgress?: (p: Progress) => void; arrivals?: ArrivalScope } = {}): Promise<{ doc: Json; meta: Json & { steps: CompileResult['steps']; standing: Problem[]; findings: Finding[]; lint?: Finding[] }; partNames: Record<string, string>; copy: CopyContext; inputs: string; copyViews: Record<string, number[]>; cameraSlots: CompileResult['cameraSlots'] }> {
  const inputs = proofInputIdentity(project);
  const done = (step: string, t: number): void => { timings[step] = ms(t); opts.onProgress?.({ phase: 'compile', step, ms: timings[step] }); };
  const { guide, doc } = await guideOf(project, graph, inputs, opts.keep === true, done, opts.onProgress);
  const { checked, compiled, partNames, copy, copyViews } = guide;
  const found: { problem: Problem; kind: FindingKind }[] = [];
  const add = (kind: FindingKind, problems: readonly Problem[]): void => { for (const problem of problems) found.push({ problem, kind }); };
  add('forward', guide.forward);
  add('forward', guide.loose);
  add('graph', checked.errors);
  if (opts.untitled !== 'allow') add('title', compiled.untitled);
  add('copy', guide.offences.filter(o => !(opts.untitled === 'allow' && o.rule === 'EMPTY_TITLE')));
  add('compile', compiled.errors);
  const reported = found.map(f => findingOf(f.problem, f.kind, checked.model));
  const marked = (step: CompileResult['steps'][number]): string[] => [...new Set(reported.filter(f => f.join === step.join || f.steps.includes(step.key)).map(f => f.code))];
  const warnings = [...checked.warnings, ...compiled.warnings];
  if (opts.proof === false) {
    const steps = compiled.steps.map(step => { const codes = marked(step); return { ...step, ...(codes.length ? { findings: codes } : {}) }; });
    return { doc, meta: { format: 'monolith-join-compile-report-v1', dataset: graph.dataset, graphRev: graph.rev, steps, stats: compiled.stats, warnings, standing: checked.errors, findings: reported }, partNames, copy, inputs, copyViews, cameraSlots: compiled.cameraSlots };
  }
  const tp = clock();
  const queue = proofQueue(project.dataset), rows = proofOf(project, checked.model, queue.unchecked), findings = physicalIssues(rows);
  const accepted = findings.flatMap(f => { const by = acceptedBy(checked.model, f); return by ? [{ identity: f.identity, ...by }] : []; });
  const physical = { status: findings.some(f => !accepted.some(a => a.identity === f.identity)) ? 'incomplete' : accepted.length ? 'accepted-with-exceptions' : 'proven', findings, accepted };
  const open = new Set(rows.flatMap(f => f.joins.filter(j => j.status === 'pending' || j.status === 'unchecked').map(j => j.join)));
  const acceptedIds = new Set(accepted.map(a => a.identity));
  const checkOf = (join: string): string => {
    const own = findings.filter(f => f.join === join);
    if (open.has(join) || own.some(f => f.code === 'CAD_GEOMETRY_GAP')) return queue.pending.includes(join) ? 'checking' : 'unchecked';
    return own.some(f => !acceptedIds.has(f.identity)) ? 'collision' : own.length ? 'accepted' : 'clear';
  };
  done('proof', tp);
  const tl = clock();
  const lintFound = hardwareLint(checked.model, undefined, graph);
  const rests = opts.arrivals ? await restsLint(project, graph, doc, compiled.steps, opts.arrivals, checked.model) : null;
  const played = opts.arrivals ? await playedLint(project, graph, doc, compiled.steps, opts.arrivals) : null;
  const lint = lintFindings([...lintFound, ...(rests?.findings ?? []), ...(played?.findings ?? [])], checked.model);
  done('lint', tl);
  const linted = (step: CompileResult['steps'][number]): string[] => [...new Set(lint.filter(f => f.steps.includes(step.key)).map(f => f.code))];
  const steps = compiled.steps.map(step => { const codes = marked(step), lints = linted(step); return { ...step, check: checkOf(step.join), ...(codes.length ? { findings: codes } : {}), ...(lints.length ? { lint: lints } : {}) }; });
  const meta = { format: 'monolith-join-compile-report-v1', dataset: graph.dataset, graphRev: graph.rev, steps, stats: compiled.stats, warnings, standing: checked.errors, findings: reported, physical, lint,
    lintScope: { model: 'every join', rests: rests ? { steps: rests.steps, ms: rests.ms, scope: Array.isArray(opts.arrivals) ? 'joins named' : 'all' } : 'not measured', played: played ? { steps: played.steps, pairs: played.pairs, samples: played.samples, ms: played.ms } : 'not measured' } };
  if (proofInputIdentity(await loadProject(graph.dataset)) !== inputs) throw new Refused([{ code: 'PROOF_INPUTS_CHANGED', message: 'Physical inputs changed during compilation, nothing was written' }]);
  return { doc, meta, partNames, copy, inputs, copyViews, cameraSlots: compiled.cameraSlots };
}

type ArrivalScope = 'all' | readonly string[];

let keptPlayed: { project: Project; doc: string; scope: string; run: Awaited<ReturnType<typeof playedOverlaps>> } | null = null;
async function playedLint(project: Project, graph: Graph, doc: Json, steps: CompileResult['steps'], scope: ArrivalScope): Promise<Awaited<ReturnType<typeof playedOverlaps>>> {
  const text = JSON.stringify(doc), scopeText = JSON.stringify(scope);
  if (keptPlayed && keptPlayed.project === project && keptPlayed.doc === text && keptPlayed.scope === scopeText) return keptPlayed.run;
  const joins = scope === 'all' ? null : new Set(scope);
  const keys = joins ? new Set(steps.filter(st => joins.has(st.join)).map(st => st.key)) : undefined;
  const codes = [...project.checkSamples.values()].filter(s => s.stored && covered(graph.covers, s)).map(s => s.code);
  const run = keys && !keys.size ? { findings: [], steps: 0, pairs: 0, samples: [], ms: 0 } : await playedOverlaps(project, doc, codes, new Map(steps.map(st => [st.key, st.join])), keys);
  keptPlayed = { project, doc: text, scope: scopeText, run };
  return run;
}

let keptRests: { project: Project; doc: string; scope: string; rev: number; run: Awaited<ReturnType<typeof restLint>> } | null = null;
async function restsLint(project: Project, graph: Graph, doc: Json, steps: CompileResult['steps'], scope: ArrivalScope, model: GraphModel): Promise<Awaited<ReturnType<typeof restLint>>> {
  const text = JSON.stringify(doc), scopeText = JSON.stringify(scope);
  if (keptRests && keptRests.project === project && keptRests.doc === text && keptRests.scope === scopeText && keptRests.rev === graph.rev) return keptRests.run;
  const joins = scope === 'all' ? null : new Set(scope);
  const keys = joins ? new Set(steps.filter(st => joins.has(st.join)).map(st => st.key)) : undefined;
  const codes = [...project.checkSamples.values()].filter(s => s.stored && covered(graph.covers, s)).map(s => s.code);
  const run = keys && !keys.size ? { findings: [], steps: 0, ms: 0 } : await restLint(project, doc, codes, new Map(steps.map(st => [st.key, st.join])), viewJoinFacts(model), keys);
  keptRests = { project, doc: text, scope: scopeText, rev: graph.rev, run };
  return run;
}

function lintFindings(found: readonly LintFinding[], model: GraphModel): Finding[] {
  return found.map(f => {
    const finding = findingOf(f, 'lint', model), step = f.detail?.['step'];
    return typeof step === 'string' ? { ...finding, steps: [step] } : finding;
  });
}

let validator: Promise<(doc: unknown) => string[]> | null = null;
async function validateSequence(doc: unknown): Promise<{ ok: boolean; problems: string[] }> {
  validator ??= (async () => {
    const { pathToFileURL } = await import('node:url');
    const path = await import('node:path');
    const { BUILDER_ROOT } = await import('./project.ts');
    const mod = await import(pathToFileURL(path.join(BUILDER_ROOT, 'core', 'sequence-storage.js')).href) as Json;
    const fn = mod['sequenceDocProblems'] as (d: unknown) => unknown;
    return (d: unknown) => {
      const result = fn(d);
      const list = Array.isArray(result) ? result : (result && typeof result === 'object' && Array.isArray((result as Json)['problems']) ? (result as Json)['problems'] as unknown[] : []);
      return list.map(p => typeof p === 'string' ? p : JSON.stringify(p));
    };
  })();
  const problems = (await validator)(doc);
  return { ok: problems.length === 0, problems };
}

export { emptyGraph, GRAPH_FORMAT };
