import * as THREE from 'three';
import { effZoom, orthographicAt, viewAt } from '../../core/camera-fit.js';
import { aimedPage, pageFraming } from '../../core/consumer-fit.js';
import { stageJobs } from '../../core/consumer-thumbs.js';
import type { GizmoFace } from '../../core/gizmo-views.js';
import { BuildPage, type BuildGuide, type Guide, type GuidePage, type PageView } from '../../core/guide.js';
import { markList, readList } from '../../core/guide-lists.js';
import { geometryBox } from '../../core/meshlib.js';
import { applyPageView } from '../../core/orient-apply.js';
import { showPage, spanOf, unitsOf } from '../../core/page-player.js';
import { turnedBy, unwindTurned } from '../../core/smart-objects.js';
import { ST, type BuilderRegistryEntry } from '../../core/state.js';
import { setCursor } from '../../core/state-cursor.js';
import { GUIDE_STATE } from '../../core/state-guide.js';
import { MODEL_STATE } from '../../core/state-model.js';
import { setPlayer } from '../../core/state-player.js';
import { setSurfaces } from '../../core/state-surfaces.js';
import type { BuildConfig } from '../../core/build-lanes.js';
import { at as itemAt } from '../checked.ts';
import { projectFolder } from '../dataset_documents.ts';
import type { Mesh } from '../joins/mesh_library.ts';
import { facesOnce } from '../studio_geometry_meshes.ts';
import { into, pushTo, sha256 } from '../joins/util.ts';
import { FAR, FOV_DEGREES, NEAR, REFERENCE_FRAME_ASPECT, type Vec3 } from './camera_frame.ts';
import { bootHeadlessBuilder } from './headless_builder.ts';
import { loadPlayerModel } from './player_model.ts';

export type { Vec3 };
export type Quat = [number, number, number, number];
export type CameraProjection = 'perspective' | 'orthographic';
export interface CameraStop {
  index: number;
  key: string;
  world: Quat;
  view: { r: Quat; z: number; f: boolean } | null;
  projection?: CameraProjection;
  target: Vec3;
  eye: Vec3;
  distance: number;
  focus: readonly string[];
}
export interface MeshPlacements {
  box: [Vec3, Vec3];
  meshes: { geomId: string; matrix: number[]; inverse: number[] }[];
  solids: Vec3[][]
}
export interface Thing { keys: string[]; from: number; to: number }
export interface CameraRig {
  builds: ReadonlyMap<string, BuildConfig>;
  codes(): string[];
  steps(): { key: string; title: string; stage: string; follows: boolean; rests?: GizmoFace | undefined }[];
  admits(code: string, index: number): boolean;
  path(code: string): CameraStop[];
  stop(code: string, index: number, override?: { view: PageView }): CameraStop | null;
  covers(code: string): StageCover[];
  previous(code: string, index: number): number | null;
  measurable(key: string): boolean;
  name(key: string): string;
  moving(code: string, index: number): string[];
  things(code: string, index: number): Thing[];
  scene(code: string, index: number): { start: string[]; finish: string[]; moving: string[] };
  picture(code: string, index: number): string;
  motionKey(code: string, index: number): string | null;
  placements(code: string, index: number, at: number, keys?: readonly string[]): Map<string, MeshPlacements>;
  mesh(geomId: string): Mesh | null;
  close(): void;
}
/**
 * What the picture of a stage has to show: `own`, the parts the stage works on, and of these `added`, the new ones on a
 * model that stood before. A stage that clears each piece away before the next `prepares`, one without parts `checks`.
 */
export interface CoverParts { work: 'builds' | 'prepares' | 'checks'; own: string[]; added: string[] }
export interface StageCover { stage: string; key: string; stop: () => CameraStop; parts: CoverParts }
interface Solid { meshes: THREE.Mesh[]; box: THREE.Box3; geomId: string }

const NOWHERE = {} as BuildPage;
const drawnOn = (mesh: THREE.Mesh): boolean => !(mesh as THREE.InstancedMesh).isInstancedMesh && [mesh.material].flat().some(material => material.visible);

