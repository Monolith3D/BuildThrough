import { cameraOf, coverChoices, flatApproval, heldInHand, movesInUnit, resolvedCamera, type ChapterCamera, type Graph, type Join, type Problem, type ResolvedCamera } from './model.ts';
import { authoredCoverView, authoredGizmoView, coverViewName, gizmoView, gizmoViewName, groundViews, isGizmoView, mirroredFace, mirroredView, nearestCoverViews, nearestGizmoViews, qangle, storedRotation, viewLevel, viewTurn, type CameraDirection, type GizmoFace, type Quat } from '../../core/gizmo-views.ts';
import type { PageView } from '../../core/guide.ts';
import { benchUp, fromBelowBench } from '../frames/propose_cameras.ts';
import { viewBasis } from './framing.ts';
import { commonLongSide, copyGridFor, type CopyLayout } from './guide.ts';
import { into } from './util.ts';
import { dot } from './vec.ts';

type Json = Record<string, unknown>;
type ViewHolder = { view?: unknown };
type CameraLike = { view?: unknown; cover?: ViewHolder; heads?: Record<string, ViewHolder> };

export const DEFAULT_HOME_VIEW = 'HOME';
export const GIZMO_VIEW_SYNTAX = 'name a cube cell (HOME, FRONT, FRONT+TOP, FRONT+RIGHT+TOP ...), optionally prefixed by GROUND(face): for work-up square-up, rolled (@R90, @R180, @R270) and followed by quarter turns (tip-up, tip-down, spin-left, spin-right, roll-cw, roll-ccw)';
const cameraReasonMissing = (who: string, cmd: string, join?: string): Problem => ({
  code: 'CAMERA_REASON_MISSING', ...(join ? { join } : {}),
  message: `${who} sets a camera without a reason: an authored camera says why (camera.reason), or is removed so it carries on the camera before it`,
  alternatives: [`${cmd} with reason: why this view`, `${cmd} without view and zoom`],
});

const isVar = (v: unknown): boolean => !!v && typeof v === 'object' && Object.hasOwn(v, 'var');
const nearText = (near: readonly { name: string; deg: number }[]): string => near.map(v => `${v.name} (${v.deg} degrees away)`).join(', ');
const nearNames = (near: readonly { name: string }[]): string[] => near.map(v => v.name);
const cameraSlots = (c: CameraLike | undefined, where: string): [string, ViewHolder, boolean][] => !c ? [] : [
  [`${where}.view`, c, false],
  ...(c.cover ? [[`${where}.cover.view`, c.cover, true] as [string, ViewHolder, boolean]] : []),
  ...Object.entries(c.heads ?? {}).map(([n, head]): [string, ViewHolder, boolean] => [`${where}.heads.${n}.view`, head, false]),
];

export function viewAlternatives(face: GizmoFace = 'BOTTOM'): string[] {
  const names = groundViews(face);
  const plain = names.filter(n => !n.includes(' '));
  const more = names.length - plain.length;
  return more ? [...plain, `and ${more} more with quarter turns (tip, spin, roll) that keep the work standing`] : plain;
}

const LEVEL_SIN = 0.02;
export function besideView(view: PageView, laid: readonly { layout: CopyLayout; copies: number }[], face: GizmoFace = 'BOTTOM'): PageView {
  const long = commonLongSide(laid.map(({ layout }) => layout)), from = viewTurn(view);
  if (!long) return view;
  const shows = (q: readonly number[]): boolean => { const { right, up } = viewBasis(q); return Math.abs(dot(long, right)) > 1 - LEVEL_SIN && Math.abs(dot(long, up)) < LEVEL_SIN && laid.every(({ layout, copies }) => copyGridFor(layout, copies, q)?.beside); };
  const near = shows(from) ? from : groundViews(face).map(name => gizmoView(name) ?? from).filter(q => coverViewName({ r: q }) && !fromBelowBench(q, benchUp(face))).sort((a, b) => qangle(from, a) - qangle(from, b)).find(shows);
  return near && near !== from ? { ...view, r: near } : view;
}

