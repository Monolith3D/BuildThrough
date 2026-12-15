import { EXAMPLE_LIMIT, STEP_LIMIT, bounded } from '../check_output.ts';

type Json = Record<string, unknown>;
const list = (value: unknown): Json[] => Array.isArray(value) ? value as Json[] : [];
const hasNumber = (value: unknown): boolean => typeof value === 'number' || (!!value && typeof value === 'object' && typeof (value as { value?: unknown }).value === 'number');
const num = (value: unknown): number => typeof value === 'number' ? value : value && typeof value === 'object' && typeof (value as { value?: unknown }).value === 'number' ? (value as { value: number }).value : 0;
const MOVER_OUT_OF_FRAME = 0.5;
const BOUNDARIES = ['start', 'finish'] as const;

export const FRAME_FAILING = ['focus-off-screen', 'focus-hidden', 'focus-cut-by-frame-edge', 'mover-out-of-frame', 'mover-occluded', 'mover-below-legibility-floor', 'occlusion-untested', 'not-upright',
  'subject-off-screen', 'subject-focus-hidden', 'subject-focus-cut-by-frame-edge', 'subject-occluded', 'subject-occlusion-untested'] as const;
const FAILING_SET = new Set<string>(FRAME_FAILING);

interface Problem {
  kind: string;
  step: string;
  stageStep: unknown;
  sample: unknown;
  boundary: string;
  part?: unknown;
  inFrameFraction?: number;
  screenAreaFraction?: number;
  count?: number;
  hiddenBy?: unknown[]
}

const hiddenBy = (unit: Json): Json[] => {
  const rays = num(unit['validRaySamples']);
  return list(unit['hiddenBy']).map(by => ({ part: by['name'] ?? by['occurrence'], share: rays ? Math.round(num(by['rays']) / rays * 1e3) / 1e3 : null }));
};

function obstructed(state: Json | undefined): Json[] {
  return list(state?.['occlusion']).flatMap(unit => {
    const hidden = unit['occlusionTested'] === true ? num(unit['meshOcclusionFraction']) : 0;
    const inFrame = hasNumber(unit['inFrameFraction']) ? num(unit['inFrameFraction']) : 1;
    return hidden <= 0 && inFrame >= 1 ? [] : [{ unit: unit['name'] ?? unit['id'], ...(hidden > 0 ? { hidden, hiddenBy: hiddenBy(unit) } : {}), ...(inFrame < 1 ? { inFrame } : {}) }];
  });
}

function unitsOf(states: Json): Json {
  const units = new Map<unknown, Json>();
  for (const b of BOUNDARIES) for (const row of list((states[b] as Json | undefined)?.['occlusion'])) {
    if (row['frameShare'] === undefined) continue;
    const unit = units.get(row['id']) ?? { unit: row['name'] ?? row['id'], share: {} };
    units.set(row['id'], unit);
    (unit['share'] as Json)[b] = num(row['frameShare']);
    const facing = row['facing'] as Json | undefined;
    if (facing) unit['facing'] = { part: facing['part'], ...(unit['facing'] as Json | undefined), [b]: num(facing['degrees']) };
    if (row['alongDeg'] !== undefined) unit['alongDeg'] = num(row['alongDeg']);
  }
  const kept = bounded([...units.values()]);
  return kept.items.length ? { movers: kept.items, ...(kept.more ? { moreMovers: kept.more } : {}) } : {};
}

