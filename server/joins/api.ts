import { occTable, sharingParts } from './part_set.ts';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gizmoView } from '../../core/gizmo-views.ts';
import { STANDARD_COMPONENTS_ENV, collisionProxyStamp } from '../../pipeline/standard_components.ts';
import { NATIVE_LIBRARY_INDEX } from '../cad_source_identity.ts';
import { FullOutputError, fullOutputCap, fullOutputPath, writeCappedJson } from '../check_output.ts';
import { CHECKER_VERSION } from '../checker_version.ts';
import { must } from '../checked.ts';
import { datasetDocument, localRegistryFile, projectFolder } from '../dataset_documents.ts';
import { commitLock } from '../files.ts';
import { affectedCamerasOf, affectedStagesOf, cameraEditedJoins, stageContinuityOf, stageDigest, staleCamerasOf, zoomWithoutFocusLint } from '../frames/camera_contract.ts';
import { factsFileOf, partFactsDir } from '../part_facts.ts';
import { areaFolderRel, builderFile, sourceFile } from '../project_files.ts';
import { acceptanceHistoryDigest, appendReportReceipt, compileSummary, fullReportReceipt, gateSummary, readReceipts } from './history.ts';
import { frameCopies } from './camera_check.ts';
import { cameraData } from './camera_data.ts';
import { type CompileResult, builderBeatMs, compileGraph, layoutCopyGrids, partNamesOf } from './compile.ts';
import { type CopyContext, type CopyOffence, PART_NAMES_MARKER, assertAuthoredCopy, authoredCopyOffences, copyContext, effectiveCopyContext, partNamesFile, validateCopy, validateCopyString } from './copy.ts';
import { buildSources, geometryEngine } from './engine.ts';
import { EvaluationFailed, listEvaluations, runEvaluation } from './evaluate.ts';
import { declareDeflection, declareOmission, deflectionRev, listDeflections, listOmissions, removeDeflection, removeOmission } from './declarations.ts';
import { type GateFailure, type GateScope, type SupportEvidence, GATE_RULES, gateAgainstServed, gateCompiledGuide, supportFromProofRows } from './gate.ts';
import { type CheckProgress, type PhysicalIssue, acceptanceLookup, acceptedBy, acceptedPhysicalIssue, cachedAnswers, checkJoins, closeSession, freeDirections, geometryStatus, keptProofScope, physicalIssues, proofOf, saidOf } from './geometry.ts';
import { groundFacesOf } from './ground.ts';
import { type LintFinding, hardwareLint } from './hardware_lint.ts';
import { type InvariantReport, type Violation, asProblem, checkInvariants, modelInvariants, violationKey } from './invariants.ts';
import { withLock } from './locks.ts';
import { openPlaybackRig } from './mesh_library.ts';
import { type Acceptance, type ForwardIdentity, type Graph, type Join, type Problem, type Ref, type Selector, type StepPresentation, GRAPH_FORMAT, Refused, baseRefs, cameraOf, cameraOwnsView, continues, emptyGraph, forwardIdentities, globMatch, isRest, labelKey, nextJoinId, normalizeCamera, normalizeCovers, normalizeJoin, normalizePresentation, normalizeProjectAcceptance, normalizeSelector, normalizeStepPresentation, normalizeTeaching, normalizeVar, physicalOf, presentationOf, presentationReferences, refuse, resolvedCamera, restJoinOf, resultUses, reverseAuthoringProblems, withRestWritten } from './model.ts';
import { playedOverlaps } from './played_overlap.ts';
import { type PatchCache, type PatchDeps, type PatchSequenceSource, buildPatchCache, supportsPatchCache, tryIncrementalBuild, validPatchCache, writePatchCache } from './patch.ts';
import { type Params, type Project, type Sample, BUILDER_ROOT, Unevaluated, covered, familyLabel, fileStamp, guideSamples, hardwareOf, loadProject, matrixFileOf, modelsAt, paramsKey, pickSamples, registryRow, rowFolder } from './project.ts';
import { backgroundProofEnabled, proofIdle, proofQueue, runProof, scheduleProof } from './proof.ts';
import { type LookProgress, inheritedCameraProblem, lookJoins, renderJoin, renderSamples, renderScope } from './render.ts';
import { differences, instanceKey, windowKey } from './repeat.ts';
import { type GraphModel, type MechanicsModel, type SampleModel, buildMechanics, closeNames, dirText, finishModel, forwardMemberIdentities, looseInstanceProblems, partsText, resolveSelector, selectorText, structure, suppliedFormOf } from './resolve.ts';
import { type AuthoringScope, computeSpatialScope, diffBaselineSamples, parseScope, readScopeBaseline, writeScopeBaseline } from './scope.ts';
import { restLint, viewJoinFacts } from './rest_lint.ts';
import { type SizePlayback, sizeFiles, sizePlayback } from './sizes.ts';
import { buildSources as nativeBuildSources, fileSha, occtPython } from './solidcraft.ts';
import { StaleRevision, commitGraph, graphAt, graphText, preserveIntent, projectRevisionFloor, raiseRevisionMark, readGraph, readGraphState, readSequenceRevision, seedRevisionMark, storePaths, storedGraphSha, withStoreLock, writeOutput } from './store.ts';
import { atomicWriteFile, countByCode, errMsg, into, isRecord, occName, pushTo, sha256, smartDescriptors } from './util.ts';
import { localView, referenceProblems, referencesOf, resolveMechanics } from './vars.ts';
import { type Vec3, boxSize, round, roundVec } from './vec.ts';
import { coverTileProblems, notCoverProblem, notGizmoProblem, presentationProblems, storedRuleBreakingViews, writtenCamera } from './views.ts';

type Json = Record<string, unknown>;
export interface Request extends Json { op: string; dataset?: string }
export interface Answer extends Json { ok: boolean; op: string; ms: Record<string, number> }

export const WRITE_OPS = new Set(['add', 'edit', 'delete', 'move', 'set-position', 'set-var', 'set-covers', 'set-acceptance', 'set-text', 'set-camera', 'set-teaching', 'set-label', 'set-narration', 'set-presentation', 'batch']);
export const LOOKUP_OPS = new Set(['part', 'catalog', 'uses', 'facts', 'inventory', 'motions']);
export const OPS = {
  read: ['graph', 'configuration', 'facts', 'catalog', 'brief', 'camera', 'walk', 'report', 'check', 'geometry-status', 'scene', 'invariants', 'gate', 'uses', 'part', 'inventory', 'motions'],
  write: [...WRITE_OPS, 'build', 'compile', 'renumber', 'seed', 'evaluate', 'declare-deflection', 'remove-deflection', 'declare-omission', 'remove-omission'],
};

const clock = (): number => performance.now();
const ms = (t0: number): number => Math.round((clock() - t0) * 10) / 10;
const occScope = (segments: readonly string[]): string => segments.slice(1, -1).map(s => s.replace(/:\d+$/, '')).join(' > ');
const readIfFile = (file: string): Buffer | null => fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file) : null;
const rmIfFile = (file: string): void => {
  if (fs.existsSync(file) && fs.statSync(file).isFile()) fs.rmSync(file);
};
const sequenceTarget = (dataset: string): string => process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${dataset}.json`) : datasetDocument(BUILDER_ROOT, dataset, 'sequence');
const sizePlaybackFile = (project: Project): string => process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${project.dataset}.size_playback.json`) : sizeFiles(project).playback;
const mergePatch = (target: Json, patch: Json, skip?: string): void => {
  for (const [k, v] of Object.entries(patch)) if (k !== skip) {
    if (v === null) delete target[k];
    else target[k] = v;
  }
};
const withProblems = <T>(fn: (problems: Problem[]) => T): T => {
  const problems: Problem[] = [];
  const out = fn(problems);
  if (problems.length) throw new Refused(problems);
  return out;
};
const requireRev = (req: Request, graph: Graph, op: 'renumber' | 'build'): void => {
  if (req['expectedRev'] !== graph.rev) refuse('STALE_REVISION', `${op} names expectedRev, the graph revision it ${op}s (now ${graph.rev})`, { alternatives: [`resend with expectedRev ${graph.rev}`] });
};
const filterChecked = (c: Checked, keep: (p: Problem) => boolean): Checked => ({ ...c, problems: c.problems.filter(keep), errors: c.errors.filter(keep), warnings: c.warnings.filter(keep), raw: c.raw.filter(keep) });

const problemKey = (p: Problem): string => `${p.code}|${p.join ?? ''}|${p.sample ?? ''}|${p.subject ?? p.message.replace(/ (in|at) [A-Z][\w]* \d+x\d+x\d+/g, '')}`;
function newForwardProblems(before: readonly ForwardIdentity[], after: readonly ForwardIdentity[], problems: () => Problem[], migrating: boolean): Problem[] {
  const standing = new Set(before.map(f => f.identity));
  const fresh = after.filter(f => !standing.has(f.identity));
  if (!fresh.length) return [];
  const all = problems();
  const at = (join: string, subject?: string): string => `${join}|${subject ?? ''}`;
  const byProblem = new Map<string, string[]>();
  for (const f of fresh) pushTo(byProblem, at(f.join, f.subject), f.what);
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
  const byKey = new Map<string, Problem>();
  const push = (p: Problem) => {
    const k = `${p.code}|${p.join ?? ''}|${p.message.replace(/\(occ_[0-9a-f]+\)/g, '').replace(/ (in|at) [A-Z][\w]* \d+x\d+x\d+/g, '')}`;
    const prior = byKey.get(k);
    if (prior) {
      if (p.sample && prior.sample && !prior.sample.split(', ').includes(p.sample)) prior.sample += ', ' + p.sample;
      return;
    }
    byKey.set(k, { ...p });
  };
  model.problems.forEach(push);
  for (const b of model.samples) b.problems.forEach(push);
  return [...byKey.values()];
}

function samplesOf(project: Project, wanted: unknown): Sample[] {
  try { return pickSamples(project, wanted); } catch (error) {
    if (error instanceof Unevaluated) refuse('UNEVALUATED', error.message, { alternatives: [...(project.evaluator ? [`evaluate it first: {"op": "evaluate", "config": ${JSON.stringify(error.params)}} (minutes, once)`] : []), ...error.nearest.map(label => `config: "${label}"`)] });
    refuse('UNKNOWN_CONFIG', errMsg(error), { alternatives: project.samples.slice(0, 8).map(s => `config: "${s.label}"`) });
  }
}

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

export interface Checked {
  model: GraphModel;
  problems: Problem[];
  errors: Problem[];
  warnings: Problem[];
  raw: Problem[];
  kept: { invariants?: ReturnType<typeof modelInvariants> }
}
let lastChecked: { dataset: string; content: string; directional: string; text: string; base: MechanicsModel; own: Problem[]; kept: Checked['kept']; graph: Graph; checked: Checked } | null = null;
const mechanicalKey = (graph: Graph): string => JSON.stringify([physicalOf(resolveMechanics(graph).graph), graph.presentation?.chapterOrder ?? null, Object.entries(graph.presentation?.steps ?? {}).flatMap(([id, s]) => s.continues ? [[id, s.continues]] : [])]);
function finishChecked(base: MechanicsModel, own: Problem[], kept: Checked['kept'], graph: Graph): Checked {
  const model = finishModel(base, graph);
  const cameraProblems = presentationProblems(model.graph, groundFacesOf(model));
  const problems = [...own, ...graphProblems(model), ...cameraProblems];
  const raw = [...own, ...model.problems, ...model.samples.flatMap(sm => sm.problems), ...cameraProblems].filter(p => !p.warning);
  return { model, problems, errors: problems.filter(p => !p.warning), warnings: problems.filter(p => p.warning), raw, kept };
}
const cloneChecked = (checked: Checked): Checked => ({ ...checked, problems: [...checked.problems], errors: [...checked.errors], warnings: [...checked.warnings], raw: [...checked.raw] });

function cachedCheckedOf(project: Project, graph: Graph, text = mechanicalKey(graph)): Checked | null {
  if (!lastChecked || lastChecked.dataset !== project.dataset || lastChecked.content !== project.contentHash || lastChecked.directional !== (project.directionalHash ?? '') || lastChecked.text !== text) return null;
  if (lastChecked.graph !== graph) {
    lastChecked.graph = graph;
    lastChecked.checked = finishChecked(lastChecked.base, lastChecked.own, lastChecked.kept, graph);
  }
  return cloneChecked(lastChecked.checked);
}
export function checkGraph(project: Project, graph: Graph): Checked {
  const text = mechanicalKey(graph), hit = cachedCheckedOf(project, graph, text);
  if (hit) return hit;
  lastChecked = null;
  checkCounters.fresh++;
  const base = sharingParts(() => buildMechanics(project, graph), occTable(project));
  const own = [...unknownParts(project, graph), ...omittedInUse(base.model)];
  const kept: Checked['kept'] = {};
  const checked = finishChecked(base, own, kept, graph);
  lastChecked = { dataset: project.dataset, content: project.contentHash, directional: project.directionalHash ?? '', text, base, own, kept, graph, checked };
  return cloneChecked(checked);
}
export const checkCounters = { fresh: 0 };

function scopedCheckGraph(project: Project, graph: Graph, scope: AuthoringScope, exact = false): Checked {
  if (scope.mode === 'full') return checkGraph(project, graph);
  const keep = (p: Problem): boolean => !p.join || scope.joins.has(p.join);
  const hit = exact ? null : cachedCheckedOf(project, graph);
  if (hit) return filterChecked(hit, keep);
  if (scope.samples.length >= guideSamples(project, graph.covers).length) return filterChecked(checkGraph(project, graph), keep);
  const base = sharingParts(() => buildMechanics(project, graph, scope.samples), occTable(project));
  return filterChecked(finishChecked(base, [...unknownParts(project, graph, scope.samples, scope.joins), ...omittedInUse(base.model)], {}, graph), keep);
}

const patchDepsOf = (project: Project): PatchDeps => ({
  checkSamples(graph, samples, joins, shared) {
    const text = mechanicalKey(graph);
    const base = shared && shared.text === text ? shared.base : sharingParts(() => buildMechanics(project, graph, samples), occTable(project));
    return { checked: finishChecked(base, [...unknownParts(project, graph, samples, joins), ...omittedInUse(base.model)], {}, graph), base, text };
  },
  validateSequence,
});

type BaselineUse = 'verify' | 'build' | 'compile';
function buildCacheScope(project: Project, dataset: string, graph: Graph, requested: ReturnType<typeof parseScope>, allSamples: readonly Sample[], source: PatchSequenceSource = 'served'): AuthoringScope | null {
  const valid = validPatchCache(project, dataset, graph, storedGraphSha(dataset), allSamples, source);
  if (source === 'store' && valid?.beforeGraph.rev === graph.rev) return null;
  return valid ? computeSpatialScope(project, valid.beforeGraph, graph, { requested, reason: 'build-cache-impact' }) : null;
}

function resolveBaselineScope(project: Project, dataset: string, graph: Graph, req: Request, use: BaselineUse = 'verify'): AuthoringScope {
  const requested = parseScope(req['scope']);
  const full = (reason: string): AuthoringScope => computeSpatialScope(project, null, graph, { requested: 'full', reason });
  if (requested === 'full') return full('explicit-full');
  const allSamples = guideSamples(project, graph.covers);
  if (use === 'build' || use === 'compile') {
    const cached = buildCacheScope(project, dataset, graph, requested, allSamples, use === 'compile' ? 'store' : 'served');
    if (cached) return cached;
  }
  const baseline = readScopeBaseline(dataset);
  if (!baseline) return full('no-baseline');
  if (baseline.hasGlobalFailure) return full('open-global-failure');
  const nonMatrixChanged = baseline.nonMatrixContentHash !== undefined && project.nonMatrixContentHash !== undefined ? baseline.nonMatrixContentHash !== project.nonMatrixContentHash : baseline.contentHash !== project.contentHash;
  if (nonMatrixChanged || baseline.directionalHash !== (project.directionalHash ?? '') || (baseline.proofInputIdentity && baseline.proofInputIdentity !== proofInputIdentity(project, true))) return full('project-inputs-changed');
  const currentSha = storedGraphSha(dataset);
  if (baseline.rev === graph.rev && baseline.graphSha && currentSha && baseline.graphSha !== currentSha) return full('graph-rewritten-same-rev');
  const before = baseline.rev === graph.rev ? { graph, sha256: currentSha } : graphAt(dataset, graph, baseline.rev);
  if (!before) return full('baseline-rev-unavailable');
  if (baseline.graphSha && before.sha256 && baseline.graphSha !== before.sha256) return full('baseline-graph-mismatch');
  const { newSamples, newParts, changedSamples, removedSamples, hasUnscopedNewSample } = diffBaselineSamples(project, baseline, allSamples, project.samples);
  if (removedSamples.size) return full('samples-removed');
  if (changedSamples.size) return full('samples-changed');
  if (baseline.contentHash !== project.contentHash && !newSamples.size) return full('matrix-changed');
  if (newSamples.size && (!newParts.size || hasUnscopedNewSample)) return full('new-samples-unscoped');
  const known = new Set(graph.joins.map(j => j.id));
  const open = (baseline.openFailureJoins ?? []).filter(id => known.has(id));
  return computeSpatialScope(project, before.graph, graph, {
    requested,
    seedJoins: open,
    seedParts: newParts,
    newSampleKeys: newSamples,
    forceFamilies: baseline.openFailureFamilies ?? [],
    forceSamples: baseline.openFailureSamples ?? [],
    reason: newSamples.size ? 'config-and-graph-impact' : open.length ? 'open-failures-and-graph-impact' : 'spatial-impact',
  });
}

