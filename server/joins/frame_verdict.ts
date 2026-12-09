import { EXAMPLE_LIMIT, STEP_LIMIT, bounded } from '../check_output.ts';

type Json = Record<string, unknown>;
const list = (value: unknown): Json[] => Array.isArray(value) ? value as Json[] : [];
const hasNumber = (value: unknown): boolean => typeof value === 'number' || (!!value && typeof value === 'object' && typeof (value as { value?: unknown }).value === 'number');
const number = (value: unknown): number => typeof value === 'number' ? value : value && typeof value === 'object' && typeof (value as { value?: unknown }).value === 'number' ? (value as { value: number }).value : 0;
const MOVER_OUT_OF_FRAME = 0.5;

export const FRAME_FAILING = ['focus-off-screen', 'focus-hidden', 'focus-cut-by-frame-edge', 'mover-out-of-frame', 'mover-occluded', 'mover-below-legibility-floor', 'occlusion-untested', 'not-upright',
  'subject-off-screen', 'subject-focus-hidden', 'subject-focus-cut-by-frame-edge', 'subject-occluded', 'subject-occlusion-untested'] as const;
export const FRAME_RULE = 'Moving units are judged at their own captured native playback boundaries, with whole-step endpoints for older captures. Confirmed occlusion, missing occlusion evidence, out-of-frame or illegible movers, and views that are not upright fail. Focus framing and revealed copies retain their whole-step boundary checks. Context parts cut by the frame edge are counted, never failed.';

interface Problem { kind: string; step: string; stageStep: unknown; sample: unknown; boundary: string; part?: unknown; inFrameFraction?: number; screenAreaFraction?: number; count?: number; hiddenBy?: unknown[] }

const hiddenBy = (unit: Json): Json[] => {
  const rays = number(unit['validRaySamples']);
  return list(unit['hiddenBy']).map(by => ({ part: by['name'] ?? by['occurrence'], share: rays ? Math.round(number(by['rays']) / rays * 1e3) / 1e3 : null }));
};

function obstructed(state: Json | undefined): Json[] {
  return list(state?.['occlusion']).flatMap(unit => {
    const hidden = unit['occlusionTested'] === true ? number(unit['meshOcclusionFraction']) : 0;
    const inFrame = hasNumber(unit['inFrameFraction']) ? number(unit['inFrameFraction']) : 1;
    if (hidden <= 0 && inFrame >= 1) return [];
    return [{ unit: unit['name'] ?? unit['id'], ...(hidden > 0 ? { hidden, hiddenBy: hiddenBy(unit) } : {}), ...(inFrame < 1 ? { inFrame } : {}) }];
  });
}

function movers(states: Json): Json[] {
  const units = new Map<unknown, Json>();
  for (const boundary of ['start', 'finish'] as const) for (const row of list((states[boundary] as Json | undefined)?.['occlusion'])) {
    if (row['frameShare'] === undefined) continue;
    const unit = units.get(row['id']) ?? { unit: row['name'] ?? row['id'], share: {} };
    units.set(row['id'], unit);
    (unit['share'] as Json)[boundary] = number(row['frameShare']);
    const facing = row['facing'] as Json | undefined;
    if (facing) unit['facing'] = { part: facing['part'], ...(unit['facing'] as Json | undefined), [boundary]: number(facing['degrees']) };
    if (row['alongDeg'] !== undefined) unit['alongDeg'] = number(row['alongDeg']);
  }
  return [...units.values()];
}

