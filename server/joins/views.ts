import { cameraOf, coverChoices, heldInHand, movesInUnit, resolvedCamera, type ChapterCamera, type Graph, type Join, type Problem, type ResolvedCamera } from './model.ts';
import { authoredCoverView, authoredGizmoView, coverViewName, gizmoView, gizmoViewName, groundViews, isGizmoView, nearestCoverViews, nearestGizmoViews, storedRotation, viewLevel, type CameraDirection, type GizmoFace, type Quat } from '../../core/gizmo-views.ts';
import type { CameraView } from '../../core/view-link.js';
import { into } from './util.ts';
import '../builder_contexts.ts';
const { mirrorViewAcrossYZ, orientationLinkStatus, resolveCoverView, resolveStepViewDetails } = await import('../../core/view-link.js');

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

export interface ViewEntry {
  step: Json;
  join: Pick<Join, 'id' | 'chapter' | 'rests'>;
  follower: boolean;
  copies?: boolean;
  camera?: ResolvedCamera | undefined;
  face?: GizmoFace | undefined
}

export interface ViewPreferences {
  chapters?: Record<string, ChapterCamera> | undefined;
  admission?: { key: string; samples: string[] }[]
}

const groundPhrase = (join: Pick<Join, 'rests'>, face: GizmoFace): string =>
  heldInHand(join.rests) ? `its unit held in the hand, seen on ${face}` : face === 'BOTTOM' ? 'work standing on the floor' : `its unit resting on ${face}`;

const unlevelProblem = (who: string, join: Pick<Join, 'id' | 'rests'>, q: number[], face: GizmoFace): Problem | null => {
  const level = viewLevel(q, face);
  return level.level ? null : { code: 'VIEW_NOT_LEVEL', join: join.id, warning: true, message: `${who} leans ${level.tiltDeg.toFixed(1)} degrees from upright for ${groundPhrase(join, face)}: it plays as written, and these views keep its work standing`, alternatives: viewAlternatives(face) };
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
    for (const [where, leaf, cover] of cameraSlots(camera, 'camera')) {
      const view = leaf.view as CameraDirection | undefined;
      if (!view) continue;
      const q = gizmoView(view);
      if (!q || !isGizmoView(view)) {
        problems.push(q ? notGizmoProblem(where, view, id) : { code: 'VIEW_NOT_GIZMO', join: id, message: `${where} of ${id} is not a view the gizmo makes`, alternatives: viewAlternatives(faces.get(id)) });
        if (!q) continue;
      }
      else if (cover && !coverViewName(view)) problems.push(notCoverProblem(where, view, id));
      const tilt = unlevelProblem(`${where} ${JSON.stringify(view)} of ${id}`, join, q, faces.get(id) ?? 'BOTTOM');
      if (tilt) problems.push(tilt);
    }
  }
  for (const [chapter, { camera: c }] of chapters) {
    if (c?.view !== undefined && typeof c.view === 'object' && !isVar(c.view) && !isGizmoView(c.view as CameraDirection)) problems.push(notGizmoProblem(`chapter ${chapter} camera.view`, c.view));
    if (c && (c.view !== undefined || c.zoom !== undefined) && !c.reason && !c.protected) problems.push(cameraReasonMissing(`chapter ${chapter}`, `set-presentation chapters.${chapter}.camera`));
  }
  for (const join of graph.joins) if (linkProblem(graph, join)) problems.push({ code: 'CAMERA_LINK_INVALID', join: join.id, warning: true, message: 'a linked camera needs another join with an explicit view and owns no literal view or zoom: the step takes its camera without the link' });
  for (const [chapter, pref] of chapters) for (const choice of coverChoices(pref.cover)) if (!graph.joins.some(j => j.id === choice.join && j.chapter === chapter)) problems.push({ code: 'COVER_NOT_ADMITTED', message: `chapter ${chapter} cover ${choice.join} is missing from that chapter` });
  const chapterCovers = new Set(chapters.flatMap(([, pref]) => coverChoices(pref.cover).map(c => c.join)));
  for (const [id, step] of steps) {
    if (!step.continues) continue;
    const target = byId.get(step.continues);
    if (!target || step.continues === id || target.verb === 'given' || target.verb === 'reference') problems.push({ code: 'NARRATION_CONTINUATION_INVALID', join: id, message: `${id} continues ${step.continues}, which is not another join with steps of its own` });
    if (chapterCovers.has(id) || step.camera?.cover) problems.push({ code: 'NARRATION_CONTINUATION_INVALID', join: id, message: `${id} continues the step before it and is also a cover (its chapter's, or by camera.cover): a continued step has its cover on its head` });
  }
  return problems;
}