function stateProblems(state: Json | undefined, base: Omit<Problem, 'kind'>, subject = false, legibilityFloor: number | null = null): Problem[] {
  if (!state) return [];
  const out: Problem[] = [];
  const kind = (name: string): string => subject ? `subject-${name.replace(/^mover-/, '')}` : name;
  const parts = list(state['parts']);
  const focus = parts.filter(part => part['focus'] === true);
  if (subject) {
    for (const part of parts) if (num(part['inFrameFraction']) <= 0) out.push({ kind: 'subject-off-screen', ...base, part: part['name'] ?? part['occurrence'] ?? null });
    if (focus.length && state['focusPartsOnScreen'] !== false && state['focusVisible'] === false) out.push({ kind: 'subject-focus-hidden', ...base });
  } else if (focus.length && state['focusPartsOnScreen'] === false) {
    const off = focus.find(part => num(part['inFrameFraction']) <= 0);
    out.push({ kind: 'focus-off-screen', ...base, part: off?.['name'] ?? off?.['occurrence'] ?? null });
  } else if (focus.length && state['focusVisible'] === false) out.push({ kind: 'focus-hidden', ...base });
  for (const part of focus) {
    const f = num(part['inFrameFraction']);
    if (f > 0 && f < 1) out.push({ kind: kind('focus-cut-by-frame-edge'), ...base, part: part['name'] ?? part['occurrence'], inFrameFraction: f });
  }
  if (!subject) for (const unit of list(state['occlusion'])) {
    if (hasNumber(unit['inFrameFraction'])) {
      const f = num(unit['inFrameFraction']);
      if (f < MOVER_OUT_OF_FRAME) out.push({ kind: 'mover-out-of-frame', ...base, part: unit['name'] ?? unit['id'], inFrameFraction: f });
    }
    if (legibilityFloor !== null && legibilityFloor > 0) {
      const area = hasNumber(unit['screenAreaFraction']) ? num(unit['screenAreaFraction']) : hasNumber(unit['frameShare']) ? num(unit['frameShare']) : null;
      if (area !== null && area + 1e-12 < legibilityFloor) out.push({ kind: 'mover-below-legibility-floor', ...base, part: unit['name'] ?? unit['id'], screenAreaFraction: area });
    }
  }
  for (const unit of list(state['occludedUnits'])) out.push({ kind: kind('mover-occluded'), ...base, part: unit['name'] ?? unit['id'], hiddenBy: hiddenBy(unit) });
  const untested = num(state['occlusionUntested']);
  const cut = num(state['cutByFrameEdge']) - focus.filter(p => {
    const f = num(p['inFrameFraction']);
    return f > 0 && f < 1;
  }).length;
  if (untested) out.push({ kind: kind('occlusion-untested'), ...base, count: untested });
  if (cut > 0) out.push({ kind: kind('parts-cut-by-frame-edge'), ...base, count: cut });
  return out;
}

function compactState(state: Json | undefined): Json | null {
  if (!state) return null;
  const hidden = bounded(list(state['occludedUnits']).map(u => u['name'] ?? u['id']));
  const cut = bounded(obstructed(state));
  const nearest = state['nearestShownPart'] as Json | null | undefined;
  return {
    onScreen: state['onScreen'], cutByFrameEdge: state['cutByFrameEdge'], focusPartsOnScreen: state['focusPartsOnScreen'], focusVisible: state['focusVisible'],
    occludedUnits: hidden.items, ...(hidden.more ? { moreOccludedUnits: hidden.more } : {}), obstructed: cut.items, ...(cut.more ? { moreObstructed: cut.more } : {}),
    occlusionUntested: state['occlusionUntested'], nearestShownPart: nearest ? { name: nearest['name'] ?? nearest['occurrence'], depthMm: num(nearest['depthMm']) } : null,
  };
}

export function compactReview(review: Json): Json {
  const camera = (review['camera'] ?? {}) as Json;
  const states = (review['states'] ?? {}) as Json;
  const subjects = ((review['framedSubjects'] as Json | undefined)?.['states'] ?? {}) as Json;
  return {
    family: review['family'], sample: review['sample'], code: review['code'], stageId: review['stageId'], stageStep: review['stageStep'], stepKey: review['stepKey'],
    ...(review['motionBoundaryScope'] ? { motionBoundaryScope: review['motionBoundaryScope'] } : {}),
    localIndex: review['localIndex'], title: review['title'], viewName: review['viewName'] ?? null, explicitView: review['explicitView'] ?? null,
    camera: { distance: num(camera['distance']), zoom: num(camera['zoom']), frameWidthMm: num(camera['frameWidthMm']), frameHeightMm: num(camera['frameHeightMm']), directionTargetToCamera: camera['directionTargetToCamera'] ?? null },
    productUpright: review['productUpright'] ?? null, declaredGround: review['declaredGround'] ?? null, partsMoving: list(review['partsMoving']).length,
    start: compactState(states['start'] as Json | undefined), finish: compactState(states['finish'] as Json | undefined), ...unitsOf(states),
    subjects: { start: compactState(subjects['start'] as Json | undefined), finish: compactState(subjects['finish'] as Json | undefined) },
  };
}