const gateScopeOf = (scope?: AuthoringScope): GateScope | undefined =>
  scope?.mode === 'scoped' ? { onlyJoins: scope.joins, onlySamples: new Set(scope.samples.map(s => s.key)) } : undefined;

function filterInvariants(report: InvariantReport, scope: AuthoringScope): InvariantReport {
  if (scope.mode !== 'scoped') return report;
  const keep = (v: Violation): boolean => !v.join || scope.joins.has(v.join);
  const violations = report.violations.filter(keep);
  const information = report.information.filter(keep);
  const invariants = Object.fromEntries(([1, 2, 3, 4, 5, 6] as const).map(n => {
    const vc = violations.filter(x => x.invariant === n).length;
    return [n, { ok: vc === 0, violations: vc, information: information.filter(x => x.invariant === n).length }];
  })) as InvariantReport['invariants'];
  return { ...report, ok: violations.length === 0, invariants, violations, information };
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

function resolveResultName(graph: Graph, name: string, model: GraphModel | null): string | Problem {
  if (graph.joins.some(j => j.id === name) || restJoinOf(graph)?.id === name) return name;
  const named = graph.joins.filter(j => j.name === name || (model && model.samples.some(b => b.nodes.get(j.id)?.label === name)));
  if (!named.length) return { code: 'UNKNOWN_RESULT', message: `no join or branch is called ${name}`, alternatives: [...new Set(graph.joins.map(j => j.name).filter((n): n is string => !!n))].slice(0, 8) };
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const seen = new Set<string>();
  const uses = structure(graph).uses;
  let tip = named[named.length - 1]?.id ?? name;
  for (; ;) {
    const next = (uses.get(tip) ?? []).find(u => u.role === 'base' && continues(byId.get(u.join) as Join) === tip);
    if (!next || seen.has(next.join)) break;
    seen.add(tip);
    tip = next.join;
  }
  return tip;
}
function resolveResult(graph: Graph, value: string, model: GraphModel | null, joinId: string): string {
  const found = resolveResultName(graph, value, model);
  if (typeof found !== 'string') throw new Refused([{ ...found, join: joinId }]);
  return found;
}
const resolveRef = (graph: Graph, ref: Ref, model: GraphModel | null, joinId: string): Ref => 'result' in ref ? { ...ref, result: resolveResult(graph, ref.result, model, joinId) } : ref;

function canonicalJoin(graph: Graph, raw: unknown, model: GraphModel | null, id?: string): Join {
  const join = withProblems(problems => normalizeJoin(raw, problems));
  if (!join) throw new Refused([]);
  join.id = id ?? (join.id || nextJoinId(graph));
  if (join.base) join.base = resolveRef(graph, join.base, model, join.id);
  for (const input of join.inputs ?? []) if (input.result !== undefined) input.result = resolveResult(graph, input.result, model, join.id);
  return join;
}

function stepPresentation(graph: Graph, id: string, change: (step: StepPresentation) => void, model: GraphModel | null): Graph {
  const step: StepPresentation = structuredClone(presentationOf(graph, id));
  change(step);
  const fix = (ref: Ref): Ref => resolveRef(graph, ref, model, id);
  if (step.camera?.focus) step.camera.focus = step.camera.focus.map(fix);
  if (step.camera?.cover?.focus) step.camera.cover.focus = step.camera.cover.focus.map(fix);
  for (const head of Object.values(step.camera?.heads ?? {})) if (head.focus) head.focus = head.focus.map(fix);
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

function runOpSequence(graph: Graph, ops: unknown, model: GraphModel | null, opts: { prefix: string; allowBatch: boolean; emptyMessage: string; badOpMessage: (i: number) => string; copy?: CopyOffence[] | undefined }): { graph: Graph; touched: string[]; presentation: string[]; promotions: Json[] } {
  if (!Array.isArray(ops) || !ops.length) refuse('BAD_SHAPE', opts.emptyMessage);
  let cur = graph;
  const touched: string[] = [];
  const presentation: string[] = [];
  const promotions: Json[] = [];
  ops.forEach((sub, i) => {
    const subOp = isRecord(sub) ? String(sub['op']) : '';
    if (!WRITE_OPS.has(subOp) || (!opts.allowBatch && subOp === 'batch')) refuse('BAD_SHAPE', opts.badOpMessage(i));
    try {
      const offences: CopyOffence[] = [];
      const r = applyOp(cur, sub as Request, model, opts.copy && offences);
      opts.copy?.push(...offences.map(p => ({ ...p, message: `${opts.prefix} op ${i}: ${p.message}` })));
      cur = r.graph;
      touched.push(...r.touched);
      presentation.push(...(r.presentation ?? []));
      if (r.promotion) promotions.push({ op: i, ...r.promotion });
    } catch (error) {
      if (error instanceof Refused) throw new Refused(error.problems.map(p => ({ ...p, message: `${opts.prefix} op ${i}: ${p.message}` })));
      throw error;
    }
  });
  return { graph: cur, touched, presentation, promotions };
}

function applyOp(graph: Graph, op: Request, model: GraphModel | null, copy?: CopyOffence[]): { graph: Graph; touched: string[]; presentation?: string[]; promotion?: Json } {
  if (model && copy) {
    if (op.op !== 'batch') copy.push(...authoredCopyOffences(op, model.project, graph, model));
  }
  else if (model) assertAuthoredCopy(op, model.project, graph, model);
  const next: Graph = structuredClone(graph);
  const find = (id: unknown): number => {
    const index = next.joins.findIndex(j => j.id === id);
    if (index < 0) throw new Refused([unknownJoin(next, String(id), String(op.op))]);
    return index;
  };
  const joinId = (id: unknown): string => must(next.joins[find(id)], 'join').id;
  const preserve = (g: Graph): void => preserveIntent(graph, g, op['replaceIntent'] === true);
  switch (op.op) {
    case 'add': {
      const join = canonicalJoin(next, op['join'], model);
      if (next.joins.some(j => j.id === join.id)) refuse('DUPLICATE_ID', `a join ${join.id} already exists`, { alternatives: [nextJoinId(next)] });
      next.joins.push(join);
      return { graph: next, touched: [join.id] };
    }
    case 'edit': {
      const index = find(op['id']);
      const current = next.joins[index] as Join;
      const set = op['set'];
      if (!set || typeof set !== 'object') refuse('BAD_SHAPE', 'edit needs set: {field: value} (null removes a field)');
      if (Object.hasOwn(set, 'id')) refuse('BAD_SHAPE', 'a join id never changes');
      const merged: Json = { ...current };
      mergePatch(merged, set as Json);
      next.joins[index] = canonicalJoin(next, merged, model, current.id);
      preserve(next);
      return { graph: next, touched: [current.id] };
    }
    case 'delete': {
      const index = find(op['id']), id = (next.joins[index] as Join).id;
      const users = [...next.joins.filter(j => resultUses(j).some(u => u.result === id) || (typeof j.walk === 'object' && j.walk.after === id)).map(u => u.id),
      ...presentationReferences(next).filter(r => r.join === id && r.from !== `presentation.steps.${id}`).map(r => r.from)];
      if (users.length) refuse('RESULT_IN_USE', `the result of ${id} is used by ${users.join(', ')}`, { join: id, alternatives: [`delete or edit ${users.join(', ')} first`] });
      next.joins.splice(index, 1);
      if (next.presentation.steps?.[id]) {
        const steps = { ...next.presentation.steps };
        delete steps[id];
        next.presentation = { ...next.presentation, steps };
      }
      preserve(next);
      return { graph: next, touched: [id] };
    }
    case 'move': {
      const index = find(op['id']);
      const join = next.joins[index] as Join;
      const after = String(op['after'] ?? '');
      const oldBase = continues(join);
      if (restJoinOf(next)?.id !== after) find(after);
      if (after === join.id) refuse('CYCLE', 'a join cannot follow itself', { join: join.id });
      const relink = (j: Join, to: string): void => {
        if (j.base && 'result' in j.base) j.base = { ...j.base, result: to };
      };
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
        refuse('NOT_IN_CHAIN', branch ? `${join.id} starts a branch from its base part, so it has no place in a chain to move` : `${join.id} is a ${join.verb}: it has no base, so it is in no unit's chain`,
          { join: join.id, alternatives: branch ? [`to continue the unit ${after} leaves, edit its base to {result: "${after}"} (its base part then arrives as an input) and the base of the join that continued ${after} to {result: "${join.id}"}`] : [] });
      }
      const successor = next.joins.find(j => continues(j) === join.id);
      const newSuccessor = next.joins.find(j => j !== join && continues(j) === after);
      if (successor) relink(successor, oldBase);
      relink(join, after);
      if (newSuccessor) relink(newSuccessor, join.id);
      return { graph: next, touched: [join.id, ...(successor ? [successor.id] : []), ...(newSuccessor ? [newSuccessor.id] : [])] };
    }
    case 'set-text':
    case 'set-narration': {
      const id = joinId(op['id']);
      const patch: Json = {};
      const keys = op.op === 'set-text' ? ['title', 'copies', 'body', 'heads', 'classes'] as const : ['phase', 'continues'] as const;
      return {
        graph: withProblems(problems => stepPresentation(next, id, step => {
          for (const key of keys) if (op[key] !== undefined) {
            if (op[key] === null) delete step[key];
            else patch[key] = key === 'title' || key === 'copies' || key === 'body' ? String(op[key]) : op[key];
          }
          Object.assign(step, normalizeStepPresentation(patch, id, problems));
        }, model)), touched: [], presentation: [id]
      };
    }
    case 'set-camera': {
      const id = joinId(op['id']), camera = withProblems(problems => {
        const normalized = op['camera'] === null ? null : normalizeCamera(op['camera'], id, problems);
        return normalized && !problems.length ? writtenCamera(normalized, id, problems) : normalized;
      });
      const inherited = cameraOwnsView(camera ?? undefined) ? inheritedCameraProblem(next, id) : null;
      if (inherited) throw new Refused([inherited]);
      const graph2 = stepPresentation(next, id, step => {
        if (camera === null) delete step.camera;
        else step.camera = camera;
      }, model);
      preserve(graph2);
      return { graph: graph2, touched: [], presentation: [id] };
    }
    case 'set-teaching': {
      const id = joinId(op['id']);
      return {
        graph: withProblems(problems => stepPresentation(next, id, step => {
          if (op['teaching'] === null) delete step.teaching;
          else {
            const t = normalizeTeaching(op['teaching'], id, problems);
            if (t) step.teaching = t;
          }
        }, model)), touched: [], presentation: [id]
      };
    }
    case 'set-label': {
      const id = joinId(op['id']);
      const input = labelKey(op['input']);
      const text = op['label'];
      if (input === null) refuse('BAD_SHAPE', 'set-label needs input: an input index, motion, batch:n or concurrent:n, and label: 1 to 60 characters, empty for motion, or null', { join: id });
      const checked = text === null ? null : withProblems(problems => normalizeStepPresentation({ labels: { [input]: text } }, id, problems).labels?.[input]);
      return {
        graph: stepPresentation(next, id, step => {
          const labels = { ...(step.labels ?? {}) };
          if (checked == null) delete labels[input]; else labels[input] = checked;
          if (Object.keys(labels).length) step.labels = labels; else delete step.labels;
        }, model), touched: [], presentation: [id]
      };
    }
    case 'set-presentation': {
      const value = op['presentation'];
      if (!isRecord(value) || Object.keys(value).some(k => !['title', 'home', 'chapters', 'chapterOrder', 'openUnits', 'steps'].includes(k))) refuse('BAD_SHAPE', 'set-presentation needs presentation: {title?, home?, chapters?, chapterOrder?: [chapter names], openUnits?: true, steps?: {join: {spacing?, layout?}}} (null removes one). A step\'s own presentation has its own operation: set-text for its titles, set-camera for its camera, set-teaching for its batches');
      const { steps, ...guide } = value, stepped: string[] = [];
      let graph2: Graph = next;
      const presentation = withProblems(problems => {
        if (steps !== undefined) {
          if (!isRecord(steps) || Object.values(steps).some(s => !isRecord(s) || Object.keys(s).some(k => k !== 'spacing' && k !== 'layout'))) refuse('BAD_SHAPE', 'presentation.steps is {join id: {spacing?, layout?}}: the gap between the copies its copies step lays out, in mm or {var: name}, null to remove');
          for (const [id, step] of Object.entries(steps)) {
            find(id);
            for (const field of ['spacing', 'layout'] as const) if (Object.hasOwn(step as Json, field)) {
              const v = (step as Json)[field];
              const checked = v === null ? {} : normalizeStepPresentation({ [field]: v }, id, problems);
              graph2 = stepPresentation(graph2, id, s => {
                if (v === null) delete s[field];
                else if (field === 'spacing' && checked.spacing !== undefined) s.spacing = checked.spacing;
                else if (field === 'layout' && checked.layout) s.layout = checked.layout;
              }, model);
            }
            stepped.push(id);
          }
        }
        const merged: Json = { ...graph2.presentation }, written = guide['chapters'];
        mergePatch(merged, guide, 'chapters');
        if (written === null) delete merged['chapters'];
        if (written !== undefined && written !== null) {
          if (!isRecord(written)) refuse('BAD_SHAPE', 'presentation.chapters is {chapter name: {camera?, cover?} or null}: the chapters it names change, the rest stay, and null removes one (chapters: null removes them all)');
          const chapters: Json = { ...((graph2.presentation.chapters ?? {}) as Json) };
          for (const [name, pref] of Object.entries(written)) {
            if (pref === null) delete chapters[name];
            else if (!isRecord(pref)) chapters[name] = pref;
            else {
              const entry: Json = { ...((chapters[name] ?? {}) as Json) };
              mergePatch(entry, pref);
              chapters[name] = entry;
            }
          }
          merged['chapters'] = chapters;
        }
        const norm = normalizePresentation(merged, problems);
        if (isRecord(written) && !problems.length) for (const [chapter, pref] of Object.entries(norm.chapters ?? {})) if (pref.camera && (written[chapter] as Json | null | undefined)?.['camera']) pref.camera = writtenCamera(pref.camera, undefined, problems, `chapters.${chapter}.camera`);
        return norm;
      });
      graph2 = { ...graph2, presentation };
      preserve(graph2);
      return { graph: graph2, touched: [], presentation: [...['title', 'home', 'chapters', 'chapterOrder', 'openUnits'].filter(k => k in guide), ...stepped] };
    }
    case 'set-position': {
      const name = String(op['name'] ?? '');
      if (!/^[\w .()-]{1,60}$/.test(name)) refuse('BAD_SHAPE', 'a position name is 1 to 60 letters, digits, spaces or ._()-');
      const usedBy = (): string[] => next.joins.filter(j => JSON.stringify(j).includes(`"position":"${name}"`)).map(j => j.id);
      if (op['selector'] === null) {
        const users = usedBy();
        if (users.length) refuse('POSITION_IN_USE', `position ${name} is used by ${users.join(', ')}`);
        delete next.positions[name];
        return { graph: next, touched: [] };
      }
      const sel = withProblems(problems => normalizeSelector(op['selector'], `position ${name}`, problems));
      if (!sel) throw new Refused([]);
      if (sel.position) refuse('BAD_SHAPE', 'a position is defined by name, in or occ, not by another position');
      next.positions[name] = sel;
      return { graph: next, touched: usedBy() };
    }
    case 'set-covers': {
      if (op['covers'] === null) {
        delete next.covers;
        return { graph: next, touched: [] };
      }
      const covers = withProblems(problems => {
        const norm = normalizeCovers(op['covers'], problems);
        if (!norm || !model) return norm;
        const axes = model.project.space.axes;
        const stored = model.project.samples.filter(s => s.stored);
        for (const entry of norm) {
          for (const [id, value] of Object.entries(entry)) {
            const axis = axes.find(a => a.id === id);
            if (!axis) problems.push({ code: 'BAD_SHAPE', message: `covers: ${id} is not a family of ${next.dataset} (families: ${axes.map(a => a.id).join(', ')})` });
            else if (!axis.values.includes(value)) problems.push({ code: 'BAD_SHAPE', message: `covers: ${id} is one of ${axis.values.join(', ')}, not ${value}` });
          }
          if (!problems.length && !stored.some(s => covered([entry], s))) problems.push({ code: 'UNKNOWN_CONFIG', message: `covers: no stored configuration of ${next.dataset} has ${JSON.stringify(entry)}` });
        }
        return norm;
      });
      if (covers) next.covers = covers;
      return { graph: next, touched: [] };
    }
    case 'set-acceptance': {
      const name = typeof op['name'] === 'string' ? op['name'].trim() : '';
      const held = next.acceptances ?? [];
      const wide = withProblems(problems => op['acceptance'] === null ? null : normalizeProjectAcceptance(name, op['acceptance'], problems));
      const named = held.some(a => a.name === name);
      if (!wide && !named) refuse('BAD_SHAPE', `set-acceptance: no project-wide acceptance ${name || 'of that name'} to remove (the graph has: ${held.map(a => a.name).join(', ') || 'none'})`);
      const acceptances = !wide ? held.filter(a => a.name !== name)
        : named ? held.map(a => a.name === name ? wide : a)
        : [...held, wide];
      const graph2: Graph = { ...next, acceptances };
      if (!acceptances.length) delete graph2.acceptances;
      preserve(graph2);
      return { graph: graph2, touched: [] };
    }
    case 'set-var': {
      const name = String(op['name'] ?? '');
      const users = (g: Graph) => referencesOf(g).filter(r => r.name === name);
      if (op['value'] === null) {
        if (users(next).length) refuse('VAR_IN_USE', `${name} is used by ${users(next).map(u => `${u.join} ${u.path}`).join(', ')}`, { alternatives: ['point those fields at a literal or another value first'] });
        if (!next.vars?.[name]) refuse('UNKNOWN_VAR', `no shared value ${name}`);
        const vars = { ...next.vars };
        delete vars[name];
        const graph2: Graph = { ...next, vars };
        if (!Object.keys(vars).length) delete graph2.vars;
        preserve(graph2);
        return { graph: graph2, touched: [] };
      }
      const value = withProblems(problems => normalizeVar({ type: op['type'], value: op['value'], why: op['why'], ...(op['from'] !== undefined ? { from: op['from'] } : {}) }, name, problems));
      if (!value) throw new Refused([]);
      if (value.from !== undefined) find(value.from);
      const existing = next.vars?.[name];
      if (existing && existing.type !== value.type && users(next).length) refuse('VAR_IN_USE', `${name} is a ${existing.type} its users read: a value of another type is another name`);
      let promotion: Json | undefined, rebind: 'view' | 'zoom' | undefined;
      if ((value.type === 'view' || value.type === 'zoom') && value.from !== undefined) {
        const exemplar = next.joins.find(j => j.id === value.from);
        const own = exemplar ? resolvedCamera(cameraOf(next, exemplar)) : undefined;
        const given = String(value.value);
        const local = value.type === 'view' && model ? localView(checkGraph(model.project, next).model, value.from, given) : null;
        if (value.type === 'view' && local) value.value = local.value;
        const exact = value.type === 'zoom' ? own?.zoom === value.value : !!local?.exact && typeof own?.view === 'string' && JSON.stringify(gizmoView(own.view)) === JSON.stringify(gizmoView(given));
        if (exact) rebind = value.type;
        promotion = exact ? { exemplar: value.from, rebound: `camera.${value.type}` }
          : { exemplar: value.from, rebound: false, why: (value.type === 'view' ? own?.view : own?.zoom) === undefined ? `${value.from} authors no camera.${value.type}: it carries on the one before it, and a reference would pin it (its later heads can change), so pin it with set-camera first, then promote` : value.type === 'view' && !local ? `no gizmo view names it in the frame of ${value.from}'s receiving part, so it is kept as given and read in each receiver's frame` : `it does not resolve back to ${value.from}'s own camera.${value.type}` };
      }
      let graph2: Graph = { ...next, vars: { ...next.vars, [name]: value } };
      if (rebind && value.from !== undefined) {
        const field = rebind;
        graph2 = stepPresentation(graph2, value.from, step => {
          step.camera = { ...step.camera, [field]: { var: name } };
        }, model);
      }
      preserve(graph2);
      const u = users(graph2);
      return { graph: graph2, touched: [...new Set(u.filter(r => r.scope === 'join').map(r => r.join))], presentation: [...new Set(u.filter(r => r.scope === 'presentation').map(r => r.join))], ...(promotion ? { promotion } : {}) };
    }
    case 'batch': {
      const r = runOpSequence(next, op['ops'], model, { prefix: 'batch', allowBatch: false, emptyMessage: 'batch needs ops: [write requests]', badOpMessage: i => `batch op ${i} is not a write (${[...WRITE_OPS].filter(o => o !== 'batch').join(', ')})`, copy });
      return { graph: r.graph, touched: r.touched, presentation: r.presentation, ...(r.promotions.length ? { promotion: r.promotions.length === 1 ? r.promotions[0] as Json : { batch: r.promotions } } : {}) };
    }
    default: refuse('UNKNOWN_OP', `unknown op ${op.op}`, { alternatives: [...OPS.read, ...OPS.write] });
  }
}

const takenByJoin = (b: SampleModel, id: string): boolean => {
  const owner = b.owner.get(id);
  return !!owner && !isRest(b.nodes.get(owner.join)?.join);
};
function sampleSummary(model: GraphModel, b: SampleModel): Json {
  let owned = 0, omitted = 0;
  for (const id of b.sample.occIds) {
    if (takenByJoin(b, id)) owned++;
    else if (model.project.omitted.has(id)) omitted++;
  }
  return { sample: b.sample.label, family: familyLabel(b.sample.family), parts: b.sample.occIds.size, covered: owned + omitted, missing: b.sample.occIds.size - owned - omitted, omitted, joinsPresent: model.walk.filter(id => b.nodes.get(id)?.exists).length };
}
const familySummaries = (model: GraphModel, extra: (b: SampleModel) => Json = () => ({})): Json[] =>
  [...new Set(model.samples.map(b => b.sample.family))].map(family => ({ family: familyLabel(family), samples: model.samples.filter(b => b.sample.family === family).map(b => ({ ...sampleSummary(model, b), ...extra(b) })) }));
function missingParts(project: Project, b: SampleModel, limit = 40): Json[] {
  const counts = new Map<string, { n: number; example: string }>();
  for (const id of b.sample.occIds) {
    if (takenByJoin(b, id) || project.omitted.has(id)) continue;
    const occ = project.occ.get(id);
    if (!occ) continue;
    const k = `${occ.name} in ${occScope(occ.path)}`, prior = counts.get(k);
    counts.set(k, { n: (prior?.n ?? 0) + 1, example: prior?.example ?? id });
  }
  return [...counts].sort((a, b2) => b2[1].n - a[1].n).slice(0, limit).map(([k, v]) => ({ parts: k, count: v.n, example: v.example }));
}
async function brief(project: Project, graph: Graph, req: Request, t: Record<string, number>): Promise<Json> {
  let id = String(req['join'] ?? '');
  let target = id && restJoinOf(graph)?.id === id ? withRestWritten(graph) : graph;
  if (req['join'] && typeof req['join'] === 'object') {
    const t0 = clock();
    target = { ...graph, joins: [...graph.joins, canonicalJoin(graph, req['join'], checkGraph(project, graph).model, 'proposed')] };
    id = 'proposed';
    t['normalize'] = ms(t0);
  } else if (!target.joins.some(j => j.id === id)) throw new Refused([unknownJoin(graph, id, 'brief')]);
  const t1 = clock();
  const checked = checkGraph(project, target);
  const out: Json[] = [];
  t['model'] = ms(t1);
  for (const b of modelsAt(checked.model.samples, samplesOf(project, req['config']))) {
    const node = b.nodes.get(id);
    if (!node?.exists) {
      out.push({ sample: b.sample.label, exists: false });
      continue;
    }
    const instances: Json[] = [], involved = new Set<string>();
    for (const inst of node.instances) {
      const present = b.present.get(`${id}|${inst.id}`) ?? new Set<string>();
      const frame = b.frames.get(inst.id);
      const byName = new Map<string, string[]>();
      for (const p of [...inst.startParts, ...inst.arrivals.flatMap(a => a.occ)]) involved.add(p);
      for (const p of inst.partsAfter) pushTo(byName, occName(project, p), p);
      instances.push({
        id: inst.id, frame: frame?.kind ?? 'seat', ...(frame?.kind === 'bench' ? { benchOffset: roundVec(frame.offset ?? [0, 0, 0], 1) } : {}),
        base: partsText(project, [...inst.startParts, ...inst.baseParts]).slice(0, 400), present: { count: present.size, parts: partsText(project, present).slice(0, 600) },
        arrivals: inst.arrivals.map(a => ({ input: a.input, kind: a.kind, parts: partsText(project, a.occ), count: a.occ.length, occ: [...a.occ], ...(a.dir ? { dir: dirText(a.dir) } : {}), distance: round(a.distance, 1), order: a.order, ...(a.unit ? { unit: a.unit } : {}), ...(a.screw ? { screw: true } : {}) })),
        members: { count: inst.partsAfter.length, occ: [...inst.partsAfter], inherited: [...new Set([...inst.startParts, ...inst.baseParts])], added: [...new Set(inst.arrivals.flatMap(a => a.occ))], byName: [...byName].map(([name, occ]) => ({ name, count: occ.length, occ })) },
      });
    }
    const facts: Json[] = [];
    const byName = new Map<string, string[]>();
    const connections: Json[] = [];
    const seenC = new Set<string>();
    for (const p of involved) {
      const occ = project.occ.get(p);
      if (occ) pushTo(byName, occ.name, p);
    }
    for (const [name, ids] of byName) {
      const occ = project.occ.get(ids[0] ?? ''), at = b.sample.seat(ids[0] ?? '');
      if (!occ || !at) continue;
      facts.push({
        name, count: ids.length, size: roundVec(boxSize(at.box), 1),
        ...(at.fastener ? { fastener: { axis: dirText(at.fastener.axis), head: at.fastener.head ? dirText(at.fastener.head) : null, ...(at.fastener.inferredHead ? { inferredHead: dirText(at.fastener.inferredHead), headFrom: at.fastener.headFrom } : {}) } } : {}),
        ...(occ.deflection ? { deflects: occ.deflection } : {}), seats: ids.slice(0, 8).map(i => roundVec(b.sample.seat(i)?.center ?? [0, 0, 0], 1)),
      });
    }
    for (const p of involved) for (const c of project.connectionsOf.get(p) ?? []) if (!seenC.has(c.id)) {
      seenC.add(c.id);
      if (connections.length < 24) connections.push({ id: c.id, status: c.status, pattern: c.pattern, members: c.members.map(m => ({ name: project.occ.get(m.occId)?.name, role: m.role, occ: m.occId, joinedIn: b.owner.get(m.occId)?.join ?? null })) });
    }
    const entry: Json = {
      sample: b.sample.label, family: familyLabel(b.sample.family), exists: true, label: node.label, chapter: node.chapter, instances, facts, connections, connectionCount: seenC.size, suggest: suggestions(project, b, id),
      copies: {
        classes: b.copies.classes.get(id) ?? [],
        instances: node.instances.flatMap(inst => {
          const w = b.copies.instances.get(instanceKey(id, inst.id));
          return w ? [{ instance: inst.id, of: w.of, parts: w.mapping.size }] : [];
        }),
        attachments: node.instances.flatMap(inst => [...new Set(inst.arrivals.map(a => a.order))].flatMap(order => {
          const w = b.copies.windows.get(windowKey(id, inst.id, order));
          return w ? [{ instance: inst.id, window: order, of: w.of, parts: w.mapping.size }] : [];
        })),
      },
    };
    if (req['geometry'] === true) {
      const t2 = clock();
      entry['freeDirections'] = await freeDirections(project, b, id, { timeoutMs: Number(req['timeoutMs'] ?? 300000), bench: req['bench'] === true });
      t[`freeDirections:${b.sample.label}`] = ms(t2);
    }
    out.push(entry);
  }
  const refs = referencesOf(target);
  const vars = refs.filter(r => r.join === id).map(r => ({ field: r.path, var: r.name, users: refs.filter(x => x.name === r.name).length }));
  return { join: structuredClone(target.joins.find(j => j.id === id) as Join) as unknown as Json, samples: out, problems: checked.problems.filter(p => p.join === id), ...(vars.length ? { vars } : {}), ...(id !== 'proposed' ? { proof: proofSummary(project, checked, id) } : {}) };
}

function joinsNamed(graph: Graph, model: GraphModel | null, req: Request, op: string, single = false): string[] {
  if (!single && typeof req['chapter'] === 'string') {
    const m = must(model, 'model');
    const ids = m.walk.filter(id => m.chapterOf.get(id) === req['chapter']);
    if (!ids.length) refuse('UNKNOWN_CHAPTER', `no join is in chapter ${req['chapter']}`, { alternatives: [...new Set(m.chapterOf.values())].filter(c => c).map(String) });
    return ids;
  }
  if (single && req['chapter'] !== undefined && req['id'] === undefined && req['ids'] === undefined) refuse('BAD_SHAPE', `${op === 'camera' ? 'camera mode "motion"' : op} takes one join id, not chapter: use camera mode "shots" or "data" for a chapter`, { alternatives: ['{"op": "camera", "mode": "shots", "dataset": "<dataset>", "chapter": "<chapter>"}', '{"op": "camera", "mode": "data", "dataset": "<dataset>", "chapter": "<chapter>"}'] });
  const ids = Array.isArray(req['ids']) ? (req['ids'] as unknown[]).map(String) : req['id'] !== undefined ? [String(req['id'])] : [];
  if (!ids.length) refuse('UNKNOWN_JOIN', single ? 'no join named' : `${op} names ids: [join ids], or chapter`);
  if (single && ids.length > 1) refuse('BAD_SHAPE', `${op} takes one join id, got ${ids.length} (${ids.slice(0, 6).join(', ')}): use camera mode "shots" or "data" for multiple joins`, { alternatives: ['{"op": "camera", "mode": "shots", "dataset": "<dataset>", "ids": [...]}', `call ${op} with one id at a time`] });
  const unknown = ids.filter(id => !graph.joins.some(j => j.id === id));
  if (unknown.length) throw new Refused(unknown.map(id => unknownJoin(graph, id, op)));
  return ids;
}

const kindOf = (name: string): string => name.replace(/:\d+$/, '').replace(/\s*\(\d+\)$/, '').replace(/(?<!\d)\d{3}(?=mm|_|$)/g, '*');

export function inventoryOf(project: Project, samples: readonly Sample[], filter?: string): Json[] {
  const hardware = hardwareOf(project);
  const kinds = new Map<string, { each: Map<string, { count: number; hardware: boolean }>; perConfiguration: Record<string, number>; named: Map<string, string[]> }>();
  for (const sample of samples) {
    const groups = new Map<string, string[]>();
    for (const id of sample.occIds) {
      const occ = project.occ.get(id);
      if (occ && occ.path.length > 1) pushTo(groups, occ.path.slice(0, -1).join(' > '), id);
    }
    for (const [parent, ids] of groups) {
      const leaf = (parent.split(' > ').pop() ?? '').replace(/:\d+$/, '');
      if (filter && !globMatch(filter, leaf)) continue;
      const kind = into(kinds, kindOf(leaf), () => ({ each: new Map(), perConfiguration: {}, named: new Map() }));
      const named = into(kind.named, leaf, () => []);
      const counts = new Map<string, number>();
      kind.perConfiguration[sample.label] = (kind.perConfiguration[sample.label] ?? 0) + 1;
      if (!named.includes(sample.label)) named.push(sample.label);
      for (const id of ids) {
        const n = kindOf(occName(project, id));
        counts.set(n, (counts.get(n) ?? 0) + 1);
      }
      for (const [name, count] of counts) {
        const member = into(kind.each, name, () => ({ count: 0, hardware: false }));
        member.count = Math.max(member.count, count);
        member.hardware ||= ids.some(id => hardware.has(id) && kindOf(project.occ.get(id)?.name ?? '') === name);
      }
    }
  }
  return [...kinds].sort(([a], [b]) => a.localeCompare(b)).map(([kind, k]) => ({ kind, each: [...k.each].map(([name, m]) => ({ name, count: m.count, ...(m.hardware ? { hardware: true } : {}) })), perConfiguration: k.perConfiguration, named: Object.fromEntries(k.named) }));
}
function countedRows(rows: readonly Json[]): Json[] {
  const counted = new Map<string, Json>();
  for (const row of rows) {
    const key = JSON.stringify(row);
    const seen = counted.get(key);
    if (seen) seen['count'] = Number(seen['count']) + 1;
    else counted.set(key, { ...row, count: 1 });
  }
  return [...counted.values()];
}
export function motionsOf(model: GraphModel, ids: readonly string[], samples: readonly SampleModel[]): Json[] {
  return samples.map(sm => ({
    sample: sm.sample.label, joins: ids.map(id => {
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
    })
  }));
}
function suggestions(project: Project, b: SampleModel, id: string): string[] {
  const out: string[] = [], inst = b.nodes.get(id)?.instances[0];
  for (const a of inst?.arrivals ?? []) for (const p of a.occ.slice(0, 1)) {
    const occ = project.occ.get(p), at = b.sample.seat(p);
    if (at?.fastener?.head && a.kind !== 'screw' && a.kind !== 'unit') out.push(`inputs[${a.input}] ${occ?.name} is a fastener: how {kind: "screw"} arrives along ${dirText(at.fastener.head)}`);
    const c = (project.connectionsOf.get(p) ?? []).find(x => x.members.some(m => m.occId === p && m.role === 'fastener'));
    if (c) out.push(`inputs[${a.input}] ${occ?.name} ${c.status} connection: clamps or threads into ${c.members.filter(m => m.role !== 'fastener').map(m => project.occ.get(m.occId)?.name).filter(Boolean).join(', ')}. Those must be present first (or arrive as a stack)`);
  }
  return [...new Set(out)].slice(0, 12);
}
export function walkChapters(model: Pick<GraphModel, 'walk' | 'chapterOf' | 'chainStart'>): { chapter: string | null; branch?: string; unnamed?: true; last?: true; joins: number }[] {
  const rows = new Map<string, { chapter: string | null; branch?: string; unnamed?: true; last?: true; joins: number }>();
  for (const id of model.walk) {
    const chapter = model.chapterOf.get(id) ?? null;
    const branch = model.chainStart.get(id) ?? id;
    const key = chapter ?? `\u0000${branch}`;
    const row = rows.get(key) ?? (chapter === null ? { chapter, branch, unnamed: true as const, joins: 0 } : { chapter, joins: 0 });
    row.joins++;
    rows.set(key, row);
  }
  const out = [...rows.values()];
  const last = [...out].reverse().find(r => r.chapter !== null);
  if (last) last.last = true;
  return out;
}
function proofSummary(project: Project, checked: Checked, only?: string): Json {
  const q = proofQueue(project.dataset);
  const families = keptProofScope(checked.kept, () => proofOf(project, checked.model, q.unchecked, undefined, only)).map(f => {
    const joins = f.joins.filter(j => !only || j.join === only).map(j => j.status === 'pending' && q.pending.includes(j.join) ? { ...j, why: q.running ? 'being proven' : 'queued to be proven' } : j);
    const count = (status: string): number => joins.filter(j => j.status === status).length;
    return { family: f.family, checkedAt: f.checkedAt, proven: count('proven'), collision: count('collision'), unchecked: count('unchecked'), pending: count('pending'), joins: only ? joins : joins.filter(j => j.status !== 'proven') };
  });
  return { background: backgroundProofEnabled(), running: q.running, ...(q.last ? { last: q.last } : {}), families };
}
async function proveLatest(dataset: string, onlyJoins?: readonly string[], onlyFamilies?: readonly string[]): Promise<{ rev: number; unchecked: Map<string, string> }> {
  const project = await loadProject(dataset);
  const graph = readGraph(dataset);
  const allSamples = guideSamples(project, graph.covers);
  const picked = onlyFamilies?.length ? allSamples.filter(s => onlyFamilies.includes(s.family)) : allSamples;
  const checked = onlyJoins?.length && picked.length < allSamples.length
    ? scopedCheckGraph(project, graph, { mode: 'scoped', reason: 'background-proof', joins: new Set(onlyJoins), graphJoins: new Set(onlyJoins), spatialJoins: new Set(), samples: picked, families: new Set(picked.map(s => s.family)), totalJoins: graph.joins.length, totalBuilds: allSamples.length, report: () => ({ mode: 'scoped', reason: 'background-proof', impactedJoins: onlyJoins.length, totalJoins: graph.joins.length, impactedBuilds: picked.length, totalBuilds: allSamples.length }) })
    : checkGraph(project, graph);
  const joins = onlyJoins?.length ? checked.model.walk.filter(id => onlyJoins.includes(id)) : checked.model.walk;
  const families = onlyFamilies?.length ? [...onlyFamilies] : [...project.checkSamples.keys()];
  const r = await checkJoins(project, checked.model, joins, families, { timeoutMs: 3600000, arrivalTimeoutMs: 600000 });
  const unchecked = new Map<string, string>();
  for (const x of r['results'] as { family: string; join: string; status: string; arrivals: { reason?: string }[]; notRun?: boolean }[]) if (x.status === 'unchecked') unchecked.set(`${x.family}|${x.join}`, x.notRun ? 'not run within the budget' : (x.arrivals.find(a => a.reason)?.reason ?? 'unchecked').slice(0, 200));
  return { rev: graph.rev, unchecked };
}

const proofSourceCache = new WeakMap<Project, { key: string; files: string[]; missing: string[]; stamps: string[] }>();

export function proofInputIdentity(project: Project, forScope = false): string {
  const row = registryRow(project.dataset, project.root);
  const base = rowFolder(row, project.root);
  const paths = storePaths(project.dataset, project.root);
  const evalMeasures = listEvaluations(project.root, project.dataset).map(e => e.measure);
  const engine = process.env['STUDIO_GEOMETRY_ENGINE'];
  const files = new Set<string>([
    builderFile(project.root, 'registry'), localRegistryFile(builderFile(project.root, 'registry')), sourceFile(project.root, String(row.manifest)),
    matrixFileOf(row, project.root), factsFileOf(project.root, project.dataset), project.deflectionFile,
    path.join(base, 'derived/bbox_index.json'), path.join(partFactsDir(project.root, project.dataset), 'configuration.json'),
    path.join(base, 'fusion_identity.json'), path.join(base, 'cad_sources.json'),
    path.join(paths.dir, 'deflections.json'), path.join(paths.dir, 'omissions.json'), paths.history, ...evalMeasures,
  ]);
  if (engine && engine !== 'opencascade' && engine !== 'solidcraft') files.add(engine.includes('#') ? engine.slice(0, engine.lastIndexOf('#')) : engine);
  const missing: string[] = [], nativeSources = geometryEngine().buildSources === nativeBuildSources;
  const folder = project.projectId ? projectFolder(project.root, project.projectId) : base;
  const cadRoot = process.env['JOINS_CAD_SOURCE_ROOT'] ?? process.env['STUDIO_CAD_SOURCE_ROOT'] ?? '';
  const cadStamp = nativeSources ? fileStamp(path.join(folder, 'cad_sources.json')) : '';
  const fusionStamp = nativeSources ? fileStamp(path.join(folder, 'fusion_identity.json')) : '';
  const sourceKey = nativeSources ? JSON.stringify([
    project.root, project.dataset, project.projectId, project.contentHash,
    process.env['JOINS_CAD_SOURCE_ROOT'] ?? '', process.env['STUDIO_CAD_SOURCE_ROOT'] ?? '', process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT'] ?? '',
    process.env[STANDARD_COMPONENTS_ENV] ?? '', engine ?? '', process.env['MONOLITH_STUDIO_STATE_ROOT'] ?? '', collisionProxyStamp(),
    fusionStamp, cadStamp, fileStamp(path.join(folder, 'shared.glb')), fileStamp(path.join(folder, 'manifest.json')),
    cadRoot ? fileStamp(path.join(cadRoot, NATIVE_LIBRARY_INDEX)) : '', evalMeasures,
    [...project.checkSamples.values()].map(s => [s.key, s.seatsHash, s.geometry?.step ?? '', s.geometry ? fileStamp(s.geometry.step) : '']),
  ]) : '';
  const hit = nativeSources ? proofSourceCache.get(project) : undefined;
  if (hit && hit.key === sourceKey && hit.files.every((f, i) => fileStamp(f) === hit.stamps[i])) {
    for (const f of hit.files) files.add(f);
    missing.push(...hit.missing);
  } else {
    const discovered = new Set<string>();
    for (const sample of project.checkSamples.values()) {
      try {
        const source = buildSources(project, sample);
        for (const file of [...source.files, ...(source.inputs ?? [])]) {
          discovered.add(file);
          files.add(file);
        }
      }
      catch (error) { missing.push(errMsg(error)); }
    }
    if (nativeSources && (!missing.length || (!cadRoot && !process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT']) || (cadStamp === 'missing' && fusionStamp === 'missing' && !project.sceneAssets?.length))) {
      const list = [...discovered];
      proofSourceCache.set(project, { key: sourceKey, files: list, missing: [...missing], stamps: list.map(fileStamp) });
    }
  }
  if (forScope) {
    files.delete(matrixFileOf(row, project.root));
    files.delete(paths.history);
  }
  const digests = [...files].sort().map(file => {
    if (file === paths.history) return [file, acceptanceHistoryDigest(file)];
    try { return [file, fileSha(file)]; } catch { return [file, 'missing']; }
  });
  return sha256(JSON.stringify([CHECKER_VERSION, digests, missing]));
}

export function fillAcceptances(before: Graph, after: Graph, model: GraphModel, current: PhysicalIssue[] | (() => PhysicalIssue[])): Problem[] {
  let read: PhysicalIssue[] | undefined;
  const findings = (): PhysicalIssue[] => read ??= typeof current === 'function' ? current() : current;
  const occ = (id: string) => {
    const bare = id.replace(/^occ\|/, '');
    const o = model.project.occ.get(bare);
    return { occ: bare, name: o?.name ?? id, path: (o?.path ?? []).join(' > ') };
  };
  const problems: Problem[] = [];
  for (const join of after.joins) {
    const was = new Set((before.joins.find(j => j.id === join.id)?.intent?.acceptances ?? []).map(a => JSON.stringify(a)));
    join.intent?.acceptances?.forEach((a: Acceptance, i, list) => {
      if (was.has(JSON.stringify(a))) return;
      const issue = findings().find(f => f.identity === a.identity && f.code === a.code && f.join === join.id);
      if (!issue) {
        problems.push({ code: 'ACCEPTANCE_UNMATCHED', join: join.id, message: `${join.id} accepts ${a.code} ${a.identity.slice(0, 12)}, which is not a current finding of it: an acceptance names the exact finding it accepts` });
        return;
      }
      const op = model.samples.find(sm => sm.sample.label === issue.sample)?.operations.get(join.id)?.find(o => o.key === issue.operation);
      const readable: Record<string, unknown> = { mover: occ(issue.parts[0] ?? ''), other: occ(issue.parts[1] ?? ''), phase: issue.phase ?? '', at: { value: issue.at ?? 0, unit: op?.phases.find(ph => ph.label === issue.phase)?.kind === 'turn' ? 'deg' : 'mm' }, extent: null, extentNote: 'the sweep does not measure contact extent: at is where along the phase contact begins' };
      const written = a as unknown as Record<string, unknown>;
      const differs = Object.keys(readable).filter(k => written[k] !== undefined && JSON.stringify(written[k]) !== JSON.stringify(readable[k]));
      if (differs.length) {
        problems.push({ code: 'ACCEPTANCE_UNMATCHED', join: join.id, message: `${join.id}'s acceptance of ${a.identity.slice(0, 12)} says ${differs.join(', ')} other than its finding: leave them out, the write fills them from the finding` });
        return;
      }
      list[i] = { ...a, ...readable };
    });
  }
  return problems;
}
const freshReferenceProblems = (before: Graph, after: Graph): Problem[] => {
  const standing = new Set(referenceProblems(before).map(p => p.message));
  return referenceProblems(after).filter(p => !standing.has(p.message));
};
export function resolveGraph(project: Project, graph: Graph, scope?: AuthoringScope): { checked: Checked } | { unresolved: Problem } {
  try {
    return { checked: scope && scope.mode === 'scoped' ? scopedCheckGraph(project, graph, scope) : checkGraph(project, graph) };
  } catch (error) {
    if (error instanceof Refused) throw error;
    return { unresolved: { code: 'GRAPH_UNRESOLVED', message: `the graph cannot be resolved: ${errMsg(error)}`, alternatives: ['change or undo the joins this write touched, then read graph again'] } };
  }
}
type FindingKind = 'forward' | 'graph' | 'reference' | 'invariant' | 'unresolved' | 'copy' | 'acceptance' | 'title' | 'camera' | 'compile' | 'lint';
export interface Finding extends Problem {
  kind: FindingKind;
  steps: string[];
  measured: string;
  expected: string;
  verify: string
}
function findingOf(problem: Problem, kind: FindingKind, model: GraphModel | null): Finding {
  const offence = problem as Partial<CopyOffence>;
  const field = offence.where?.path ?? '';
  const named = /^joins\["([^"]+)"\]/.exec(field)?.[1] ?? offence.where?.step ?? '';
  const join = model?.graph.joins.some(j => j.id === named) ? named : model?.steps.find(st => st.key === named)?.join;
  const p = !problem.join && kind === 'copy' && join ? { ...problem, join } : problem;
  const steps = p.join ? [...new Set((model?.steps ?? []).filter(st => st.join === p.join).map(st => st.key))] : [];
  const on = `${p.join ? ` on ${p.join}` : ''}${p.sample ? ` at ${p.sample}` : ''}`;
  const detail: Record<FindingKind, () => [string, string, string]> = {
    forward: () => ['built from loose parts', 'comes off the rest of the machine', 'report: migration.todo no longer names it, and compile reads the graph'],
    reference: () => [p.code === 'VAR_TYPE' ? 'a shared value of another type' : 'a shared value graph.vars does not define', "a shared value of the field's type", 'graph: the reference resolves'],
    invariant: () => ['violated', `invariant ${/^INVARIANT_(\d)_/.exec(p.code)?.[1] ?? '?'} holds`, `invariants: no ${p.code.replace(/^INVARIANT_\d_/, '')} violation${p.join ? ` on ${p.join}` : ''}`],
    unresolved: () => ['no model', 'the graph resolves', 'graph: the read answers without an error'],
    copy: () => [`${offence.rule ?? p.code}: ${JSON.stringify(offence.value ?? '')}`, offence.suggestion ?? 'copy the copy guard admits', `gate: copy lists no ${offence.rule ?? p.code} at ${field || 'this field'}`],
    acceptance: () => [/other than its finding/.test(p.message) ? 'readable fields other than its finding' : 'names no current finding of the join', 'the exact current finding it accepts', `check ${p.join ?? 'the join'}: its findings include the accepted identity, then write again`],
    title: () => ['no authored title', 'an authored step title', `compile: findings no longer lists TITLE_MISSING${on}`],
    camera: () => ['containment needs another zoom', 'the protected camera keeps its zoom', `compile: findings no longer lists ${p.code}${on}`],
    compile: () => [p.code, 'no compile error', `compile: findings no longer lists ${p.code}${on}`],
    lint: () => {
      const l = p as LintFinding;
      const target = l.code === 'SCREW_APPROACH_LONG' && l.subject ? `${l.join ?? ''} ${l.subject}` : l.code === 'FLOATING_STACK' || l.code === 'PLAYED_PASS_THROUGH' ? String(l.detail?.['step'] ?? l.subject ?? l.join ?? '') : l.join ?? l.subject ?? '';
      return [l.measured, l.expected, l.verify ?? `compile: lint no longer lists ${l.code} on ${target}`];
    },
    graph: () => [p.code, 'no graph error', `graph: problems no longer lists ${p.code}${on}`],
  };
  const [measured, expected, verify] = detail[kind]();
  return { ...p, kind, steps, measured, expected, verify };
}
const findingCollector = () => {
  const items: { problem: Problem; kind: FindingKind }[] = [];
  return {
    add(kind: FindingKind, problems: readonly Problem[]): void {
      for (const problem of problems) items.push({ problem, kind });
    }, finish: (model: GraphModel | null): Finding[] => items.map(f => findingOf(f.problem, f.kind, model))
  };
};

export type Progress = CheckProgress | CompileProgress | LookProgress;
export type CompileProgress = { phase: 'compile'; step: string; ms: number };

async function handleWrite(project: Project, dataset: string, graph: Graph, op: string, req: Request, timings: Record<string, number>): Promise<Json> {
  const expected = req['expectedRev'];
  const reason = typeof req['reason'] === 'string' ? req['reason'].trim() : '';
  if (typeof expected !== 'number') refuse('STALE_REVISION', `every write names expectedRev, the revision it was made against (now ${graph.rev})`);
  if (expected !== graph.rev) throw new StaleRevision(graph.rev, expected);
  if (!reason) refuse('WRITE_REASON_REQUIRED', 'Every graph write records reason: the physical purpose or presentation intent of this change');
  const requestedScope = parseScope(req['scope']);
  const warmBefore = cachedCheckedOf(project, graph);
  let writeScope: AuthoringScope | null = null;
  if (requestedScope !== 'full' && op !== 'set-covers' && op !== 'set-acceptance' && op !== 'set-var') {
    try {
      const preview = applyOp(graph, req, warmBefore?.model ?? null, []);
      writeScope = computeSpatialScope(project, graph, preview.graph, { requested: requestedScope, seedJoins: preview.touched, presentationSeeds: preview.presentation ?? [], beforeModel: warmBefore?.model ?? null, reason: 'write-spatial-impact' });
    } catch { writeScope = null; }
  }
  const tb = clock();
  let before = warmBefore ?? ((read: ReturnType<typeof resolveGraph>) => 'checked' in read ? read.checked : null)(resolveGraph(project, graph, writeScope ?? undefined));
  const resolvedBefore = !!before;
  timings['checkBefore'] = ms(tb);
  const inputIdentity = proofInputIdentity(project);
  const copy: CopyOffence[] = [];
  const applied = applyOp(graph, req, before?.model ?? null, copy);
  const touched = applied.touched;
  writeScope ??= computeSpatialScope(project, graph, applied.graph, { requested: requestedScope, seedJoins: touched, presentationSeeds: applied.presentation ?? [], beforeModel: before?.model ?? null, reason: 'write-spatial-impact' });
  const stood = new Set(storedRuleBreakingViews(graph).values());
  const added = [...storedRuleBreakingViews(applied.graph)].filter(([, view]) => !stood.has(view));
  if (added.length) throw new Refused(added.map(([at, view]) => (at.endsWith('.cover.view') ? notCoverProblem : notGizmoProblem)(at, JSON.parse(view), undefined, true)));
  if (keptGuide?.project.dataset === dataset) keptGuide = null;
  const supplied = (j: Join): string[] => suppliedFormOf(project, applied.graph, j);
  const tr = clock();
  const standingForward = forwardIdentities(graph);
  const standingMembers = before ? forwardMemberIdentities(before.model) : [];
  const migrating = standingForward.length > 0 || standingMembers.length > 0;
  const collected = findingCollector();
  const forwardJoins = newForwardProblems(standingForward, forwardIdentities(applied.graph), () => reverseAuthoringProblems(applied.graph, supplied), migrating);
  collected.add('forward', forwardJoins);
  timings['reverse'] = ms(tr);
  const references = freshReferenceProblems(graph, applied.graph);
  collected.add('reference', references);
  const enforced = (r: InvariantReport) => filterInvariants(r, writeScope).violations.filter(x => x.invariant !== 3 && x.invariant !== 4);
  const invariantsAt = (c: Checked, g: Graph): InvariantReport => checkInvariants(c.model, g, {}, c.kept.invariants ??= modelInvariants(c.model));
  const standing = new Set((before?.raw ?? []).map(problemKey));
  const standingViolations = new Set(before ? enforced(invariantsAt(before, graph)).map(violationKey) : []);
  const partsBefore = (before?.model.samples ?? []).flatMap(sm => touched.flatMap(id => (sm.nodes.get(id)?.instances ?? []).flatMap(instance => instance.partsAfter)));
  const stageScope = writeScope;
  const inStageScope = (model: GraphModel): GraphModel =>
    stageScope.mode === 'scoped' && model.samples.length > stageScope.samples.length ? { ...model, samples: modelsAt(model.samples, stageScope.samples) } : model;
  const stagesBefore = before ? stageDigest(inStageScope(before.model)) : null;
  before = null;
  const afterRead = resolveGraph(project, applied.graph, writeScope);
  const checked = 'checked' in afterRead ? afterRead.checked : null;
  const keys = { problems: references.map(problemKey), invariants: [] as string[] };
  const freshViolationsOf = (r: InvariantReport) => enforced(r).filter(x => !standingViolations.has(violationKey(x)));
  const addViolations = (fresh: Violation[]): void => {
    collected.add('invariant', fresh.map(asProblem));
    for (const v of fresh) keys.invariants.push(violationKey(v));
  };
  const physical: Json = { status: 'unchecked', measured: [] };
  const unmatched: Problem[] = [];
  if (!checked) {
    collected.add('unresolved', [(afterRead as { unresolved: Problem }).unresolved]);
    collected.add('copy', copy);
  }
  else {
    const tl = clock();
    collected.add('forward', newForwardProblems(standingMembers, forwardMemberIdentities(checked.model), () => [...reverseAuthoringProblems(applied.graph, supplied), ...looseInstanceProblems(checked.model)], migrating).filter(p => !forwardJoins.some(f => f.join === p.join)));
    timings['reverse'] += ms(tl);
    collected.add('graph', checked.raw.filter(p => !standing.has(problemKey(p))));
    addViolations(freshViolationsOf(invariantsAt(checked, applied.graph)).filter(x => x.invariant !== 5));
    copy.push(...authoredCopyOffences({}, project, graph, checked.model, [...touched, ...(applied.presentation ?? [])]));
    collected.add('copy', copy);
    unmatched.push(...fillAcceptances(graph, applied.graph, checked.model, () => {
      const current = physicalIssues(proofOf(project, checked.model, proofQueue(dataset).unchecked, undefined, writeScope.mode === 'scoped' ? writeScope.joins : undefined, writeScope.mode === 'scoped' ? writeScope.families : undefined));
      const accept = acceptanceLookup(checked.model);
      physical['accepted'] = current.flatMap(issue => {
        const by = acceptedPhysicalIssue(checked.model, issue, [], accept);
        return by ? [{ ...issue, ...(by.acceptanceEvidence ? { acceptanceEvidence: by.acceptanceEvidence } : {}), accepted: saidOf(by.acceptance) }] : [];
      });
      return current;
    }));
    collected.add('acceptance', unmatched);
    addViolations(freshViolationsOf(invariantsAt(checked, applied.graph)).filter(x => x.invariant === 5));
  }
  keys.problems.push(...unmatched.map(problemKey));
  if ((await loadProject(dataset)).contentHash !== project.contentHash) refuse('PROOF_INPUTS_CHANGED', 'Physical inputs changed during the write, nothing was written');
  const record: Json = { op, reason, replaceIntent: req['replaceIntent'] === true || (op === 'batch' && Array.isArray(req['ops']) && req['ops'].some((s: Json) => s['replaceIntent'] === true)), touched: [] as string[], presentationTouched: applied.presentation ?? [], anchors: {} };
  if (keys.problems.length || keys.invariants.length) record['draft'] = { findings: [], invariants: keys.invariants, ...(keys.problems.length ? { problems: keys.problems } : {}) };
  const committed = commitGraph(dataset, expected, current => {
    if (JSON.stringify(current) !== JSON.stringify(graph) || proofInputIdentity(project) !== inputIdentity) refuse('PROOF_INPUTS_CHANGED', 'The graph or physical inputs changed during the write, nothing was written');
    const parts = new Set<string>(partsBefore);
    for (const sm of checked?.model.samples ?? []) for (const id of touched) for (const instance of sm.nodes.get(id)?.instances ?? []) for (const p of instance.partsAfter) parts.add(p);
    Object.assign(record, { touched, physical, physicalInputs: inputIdentity, anchors: { joins: touched, parts: [...parts].sort(), positions: Object.keys({ ...graph.positions, ...applied.graph.positions }).filter(k => JSON.stringify(graph.positions[k]) !== JSON.stringify(applied.graph.positions[k])), presentation: applied.presentation ?? [] } });
    return applied.graph;
  }, record);
  if (checked) {
    const scoped = writeScope.mode === 'scoped', proofJoins = scoped ? [...writeScope.joins] : touched;
    scheduleProof(dataset, proofJoins, run => proveLatest(dataset, run.joins ?? undefined, run.families ?? undefined), { joins: scoped ? proofJoins : null, families: scoped ? [...writeScope.families] : null });
  }
  const tm = clock();
  const migration = checked ? migrationOf(applied.graph, checked.model, supplied, false) : {};
  timings['migration'] = ms(tm);
  const tlint = clock();
  const camEdited = cameraEditedJoins(graph, applied.graph, applied.presentation ?? []);
  const stagesAfter = checked ? stageDigest(inStageScope(checked.model)) : null;
  const affectedCameras = affectedCamerasOf(applied.graph, checked?.model ?? null, camEdited, graph);
  const staleCameras = staleCamerasOf(graph, applied.graph, checked?.model ?? null, touched, camEdited);
  const affectedStages = stagesBefore && stagesAfter ? affectedStagesOf(stagesBefore, stagesAfter, touched) : [];
  const stageContinuity = stagesAfter ? stageContinuityOf(stagesAfter, stagesBefore) : [];
  const lint = checked ? lintFindings([...hardwareLint(checked.model, touched, applied.graph), ...zoomWithoutFocusLint(applied.graph, camEdited, checked.model)], checked.model) : [];
  timings['lint'] = ms(tlint);
  return {
    rev: committed.rev, touched, scope: writeScope.report(), ...(applied.promotion ? { promotion: applied.promotion } : {}), ...(affectedCameras.length ? { affectedCameras } : {}), ...(staleCameras.length ? { staleCameras } : {}), ...(affectedStages.length ? { affectedStages } : {}), ...(stageContinuity.length ? { stageContinuity } : {}),
    warnings: checked?.warnings ?? [], standing: checked?.errors ?? [], ...migration, physical, findings: collected.finish(checked?.model ?? (resolvedBefore ? scopedCheckGraph(project, graph, writeScope).model : null)), ...(lint.length ? { lint } : {}),
    ...(checked ? { summary: familySummaries(checked.model), stale: await geometryStatus(project, checked.model, touched) } : {}), proof: physical['status'],
  };
}

function cameraMode(op: string, req: Request): string {
  if (op === 'camera') return String(req['mode'] ?? 'data');
  if (op === 'camera-data' || op === 'frame') return 'data';
  if (op === 'render') return 'motion';
  return req['appearance'] === true || req['tint'] === false ? 'appearance' : 'shots';
}

async function handleCamera(project: Project, graph: Graph, op: string, req: Request, timings: Record<string, number>, onProgress?: (p: Progress) => void): Promise<Json> {
  const mode = cameraMode(op, req);
  if (!['data', 'shots', 'appearance', 'motion'].includes(mode)) refuse('BAD_SHAPE', `unknown camera mode ${mode}: use data, shots, appearance, or motion`, { alternatives: ['mode: "data"', 'mode: "shots"', 'mode: "appearance"', 'mode: "motion"'] });
  const single = mode === 'motion' || op === 'frame';
  const model = single ? null : checkGraph(project, graph).model;
  const ids = joinsNamed(graph, model, req, op, single);
  const built = await compileNow(project, graph, timings, { untitled: 'allow', proof: false, keep: true, ...(onProgress ? { onProgress } : {}) });
  const tr = clock(), tint = req['tint'] !== false && req['appearance'] !== true;
  const only = req['config'] === 'all' ? 'all' as const : req['config'] !== undefined ? samplesOf(project, req['config']) : undefined;
  if (mode === 'motion') {
    const rendered = await renderJoin(project, ids[0] ?? '', built, req['cover'] === true, { tint, ...(only ? { only } : {}) });
    timings['render'] = ms(tr);
    return rendered;
  }
  const m = model ?? checkGraph(project, graph).model;
  if (mode === 'data') {
    const wanted = new Set(ids);
    const playing = renderSamples(project, built.meta.steps.filter(s => wanted.has(s.join)));
    const samples = op === 'frame' ? renderScope(ids[0] ?? '', playing, 'data', only).samples : req['config'] !== undefined ? samplesOf(project, req['config']) : playing;
    const data = await cameraData(project, ids, built, m, samples);
    timings[op === 'frame' ? 'camera' : 'cameraData'] = ms(tr);
    return { mode: 'data', ...data };
  }
  const looked = await lookJoins(project, ids, built, m, onProgress, req['config'] !== undefined ? samplesOf(project, req['config']) : undefined, req['shots'] !== false, mode === 'appearance' ? false : tint);
  timings['look'] = ms(tr);
  return looked;
}

const compactScope = (scope: AuthoringScope): Json => {
  const r = scope.report();
  return { mode: r.mode, reason: r.reason, impactedJoins: r.impactedJoins, totalJoins: r.totalJoins, impactedBuilds: r.impactedBuilds, totalBuilds: r.totalBuilds };
};

export type OpenFailures = { joins: Set<string>; families: Set<string>; samples: Set<string>; global: boolean };
export function openFailuresOf(project: Project, graph: Graph, lists: { join?: string | undefined; step?: string | null | undefined; where?: { path?: string | undefined; step?: string | undefined } | undefined; sample?: string | undefined }[][], stepJoin: ReadonlyMap<string, string>): OpenFailures {
  const joins = new Set<string>();
  const families = new Set<string>();
  const samples = new Set<string>();
  const knownJoins = new Set(graph.joins.map(j => j.id));
  const familiesOf = new Map<string, Set<string>>();
  const samplesOf = new Map<string, Set<string>>();
  for (const s of guideSamples(project, graph.covers)) {
    for (const name of [s.key, s.label, s.code, s.family, familyLabel(s.family)]) if (name) into(familiesOf, name, () => new Set<string>()).add(s.family);
    for (const name of [s.key, s.label, s.code]) if (name) into(samplesOf, name, () => new Set<string>()).add(s.key);
  }
  let global = false;
  const sampleFamilies = (sample: string): string[] | null => {
    const hits = familiesOf.has(sample) ? [familiesOf.get(sample)] : sample.split(', ').map(part => familiesOf.get(part));
    return hits.every(Boolean) ? hits.flatMap(hit => [...hit ?? []]) : null;
  };
  for (const list of lists) for (const f of list) {
    const step = f.step ?? f.where?.step;
    const join = f.join || (step ? stepJoin.get(step) : undefined);
    if (join && knownJoins.has(join)) joins.add(join); else global = true;
    if (!f.sample) continue;
    const found = sampleFamilies(f.sample);
    if (found) for (const family of found) families.add(family); else global = true;
    const names = samplesOf.has(f.sample) ? [f.sample] : f.sample.split(', ');
    for (const name of names) for (const key of samplesOf.get(name) ?? []) samples.add(key);
  }
  return { joins, families, samples, global };
}

async function handleGate(project: Project, dataset: string, graph: Graph, pinnedGraphSha: string | null, req: Request, timings: Record<string, number>): Promise<Json> {
  const gateInputs = proofInputIdentity(project, true);
  const scope = resolveBaselineScope(project, dataset, graph, req);
  const ti = clock();
  const checked = scopedCheckGraph(project, graph, scope, true);
  const invariants = filterInvariants(invariantsOf(checked, graph), scope);
  timings['invariants'] = ms(ti);
  const limit = Math.max(0, Number(req['limit'] ?? 50));
  const lists: Json = { invariants: invariants.violations };
  const remember = (open: OpenFailures): void => {
    if (scope.mode === 'full') writeScopeBaseline(dataset, project, graph.rev, pinnedGraphSha, { proofInputIdentity: gateInputs, openFailureJoins: open.joins, openFailureFamilies: open.families, openFailureSamples: open.samples, hasGlobalFailure: open.global });
  };
  const gated = (out: Json): Json => {
    appendReportReceipt(storePaths(dataset).history, 'gate', graph.rev, pinnedGraphSha, gateSummary(out));
    if (req['full'] !== true) return out;
    try {
      const file = fullOutputPath(null, `joins-gate-${dataset}`, 'gate.json', process.env, [BUILDER_ROOT]);
      return { ...out, full: { path: file, bytes: writeCappedJson(file, fullOutputCap(req['fullCapMb'] ?? null), { rev: graph.rev, ...lists }), note: 'single-use: read it, then delete it' } };
    } catch (error) {
      if (error instanceof FullOutputError) refuse('FULL_OUTPUT_REFUSED', error.message);
      throw error;
    }
  };
  const invariantPart = { ok: invariants.ok, invariants: invariants.invariants, violations: invariants.violations.length, first: invariants.violations.slice(0, limit), information: invariants.information };
  let built: Awaited<ReturnType<typeof compileNow>>;
  try { built = await compileNow(project, graph, timings, { scope, checked }); } catch (error) {
    if (!(error instanceof Refused)) throw error;
    lists['compiled'] = error.problems;
    remember({ joins: new Set(), families: new Set(), samples: new Set(), global: true });
    return gated({ rev: graph.rev, graphFormat: GRAPH_FORMAT, scope: scope.report(), admitted: false, invariants: invariantPart, compiled: { ok: false, refused: error.problems.length, first: error.problems.slice(0, limit) } });
  }
  const copy = built.meta.findings.filter(f => f.kind === 'copy') as (Finding & CopyOffence)[];
  const found = built.meta.findings.filter(f => f.kind !== 'copy');
  if (found.length) lists['compiled'] = found;
  const tq = clock();
  const report = await gateCompiledGuide(built.doc, graph, project, undefined, { doc: built.doc, steps: built.meta.steps }, built.checked.model, built.support, gateScopeOf(scope));
  timings['gate'] = ms(tq);
  const physical = built.meta['physical'] as { findings: PhysicalIssue[]; accepted: { identity: string }[] } | undefined;
  const acceptedIds = new Set((physical?.accepted ?? []).map(a => a.identity));
  const stepJoin = new Map(built.meta.steps.map(st => [st.key, st.join]));
  const open = openFailuresOf(project, graph, [
    invariants.violations, found, copy, report.failures.filter(f => f.severity !== 'info'), report.findings.filter(f => f.severity === 'unproven' && !f.accepted),
    (physical?.findings ?? []).filter(f => !acceptedIds.has(f.identity)),
  ], stepJoin);
  remember(open);
  const byRule = (list: { rule: string }[], rules: readonly string[]): Record<string, number> => Object.fromEntries(rules.map((r): [string, number] => [r, list.filter(x => x.rule === r).length]).filter(([, n]) => n || rules === GATE_RULES));
  Object.assign(lists, { copy, failures: report.failures, findings: report.findings });
  return gated({
    rev: graph.rev, graphFormat: GRAPH_FORMAT, scope: scope.report(), admitted: invariants.ok && !found.length && !copy.length && report.ok, invariants: invariantPart,
    sequenceSha: scope.mode === 'full' ? report.sequenceSha : null, ...(scope.mode === 'scoped' ? { scopedSequenceSha: report.sequenceSha } : {}), steps: built.meta.steps.length,
    ...(found.length ? { compiled: { ok: false, findings: found.length, first: found.slice(0, limit) } } : {}),
    copy: { ok: !copy.length, offences: copy.length, byRule: byRule(copy, [...new Set(copy.map(o => o.rule))]), first: copy.slice(0, limit) },
    gate: { ok: report.ok, status: report.status, rules: report.rules, failures: report.failures.length, findings: report.findings.length, byRule: byRule(report.failures, GATE_RULES), first: report.failures.slice(0, limit), unproven: report.findings.filter(f => f.severity === 'unproven').slice(0, limit), accepted: report.findings.filter(f => f.accepted).slice(0, limit) },
  });
}

async function handleCompile(project: Project, dataset: string, graph: Graph, pinnedGraphSha: string | null, req: Request, timings: Record<string, number>, onProgress?: (p: Progress) => void): Promise<Json> {
  if (req['report'] !== undefined && !['full', 'summary'].includes(String(req['report']))) refuse('BAD_SHAPE', 'compile report is full or summary');
  if (req['rev'] !== undefined && req['rev'] !== graph.rev) {
    const rev = Number(req['rev']);
    if (req['write'] !== false) refuse('BAD_SHAPE', 'compile of a past revision regenerates its report and writes nothing: pass write: false');
    const past = Number.isInteger(rev) ? graphAt(dataset, graph, rev) : null;
    if (!past) refuse('UNKNOWN_REVISION', `${dataset} has no revision ${String(req['rev'])} its history can read back (it is at ${graph.rev})`);
    const kept = req['report'] === 'full' ? null : fullReportReceipt(storePaths(dataset).history, 'compile', rev, past.sha256);
    if (kept) return { rev, kept: true, ...kept };
    const regenerated = await compileNow(project, { ...past.graph, rev }, timings, req['arrivals'] !== false ? { arrivals: 'all' } : {});
    return { rev, regenerated: true, ...(req['report'] === 'full' ? regenerated.meta : compileSummary(regenerated.meta)) };
  }
  for (const flag of ['arrivals', 'sizes'] as const) if (req[flag] !== undefined && typeof req[flag] !== 'boolean') refuse('BAD_SHAPE', `compile ${flag} is true or false`);
  const scope = resolveBaselineScope(project, dataset, graph, req, 'compile');
  const canTryPatch = scope.mode === 'scoped' || scope.reason === 'chained-motion';
  const patched = canTryPatch ? await tryIncrementalBuild(project, dataset, graph, pinnedGraphSha, scope, timings, patchDepsOf(project), 'store') : null;
  const effectiveScope = patched?.scope ?? scope;
  const compileOpts = { keep: true as const, scope: effectiveScope, ...(onProgress ? { onProgress } : {}), ...(req['arrivals'] !== false ? { arrivals: 'all' as const } : {}) };
  const built = patched
    ? await finishCompileNow(project, graph, patched.guide, patched.doc, proofInputIdentity(project), timings, compileOpts)
    : await compileNow(project, graph, timings, compileOpts);
  if (req['sizes'] === true && req['write'] === false) refuse('BAD_SHAPE', 'compile sizes: true writes the size playback, so it needs write');
  const sizes = req['sizes'] === true ? await sizesNow(project, graph, timings, built, false) : null;
  const paths = storePaths(dataset);
  const sizeFile = path.join(path.dirname(paths.sequence), 'size_playback.json');
  const t4 = clock();
  const summary = compileSummary(built.meta);
  if (req['write'] !== false) withStoreLock(dataset, (current, currentSha) => {
    if (current.rev !== graph.rev || currentSha !== pinnedGraphSha) refuse('STALE_REVISION', `the graph moved to revision ${current.rev} while revision ${graph.rev} was being compiled: nothing was written`, { alternatives: ['compile again'] });
    writeOutput(paths.sequence, built.doc);
    writeOutput(paths.report, summary);
    if (sizes) writeOutput(sizeFile, sizes.doc);
    appendReportReceipt(paths.history, 'compile', graph.rev, pinnedGraphSha, summary);
    if (supportsPatchCache(guideSamples(project, graph.covers))) {
      const seqSha = sha256(graphText(built.doc));
      writePatchCache(dataset, patched ? { ...patched.cache, graphSha: pinnedGraphSha, sequenceSha: seqSha } : buildPatchCache(project, graph, pinnedGraphSha, built.doc, built.guide, seqSha));
    }
  });
  timings['write'] = ms(t4);
  return { rev: graph.rev, scope: effectiveScope.report(), sequence: req['write'] !== false ? paths.sequence : null, ...(sizes ? { sizePlayback: sizeFile } : {}), ...(req['report'] === 'full' ? built.meta : summary) };
}

async function handleEvaluate(project: Project, dataset: string, req: Request, timings: Record<string, number>): Promise<Json> {
  if (!project.evaluator) refuse('NO_EVALUATOR', `${dataset} names no parametric model in ${areaFolderRel('joins')}${dataset}/configuration.json`);
  const raw = req['config'];
  const order = [...project.space.axes.map(a => a.id), ...project.space.dimensions.map(d => d.id)];
  const params: Params = {};
  const bad: string[] = [];
  if (isRecord(raw)) for (const id of order) {
    const v = raw[id];
    const axis = project.space.axes.find(a => a.id === id);
    const dim = project.space.dimensions.find(d => d.id === id);
    if (axis) {
      if (axis.values.includes(String(v))) params[id] = String(v);
      else bad.push(`${id} is one of ${axis.values.join(', ')}`);
    }
    if (dim) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= dim.min && n <= dim.max && (n - dim.min) % dim.step === 0) params[id] = n;
      else bad.push(`${id} is ${dim.min} to ${dim.max} in steps of ${dim.step}`);
    }
  } else bad.push(`config is {${order.join(', ')}}`);
  if (bad.length) refuse('UNKNOWN_CONFIG', `evaluate needs one whole configuration: ${bad.join(', ')}`);
  const key = paramsKey(params);
  if (listEvaluations(project.root, dataset).some(e => paramsKey(e.params) === key)) {
    const sample = project.samples.find(b => b.key === key);
    return { config: key, cached: true, sample: sample?.label ?? null, stored: sample?.stored ?? false };
  }
  await proofIdle(dataset);
  await closeSession();
  const te = clock();
  let run: { dir: string; ms: number; log: string };
  try {
    run = await runEvaluation(project.root, dataset, project.evaluator, params, order, { python: occtPython(), minFreeGb: Number(process.env['JOINS_EVALUATE_FREE_GB'] ?? 6), timeoutMs: 1800000 });
  }
  catch (error) {
    if (error instanceof EvaluationFailed) refuse('EVALUATION_FAILED', error.message);
    throw error;
  }
  timings['evaluate'] = ms(te);
  const sample = (await loadProject(dataset)).samples.find(b => b.key === key);
  return {
    config: key, cached: false, dir: run.dir,
    sample: sample ? { label: sample.label, stored: sample.stored, parts: sample.occIds.size, ...(sample.geometry ? { reference: sample.geometry.reference, unmapped: sample.geometry.unmapped, matchResidualMm: sample.geometry.residualMm, modelDeviations: sample.geometry.deviations, offset: sample.geometry.offset } : {}) } : null,
    note: sample ? undefined : 'evaluated, and kept: it becomes a sample once its family has a stored configuration the model was also evaluated at',
  };
}