export function linkProblem(graph: Graph, join: Join): boolean {
  const camera = resolvedCamera(cameraOf(graph, join));
  const link = camera?.orientationLink;
  if (!link) return false;
  const source = graph.joins.find(j => j.id === link.join);
  const sourceCamera = source && resolvedCamera(cameraOf(graph, source));
  return !source || source === join || !sourceCamera?.view || !!sourceCamera.orientationLink || camera.view !== undefined || camera.zoom !== undefined;
}

const viewEntryObj = (r: number[] | null, z: number, face: GizmoFace | undefined, projection?: string): Json =>
  ({ '0': { r, f: 0, z, ...(face ? { ground: { face } } : {}), ...(projection === 'orthographic' ? { projection } : {}) } });

export function applyStepViews(entries: readonly ViewEntry[], home: string = DEFAULT_HOME_VIEW, preferences: ViewPreferences = {}): Problem[] {
  const problems: Problem[] = [], linked = new Set<Json>();
  const homeQ = gizmoView(home) ?? gizmoView(DEFAULT_HOME_VIEW) ?? [0, 0, 0, 1];
  let stage: unknown = null;
  let current: { q: number[]; face: GizmoFace | undefined; projection?: string | undefined } | null = null;
  const badLink = (entry: ViewEntry, message: string) => problems.push({ code: 'CAMERA_LINK_INVALID', join: entry.join.id, warning: true, message: `${message}: the step keeps the view before it` });
  interface Linked {
    source: ViewEntry;
    counterpart: ViewEntry | undefined;
    sourceCamera: ResolvedCamera;
    turned: CameraView;
    named: string | null;
    name: CameraDirection
  }
  const links = new Map<ViewEntry, Linked | { why: string } | null>();
  const linkSource = (entry: ViewEntry, camera: ResolvedCamera | undefined): Linked | { why: string } | null => into(links, entry, () => {
    const link = camera?.orientationLink;
    if (!link) return null;
    const heads = (id: string, st: unknown) => entries.filter(e => !e.follower && e.join.id === id && e.step['stageId'] === st);
    const first = entries.find(e => !e.follower && e.join.id === link.join);
    const sources = first ? heads(link.join, first.step['stageId']) : [];
    const counterpart = sources[heads(entry.join.id, entry.step['stageId']).indexOf(entry)];
    const source = counterpart ?? sources[0];
    const sourceCamera = source?.camera;
    const view = sourceCamera?.view;
    if (!source || source === entry || !sourceCamera || !view || sourceCamera.orientationLink) return { why: 'a camera link needs another join with an explicit view, no chains or cycles' };
    const q = gizmoView(view);
    const sourceView = q ? { r: q, f: 0, z: 1, ...(source.face ? { ground: { face: source.face } } : {}) } as CameraView : null;
    const turned = link.transform === 'identity' ? sourceView : mirrorViewAcrossYZ(sourceView);
    const named = turned ? gizmoViewName(turned) : null;
    const name: CameraDirection | null = named ?? (turned && typeof view === 'object' ? { r: [...turned.r] as Quat } : null);
    return turned && name ? { source, counterpart, sourceCamera, turned, named, name } : { why: 'a linked view must be a gizmo view: the source view mirrored is not one the gizmo makes' };
  });
  const at = new Map(entries.map((e, i) => [e, i])), zooms = new Map<ViewEntry, number>();
  const zoomOf = (entry: ViewEntry, trail = new Set<ViewEntry>()): number => {
    const known = zooms.get(entry);
    if (known !== undefined) return known;
    if (trail.has(entry)) return 1;
    trail.add(entry);
    let zoom = entry.camera?.zoom;
    if (zoom === undefined) {
      const link = linkSource(entry, entry.camera);
      const source = link && 'source' in link ? link.source : undefined;
      let before: ViewEntry | undefined;
      for (let i = (at.get(entry) ?? 0) - 1; !source && !before && i >= 0 && entries[i]?.step['stageId'] === entry.step['stageId']; i--) if (!entries[i]?.follower) before = entries[i];
      zoom = source ? zoomOf(source, trail) : before ? zoomOf(before, trail) : 1;
    }
    zooms.set(entry, zoom);
    return zoom;
  };
  for (const entry of entries) {
    if (entry.follower) continue;
    if (entry.step['stageId'] !== stage) {
      stage = entry.step['stageId'];
      current = null;
    }
    let camera = entry.camera, linkedRotation: number[] | undefined;
    const face = entry.face;
    if (camera?.orientationLink) {
      const link = camera.orientationLink, found = linkSource(entry, camera);
      if (!found || 'why' in found) {
        badLink(entry, found && 'why' in found ? found.why : 'a camera link needs another join with an explicit view, no chains or cycles');
        const { orientationLink: _link, ...rest } = camera;
        camera = rest;
      } else {
        const { source, counterpart, sourceCamera, turned, named, name } = found;
        if (!named) problems.push({ ...notGizmoProblem('camera.orientationLink', name, entry.join.id), message: `${entry.join.id} follows the view of ${link.join}, a free turn the gizmo does not make: it plays as written until ${link.join} takes a gizmo view` });
        if (camera.zoom === undefined && counterpart && turned.ground?.face === entry.face) {
          entry.step['orientationLink'] = { stepKey: String(source.step['key'] ?? source.step['id'] ?? `js_${source.join.id}`), transform: link.transform };
          linked.add(entry.step);
        }
        camera = { ...camera, view: name, zoom: camera.zoom ?? zoomOf(source), ...(sourceCamera.projection ? { projection: sourceCamera.projection } : {}) };
        linkedRotation = turned.r;
      }
    }
    if (camera?.view) {
      const q = gizmoView(camera.view);
      if (!q) {
        problems.push({ code: 'VIEW_NOT_GIZMO', join: entry.join.id, message: `${entry.join.id}'s camera.view ${JSON.stringify(camera.view)} is not a view the gizmo makes`, alternatives: viewAlternatives(face) });
        continue;
      }
      const tilt = unlevelProblem(`${entry.join.id}'s view`, entry.join, q, face ?? 'BOTTOM');
      if (tilt) problems.push(tilt);
      entry.step['views'] = viewEntryObj(q, camera.zoom ?? zoomOf(entry), face, camera.projection);
      current = { q: linkedRotation ?? q, face, projection: camera.projection };
      continue;
    }
    if (camera?.projection) problems.push({ code: 'CAMERA_WITHOUT_VIEW', warning: true, join: entry.join.id, subject: String(entry.step['key'] ?? ''), message: `${entry.join.id} has a projection but no view of its own, so it plays the projection of the view it carries on: give it a view to play it` });
    if (!current) {
      entry.step['views'] = viewEntryObj(homeQ, zoomOf(entry), face);
      current = { q: homeQ, face };
      continue;
    }
    if (camera?.zoom !== undefined) entry.step['views'] = viewEntryObj(current.q, camera.zoom, current.face, current.projection);
  }
  for (const step of linked) delete step['views'];
  const steps = entries.map(e => e.step) as Parameters<typeof resolveStepViewDetails>[0];
  entries.forEach((entry, i) => {
    if (!linked.has(entry.step)) return;
    const status = orientationLinkStatus(steps, i);
    if (!status.ok || !resolveStepViewDetails(steps, i, '0')) {
      badLink(entry, status.reason ?? 'linked camera has no resolved view');
      delete entry.step['orientationLink'];
    }
  });
  const admissionByKey = new Map((preferences.admission ?? []).map(r => [r.key, r.samples]));
  for (const st of new Set(entries.map(e => e.step['stageId']))) {
    const rows = entries.filter(e => e.step['stageId'] === st && (!e.follower || e.copies));
    const pref = preferences.chapters?.[String(rows[0]?.join.chapter ?? rows[0]?.step['group'] ?? '')];
    const candidates = coverChoices(pref?.cover);
    const selected = rows.filter(e => candidates.length ? candidates.some(c => c.join === e.join.id && (c.scene === 'copies') === !!e.copies) : !!e.camera?.cover && !e.copies);
    if (!selected.length && !pref?.cover) continue;
    if (!selected.length || (!candidates.length && selected.some(e => e.join.id !== selected[0]?.join.id))) {
      problems.push({ code: 'COVER_NOT_ADMITTED', message: `chapter ${String(st)} needs an admitted finish scene for a cover candidate` });
      continue;
    }
    const admitted = new Set<string>();
    const later = new Map<string, Set<string>>();
    for (const chosen of selected.reverse()) {
      const samples = admissionByKey.get(String(chosen.step['key'] ?? ''));
      if (preferences.admission && !samples?.length) continue;
      if (!samples && later.has(chosen.join.id)) continue;
      const seen = into(later, chosen.join.id, () => new Set<string>());
      const overlaps = samples?.some(sample => seen.has(sample));
      for (const sample of samples ?? []) seen.add(sample);
      if (overlaps) continue;
      chosen.step['isStageThumbnail'] = true;
      const own = chosen.camera?.cover ?? (chosen.copies ? entries.find(e => e.join.id === chosen.join.id && e.camera?.cover)?.camera?.cover : undefined);
      const leaf = (chosen.step['cover'] ?? {}) as Json;
      if (own?.view) leaf['views'] = viewEntryObj(gizmoView(own.view), own.zoom ?? 1, chosen.face);
      else if (own?.zoom !== undefined) {
        const v = resolveStepViewDetails(steps, at.get(chosen) ?? -1, '0')?.view;
        if (v) leaf['views'] = { '0': { ...(Array.isArray(v) ? { r: v } : v), z: own.zoom } };
      }
      if (Object.keys(leaf).length) chosen.step['cover'] = leaf;
      for (const sample of samples ?? []) admitted.add(sample);
    }
    for (const sample of new Set(rows.flatMap(e => admissionByKey.get(String(e.step['key'] ?? '')) ?? []))) {
      if (!admitted.has(sample)) problems.push({ code: 'COVER_NOT_ADMITTED', sample, message: `chapter ${String(st)} has no admitted cover candidate in ${sample}` });
    }
  }
  return problems;
}

