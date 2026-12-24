import { groundFacesOf } from './ground.ts';
import type { GuideStep } from './guide.ts';
import { stateText } from './invariants.ts';
import type { Play } from './operations.ts';
import { type GraphModel, nodeKey, type NodeModel, type SampleModel } from './resolve.ts';
import { memoWeak, pushTo } from './util.ts';

export interface Changes { joins: Set<string>; builds: Set<string> }

const moveTexts = new WeakMap<Play, string>(), nodeTexts = new WeakMap<NodeModel, string>();
const movesOf = (sm: SampleModel, join: string): string => {
  const play = sm.playback?.plays.get(join)?.play;
  return play ? memoWeak(moveTexts, play, () => JSON.stringify([play.effect, play.list], (key, value: unknown) => key === 'rotations' || key === 'present' || key === 'displaced' ? undefined : value)) : '';
};
const nodeText = (node: NodeModel | undefined): string => node ? memoWeak(nodeTexts, node, () => nodeKey(node)) : '';
const placeOf = (sm: SampleModel, join: string, part: string): string => JSON.stringify([sm.posesBefore.get(join)?.get(part) ?? sm.initialPose(part), sm.rotationsBefore?.get(join)?.get(part)?.matrix]);

function writtenOf(model: GraphModel): Map<string, string> {
  const faces = groundFacesOf(model);
  return new Map(model.graph.joins.map(({ intent: _why, name: _name, ...join }) => {
    const { title: _title, heads: _heads, classes: _classes, copies: _copies, body: _body, labels: _labels, camera: _camera, ...plays } = model.graph.presentation.steps?.[join.id] ?? {};
    return [join.id, JSON.stringify([join, plays, faces.get(join.id)])];
  }));
}
function stepsOf(steps: readonly GuideStep[]): Map<string, string[]> {
  const own = new Map<string, string[]>();
  for (const step of steps) pushTo(own, step.join, step.key);
  return own;
}

export function changesBetween(before: GraphModel, after: GraphModel): Changes {
  const changes: Changes = { joins: new Set(), builds: new Set() }, known = new Map(before.samples.map(sm => [sm.sample.key, sm])), stepsBefore = stepsOf(before.steps), stepsAfter = stepsOf(after.steps), walk = new Set([...before.walk, ...after.walk]);
  const common = new Set(before.walk.filter(id => after.walk.includes(id))), order = (all: readonly string[]): string => all.filter(id => common.has(id)).join(), sameWalk = order(before.walk) === order(after.walk);
  for (const now of after.samples) {
    const was = known.get(now.sample.key), joins = [...walk].filter(join => !!now.nodes.get(join)?.exists || !!was?.nodes.get(join)?.exists), differ = new Set(was ? [] : joins);
    if (was) {
      const [course, before] = [now, was].map(sm => sm.playback?.courses() ?? new Map<string, string>()) as [ReadonlyMap<string, string>, ReadonlyMap<string, string>], elsewhere = [...new Set([...course.keys(), ...before.keys()])].filter(part => course.get(part) !== before.get(part) || (!sameWalk && course.get(part) !== '0,0,0'));
      for (const join of joins) if (now.playback?.plays.get(join)?.play !== was.playback?.plays.get(join)?.play && movesOf(now, join) !== movesOf(was, join)) differ.add(join);
      for (const join of joins) {
        if (differ.has(join)) continue;
        const own = stepsAfter.get(join) ?? [], mine = stepsBefore.get(join) ?? [], states = own.map(key => now.states.get(key));
        const same = now.nodes.get(join) === was.nodes.get(join) || nodeText(now.nodes.get(join)) === nodeText(was.nodes.get(join));
        if (!same || own.length !== mine.length || states.some((state, i) => { const other = was.states.get(mine[i] as string); return state !== other && stateText(state) !== stateText(other); })
          || elsewhere.some(part => states.some(state => state?.start.has(part) || state?.finish.has(part) || state?.hiddenInstalled?.has(part)) && placeOf(now, join, part) !== placeOf(was, join, part))) differ.add(join);
      }
    }
    for (const join of differ) changes.joins.add(join);
    if (differ.size) changes.builds.add(now.sample.key);
  }
  const writtenBefore = writtenOf(before), writtenAfter = writtenOf(after);
  for (const join of walk) if (!changes.joins.has(join) && writtenBefore.get(join) !== writtenAfter.get(join)) {
    const builds = after.samples.filter(sm => sm.nodes.get(join)?.exists);
    if (builds.length) changes.joins.add(join);
    for (const { sample } of builds) changes.builds.add(sample.key);
  }
  const pages = [before, after].flatMap(({ graph }) => Object.entries(graph.presentation.steps ?? {}).flatMap(([join, { continues }]) => continues !== undefined && walk.has(join) && walk.has(continues) ? [[join, continues] as const] : []));
  for (const join of changes.joins) for (const [one, other] of pages) if (one === join) changes.joins.add(other); else if (other === join) changes.joins.add(one);
  return changes;
}
