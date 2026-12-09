import fs from 'node:fs';
import { OperationError } from '../server/errors.ts';
import { isObject } from '../server/json_value.ts';
import { copyObject, objectKeys } from '../server/storage_json.ts';
import { must } from '../server/checked.ts';

type Dict = Record<string, unknown>;

const SETTINGS_FIELD = 'stageReleases';
const BUNDLE_GATES_FIELD = 'unreleasedStageGates';

function stageOrderOf(document: unknown): string[] {
  const sequence = isObject(document) ? document.seq : null;
  return isObject(sequence) && Array.isArray(sequence.stageOrder) ? sequence.stageOrder.map(String) : [];
}

export function stageReleased(settings: Dict | null | undefined, project: string, stageId: string): boolean {
  const all = isObject(settings) ? settings[SETTINGS_FIELD] : null;
  const own = isObject(all) ? all[project] : null;
  return isObject(own) && own[stageId] === true;
}

export function unreleasedStages(document: unknown, settings: Dict | null | undefined, project: string): string[] {
  return stageOrderOf(document).filter(stageId => !stageReleased(settings, project, stageId));
}

interface WithheldSequence {
  document: unknown;
  stages: string[];
  heldBack: Record<string, string>;
  steps: string[];
  carts: string[];
}

function label(stages: Dict, stageId: string): string {
  const stage = stages[stageId];
  return isObject(stage) && typeof stage.label === 'string' && stage.label ? `${stage.label} (${stageId})` : stageId;
}

export function withholdStages(document: unknown, stageIds: Iterable<string>): WithheldSequence {
  const dropped = new Set(stageIds);
  const none: WithheldSequence = { document, stages: [], heldBack: {}, steps: [], carts: [] };
  if (!dropped.size || !isObject(document) || !isObject(document.seq)) return none;
  const sequence = document.seq;
  const stages = isObject(sequence.stageTimelines) ? sequence.stageTimelines : null;
  const order = Array.isArray(sequence.stageOrder) ? sequence.stageOrder.map(String) : null;
  if (!stages || !order || !Array.isArray(sequence.steps)) throw new OperationError('only a stage-timeline sequence can withhold a stage');
  const steps = sequence.steps.filter(isObject);
  const stageOf = new Map(steps.map(step => [String(step.key), String(step.stageId ?? '')] as const));
  const position = new Map(steps.map((step, index) => [String(step.key), index] as const));
  const stagePosition = new Map(order.map((stageId, index) => [stageId, index] as const));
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
    const droppedKeys = new Set(steps.filter(step => dropped.has(String(step.stageId ?? ''))).map(step => String(step.key)));
    for (const step of steps) {
      const own = String(step.stageId ?? ''), link = isObject(step.orientationLink) ? String(step.orientationLink.stepKey ?? '') : '';
      if (!dropped.has(own) && link && droppedKeys.has(link)) {
        grew = hold(own, `step ${String(step.key)} takes its camera from step ${link} in ${label(stages, stageOf.get(link) ?? '')}`) || grew;
      }
    }
    for (const cart of carts) {
      const id = String(cart.id ?? ''), events = (Array.isArray(cart.history) ? cart.history : []).filter(isObject).map(event => String(event.step ?? ''));
      const first = events.filter(key => droppedKeys.has(key)).map(key => position.get(key) ?? Infinity).reduce((a, b) => Math.min(a, b), Infinity);
      if (first === Infinity) continue;
      const firstStage = stagePosition.get(stageOf.get(steps[first]?.key as string ?? '') ?? '') ?? Infinity;
      const token = JSON.stringify(`set|${id}`);
      for (const stageId of order) {
        if (dropped.has(stageId) || (stagePosition.get(stageId) ?? -1) <= firstStage) continue;
        const changes = events.some(key => stageOf.get(key) === stageId);
        const nests = carts.some(other => (Array.isArray(other.history) ? other.history : []).filter(isObject)
          .some(event => stageOf.get(String(event.step ?? '')) === stageId && ['nest', 'release'].some(field => Array.isArray(event[field]) && (event[field]).map(String).includes(id))));
        if (changes || nests || JSON.stringify(stages[stageId]).includes(token)) {
          grew = hold(stageId, `it uses cart ${typeof cart.label === 'string' && cart.label ? cart.label : id}, which ${label(stages, stageOf.get(steps[first]?.key as string ?? '') ?? '')} changes first`) || grew;
        }
      }
    }
  }
  const droppedSteps = steps.filter(step => dropped.has(String(step.stageId ?? ''))).map(step => String(step.key));
  const droppedKeys = new Set(droppedSteps);
  const projectedSequence = copyObject(sequence);
  projectedSequence.steps = sequence.steps.filter(step => !(isObject(step) && dropped.has(String(step.stageId ?? ''))));
  projectedSequence.stageOrder = order.filter(stageId => !dropped.has(stageId));
  const timelines: Dict = {};
  for (const stageId of objectKeys(stages)) if (!dropped.has(stageId)) timelines[stageId] = stages[stageId];
  projectedSequence.stageTimelines = timelines;
  const goneCarts: string[] = [];
  if (Array.isArray(sequence.carts)) {
    const kept: unknown[] = [];
    for (const cart of sequence.carts) {
      if (!isObject(cart) || !Array.isArray(cart.history)) { kept.push(cart); continue; }
      const history = cart.history.filter(event => !(isObject(event) && droppedKeys.has(String(event.step ?? ''))));
      if (!history.length) { goneCarts.push(String(cart.id)); continue; }
      if (history.length === cart.history.length) { kept.push(cart); continue; }
      const trimmed = copyObject(cart);
      trimmed.history = history;
      kept.push(trimmed);
    }
    projectedSequence.carts = kept;
  }
  const projected = copyObject(document);
  projected.seq = projectedSequence;
  return { document: projected, stages: order.filter(stageId => dropped.has(stageId)), heldBack, steps: droppedSteps, carts: goneCarts };
}