export function verdictInput(review: Json): Json {
  const unit = (row: Json): Json => ({
    name: row['name'], id: row['id'], occlusionTested: row['occlusionTested'], meshOcclusionFraction: row['meshOcclusionFraction'],
    validRaySamples: row['validRaySamples'], inFrameFraction: row['inFrameFraction'],
    ...(row['screenAreaFraction'] !== undefined ? { screenAreaFraction: row['screenAreaFraction'] } : {}),
    hiddenBy: list(row['hiddenBy']).map(by => ({ name: by['name'], occurrence: by['occurrence'], rays: by['rays'] })),
    frameShare: row['frameShare'], facing: row['facing'], alongDeg: row['alongDeg'],
  });
  const slim = (state: Json | undefined, subject: boolean): Json | undefined => state && {
    parts: list(state['parts']).filter(part => subject || part['focus'] === true).map(part => ({ focus: part['focus'], inFrameFraction: part['inFrameFraction'], name: part['name'], occurrence: part['occurrence'] })),
    focusPartsOnScreen: state['focusPartsOnScreen'], focusVisible: state['focusVisible'], occludedUnits: list(state['occludedUnits']).map(unit),
    occlusion: list(state['occlusion']).map(unit).filter(row => row['frameShare'] !== undefined || row['screenAreaFraction'] !== undefined || obstructed({ occlusion: [row] }).length),
    occlusionUntested: state['occlusionUntested'], cutByFrameEdge: state['cutByFrameEdge'],
  };
  const states = (review['states'] ?? {}) as Json;
  const subjects = ((review['framedSubjects'] as Json | undefined)?.['states'] ?? {}) as Json;
  return {
    stepKey: review['stepKey'], stageStep: review['stageStep'], sample: review['sample'], viewName: review['viewName'], productUpright: review['productUpright'],
    ...(review['legibilityFloor'] !== undefined ? { legibilityFloor: review['legibilityFloor'] } : {}),
    states: { start: slim(states['start'] as Json | undefined, false), finish: slim(states['finish'] as Json | undefined, false) },
    framedSubjects: { states: { start: slim(subjects['start'] as Json | undefined, true), finish: slim(subjects['finish'] as Json | undefined, true) } },
  };
}

export function frameVerdict(reviews: readonly Json[], options: { legibilityFloor?: number | null } = {}): Json {
  const counts: Record<string, number> = {}, problems: Problem[] = [];
  const steps = reviews.map(review => {
    const base = { step: String(review['stepKey']), stageStep: review['stageStep'], sample: review['sample'] };
    const states = (review['states'] ?? {}) as Json;
    const subjects = (((review['framedSubjects'] ?? {}) as Json)['states'] ?? {}) as Json;
    const floor = hasNumber(review['legibilityFloor']) ? num(review['legibilityFloor']) : options.legibilityFloor ?? null;
    const own = BOUNDARIES.flatMap(b => [...stateProblems(states[b] as Json | undefined, { ...base, boundary: b }, false, floor), ...stateProblems(subjects[b] as Json | undefined, { ...base, boundary: b }, true)]);
    if (review['productUpright'] === false) own.push({ kind: 'not-upright', ...base, boundary: 'view' });
    const seen = BOUNDARIES.flatMap(b => [...obstructed(states[b] as Json | undefined), ...obstructed(subjects[b] as Json | undefined)].map(fact => ({ boundary: b, ...fact })));
    const kinds: Record<string, number> = {};
    for (const p of own) {
      kinds[p.kind] = (kinds[p.kind] ?? 0) + 1;
      counts[p.kind] = (counts[p.kind] ?? 0) + 1;
    }
    problems.push(...own);
    return { ...base, view: review['viewName'] ?? null, verdict: own.some(p => FAILING_SET.has(p.kind)) ? 'fail' : 'pass', problems: kinds, ...(seen.length ? { obstructed: seen } : {}), ...unitsOf(states) };
  });
  const failing = problems.filter(p => FAILING_SET.has(p.kind));
  const listed = bounded(steps, STEP_LIMIT);
  const examples = bounded(failing.length ? failing : problems, EXAMPLE_LIMIT);
  return {
    verdict: steps.some(step => step.verdict === 'fail') ? 'fail' : 'pass', reviews: reviews.length, problemCounts: counts,
    steps: listed.items, ...(listed.more ? { moreSteps: listed.more } : {}),
    examples: examples.items, ...(examples.more ? { moreExamples: examples.more } : {}),
  };
}
