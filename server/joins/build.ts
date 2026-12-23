import fs from 'node:fs';
import path from 'node:path';
import { FullOutputError, fullOutputCap, fullOutputPath, writeCappedJson } from '../check_output.ts';
import { datasetDocument } from '../dataset_documents.ts';
import { commitLock } from '../files.ts';
import { guideText } from '../guide_file.ts';
import { areaFolderRel } from '../project_files.ts';
import { camerasInside } from './camera_check.ts';
import { type Checked, checkGraph } from './check.ts';
import { type CompileResult, compileGraph } from './compile.ts';
import { copyContext, effectiveCopyContext, PART_NAMES_MARKER, partNamesFile, validateCopy, validateCopyString } from './copy.ts';
import { type Finding, findingCollector, lintFindings, openKey, overBuilds, problemKey } from './findings.ts';
import { acceptanceLookup, acceptedBy, type PhysicalIssue, physicalIssues, proofOf } from './geometry.ts';
import { hardwareLint, type LintFinding } from './hardware_lint.ts';
import { appendReportReceipt, compileSummary, fullReportReceipt, gateSummary, readReceipts } from './history.ts';
import { proofInputIdentity } from './inputs.ts';
import { asProblem, checkInvariants, type InvariantReport, modelInvariants, type Violation, violationKey } from './invariants.ts';
import { withLock } from './locks.ts';
import { openPlaybackRig } from './mesh_library.ts';
import { type Graph, GRAPH_FORMAT, type Problem, refuse, Refused, reverseAuthoringProblems } from './model.ts';
import { partNamesOf } from './names.ts';
import { playedOverlaps } from './played_overlap.ts';
import { BUILDER_ROOT, covered, familyLabel, fileStamp, guideSamples, loadProject, type Project, type Sample } from './project.ts';
import { proofQueue } from './proof.ts';
import { looseInstanceProblems, suppliedFormOf } from './resolve.ts';
import { restLint, viewJoinFacts } from './rest_lint.ts';
import { type AuthoringScope, writeScopeBaseline } from './scope.ts';
import { sizeRecipeFile, Sizes } from './sizes.ts';
import { graphAt, raiseRevisionMark, readGraph, readGuideRevision, storePaths, storedGraphSha, withStoreLock, writeOutput } from './store.ts';
import { atomicWriteFile, countByCode, errMsg, into, pushTo, sha256 } from './util.ts';
import { referenceProblems } from './vars.ts';

type Json = Record<string, unknown>;
export type CompileProgress = { phase: 'compile'; step: string; ms: number };
export type OnProgress = (p: CompileProgress) => void;
const clock = (): number => performance.now();
const ms = (t0: number): number => Math.round((clock() - t0) * 10) / 10;
const readIfFile = (file: string): Buffer | null => fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file) : null;
const counted = (list: readonly { code?: unknown }[]): Json => ({ count: list.length, byCode: countByCode(list) });
const openBefore = (file: string): string[] | null => { try { return (JSON.parse(fs.readFileSync(file, 'utf8')) as { open?: string[] }).open ?? null; } catch { return null; } };
const PLAYED_CODES = ['HAND_REST_HAS_STABLE_FACE', 'PLAYED_PASS_THROUGH', 'REST_NOT_LARGEST'];
const openAfter = (before: readonly string[] | null, open: readonly string[], scope: AuthoringScope, arrivals: boolean): string[] => [...new Set([...open, ...(before ?? []).filter(key => { const [code = '', join = ''] = key.split('|'); return (scope.mode === 'scoped' && !scope.joins.has(join)) || (!arrivals && PLAYED_CODES.includes(code)); })])].sort();

export interface Compiled { project: Project; graph: Graph; checked: Checked; inputs: string; made: CompileResult; partNames: Record<string, string>; findings: Finding[]; warnings: Problem[] }
let kept: { project: Project; of: string; compiled: Compiled } | null = null;
const joinsOf = ({ pages }: CompileResult): Map<string, string> => new Map([...pages].map(([page, { join }]) => [page, join]));
export const forgetCompiled = (dataset: string): void => { if (kept?.project.dataset === dataset) kept = null; };