function stateProblems(state: Json | undefined, base: Omit<Problem, 'kind'>, subject = false, legibilityFloor: number | null = null): Problem[] {
  if (!state) return [];
  const out: Problem[] = [];
  const kind = (name: string): string => subject ? `subject-${name.replace(/^mover-/, '')}` : name;
  const parts = list(state['parts']), focus = parts.filter(part => part['focus'] === true);
  if (subject) {
    for (const part of parts) if (number(part['inFrameFraction']) <= 0) out.push({ kind: 'subject-off-screen', ...base, part: part['name'] ?? part['occurrence'] ?? null });
    if (focus.length && state['focusPartsOnScreen'] !== false && state['focusVisible'] === false) out.push({ kind: 'subject-focus-hidden', ...base });
  } else if (focus.length && state['focusPartsOnScreen'] === false) {
    const off = focus.find(part => number(part['inFrameFraction']) <= 0);
    out.push({ kind: 'focus-off-screen', ...base, part: off?.['name'] ?? off?.['occurrence'] ?? null });
  } else if (focus.length && state['focusVisible'] === false) out.push({ kind: 'focus-hidden', ...base });
  for (const part of focus) {
    const fraction = number(part['inFrameFraction']);
    if (fraction > 0 && fraction < 1) out.push({ kind: kind('focus-cut-by-frame-edge'), ...base, part: part['name'] ?? part['occurrence'], inFrameFraction: fraction });
  }
  if (!subject) {
    for (const unit of list(state['occlusion'])) {
      if (hasNumber(unit['inFrameFraction'])) {
        const fraction = number(unit['inFrameFraction']);
        if (fraction < MOVER_OUT_OF_FRAME) out.push({ kind: 'mover-out-of-frame', ...base, part: unit['name'] ?? unit['id'], inFrameFraction: fraction });
      }
      if (legibilityFloor !== null && legibilityFloor > 0) {
        const area = hasNumber(unit['screenAreaFraction']) ? number(unit['screenAreaFraction']) : hasNumber(unit['frameShare']) ? number(unit['frameShare']) : null;
        if (area !== null && area + 1e-12 < legibilityFloor) out.push({ kind: 'mover-below-legibility-floor', ...base, part: unit['name'] ?? unit['id'], screenAreaFraction: area });
      }
    }
  }
  for (const unit of list(state['occludedUnits'])) out.push({ kind: kind('mover-occluded'), ...base, part: unit['name'] ?? unit['id'], hiddenBy: hiddenBy(unit) });
  const untested = number(state['occlusionUntested']);
  if (untested) out.push({ kind: kind('occlusion-untested'), ...base, count: untested });
  const cut = number(state['cutByFrameEdge']) - focus.filter(part => number(part['inFrameFraction']) > 0 && number(part['inFrameFraction']) < 1).length;
  if (cut > 0) out.push({ kind: kind('parts-cut-by-frame-edge'), ...base, count: cut });
  return out;
}

function compactState(state: Json | undefined): Json | null {
  if (!state) return null;
  const hidden = bounded(list(state['occludedUnits']).map(unit => unit['name'] ?? unit['id'])), cut = bounded(obstructed(state));
  const nearest = state['nearestShownPart'] as Json | null | undefined;
  return {
    onScreen: state['onScreen'], cutByFrameEdge: state['cutByFrameEdge'], focusPartsOnScreen: state['focusPartsOnScreen'], focusVisible: state['focusVisible'],
    occludedUnits: hidden.items, ...(hidden.more ? { moreOccludedUnits: hidden.more } : {}), obstructed: cut.items, ...(cut.more ? { moreObstructed: cut.more } : {}), occlusionUntested: state['occlusionUntested'],
    nearestShownPart: nearest ? { name: nearest['name'] ?? nearest['occurrence'], depthMm: number(nearest['depthMm']) } : null,
  };
}

function unitsOf(states: Json): Json {
  const units = bounded(movers(states));
  return units.items.length ? { movers: units.items, ...(units.more ? { moreMovers: units.more } : {}) } : {};
}

export function compactReview(review: Json): Json {
  const camera = (review['camera'] ?? {}) as Json, states = (review['states'] ?? {}) as Json;
  const subjects = ((review['framedSubjects'] as Json | undefined)?.['states'] ?? {}) as Json;
  return {
    family: review['family'], sample: review['sample'], code: review['code'], stageId: review['stageId'], stageStep: review['stageStep'], stepKey: review['stepKey'],
    ...(review['motionBoundaryScope'] ? { motionBoundaryScope: review['motionBoundaryScope'] } : {}),
    localIndex: review['localIndex'], title: review['title'], viewName: review['viewName'] ?? null, explicitView: review['explicitView'] ?? null,
    camera: { distance: number(camera['distance']), zoom: number(camera['zoom']), frameWidthMm: number(camera['frameWidthMm']), frameHeightMm: number(camera['frameHeightMm']), directionTargetToCamera: camera['directionTargetToCamera'] ?? null },
    productUpright: review['productUpright'] ?? null, declaredGround: review['declaredGround'] ?? null, partsMoving: list(review['partsMoving']).length,
    start: compactState(states['start'] as Json | undefined), finish: compactState(states['finish'] as Json | undefined), ...unitsOf(states),
    subjects: { start: compactState(subjects['start'] as Json | undefined), finish: compactState(subjects['finish'] as Json | undefined) },
  };
}

