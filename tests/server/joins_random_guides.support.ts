// A guide that is edited at random, for the tests of what the engine carries from one state of a guide to the next: units
// built on the bench, copies of units and of single parts, held and loosened screws, parts left out, moved or added in one
// build only, a borrowed scene asset, a belt with states, tools, rocking and pushed parts, working frames, words and views.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { must } from '../../server/checked.ts';
import { readList } from '../../core/guide-lists.ts';
import { stageDigest } from '../../server/frames/camera_contract.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { guideScenes, playedOperations } from '../../server/joins/guide.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import type { Graph } from '../../server/joins/model.ts';
import { displacedOf, type Operation, presentOf } from '../../server/joins/operations.ts';
import type { Occurrence, Project } from '../../server/joins/project.ts';
import type { GraphModel, SampleModel } from '../../server/joins/resolve.ts';
import { box, type Config, connect, design, graphOf, type Json, occurrence, type Part, place, projectFile, root } from './joins_boxes.support.ts';

const screw = (id: string, x: number, z: number): Part => ({ id, name: 'screw', at: [x, 0, z], size: [3, 3, 12], head: [0, 0, 1] });
const row = (id: string, name: string, x: number, z: number, step: number, size: Part['size'], n: number): Part[] => Array.from({ length: n }, (_, i) => box(`${id}${i + 1}`, name, x + i * step, z, size));
const parts: Part[] = [
  box('plate', 'plate', 0, 0, [120, 40, 4]), ...row('post', 'post', -30, 12, 60, [8, 8, 20], 2), ...row('ring', 'ring', -30, 24, 60, [12, 12, 4], 2), box('w1', 'washer', -30, 27, [6, 6, 2]), box('w2', 'washer', -30, 29, [7, 7, 2]), box('w3', 'washer', 30, 27, [6, 6, 2]),
  box('capA', 'cap', 0, 8, [10, 10, 6]), box('capB', 'cap', 0, 9, [10, 10, 8]), screw('s1', -15, 6), screw('s2', 15, 6), box('duct', 'duct', 0, -20, [40, 30, 20]), box('fan', 'fan', 0, -35, [40, 30, 10]), screw('f1', -10, -28), screw('f2', 10, -28),
  box('rail', 'rail', 300, 0, [160, 10, 4]), ...row('pad', 'pad', 240, 4, 40, [8, 8, 4], 4), ...row('nut', 'nut', 240, 8, 40, [6, 6, 4], 4), box('stop', 'stop', 326, 8, [6, 6, 4]), ...row('tray', 'tray', 500, 0, 60, [40, 40, 4], 2), ...row('peg', 'peg', 500, 8, 60, [6, 6, 12], 2), ...row('lid', 'lid', 500, 16, 60, [20, 20, 4], 2),
  box('block', 'block', 400, 60, [20, 20, 10]), box('lever', 'lever', 400, 70, [6, 6, 10]), box('shelf', 'shelf', 760, 0, [100, 100, 4]), box('cup', 'cup', 740, 10, [8, 8, 10]), box('donor', 'donor', 780, 10, [8, 8, 10]), box('frame', 'frame', 0, -60, [900, 40, 20]), box('key', 'key', 0, 60, [6, 6, 30]), box('anvil', 'anvil', 0, 90, [30, 30, 10]), box('plug', 'plug', 0, 100, [8, 8, 10]), box('bolt', 'bolt', 14, 100, [6, 6, 6]),
];
const without = (...gone: string[]): string[] => parts.map(p => p.id).filter(id => id !== 'donor' && !gone.includes(id));
const configs: Config[] = [{ params: { v: 'A' }, parts: without('capB', 'stop') }, { params: { v: 'B' }, parts: without('capA') }, { params: { v: 'C' }, parts: without('capB', 'stop') }, { params: { v: 'D' }, parts: without('capA') }];
/** What lies elsewhere in one build: a ring and a fan in C, the stop beside another nut in D. */
const elsewhere: Record<string, Part[]> = { C: [box('ring2', 'ring', 30, 30, [12, 12, 4]), box('fan', 'fan', 3, -35, [40, 30, 10])], D: [box('stop', 'stop', 286, 8, [6, 6, 4])] };