export async function handle(req: Request, hooks: { onProgress?: (p: Progress) => void } = {}): Promise<Answer> {
  const onProgress = hooks.onProgress;
  const t0 = clock();
  const timings: Record<string, number> = {};
  const op = String(req.op ?? '');
  const answer = (body: Json): Answer => ({ ok: true, op, ...body, ms: { ...timings, total: ms(t0) } });
  try {
    if (['publish', 'adopt', 'write-sequence', 'install-preview'].includes(op)) refuse('RENAMED_OP', 'Use build (joins_build) to compile and write the Builder sequence', { alternatives: ['build'] });
    if (op === 'ops') return answer({ ops: OPS });
    const dataset = String(req.dataset ?? '');
    if (op === 'seed') {
      const file = req['file'];
      if (typeof file !== 'string' || !fs.existsSync(file)) refuse('BAD_SHAPE', 'seed names file: the served sequence file whose revision the project has had');
      if (!/^[A-Za-z0-9_-]+$/.test(dataset)) refuse('BAD_SHAPE', `dataset ${dataset} is not a dataset id`);
      return answer({ dataset, file: path.resolve(file), ...seedRevisionMark(dataset, file, 'seed') });
    }
    const tp = clock();
    const project = await loadProject(dataset);
    timings['project'] = ms(tp);
    const tg = clock();
    const store = readGraphState(dataset);
    const graph = store.graph;
    const pinnedGraphSha = store.sha256;
    timings['read'] = ms(tg);
    if (WRITE_OPS.has(op)) return answer(await handleWrite(project, dataset, graph, op, req, timings));
    const firstCovered = graph.covers && req['config'] === undefined ? guideSamples(project, graph.covers)[0]?.key : undefined;
    const reads = await import('./reads.ts');
    if (reads.READ_OPS.has(op)) return answer(await reads.geometryRead(project, () => checkGraph(project, graph).model, firstCovered ? { ...req, config: firstCovered } : req, timings));
    switch (op) {
      case 'invariants': {
        const report = invariantsOf(checkGraph(project, graph), graph);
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
        const { parametricScene, paramsFromCode } = await import('./scene.ts'), raw = req['config'];
        const params = typeof raw === 'string' && !raw.includes('=') ? await paramsFromCode(project, raw) : samplesOf(project, raw)[0]?.params;
        if (!params) refuse('UNKNOWN_CONFIG', 'scene needs one configuration');
        try {
          const scene = await parametricScene(project, params);
          return answer(req['meshes'] === false ? { ...scene, meshes: Object.fromEntries(Object.entries(scene.meshes).map(([k, m]) => [k, { vertices: m.vertices, triangles: m.triangles }])) } : scene);
        } catch (error) {
          if (error instanceof Unevaluated) refuse('UNEVALUATED', error.message, { alternatives: project.evaluator ? [`evaluate it first: {"op": "evaluate", "config": ${JSON.stringify(error.params)}} (minutes, once)`] : [] });
          throw error;
        }
      }
      case 'configuration': return answer({
        space: project.space,
        samples: project.samples.map(b => ({ label: b.label, config: b.key, family: familyLabel(b.family), params: b.params, stored: b.stored, evaluation: b.evaluation, parts: b.occIds.size, ...(b.stored ? { builderCode: b.code } : { reference: b.geometry?.reference, unmapped: b.geometry?.unmapped.length ?? 0, matchResidualMm: b.geometry?.residualMm, modelDeviations: b.geometry?.deviations ?? [] }) })),
        checkedAt: Object.fromEntries([...project.checkSamples].map(([family, sample]) => [familyLabel(family), sample.label])),
        ...(graph.covers ? { covers: graph.covers, covered: [...project.checkSamples].filter(([, sample]) => covered(graph.covers, sample)).map(([, sample]) => sample.label) } : {}),
        evaluator: project.evaluator ? { kind: project.evaluator.kind, evaluations: listEvaluations(project.root, dataset).map(e => e.params) } : null,
      });
      case 'catalog': {
        const b = samplesOf(project, req['config'] ?? firstCovered ?? project.samples[0]?.key)[0] as Sample;
        const within = req['in'];
        const sel: Selector = { name: typeof req['name'] === 'string' ? req['name'] : '*' };
        if (within !== undefined) sel.in = Array.isArray(within) ? within as string[] : [String(within)];
        if (typeof req['parent'] === 'string') sel.parent = req['parent'];
        const ids = resolveSelector(project, graph, b, sel);
        const [bm] = modelsAt(checkGraph(project, graph).model.samples, [b]);
        const rows = new Map<string, { n: number; joined: number; example: string; size: Vec3 }>();
        for (const id of ids) {
          const occ = project.occ.get(id), at = b.seat(id);
          if (!occ || !at) continue;
          const r = into(rows, `${occ.name}  @ ${occScope(occ.path)}`, () => ({ n: 0, joined: 0, example: id, size: roundVec(boxSize(at.box), 1) }));
          r.n++;
          if (bm?.owner.has(id)) r.joined++;
        }
        return answer({ sample: b.label, matches: ids.length, narrationSources: [...new Set([...project.occ.values()].flatMap(o => o.narration ? [o.narration.descriptor] : []))], rows: [...rows].map(([k, r]) => ({ part: k, count: r.n, joined: r.joined, example: r.example, size: r.size })) });
      }
      case 'inventory': return answer({ kinds: inventoryOf(project, req['config'] !== undefined ? samplesOf(project, req['config']) : project.samples.filter(s => s.stored && covered(graph.covers, s)), typeof req['filter'] === 'string' ? req['filter'] : undefined) });
      case 'motions': {
        const model = checkGraph(project, graph).model;
        const ids = joinsNamed(graph, model, req, op);
        return answer({ rev: graph.rev, samples: motionsOf(model, ids, req['config'] !== undefined ? modelsAt(model.samples, samplesOf(project, req['config'])) : model.samples.slice(0, 1)) });
      }
      case 'camera':
      case 'camera-data':
      case 'look':
      case 'render':
      case 'frame': return answer(await handleCamera(project, graph, op, req, timings, onProgress));
      case 'brief': return answer({ ...await brief(project, graph, req, timings), ops: OPS, authoringLoop: 'AUTHORING.md, The loop: write a chapter in one batch, look, fix, measure.' });
      case 'uses': {
        const join = req['join'] === undefined ? undefined : String(req['join']);
        const read = join !== undefined && restJoinOf(graph)?.id === join ? withRestWritten(graph) : graph;
        if (join !== undefined && !read.joins.some(j => j.id === join)) throw new Refused([unknownJoin(graph, join, 'uses')]);
        const { usesOf } = await import('./uses.ts');
        return answer({ rev: graph.rev, ...usesOf(checkGraph(project, read).model, read, { ...(join !== undefined ? { join } : {}), ...(typeof req['var'] === 'string' ? { var: req['var'] } : {}), ...(typeof req['limit'] === 'number' ? { limit: req['limit'] } : {}), ...(typeof req['cursor'] === 'number' ? { cursor: req['cursor'] } : {}) }) });
      }
      case 'part': {
        if (typeof req['part'] !== 'string' || !req['part']) refuse('BAD_SHAPE', 'part names a CAD name (a glob) or an occurrence id');
        const { partIds, partOf } = await import('./part.ts');
        const ids = partIds(project, req['part']);
        if (!ids.length) refuse('UNKNOWN_PART', `${req['part']} names no part of ${dataset}`, { alternatives: ['joins_read mode:"catalog" lists the CAD names'] });
        const names = new Set(ids.map(id => project.occ.get(id)?.name));
        if (names.size > 1) refuse('AMBIGUOUS_PART', `${req['part']} names ${names.size} CAD names: name one part type or one occurrence`, { alternatives: [...names].slice(0, 8).map(String) });
        const placed = req['config'] !== undefined ? samplesOf(project, req['config']) : [...project.checkSamples.values()].filter(s => covered(graph.covers, s));
        return answer({ rev: graph.rev, ...partOf(checkGraph(project, graph).model, graph, ids, typeof req['limit'] === 'number' ? req['limit'] : undefined, placed) });
      }
      case 'walk': {
        const compiled = compileGraph(checkGraph(project, graph).model, { beatMs: await builderBeatMs() });
        return answer({ rev: graph.rev, steps: compiled.steps, stats: compiled.stats });
      }
      case 'report': {
        const checked = checkGraph(project, graph);
        const asked = new Set(modelsAt(checked.model.samples, samplesOf(project, req['config'])));
        return answer({ rev: graph.rev, problems: checked.problems, ...migrationOf(graph, checked.model, j => suppliedFormOf(project, graph, j), true), families: familySummaries(checked.model, b => asked.has(b) ? { missingParts: missingParts(project, b) } : {}), proof: proofSummary(project, checked) });
      }
      case 'check': {
        const requestedScope = parseScope(req['scope']);
        let target = graph;
        let touched: string[] = [];
        let checkScope: AuthoringScope | null = null;
        if (req['propose'] !== undefined) {
          const warm = cachedCheckedOf(project, graph);
          const proposeOpts = { prefix: 'propose', allowBatch: true, emptyMessage: 'propose needs a list of write requests (add, edit, delete, move, set-position, batch)', badOpMessage: (i: number) => `propose op ${i} is not a graph write (${[...WRITE_OPS].join(', ')})` };
          if (requestedScope !== 'full' && req['config'] === undefined) {
            try {
              const pre = runOpSequence(graph, req['propose'], warm?.model ?? null, proposeOpts);
              checkScope = computeSpatialScope(project, graph, pre.graph, { requested: requestedScope, seedJoins: pre.touched, beforeModel: warm?.model ?? null, reason: 'propose-spatial-impact' });
            } catch { checkScope = null; }
          }
          const base = warm ?? (checkScope ? scopedCheckGraph(project, graph, checkScope) : checkGraph(project, graph));
          const seq = runOpSequence(graph, req['propose'], base.model, proposeOpts);
          const badRefs = freshReferenceProblems(graph, seq.graph);
          if (badRefs.length) throw new Refused(badRefs);
          checkScope ??= req['config'] === undefined ? computeSpatialScope(project, graph, seq.graph, { requested: requestedScope, seedJoins: seq.touched, beforeModel: base.model, reason: 'propose-spatial-impact' }) : null;
          const standing = new Set(base.errors.map(problemKey));
          const afterChecked = checkScope ? scopedCheckGraph(project, seq.graph, checkScope) : checkGraph(project, seq.graph);
          const fresh = afterChecked.errors.filter(p => !standing.has(problemKey(p)));
          if (fresh.length) throw new Refused(fresh);
          target = seq.graph;
          touched = [...new Set(seq.touched)];
        } else if (typeof req['chapter'] !== 'string' && !Array.isArray(req['joins']) && req['join'] === undefined && req['config'] === undefined) {
          checkScope = resolveBaselineScope(project, dataset, graph, req);
        }
        const checked = checkScope ? scopedCheckGraph(project, target, checkScope) : checkGraph(project, target);
        if (req['propose'] !== undefined) assertAuthoredCopy({}, project, graph, checked.model, touched);
        if (req['geometry'] === false) return answer({ rev: graph.rev, proposed: true, committed: false, touched, ...(checkScope ? { scope: checkScope.report() } : {}), proposedGraph: target, physical: { status: 'incomplete', measured: [] }, problems: checked.problems });
        const families = checkScope?.mode === 'scoped' ? [...checkScope.families] : [...new Set(samplesOf(project, req['config']).map(s => s.family))];
        const joins = typeof req['chapter'] === 'string' ? joinsNamed(target, checked.model, req, 'check')
          : Array.isArray(req['joins']) ? (req['joins'] as unknown[]).map(String)
            : req['join'] !== undefined ? [String(req['join'])]
              : requestedScope === 'full' ? checked.model.walk
                : req['propose'] !== undefined && !touched.length ? []
                  : checkScope?.mode === 'scoped' ? checked.model.walk.filter(id => checkScope.joins.has(id))
                    : touched.length ? touched.filter(id => checked.model.walk.includes(id))
                      : checked.model.walk;
        const tc = clock();
        const result = await runProof(dataset, joins, () => checkJoins(project, checked.model, joins, families, { timeoutMs: Number(req['timeoutMs'] ?? 600000), arrivalTimeoutMs: Number(req['arrivalTimeoutMs'] ?? 600000), force: req['force'] === true, ...(onProgress ? { onProgress } : {}) }));
        timings['geometry'] = ms(tc);
        return answer({ rev: graph.rev, ...(checkScope ? { scope: checkScope.report() } : {}), ...(req['propose'] !== undefined ? { proposed: true, committed: false, touched, proposedGraph: target } : {}), ...result });
      }
      case 'gate': return answer(await handleGate(project, dataset, graph, pinnedGraphSha, req, timings));
      case 'geometry-status': {
        const checked = checkGraph(project, graph);
        return answer({ rev: graph.rev, stale: await geometryStatus(project, checked.model, checked.model.walk), proof: proofSummary(project, checked) });
      }
      case 'compile': return answer(await handleCompile(project, dataset, graph, pinnedGraphSha, req, timings, onProgress));
      case 'facts': {
        const answers = cachedAnswers(dataset), omissions = listOmissions(project);
        const deflections = listDeflections(project).map(d => {
          const names = new Set(d.components), examples = new Set<string>();
          let pairs = 0;
          for (const r of answers) for (const a of r.arrivals) for (const pair of a.deflectionExcused) {
            const [m = '', c = ''] = pair.split(' x ');
            if (names.has(m) || names.has(c)) {
              pairs++;
              if (examples.size < 6) examples.add(pair);
            }
          }
          return { ...d, excusedPairs: pairs, examples: [...examples] };
        });
        return answer({ file: project.deflectionFile, rev: deflectionRev(project), deflections, omissionsRev: omissions.rev, omissions: omissions.omissions, fasteners: [...project.occ.values()].filter(o => o.fastener).length, connections: project.connections.length });
      }
      case 'declare-deflection':
      case 'remove-deflection': {
        const tf = clock();
        const result = op === 'declare-deflection' ? declareDeflection(project, req) : removeDeflection(project, req);
        timings['write'] = ms(tf);
        const reloaded = await loadProject(dataset);
        const checked = checkGraph(reloaded, graph);
        scheduleProof(dataset, checked.model.walk, run => proveLatest(dataset, run.joins ?? undefined, run.families ?? undefined));
        return answer({ ...result, file: reloaded.deflectionFile, stale: await geometryStatus(reloaded, checked.model, checked.model.walk) });
      }
      case 'declare-omission':
      case 'remove-omission': {
        const tf = clock(), owners = new Map<string, string>();
        for (const sm of checkGraph(project, graph).model.samples) for (const [id, owner] of sm.owner) if (!owners.has(id) && !isRest(sm.nodes.get(owner.join)?.join)) owners.set(id, owner.join);
        const result = op === 'declare-omission' ? declareOmission(project, req, id => owners.get(id) ?? null, pattern => closeNames(project, { name: pattern }), Object.keys(smartDescriptors(project))) : removeOmission(project, req);
        timings['write'] = ms(tf);
        return answer({ ...result, summary: familySummaries(checkGraph(await loadProject(dataset), graph).model) });
      }
      case 'evaluate': return answer(await handleEvaluate(project, dataset, req, timings));
      case 'renumber': {
        requireRev(req, graph, 'renumber');
        const floor = projectRevisionFloor(dataset);
        const reason = typeof req['reason'] === 'string' && req['reason'].trim() ? req['reason'].trim() : `Renumber the store above the project's revision ${floor.rev}: each project has one revision number that only goes up.`;
        const committed = commitGraph(dataset, graph.rev, current => structuredClone(current), { op: 'renumber', reason, replaceIntent: false, touched: [], presentationTouched: [], anchors: {} }, BUILDER_ROOT, { onlyBelowFloor: true });
        return answer({ rev: committed.rev, renumbered: committed.renumbered ?? null, floor: floor.rev, sources: floor.sources, ...(floor.ignored.length ? { ignored: floor.ignored } : {}) });
      }
      case 'build': {
        requireRev(req, graph, 'build');
        const scope = resolveBaselineScope(project, dataset, graph, req, 'build');
        const canTryPatch = scope.mode === 'scoped' || scope.reason === 'chained-motion';
        const patched = canTryPatch ? await tryIncrementalBuild(project, dataset, graph, pinnedGraphSha, scope, timings, patchDepsOf(project)) : null;
        const effectiveScope = patched?.scope ?? scope;
        const compiledNow = patched
          ? await finishCompileNow(project, graph, patched.guide, patched.doc, proofInputIdentity(project), timings, { scope: effectiveScope })
          : await compileNow(project, graph, timings, { scope: effectiveScope });
        const built = { ...compiledNow, sizes: req['sizes'] === false ? null : await sizesNow(project, graph, timings, compiledNow, true), patchCache: patched?.cache };
        const marker = path.join(storePaths(dataset).dir, 'authority.json');
        const autoAdopt = fs.existsSync(marker) ? undefined : { marker, authority: { format: 'monolith-join-authority-v1', dataset, sequence: `${areaFolderRel('sequence')}${dataset}.json`, adoptedRev: graph.rev, adoptedAt: new Date().toISOString(), replaces: null } };
        return answer({ rev: graph.rev, scope: effectiveScope.report(), ...await writeSequenceNow(dataset, graph, built, timings, autoAdopt, req['sizes'] === false ? sizePlaybackFile(project) : undefined, effectiveScope) });
      }
      default: refuse('UNKNOWN_OP', `unknown op ${op}`, { alternatives: [...OPS.read, ...OPS.write] });
    }
  } catch (error) {
    if (error instanceof Refused) return { ok: false, op, refused: true, problems: error.problems, ms: { ...timings, total: ms(t0) } };
    if (error instanceof StaleRevision) return { ok: false, op, refused: true, problems: [{ code: 'STALE_REVISION', message: error.message, alternatives: [`read the graph again (rev ${error.current}) and resend with expectedRev ${error.current}`] }], ms: { ...timings, total: ms(t0) } };
    return { ok: false, op, error: errMsg(error), ms: { ...timings, total: ms(t0) } };
  }
}