export function verdictInput(review: Json): Json {
  const unit = (row: Json): Json => ({ name: row['name'], id: row['id'], occlusionTested: row['occlusionTested'], meshOcclusionFraction: row['meshOcclusionFraction'],
    validRaySamples: row['validRaySamples'], inFrameFraction: row['inFrameFraction'],
    ...(row['screenAreaFraction'] !== undefined ? { screenAreaFraction: row['screenAreaFraction'] } : {}),
    hiddenBy: list(row['hiddenBy']).map(by => ({ name: by['name'], occurrence: by['occurrence'], rays: by['rays'] })),
    frameShare: row['frameShare'], facing: row['facing'], alongDeg: row['alongDeg'] });
  const slim = (state: Json | undefined, subject: boolean): Json | undefined => state && {
    parts: list(state['parts']).filter(part => subject || part['focus'] === true).map(part => ({ focus: part['focus'], inFrameFraction: part['inFrameFraction'], name: part['name'], occurrence: part['occurrence'] })),
    focusPartsOnScreen: state['focusPartsOnScreen'], focusVisible: state['focusVisible'], occludedUnits: list(state['occludedUnits']).map(unit), occlusion: list(state['occlusion']).map(unit).filter(row => row['frameShare'] !== undefined || row['screenAreaFraction'] !== undefined || obstructed({ occlusion: [row] }).length),
    occlusionUntested: state['occlusionUntested'], cutByFrameEdge: state['cutByFrameEdge'],
  };
  const states = (review['states'] ?? {}) as Json, subjects = ((review['framedSubjects'] as Json | undefined)?.['states'] ?? {}) as Json;
  return {
    stepKey: review['stepKey'], stageStep: review['stageStep'], sample: review['sample'], viewName: review['viewName'], productUpright: review['productUpright'],
    ...(review['legibilityFloor'] !== undefined ? { legibilityFloor: review['legibilityFloor'] } : {}),
    states: { start: slim(states['start'] as Json | undefined, false), finish: slim(states['finish'] as Json | undefined, false) },
    framedSubjects: { states: { start: slim(subjects['start'] as Json | undefined, true), finish: slim(subjects['finish'] as Json | undefined, true) } },
  };
}

export function frameVerdict(reviews: readonly Json[], options: { legibilityFloor?: number | null } = {}): Json {
  const counts: Record<string, number> = {};
  const problems: Problem[] = [];
  const steps = reviews.map(review => {
    const base = { step: String(review['stepKey']), stageStep: review['stageStep'], sample: review['sample'] };
    const subjects = (((review['framedSubjects'] ?? {}) as Json)['states'] ?? {}) as Json;
    const floor = hasNumber(review['legibilityFloor']) ? number(review['legibilityFloor']) : options.legibilityFloor ?? null;
    const own = (['start', 'finish'] as const).flatMap(boundary => [
      ...stateProblems(((review['states'] ?? {}) as Json)[boundary] as Json | undefined, { ...base, boundary }, false, floor),
      ...stateProblems(subjects[boundary] as Json | undefined, { ...base, boundary }, true),
    ]);
    if (review['productUpright'] === false) own.push({ kind: 'not-upright', ...base, boundary: 'view' });
    const seen = (['start', 'finish'] as const).flatMap(boundary => [
      ...obstructed(((review['states'] ?? {}) as Json)[boundary] as Json | undefined), ...obstructed(subjects[boundary] as Json | undefined),
    ].map(fact => ({ boundary, ...fact })));
    const kinds: Record<string, number> = {};
    for (const problem of own) { kinds[problem.kind] = (kinds[problem.kind] ?? 0) + 1; counts[problem.kind] = (counts[problem.kind] ?? 0) + 1; }
    problems.push(...own);
    const failing = own.some(problem => (FRAME_FAILING as readonly string[]).includes(problem.kind));
    return { ...base, view: review['viewName'] ?? null, verdict: failing ? 'fail' : 'pass', problems: kinds, ...(seen.length ? { obstructed: seen } : {}), ...unitsOf((review['states'] ?? {}) as Json) };
  });
  const failing = problems.filter(problem => (FRAME_FAILING as readonly string[]).includes(problem.kind));
  const listed = bounded(steps, STEP_LIMIT), examples = bounded(failing.length ? failing : problems, EXAMPLE_LIMIT);
  return {
    verdict: steps.some(step => step.verdict === 'fail') ? 'fail' : 'pass', rule: FRAME_RULE, reviews: reviews.length, problemCounts: counts,
    steps: listed.items, ...(listed.more ? { moreSteps: listed.more } : {}),
    examples: examples.items, ...(examples.more ? { moreExamples: examples.more } : {}),
  };
}
