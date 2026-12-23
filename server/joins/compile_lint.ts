import type { CompileResult } from './compile.ts';
import type { GuideStep } from './guide.ts';
import { type Graph, type Join, type Problem, cameraOf, cameraOwnsView, continuationOwner, presentationOf } from './model.ts';
import { type Beat, operationSignature } from './operations.ts';
import type { PartSet } from './part_set.ts';
import { familyLabel, modelsAt } from './project.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import { pushTo } from './util.ts';
import { continuesNothing } from './views.ts';

interface Found { errors: Problem[]; warnings: Problem[] }
const EMPTY = 'the reader would look at empty space';
const bareOf = (key: string): string => key.startsWith('occ|') ? key.slice(4) : key;

export function uncheckedPlayback(model: GraphModel, samples: readonly SampleModel[], rowsOf: (step: GuideStep) => (plan: readonly Beat[]) => readonly number[]): Problem[] {
  const byFamily = new Map<string, SampleModel[]>(), out: Problem[] = [];
  for (const sm of samples) pushTo(byFamily, sm.sample.family, sm);
  const groups = [...byFamily].flatMap(([family, members]) => {
    const check = model.project.checkSamples.get(family), checked = check && modelsAt(members, [check])[0];
    return checked && members.length > 1 ? [{ checked, others: members.filter(sm => sm !== checked), family: familyLabel(family) }] : [];
  });
  const beatOf = (beat: Beat): string => beat.moves.map((move, slot) => `${slot}:${move.at ?? 0}:${move.kind}:${[...new Set(move.ops.map(op => operationSignature(op, move.phase)))].sort().join(' + ')}`).join(' ; ');
  if (groups.length) for (const step of model.steps) {
    const rows = rowsOf(step), played = (sm: SampleModel): string[] => { const plan = sm.states.get(step.key)?.plan ?? [], own: string[] = []; if (plan.length) rows(plan).forEach((row, i) => { own[row] = beatOf(plan[i] as Beat); }); return own; };
    for (const { checked, others, family } of groups) {
      const reference = played(checked), text = JSON.stringify(reference);
      for (const sm of others) {
        const own = played(sm);
        if (JSON.stringify(own) === text) continue;
        const how = !reference.length ? `plays ${step.key}, which ${checked.sample.label} does not play` : !own.length ? `does not play ${step.key}, which ${checked.sample.label} plays` : `plays ${step.key} differently from ${checked.sample.label} (its moves, their motions or their behaviour)${firstDifference(reference, own)}`;
        const across = [checked, sm].some(m => (m.operations.get(step.join) ?? []).some(op => op.fromBench));
        out.push({
          code: 'UNCHECKED_PLAYBACK', join: step.join, sample: sm.sample.label, message: `${sm.sample.label} ${how}${across ? ' (it moves a body across the bench from where it was built, by a distance each size lays out differently)' : ''}. The ${family} family is checked at ${checked.sample.label}, and every configuration of it plays the motion checked there`,
          alternatives: across ? [`build what ${step.join} moves across the bench in an earlier chapter: each chapter is its own scene, so it is taken up where it is joined, not carried there`] : ['select parts by a name pattern every size shares, with * where the name carries the size', 'an occurrence list (occ) that names other parts at other sizes cannot make one guide'],
        });
      }
    }
  }
  return out;
}

export function firstDifference(reference: readonly (string | undefined)[], timeline: readonly (string | undefined)[]): string {
  const at = Array.from({ length: Math.max(reference.length, timeline.length) }, (_, i) => i).find(i => reference[i] !== timeline[i]);
  if (at === undefined) return '';
  const cut = (text: string | undefined): string => text === undefined ? 'nothing' : text.length > 240 ? `${text.slice(0, 240)}...` : text;
  return `: beat ${at + 1} plays "${cut(timeline[at])}" here against "${cut(reference[at])}"`;
}

interface FocusRow { join: string; focus: readonly string[] | undefined; cover: readonly string[] | undefined; inherits: boolean; stage: number; shows: readonly (PartSet | undefined)[] }
export function focusProblems(samples: readonly SampleModel[], rows: readonly FocusRow[]): Found {
  const errors: Problem[] = [], warnings: Problem[] = [], told = new Set<string>();
  const missing = (focus: readonly string[], shows: FocusRow['shows']): string[] => focus.length ? shows.flatMap((own, b) => own && !focus.some(key => own.has(bareOf(key))) ? [(samples[b] as SampleModel).sample.label] : []) : [];
  let carried: readonly string[] = [];
  rows.forEach((row, i) => {
    if (rows[i - 1]?.stage !== row.stage) carried = [];
    for (const [focus, field] of [[row.focus, 'focus'], [row.cover, 'cover.focus']] as const) for (const sample of missing(focus ?? [], row.shows)) {
      const name = `${row.join}|${sample}|${field}`;
      if (told.has(name)) continue;
      told.add(name);
      errors.push({ code: 'FOCUS_HIDDEN', join: row.join, sample, message: `camera.${field} of ${row.join} resolves no visible subject in ${sample}: ${EMPTY}`, alternatives: ['focus parts or results covering every configuration that plays the step', 'remove camera.focus to carry on the aim of the step before it'] });
    }
    carried = row.focus ?? carried;
    const lost = row.inherits && !told.has(row.join) ? missing(carried, row.shows) : [];
    if (lost.length) {
      told.add(row.join);
      warnings.push({ code: 'FOCUS_HIDDEN', warning: true, join: row.join, message: `${row.join} carries on the aim of the step before it, parts it does not show in ${lost.length === 1 ? lost[0] : `${lost.length} configurations, ${lost[0]} among them`}: ${EMPTY}`, alternatives: ['name its aim: camera.focus, [] for all it shows'] });
    }
  });
  return { errors, warnings };
}