export function compileNow(project: Project, graph: Graph, timings: Record<string, number>, opts: { untitled?: 'allow'; keep?: true; sizes?: boolean; onProgress?: OnProgress | undefined } = {}): Compiled {
  const inputs = proofInputIdentity(project), sized = opts.sizes === true && fileStamp(sizeRecipeFile(project)), of = JSON.stringify([graph, inputs, opts.untitled ?? '', sized]), done = (step: string, t: number): void => { timings[step] = ms(t); opts.onProgress?.({ phase: 'compile', step, ms: timings[step] }); };
  if (kept?.project === project && kept.of === of) return kept.compiled;
  kept = null;
  const tc = clock(), checked = checkGraph(project, graph), { model } = checked;
  done('check', tc);
  const ts = clock(), sizes = sized ? Sizes.of(model) : null;
  if (sizes) done('sizes', ts);
  const t = clock(), made = compileGraph(model, sizes), partNames = partNamesOf(model), copy = effectiveCopyContext(graph.dataset, partNames, copyContext(project, model));
  done('compile', t);
  const tk = clock(), forward = reverseAuthoringProblems(graph, join => suppliedFormOf(project, graph, join)), found = findingCollector();
  found.add('forward', forward);
  found.add('forward', looseInstanceProblems(model).filter(p => !forward.some(f => f.join === p.join)));
  found.add('graph', checked.errors);
  if (opts.untitled !== 'allow') found.add('title', made.untitled);
  found.add('copy', [...validateCopy(made.guide, copy, made.builds).filter(o => !(opts.untitled === 'allow' && o.rule === 'EMPTY_TITLE')), ...graph.joins.flatMap(j => j.name ? validateCopyString(j.name, { path: `joins[${JSON.stringify(j.id)}].name`, step: j.id }, copy, false, 'name') : [])]);
  found.add('compile', overBuilds(made.errors));
  found.add('camera', camerasInside(made.guide, project, model.samples.filter(sm => project.checkSamples.get(sm.sample.family)?.key === sm.sample.key), joinsOf(made)));
  done('findings', tk);
  const compiled = { project, graph, checked, inputs, made, partNames, findings: found.finish(model), warnings: [...checked.warnings, ...overBuilds(made.warnings)] };
  if (opts.keep) kept = { project, of, compiled };
  return compiled;
}

type Physical = { status: string; findings: PhysicalIssue[]; accepted: { identity: string; projectWide?: unknown }[] };
export type Report = Json & { steps: Json[]; standing: Problem[]; findings: Finding[]; warnings: Problem[]; physical: Physical; lint: Finding[]; open: string[] };
let played: { project: Project; of: string; rests: Awaited<ReturnType<typeof restLint>>; overlaps: Awaited<ReturnType<typeof playedOverlaps>> } | null = null;