export function normalizeCameraView(raw: Json, join: string | undefined, problems: Problem[]): { view?: CameraDirection } {
  const v = raw['view'];
  if (v === undefined) return {};
  const stored = storedRotation(v);
  if (stored) return { view: { r: stored } };
  if (typeof v === 'string' && gizmoView(v)) return { view: v.trim().split(/\s+/).join(' ') };
  problems.push({ code: 'VIEW_NOT_GIZMO', ...(join ? { join } : {}), message: `camera.view ${JSON.stringify(v)} is not a gizmo view: ${GIZMO_VIEW_SYNTAX}`, alternatives: viewAlternatives() });
  return {};
}

export function notGizmoProblem(where: string, view: unknown, join?: string, write = false): Problem {
  const q = storedRotation(view);
  const near = q ? nearestGizmoViews(q) : [];
  const what = `${where}${join ? ` of ${join}` : ''}`;
  const message = q
    ? `${what} is a free turn ${JSON.stringify(q)}, not a view the gizmo makes${write ? ': a write stores only gizmo views' : ': it plays as written until a gizmo view replaces it'}. Nearest: ${nearText(near)}`
    : `${what} ${JSON.stringify(view)} is not a gizmo view: ${GIZMO_VIEW_SYNTAX}`;
  return { code: 'VIEW_NOT_GIZMO', ...(join ? { join } : {}), message, alternatives: q ? nearNames(near) : viewAlternatives() };
}

export function notCoverProblem(where: string, view: unknown, join?: string, write = false): Problem {
  const near = nearestCoverViews(view as CameraDirection);
  if (typeof view !== 'string' ? !storedRotation(view) || !isGizmoView(view as CameraDirection) : !gizmoView(view)) {
    const p = notGizmoProblem(where, view, join, write);
    return near.length ? { ...p, message: `${p.message}. A stage cover takes one of these cover views: ${nearText(near)}`, alternatives: nearNames(near) } : p;
  }
  const shown = typeof view === 'string' ? view : gizmoViewName(storedRotation(view) as Quat) ?? JSON.stringify(view);
  return {
    code: 'COVER_NOT_SQUARE', ...(join ? { join } : {}),
    message: `${where}${join ? ` of ${join}` : ''} ${JSON.stringify(shown)} is no stage cover view: a cover is a face or a face with the work's top edge on its ground, rolled 0 or 180 degrees with no quarter turn, so the unit's horizontal edges stay horizontal in the rectangular tile${write ? '' : '. It plays as written until a cover view replaces it'}. Nearest: ${nearText(near)}`,
    alternatives: nearNames(near)
  };
}

export function writtenCamera<T extends CameraLike>(camera: T, join: string | undefined, problems: Problem[], where = 'camera'): T {
  const out = structuredClone(camera);
  for (const [at, leaf, cover] of cameraSlots(out, where)) {
    if (leaf.view === undefined || isVar(leaf.view)) continue;
    const got = (cover ? authoredCoverView : authoredGizmoView)(leaf.view);
    if ('view' in got) leaf.view = got.view;
    else problems.push((cover ? notCoverProblem : notGizmoProblem)(at, leaf.view, join, true));
  }
  return out;
}

export function storedRuleBreakingViews(graph: Pick<Graph, 'presentation'>): Map<string, string> {
  const out = new Map<string, string>();
  const scan = (kind: string, entries: Record<string, { camera?: CameraLike }> | undefined): void => {
    for (const [id, entry] of Object.entries(entries ?? {})) for (const [at, { view }, cover] of cameraSlots(entry.camera, `presentation.${kind}.${id}.camera`)) {
      if (view === undefined || isVar(view)) continue;
      const bad = cover ? !coverViewName(view as CameraDirection) : typeof view === 'object' && !!view && !isGizmoView(view as CameraDirection);
      if (bad) out.set(at, JSON.stringify(view));
    }
  };
  scan('steps', graph.presentation?.steps);
  scan('chapters', graph.presentation?.chapters);
  return out;
}

export interface ViewRow {
  id: string;
  stage: string;
  label: string;
  join: Pick<Join, 'id' | 'chapter' | 'rests'>;
  follower: boolean;
  copies?: boolean;
  camera?: ResolvedCamera | undefined;
  face?: GizmoFace | undefined
}
export interface CameraSource { from: 'written' | 'linked' | 'carried' | 'home' | 'copies' | 'everything'; step: string | null }
export interface CameraSources { direction: CameraSource; zoom: CameraSource; aim: CameraSource }
export interface RowLook { view?: PageView; own?: true; tile?: true | 'else'; cover?: PageView; from: Pick<CameraSources, 'direction' | 'zoom'> }

