import type { Join, Problem, ChapterCamera, Graph, ResolvedCamera } from './model.ts';
import {movesInUnit} from './model.ts';
import { cameraOf, coverChoices, heldInHand, resolvedCamera } from './model.ts';
import type { CameraDirection, GizmoFace, Quat } from '../../core/gizmo-views.ts';
import type { CameraView } from '../../core/view-link.js';
import { authoredCoverView, authoredGizmoView, coverViewName, gizmoView, gizmoViewName, groundViews, isGizmoView, nearestCoverViews, nearestGizmoViews, viewLevel, storedRotation } from '../../core/gizmo-views.ts';
import '../builder_contexts.ts';
const { mirrorViewAcrossYZ, orientationLinkStatus, resolveCoverView, resolveStepViewDetails } = await import('../../core/view-link.js');

type Json = Record<string, unknown>;

export const DEFAULT_HOME_VIEW = 'HOME';

export function viewAlternatives(face: GizmoFace = 'BOTTOM'): string[] {
  const names = groundViews(face);
  const plain = names.filter(n => !n.includes(' '));
  const more = names.length - plain.length;
  return more ? [...plain, `and ${more} more with quarter turns (tip, spin, roll) that keep the work standing`] : plain;
}

export const GIZMO_VIEW_SYNTAX = 'name a cube cell (HOME, FRONT, FRONT+TOP, FRONT+RIGHT+TOP ...), optionally prefixed by GROUND(face): for work-up square-up, rolled (@R90, @R180, @R270) and followed by quarter turns (tip-up, tip-down, spin-left, spin-right, roll-cw, roll-ccw)';

export function normalizeCameraView(raw: Json, join: string | undefined, problems: Problem[]): { view?: CameraDirection } {
  const out: { view?: CameraDirection } = {};
  if (raw['view'] !== undefined) {
    const v = raw['view'];
    const stored = storedRotation(v);
    if (stored) out.view = {r:stored};
    else if (typeof v !== 'string' || !gizmoView(v)) {
      problems.push({
        code: 'VIEW_NOT_GIZMO', ...(join ? { join } : {}),
        message: `camera.view ${JSON.stringify(v)} is not a gizmo view: ${GIZMO_VIEW_SYNTAX}`,
        alternatives: viewAlternatives(),
      });
    } else out.view = v.trim().split(/\s+/).join(' ');
  }
  return out;
}

export function notGizmoProblem(where: string, view: unknown, join?: string, write = false): Problem {
  const q = storedRotation(view);
  const near = q ? nearestGizmoViews(q) : [];
  const nearest = near.map(v => `${v.name} (${v.deg} degrees away)`);
  const what = `${where}${join ? ` of ${join}` : ''}`;
  const message = q
    ? `${what} is a free turn ${JSON.stringify(q)}, not a view the gizmo makes${write ? ': a write stores only gizmo views' : ': it plays as written until a gizmo view replaces it'}. Nearest: ${nearest.join(', ')}`
    : `${what} ${JSON.stringify(view)} is not a gizmo view: ${GIZMO_VIEW_SYNTAX}`;
  return { code: 'VIEW_NOT_GIZMO', ...(join ? { join } : {}), message, alternatives: q ? near.map(v => v.name) : viewAlternatives() };
}

export function notCoverProblem(where: string, view: unknown, join?: string, write = false): Problem {
  if (typeof view !== 'string' ? !storedRotation(view) || !isGizmoView(view as CameraDirection) : !gizmoView(view)) {
    const p = notGizmoProblem(where, view, join, write), near = nearestCoverViews(view as CameraDirection);
    return near.length ? { ...p, message: `${p.message}. A stage cover takes one of these cover views: ${near.map(v => `${v.name} (${v.deg} degrees away)`).join(', ')}`, alternatives: near.map(v => v.name) } : p;
  }
  const near = nearestCoverViews(view as CameraDirection);
  const shown = typeof view === 'string' ? view : gizmoViewName(storedRotation(view) as Quat) ?? JSON.stringify(view);
  return { code: 'COVER_NOT_SQUARE', ...(join ? { join } : {}),
    message: `${where}${join ? ` of ${join}` : ''} ${JSON.stringify(shown)} is no stage cover view: a cover is a face or a face with the work's top edge on its ground, rolled 0 or 180 degrees with no quarter turn, so the unit's horizontal edges stay horizontal in the rectangular tile${write ? '' : '. It plays as written until a cover view replaces it'}. Nearest: ${near.map(v => `${v.name} (${v.deg} degrees away)`).join(', ')}`,
    alternatives: near.map(v => v.name) };
}