export async function reportOf({ project, graph, checked, inputs, made, findings, warnings }: Compiled, timings: Record<string, number>, opts: { scope: AuthoringScope; arrivals?: boolean; onProgress?: OnProgress | undefined }): Promise<Report> {
  const done = (step: string, t: number): void => { timings[step] = ms(t); opts.onProgress?.({ phase: 'compile', step, ms: timings[step] }); }, { model } = checked, scoped = opts.scope.mode === 'scoped' ? opts.scope : null;
  const tp = clock(), queue = proofQueue(project.dataset), rows = proofOf(project, model, queue.unchecked, undefined, scoped?.joins, scoped?.families), issues = physicalIssues(rows), accept = acceptanceLookup(model);
  const accepted = issues.flatMap(issue => { const by = acceptedBy(model, issue, accept); return by ? [{ identity: issue.identity, ...by }] : []; }), acceptedIds = new Set(accepted.map(({ identity }) => identity)), pending = new Set(queue.pending);
  const unmeasured = !!scoped && (scoped.families.size < new Set(guideSamples(project, graph.covers).map(s => s.family)).size || scoped.samples.length < scoped.totalBuilds || made.steps.some(step => !scoped.joins.has(step.join)));
  const physical: Physical = { status: issues.some(issue => !acceptedIds.has(issue.identity)) ? 'incomplete' : unmeasured ? 'scoped' : accepted.length ? 'accepted-with-exceptions' : 'proven', findings: issues, accepted };
  const waits = new Set(rows.flatMap(row => row.joins.filter(join => join.status === 'pending' || join.status === 'unchecked').map(({ join }) => join))), issuesOf = new Map<string, PhysicalIssue[]>();
  for (const issue of issues) pushTo(issuesOf, issue.join, issue);
  const checkOf = (join: string): string => {
    const own = issuesOf.get(join) ?? [];
    if (scoped && !scoped.joins.has(join)) return 'unchecked';
    if (waits.has(join) || own.some(issue => issue.code === 'CAD_GEOMETRY_GAP')) return pending.has(join) ? 'checking' : 'unchecked';
    return own.some(issue => !acceptedIds.has(issue.identity)) ? 'collision' : own.length ? 'accepted' : 'clear';
  };
  done('proof', tp);
  const tl = clock(), found: LintFinding[] = [...hardwareLint(model, scoped ? [...scoped.joins] : undefined, graph)];
  let play: typeof played = null;
  if (opts.arrivals) {
    const joinOf = joinsOf(made), keys = scoped ? new Set([...joinOf].flatMap(([page, join]) => scoped.joins.has(join) ? [page] : [])) : undefined, codes = (scoped ? scoped.samples : [...project.checkSamples.values()]).filter(sample => sample.stored && covered(graph.covers, sample)).map(sample => sample.code);
    const of = sha256(JSON.stringify([inputs, graph, made.guide, keys && [...keys], codes]));
    if (played?.project !== project || played.of !== of) {
      const rig = keys && !keys.size ? null : await openPlaybackRig(project, made.guide, { requireLib: true });
      try {
        played = rig ? { project, of, rests: await restLint(project, made.guide, codes, joinOf, viewJoinFacts(model), keys, rig), overlaps: await playedOverlaps(project, made.guide, codes, joinOf, keys, rig) } : { project, of, rests: { findings: [], steps: 0, ms: 0 }, overlaps: { findings: [], steps: 0, pairs: 0, samples: [], ms: 0 } };
      } finally { rig?.close(); }
    }
    play = played;
    found.push(...play.rests.findings, ...play.overlaps.findings);
  }
  const stepOf = (page: string): string => made.pages.get(page)?.step ?? page, lint = lintFindings(found, model), codesOf = new Map<string, Set<string>>(), lintOf = new Map<string, Set<string>>();
  for (const finding of findings) for (const step of new Set([...finding.steps.map(stepOf), ...made.steps.flatMap(own => own.join === finding.join ? [own.key] : [])])) into(codesOf, step, () => new Set()).add(finding.code);
  for (const finding of lint) for (const step of finding.steps) into(lintOf, stepOf(step), () => new Set()).add(finding.code);
  done('lint', tl);
  if (proofInputIdentity(await loadProject(graph.dataset)) !== inputs) refuse('PROOF_INPUTS_CHANGED', 'Physical inputs changed during compilation, nothing was written');
  const { mode, reason, impactedJoins, totalJoins, impactedBuilds, totalBuilds } = opts.scope.report();
  return {
    format: 'monolith-join-compile-report-v1', dataset: graph.dataset, graphRev: graph.rev, scope: { mode, reason, impactedJoins, totalJoins, impactedBuilds, totalBuilds },
    steps: made.steps.map(step => ({ ...step, check: checkOf(step.join), ...(codesOf.has(step.key) ? { findings: [...codesOf.get(step.key) ?? []] } : {}), ...(lintOf.has(step.key) ? { lint: [...lintOf.get(step.key) ?? []] } : {}) })),
    stats: made.stats, warnings, standing: checked.errors, findings, physical, lint, open: [...new Set([...findings, ...warnings, ...lint].map(openKey))].sort(),
    lintScope: {
      model: scoped ? `${scoped.joins.size} of ${scoped.totalJoins} joins in ${scoped.samples.length} of ${scoped.totalBuilds} builds (${scoped.reason})` : 'every join',
      rests: play ? { steps: play.rests.steps, ms: play.rests.ms, scope: scoped ? 'scoped' : 'all' } : 'not measured', played: play ? { steps: play.overlaps.steps, pairs: play.overlaps.pairs, samples: play.overlaps.samples, ms: play.overlaps.ms, scope: scoped ? 'scoped' : 'all' } : 'not measured',
    },
  };
}