export interface ViewPreferences {
  chapters?: Record<string, ChapterCamera> | undefined;
  admission?: { key: string; samples: string[] }[];
  settle?: (looks: readonly RowLook[]) => void
}

const groundPhrase = (join: Pick<Join, 'rests'>, face: GizmoFace): string =>
  heldInHand(join.rests) ? `its unit held in the hand, seen on ${face}` : face === 'BOTTOM' ? 'work standing on the floor' : `its unit resting on ${face}`;

const unlevelProblem = (who: string, join: Pick<Join, 'id' | 'rests'>, q: number[], face: GizmoFace): Problem | null => {
  const level = viewLevel(q, face);
  return level.level ? null : { code: 'VIEW_NOT_LEVEL', join: join.id, message: `${who} leans ${level.tiltDeg.toFixed(1)} degrees from upright for ${groundPhrase(join, face)}: it plays as written, and these views keep its work standing`, alternatives: viewAlternatives(face) };
};

export function presentationProblems(graph: Graph, faces: ReadonlyMap<string, GizmoFace> = new Map()): Problem[] {
  const problems: Problem[] = [], byId = new Map(graph.joins.map(j => [j.id, j]));
  const steps = Object.entries(graph.presentation?.steps ?? {});
  const chapters = Object.entries(graph.presentation?.chapters ?? {});
  for (const [id, step] of steps) {
    const join = byId.get(id);
    if (!join) {
      problems.push({ code: 'PRESENTATION_UNKNOWN_JOIN', join: id, message: `presentation.steps names ${id}, which is not a join` });
      continue;
    }
    const inputs = join.verb === 'unscrew' || join.verb === 'retighten' ? join.parts?.length ?? 0 : join.inputs?.length ?? 0;
    const named = join.verb === 'push' || join.verb === 'actuate' ? join.parts?.length ?? 0 : inputs;
    if (step.teaching?.batches.some(b => b.some(n => n >= inputs))) problems.push({ code: 'BAD_SHAPE', join: id, message: `the teaching batches of ${id} name inputs it does not have (it has ${inputs})` });
    for (const key of Object.keys(step.labels ?? {})) {
      if (key === 'motion') {
        if (!movesInUnit(join.verb)) problems.push({ code: 'BAD_SHAPE', join: id, message: 'A motion label names work on already fitted members' });
        continue;
      }
      const [scope, value] = key.includes(':') ? key.split(':') : ['input', key];
      const count = scope === 'batch' ? step.teaching?.batches.length ?? 0 : scope === 'concurrent' ? step.teaching?.concurrent?.length ?? 0 : named;
      if (Number(value) >= count) problems.push({ code: 'BAD_SHAPE', join: id, message: `the label ${key} of ${id} names a missing ${scope} (it has ${count})` });
    }
    const stackIn = (n: number): boolean => join.inputs?.[n]?.how.kind === 'stack';
    if (step.teaching?.magazine !== false && step.teaching?.batches.some((b, k) => step.teaching?.concurrent?.some(g => g.includes(k)) && b.some(stackIn) && !b.every(stackIn))) problems.push({ code: 'BATCH_MIXES_MAGAZINE', join: id, message: `a teaching batch of ${id} played at once with another puts a stack magazine with other inputs: the Builder would play them at once while they are checked one after another`, alternatives: ['teach the stack in a batch of its own', 'teaching.magazine: false, so the batch plays its pieces as ordered slots', 'play the batch on its own, not concurrent'] });
    const camera = resolvedCamera(step.camera);
    if ((camera?.view !== undefined || camera?.zoom !== undefined || typeof camera?.cover?.view === 'object') && !camera?.reason && !camera?.protected) problems.push(cameraReasonMissing(id, `set-camera ${id}`, id));
    if (camera?.projection === 'orthographic' && !flatApproval(step.camera)) problems.push({ code: 'ORTHOGRAPHIC_NOT_APPROVED', warning: true, join: id, message: `${id} asks for an orthographic view that nobody approved: it plays in perspective`, alternatives: [`set-camera ${id} without projection`, 'camera.approved {said, on}: the words that approved the flat view of this step, and the day'] });
    for (const [where, leaf, cover] of cameraSlots(camera, 'camera')) {
      const view = leaf.view as CameraDirection | undefined;
      if (!view) continue;
      const q = gizmoView(view);
      if (!q || !isGizmoView(view)) {
        problems.push(notGizmoProblem(where, view, id));
        if (!q) continue;
      }
      else if (cover && !coverViewName(view)) problems.push(notCoverProblem(where, view, id));
      const tilt = unlevelProblem(`${where} ${JSON.stringify(view)} of ${id}`, join, q, faces.get(id) ?? 'BOTTOM');
      if (tilt) problems.push({ ...tilt, warning: true });
    }
  }
  for (const [chapter, { camera: c }] of chapters) {
    if (c?.projection === 'orthographic') problems.push({ code: 'ORTHOGRAPHIC_NOT_APPROVED', warning: true, message: `stage ${chapter} asks for orthographic views: they are approved one step at a time, so its steps play in perspective`, alternatives: [`set-presentation chapters.${chapter}.camera without projection`] });
    if (c?.view !== undefined && !isVar(c.view) && !isGizmoView(c.view as CameraDirection)) problems.push(notGizmoProblem(`stage ${chapter} camera.view`, c.view));
    if (c && (c.view !== undefined || c.zoom !== undefined) && !c.reason && !c.protected) problems.push(cameraReasonMissing(`stage ${chapter}`, `set-presentation chapters.${chapter}.camera`));
  }
  for (const join of graph.joins) if (linkProblem(graph, join)) problems.push({ code: 'CAMERA_LINK_INVALID', join: join.id, warning: true, message: 'a linked camera needs another join with an explicit view and owns no literal view or zoom: the step takes its camera without the link' });
  for (const [chapter, pref] of chapters) for (const choice of coverChoices(pref.cover)) if (!graph.joins.some(j => j.id === choice.join && j.chapter === chapter)) problems.push({ code: 'COVER_NOT_ADMITTED', message: `stage ${chapter} cover ${choice.join} is missing from that stage` });
  const chapterCovers = new Set(chapters.flatMap(([, pref]) => coverChoices(pref.cover).map(c => c.join)));
  for (const [id, step] of steps) {
    if (!step.continues) continue;
    if (continuesNothing(graph, id, step.continues)) problems.push({ code: 'NARRATION_CONTINUATION_INVALID', join: id, message: `${id} continues ${step.continues}, which is not another join with steps of its own` });
    if (chapterCovers.has(id) || step.camera?.cover) problems.push({ code: 'NARRATION_CONTINUATION_INVALID', join: id, message: `${id} continues the step before it and is also a cover (its stage's, or by camera.cover): a continued step has its cover on its head` });
  }
  return problems;
}