function differentKeys(a: readonly string[], b: readonly string[]): string[] {
  const left = new Set(a), right = new Set(b);
  return [...left].filter(key => !right.has(key)).concat([...right].filter(key => !left.has(key)));
}

interface BoundaryState { visible: string[]; pose: Record<string, unknown>; rotation: Record<string, unknown>; rotationPivot: Record<string, unknown> }

function changedStateKeys(a: BoundaryState | undefined, b: BoundaryState | undefined): string[] {
  const out = differentKeys(a?.visible ?? [], b?.visible ?? []);
  for (const field of ['pose', 'rotation', 'rotationPivot'] as const) {
    const left = a?.[field] ?? {}, right = b?.[field] ?? {};
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (JSON.stringify(left[key]) !== JSON.stringify(right[key])) out.push(key);
    }
  }
  return out;
}

export interface StageReleaseSource {
  project: string;
  seq: string;
  sequenceText: string;
  matrixText: string | null;
  manifestText: string;
}

export interface StageGates {
  reach: unknown[];
  hold: Record<string, unknown[]>;
}

export interface StageRelease {
  withheld: Map<string, string[]>;
  heldBack: Map<string, Record<string, string>>;
  gates: Record<string, StageGates>;
  keepAll?: boolean;
}

export function keepEveryStage(): StageRelease {
  return { withheld: new Map(), heldBack: new Map(), gates: {}, keepAll: true };
}

const workInput = (targets: string[]): Dict => ({ motionTargets: [], workTargets: targets, introductionTargets: [], firstVisible: [], faceHighlights: [], scopedOperations: [] });