export const invariantsOf = (checked: Checked, graph: Graph): InvariantReport =>
  checkInvariants(checked.model, graph, { history: storePaths(graph.dataset).history, storedSha: storedGraphSha(graph.dataset) }, checked.kept.invariants ??= modelInvariants(checked.model));

export function filterInvariants(report: InvariantReport, scope: AuthoringScope): InvariantReport {
  if (scope.mode !== 'scoped') return report;
  const keep = (v: Violation): boolean => !v.join || scope.joins.has(v.join), violations = report.violations.filter(keep), information = report.information.filter(keep), of = (list: Violation[], n: number): number => list.filter(v => v.invariant === n).length;
  const invariants = Object.fromEntries(([1, 2, 3, 4, 5, 6] as const).map(n => [n, { ok: !of(violations, n), violations: of(violations, n), information: of(information, n) }])) as InvariantReport['invariants'];
  return { ...report, ok: !violations.length, invariants, violations, information };
}

export type OpenFailures = { joins: Set<string>; families: Set<string>; samples: Set<string>; global: boolean };
export function openFailuresOf(project: Project, graph: Graph, problems: readonly { join?: string | undefined; sample?: string | undefined }[]): OpenFailures {
  const open: OpenFailures = { joins: new Set(), families: new Set(), samples: new Set(), global: false }, joins = new Set(graph.joins.map(join => join.id)), builds = new Map<string, Sample[]>();
  for (const sample of guideSamples(project, graph.covers)) for (const name of new Set([sample.key, sample.label, sample.code, sample.family, familyLabel(sample.family)])) if (name) pushTo(builds, name, sample);
  for (const { join, sample } of problems) {
    if (join && joins.has(join)) open.joins.add(join); else open.global = true;
    for (const name of sample === undefined ? [] : builds.has(sample) ? [sample] : sample.split(', ')) {
      const named = builds.get(name);
      if (!named) open.global = true;
      for (const { key, label, code, family } of named ?? []) { open.families.add(family); if ([key, label, code].includes(name)) open.samples.add(key); }
    }
  }
  return open;
}