export async function cameraRig(root: string, project: string, guide: Guide, onRead?: (file: string) => void): Promise<CameraRig> {
  Object.assign(globalThis, { location: (globalThis as { location?: unknown }).location ?? { search: '?builder=1', pathname: '/builder.html' } });
  const model = await loadPlayerModel(root, project, guide, onRead), boot = bootHeadlessBuilder(project, { guide, root, projectDir: projectFolder(root, project), model, ...(onRead ? { onRead } : {}) });
  const saved = { camera: ST.camera, cameraP: ST.cameraP, pivot: ST.pivot, spreadRoot: ST.spreadRoot, fitAspect: ST.fitAspect, coverRender: ST.coverRender, controls: ST.controls, canvas: ST.canvas, fitPass: ST.fitPass };
  const camera = new THREE.PerspectiveCamera(FOV_DEGREES, REFERENCE_FRAME_ASPECT, NEAR, FAR), pivot = new THREE.Group(), spreadRoot = new THREE.Group(), cell = MODEL_STATE.cells[0]?.group;
  if (!cell) throw new Error('the ' + project + ' model has no parts');
  pivot.rotation.x = -Math.PI / 2;
  pivot.add(spreadRoot);
  spreadRoot.add(cell);
  Object.assign(ST, { camera, cameraP: camera, fitAspect: REFERENCE_FRAME_ASPECT, coverRender: false, pivot, spreadRoot, fitPass: true, canvas: { clientWidth: 960, clientHeight: 720 }, controls: { target: new THREE.Vector3(), update() { return; } } });
  setSurfaces('configOn', false);
  setPlayer('unison', null);
  boot.clearBuild();
  pivot.updateMatrixWorld(true);

  const { lists, pages: published, drawn } = boot.guide, codes = [...boot.byCode.keys()], indexOf = new Map(published.map((page, index) => [page.id, index]));
  let opened = '', seated = '';
  const open = (code: string): BuildGuide => {
    if (opened !== code) boot.applyCode(code);
    opened = code;
    if (!GUIDE_STATE.OPEN) throw new Error('the ' + project + ' guide did not open');
    return GUIDE_STATE.OPEN;
  };
  const enter = (code: string): BuildGuide => {
    const guide = open(code);
    if (seated !== code) {
      if (posed) fresh(NOWHERE);
      still = null;
      boot.seatBuild(code);
    }
    seated = code;
    return guide;
  };
  const pageOf = (code: string, index: number): BuildPage | null => open(code).find(published[index]?.id ?? '');
  const partNames = boot.guide.parts.map(entry => typeof entry === 'string' ? entry : entry[0]), ownDrawn = new Set(drawn.map(object => object.key));
  const measurable = (key: string): boolean => !!MODEL_STATE.registry.get(key)?.meshes.some(mesh => !!mesh.geometry.getAttribute('position')?.count);

  const loose = partNames.map(name => !name.startsWith('occ|') || !!MODEL_STATE.registry.get(name)?.sceneAsset), slotsOf = partNames.map(name => MODEL_STATE.OCCURRENCE_SLOTS.get(name) ?? []);
  type Aim = 'page' | 'cover' | 'motion';
  const placesOn = ({ shows, opens, moving, order, acts, focus, cover, lay, moves, marks, drawn: turned }: GuidePage, aim?: Aim): { parts: number[]; byBuild: boolean } => {
    const focused = aim === 'motion' ? moving : aim === 'cover' && cover ? cover.focus : focus, of = (rows: readonly { of: number }[] | undefined): number[] => (rows ?? []).map(row => row.of), at = (list: number | undefined): number[] => list === undefined ? [] : readList(lists[list] ?? []);
    const names = aim && focused !== undefined ? new Set([...at(focused), ...at(moving)].map(part => partNames[part])) : null, on = new Uint8Array(partNames.length), slots = new Set<string>();
    for (const list of new Set([shows, opens, moving, focused, ...(aim ? [] : [acts, cover?.focus]), ...of(lay), ...of(moves), ...(order ?? [])])) for (const part of at(list)) if (!names || names.has(partNames[part])) on[part] = 1;
    if (aim !== 'motion') for (const list of of(marks)) markList(lists[list] ?? [], on);
    const byBuild = on.some((own, part) => own === 1 && loose[part]);
    on.forEach((own, part) => { if (own) for (const name of slotsOf[part] ?? []) slots.add(name); });
    for (const part of at(shows)) if (ownDrawn.has(partNames[part] ?? '') || slots.has(partNames[part] ?? '')) on[part] = 1;
    for (const [part] of turned ?? []) on[part] = 1;
    return { parts: partNames.flatMap((_, part) => on[part] ? [part] : []), byBuild };
  };
  const namedOn = new Map<string, ReturnType<typeof placesOn>>();
  const chosen = ({ guide: own, page }: BuildPage, code: string, aim?: Aim): string => {
    const { parts, byBuild } = into(namedOn, `${page.id}|${aim ?? ''}`, () => placesOn(page, aim));
    if (byBuild) return page.id + code;
    let out = page.id + '|', bits = 0;
    parts.forEach((at, i) => { bits = bits << 1 | (own.part(at) === null ? 0 : 1); if (i % 15 === 14) { out += String.fromCharCode(bits); bits = 0; } });
    return out + String.fromCharCode(bits);
  };
  const known = (code: string, index: number, aim?: 'page' | 'cover'): string => {
    const page = pageOf(code, index), pages = page?.guide.pages ?? [];
    if (!page) return '';
    let from = page.index;
    while (from > 0 && ((pages[from]?.follows && !pages[from]?.page.keyed) || pages[from]?.focus(aim === 'cover')?.size === 0)) from--;
    return [aim ?? '', ...pages.slice(from, page.index + 1).map(own => chosen(own, code, aim))].join('\n');
  };
  const picture = (code: string, index: number): string => known(code, index);

  const stops = new Map<string, CameraStop>();
  const driven = (): string[] => [...ownDrawn].flatMap(key => { const smart = MODEL_STATE.registry.get(key)?.smartObject; return smart ? turnedBy(smart.instance) : []; });
  let posed: BuildPage | null = null;
  const fresh = (page: BuildPage): void => {
    if (posed && posed !== page) unwindTurned();
    posed = page;
  };
  const once = (code: string, name: string, look: () => CameraStop): CameraStop => {
    const same = stops.get(name) ?? stops.get(name + code);
    if (same) return same;
    const stop = look();
    const aims = new Set(stop.focus);
    stops.set(driven().some(key => aims.has(key)) ? name + code : name, stop);
    return stop;
  };
  const looked = (code: string, page: BuildPage): CameraStop => {
    enter(code);
    fresh(page);
    setCursor('cur', page.index);
    setCursor('t', 0);
    applyPageView();
    cell.updateWorldMatrix(true, false);
    const { index } = page, toModel = cell.matrixWorld.clone().invert(), framing = pageFraming(index), view = viewAt(index), aimed = (GUIDE_STATE.OPEN as BuildGuide).pages[aimedPage(index)] ?? page;
    const local = (point: THREE.Vector3): Vec3 => point.clone().applyMatrix4(toModel).toArray();
    posed = aimed;
    return {
      index: indexOf.get(page.id) ?? -1, key: page.id, world: cell.getWorldQuaternion(new THREE.Quaternion()).toArray(), view: view ? { r: view.r, z: effZoom(index), f: !!view.f } : null, projection: orthographicAt(index) ? 'orthographic' : 'perspective',
      target: framing ? local(framing.target) : [0, 0, 0], eye: framing ? local(framing.pos) : [0, 0, 0], distance: framing ? framing.pos.distanceTo(framing.target) : 0, focus: [...aimed.focus(!!ST.coverRender) ?? new Set([...aimed.opens, ...aimed.shows])].sort(),
    };
  };
  const stopAt = (code: string, index: number, override?: { view: PageView }): CameraStop | null => {
    const own = pageOf(code, index), pages = own?.guide.pages as BuildPage[] | undefined;
    if (!own || !pages) return null;
    if (override) {
      pages[own.index] = new BuildPage(own.guide, { ...own.page, view: override.view }, own.index);
      try { return looked(code, pages[own.index] as BuildPage); } finally { pages[own.index] = own; }
    }
    if (!own.follows || own.page.keyed) return once(code, known(code, index, 'page'), () => looked(code, own));
    const before = stopAt(code, indexOf.get(pages[own.index - 1]?.id ?? '') ?? -1);
    return before && { ...before, index, key: own.id };
  };
  const borrowed = (key: string): boolean => key.startsWith('occ|occ_narr_'), real = (key: string): boolean => key.startsWith('occ|') && !borrowed(key) && measurable(key), built = (key: string): boolean => ownDrawn.has(key) && !MODEL_STATE.registry.get(key)?.narrationOnly;
  const coverParts = ({ stage, shows, guide: { pages } }: BuildPage, before: Set<string>): CoverParts => {
    const own = pages.filter(page => page.stage === stage), last = new Set(own.at(-1)?.shows), shown = new Set(own.flatMap(page => page.shows));
    const moved = new Set(own.flatMap(page => page.moving).filter(real)), fresh = new Set([...shown].filter(key => real(key) && !before.has(key))), turned = new Set(own.flatMap(page => page.drawn.map(({ key }) => key)));
    const drawnHere = new Set(shows.filter(key => built(key) && (!before.has(key) || turned.has(key))));
    const stands = shows.some(key => borrowed(key) || before.has(key)), handled = moved.size ? moved : fresh, prepares = [...handled].filter(key => last.has(key)).length < handled.size / 2;
    for (const key of shown) if (real(key) || built(key)) before.add(key);
    return {
      work: prepares ? 'prepares' : handled.size || drawnHere.size ? 'builds' : 'checks', added: stands && !prepares ? shows.filter(key => fresh.has(key)) : [],
      own: shows.filter(key => prepares ? real(key) : fresh.has(key) || drawnHere.has(key) || (moved.has(key) && (!stands || last.has(key)))),
    };
  };
  const covers = (code: string): StageCover[] => {
    open(code);
    const before = new Set<string>();
    return stageJobs().map(({ page }) => {
      const index = indexOf.get(page.id) ?? -1, parts = coverParts(page, before);
      return { stage: page.stage.id, key: page.id, parts, stop: () => !page.page.tile ? stopAt(code, index) as CameraStop : once(code, known(code, index, 'cover'), () => {
        ST.coverRender = true;
        try { return looked(code, page); } finally { ST.coverRender = false; }
      }) };
    });
  };

  const solids = new WeakMap<BuilderRegistryEntry, { of: number; list: Solid[] }>(), shapes = new Map<string, () => Mesh>(), shaped = new Map<string, Mesh>(), ids = new WeakMap<THREE.BufferGeometry, number>();
  let counted = 0;
  const idOf = (geometry: THREE.BufferGeometry): number => { const known = ids.get(geometry); if (known === undefined) ids.set(geometry, ++counted); return known ?? counted; };
  const solidOf = (meshes: THREE.Mesh[], box: THREE.Box3, geomId: string): Solid => {
    shapes.set(geomId, () => shapeOf(meshes.filter(drawnOn).map(mesh => mesh.geometry)));
    return { meshes, box, geomId };
  };
  const solidsOf = (entry: BuilderRegistryEntry): Solid[] => {
    const known = solids.get(entry);
    if (known?.of === entry.meshes.length) return known.list;
    const together = new Map<string, THREE.Mesh[]>(), list: Solid[] = [];
    for (const mesh of entry.meshes) if (geometryBox(mesh.geometry)) pushTo(together, [mesh.userData.narrationSourceKey, ...(mesh.userData.seat as THREE.Vector3)].join(), mesh);
    for (const meshes of together.values()) {
      const box = new THREE.Box3();
      for (const { geometry } of meshes) box.union(geometryBox(geometry) as THREE.Box3);
      list.push(solidOf(meshes, box, meshes.map(({ geometry }) => idOf(geometry)).join('+')));
    }
    solids.set(entry, { of: entry.meshes.length, list });
    return list;
  };
  const bent = (entry: BuilderRegistryEntry): Solid[] => entry.meshes.flatMap(mesh => {
    const { geometry } = mesh, position = geometry.getAttribute('position'), box = geometryBox(geometry);
    if (!drawnOn(mesh) || !position?.count) return box && mesh.visible ? [{ meshes: [mesh], box, geomId: '' }] : [];
    const shape = shapeOf([geometry]), geomId = 'drawn-' + sha256(Buffer.from(shape.tris.buffer));
    if (!shaped.has(geomId)) shaped.set(geomId, shape);
    return [{ meshes: [mesh], box: new THREE.Box3(new THREE.Vector3(...shape.min), new THREE.Vector3(...shape.max)), geomId }];
  });

  const placed = new THREE.Matrix4(), inverse = new THREE.Matrix4(), toModel = new THREE.Matrix4();
  const placementOf = (key: string): MeshPlacements | null => {
    const entry = MODEL_STATE.registry.get(key), meshes: MeshPlacements['meshes'] = [], aimed: Vec3[][] = [], beside: Vec3[][] = [], low: Vec3 = [Infinity, Infinity, Infinity], high: Vec3 = [-Infinity, -Infinity, -Infinity];
    if (!entry?.meshes.some(mesh => mesh.visible && mesh.parent)) return null;
    for (const { meshes: [lead], box: { min, max }, geomId } of entry.smartObject ? bent(entry) : solidsOf(entry)) {
      if (!lead?.visible || !lead.parent || !Number.isFinite(max.x - min.x)) continue;
      lead.updateWorldMatrix(lead.parent !== cell, false);
      const m = placed.copy(lead.matrixWorld).premultiply(toModel).toArray(), points: Vec3[] = [];
      if (geomId) meshes.push({ geomId, matrix: m, inverse: inverse.copy(placed).invert().toArray() });
      for (let c = 0; c < 8; c++) {
        const x = c & 1 ? max.x : min.x, y = c & 2 ? max.y : min.y, z = c & 4 ? max.z : min.z, corner: Vec3 = [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
        points.push(corner);
        for (const a of [0, 1, 2] as const) { if (corner[a] < low[a]) low[a] = corner[a]; if (corner[a] > high[a]) high[a] = corner[a]; }
      }
      (lead.userData.noFrame ? beside : aimed).push(points);
    }
    return aimed.length || beside.length ? { box: [low, high], meshes, solids: aimed.length ? aimed : beside } : null;
  };
  let still: { page: BuildPage; build: string; places: Map<string, MeshPlacements> } | null = null;
  const placementsAt = (code: string, index: number, at: number, keys?: readonly string[]): Map<string, MeshPlacements> => {
    const page = pageOf(code, index), same = still?.page === page && still.build === code ? still.places : null;
    if (!page) return new Map<string, MeshPlacements>();
    enter(code);
    fresh(page);
    setCursor('cur', page.index);
    const shown = showPage(page.index, at), out = new Map(keys ? [] : same);
    cell.updateWorldMatrix(true, false);
    toModel.copy(cell.matrixWorld).invert();
    for (const key of keys ? new Set(keys) : same ? new Set(shown?.moving.flatMap(({ key: own, smart }) => [own, ...(smart ? turnedBy(smart.instance) : [])])) : MODEL_STATE.registry.keys()) {
      const place = placementOf(key);
      if (place) out.set(key, place); else out.delete(key);
    }
    if (!keys && !same) still = { page, build: code, places: out };
    return out;
  };

  const thingsOf = (page: BuildPage): Thing[] => {
    const cartOf = (key: string): string => page.movesOf(key).find(move => move.cart)?.cart ?? key, span = spanOf(page);
    return unitsOf(page, page.moving).flatMap(({ keys, win: [from, to] }) => {
      const carts = new Map<string, string[]>();
      for (const key of keys) pushTo(carts, cartOf(key), key);
      return [...carts.values()].map(own => ({ keys: own, from: from / span, to: to / span }));
    });
  };
  const movingAt = (page: BuildPage | null): string[] => [...new Set(page?.moving)].sort();

  return {
    builds: boot.byCode, codes: () => [...codes], steps: () => published.map(page => ({ key: page.id, title: page.title, stage: itemAt(boot.guide.stages, page.stage).label, follows: page.follows === true, rests: page.rests })),
    admits: (code, index) => pageOf(code, index) !== null, measurable, name: key => MODEL_STATE.registry.get(key)?.name ?? key, stop: stopAt, covers, picture, placements: placementsAt,
    path: code => open(code).pages.flatMap(page => { const stop = stopAt(code, indexOf.get(page.id) ?? -1); return stop && stop.distance > 0 ? [stop] : []; }),
    previous: (code, index) => open(code).pages.map(page => indexOf.get(page.id) ?? -1).filter(at => at < index).at(-1) ?? null,
    moving: (code, index) => movingAt(pageOf(code, index)),
    things: (code, index) => { enter(code); const page = pageOf(code, index); return page ? thingsOf(page) : []; },
    scene(code, index) {
      const page = pageOf(code, index);
      return page ? { start: [...page.opens].sort(), finish: [...page.shows].sort(), moving: movingAt(page) } : { start: [], finish: [], moving: [] };
    },
    motionKey(code, index) {
      const page = pageOf(code, index);
      return page && chosen(page, code, 'motion');
    },
    mesh: geomId => model.boxesOnly ? null : shaped.get(geomId) ?? (shapes.has(geomId) ? into(shaped, geomId, shapes.get(geomId) as () => Mesh) : null),
    close() {
      boot.clearBuild();
      stops.clear();
      Object.assign(ST, saved);
    },
  };
}

function shapeOf(geometries: readonly THREE.BufferGeometry[]): Mesh {
  const all: number[] = [], min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { attributes: { position }, index, drawRange } of geometries) for (let i = drawRange.start || 0, to = Math.min(i + drawRange.count, index?.count ?? position?.count ?? 0); i < to; i++) {
    const at = index ? index.getX(i) : i;
    for (const a of [0, 1, 2] as const) {
      const v = position?.getComponent(at, a) ?? 0;
      all.push(v);
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  const corners = Float64Array.from(all), once = facesOnce(corners, Int32Array.from({ length: corners.length / 3 }, (_, i) => i)), tris = once.length * 3 === corners.length ? corners : new Float64Array(once.length * 3);
  if (tris !== corners) once.forEach((from, i) => { tris.set(corners.subarray(from * 3, from * 3 + 3), i * 3); });
  return { tris, min, max };
}
