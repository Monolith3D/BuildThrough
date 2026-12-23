import fs from 'node:fs';
import path from 'node:path';
import { builderImport, builderThreeUrl, loadCore } from './studio_checkout.ts';
import { ensureNodePluginsLoaded } from '../plugin_runtime.ts';
import { projectFolder } from '../dataset_documents.ts';
import { manifestParts as listManifestParts } from '../json_value.ts';
import { DERIVED_DIR, folderName } from '../project_files.ts';
import { at as itemAt } from '../checked.ts';
import { FOV_DEGREES, ISO, REFERENCE_TAN_HALF_V, dot, norm, rotate, sub, unit, unrotate, type Vec3 } from './camera_frame.ts';
import type { BufferGeometry } from 'three';
import type { BuildPage, PageView } from '../../core/guide.ts';
import { into, pushTo } from '../joins/util.ts';
export { ISO, dot, norm, rotate, sub, unit, unrotate };
export type { Vec3 };

type Json = Record<string, unknown>;
export type Quat = [number, number, number, number];
export type CameraProjection = 'perspective' | 'orthographic';
export interface CameraStop {
  index: number;
  key: string;
  title: string;
  stageId: string;
  arrival: 'bridge' | 'stage-cut' | 'chain-cut';
  bridgeMs: number;
  world: Quat;
  view: { r: Quat; z: number; f: boolean } | null;
  projection?: CameraProjection;
  target: Vec3;
  eye: Vec3;
  distance: number;
  frameHeight: number;
  focus: readonly string[];
  unmeasured: readonly string[];
  visibleStart: readonly string[];
  visibleFinish: readonly string[];
}
export interface MeshPlacements {
  box: [Vec3, Vec3];
  meshes: { geomId: string; matrix: number[]; inverse: number[] }[];
  solids: Vec3[][]
}
export interface CameraRig {
  codes(): string[];
  steps(): { key: string; title: string; stage: string; follows: boolean }[];
  admits(code: string, index: number): boolean;
  path(code: string): CameraStop[];
  stop(code: string, index: number, override?: { view: PageView }): CameraStop | null;
  neighbours(code: string, index: number): { prev: number | null; next: number | null };
  measurable(key: string): boolean;
  moving(code: string, index: number): string[];
  scene(code: string, index: number): { start: string[]; finish: string[]; moving: string[] };
  motionKey(code: string, index: number): string | null;
  placements(code: string, index: number, at: number, keys?: readonly string[]): Map<string, MeshPlacements>;
  close(): void;
}

