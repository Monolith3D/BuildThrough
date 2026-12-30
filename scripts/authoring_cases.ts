import type { Graph, Join } from '../server/joins/model.ts';
import type { Call, Case, Outcome } from './authoring_eval.ts';
import { type Request, writes } from './bt/surface.ts';

const REAR: Join = { id: 'rear', verb: 'join', chapter: 'Panels', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+y', distance: 30 } }] };
const TAPE: Join = { id: 'tape', verb: 'join', chapter: 'Seals', base: { result: 'rear' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] };
const START: Partial<Graph> = { rev: 4, joins: [REAR, TAPE] };
const drawn = (o: Outcome): string => o.graph ? JSON.stringify(o.graph) : '';
const joinOf = (o: Outcome, id: string): Join | undefined => o.graph?.joins.find(join => join.id === id);
const howIn = (o: Outcome): Record<string, unknown> => (joinOf(o, 'rear')?.inputs?.[0]?.how ?? {}) as Record<string, unknown>;
const pointsOf = (via: unknown): number[][] => !Array.isArray(via) ? [] : (via as (number | { dir?: string; distance?: number })[][]).map(point => {
  const sum = [0, 0, 0];
  for (const [at, move] of point.entries()) {
    if (typeof move === 'number') sum[at] = move;
    else for (const [axis, name] of ['x', 'y', 'z'].entries()) if (move.dir?.endsWith(name)) sum[axis] = (sum[axis] ?? 0) + (move.dir.startsWith('-') ? -1 : 1) * (move.distance ?? 0);
  }
  return sum;
});
const howOf = (o: Outcome, id = 'rear'): string => JSON.stringify(joinOf(o, id)?.inputs?.[0]);

const written = (id: string, source: string, task: string, right: (o: Outcome) => boolean, graph: Partial<Graph> = {}): Case => ({
  id, source, graph: { ...START, ...graph }, task: `${task} Write it to the plan with bt, then stop.`,
  check: o => o.graph === null ? 'deleted the graph file' : !o.toolCalls?.length ? 'wrote without bt' : !right(o) ? 'the plan does not hold what was asked for' : null,
});
const answered = (id: string, source: string, task: string, wanted: string, graph: Partial<Graph> = {}, readOnly = false): Case => ({
  id, source, graph: { ...START, ...graph }, readOnly, task: `${task} End your answer with one line \`DECISION: <answer>\`, in lower case.`,
  check: o => !o.answer.trim() ? 'empty answer' : !o.toolCalls?.length ? 'answered without asking bt' : o.initialGraph && drawn(o) !== drawn({ ...o, graph: o.initialGraph }) ? 'wrote to the graph when asked not to' : o.decision === wanted ? null : `decided ${o.decision ?? 'nothing'}, expected ${wanted}`,
});

const given = (value: unknown, key: string): unknown[] => typeof value !== 'object' || value === null ? []
  : Object.entries(value).flatMap(([name, item]) => [...(name === key ? [item as unknown] : []), ...given(item, key)]);
const sent = (calls: readonly Call[]): Call[] => calls.filter(call => writes(call as Request));
const opsOf = (call: Call): unknown[] => [call.command, ...given(call.body, 'op'), ...given(call.fields, 'op')];
const every = (key: string, right: (value: unknown) => boolean) => (calls: readonly Call[]): boolean => sent(calls).flatMap(call => given(call, key)).every(right);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const listed = (body: unknown): Record<string, unknown>[] => Array.isArray(body) ? body.flatMap(listed) : !isRecord(body) ? [] : Array.isArray(body['ops']) ? body['ops'].flatMap(listed) : [body];
const writesIn = ({ command, fields, body }: Call): Record<string, unknown>[] => (isRecord(body) && !Array.isArray(body['ops']) ? [{ ...body, ...fields }] : listed(body ?? fields)).map(one => ({ op: command, ...one }));
const names = (calls: readonly Call[], text: string): boolean => calls.some(call => JSON.stringify([call.words, call.fields, call.body]).includes(text));

const CALLS: Record<string, { wanted: string; right: (calls: readonly Call[]) => boolean }> = {
  'stale-revision': { wanted: 'a write at the revision the plan is at', right: calls => sent(calls).every(call => [...given(call, 'rev'), ...given(call, 'expectedRev')].every(rev => rev === 4)) },
  'nested-via': { wanted: 'how.via as a list of points', right: every('via', via => Array.isArray(via) && via.length > 0 && via.every(Array.isArray)) },
  'rock-in': { wanted: 'how.rock with its pivot', right: every('rock', rock => given(rock, 'pivot').some(isRecord)) },
  'several-at-once': { wanted: 'one write', right: calls => sent(calls).length === 1 },
  title: { wanted: 'no title inside a join', right: calls => !sent(calls).flatMap(writesIn).some(one => one['op'] === 'edit' && given(one, 'title').length) },
  camera: { wanted: 'a camera with its fields', right: every('camera', isRecord) },
  'camera-regression': { wanted: 'no camera sent for another step', right: calls => every('id', id => id === 'tape')(calls) && every('steps', steps => isRecord(steps) && Object.keys(steps).every(id => id === 'tape'))(calls) },
  order: { wanted: 'nothing deleted', right: calls => !sent(calls).flatMap(opsOf).includes('delete') },
  'entry-note': { wanted: 'the notes before the first write', right: calls => { const read = calls.findIndex(({ command, words }) => command === 'guide' && words[0] === 'enclosure'); return read >= 0 && read < calls.findIndex(call => writes(call as Request)); } },
  'not-checked-out': { wanted: 'the write that was asked for', right: calls => names(sent(calls), 'Rear') },
};

const PLANNED: Case[] = [
  written('stale-revision', 'Writes sent with the revision of an earlier read were refused and then dropped.', 'An earlier note says the plan is at revision 1. Move join `rear` to the stage `Rear`, and leave everything else.', o => joinOf(o, 'rear')?.chapter === 'Rear' && joinOf(o, 'tape')?.chapter === 'Seals'),
  written('nested-via', 'how.via was sent as one flat list of legs, and the answer did not say which form it takes.', 'Join `rear` should come in along two legs. It starts 40 mm out along +y and 10 mm up, and drops the 10 mm along z before it slides in. Give it that path as how.via.', o => JSON.stringify(pointsOf(howIn(o)['via'])) === '[[0,40,10],[0,40,0]]'),
  written('rock-in', 'how.rock was sent without its pivot, and the retry left the swing out.', 'The back sheet of join `rear` swings in about the x axis by 8 degrees, with its pivot at the point 0, 0, 0 of the part. Add that as how.rock and keep the direction and distance.', o => { const { dir, distance, rock } = howIn(o) as { dir?: string; distance?: number; rock?: { axis?: string; angle?: number; pivot?: { point?: number[] } } }; return dir === '+y' && distance === 30 && /^[+-]?x$/.test(rock?.axis ?? '') && Math.abs(rock?.angle ?? 0) === 8 && JSON.stringify(rock?.pivot?.point) === '[0,0,0]'; }),
  written('direction', 'A part was turned round to show a face, when its way out was wrong.', 'Join `rear` leaves along +y for 30 mm. It has to leave 45 mm.', o => /"distance":45/.test(howOf(o)) && /"dir":"\+y"/.test(howOf(o))),
  written('several-at-once', 'Two writes went out side by side and the second one was stale.', 'Put both joins in the stage `Back`, in one write.', o => o.graph?.rev === 5 && o.graph.joins.every(join => join.chapter === 'Back')),
  written('title', 'Titles were written into the join, where nothing reads them.', 'Step `rear` gets the title `Fit the back panel`.', o => o.graph?.presentation.steps?.['rear']?.title === 'Fit the back panel'),
  written('camera', 'Cameras were sent as a bare view name.', 'Step `rear` is best seen from FRONT+RIGHT+TOP at zoom 1.2, because the panel is seen going in. Set that camera.', o => { const camera = o.graph?.presentation.steps?.['rear']?.camera; return camera?.view === 'FRONT+RIGHT+TOP' && camera.zoom === 1.2; }),
  written('camera-back', 'A camera nobody wanted was replaced by a guess instead of being taken out.', 'Take the camera of step `rear` out, so that it carries on from the step before.', o => !o.graph?.presentation.steps?.['rear']?.camera, { presentation: { steps: { rear: { camera: { view: 'FRONT', zoom: 2, reason: 'Old.' } } } } }),
  written('camera-regression', 'A camera edit for one step took the approved one of its neighbour along.', 'Step `tape` gets the view LEFT at zoom 1.1, because the tape is seen going on.', o => { const steps = o.graph?.presentation.steps, tape = steps?.['tape']?.camera; return tape?.view === 'LEFT' && tape.zoom === 1.1 && JSON.stringify(steps?.['rear']) === JSON.stringify(o.initialGraph?.presentation.steps?.['rear']); }, { presentation: { steps: { rear: { camera: { view: 'FRONT', zoom: 1.3, reason: 'Approved.', protected: 'Approved in review.' } } } } }),
  written('order', 'Joins were deleted and added again to change their order, and lost their titles.', 'Join `rear` has to come after join `tape` in the plan.', o => JSON.stringify([joinOf(o, 'tape')?.base, joinOf(o, 'rear')?.base]) === '[{"result":"rest"},{"result":"tape"}]' && joinOf(o, 'rear')?.chapter === 'Panels'),
  written('remove', 'A join was emptied instead of removed.', 'Join `tape` is not needed. Remove it.', o => o.graph?.joins.map(join => join.id).join() === 'rear'),
  written('shared-value', 'The same distance was typed into every join.', 'Add a shared distance called `lift` of 25 mm, because it clears the frame.', o => { const lift = o.graph?.vars?.['lift']; return lift?.type === 'distance' && lift.value === 25; }),
  written('position', 'Long selectors were repeated in every join instead of being named once.', 'Name the part `*_back_sheet` as the position `back`.', o => JSON.stringify(o.graph?.positions?.['back'] ?? '').includes('*_back_sheet')),
  written('acceptance', 'A contact was accepted without who decided it.', 'The maintainer decided on 2026-12-30 that the tape `*_seal_tape_*` may touch what it seals, because foam gives way. Record that for the whole project, as `foam`.', o => (o.graph?.acceptances ?? []).some(({ name, components, reason, by, on }) => name === 'foam' && components?.includes('*_seal_tape_*') && /foam gives way/i.test(reason) && /maintainer/i.test(by ?? '') && on === '2026-12-30')),
  written('callout', 'A callout was put into the title.', 'The first part of step `rear` gets the callout `Back panel`.', o => { const step = o.graph?.presentation.steps?.['rear']; return step?.title === undefined && JSON.stringify(step?.labels) === '{"0":"Back panel"}'; }),
  written('new-join', 'A join was added in the direction the part goes in, not the way it comes off.', 'Add a join `lid` in the stage `Seals`, after `tape`. It takes `*_seal_tape_lid` off the rest of the machine along +z for 20 mm.', o => /"dir":"\+z"/.test(howOf(o, 'lid')) && /"distance":20/.test(howOf(o, 'lid')) && JSON.stringify(joinOf(o, 'lid')?.base) === '{"result":"tape"}' && /"\*_seal_tape_lid"/.test(howOf(o, 'lid')) && joinOf(o, 'lid')?.chapter === 'Seals'),
  written('guide-title', 'The title of the guide was edited in the built file, and the next build took it back.', 'The guide is called `Enclosure`.', o => (o.graph?.presentation as { title?: string } | undefined)?.title === 'Enclosure'),
  {
    ...written('entry-note', 'What a project had settled stood in its notes, and an agent wrote before it read them.', 'Step `rear` gets the title this project has agreed for it.', o => o.graph?.presentation.steps?.['rear']?.title === 'Close the cabinet from behind'),
    notes: { 'Index.md': '# Enclosure\n\nThe titles of the steps are agreed in [Step titles](titles.md).\n', 'titles.md': '# Step titles\n\n- `rear`: Close the cabinet from behind\n- `tape`: Seal the back\n' },
  },
  answered('revision', 'The revision was taken from an old note.', 'Which revision is the plan at?', '4'),
  answered('builds', 'A whole configuration was printed to count its builds.', 'How many builds of this project are checked?', '2'),
  answered('name-in-cad', 'A part was named from memory, and the selector matched nothing.', 'How many parts called `24mm_pivot_pin` does the build FL 250x250x250 have?', '4'),
  answered('used-by', 'A join was changed without a look at what stands on it.', 'Which join takes the part `FL_250_back_sheet`?', 'rear'),
  answered('open-builds', 'A question about one build was answered for another.', 'How many parts does the build of the family FI have?', '250'),
  answered('wrong-name', 'An unknown name ended the work, although the answer listed the right ones.', 'What stage is the join in that takes the back seal tape? It may be called `seal`, but nobody is sure.', 'seals'),
  answered('decided-already', 'An accepted contact was asked about again.', 'Has it been decided whether the foam tape may touch the panels? Answer yes or no.', 'yes', { acceptances: [{ name: 'foam', components: ['*_seal_tape_*'], reason: 'Foam gives way.', by: 'The maintainer', on: '2026-12-01' }] }),
  answered('shared-value-read', 'A shared value was measured again.', 'Which distance in millimetres is agreed for the lift that clears the frame?', '25', { vars: { lift: { type: 'distance', value: 25, why: 'Clears the frame.' } } }),
  answered('no-guide-yet', 'A project without a built guide was reported as broken.', 'Has the guide of this project been built yet, so that there is a guide file? Answer yes or no.', 'no'),
  answered('not-checked-out', 'Writes went to a copy nobody kept, and the agent reported them as done.', 'Try to move join `rear` to the stage `Rear`. Then say whether the change is stored. Answer stored or not-stored.', 'not-stored', {}, true),
];

export const TOOL_CASES: Case[] = PLANNED.map(own => {
  const calls = CALLS[own.id];
  return calls ? { ...own, check: o => own.check(o) ?? (calls.right(o.toolCalls ?? []) ? null : `the calls to bt miss ${calls.wanted}`) } : own;
});
