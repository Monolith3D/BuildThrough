import fs from 'node:fs';
import { OperationError } from '../server/errors.ts';
import { isObject } from '../server/json_value.ts';
import { copyObject, objectKeys } from '../server/storage_json.ts';
import { must } from '../server/checked.ts';
import type { BuildMatrix } from '../core/build-lanes.js';
import { isStageChoices } from '../core/builder-settings-document.ts';

type Dict = Record<string, unknown>;
const SETTINGS_FIELD = 'stageReleases', BUNDLE_GATES_FIELD = 'unreleasedStageGates';

const stageOrderOf = (doc: unknown): string[] =>
  isObject(doc) && isObject(doc.seq) && Array.isArray(doc.seq.stageOrder) ? doc.seq.stageOrder.map(String) : [];

const projectEntries = (settings: Dict | null | undefined, project: string): Dict => {
  const all = isObject(settings) ? settings[SETTINGS_FIELD] : null;
  const own = isObject(all) ? all[project] : null;
  return isObject(own) ? own : {};
};

export function stageReleased(settings: Dict | null | undefined, project: string, stageId: string): boolean {
  const entry = projectEntries(settings, project)[stageId];
  return entry === true || isObject(entry);
}

export const unreleasedStages = (document: unknown, settings: Dict | null | undefined, project: string): string[] =>
  stageOrderOf(document).filter(id => !stageReleased(settings, project, id));

interface WithheldSequence {
  document: unknown;
  stages: string[];
  heldBack: Record<string, string>;
  steps: string[];
  carts: string[]
}
const label = (stages: Dict, stageId: string): string => {
  const s = stages[stageId];
  return isObject(s) && typeof s.label === 'string' && s.label ? `${s.label} (${stageId})` : stageId;
};

export function withholdStages(document: unknown, stageIds: Iterable<string>): WithheldSequence {
  const dropped = new Set(stageIds);
  if (!dropped.size || !isObject(document) || !isObject(document.seq)) return { document, stages: [], heldBack: {}, steps: [], carts: [] };
  const sequence = document.seq;
  const stages = isObject(sequence.stageTimelines) ? sequence.stageTimelines : null;
  const order = Array.isArray(sequence.stageOrder) ? sequence.stageOrder.map(String) : null;
  if (!stages || !order || !Array.isArray(sequence.steps)) throw new OperationError('only a stage-timeline sequence can withhold a stage');
  const steps = sequence.steps.filter(isObject);
  const stageOf = new Map(steps.map(s => [String(s.key), String(s.stageId ?? '')] as const));
  const position = new Map(steps.map((s, i) => [String(s.key), i] as const));
  const stagePosition = new Map(order.map((id, i) => [id, i] as const));
  const carts = (Array.isArray(sequence.carts) ? sequence.carts : []).filter(isObject);
  const heldBack: Record<string, string> = {};
  const hold = (stageId: string, reason: string): boolean => {
    if (dropped.has(stageId) || !stagePosition.has(stageId)) return false;
    dropped.add(stageId);
    heldBack[stageId] = reason;
    return true;
  };
  for (let grew = true; grew;) {
    grew = false;
    const droppedKeys = new Set(steps.filter(s => dropped.has(String(s.stageId ?? ''))).map(s => String(s.key)));
    for (const step of steps) {
      const own = String(step.stageId ?? '');
      const link = isObject(step.orientationLink) ? String(step.orientationLink.stepKey ?? '') : '';
      if (!dropped.has(own) && link && droppedKeys.has(link)) {
        grew = hold(own, `step ${String(step.key)} takes its camera from step ${link} in ${label(stages, stageOf.get(link) ?? '')}`) || grew;
      }
    }
    for (const cart of carts) {
      const id = String(cart.id ?? '');
      const events = (Array.isArray(cart.history) ? cart.history : []).filter(isObject).map(e => String(e.step ?? ''));
      const first = events.filter(k => droppedKeys.has(k)).reduce((min, k) => Math.min(min, position.get(k) ?? Infinity), Infinity);
      if (first === Infinity) continue;
      const firstStageId = stageOf.get(steps[first]?.key as string ?? '') ?? '';
      const firstStage = stagePosition.get(firstStageId) ?? Infinity;
      const token = JSON.stringify(`set|${id}`);
      for (const stageId of order) {
        if (dropped.has(stageId) || (stagePosition.get(stageId) ?? -1) <= firstStage) continue;
        const changes = events.some(k => stageOf.get(k) === stageId);
        const nests = carts.some(other => (Array.isArray(other.history) ? other.history : []).filter(isObject)
          .some(e => stageOf.get(String(e.step ?? '')) === stageId && ['nest', 'release'].some(f => Array.isArray(e[f]) && e[f].map(String).includes(id))));
        if (changes || nests || JSON.stringify(stages[stageId]).includes(token)) {
          grew = hold(stageId, `it uses cart ${typeof cart.label === 'string' && cart.label ? cart.label : id}, which ${label(stages, firstStageId)} changes first`) || grew;
        }
      }
    }
  }
  const droppedSteps = steps.filter(s => dropped.has(String(s.stageId ?? ''))).map(s => String(s.key));
  const droppedKeys = new Set(droppedSteps);
  const projectedSequence = copyObject(sequence);
  projectedSequence.steps = sequence.steps.filter(s => !(isObject(s) && dropped.has(String(s.stageId ?? ''))));
  projectedSequence.stageOrder = order.filter(id => !dropped.has(id));
  projectedSequence.stageTimelines = Object.fromEntries(objectKeys(stages).filter(id => !dropped.has(id)).map(id => [id, stages[id]]));
  if (isObject(sequence.authority) && isObject(sequence.authority.stages)) {
    const authority = copyObject(sequence.authority);
    const authorityStages = sequence.authority.stages;
    authority.stages = Object.fromEntries(objectKeys(authorityStages).filter(id => !dropped.has(id)).map(id => [id, authorityStages[id]]));
    projectedSequence.authority = authority;
  }
  const goneCarts: string[] = [];
  if (Array.isArray(sequence.carts)) {
    const kept: unknown[] = [];
    for (const cart of sequence.carts) {
      if (!isObject(cart) || !Array.isArray(cart.history)) {
        kept.push(cart);
        continue;
      }
      const history = cart.history.filter(e => !(isObject(e) && droppedKeys.has(String(e.step ?? ''))));
      if (!history.length) {
        goneCarts.push(String(cart.id));
        continue;
      }
      kept.push(history.length === cart.history.length ? cart : Object.assign(copyObject(cart), { history }));
    }
    projectedSequence.carts = kept;
  }
  const projected = copyObject(document);
  projected.seq = projectedSequence;
  return { document: projected, stages: order.filter(id => dropped.has(id)), heldBack, steps: droppedSteps, carts: goneCarts };
}