export async function verifyGuide(project: Project, graph: Graph, graphSha: string | null, scope: AuthoringScope, req: Json, timings: Record<string, number>, onProgress?: OnProgress): Promise<Json> {
  const { dataset } = graph, limit = Math.max(0, Number(req['limit'] ?? 50)), scopeInputs = proofInputIdentity(project, true), compiled = compileNow(project, graph, timings, { sizes: true, onProgress }), report = await reportOf(compiled, timings, { scope, onProgress });
  const ti = clock(), invariants = filterInvariants(invariantsOf(compiled.checked, graph), scope), inScope = <T extends Pick<Problem, 'join'>>(list: readonly T[]): T[] => scope.mode === 'scoped' ? list.filter(p => !p.join || scope.joins.has(p.join)) : [...list], findings = inScope(report.findings), { physical } = report;
  timings['invariants'] = ms(ti);
  const acceptedIds = new Set(physical.accepted.map(({ identity }) => identity)), issues = physical.findings.filter(issue => !acceptedIds.has(issue.identity)), open = openFailuresOf(project, graph, [...invariants.violations, ...findings, ...issues]);
  if (scope.mode === 'full') writeScopeBaseline(dataset, project, graph.rev, graphSha, { proofInputIdentity: scopeInputs, openFailureJoins: open.joins, openFailureFamilies: open.families, openFailureSamples: open.samples, hasGlobalFailure: open.global });
  const answer: Json = {
    rev: graph.rev, graphFormat: GRAPH_FORMAT, scope: scope.report(), admitted: invariants.ok && !findings.length && !issues.length, guideSha: sha256(JSON.stringify(compiled.made.guide)), steps: compiled.made.steps.length,
    invariants: { ok: invariants.ok, invariants: invariants.invariants, violations: invariants.violations.length, first: invariants.violations.slice(0, limit), information: invariants.information },
    findings: { ok: !findings.length, ...counted(findings), first: findings.slice(0, limit) }, physical: { status: physical.status, ...counted(issues), accepted: physical.accepted.length, first: issues.slice(0, limit) },
  };
  appendReportReceipt(storePaths(dataset).history, 'gate', graph.rev, graphSha, gateSummary(answer));
  if (req['full'] !== true) return answer;
  try {
    const file = fullOutputPath(null, `joins-gate-${dataset}`, 'gate.json', process.env, [BUILDER_ROOT]);
    return { ...answer, full: { path: file, bytes: writeCappedJson(file, fullOutputCap(req['fullCapMb'] ?? null), { rev: graph.rev, invariants: invariants.violations, findings, physical: issues }), note: 'single-use: read it, then delete it' } };
  } catch (error) {
    if (error instanceof FullOutputError) refuse('FULL_OUTPUT_REFUSED', error.message);
    throw error;
  }
}

export async function storeGuide(project: Project, graph: Graph, graphSha: string | null, scope: AuthoringScope, req: Json, timings: Record<string, number>, onProgress?: OnProgress): Promise<Json> {
  const { dataset } = graph, paths = storePaths(dataset), full = req['report'] === 'full', arrivals = req['arrivals'] !== false, sizes = req['sizes'] !== false;
  if (req['report'] !== undefined && !['full', 'summary'].includes(String(req['report']))) refuse('BAD_SHAPE', 'compile report is full or summary');
  for (const flag of ['arrivals', 'sizes']) if (req[flag] !== undefined && typeof req[flag] !== 'boolean') refuse('BAD_SHAPE', `compile ${flag} is true or false`);
  if (req['rev'] !== undefined && req['rev'] !== graph.rev) {
    const rev = Number(req['rev']);
    if (req['write'] !== false) refuse('BAD_SHAPE', 'compile of a past revision regenerates its report and writes nothing: pass write: false');
    const past = Number.isInteger(rev) ? graphAt(dataset, graph, rev) : null;
    if (!past) refuse('UNKNOWN_REVISION', `${dataset} has no revision ${String(req['rev'])} its history can read back (it is at ${graph.rev})`);
    const known = full ? null : fullReportReceipt(paths.history, 'compile', rev, past.sha256);
    if (known) return { rev, kept: true, ...known };
    const report = await reportOf(compileNow(project, { ...past.graph, rev }, timings, { sizes }), timings, { scope, arrivals });
    return { rev, regenerated: true, ...(full ? report : compileSummary(report)) };
  }
  const compiled = compileNow(project, graph, timings, { keep: true, sizes, onProgress }), report = await reportOf(compiled, timings, { scope, arrivals, onProgress }), summary = compileSummary(report), t = clock();
  if (req['write'] !== false) withStoreLock(dataset, (current, currentSha) => {
    if (current.rev !== graph.rev || currentSha !== graphSha) refuse('STALE_REVISION', `the graph moved to revision ${current.rev} while revision ${graph.rev} was being compiled: nothing was written`, { alternatives: ['compile again'] });
    atomicWriteFile(paths.sequence, guideText(compiled.made.guide), { sync: true });
    writeOutput(paths.report, { ...summary, open: openAfter(openBefore(paths.report), report.open, scope, arrivals) });
    appendReportReceipt(paths.history, 'compile', graph.rev, graphSha, summary);
  });
  timings['write'] = ms(t);
  return { rev: graph.rev, scope: scope.report(), sequence: req['write'] !== false ? paths.sequence : null, ...(full ? report : summary) };
}