export function randomProject(): Project {
  projectFile('smart_objects.json', { format: 'monolith-smart-objects-v1', descriptors: { belt: { kind: 'belt', states: { loose: {}, wrapped: {}, tight: {} } } } });
  fs.mkdirSync(path.join(root, 'core'), { recursive: true });
  fs.writeFileSync(path.join(root, 'core/datasets.registry.json'), JSON.stringify({ datasets: { boxes: { manifest: 'manifest.json', smartObjects: 'variants/projects/boxes/smart_objects.json' } } }));
  const project = design(parts, configs), donor: Occurrence = { ...must(project.occ.get('donor'), 'donor'), narration: { descriptor: 'donor', source: { file: 'source.step', sha256: '0'.repeat(64) }, path: 'source', transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] } };
  project.occ.set('donor', donor);
  for (const sample of project.samples) {
    // The borrowed part stands elsewhere in one build too, as it does when its partner is another size there.
    const moved = new Map((elsewhere[sample.label] ?? []).map(p => [p.id, occurrence(p)])), lent = sample.label === 'B' ? { ...occurrence(box('donor', 'donor', 790, 10, [8, 8, 10])), narration: must(donor.narration, 'its source') } : donor;
    moved.set('donor', lent);
    sample.seat = id => moved.get(id) ?? project.occ.get(id);
    sample.narration = new Map([['donor', lent]]);
  }
  return connect(project, { kind: 'clamps', roles: { s1: 'fastener', plate: 'threaded-into', ring1: 'clamped' } }, { kind: 'clamps', roles: { f1: 'fastener', duct: 'threaded-into', fan: 'clamped' } }, { kind: 'clamps', roles: { f2: 'fastener', duct: 'threaded-into', fan: 'clamped' } }, { kind: 'touches', roles: { post2: 'part', ring2: 'part' } });
}

const frame = (axis: string, part: string): Json => ({ axis, angle: 90, pivot: { part: { occ: [part] }, at: [0.5, 0.5, 0.5] } });
const choices = {
  postD: [40, 55, 20], postDir: ['+z', '+x', '-y'], postKind: ['place', 'slide', 'path'], together: [false, true], named: [false, true], ringShort: [0, 6, 3], push: ['', 'both', 'one'], cap: ['', 'plain', 'plain', 'short', 'short', '', 'twice'], capD: [20, 25],
  act: ['', 'back', 'back', 'part', 'hinge', 'turn', 'out'], actD: [10, 15], stack: ['', 'flat', 'spread'], screws: ['screw', 'held', 'threaded', ''], loosen: [false, true], tight: [0, 2, 5], screwD: [30, 40],
  fan: ['held', 'screw', ''], fanAct: ['', 'back', 'out'], fanTight: ['', 'bench', 'mounted'], frameA: ['', 'offset'], side: ['', 'waits 20', 'rocks 20', 'rocks 35', 'rocks 20 alone', 'rocks 35 alone', 'turned'], lever: [20, 30], slide: ['', 'at once', 'after plug'],
  nuts: ['', 'loose', 'together', 'short'], stop: ['', 'before', 'after'], nutCopies: [undefined, false], pegs: ['', 'plain', 'short 4', 'short 7'], pegCopies: [undefined, false], lids: ['', 'on', 'on short'], home: ['', 'both', 'first'], key: ['', 'one', 'two'],
  donor: ['', 'given 20', 'given 30', 'rocks 20', 'rocks 40', 'seen', 'with cup', 'with cup'], belt: ['', 'loose', 'wrapped', 'tight'], mountDir: ['+z', '+y'], mountD: [60, 90], mountKind: ['place', 'path', 'rock'], order: [false, true], look: [false, true],
  teach: ['', 'one batch', 'two batches', 'at once', 'stops', 'no magazine'], continues: [false, true], early: [false, true], chapter: ['Bench', 'Other'], restA: ['', 'BOTTOM', 'TOP', 'hand'], restB: ['', 'FRONT', 'hand'], covers: ['', '', 'A', 'C', 'D', 'CD'],
  title: ['a', 'b'], repeat: ['Repeat it', 'And the others'], labels: [false, true], view: ['', 'FRONT', 'FRONT+RIGHT+TOP'], zoom: [1, 1.4], why: ['x', 'y'],
} as const;
export type Choices = { [K in keyof typeof choices]: (typeof choices)[K][number] };
export const firstChoices = Object.fromEntries(Object.entries(choices).map(([name, all]) => [name, all[0]])) as Choices;

