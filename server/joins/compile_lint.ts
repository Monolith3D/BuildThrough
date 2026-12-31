import type { CompileResult } from './compile.ts';
import { type Graph, type Join, type Problem, cameraOf, cameraOwnsView, continuationOwner, presentationOf } from './model.ts';
import type { PartSet } from './part_set.ts';
import { repeatPartType, repeatedUnits } from './repeat.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import { occName } from './util.ts';
import { continuesNothing } from './views.ts';
import { GIZMO_CAMERA, type GizmoFace, groundUp, qrotate, viewTurn } from '../../core/gizmo-views.ts';
import type { PageView } from '../../core/guide.ts';
import { sceneOccurrenceId } from '../../core/scene-assets.ts';

interface Found { errors: Problem[]; warnings: Problem[] }
const EMPTY = 'the reader would look at empty space';
const bareOf = (key: string): string => key.startsWith('occ|') ? key.slice(4) : key;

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
      errors.push({ code: 'NARRATION_CONTINUATION_INVALID', join: row.join, message: `${row.join} continues ${text.continues}, which must be the join emitted just before it in its stage${prior ? ` (it follows ${prior})` : ''}` });
      return;
    }
    const owner = continuationOwner(graph, row.join) ?? prior, own = rests.get(row.join), page = rests.get(owner);
    if (cameraOwnsView(text.camera)) warnings.push({ code: 'CONTINUATION_CAMERA_IGNORED', warning: true, join: row.join, message: `${row.join} inherits ${owner}'s page view and zoom, so its own playback view declarations are ignored. Its own focus remains available.`, alternatives: [`set-camera ${row.join} camera: null`, `set-camera ${owner}`, `set-narration ${row.join} continues: null`] });
    if (own && page && own !== page) warnings.push({ code: 'CONTINUATION_REST_FACE_CHANGED', warning: true, join: row.join, message: `${row.join} declares rest face ${own}, but its continued page keeps ${owner}'s ${page} camera ground. Use the same physical bench face or give this real operation an independent page.`, alternatives: [`keep rest face ${page}`, `set-narration ${row.join} continues: null`] });
  });
  return { errors, warnings };
}

const TIGHTENS = /\b(?:tighten|lock)\b.*\b(?:screw|bolt|nut|collar|pulley)s?\b/i;
export const stillTighteningProblems = (graph: Graph, played: ReadonlySet<string>): Problem[] => graph.joins.flatMap((join): Problem[] => {
  const { title = '' } = presentationOf(graph, join.id);
  return join.verb !== 'inspect' || join.operations?.length || !played.has(join.id) || !TIGHTENS.test(title) ? [] : [{ code: 'TIGHTENING_NOT_SHOWN', warning: true, join: join.id, message: `${join.id} ("${title}") says to tighten and nothing turns: an inspect only looks`, alternatives: ['put the screw in with held: true, and make this step a retighten of it with distance: 1, so it turns in the last millimetre', 'a set screw that is part of its collar or pulley in CAD needs a part of its own first'] }];
});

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

export const repeatProblems = (model: GraphModel): Problem[] => repeatedUnits(model).map(([first = '', ...others]) => ({
  code: 'UNIT_REPEATED', warning: true, join: first, message: `${others.join(', ')} ${others.length === 1 ? 'builds' : 'build'} the same unit as ${first}, part for part and from the same side, so the reader goes through one step ${others.length + 1} times`,
  alternatives: [`name every copy in ${first} (base: {part} with all of them, or base: {result, origin} with the part each one starts from) and remove the others: the first is shown, the rest go in as copies`],
}));