function openFindings(project: Project, graph: Graph, givenChecked: Checked, givenIssues: PhysicalIssue[] | undefined, givenInvariants: InvariantReport): Problem[] {
  const findings = new Set<string>();
  const keys = new Set<string>();
  const problems = new Set<string>();
  for (const { receipt } of readReceipts(storePaths(graph.dataset).history)) {
    for (const id of receipt?.draft?.findings ?? []) findings.add(id);
    for (const key of receipt?.draft?.invariants ?? []) keys.add(key);
    for (const key of receipt?.draft?.problems ?? []) problems.add(key);
  }
  if (!findings.size && !keys.size && !problems.size) return [];
  const accepting = [...problems].some(k => k.startsWith('ACCEPTANCE_UNMATCHED|'));
  const model = givenChecked.model;
  const issues = findings.size || accepting ? (givenIssues ?? physicalIssues(proofOf(project, model, proofQueue(graph.dataset).unchecked))) : [];
  const physical = issues.filter(f => findings.has(f.identity));
  const invariants = keys.size ? givenInvariants.violations.filter(v => keys.has(violationKey(v))) : [];
  const standing = [...referenceProblems(graph), ...(accepting ? fillAcceptances({ ...graph, joins: [] }, structuredClone(graph), model, issues) : [])];
  const references = problems.size ? standing.filter(p => problems.has(problemKey(p))) : [];
  const open = 'found by a write and still in the graph';
  return [
    ...physical.map(f => ({ code: 'FINDING_OPEN', join: f.join, message: `${f.code}: ${f.message} (${f.sample} / ${f.join}), ${open}`, alternatives: ['fix it and write again'] })),
    ...invariants.map(v => ({ ...asProblem(v), code: 'FINDING_OPEN', message: `${asProblem(v).message}, ${open}` })),
    ...references.map(p => ({ ...p, code: 'FINDING_OPEN', message: `${p.code}: ${p.message}, ${open}` })),
  ];
}