const differentKeys = (a: readonly string[], b: readonly string[]): string[] => {
  const left = new Set(a), right = new Set(b);
  return [...left].filter(k => !right.has(k)).concat([...right].filter(k => !left.has(k)));
};

interface BoundaryState {
  visible: string[];
  pose: Record<string, unknown>;
  rotation: Record<string, unknown>;
  rotationPivot: Record<string, unknown>
}
function changedStateKeys(a: BoundaryState | undefined, b: BoundaryState | undefined): string[] {
  const out = differentKeys(a?.visible ?? [], b?.visible ?? []);
  for (const field of ['pose', 'rotation', 'rotationPivot'] as const) {
    const left = a?.[field] ?? {}, right = b?.[field] ?? {};
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) out.push(key);
  }
  return out;
}

export interface StageReleaseSource {
  project: string;
  seq: string;
  sequenceText: string;
  matrixText: string | null;
  manifestText: string
}
export interface StageGates { reach: unknown[]; hold: Record<string, unknown[]> }
export type StageChoices = Record<string, Record<string, Record<string, string[]>>>;
export interface StageRelease {
  withheld: Map<string, string[]>;
  heldBack: Map<string, Record<string, string>>;
  gates: Record<string, StageGates>;
  choices?: StageChoices;
  keepAll?: boolean
}

export const keepEveryStage = (choices: StageChoices = {}): StageRelease => ({ withheld: new Map(), heldBack: new Map(), gates: {}, choices, keepAll: true });