const occ = (...ids: string[]): Json => ({ occ: ids });
const rests = (face: string, why: string): Json => face === 'hand' ? { hand: true, reason: why } : { face, reason: why };
export function guideFrom(o: Choices): Graph {
  const joins: Json[] = [], bench: Json[] = [], rock = (angle: number, part: string): Json => ({ rock: { axis: '+x', angle, pivot: { part: occ(part), at: [0.5, 0, 0.5] } } });
  let tip = 'posts';
  const add = (join: Json): void => { joins.push({ chapter: o.chapter, ...join }); tip = String(join['id']); }, on = (id: string, inputs: Json[], more: Json = {}): void => { add({ id, base: { result: tip }, inputs, ...more }); };
  add({ id: 'posts', base: { part: occ('plate') }, inputs: [{ part: o.named ? { position: 'spots' } : occ('post1', 'post2'), how: o.postKind === 'path' ? { kind: 'path', via: [[0, 20, o.postD], [0, 0, o.postD]] } : { kind: o.postKind, dir: o.postDir, distance: o.postD }, ...(o.together ? { together: true } : {}) }],
    ...(o.frameA ? { workingFrame: { offset: [50, 0, 0] } } : {}), ...(o.restA ? { rests: rests(o.restA, o.why) } : {}) });
  on('rings', ['ring1', 'ring2'].map(id => ({ part: occ(id), how: place('+z', 30), ...(o.ringShort ? { short: o.ringShort } : {}) })));
  if (o.stack) on('stack', [{ ...(o.stack === 'spread' ? { stack: [occ('w1'), occ('w2')], carrier: occ('ring1') } : { stack: [occ('w1', 'w3')], carrier: occ('ring1', 'ring2') }), how: { kind: 'stack', dir: '+z', distance: 40, ...(o.stack === 'spread' ? { spread: 4 } : {}) } }]);
  if (o.push && o.ringShort) add({ id: 'push', verb: 'push', base: { result: tip }, parts: [occ(...o.push === 'both' ? ['ring1', 'ring2'] : ['ring1'])] });
  if (o.screws) on('screws', ['s1', 's2'].map(id => ({ part: occ(id), how: o.screws === 'held' ? place('+z', o.screwD) : { kind: 'screw', distance: o.screwD }, ...(o.screws === 'screw' ? {} : { held: o.screws === 'held' ? true : 'threaded' }) })));
  if (o.act && (!o.ringShort || o.push === 'both')) add({ id: 'act', verb: 'actuate', base: { result: tip }, ...(o.act === 'part' ? { parts: [occ('ring1', 'post1')] } : {}), returns: o.act !== 'out', motion: o.act === 'hinge' ? { kind: 'hinge', axis: '+x', through: occ('post1'), angle: 30 } : o.act === 'turn' ? { kind: 'turn', ...frame('+z', 'plate') } : { kind: 'translate', dir: '+x', distance: o.actD } });
  if (o.loosen && o.screws) add({ id: 'loosen', verb: 'unscrew', base: { result: tip }, parts: [occ('s1'), occ('s2')], distance: 5 });
  if (o.tight && o.screws) add({ id: 'tight', verb: 'retighten', base: { result: tip }, parts: [occ('s1', 's2')], distance: o.tight });
  if (o.cap) on('cap', [{ part: occ('capA', 'capB'), how: place('+z', o.capD), ...(o.cap === 'short' ? { short: 4 } : {}) }]);
  const top = tip, start = joins.length;
  const other = (join: Json): void => { add({ chapter: 'Duct', ...join }); };
  other({ id: 'fan', base: { part: occ('duct') }, inputs: [{ part: occ('fan'), how: place('-z', 30) }], ...(o.restB ? { rests: rests(o.restB, o.why) } : {}), ...(o.early ? { walk: 'early' } : {}) });
  if (o.fan) other({ id: 'fan_screws', base: { result: tip }, inputs: [{ part: occ('f1', 'f2'), how: o.fan === 'held' ? place('+z', 25) : { kind: 'screw', distance: 25 }, ...(o.fan === 'held' ? { held: true } : {}) }] });
  if (o.fanAct) other({ id: 'fan_act', verb: 'actuate', base: { result: tip }, returns: o.fanAct === 'back', motion: { kind: 'translate', dir: '+z', distance: o.actD } });
  if (o.fanTight === 'bench' && o.fan === 'held') other({ id: 'fan_tight', verb: 'retighten', base: { result: tip }, parts: [occ('f1', 'f2')], distance: 2 });
  if (o.cap === 'twice') other({ id: 'twice', base: { result: tip }, inputs: [{ part: occ('capA'), how: place('+x', 20) }] });
  const bottom = tip;
  bench.push(...joins.splice(start));
  if (o.side) {
    const [kind, far = '20', alone] = o.side.split(' ');
    if (kind !== 'turned') joins.push({ id: 'laid_block', verb: 'given', chapter: 'Side', parts: [occ('block')], how: { ...place('+z', 30), ...(kind === 'rocks' ? rock(Number(far), 'block') : {}) } });
    if (!alone) joins.push({ id: 'lever', chapter: 'Side', base: kind === 'turned' ? { part: occ('block') } : { result: 'laid_block' }, inputs: [{ part: occ('lever'), how: place('+y', o.lever) }], ...(kind === 'turned' ? { workingFrame: frame('+x', 'block') } : {}) });
  }
  joins.push(...bench, { id: 'frame', verb: 'reference', chapter: 'Mount', parts: [occ('frame')] });
  const inputs: Json[] = [{ result: top, how: o.mountKind === 'path' ? { kind: 'path', via: [[0, 40, o.mountD], [0, 0, o.mountD]] } : { ...place(o.mountDir, o.mountD), ...(o.mountKind === 'rock' ? rock(20, 'plate') : {}) } }, { result: bottom, how: place('+y', 70) }];
  joins.push({ id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: o.order ? inputs.reverse() : inputs });
  tip = 'mount';
  const mounted = (join: Json): void => { joins.push({ chapter: 'Mount', base: { result: tip }, ...join }); tip = String(join['id']); };
  if (o.fanTight === 'mounted' && o.fan === 'held') mounted({ id: 'fan_tight', verb: 'retighten', parts: [occ('f1', 'f2')], distance: 2 });
  if (o.nuts) {
    const rail = { chapter: 'Rail' }, stop = { ...rail, id: 'stop', inputs: [{ part: occ('stop'), how: place('+z', 25) }] }, nuts = { ...rail, id: 'nuts', inputs: [{ part: { name: 'nut' }, how: place('+z', 20), ...(o.nuts === 'together' ? { together: true } : o.nuts === 'short' ? { short: 5 } : {}) }] };
    const chain = o.stop === 'before' ? [stop, nuts] : o.stop ? [nuts, stop] : [nuts];
    joins.push({ ...rail, id: 'pads', base: { part: occ('rail') }, inputs: [{ part: { name: 'pad' }, how: place('+z', 15), together: true }] });
    chain.forEach((join, i) => { joins.push({ ...join, base: { result: i ? must(chain[i - 1], 'the join before').id : 'pads' } }); });
  }
  if (o.pegs) {
    joins.push({ id: 'pegs', chapter: 'Trays', base: { part: { name: 'tray' } }, inputs: [{ part: { name: 'peg' }, how: place('+z', 30), ...(o.pegs === 'plain' ? {} : { short: Number(o.pegs.slice(6)) }) }] });
    if (o.home && o.pegs !== 'plain') joins.push({ id: 'pegs_home', verb: 'push', chapter: 'Trays', base: { result: 'pegs' }, parts: [o.home === 'both' ? { name: 'peg' } : occ('peg1')] });
    if (o.lids) joins.push({ id: 'lids', chapter: 'Trays', base: { result: o.home && o.pegs !== 'plain' ? 'pegs_home' : 'pegs', count: 1 }, inputs: [{ part: occ('lid1', 'lid2'), how: place('+z', 25), ...(o.lids === 'on' ? {} : { short: 3 }) }] });
  }
  // A lever pushed aside and left there, before or after the plug goes in.
  if (o.side && !o.side.endsWith('alone') && o.slide) joins.push({ id: 'slide', verb: 'actuate', chapter: 'Trays', base: { result: 'lever' }, parts: [occ('lever')], returns: false, motion: { kind: 'translate', dir: '+y', distance: 40 }, ...(o.slide === 'after plug' ? { walk: { after: 'plug', scope: 'step' } } : {}) });
  // In the chapter of the trays, and touching none of them: what it shows beside its own work is what the trays left there.
  joins.push({ id: 'plug', chapter: 'Trays', base: { part: occ('anvil') }, inputs: [{ part: occ('plug'), how: place('+z', 20) }] });
  if (o.key === 'two') joins.push({ id: 'bolt', verb: 'tool', chapter: 'Trays', base: { result: 'plug' }, inputs: [{ part: occ('bolt'), how: place('+x', 40) }] });
  if (o.key) joins.push({ id: 'key', verb: 'tool', chapter: 'Trays', base: { result: o.key === 'two' ? 'bolt' : 'plug' }, inputs: [{ part: occ('key'), how: place('-z', 40) }] });
  // The own cup and the borrowed part start on each other's side of the shelf, so their ways cross.
  if (o.donor === 'with cup') joins.push({ id: 'cup', chapter: 'Other parts', base: { part: occ('shelf') }, inputs: [{ part: occ('cup', 'donor'), how: place('inward', 60), together: true }] });
  else if (o.donor) {
    const [kind = '', far = '20'] = o.donor.split(' ');
    joins.push(kind === 'seen' ? { id: 'donor', verb: 'reference', chapter: 'Other parts', parts: [occ('donor')] } : { id: 'donor', verb: 'given', chapter: 'Other parts', parts: [occ('donor')], how: { ...place('+z', kind === 'rocks' ? 30 : Number(far)), ...(kind === 'rocks' ? rock(Number(far), 'donor') : {}) } });
    if (kind !== 'seen') joins.push({ id: 'show', verb: 'actuate', chapter: 'Other parts', base: { result: 'donor' }, motion: { kind: 'translate', dir: '+x', distance: 5 }, returns: true });
    joins.push({ id: 'cup', chapter: 'Other parts', base: { part: occ('shelf') }, inputs: [{ part: occ('cup'), how: place('+z', 20) }] });
  }
  if (o.belt) joins.push({ id: 'belt', verb: 'smart', descriptor: 'belt', initial: 'loose', chapter: 'Mount' }, ...o.belt === 'loose' ? [] : [{ id: 'wrap', verb: 'state', sets: { belt: o.belt }, chapter: 'Mount' }]);
  if (o.look) mounted({ id: 'look', verb: 'inspect', parts: [occ('ring1')] });

  const taught: Record<string, Json> = { 'one batch': { batches: [[0, 1]] }, 'two batches': { batches: [[0], [1]] }, 'at once': { batches: [[0], [1]], concurrent: [[0, 1]] }, stops: { batches: [[0, 1]], stops: true }, 'no magazine': { batches: [[0, 1]], magazine: false } };
  const alone = { teaching: { batches: [[0]], copies: false } }, camera = o.view || o.zoom !== 1 ? { camera: { ...(o.view ? { view: o.view } : {}), zoom: o.zoom, reason: o.why } } : {}, ids = new Set(joins.map(join => join['id']));
  const steps: Record<string, Json> = { posts: { title: o.title, ...camera }, rings: { copies: o.repeat, ...(o.teach ? { teaching: taught[o.teach] } : {}), ...(o.continues ? { continues: 'posts' } : {}) }, nuts: { copies: o.repeat, ...(o.nutCopies === false ? alone : {}) }, pegs: { title: o.title, copies: o.repeat, ...(o.pegCopies === false ? alone : {}) }, mount: { ...camera }, act: o.labels ? { labels: { 0: 'one', 1: 'two' } } : {} };
  const graph = graphOf(joins, Object.fromEntries(Object.entries(steps).filter(([id, step]) => ids.has(id) && Object.keys(step).length)));
  graph.positions = { spots: { occ: o.postD === 20 ? ['post1'] : ['post1', 'post2'] } };
  if (o.covers) graph.covers = Array.from(o.covers, v => ({ v }));
  return graph;
}