export async function prepareStageRelease(sources: readonly StageReleaseSource[], settings: Dict | null | undefined): Promise<StageRelease> {
  const release: StageRelease = { withheld: new Map(), heldBack: new Map(), gates: {} };
  const { sequenceDocProblems } = await import('../core/sequence-storage.js');
  const { canonicalSequence, hydrateTimelineRuntime, timelineRecord, timelineRecordTracks, timelineRecordBridgeTracks } = await import('../core/stage-timeline.js');
  const { cartStationResolverFromManifest, setCartMatrixSource, setCartStationResolver } = await import('../core/carts.js');
  const { stepAdmissionInput } = await import('../core/step-admission.js');
  for (const source of sources) {
    const document: unknown = JSON.parse(source.sequenceText);
    let withheld = withholdStages(document, unreleasedStages(document, settings, source.project));
    if (!withheld.stages.length) continue;
    const matrix: unknown = source.matrixText === null ? null : JSON.parse(source.matrixText);
    const manifest: unknown = JSON.parse(source.manifestText);
    const gates: StageGates = { reach: [], hold: {} };
    const seen = new Set<string>();
    try {
      setCartMatrixSource(() => matrix);
      setCartStationResolver(cartStationResolverFromManifest(manifest));
      const hydrate = (doc: unknown) => hydrateTimelineRuntime(canonicalSequence((doc as { seq: Parameters<typeof canonicalSequence>[0] }).seq), { mode: 'reader' });
      const full = hydrate(document);
      let shipped = hydrate(withheld.document);
      for (;;) {
        const problems = sequenceDocProblems(withheld.document);
        if (problems.length) throw new OperationError(`${source.seq}: withholding ${withheld.stages.join(', ')} leaves an invalid sequence: ${problems.join('; ')}`);
        const changed = new Map<string, Set<string>>();
        const fullIndex = new Map(full.steps.map((step, index) => [String(step.key), index] as const));
        shipped.steps.forEach((step, index) => {
          const fullAt = fullIndex.get(String(step.key));
          if (fullAt === undefined) return;
          const keys = changed.get(String(step.stageId ?? '')) ?? new Set<string>();
          const before = stepAdmissionInput(full, must(full.steps[fullAt], 'full step')), after = stepAdmissionInput(shipped, step);
          for (const field of ['motionTargets', 'workTargets', 'introductionTargets', 'firstVisible'] as const) differentKeys(before[field], after[field]).forEach(key => keys.add(key));
          const a = timelineRecord(full, fullAt), b = timelineRecord(shipped, index);
          for (const edge of ['bridgeStart', 'bridgeFinish', 'start', 'finish'] as const) changedStateKeys(a?.[edge], b?.[edge]).forEach(key => keys.add(key));
          const tracks = (record: typeof a) => [...timelineRecordTracks(record), ...timelineRecordBridgeTracks(record)].map(track => JSON.stringify(track));
          differentKeys(tracks(a), tracks(b)).forEach(text => keys.add(String((JSON.parse(text) as { target?: unknown }).target ?? '')));
          if (keys.size) changed.set(String(step.stageId ?? ''), keys);
        });
        const unscoped = [...changed.entries()].filter(([, keys]) => [...keys].some(key => !key.startsWith('occ|'))).map(([stageId]) => stageId);
        if (!unscoped.length) {
          for (const [stageId, keys] of changed) gates.hold[stageId] = [workInput([...keys].map(key => key.split('#')[0] ?? key).filter((key, i, all) => all.indexOf(key) === i).sort())];
          break;
        }
        const next = withholdStages(document, [...withheld.stages, ...unscoped]);
        for (const stageId of unscoped) next.heldBack[stageId] = 'its playback changes in a way no part of a build can scope';
        withheld = { ...next, heldBack: { ...withheld.heldBack, ...next.heldBack } };
        shipped = hydrate(withheld.document);
      }
      const off = new Set(withheld.stages);
      for (const step of full.steps) {
        if (!off.has(String(step.stageId ?? ''))) continue;
        const text = JSON.stringify(stepAdmissionInput(full, step));
        if (seen.has(text)) continue;
        seen.add(text);
        gates.reach.push(JSON.parse(text));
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
  return release;
}

export function stageReleaseSources(rows: readonly { project: string; seq: string; sequencePath: string; matrixPath: string | null; manifestPath: string }[]): StageReleaseSource[] {
  return rows.filter(row => fs.existsSync(row.sequencePath)).map(row => ({
    project: row.project,
    seq: row.seq,
    sequenceText: fs.readFileSync(row.sequencePath, 'utf8'),
    matrixText: row.matrixPath !== null && fs.existsSync(row.matrixPath) ? fs.readFileSync(row.matrixPath, 'utf8') : null,
    manifestText: fs.readFileSync(row.manifestPath, 'utf8'),
  }));
}

export function applyToBundleSettings(bundleSettings: Dict, release: StageRelease): Dict {
  delete bundleSettings[SETTINGS_FIELD];
  delete bundleSettings[BUNDLE_GATES_FIELD];
  const projects = objectKeys(release.gates).filter(project => {
    const gates = release.gates[project];
    return !!gates && (gates.reach.length > 0 || objectKeys(gates.hold).length > 0);
  });
  if (projects.length) bundleSettings[BUNDLE_GATES_FIELD] = Object.fromEntries(projects.map(project => [project, release.gates[project]]));
  return bundleSettings;
}

export function releaseReport(release: StageRelease): string[] {
  const lines: string[] = [];
  for (const [seq, stages] of release.withheld) {
    const held = release.heldBack.get(seq) ?? {};
    for (const stageId of stages) lines.push(held[stageId] ? `${seq}: ${stageId} held back because ${held[stageId]}` : `${seq}: ${stageId} not released`);
  }
  return lines;
}

export function bundledSequenceSource(document: unknown, seq: string, project: string, settings: Dict | null | undefined, release: StageRelease | null | undefined): unknown {
  if (release?.keepAll) return document;
  const off = unreleasedStages(document, settings, project);
  const prepared = release?.withheld.get(seq) ?? [];
  if (off.some(stageId => !prepared.includes(stageId))) {
    throw new OperationError(`${seq}: unreleased stages ${off.filter(stageId => !prepared.includes(stageId)).join(', ')} were not prepared for this bundle`);
  }
  return prepared.length ? withholdStages(document, prepared).document : document;
}