function openFindings({ project, graph, checked }: Compiled, issues: readonly PhysicalIssue[], invariants: InvariantReport): Problem[] {
  const drafts = readReceipts(storePaths(graph.dataset).history).map(({ receipt }) => receipt?.draft), named = (key: 'findings' | 'invariants' | 'problems'): Set<string> => new Set(drafts.flatMap(draft => draft?.[key] ?? [])), [findings, broken, problems] = [named('findings'), named('invariants'), named('problems')];
  const open = 'found by a write and still in the graph', standing = problems.size ? referenceProblems(graph).filter(p => problems.has(problemKey(p))) : [];
  const unmatched = [...problems].some(key => key.startsWith('ACCEPTANCE_UNMATCHED|')) ? graph.joins.flatMap(join => (join.intent?.acceptances ?? []).flatMap(({ identity, code }) => physicalIssues(proofOf(project, checked.model, proofQueue(graph.dataset).unchecked)).some(issue => issue.identity === identity && issue.code === code && issue.join === join.id) ? [] : [{ code: 'ACCEPTANCE_UNMATCHED', join: join.id, message: `${join.id} accepts ${code} ${identity.slice(0, 12)}, which is not a current finding of it: an acceptance names the exact finding it accepts` }])) : [];
  return [
    ...issues.filter(issue => findings.has(issue.identity)).map(issue => ({ code: 'FINDING_OPEN', join: issue.join, message: `${issue.code}: ${issue.message} (${issue.sample} / ${issue.join}), ${open}`, alternatives: ['fix it and write again'] })),
    ...invariants.violations.filter(v => broken.has(violationKey(v))).map(v => ({ ...asProblem(v), code: 'FINDING_OPEN', message: `${asProblem(v).message}, ${open}` })),
    ...[...standing, ...unmatched].map(p => ({ ...p, code: 'FINDING_OPEN', message: `${p.code}: ${p.message}, ${open}` })),
  ];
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

const guideTarget = (dataset: string): string => process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${dataset}.json`) : datasetDocument(BUILDER_ROOT, dataset, 'sequence');

export async function buildGuide(project: Project, graph: Graph, scope: AuthoringScope, timings: Record<string, number>, onProgress?: OnProgress): Promise<Json> {
  const { dataset } = graph, paths = storePaths(dataset), target = guideTarget(dataset), marker = path.join(paths.dir, 'authority.json'), readRevision = (): { bytes: Buffer | null; rev: number | null; sha: string | null } => { const bytes = readIfFile(target); return { bytes, rev: readGuideRevision(target, dataset).rev, sha: bytes ? sha256(bytes) : null }; };
  const replaced = readRevision(), compiled = compileNow(project, graph, timings, { sizes: true, onProgress }), report = await reportOf(compiled, timings, { scope, onProgress }), invariants = filterInvariants(invariantsOf(compiled.checked, graph), scope), { made: { guide, steps }, inputs, partNames } = compiled;
  const before = openBefore(paths.report), stillOpen = openAfter(before, report.open, scope, false), t = clock(), written = await withLock(paths.lock.replace(/\.lock$/, '.write-sequence.lock'), async () => {
    const now = readGraph(dataset);
    if (now.rev !== graph.rev) refuse('STALE_REVISION', `the graph moved to revision ${now.rev} while revision ${graph.rev} was being written: nothing was written`, { alternatives: [`build with expectedRev ${now.rev}`] });
    if (JSON.stringify(now) !== JSON.stringify(graph) || proofInputIdentity(await loadProject(dataset)) !== inputs) refuse('PROOF_INPUTS_CHANGED', 'The graph or physical inputs changed after compilation, nothing was written');
    return commitLock(target, () => {
      const current = readRevision();
      if (current.sha !== replaced.sha) refuse('STALE_DESTINATION', `${target} is revision ${String(current.rev)} sha256 ${String(current.sha)}, not the expected revision ${String(replaced.rev)} sha256 ${String(replaced.sha)}: nothing was written`, { alternatives: ['build again'] });
      if (current.rev !== null && current.rev > graph.rev) refuse('REVISION_BELOW_SERVED', `${target} is revision ${current.rev}, above graph revision ${graph.rev}: a project's revision only goes up, nothing was written`, { alternatives: [`renumber with expectedRev ${graph.rev} (or write the graph) to take a revision above it, then build again`] });
      const was = [paths.report, paths.sequence, target, marker].map(file => ({ file, bytes: readIfFile(file) }));
      try {
        const text = guideText(guide), sha = sha256(text), graphSha = storedGraphSha(dataset), summary = compileSummary({ ...report, guideSha: sha, guideFile: path.relative(BUILDER_ROOT, target).split(path.sep).join('/') }), adopts = !fs.existsSync(marker);
        raiseRevisionMark(dataset, graph.rev, 'build');
        writeOutput(paths.report, { ...summary, open: stillOpen });
        appendReportReceipt(paths.history, 'compile', graph.rev, graphSha, summary);
        for (const file of [paths.sequence, target]) atomicWriteFile(file, text, { sync: true });
        if (adopts) writeOutput(marker, { format: 'monolith-join-authority-v1', dataset, sequence: `${areaFolderRel('sequence')}${dataset}.json`, adoptedRev: graph.rev, adoptedAt: new Date().toISOString(), replaces: null });
        return { sequence: target, guideSha: sha, graphRev: graph.rev, ...(adopts ? { adopted: marker } : {}), partNames: writePartNames(dataset, partNames) };
      } catch (error) {
        for (const { file, bytes } of was) try { if (bytes) fs.writeFileSync(file, bytes); else fs.rmSync(file, { force: true }); } catch {}
        if (error instanceof Refused) throw error;
        refuse('SEQUENCE_WRITE_FAILED', `writing ${dataset} failed and every file was put back as it was: ${errMsg(error)}`, { alternatives: ['fix the cause and build again'] });
      }
    });
  }, 120000);
  timings['write'] = ms(t);
  const stood = new Set(before ?? []), kept = new Set(stillOpen), fixed = [...stood].filter(key => !kept.has(key)), codeOf = (key: string): { code: string } => ({ code: key.split('|')[0] ?? '' }), open = openFindings(compiled, report.physical.findings, invariants), { physical } = report, partial = scope.mode === 'scoped';
  return {
    rev: graph.rev, scope: scope.report(), ...written, steps: steps.length, standing: report.standing, report: paths.report, ...(partial ? { coverage: { mode: 'scoped', joins: scope.joins.size, totalJoins: scope.totalJoins, note: 'collisions are measured only in the builds and joins in scope: run gate with scope "full" for the whole guide' } } : {}),
    changes: before === null ? null : { new: { ...counted(stillOpen.filter(key => !stood.has(key)).map(codeOf)), first: [...report.findings, ...report.warnings, ...report.lint].filter(p => !stood.has(openKey(p))).slice(0, 50) }, carried: counted(stillOpen.filter(key => stood.has(key)).map(codeOf)), fixed: { ...counted(fixed.map(codeOf)), keys: fixed.slice(0, 50) } },
    invariants: { ok: invariants.ok, ...(partial ? { scoped: true } : {}), ...counted(invariants.violations.map(v => ({ code: `INVARIANT_${v.invariant}_${v.code}` }))) },
    findings: { compiled: counted(report.findings), open: { count: open.length, ...(partial ? { scoped: true } : {}), first: open.slice(0, 50) }, physical: { status: physical.status, ...counted(physical.findings), accepted: physical.accepted.length, ...(physical.accepted.some(own => own.projectWide) ? { acceptedProjectWide: physical.accepted.filter(own => own.projectWide).length } : {}) }, warnings: counted(report.warnings) },
  };
}