/** Random numbers that are the same in every run with the same seed. */
export function dice(seed: number): { roll: () => number; one: <T>(of: readonly T[]) => T } {
  let state = seed;
  const roll = (): number => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  return { roll, one: <T>(of: readonly T[]): T => of[Math.floor(roll() * of.length)] as T };
}
/** The next state: one or two things decided anew, or one of the last states taken back. */
export function edited(was: Choices, before: readonly Choices[], { roll, one }: ReturnType<typeof dice>): Choices {
  if (before.length > 2 && roll() < 0.25) return one(before.slice(-4));
  const next: Record<string, unknown> = { ...was };
  for (let n = roll() < 0.3 ? 2 : 1; n > 0; n--) { const name = one(Object.keys(choices) as (keyof Choices)[]); next[name] = one<unknown>(choices[name]); }
  return next as Choices;
}

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, own: unknown) => own instanceof Map ? [...own].sort(([a], [b]) => String(a) < String(b) ? -1 : 1) : own instanceof Set ? [...own].sort() : own) ?? 'null');
const operation = (op: Operation): unknown => ({ ...op, present: [...presentOf(op)].sort(), displaced: [...displacedOf(op)].sort(), rotations: [...op.rotations ?? []].sort(([a], [b]) => a < b ? -1 : 1) });
const posed = (sm: SampleModel, join: string): unknown => [sm.posesBefore, sm.posesAfter, sm.rotationsBefore, sm.rotationsAfter].map(all => [...all?.get(join) ?? []].sort(([a], [b]) => a < b ? -1 : 1));
/** Everything a reader, a check or a camera sees of a model, for a comparison with the same guide worked out from nothing. */
export function tells(model: GraphModel, invariants = checkInvariants(model, model.graph)): Record<string, unknown> {
  const made = compileGraph(model), scenes = guideScenes(model);
  return plain({
    guide: made.guide, errors: made.errors, warnings: made.warnings, steps: made.steps, problems: [model.problems, ...model.samples.map(sm => sm.problems)], invariants, cameras: stageDigest(model), walk: model.walk, guideSteps: model.steps,
    builds: Object.fromEntries(model.samples.map(sm => [sm.sample.label, {
      nodes: [...sm.nodes].map(([id, { join, ...node }]) => [id, node, { ...join, intent: null, ...(join.rests ? { rests: { ...join.rests, reason: null } } : {}) }]), owner: sm.owner, copies: sm.copies, frames: sm.frames, present: sm.present, instanceOf: sm.instanceOf, hits: sm.filterHits, installed: [...sm.installedInto].map(([id, own]) => [id, own.join, own.into]),
      operations: [...sm.operations].map(([id, list]) => [id, list.map(operation)]), poses: model.walk.map(id => [id, posed(sm, id)]), starts: [...sm.sample.occIds, 'donor'].map(id => [id, sm.initialPose(id)]), scenes: scenes.extras.get(sm),
      states: model.steps.map(({ key }) => { const state = sm.states.get(key); return state && [key, { ...['active', 'played', 'smart', 'context', 'arrivals', 'finished', 'represented', 'away', 'hiddenInstalled', 'start', 'finish', 'bench', 'beats'].reduce<Record<string, unknown>>((all, name) => ({ ...all, [name]: state[name as 'bench'] }), {}), plan: state.plan.map(({ kind, continues, workingSet, slot, moves }) => [kind, continues, workingSet, slot, moves.map(({ ops, ...when }) => [when, ops.map(op => op.key)])]) }]; }),
    }])),
  }) as Record<string, unknown>;
}
/** The first places where two of them differ. */
export function differences(a: unknown, b: unknown, at = '', out: string[] = []): string[] {
  if (out.length >= 6) return out;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) { if (a !== b) out.push(`${at}: ${JSON.stringify(a)?.slice(0, 160)} is ${JSON.stringify(b)?.slice(0, 160)} from nothing`); return out; }
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) differences((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${at}.${key}`, out);
  return out;
}

/**
 * What a build shows and sweeps of each join: what a change of the join would have to change. Without its words, without the
 * belts drawn beside it, and without the pause before a page, which only says that another one comes before it. The pages
 * count only where a guide can be written: with an error in it nobody gets them.
 */
export function playedFacts(model: GraphModel): Map<string, Map<string, string>> {
  const written = ![...model.problems, ...model.samples.flatMap(sm => sm.problems)].some(problem => !problem.warning);
  return new Map(model.samples.map(sm => {
    const own: GraphModel = { ...model, samples: [sm] }, made = compileGraph(own), { guide } = made, facts = new Map<string, unknown[]>(), nameOf = (at: number): string => { const part = guide.parts[at]; return typeof part === 'string' ? part : String((part as unknown as unknown[])[0]); };
    const named = (list: number | undefined): string[] | undefined => list === undefined ? undefined : readList(guide.lists[list] ?? []).map(nameOf).filter(name => !name.startsWith('belt|')).sort(), about = (from: { about?: { on?: number } }): Json => from.about?.on === undefined ? {} : { about: { ...from.about, on: nameOf(from.about.on) } };
    if (written) facts.set(WRITTEN, []);
    for (const page of guide.pages) {
      const join = must(made.pages.get(page.id), page.id).join, seen = page as typeof page & { rests?: unknown };
      facts.set(join, [...facts.get(join) ?? [], { rests: seen.rests, shows: named(page.shows), opens: named(page.opens), moving: named(page.moving), acts: named(page.acts), work: named(page.work), ms: page.ms,
        lay: page.lay?.map(lay => ({ ...lay, ...about(lay), of: named(lay.of) })), moves: page.moves?.map(({ cart: _cart, name: _name, owner: _owner, pool: _pool, slot: _slot, ...move }) => ({ ...move, ...about(move), of: named(move.of), how: { ...move.how, order: 0 } })) }]);
    }
    for (const id of model.walk) { const swept = playedOperations(sm, id); if (swept.length) facts.set(`${id} swept`, swept.map(op => { const at = new Map(displacedOf(op)), present = [...presentOf(op)].sort(); return [op.kind, op.instance, op.movers, op.phases, op.hinge, present, present.map(part => at.get(part)?.map(v => Math.round(v * 1e4) / 1e4 + 0)), present.map(part => op.rotations?.get(part)?.matrix)]; })); }
    return [sm.sample.key, new Map([...facts].map(([key, value]) => [key, JSON.stringify(value)]))];
  }));
}
const WRITTEN = 'the guide can be written';
export function playedDifferently(was: Map<string, Map<string, string>>, now: Map<string, Map<string, string>>): Map<string, string> {
  const out = new Map<string, string>();
  for (const [build, facts] of now) { const before = was.get(build); if (before) for (const key of new Set([...facts.keys(), ...before.keys()])) if (facts.get(key) !== before.get(key) && key !== WRITTEN && (key.endsWith(' swept') || (facts.has(WRITTEN) && before.has(WRITTEN)))) out.set(key.replace(/ swept$/, ''), `${key} in ${build}`); }
  return out;
}
export const sameTelling = (a: unknown, b: unknown, what: string): void => { const found = differences(a, b); assert.ok(!found.length, `${what}\n${found.join('\n')}`); };