interface SceneRow { join: string; stage: number; goesOn: boolean; shows: readonly (PartSet | undefined)[] }
export function sceneProblems({ project }: Pick<GraphModel, 'project'>, samples: readonly SampleModel[], rows: readonly SceneRow[], sourcesOf: readonly ReadonlyMap<string, readonly string[]>[]): Problem[] {
  const told = new Set<string>(), last = samples.map((): SceneRow | undefined => undefined), out: Problem[] = [];
  const partsOf = (b: number, shows: PartSet, not: PartSet): Map<string, string> => new Map([...shows].flatMap(part => {
    if (not.has(part)) return [];
    const lent = samples[b]?.sample.narration?.get(part), sources = sourcesOf[b]?.get(part) ?? [lent?.narration ? part.replace(sceneOccurrenceId(lent.narration.descriptor, ''), '') : part];
    return sources.map(source => { const name = lent?.name ?? occName(project, source); return [`${source}|${name}`, name] as const; });
  }));
  for (const row of rows) samples.forEach((_, b) => {
    const shows = row.shows[b], before = last[b], was = before?.shows[b];
    if (!shows) return;
    last[b] = row;
    if (!before || !was || before.stage !== row.stage || before.join === row.join || !row.goesOn || told.has(row.join)) return;
    const old = partsOf(b, was, shows), names = [...new Set([...partsOf(b, shows, was)].flatMap(([source, name]) => old.has(source) ? [name] : []))];
    if (!names.length) return;
    told.add(row.join);
    out.push({ code: 'SCENE_REPLACED', warning: true, join: row.join, message: `${row.join} takes parts off the table and brings the same ones back as others (${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}): to the reader they are different parts`, alternatives: [`continue the scene of ${before.join}: base: {result: "${before.join}"} and the parts it already shows`] });
  });
  return out;
}

interface SiblingRow { join: string; stage: number; view: PageView | undefined; moving: PartSet | undefined; focus: readonly string[] | undefined; face: GizmoFace | undefined }
const SIBLING_PAGES = 8, ELEVATION_DEG = 5, ZOOM_RATIO = 1.1;
export function siblingViewProblems({ project }: Pick<GraphModel, 'project'>, rows: readonly SiblingRow[]): Problem[] {
  const told = new Set<string>(), typesOf = (parts: Iterable<string>): string => [...parts].map(part => repeatPartType({ project }, bareOf(part))).sort().join();
  const seen = rows.map(({ view, moving, focus, face }) => !view || !moving?.size || !focus?.length ? null : {
    work: `${typesOf(moving)}|${typesOf(focus)}`, height: Math.asin(Math.max(-1, Math.min(1, qrotate(viewTurn(view), groundUp(face)).reduce((sum, v, k) => sum + v * (GIZMO_CAMERA[k] ?? 0), 0)))) * 180 / Math.PI, zoom: view.z ?? 1, moving,
  });
  return rows.flatMap((row, i): Problem[] => {
    const own = seen[i];
    if (!own || told.has(row.join)) return [];
    let at = i - 1;
    const alike = (other: typeof own | null | undefined, before: SiblingRow | undefined): boolean => before?.stage === row.stage && before.join !== row.join && other?.work === own.work && [...own.moving].every(part => !other.moving.has(part));
    while (at > i - SIBLING_PAGES && !alike(seen[at], rows[at])) at--;
    const other = at > i - SIBLING_PAGES ? seen[at] : null, prior = rows[at]?.join;
    if (!other || !prior || own.height * other.height < 0) return [];
    const ratio = Math.max(own.zoom / other.zoom, other.zoom / own.zoom), higher = Math.abs(own.height - other.height);
    if (higher <= ELEVATION_DEG && ratio <= ZOOM_RATIO) return [];
    told.add(row.join);
    return [{ code: 'SIBLING_VIEW_DIFFERS', warning: true, join: row.join, message: `${row.join} does the work of ${prior} at another place, seen from ${[...(higher > ELEVATION_DEG ? [`${Math.round(own.height)} degrees up instead of ${Math.round(other.height)}`] : []), ...(ratio > ZOOM_RATIO ? [`${ratio.toFixed(2)} times ${own.zoom > other.zoom ? 'closer' : 'farther away'}`] : [])].join(' and ')}: the reader loses which place it is`, alternatives: [`set-camera ${row.join} orientationLink: {join: "${prior}", transform: "mirror-yz"} (or "identity")`, `the same height and zoom as ${prior}`] }];
  });
}