export function writtenCamera<T extends { view?: unknown; cover?: { view?: unknown }; heads?: Record<string, { view?: unknown }> }>(camera: T, join: string | undefined, problems: Problem[], where = 'camera'): T {
  const out = structuredClone(camera);
  const fix = (leaf: { view?: unknown } | undefined, at: string, cover = false): void => {
    if (!leaf || leaf.view === undefined || (leaf.view && typeof leaf.view === 'object' && Object.hasOwn(leaf.view, 'var'))) return;
    const got = cover ? authoredCoverView(leaf.view) : authoredGizmoView(leaf.view);
    if ('view' in got) leaf.view = got.view;
    else problems.push(cover ? notCoverProblem(at, leaf.view, join, true) : notGizmoProblem(at, leaf.view, join, true));
  };
  fix(out, `${where}.view`);
  fix(out.cover, `${where}.cover.view`, true);
  for (const [n, head] of Object.entries(out.heads ?? {})) fix(head, `${where}.heads.${n}.view`);
  return out;
}

export function storedRuleBreakingViews(graph: Pick<Graph, 'presentation'>): Map<string, string> {
  const out = new Map<string, string>();
  const leaf = (at: string, view: unknown): void => { if (view && typeof view === 'object' && !Object.hasOwn(view, 'var') && !isGizmoView(view as CameraDirection)) out.set(at, JSON.stringify(view)); };
  const cover = (at: string, view: unknown): void => { if (view !== undefined && !(view && typeof view === 'object' && Object.hasOwn(view, 'var')) && !coverViewName(view as CameraDirection)) out.set(at, JSON.stringify(view)); };
  const camera = (at: string, c: { view?: unknown; cover?: { view?: unknown }; heads?: Record<string, { view?: unknown }> } | undefined): void => {
    if (!c) return;
    leaf(`${at}.view`, c.view); cover(`${at}.cover.view`, c.cover?.view);
    for (const [n, h] of Object.entries(c.heads ?? {})) leaf(`${at}.heads.${n}.view`, h.view);
  };
  for (const [id, step] of Object.entries(graph.presentation?.steps ?? {})) camera(`presentation.steps.${id}.camera`, step.camera);
  for (const [id, chapter] of Object.entries(graph.presentation?.chapters ?? {})) camera(`presentation.chapters.${id}.camera`, chapter.camera);
  return out;
}

export interface ViewEntry { step: Json; join: Pick<Join, 'id' | 'chapter' | 'rests'>; follower: boolean; copies?: boolean; camera?: ResolvedCamera | undefined; face?: GizmoFace | undefined }