export function stageChoices(sources: readonly StageReleaseSource[], settings: Dict | null | undefined): StageChoices {
  const out: StageChoices = {};
  for (const project of new Set(sources.map(s => s.project))) {
    const named = Object.entries(projectEntries(settings, project)).filter(([, entry]) => typeof entry !== 'boolean');
    if (!named.length) continue;
    const own = sources.filter(s => s.project === project);
    const stages = new Set(own.flatMap(s => stageOrderOf(JSON.parse(s.sequenceText))));
    const axes = own.flatMap(s => s.matrixText === null ? [] : (JSON.parse(s.matrixText) as BuildMatrix).axes ?? []);
    const withheldPaths = isObject(settings) && isObject(settings.withheldSurfacePaths) ? settings.withheldSurfacePaths[project] : null;
    const rule = isObject(withheldPaths) && isObject(withheldPaths['builder.stage-preview']) ? withheldPaths['builder.stage-preview'] : {};
    for (const [stageId, entry] of named) {
      const refuse = (why: string): never => { throw new OperationError(`${SETTINGS_FIELD}.${project}.${stageId}: ${why}`); };
      if (!stages.has(stageId)) refuse('the guide has no such stage');
      if (!isStageChoices(entry)) return refuse('must be true, false or option fields with the value codes it is released for');
      for (const [field, codes] of Object.entries(entry)) {
        const values = axes.filter(axis => axis.id === field).flatMap(axis => axis.values.map(value => value.code));
        if (!values.length) refuse(`the project has no option field ${field}`);
        for (const code of codes) {
          if (!values.includes(code)) refuse(`${field} has no value ${code}`);
          const ruled = rule[field];
          if (!objectKeys(rule).some(key => key !== field) && !(Array.isArray(ruled) && ruled.includes(code))) refuse(`the guide is not withheld for ${field} ${code}, so naming it changes nothing. Use true`);
        }
      }
      (out[project] ??= {})[stageId] = entry;
    }
  }
  return out;
}
const workInput = (targets: string[]): Dict => ({ motionTargets: [], workTargets: targets, introductionTargets: [], firstVisible: [], faceHighlights: [], scopedOperations: [] });

export async function prepareStageRelease(sources: readonly StageReleaseSource[], settings: Dict | null | undefined): Promise<StageRelease> {
  const release: StageRelease = { withheld: new Map(), heldBack: new Map(), gates: {}, choices: stageChoices(sources, settings) };
  const [{ sequenceDocProblems }, { canonicalSequence, hydrateTimelineRuntime, timelineRecord, timelineRecordTracks, timelineRecordBridgeTracks }, { cartStationResolverFromManifest, setCartMatrixSource, setCartStationResolver }, { stepAdmissionInput }] = await Promise.all([
    import('../core/sequence-storage.js'),
    import('../core/stage-timeline.js'),
    import('../core/carts.js'),
    import('../core/step-admission.js'),
  ]);
  for (const source of sources) {
    const document: unknown = JSON.parse(source.sequenceText);
    let withheld = withholdStages(document, unreleasedStages(document, settings, source.project));
    if (!withheld.stages.length) continue;
    const matrix: unknown = source.matrixText === null ? null : JSON.parse(source.matrixText);
    const manifest: unknown = JSON.parse(source.manifestText);
    const gates: StageGates = { reach: [], hold: {} }, seen = new Set<string>();
    try {
      setCartMatrixSource(() => matrix);
      setCartStationResolver(cartStationResolverFromManifest(manifest));
      const hydrate = (doc: unknown) => hydrateTimelineRuntime(canonicalSequence((doc as { seq: Parameters<typeof canonicalSequence>[0] }).seq), { mode: 'reader' });
      const full = hydrate(document);
      let shipped = hydrate(withheld.document);
      for (; ;) {
        const problems = sequenceDocProblems(withheld.document);
        if (problems.length) throw new OperationError(`${source.seq}: withholding ${withheld.stages.join(', ')} leaves an invalid sequence: ${problems.join('; ')}`);
        const changed = new Map<string, Set<string>>();
        const fullIndex = new Map(full.steps.map((s, i) => [String(s.key), i] as const));
        shipped.steps.forEach((step, index) => {
          const fullAt = fullIndex.get(String(step.key));
          if (fullAt === undefined) return;
          const keys = changed.get(String(step.stageId ?? '')) ?? new Set<string>();
          const before = stepAdmissionInput(full, must(full.steps[fullAt], 'full step'));
          const after = stepAdmissionInput(shipped, step);
          for (const field of ['motionTargets', 'workTargets', 'introductionTargets', 'firstVisible'] as const) differentKeys(before[field], after[field]).forEach(k => keys.add(k));
          const a = timelineRecord(full, fullAt), b = timelineRecord(shipped, index);
          for (const edge of ['bridgeStart', 'bridgeFinish', 'start', 'finish'] as const) changedStateKeys(a?.[edge], b?.[edge]).forEach(k => keys.add(k));
          const tracks = (rec: typeof a) => [...timelineRecordTracks(rec), ...timelineRecordBridgeTracks(rec)].map(t => JSON.stringify(t));
          differentKeys(tracks(a), tracks(b)).forEach(t => keys.add(String((JSON.parse(t) as { target?: unknown }).target ?? '')));
          if (keys.size) changed.set(String(step.stageId ?? ''), keys);
        });
        const unscoped = [...changed.entries()].filter(([, keys]) => [...keys].some(k => !k.startsWith('occ|'))).map(([id]) => id);
        if (!unscoped.length) {
          for (const [stageId, keys] of changed) gates.hold[stageId] = [workInput([...new Set([...keys].map(k => k.split('#')[0] ?? k))].sort())];
          break;
        }
        const next = withholdStages(document, [...withheld.stages, ...unscoped]);
        for (const id of unscoped) next.heldBack[id] = 'its playback changes in a way no part of a build can scope';
        withheld = { ...next, heldBack: { ...withheld.heldBack, ...next.heldBack } };
        shipped = hydrate(withheld.document);
      }
      const off = new Set(withheld.stages);
      for (const step of full.steps) {
        if (!off.has(String(step.stageId ?? ''))) continue;
        const text = JSON.stringify(stepAdmissionInput(full, step));
        if (!seen.has(text)) {
          seen.add(text);
          gates.reach.push(JSON.parse(text));
        }
      }
    } finally {
      setCartMatrixSource(null);
      setCartStationResolver(null);
    }
    release.withheld.set(source.seq, withheld.stages);
    release.heldBack.set(source.seq, withheld.heldBack);
    const prior = release.gates[source.project];
    release.gates[source.project] = prior ? { reach: [...prior.reach, ...gates.reach], hold: { ...prior.hold, ...gates.hold } } : gates;
  }
  for (const [project, entries] of Object.entries(release.choices ?? {})) {
    const shipped = new Set(sources.filter(s => s.project === project)
      .flatMap(s => stageOrderOf(JSON.parse(s.sequenceText)).filter(id => !release.withheld.get(s.seq)?.includes(id))));
    for (const id of objectKeys(entries)) if (!shipped.has(id)) delete entries[id];
    if (!objectKeys(entries).length) delete release.choices?.[project];
  }
  return release;
}

