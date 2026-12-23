import type { GuideStep } from './guide.ts';
import { stateText } from './invariants.ts';
import type { Play } from './operations.ts';
import type { Project } from './project.ts';
import { type GraphModel, nodeKey, type NodeModel, type SampleModel } from './resolve.ts';
import { memoWeak, pushTo } from './util.ts';
import { isZero } from './vec.ts';

export interface Changes { joins: Set<string>; builds: Set<string> }

const moveTexts = new WeakMap<Play, string>();
const movesOf = (sm: SampleModel, join: string): string => {
  const play = sm.playback?.plays.get(join)?.play;
  return play ? memoWeak(moveTexts, play, () => JSON.stringify([play.effect, play.list], (key, value: unknown) => key === 'rotations' || key === 'present' || key === 'displaced' ? undefined : value)) : '';
};
const sameNode = (a: NodeModel | undefined, b: NodeModel | undefined): boolean => a === b || (!!a && !!b && nodeKey(a) === nodeKey(b));

function scene(project: Project, sm: SampleModel, join: string, steps: readonly GuideStep[]): string {
  const states = steps.map(step => sm.states.get(step.key)), shown = new Set(states.flatMap(state => state ? [...state.start, ...state.finish] : []));
  const places = [...shown].flatMap(part => {
    const at = sm.posesBefore.get(join)?.get(part) ?? sm.initialPose(part), turn = sm.rotationsBefore?.get(join)?.get(part)?.matrix;
    return isZero(at, 1e-6) && !turn ? [] : [[part, at, turn]];
  });
  return JSON.stringify([states.map(state => [stateText(project, state), state?.plan.map(({ kind, moves }) => [kind, moves.map(({ ops: _ops, ...when }) => when)])]), places]);
}

const stepsOf = (steps: readonly GuideStep[]): Map<string, GuideStep[]> => {
  const own = new Map<string, GuideStep[]>();
  for (const step of steps) pushTo(own, step.join, step);
  return own;
};

export function changesBetween(before: GraphModel, after: GraphModel): Changes {
  const { project } = after, changes: Changes = { joins: new Set(), builds: new Set() }, known = new Map(before.samples.map(sm => [sm.sample.key, sm]));
  const play = (join: string, builds: readonly SampleModel[]): void => {
    if (builds.length) changes.joins.add(join);
    for (const { sample } of builds) changes.builds.add(sample.key);
  };
  const stepsBefore = stepsOf(before.steps), stepsAfter = stepsOf(after.steps), walk = new Set([...before.walk, ...after.walk]);
  for (const now of after.samples) {
    const was = known.get(now.sample.key);
    for (const join of walk) {
      const mine = stepsBefore.get(join) ?? [], own = stepsAfter.get(join) ?? [], here = now.nodes.get(join), there = was?.nodes.get(join);
      if (!here?.exists && !there?.exists) continue;
      const kept = was && here === there && now.playback?.plays.get(join) === was.playback?.plays.get(join) && mine.length === own.length && own.every((step, i) => now.states.get(step.key) === was.states.get(mine[i]?.key ?? ''));
      if (kept || (was && sameNode(here, there) && movesOf(now, join) === movesOf(was, join) && scene(project, now, join, own) === scene(project, was, join, mine))) continue;
      play(join, [now]);
    }
  }
  const pages = [before, after].map(({ graph }) => (join: string): string | undefined => graph.presentation.steps?.[join]?.continues);
  for (const join of walk) if (pages[0]?.(join) !== pages[1]?.(join)) play(join, after.samples.filter(sm => sm.nodes.get(join)?.exists));
  for (const join of changes.joins) for (const page of pages) {
    const head = page(join);
    if (head !== undefined && walk.has(head)) changes.joins.add(head);
  }
  return changes;
}