interface ContinuedRow { join: string; stage: number; follows: boolean }
export function continuationProblems(graph: Graph, rows: readonly ContinuedRow[], rests: ReadonlyMap<string, string>): Found {
  const errors: Problem[] = [], warnings: Problem[] = [], told = new Set<string>();
  rows.forEach((row, i) => {
    const text = presentationOf(graph, row.join), before = rows[i - 1], prior = before?.join;
    if (!text.continues || told.has(row.join) || continuesNothing(graph, row.join, text.continues)) return;
    told.add(row.join);
    if (!row.follows || prior !== text.continues || before?.stage !== row.stage) {
      errors.push({ code: 'NARRATION_CONTINUATION_INVALID', join: row.join, message: `${row.join} continues ${text.continues}, which must be the join emitted just before it in its chapter${prior ? ` (it follows ${prior})` : ''}` });
      return;
    }
    const owner = continuationOwner(graph, row.join) ?? prior, own = rests.get(row.join), page = rests.get(owner);
    if (cameraOwnsView(text.camera)) warnings.push({ code: 'CONTINUATION_CAMERA_IGNORED', warning: true, join: row.join, message: `${row.join} inherits ${owner}'s page view and zoom, so its own playback view declarations are ignored. Its own focus remains available.`, alternatives: [`set-camera ${row.join} camera: null`, `set-camera ${owner}`, `set-narration ${row.join} continues: null`] });
    if (own && page && own !== page) warnings.push({ code: 'CONTINUATION_REST_FACE_CHANGED', warning: true, join: row.join, message: `${row.join} declares rest face ${own}, but its continued page keeps ${owner}'s ${page} camera ground. Use the same physical bench face or give this real operation an independent page.`, alternatives: [`keep rest face ${page}`, `set-narration ${row.join} continues: null`] });
  });
  return { errors, warnings };
}

export function foldedHeadProblems(graph: Graph, join: Join, cls: number, folded: readonly number[]): Problem[] {
  const { heads } = presentationOf(graph, join.id), cameras = cameraOf(graph, join)?.heads;
  return folded.flatMap(head => [
    ...(heads?.[head - 1] ? [{ code: 'HEAD_FOLDED', warning: true, join: join.id, message: `heads[${head - 1}] of ${join.id} ("${heads[head - 1] ?? ''}") titled a copy that now goes in staggered in the step before it, so it titles nothing: remove it. Once its heads title only its displayed steps, heads and camera.heads number those steps`, alternatives: [`set-text ${join.id} heads`] } as Problem] : []),
    ...[String(head), `class${cls + 1}:${head}`].filter(address => cameras?.[address]).map((address): Problem => ({ code: 'HEAD_FOLDED', warning: true, join: join.id, message: `camera.heads.${address} of ${join.id} framed a copy that now goes in staggered in the step before it, so it frames nothing: remove it`, alternatives: [`remove camera.heads.${address}`] })),
  ]);
}

export function unknownHeadProblems(graph: Graph, report: CompileResult['steps'], addresses: ReadonlyMap<string, ReadonlySet<string>>, folded: ReadonlySet<string>): Problem[] {
  const played = new Set(report.map(step => step.join));
  return graph.joins.flatMap(join => !played.has(join.id) ? [] : Object.keys(cameraOf(graph, join)?.heads ?? {}).flatMap((name): Problem[] => {
    if (folded.has(`${join.id}|${name}`)) return [];
    const all = [...addresses.get(join.id) ?? []].sort(), shown = all.filter(address => address !== 'class1:0'), most = Math.max(0, ...all.map(address => Number(address.split(':')[1])));
    if (!/^[0-9]+$/.test(name)) return shown.includes(name) ? [] : [{ code: 'CAMERA_HEAD_UNKNOWN', join: join.id, message: `camera.heads.${name} of ${join.id} names a head it does not display: it displays ${shown.length ? shown.join(', ') : 'no head of a further identity class'}`, alternatives: [...shown.map(address => `camera.heads.${address}`), `remove camera.heads.${name}`] }];
    return Number(name) <= most ? [] : [{ code: 'CAMERA_HEAD_UNKNOWN', join: join.id, message: `camera.heads.${name} of ${join.id} names a head it does not display: it shows ${most} later head${most === 1 ? '' : 's'} after its first step`, alternatives: ['name a head by its number in heads, from 1', `remove camera.heads.${name}`] }];
  }));
}