export interface ViewPreferences {
  chapters?: Record<string, ChapterCamera> | undefined; admission?: { key: string; samples: string[] }[]
}
function groundPhrase(join: Pick<Join, 'rests'>, face: GizmoFace): string {
  if (heldInHand(join.rests)) return `its unit held in the hand, seen on ${face}`;
  return face === 'BOTTOM' ? 'work standing on the floor' : `its unit resting on ${face}`;
}
export function presentationProblems(graph: Graph, faces: ReadonlyMap<string, GizmoFace> = new Map()): Problem[] {
  const problems: Problem[] = [];
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  for (const [id, step] of Object.entries(graph.presentation?.steps ?? {})) {
    const join = byId.get(id);
    if (!join) { problems.push({ code: 'PRESENTATION_UNKNOWN_JOIN', join: id, message: `presentation.steps names ${id}, which is not a join` }); continue; }
    const inputs = join.verb === 'unscrew' || join.verb === 'retighten' ? join.parts?.length ?? 0 : join.inputs?.length ?? 0;
    if (step.teaching?.batches.some(b => b.some(n => n >= inputs))) problems.push({ code: 'BAD_SHAPE', join: id, message: `the teaching batches of ${id} name inputs it does not have (it has ${inputs})` });
    for (const key of Object.keys(step.labels ?? {})) {
      if(key==='motion'){if(!movesInUnit(join.verb))problems.push({code:'BAD_SHAPE',join:id,message:'A motion label names work on already fitted members'});continue;}
      const [scope, value] = key.includes(':') ? key.split(':') : ['input', key];
      const count = scope === 'batch' ? step.teaching?.batches.length ?? 0 : scope === 'concurrent' ? step.teaching?.concurrent?.length ?? 0 : inputs;
      if (Number(value) >= count) problems.push({code:'BAD_SHAPE',join:id,message:`the label ${key} of ${id} names a missing ${scope} (it has ${count})`});
    }
    const stackIn = (n: number): boolean => join.inputs?.[n]?.how.kind === 'stack';
    if (step.teaching?.magazine !== false && step.teaching?.batches.some((b, k) => step.teaching?.concurrent?.some(group => group.includes(k)) && b.some(stackIn) && !b.every(stackIn))) problems.push({ code: 'BATCH_MIXES_MAGAZINE', join: id, message: `a teaching batch of ${id} played at once with another puts a stack magazine with other inputs: the Builder would play them at once while they are checked one after another`, alternatives: [`teach the stack in a batch of its own`, `teaching.magazine: false, so the batch plays its pieces as ordered slots`, `play the batch on its own, not concurrent`] });
    const camera = resolvedCamera(step.camera);
    if ((camera?.view !== undefined || camera?.zoom !== undefined || typeof camera?.cover?.view === 'object') && !camera?.reason && !camera?.protected) problems.push({ code: 'CAMERA_REASON_MISSING', join: id, message: `${id} sets its own camera without a reason: an authored camera says why (camera.reason), or is removed so the step carries on the camera before it`, alternatives: [`set-camera ${id} with reason: why this view`, `set-camera ${id} without view and zoom`] });
    for (const [where, view] of [['camera.view', camera?.view], ['camera.cover.view', camera?.cover?.view], ...Object.entries(camera?.heads ?? {}).map(([n, h]) => [`camera.heads.${n}.view`, h.view] as const)] as const) {
      if (!view) continue;
      const q = gizmoView(view);
      if (!q || !isGizmoView(view)) { problems.push(q ? notGizmoProblem(where, view, id) : { code: 'VIEW_NOT_GIZMO', join: id, message: `${where} of ${id} is not a view the gizmo makes`, alternatives: viewAlternatives(faces.get(id)) }); if (!q) continue; }
      else if (where === 'camera.cover.view' && !coverViewName(view)) problems.push(notCoverProblem(where, view, id));
      const face = faces.get(id) ?? 'BOTTOM', level = viewLevel(q, face);
      if (!level.level) problems.push({ code: 'VIEW_NOT_LEVEL', join: id, warning: true, message: `${where} ${JSON.stringify(view)} of ${id} leans ${level.tiltDeg.toFixed(1)} degrees from upright for ${groundPhrase(join, face)}: it plays as written, and these views keep its work standing`, alternatives: viewAlternatives(face) });
    }
  }
  for (const [chapter, pref] of Object.entries(graph.presentation?.chapters ?? {})) {
    const c = pref.camera;
    if (c?.view !== undefined && typeof c.view === 'object' && !Object.hasOwn(c.view, 'var') && !isGizmoView(c.view as CameraDirection)) problems.push(notGizmoProblem(`chapter ${chapter} camera.view`, c.view));
    if (c && (c.view !== undefined || c.zoom !== undefined) && !c.reason && !c.protected) problems.push({ code: 'CAMERA_REASON_MISSING', message: `chapter ${chapter} sets a camera for its steps without a reason: an authored camera says why (camera.reason), or is removed so its steps carry on the camera before them`, alternatives: [`set-presentation chapters.${chapter}.camera with reason: why this view`, `set-presentation chapters.${chapter}.camera without view and zoom`] });
  }
  for (const join of graph.joins) if (linkProblem(graph, join)) problems.push({ code: 'CAMERA_LINK_INVALID', join: join.id, warning: true, message: 'a linked camera needs another join with an explicit view and owns no literal view or zoom: the step takes its camera without the link' });
  for (const [chapter, pref] of Object.entries(graph.presentation?.chapters ?? {})) for (const choice of coverChoices(pref.cover)) if (!graph.joins.some(j => j.id === choice.join && j.chapter === chapter)) problems.push({ code: 'COVER_NOT_ADMITTED', message: `chapter ${chapter} cover ${choice.join} is missing from that chapter` });
  for (const [id, step] of Object.entries(graph.presentation?.steps ?? {})) {
    if (!step.continues) continue;
    const target = byId.get(step.continues);
    if (!target || step.continues === id || target.verb === 'given' || target.verb === 'reference') problems.push({ code: 'NARRATION_CONTINUATION_INVALID', join: id, message: `${id} continues ${step.continues}, which is not another join with steps of its own` });
    if (Object.values(graph.presentation?.chapters ?? {}).some(pref => coverChoices(pref.cover).some(c=>c.join===id)) || step.camera?.cover) problems.push({ code: 'NARRATION_CONTINUATION_INVALID', join: id, message: `${id} continues the step before it and is also a cover (its chapter's, or by camera.cover): a continued step has its cover on its head` });
  }
  return problems;
}
export function linkProblem(graph: Graph, join: Join): boolean {
  const camera = resolvedCamera(cameraOf(graph, join)), link = camera?.orientationLink;
  if (!link) return false;
  const source = graph.joins.find(j => j.id === link.join);
  const sourceCamera = source && resolvedCamera(cameraOf(graph, source));
  return !source || source === join || !sourceCamera?.view || !!sourceCamera.orientationLink || camera.view !== undefined || camera.zoom !== undefined;
}
export function applyStepViews(entries: readonly ViewEntry[], home: string = DEFAULT_HOME_VIEW, preferences: ViewPreferences = {}): Problem[] {
  const problems: Problem[] = [];
  const homeQ = gizmoView(home) ?? gizmoView(DEFAULT_HOME_VIEW) ?? [0, 0, 0, 1];
  let stage: unknown = null;
  let current: { q: number[]; face: GizmoFace | undefined; projection?: string | undefined } | null = null;
  const write = (step: Json, q: number[], zoom: number, face: GizmoFace | undefined, projection?: string) => {
    step['views'] = { '0': { r: q, f: 0, z: zoom, ...(face ? { ground: { face } } : {}), ...(projection === 'orthographic' ? { projection } : {}) } };
  };
  const linked = new Set<Json>();
  const badLink = (entry: ViewEntry, message: string) => problems.push({ code: 'CAMERA_LINK_INVALID', join: entry.join.id, warning: true, message: `${message}: the step keeps the view before it` });
  const unlevel = (entry: ViewEntry, q: number[], face: GizmoFace) => {
    const level = viewLevel(q, face);
    if (!level.level) problems.push({ code: 'VIEW_NOT_LEVEL', join: entry.join.id, warning: true, message: `${entry.join.id}'s view leans ${level.tiltDeg.toFixed(1)} degrees from upright for ${groundPhrase(entry.join, face)}: it plays as written, and these views keep its work standing`, alternatives: viewAlternatives(face) });
  };
  interface Linked { source: ViewEntry; counterpart: ViewEntry | undefined; sourceCamera: ResolvedCamera; turned: CameraView; named: string | null; name: CameraDirection }
  const links = new Map<ViewEntry, Linked | { why: string } | null>();
  const linkSource = (entry: ViewEntry, camera: ResolvedCamera | undefined): Linked | { why: string } | null => {
    const known = links.get(entry);
    if (known !== undefined) return known;
    const found = readLink(entry, camera);
    links.set(entry, found);
    return found;
  };
  const readLink = (entry: ViewEntry, camera: ResolvedCamera | undefined): Linked | { why: string } | null => {
    const link = camera?.orientationLink;
    if (!link) return null;
    const heads = (id: string, stage: unknown) => entries.filter(e => !e.follower && e.join.id === id && e.step['stageId'] === stage);
    const first = entries.find(e => !e.follower && e.join.id === link.join);
    const sources = first ? heads(link.join, first.step['stageId']) : [], ordinal = heads(entry.join.id, entry.step['stageId']).indexOf(entry);
    const counterpart = sources[ordinal], source = counterpart ?? sources[0], sourceCamera = source?.camera, view = sourceCamera?.view;
    if (!source || source === entry || !sourceCamera || !view || sourceCamera.orientationLink) return { why: 'a camera link needs another join with an explicit view, no chains or cycles' };
    const q = gizmoView(view);
    const sourceView = q ? { r: q, f: 0, z: 1, ...(source.face ? { ground: { face: source.face } } : {}) } as CameraView : null;
    const turned = link.transform === 'identity' ? sourceView : mirrorViewAcrossYZ(sourceView);
    const named = turned ? gizmoViewName(turned) : null;
    const name: CameraDirection | null = named ?? (turned && typeof view === 'object' ? {r:[...turned.r] as Quat} : null);
    return turned && name ? { source, counterpart, sourceCamera, turned, named, name } : { why: 'a linked view must be a gizmo view: the source view mirrored is not one the gizmo makes' };
  };
  const at = new Map(entries.map((e, i) => [e, i])), zooms = new Map<ViewEntry, number>();
  const zoomOf = (entry: ViewEntry, trail = new Set<ViewEntry>()): number => {
    const known = zooms.get(entry);
    if (known !== undefined) return known;
    if (trail.has(entry)) return 1;
    trail.add(entry);
    let zoom = entry.camera?.zoom;
    if (zoom === undefined) {
      const link = linkSource(entry, entry.camera), source = link && 'source' in link ? link.source : undefined;
      let before: ViewEntry | undefined;
      for (let i = (at.get(entry) ?? 0) - 1; !source && !before && i >= 0 && entries[i]?.step['stageId'] === entry.step['stageId']; i--) if (!entries[i]?.follower) before = entries[i];
      zoom = source ? zoomOf(source, trail) : before ? zoomOf(before, trail) : 1;
    }
    zooms.set(entry, zoom);
    return zoom;
  };
  const followLink = (entry: ViewEntry, camera: ResolvedCamera): { camera: ResolvedCamera; rotation: number[] } | null => {
    const link = camera.orientationLink, found = linkSource(entry, camera);
    if (!link || !found || 'why' in found) {
      badLink(entry, found && 'why' in found ? found.why : 'a camera link needs another join with an explicit view, no chains or cycles');
      return null;
    }
    const { source, counterpart, sourceCamera, turned, named, name } = found;
    if (!named) problems.push({ ...notGizmoProblem('camera.orientationLink', name, entry.join.id), message: `${entry.join.id} follows the view of ${link.join}, a free turn the gizmo does not make: it plays as written until ${link.join} takes a gizmo view` });
    const ownZoom = camera.zoom;
    if (ownZoom === undefined && counterpart && turned.ground?.face === entry.face) {
      entry.step['orientationLink'] = { stepKey: String(source.step['key'] ?? source.step['id'] ?? `js_${source.join.id}`), transform: link.transform };
      linked.add(entry.step);
    }
    return { camera: { ...camera, view: name, zoom: ownZoom ?? zoomOf(source), ...(sourceCamera.projection ? { projection: sourceCamera.projection } : {}) }, rotation: turned.r };
  };
  for (const entry of entries) {
    if (entry.follower) continue;
    if (entry.step['stageId'] !== stage) { stage = entry.step['stageId']; current = null; }
    let camera = entry.camera;
    const face = entry.face;
    let linkedRotation: number[] | undefined;
    if (camera?.orientationLink) {
      const followed = followLink(entry, camera);
      if (followed) { camera = followed.camera; linkedRotation = followed.rotation; }
      else { const { orientationLink: _link, ...rest } = camera; camera = rest; }
    }
    if (camera?.view) {
      const q = gizmoView(camera.view);
      if (!q) {
        problems.push({ code: 'VIEW_NOT_GIZMO', join: entry.join.id, message: `${entry.join.id}'s camera.view ${JSON.stringify(camera.view)} is not a view the gizmo makes`, alternatives: viewAlternatives(face) });
        continue;
      }
      unlevel(entry, q, face ?? 'BOTTOM');
      write(entry.step, q, camera.zoom ?? zoomOf(entry), face, camera.projection);
      current = { q: linkedRotation ?? q, face, projection: camera.projection };
      continue;
    }
    if (camera?.projection) problems.push({ code: 'CAMERA_WITHOUT_VIEW', warning: true, join: entry.join.id, subject: String(entry.step['key'] ?? ''), message: `${entry.join.id} has a projection but no view of its own, so it plays the projection of the view it carries on: give it a view to play it` });
    if (!current) {
      write(entry.step, homeQ, zoomOf(entry), face);
      current = { q: homeQ, face };
      continue;
    }
    if (camera?.zoom !== undefined) write(entry.step, current.q, camera.zoom, current.face, current.projection);
  }
  for (const step of linked) delete step['views'];
  const steps = entries.map(e => e.step) as Parameters<typeof resolveStepViewDetails>[0];
  entries.forEach((entry, i) => {
    if (!linked.has(entry.step)) return;
    const status = orientationLinkStatus(steps, i);
    if (!status.ok || !resolveStepViewDetails(steps, i, '0')) { badLink(entry, status.reason ?? 'linked camera has no resolved view'); delete entry.step['orientationLink']; }
  });
  const stages = new Set(entries.map(e => e.step['stageId']));
  for (const stage of stages) {
    const rows = entries.filter(e => e.step['stageId'] === stage && (!e.follower || e.copies));
    const pref = preferences.chapters?.[String(rows[0]?.join.chapter ?? rows[0]?.step['group'] ?? '')];
    const candidates = coverChoices(pref?.cover);
    const selected = rows.filter(e => candidates.length ? candidates.some(c=>c.join===e.join.id && (c.scene==='copies')===!!e.copies) : !!e.camera?.cover && !e.copies);
    const choices = [...new Map(selected.map(e => [e.join.id, e])).values()];
    if (!choices.length && !pref?.cover) continue;
    if (!choices.length || (!candidates.length && choices.length !== 1)) {
      problems.push({ code: 'COVER_NOT_ADMITTED', message: `chapter ${String(stage)} needs an admitted finish scene for a cover candidate` }); continue;
    }
    const admitted = new Set<string>();
    for (const chosen of choices) {
      chosen.step['isStageThumbnail'] = true;
      const own = chosen.camera?.cover ?? (chosen.copies ? entries.find(e=>e.join.id===chosen.join.id && e.camera?.cover)?.camera?.cover : undefined);
      const leaf = (chosen.step['cover'] ?? {}) as Json;
      if (own?.view) leaf['views'] = { '0': { r: gizmoView(own.view), f: 0, z: own.zoom ?? 1, ...(chosen.face ? { ground: { face: chosen.face } } : {}) } };
      else if (own?.zoom !== undefined) {
        const v = coverViewAt(steps, entries.indexOf(chosen), own.zoom);
        if (v) leaf['views'] = v;
      }
      if (Object.keys(leaf).length) chosen.step['cover'] = leaf;
      for (const sample of preferences.admission?.find(r => r.key === chosen.step['key'])?.samples ?? []) admitted.add(sample);
    }
    const served = new Set(rows.flatMap(e => preferences.admission?.find(r => r.key === e.step['key'])?.samples ?? []));
    for (const sample of served) if (!admitted.has(sample)) problems.push({ code: 'COVER_NOT_ADMITTED', sample, message: `chapter ${String(stage)} has no admitted cover candidate in ${sample}` });
  }
  return problems;
}

function coverViewAt(steps: Parameters<typeof resolveStepViewDetails>[0], index: number, zoom: number): Json | undefined {
  const v = resolveStepViewDetails(steps, index, '0')?.view;
  return v ? { '0': { ...(Array.isArray(v) ? { r: v } : v), z: zoom } } : undefined;
}

export function coverTileProblems(doc: Json, joinOf: ReadonlyMap<string, string>, authored: ReadonlySet<string>): Problem[] {
  const steps = (((doc['seq'] ?? {}) as Json)['steps'] ?? []) as Json[];
  const stages = (((doc['seq'] ?? {}) as Json)['stageTimelines'] ?? {}) as Record<string, { label?: string }>;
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
    problems.push({ code: 'COVER_NOT_SQUARE', ...(join ? { join } : {}),
      message: `the stage tile of "${stage}" (${key}) shows ${named ? JSON.stringify(named) : 'a free turn'}, the view its step plays, which is no stage cover view: give ${join ?? 'its join'} a camera.cover.view that is a face or a face with the work's top edge on its ground, rolled 0 or 180 degrees. Nearest: ${near.map(v => `${v.name} (${v.deg} degrees away)`).join(', ')}`,
      alternatives: near.map(v => v.name) });
  });
  return problems;
}