export function continuesNothing(graph: Graph, id: string, page: string): boolean {
  const target = graph.joins.find(j => j.id === page);
  return !target || page === id || target.verb === 'given' || target.verb === 'reference';
}

export function linkProblem(graph: Graph, join: Join): boolean {
  const camera = resolvedCamera(cameraOf(graph, join));
  const link = camera?.orientationLink;
  if (!link) return false;
  const source = graph.joins.find(j => j.id === link.join);
  const sourceCamera = source && resolvedCamera(cameraOf(graph, source));
  return !source || source === join || !sourceCamera?.view || !!sourceCamera.orientationLink || camera.view !== undefined || camera.zoom !== undefined;
}

const camera0 = (row: ViewRow): ResolvedCamera | undefined => row.follower ? undefined : row.camera;
const viewOf = (r: readonly number[], z: number): PageView => ({ r: [...r] as Quat, ...(z > 0 && z !== 1 ? { z } : {}) });

export function rowLooks(rows: readonly ViewRow[], home: string = DEFAULT_HOME_VIEW, preferences: ViewPreferences = {}): { looks: RowLook[]; problems: Problem[] } {
  const problems: Problem[] = [], looks: RowLook[] = rows.map(({ id }) => ({ from: { direction: { from: 'home', step: id }, zoom: { from: 'home', step: id } } })), homeQ = gizmoView(home) ?? gizmoView(DEFAULT_HOME_VIEW) ?? [0, 0, 0, 1];
  const at = new Map(rows.map((row, i) => [row, i])), links = new Map<ViewRow, Linked | { why: string } | null>(), zooms = new Map<ViewRow, number>();
  interface Linked { source: ViewRow; counterpart: boolean; turned: Quat; named: string | null; name: CameraDirection }
  const linkOf = (row: ViewRow): Linked | { why: string } | null => into(links, row, () => {
    const link = row.camera?.orientationLink;
    if (!link) return null;
    const heads = (id: string, stage: string): ViewRow[] => rows.filter(own => !own.follower && own.join.id === id && own.stage === stage), first = rows.find(own => !own.follower && own.join.id === link.join);
    const sources = first ? heads(link.join, first.stage) : [], counterpart = sources[heads(row.join.id, row.stage).indexOf(row)], source = counterpart ?? sources[0], sourceCamera = source?.camera, view = sourceCamera?.view;
    if (!source || source === row || !sourceCamera || !view || sourceCamera.orientationLink) return { why: 'a camera link needs another join with an explicit view, no chains or cycles' };
    const q = gizmoView(view), turned = !q ? null : link.transform === 'identity' ? [...q] as Quat : mirroredView(q), named = turned ? gizmoViewName({ r: turned }) : null, name: CameraDirection | null = named ?? (turned && typeof view === 'object' ? { r: turned } : null);
    return turned && name ? { source, counterpart: !!counterpart && (link.transform === 'identity' ? source.face : mirroredFace(source.face)) === row.face, turned, named, name } : { why: 'a linked view must be a gizmo view: the source view mirrored is not one the gizmo makes' };
  });
  const zoomOf = (row: ViewRow, trail = new Set<ViewRow>()): number => {
    const known = zooms.get(row);
    if (known !== undefined) return known;
    if (trail.has(row)) return 1;
    trail.add(row);
    let zoom = row.camera?.zoom;
    if (zoom === undefined) {
      const link = linkOf(row), source = link && 'source' in link ? link.source : undefined;
      let before: ViewRow | undefined;
      for (let i = (at.get(row) ?? 0) - 1; !source && !before && i >= 0 && rows[i]?.stage === row.stage; i--) if (!rows[i]?.follower) before = rows[i];
      zoom = source ? zoomOf(source, trail) : before ? zoomOf(before, trail) : 1;
    }
    zooms.set(row, zoom);
    return zoom;
  };
  let stage: string | null = null, current: readonly number[] | null = null;
  rows.forEach((row, i) => {
    const look = looks[i] as RowLook, before = rows[i - 1]?.stage === row.stage ? looks[i - 1]?.view : undefined;
    const write = (r: readonly number[], z: number): void => { look.view = viewOf(r, z); look.own = true; }, last = rows[i - 1]?.stage === row.stage ? looks[i - 1]?.from : undefined, carried = (source: CameraSource | undefined): CameraSource => source ? { from: 'carried', step: source.from === 'linked' ? rows[i - 1]?.id ?? null : source.step } : { from: 'home', step: row.id }, own: CameraSource = { from: 'written', step: row.id };
    look.from = { direction: carried(last?.direction), zoom: camera0(row)?.zoom === undefined ? carried(last?.zoom) : own };
    if (row.follower) { if (before) look.view = before; return; }
    if (row.stage !== stage) { stage = row.stage; current = null; }
    let camera = row.camera, linked: Linked | null = null;
    if (camera?.orientationLink) {
      const found = linkOf(row);
      if (!found || 'why' in found) {
        problems.push({ code: 'CAMERA_LINK_INVALID', join: row.join.id, warning: true, message: `${found?.why ?? 'a camera link needs another join with an explicit view, no chains or cycles'}: the step keeps the view before it` });
        const { orientationLink: _link, ...rest } = camera;
        camera = rest;
      } else {
        linked = found;
        if (!found.named) problems.push({ ...notGizmoProblem('camera.orientationLink', found.name, row.join.id), message: `${row.join.id} follows the view of ${camera.orientationLink.join}, a free turn the gizmo does not make: it plays as written until ${camera.orientationLink.join} takes a gizmo view` });
        camera = { ...camera, view: found.name, zoom: camera.zoom ?? zoomOf(found.source) };
      }
    }
    if (camera?.view) {
      const q = gizmoView(camera.view);
      if (!q) {
        if (before) look.view = before;
        return;
      }
      const source: CameraSource = linked ? { from: 'linked', step: linked.source.id } : own;
      look.from = { direction: source, zoom: row.camera?.zoom !== undefined ? own : linked ? source : look.from.zoom };
      write(linked?.counterpart && row.camera?.zoom === undefined ? linked.turned : q, camera.zoom ?? zoomOf(row));
      if (linked?.counterpart && row.camera?.zoom === undefined) delete look.own;
      current = linked?.turned ?? q;
      return;
    }
    if (!current) { write(homeQ, zoomOf(row)); current = homeQ; }
    else if (camera?.zoom !== undefined) write(current, camera.zoom);
    else if (before) look.view = before;
  });
  preferences.settle?.(looks);
  rows.forEach(({ join, face }, i) => {
    const { view, from } = looks[i] as RowLook;
    if (!view || (from.direction.from === 'carried' && rows[i - 1]?.face === face)) return;
    const tilt = unlevelProblem(`${join.id}'s view`, join, view.r, face ?? 'BOTTOM');
    if (tilt) problems.push(tilt);
    if (face !== undefined && fromBelowBench(view.r, benchUp(face))) problems.push({ code: 'VIEW_BELOW_BENCH', join: join.id, message: `${join.id}'s view looks at ${groundPhrase(join, face)} from below the bench`, alternatives: viewAlternatives(face) });
  });
  const admission = new Map((preferences.admission ?? []).map(own => [own.key, own.samples]));
  for (const st of new Set(rows.map(row => row.stage))) {
    const own = rows.filter(row => row.stage === st && (!row.follower || row.copies)), pref = preferences.chapters?.[String(own[0]?.join.chapter ?? own[0]?.label ?? '')], candidates = coverChoices(pref?.cover);
    const selected = own.filter(row => candidates.length ? candidates.some(c => c.join === row.join.id && (c.scene === 'copies') === !!row.copies) : !!row.camera?.cover && !row.copies);
    if (!selected.length && !pref?.cover) continue;
    if (!selected.length || (!candidates.length && selected.some(row => row.join.id !== selected[0]?.join.id))) {
      problems.push({ code: 'COVER_NOT_ADMITTED', message: `stage ${st} needs an admitted finish scene for a cover candidate` });
      continue;
    }
    const covered = new Set<string>(), later = new Map<string, Set<string>>();
    for (const chosen of selected.reverse()) {
      const samples = admission.get(chosen.id);
      if (preferences.admission && !samples?.length) continue;
      if (!samples && later.has(chosen.join.id)) continue;
      const seen = into(later, chosen.join.id, () => new Set<string>()), fresh = samples?.filter(sample => !seen.has(sample));
      for (const sample of samples ?? []) seen.add(sample);
      if (fresh && !fresh.length) continue;
      const look = looks[at.get(chosen) ?? -1] as RowLook, camera = chosen.camera?.cover ?? (chosen.copies ? rows.find(row => row.join.id === chosen.join.id && row.camera?.cover)?.camera?.cover : undefined);
      look.tile = fresh?.length === samples?.length ? true : 'else';
      if (camera?.view) look.cover = viewOf(gizmoView(camera.view) ?? homeQ, camera.zoom ?? 1);
      else if (camera?.zoom !== undefined && look.view) look.cover = viewOf(look.view.r, camera.zoom);
      for (const sample of samples ?? []) covered.add(sample);
    }
    for (const sample of new Set(own.flatMap(row => admission.get(row.id) ?? []))) if (!covered.has(sample)) problems.push({ code: 'COVER_NOT_ADMITTED', sample, message: `stage ${st} has no admitted cover candidate in ${sample}` });
  }
  return { looks, problems };
}

export function coverTileProblems(tiles: readonly { id: string; join: string; stage: string; view: PageView | undefined }[], authored: ReadonlySet<string>): Problem[] {
  return tiles.flatMap(({ id, join, stage, view = { r: [0, 0, 0, 1] } }) => {
    if (authored.has(join) || coverViewName(view)) return [];
    const near = nearestCoverViews(view), named = gizmoViewName(view);
    return [{
      code: 'COVER_NOT_SQUARE', join,
      message: `the stage tile of "${stage}" (${id}) shows ${named ? JSON.stringify(named) : 'a free turn'}, the view its step plays, which is no stage cover view: give ${join} a camera.cover.view that is a face or a face with the work's top edge on its ground, rolled 0 or 180 degrees. Nearest: ${nearText(near)}`,
      alternatives: nearNames(near)
    }];
  });
}