export async function cameraRig(codeRoot: string, dataRoot: string, project: string, document: Json, onRead?: (file: string) => void): Promise<CameraRig> {
  const [{ bootHeadlessBuilder }, THREE, core] = await Promise.all([
    builderImport<typeof import('./headless_builder.ts')>('server/frames/headless_builder.ts', codeRoot),
    import(builderThreeUrl(codeRoot)) as Promise<typeof import('three')>,
    loadCore(codeRoot, ['state.js', 'state-model.js', 'state-guide.js', 'state-cursor.js', 'state-surfaces.js', 'state-player.js', 'guide.js', 'consumer-fit.js', 'orient-apply.js', 'page-player.js', 'placement.js']),
  ]);
  const [{ ST }, { MODEL_STATE }, { GUIDE_STATE }, { setCursor }, { setSurfaces }, { setPlayer }, { BuildPage: Page, readList }, { pageFraming }, { applyPageView }, { showPage }, { effectiveMatrixMm }] = core;

  Object.assign(globalThis, { location: (globalThis as { location?: unknown }).location ?? { search: '?builder=1', pathname: '/builder.html' } });
  await ensureNodePluginsLoaded({ builderRoot: codeRoot });
  const boot = bootHeadlessBuilder(project, { sequenceDoc: document, root: dataRoot, projectDir: projectFolder(dataRoot, project), ...(onRead ? { onRead } : {}) });
  const saved = { camera: ST.camera, cameraP: ST.cameraP, pivot: ST.pivot, spreadRoot: ST.spreadRoot, fitAspect: ST.fitAspect, coverRender: ST.coverRender, controls: ST.controls, canvas: ST.canvas, fitPass: ST.fitPass };
  const camera = new THREE.PerspectiveCamera(FOV_DEGREES, 4 / 3, 0.1, 8000), pivot = new THREE.Group(), spreadRoot = new THREE.Group();
  pivot.rotation.x = -Math.PI / 2;
  pivot.add(spreadRoot);
  Object.assign(ST, { camera, cameraP: camera, fitAspect: 4 / 3, coverRender: false, pivot, spreadRoot, fitPass: false, canvas: { clientWidth: 960, clientHeight: 720 }, controls: { target: new THREE.Vector3(), update() { return; } } });
  setSurfaces('configOn', false);
  setPlayer('unison', null);

  const bboxFile = path.join(projectFolder(dataRoot, project), DERIVED_DIR, folderName('boundingBoxes'));
  const boxGeometry = new Map<string, BufferGeometry>(), geometryIds = new Map<unknown, string>();
  onRead?.(bboxFile);
  if (fs.existsSync(bboxFile)) {
    const parsed = JSON.parse(fs.readFileSync(bboxFile, 'utf8')) as { geometries?: Record<string, { bounds?: number[][] }> };
    for (const [id, { bounds: b }] of Object.entries(parsed.geometries ?? {})) {
      const coords = Array.isArray(b) && b.length === 2 ? [...(b[0] ?? []).slice(0, 3), ...(b[1] ?? []).slice(0, 3)] : [];
      if (coords.length !== 6 || !coords.every(v => typeof v === 'number' && Number.isFinite(v))) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
      geometry.computeBoundingBox();
      boxGeometry.set(id, geometry);
      if (geometry.boundingBox) geometryIds.set(geometry.boundingBox, id);
    }
  }
  const matrix = new THREE.Matrix4();
  type ManifestPartEntry = NonNullable<typeof boot.manifest[string]['parts']>[number];
  const manifestParts = new Map<string, ManifestPartEntry>();
  for (const part of listManifestParts(boot.manifest) as unknown as ManifestPartEntry[]) if (part.occId && !manifestParts.has(String(part.occId))) manifestParts.set(String(part.occId), part);
  for (const entry of MODEL_STATE.registry.values()) {
    const part = manifestParts.get(String(entry.occId || '')), geometry = boxGeometry.get(String(entry.geomId || ''));
    if (!part || !geometry || !Array.isArray(part.m) || part.m.length !== 16) continue;
    matrix.fromArray(effectiveMatrixMm(part)).transpose();
    for (const mesh of entry.meshes) {
      mesh.geometry = geometry;
      matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
      mesh.userData.seat = mesh.position.clone();
    }
  }
  const cell = MODEL_STATE.cells[0]?.group;
  if (!cell) throw new Error('the ' + project + ' model has no parts');
  spreadRoot.add(cell);
  boot.clearBuild();
  pivot.updateMatrixWorld(true);

  const published = boot.guide.pages, codes = boot.configs.map(config => boot.codeOf(config));
  const enter = (code: string): NonNullable<typeof GUIDE_STATE.OPEN> => {
    boot.applyCode(code);
    if (!GUIDE_STATE.OPEN) throw new Error('the ' + project + ' guide did not open');
    return GUIDE_STATE.OPEN;
  };
  const pageOf = (code: string, index: number): BuildPage | null => enter(code).find(published[index]?.id ?? '');
  const indexOf = new Map(published.map((page, index) => [page.id, index]));
  const drawn = new Set(boot.guide.drawn.map(object => object.key)), partNames = boot.guide.parts.map(entry => typeof entry === 'string' ? entry : entry[0]), placesOf = new Map<string, number[]>();
  for (const [at, name] of partNames.entries()) pushTo(placesOf, name, at);
  interface Member { at: number; own: boolean; peers: number[] }
  const movingLists = new Map<number, Member[]>(), membersOf = ({ page }: BuildPage): Member[] => {
    const shown = new Set(readList(boot.guide.lists[page.shows] ?? []));
    return readList(boot.guide.lists[page.moving] ?? []).map(at => {
      const name = partNames[at] ?? '';
      return { at, own: drawn.has(name), peers: (MODEL_STATE.OCCURRENCE_SLOTS.get(name) ?? []).flatMap(peer => (placesOf.get(peer) ?? []).filter(other => shown.has(other))) };
    });
  };
  const movingAt = (page: BuildPage | null): string[] => [...new Set(page?.moving)].sort();
  const measurable = (key: string): boolean => !!MODEL_STATE.registry.get(key)?.meshes.some(mesh => !!mesh.geometry.getAttribute('position'));

  const stops = new Map<string, CameraStop>();
  const ownStop = (code: string, index: number, view?: PageView): CameraStop | null => {
    const own = pageOf(code, index), id = `${code}|${index}`, known = view ? undefined : stops.get(id);
    if (!own || known) return known ?? null;
    const pages = own.guide.pages as BuildPage[], page = view ? new Page(own.guide, { ...own.page, view }, own.index) : own;
    pages[own.index] = page;
    try {
      setCursor('cur', page.index);
      setCursor('t', 0);
      applyPageView();
      pivot.updateMatrixWorld(true);
      const turn = cell.getWorldQuaternion(new THREE.Quaternion()), toModel = cell.matrixWorld.clone().invert(), framing = pageFraming(page.index), shown = page.view();
      const local = (point: InstanceType<typeof THREE.Vector3>): Vec3 => point.clone().applyMatrix4(toModel).toArray();
      const start = [...page.opens].sort(), finish = [...page.shows].sort(), only = page.focus(), focus = only ? [...only].sort() : [...new Set([...start, ...finish])].sort();
      const framed = focus.some(measurable) ? framing : null, distance = framed ? framed.pos.distanceTo(framed.target) : 0;
      const before = pages[page.index - 1], sameStage = before?.stage === page.stage, arrival = !sameStage ? 'stage-cut' : page.follows ? 'chain-cut' : 'bridge';
      const stop: CameraStop = {
        index, key: page.id, title: page.title, stageId: page.stage.id, arrival, bridgeMs: arrival === 'bridge' ? page.lead : 0, world: turn.toArray(),
        view: shown ? { r: shown.r, z: shown.z ?? 1, f: !!shown.f } : null, projection: shown?.projection ?? 'perspective', target: framed ? local(framed.target) : [0, 0, 0], eye: framed ? local(framed.pos) : [0, 0, 0],
        distance, frameHeight: 2 * distance * REFERENCE_TAN_HALF_V, focus, unmeasured: focus.filter(key => !measurable(key)), visibleStart: start, visibleFinish: finish,
      };
      if (!view) stops.set(id, stop);
      return stop;
    } finally { pages[own.index] = own; }
  };
  const stopAt = (code: string, index: number, override?: { view: PageView }): CameraStop | null => {
    const stop = ownStop(code, index, override?.view), page = pageOf(code, index);
    if (!stop || !page || stop.arrival !== 'chain-cut' || override || page.page.keyed) return stop;
    const before = stopAt(code, indexOf.get(page.guide.pages[page.index - 1]?.id ?? '') ?? -1);
    return before ? { ...stop, world: before.world, view: before.view, ...(before.projection ? { projection: before.projection } : {}), target: before.target, eye: before.eye, distance: before.distance, frameHeight: before.frameHeight } : stop;
  };

  const placementsAt = (code: string, index: number, at: number, keys?: readonly string[]): Map<string, MeshPlacements> => {
    const out = new Map<string, MeshPlacements>(), page = pageOf(code, index), was = ST.fitPass;
    if (!page) return out;
    setCursor('cur', page.index);
    ST.fitPass = true;
    try {
      showPage(page.index, at);
      cell.updateWorldMatrix(true, false);
      const toModel = cell.matrixWorld.clone().invert(), placed = new THREE.Matrix4(), inverse = new THREE.Matrix4();
      for (const key of keys ? new Set(keys) : MODEL_STATE.registry.keys()) {
        const meshes: MeshPlacements['meshes'] = [], solids: Vec3[][] = [], low: Vec3 = [Infinity, Infinity, Infinity], high: Vec3 = [-Infinity, -Infinity, -Infinity];
        for (const mesh of MODEL_STATE.registry.get(key)?.meshes ?? []) {
          const box = mesh.geometry.boundingBox;
          if (!mesh.visible || !mesh.parent || !box) continue;
          mesh.updateWorldMatrix(mesh.parent !== cell, false);
          const { elements: m } = placed.copy(mesh.matrixWorld).premultiply(toModel), geomId = geometryIds.get(box), solid: Vec3[] = [];
          if (geomId !== undefined) meshes.push({ geomId, matrix: placed.toArray(), inverse: inverse.copy(placed).invert().toArray() });
          for (let c = 0; c < 8; c++) {
            const x = c & 1 ? box.max.x : box.min.x, y = c & 2 ? box.max.y : box.min.y, z = c & 4 ? box.max.z : box.min.z;
            const corner = [0, 1, 2].map(a => itemAt(m, a) * x + itemAt(m, a + 4) * y + itemAt(m, a + 8) * z + itemAt(m, a + 12)) as Vec3;
            if (!corner.every(Number.isFinite)) continue;
            solid.push(corner);
            for (const a of [0, 1, 2] as const) { low[a] = Math.min(low[a], corner[a]); high[a] = Math.max(high[a], corner[a]); }
          }
          if (solid.length) solids.push(solid);
        }
        if (solids.length) out.set(key, { box: [low, high], meshes, solids });
      }
    } finally { ST.fitPass = was; }
    return out;
  };

  return {
    codes: () => [...codes], steps: () => published.map(page => ({ key: page.id, title: page.title, stage: itemAt(boot.guide.stages, page.stage).label, follows: page.follows === true })),
    admits: (code, index) => pageOf(code, index) !== null, measurable, stop: stopAt, placements: placementsAt,
    path: code => enter(code).pages.flatMap(page => { const stop = stopAt(code, indexOf.get(page.id) ?? -1); return stop && stop.distance > 0 ? [stop] : []; }),
    neighbours(code, index) {
      const { pages } = enter(code), places = pages.map(page => indexOf.get(page.id) ?? -1);
      return { prev: places.filter(at => at < index).at(-1) ?? null, next: places.find(at => at > index) ?? null };
    },
    moving: (code, index) => movingAt(pageOf(code, index)),
    scene(code, index) {
      const page = pageOf(code, index);
      return page ? { start: [...page.opens].sort(), finish: [...page.shows].sort(), moving: movingAt(page) } : { start: [], finish: [], moving: [] };
    },
    motionKey(code, index) {
      const page = pageOf(code, index);
      if (!page) return null;
      const gone: number[] = [], beside: number[] = [];
      for (const { at, own, peers } of into(movingLists, index, () => membersOf(page))) {
        if (page.guide.part(at) === null) gone.push(at);
        else if (own) return null;
        else for (const peer of peers) if (page.guide.part(peer) !== null) beside.push(peer);
      }
      return `${gone.join()}|${beside.join()}`;
    },
    close() {
      boot.clearBuild();
      stops.clear();
      Object.assign(ST, saved);
    },
  };
}