export function coverTileProblems(doc: Json, joinOf: ReadonlyMap<string, string>, authored: ReadonlySet<string>): Problem[] {
  const seq = (doc['seq'] ?? {}) as Json;
  const steps = (seq['steps'] ?? []) as Json[];
  const stages = (seq['stageTimelines'] ?? {}) as Record<string, { label?: string }>;
  const problems: Problem[] = [];
  steps.forEach((step, i) => {
    if (!step['isStageThumbnail']) return;
    const key = String(step['key'] ?? ''), join = joinOf.get(key);
    if (join && authored.has(join)) return;
    const raw = resolveCoverView(steps, i, '0');
    const view = raw ? Array.isArray(raw) ? { r: raw } : raw : { r: [0, 0, 0, 1] };
    if (coverViewName(view)) return;
    const near = nearestCoverViews(view);
    const named = gizmoViewName(view);
    const stage = stages[String(step['stageId'])]?.label ?? String(step['stageId'] ?? '');
    problems.push({
      code: 'COVER_NOT_SQUARE', ...(join ? { join } : {}),
      message: `the stage tile of "${stage}" (${key}) shows ${named ? JSON.stringify(named) : 'a free turn'}, the view its step plays, which is no stage cover view: give ${join ?? 'its join'} a camera.cover.view that is a face or a face with the work's top edge on its ground, rolled 0 or 180 degrees. Nearest: ${nearText(near)}`,
      alternatives: nearNames(near)
    });
  });
  return problems;
}