const invariantsOf = (checked: Checked, graph: Graph): InvariantReport =>
  checkInvariants(checked.model, graph, { history: storePaths(graph.dataset).history, storedSha: storedGraphSha(graph.dataset) }, checked.kept.invariants ??= modelInvariants(checked.model));

async function sizesNow(project: Project, graph: Graph, timings: Record<string, number>, built: { doc: Json; meta: { steps: CompileResult['steps'] }; copyViews: Record<string, number[]> }, preview = false): Promise<{ doc: SizePlayback; file: string } | null> {
  const t = clock();
  const doc = await sizePlayback(project, graph, { beatMs: await builderBeatMs(), offGrid: [Object.fromEntries(project.space.dimensions.map(d => [d.id, d.min + d.step * 1.5 + 7]))], copyViews: built.copyViews, written: { doc: built.doc, steps: built.meta.steps, copyViews: built.copyViews } });
  timings['sizes'] = ms(t);
  if (!doc) return null;
  const problems = Object.entries(doc.families).flatMap(([family, row]) => row.problems.map(message => ({ code: 'SIZE_COMPILE_FAILED', message: `${family}: ${message}` })));
  if (problems.length && !preview) throw new Refused(problems);
  return { doc, file: sizePlaybackFile(project) };
}

async function writeSequenceNow(dataset: string, graph: Graph, built: { doc: Json; meta: Json & { steps: CompileResult['steps']; standing: Problem[]; findings: Finding[] }; checked: Checked; support?: SupportEvidence[] | undefined; partNames: Record<string, string>; copy: CopyContext; inputs: string; sizes: { doc: SizePlayback; file: string } | null; guide: Guide; patchCache?: PatchCache | undefined }, timings: Record<string, number>, adopting?: { marker: string; authority: Json }, clearSizesFile?: string, scope?: AuthoringScope): Promise<Json> {
  const project = await loadProject(dataset);
  const sameProject = built.checked.model.project.contentHash === project.contentHash && built.checked.model.project.directionalHash === project.directionalHash;
  const checked = sameProject ? built.checked : checkGraph(project, graph);
  const model = checked.model;
  const paths = storePaths(dataset);
  const support = sameProject ? built.support : undefined;
  const target = sequenceTarget(dataset);
  const destination = () => {
    const bytes = readIfFile(target);
    const read = bytes ? readSequenceRevision(target, dataset) : null;
    return { bytes, rev: read?.fileRev, served: read?.rev ?? null, sha: bytes ? sha256(bytes) : null };
  };
  const replaced = destination();
  let servedDoc: unknown = null;
  try { servedDoc = replaced.bytes ? JSON.parse(replaced.bytes.toString('utf8')) : null; } catch {}
  if (servedDoc !== null && !(await validateSequence(servedDoc)).ok) servedDoc = null;
  const servedSizes = built.sizes ? (() => {
    try {
      return fs.existsSync(built.sizes.file) ? JSON.parse(fs.readFileSync(built.sizes.file, 'utf8')) as Json : { families: {} };
    } catch {
      return { families: {} };
    }
  })() : null;
  const tq = clock();
  const gate = gateAgainstServed({ doc: built.doc, compiledCopy: { doc: built.doc, steps: built.meta.steps }, sizePlayback: built.sizes ? built.sizes.doc : null }, { doc: servedDoc, sizePlayback: servedSizes }, graph, project, model, support, gateScopeOf(scope));
  timings['gate'] = ms(tq);
  const t1 = clock();
  const out = await withLock(paths.lock.replace(/\.lock$/, '.write-sequence.lock'), async () => {
    const now = readGraph(dataset);
    if (now.rev !== graph.rev) refuse('STALE_REVISION', `the graph moved to revision ${now.rev} while revision ${graph.rev} was being written: nothing was written`, { alternatives: [`build with expectedRev ${now.rev}`] });
    if (JSON.stringify(now) !== JSON.stringify(graph) || proofInputIdentity(await loadProject(dataset)) !== built.inputs) refuse('PROOF_INPUTS_CHANGED', 'The graph or physical inputs changed after compilation, nothing was written');
    return commitLock(target, () => {
      const current = destination();
      if (current.sha !== replaced.sha) refuse('STALE_DESTINATION', `${target} is _rev ${String(current.rev)} sha256 ${String(current.sha)}, not the expected _rev ${String(replaced.rev)} sha256 ${String(replaced.sha)}: nothing was written`, { alternatives: ['build again'] });
      const files = [paths.report, paths.sequence, target, paths.patchCache, ...(built.sizes ? [built.sizes.file] : clearSizesFile ? [clearSizesFile] : []), ...(adopting ? [adopting.marker] : [])];
      const before = files.map(file => ({ file, bytes: readIfFile(file) }));
      try {
        if (current.served !== null && current.served > graph.rev) refuse('REVISION_BELOW_SERVED', `${target} is _rev ${current.served}, above graph revision ${graph.rev}: a project's revision only goes up, nothing was written`, { alternatives: [`renumber with expectedRev ${graph.rev} (or write the graph) to take a revision above it, then build again`] });
        const graphSha256 = storedGraphSha(dataset);
        const written = { ...built.doc, _rev: graph.rev };
        const writtenText = graphText(written);
        const writtenSha = sha256(writtenText);
        raiseRevisionMark(dataset, graph.rev, 'build');
        const sha = sha256(JSON.stringify(written));
        const summary = compileSummary({ ...built.meta, sequenceSha: sha, sequenceFile: path.relative(BUILDER_ROOT, target).split(path.sep).join('/') });
        writeOutput(paths.report, summary);
        appendReportReceipt(paths.history, 'compile', graph.rev, graphSha256, summary);
        atomicWriteFile(paths.sequence, Object.hasOwn(built.doc, '_rev') && built.doc['_rev'] === graph.rev ? writtenText : graphText(built.doc), { sync: true });
        atomicWriteFile(target, writtenText, { sync: true });
        if (supportsPatchCache(guideSamples(project, graph.covers))) writePatchCache(dataset, built.patchCache ? { ...built.patchCache, graphSha: graphSha256, sequenceSha: writtenSha } : buildPatchCache(project, graph, graphSha256, written, built.guide, writtenSha));
        if (built.sizes) writeOutput(built.sizes.file, built.sizes.doc);
        else if (clearSizesFile) rmIfFile(clearSizesFile);
        const wroteMarker = !!adopting && !fs.existsSync(adopting.marker);
        if (wroteMarker) writeOutput(adopting.marker, adopting.authority);
        const sizes = built.sizes ? {
          file: path.relative(BUILDER_ROOT, built.sizes.file).split(path.sep).join('/'),
          families: Object.fromEntries(Object.entries(built.sizes.doc.families).map(([f, x]) => [f, { moves: x.moves.length, points: Object.keys(x.tracks).length + Object.values(x.poses).reduce((n, v) => n + Object.keys(v).length, 0), offGridMm: x.offGridMm, problems: x.problems }])),
        } : null;
        return { sequence: target, sequenceSha: sha, sequenceRev: written['_rev'], graphRev: graph.rev, ...(wroteMarker ? { adopted: adopting.marker } : {}), partNames: writePartNames(dataset, built.partNames), sizes };
      } catch (error) {
        for (const { file, bytes } of before) {
          try {
            if (bytes) fs.writeFileSync(file, bytes);
            else rmIfFile(file);
          } catch {}
        }
        if (error instanceof Refused) throw error;
        refuse('SEQUENCE_WRITE_FAILED', `writing ${dataset} failed and every file was put back as it was: ${errMsg(error)}`, { alternatives: ['fix the cause and build again'] });
      }
    });
  }, 120000);
  timings['write'] = ms(t1);
  const physical = built.meta['physical'] as { status: string; findings: { code?: string }[]; accepted: { projectWide?: unknown }[] };
  const counted = (list: { code?: unknown }[]) => ({ count: list.length, byCode: countByCode(list) });
  const gateList = (list: GateFailure[]) => ({ ...counted(list), failures: list.slice(0, 50).map(f => ({ rule: f.rule, code: f.code, stage: f.stage, step: f.step, part: f.part, ...(f.severity ? { severity: f.severity } : {}) })) });
  const invariants = invariantsOf(checked, graph);
  const open = openFindings(project, graph, checked, sameProject ? (built.meta['physical'] as { findings: PhysicalIssue[] } | undefined)?.findings : undefined, invariants);
  const totalBuilds = guideSamples(project, graph.covers).length;
  const partial = model.samples.length < totalBuilds || scope?.mode === 'scoped';
  const coverage = partial ? { mode: 'scoped', builds: model.samples.length, totalBuilds, ...(scope?.mode === 'scoped' ? { joins: scope.joins.size, totalJoins: scope.totalJoins } : {}), note: 'measured only in the builds and joins in scope: run gate with scope "full" for the whole guide' } : null;
  return {
    ...out, ...(coverage ? { coverage } : {}), steps: built.meta.steps.length, standing: built.meta.standing, report: paths.report,
    gate: { status: gate.report.status, served: gate.served, new: gateList(gate.added), carried: gateList(gate.carried), fixed: gateList(gate.fixed) },
    invariants: { ok: invariants.ok, ...(coverage ? { scoped: true } : {}), ...counted(invariants.violations.map(x => ({ code: `INVARIANT_${x.invariant}_${x.code}` }))) },
    findings: { compiled: counted(built.meta.findings), open: { count: open.length, ...(coverage ? { scoped: true } : {}), first: open.slice(0, 50) }, physical: { status: physical.status, ...counted(physical.findings), accepted: physical.accepted.length, ...(physical.accepted.some(a => a.projectWide) ? { acceptedProjectWide: physical.accepted.filter(a => a.projectWide).length } : {}) }, warnings: counted((built.meta['warnings'] ?? []) as { code?: unknown }[]) },
  };
}