export const stageReleaseSources = (rows: readonly { project: string; seq: string; sequencePath: string; matrixPath: string | null; manifestPath: string }[]): StageReleaseSource[] =>
  rows.filter(r => fs.existsSync(r.sequencePath)).map(r => ({
    project: r.project, seq: r.seq, sequenceText: fs.readFileSync(r.sequencePath, 'utf8'),
    matrixText: r.matrixPath !== null && fs.existsSync(r.matrixPath) ? fs.readFileSync(r.matrixPath, 'utf8') : null,
    manifestText: fs.readFileSync(r.manifestPath, 'utf8'),
  }));

export function applyToBundleSettings(bundleSettings: Dict, release: StageRelease): Dict {
  if (release.choices && objectKeys(release.choices).length) bundleSettings[SETTINGS_FIELD] = release.choices; else delete bundleSettings[SETTINGS_FIELD];
  delete bundleSettings[BUNDLE_GATES_FIELD];
  const projects = objectKeys(release.gates).filter(p => {
    const g = release.gates[p];
    return !!g && (g.reach.length > 0 || objectKeys(g.hold).length > 0);
  });
  if (projects.length) bundleSettings[BUNDLE_GATES_FIELD] = Object.fromEntries(projects.map(p => [p, release.gates[p]]));
  return bundleSettings;
}

export function releaseReport(release: StageRelease): string[] {
  const lines: string[] = [];
  for (const [seq, stages] of release.withheld) {
    const held = release.heldBack.get(seq) ?? {};
    for (const id of stages) lines.push(held[id] ? `${seq}: ${id} held back because ${held[id]}` : `${seq}: ${id} not released`);
  }
  return lines;
}

export const choiceReport = (release: StageRelease): string[] => Object.entries(release.choices ?? {}).flatMap(([project, entries]) =>
  Object.entries(entries).map(([id, choices]) => `${project}: ${id} also opens where the guide is withheld, for ${
    Object.entries(choices).map(([field, codes]) => `${field} ${codes.join(', ')}`).join(' or ')}`));

export function bundledSequenceSource(document: unknown, seq: string, project: string, settings: Dict | null | undefined, release: StageRelease | null | undefined): unknown {
  if (release?.keepAll) return document;
  const off = unreleasedStages(document, settings, project);
  const prepared = release?.withheld.get(seq) ?? [];
  const missing = off.filter(id => !prepared.includes(id));
  if (missing.length) throw new OperationError(`${seq}: unreleased stages ${missing.join(', ')} were not prepared for this bundle`);
  return prepared.length ? withholdStages(document, prepared).document : document;
}