function writePartNames(dataset: string, names: Record<string, string>): Json {
  const file = partNamesFile(dataset), count = Object.keys(names).length;
  let current: Json | null = null;
  try { current = JSON.parse(fs.readFileSync(file, 'utf8')) as Json; } catch { current = null; }
  if (current && !(typeof current['generated'] === 'string' && current['generated'].startsWith('written by the join graph '))) return { written: false, file: path.relative(BUILDER_ROOT, file), reason: 'the project has its own part name table', names: count };
  if (!count) return { written: false, names: 0 };
  writeOutput(file, { version: 1, generated: PART_NAMES_MARKER, names });
  return { written: true, file: path.relative(BUILDER_ROOT, file), names: count };
}

interface Guide {
  checked: Checked;
  compiled: Omit<CompileResult, 'doc'>;
  text: string;
  partNames: Record<string, string>;
  copy: CopyContext;
  copyViews: Record<string, number[]>;
  offences: CopyOffence[];
  forward: Problem[];
  loose: Problem[]
}
let keptGuide: { project: Project; graph: string; inputs: string; beatMs: number; guide: Guide } | null = null;
async function guideOf(project: Project, graph: Graph, inputs: string, keep: boolean, done: (step: string, t: number) => void, givenChecked?: Checked): Promise<{ guide: Guide; doc: Json }> {
  const gText = JSON.stringify(graph), beatMs = await builderBeatMs();
  if (!givenChecked && keep && keptGuide && keptGuide.project === project && keptGuide.graph === gText && keptGuide.inputs === inputs && keptGuide.beatMs === beatMs) {
    done('kept', clock());
    return { guide: keptGuide.guide, doc: JSON.parse(keptGuide.guide.text) as Json };
  }
  if (keep && !givenChecked) keptGuide = null;
  const forward = reverseAuthoringProblems(graph, j => suppliedFormOf(project, graph, j));
  const tc = clock();
  const checked = givenChecked ?? checkGraph(project, graph);
  done('check', tc);
  const loose = looseInstanceProblems(checked.model).filter(p => !forward.some(f => f.join === p.join));
  const t2 = clock();
  const compiled = sharingParts(() => compileGraph(checked.model, { beatMs, layoutCopies: false }), occTable(project));
  const tt = clock();
  frameCopies(compiled.doc, new Set(compiled.cameraSlots.filter(s => s.keepsView).map(s => s.key)));
  const copyViews = layoutCopyGrids(compiled.doc, compiled.copyLayouts);
  const coverAuthored = new Set(Object.entries(checked.model.graph.presentation.steps ?? {}).flatMap(([id, step]) => step.camera?.cover?.view !== undefined ? [id] : []));
  compiled.errors.push(...coverTileProblems(compiled.doc, new Map(compiled.steps.map(st => [st.key, st.join])), coverAuthored));
  done('cameras', tt);
  const partNames = partNamesOf(checked.model);
  const copy = copyContext(project, checked.model, compiled);
  const copyCheck = effectiveCopyContext(graph.dataset, partNames, copy);
  const offences = [...validateCopy(compiled.doc, copyCheck), ...graph.joins.flatMap(j => j.name ? validateCopyString(j.name, { path: `joins[${JSON.stringify(j.id)}].name`, step: j.id }, copyCheck, false, 'name') : [])];
  done('compile', t2);
  const seq = compiled.doc['seq'] as Json;
  const stages = Object.fromEntries(Object.keys((seq['stageTimelines'] ?? {}) as Json).map(id => [id, { joinGraphRev: graph.rev }]));
  const doc: Json = { ...compiled.doc, seq: { ...seq, authority: { ...(seq['authority'] as Json), joinGraphRev: graph.rev, stages } } };
  const t3 = clock();
  const validation = await validateSequence(doc);
  done('validate', t3);
  if (!validation.ok) throw new Refused(validation.problems.map(m => ({ code: 'SEQUENCE_INVALID', message: m })));
  const { doc: _doc, ...rest } = compiled;
  const guide: Guide = { checked, compiled: rest, text: keep && !givenChecked ? JSON.stringify(doc) : '', partNames, copy, copyViews, offences, forward, loose };
  if (keep && !givenChecked) keptGuide = { project, graph: gText, inputs, beatMs, guide };
  return { guide, doc };
}
type CompileOpts = { untitled?: 'allow'; proof?: false; keep?: true; onProgress?: (p: Progress) => void; arrivals?: ArrivalScope; scope?: AuthoringScope; checked?: Checked };
type CompileNowResult = { doc: Json; meta: Json & { steps: CompileResult['steps']; standing: Problem[]; findings: Finding[]; lint?: Finding[] }; checked: Checked; support?: SupportEvidence[]; partNames: Record<string, string>; copy: CopyContext; inputs: string; copyViews: Record<string, number[]>; cameraSlots: CompileResult['cameraSlots']; guide: Guide };
async function compileNow(project: Project, graph: Graph, timings: Record<string, number>, opts: CompileOpts = {}): Promise<CompileNowResult> {
  const inputs = proofInputIdentity(project);
  const done = (step: string, t: number): void => {
    timings[step] = ms(t);
    opts.onProgress?.({ phase: 'compile', step, ms: timings[step] });
  };
  const { guide, doc } = await guideOf(project, graph, inputs, opts.keep === true, done, opts.checked);
  return finishCompileNow(project, graph, guide, doc, inputs, timings, opts);
}
async function finishCompileNow(project: Project, graph: Graph, guide: Guide, doc: Json, inputs: string, timings: Record<string, number>, opts: CompileOpts = {}): Promise<CompileNowResult> {
  const done = (step: string, t: number): void => {
    timings[step] = ms(t);
    opts.onProgress?.({ phase: 'compile', step, ms: timings[step] });
  };
  const { checked, compiled, partNames, copy, copyViews } = guide;
  const collected = findingCollector();
  collected.add('forward', guide.forward);
  collected.add('forward', guide.loose);
  collected.add('graph', checked.errors);
  if (opts.untitled !== 'allow') collected.add('title', compiled.untitled);
  collected.add('copy', guide.offences.filter(o => !(opts.untitled === 'allow' && o.rule === 'EMPTY_TITLE')));
  collected.add('compile', compiled.errors);
  const reported = collected.finish(checked.model);
  const warnings = [...checked.warnings, ...compiled.warnings];
  const reportedJoins = new Set<string>();
  const reportedSteps = new Set<string>();
  for (const f of reported) {
    if (f.join) reportedJoins.add(f.join);
    for (const key of f.steps) reportedSteps.add(key);
  }
  const marked = (step: CompileResult['steps'][number]): string[] => !reportedJoins.has(step.join) && !reportedSteps.has(step.key) ? [] : [...new Set(reported.filter(f => f.join === step.join || f.steps.includes(step.key)).map(f => f.code))];
  if (opts.proof === false) {
    const steps = compiled.steps.map(step => {
      const codes = marked(step);
      return { ...step, ...(codes.length ? { findings: codes } : {}) };
    });
    return { doc, meta: { format: 'monolith-join-compile-report-v1', dataset: graph.dataset, graphRev: graph.rev, steps, stats: compiled.stats, warnings, standing: checked.errors, findings: reported }, checked, partNames, copy, inputs, copyViews, cameraSlots: compiled.cameraSlots, guide };
  }
  const scoped = opts.scope?.mode === 'scoped' ? opts.scope : null;
  const tp = clock();
  const queue = proofQueue(project.dataset);
  const rows = proofOf(project, checked.model, queue.unchecked, undefined, scoped?.joins, scoped?.families);
  const findings = physicalIssues(rows);
  const support = supportFromProofRows(rows, queue);
  const accept = acceptanceLookup(checked.model);
  const accepted = findings.flatMap(f => {
    const by = acceptedBy(checked.model, f, accept);
    return by ? [{ identity: f.identity, ...by }] : [];
  });
  const acceptedIds = new Set(accepted.map(a => a.identity));
  const unmeasured = !!scoped && (scoped.families.size < new Set(guideSamples(project, graph.covers).map(s => s.family)).size || scoped.samples.length < scoped.totalBuilds || compiled.steps.some(step => !scoped.joins.has(step.join)));
  const physical = { status: findings.some(f => !acceptedIds.has(f.identity)) ? 'incomplete' : unmeasured ? 'scoped' : accepted.length ? 'accepted-with-exceptions' : 'proven', findings, accepted };
  const open = new Set(rows.flatMap(f => f.joins.filter(j => j.status === 'pending' || j.status === 'unchecked').map(j => j.join)));
  const pendingSet = new Set(queue.pending);
  const findingsByJoin = new Map<string, PhysicalIssue[]>();
  for (const f of findings) pushTo(findingsByJoin, f.join, f);
  const checkOf = (join: string): string => {
    if (scoped && !scoped.joins.has(join)) return 'unchecked';
    const own = findingsByJoin.get(join) ?? [];
    if (open.has(join) || own.some(f => f.code === 'CAD_GEOMETRY_GAP')) return pendingSet.has(join) ? 'checking' : 'unchecked';
    return own.some(f => !acceptedIds.has(f.identity)) ? 'collision' : own.length ? 'accepted' : 'clear';
  };
  done('proof', tp);
  const tl = clock();
  const lintFound = hardwareLint(checked.model, scoped ? [...scoped.joins] : undefined, graph);
  let rests: Awaited<ReturnType<typeof restLint>> | null = null;
  let played: Awaited<ReturnType<typeof playedOverlaps>> | null = null;
  if (opts.arrivals) {
    const effectiveArrivals: ArrivalScope = opts.arrivals === 'all' && scoped ? [...scoped.joins] : opts.arrivals;
    const docText = JSON.stringify(doc);
    const scopeText = JSON.stringify([effectiveArrivals, scoped ? scoped.samples.map(s => s.code) : 'all']);
    const restsHit = keptRests && keptRests.project === project && keptRests.doc === docText && keptRests.scope === scopeText && keptRests.rev === graph.rev ? keptRests.run : null;
    const playedHit = keptPlayed && keptPlayed.project === project && keptPlayed.doc === docText && keptPlayed.scope === scopeText ? keptPlayed.run : null;
    const joins = effectiveArrivals === 'all' ? null : new Set(effectiveArrivals);
    const keys = joins ? new Set(compiled.steps.filter(st => joins.has(st.join)).map(st => st.key)) : undefined;
    const codes = (scoped ? scoped.samples : [...project.checkSamples.values()]).filter(s => s.stored && covered(graph.covers, s)).map(s => s.code);
    const joinOf = new Map(compiled.steps.map(st => [st.key, st.join]));
    const empty = !!keys && !keys.size;
    const shared = (!restsHit || !playedHit) && !empty ? await openPlaybackRig(project, doc, { requireLib: true }) : null;
    try {
      rests = restsHit ?? (keptRests = { project, doc: docText, scope: scopeText, rev: graph.rev, run: empty ? { findings: [], steps: 0, ms: 0 } : await restLint(project, doc, codes, joinOf, viewJoinFacts(checked.model), keys, shared ?? undefined) }).run;
      played = playedHit ?? (keptPlayed = { project, doc: docText, scope: scopeText, run: empty ? { findings: [], steps: 0, pairs: 0, samples: [], ms: 0 } : await playedOverlaps(project, doc, codes, joinOf, keys, shared ?? undefined) }).run;
    } finally { shared?.close(); }
  }
  const lint = lintFindings([...lintFound, ...(rests?.findings ?? []), ...(played?.findings ?? [])], checked.model);
  const lintByStep = new Map<string, string[]>();
  done('lint', tl);
  for (const f of lint) for (const key of f.steps) pushTo(lintByStep, key, f.code);
  const steps = compiled.steps.map(step => {
    const codes = marked(step);
    const lints = [...new Set(lintByStep.get(step.key) ?? [])];
    return { ...step, check: checkOf(step.join), ...(codes.length ? { findings: codes } : {}), ...(lints.length ? { lint: lints } : {}) };
  });
  const meta = {
    format: 'monolith-join-compile-report-v1', dataset: graph.dataset, graphRev: graph.rev, ...(opts.scope ? { scope: compactScope(opts.scope) } : {}), steps, stats: compiled.stats, warnings, standing: checked.errors, findings: reported, physical, lint,
    lintScope: { model: scoped ? `${scoped.joins.size} of ${scoped.totalJoins} joins in ${scoped.samples.length} of ${scoped.totalBuilds} builds (${scoped.reason})` : 'every join', rests: rests ? { steps: rests.steps, ms: rests.ms, scope: scoped ? 'scoped' : Array.isArray(opts.arrivals) ? 'joins named' : 'all' } : 'not measured', played: played ? { steps: played.steps, pairs: played.pairs, samples: played.samples, ms: played.ms } : 'not measured' },
  };
  if (proofInputIdentity(await loadProject(graph.dataset)) !== inputs) refuse('PROOF_INPUTS_CHANGED', 'Physical inputs changed during compilation, nothing was written');
  return { doc, meta, checked, support, partNames, copy, inputs, copyViews, cameraSlots: compiled.cameraSlots, guide };
}

type ArrivalScope = 'all' | readonly string[];
let keptPlayed: { project: Project; doc: string; scope: string; run: Awaited<ReturnType<typeof playedOverlaps>> } | null = null;
let keptRests: { project: Project; doc: string; scope: string; rev: number; run: Awaited<ReturnType<typeof restLint>> } | null = null;

const lintFindings = (found: readonly LintFinding[], model: GraphModel): Finding[] =>
  found.map(f => {
    const finding = findingOf(f, 'lint', model);
    const step = f.detail?.['step'];
    return typeof step === 'string' ? { ...finding, steps: [step] } : finding;
  });

let validator: Promise<(doc: unknown) => string[]> | null = null;
async function validateSequence(doc: unknown): Promise<{ ok: boolean; problems: string[] }> {
  validator ??= (async () => {
    const fn = ((await import(pathToFileURL(path.join(BUILDER_ROOT, 'core', 'sequence-storage.js')).href) as Json)['sequenceDocProblems']) as (d: unknown) => unknown;
    return (d: unknown) => {
      const result = fn(d);
      const list = Array.isArray(result) ? result : isRecord(result) && Array.isArray(result['problems']) ? result['problems'] as unknown[] : [];
      return list.map(p => typeof p === 'string' ? p : JSON.stringify(p));
    };
  })();
  const problems = (await validator)(doc);
  return { ok: problems.length === 0, problems };
}

export { emptyGraph, GRAPH_FORMAT };
