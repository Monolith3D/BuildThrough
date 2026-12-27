// A small model of boxes and a guide over it that names its parts, for the tests that draw pages. Nothing here is used at runtime.
import type { Group, Mesh } from 'three';
import type { DrawnThing, Guide, GuideBuild, GuideCopy, GuidePage, PageLay, PageMark, PageMove, PageView, Vec } from './guide.js';
import { guideOf, openTestGuide } from './guide.support.ts';
import type { SmartObjectInstance } from './smart-objects.js';

const THREE = await import('three');
const { must } = await import('./checked.js');
const { setPartners } = await import('./build-projects.js');
const { showPage } = await import('./page-player.js');
const { setPairs } = await import('./project-selector.js');
const { registerSmartObjectDriver, syncSmartObjectRegistry } = await import('./smart-objects.js');
const { ST } = await import('./state.js');
const { setCursor } = await import('./state-cursor.js');
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { setMatrix } = await import('./state-matrix.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { setPlayer } = await import('./state-player.js');
const { setProject } = await import('./state-project.js');
const { setSurfaces } = await import('./state-surfaces.js');
const { datasetRow, loadedProject } = await import('./state-doubles.support.ts');

type Named<T> = Omit<T, 'of'> & { parts: string[] };
export interface NamedPage extends Partial<Pick<GuidePage, 'follows' | 'ms' | 'view'>> {
  id: string;
  shows: string[];
  opens?: string[];
  moving?: string[];
  acts?: string[];
  order?: string[][];
  lay?: Named<PageLay>[]; moves?: Named<PageMove>[];
  marks?: Named<PageMark>[];
  focus?: string[];
  cover?: { view?: PageView; focus?: string[] };
  drawn?: [part: string, from: string, to: string, start?: number, ms?: number][];
}
type NamedCopy = Named<Omit<GuideCopy, 'stage' | 'page' | 'standsFor' | 'lay'>> & { page?: number; standsFor?: string[]; lay?: Named<PageLay>[] };

/** One box for each part at its seat, 10 wide, with the camera 100 in front. */
export function model<K extends string>(seats: Record<K, Vec>): Record<K, Mesh> {
  const group = new THREE.Group(), meshes = {} as Record<K, Mesh>;
  setModel('registry', new Map());
  for (const key in seats) {
    const mesh = meshes[key] = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    mesh.position.fromArray(seats[key]);
    mesh.userData = { partKey: key, geometryMeshIndex: 0, seat: mesh.position.clone() };
    group.add(mesh);
    MODEL_STATE.registry.set(key, { meshes: [mesh], name: key, geomId: 'geo_' + key });
  }
  ST.spreadRoot = new THREE.Group();
  ST.spreadRoot.add(group);
  ST.pivot = new THREE.Group();
  ST.fitPass = ST.coverRender = false;
  ST.camera = ST.cameraP = new THREE.PerspectiveCamera(35, 16 / 9, 0.1, 8000);
  ST.camera.position.set(0, 0, 100);
  ST.controls = { target: new THREE.Vector3(), update() { /* the camera has no orbit here */ } } as unknown as typeof ST.controls;
  ST.canvas = { clientWidth: 1600, clientHeight: 900 } as unknown as HTMLCanvasElement;
  setModel('cells', [{ group, root: group }]);
  setModel('BUILD', null);
  setModel('OCCURRENCE_SLOT_REP', new Map());
  setMatrix('MAT', null);
  setPartners([]);
  setSurfaces('configOn', false);
  setSurfaces('introScene', false);
  setPlayer('animOn', true);
  setGuide('GUIDE', null);
  setGuide('OPEN', null);
  return meshes;
}

/** Puts another project beside the guide, whose own parts are seated for it. It is on every page, or only on those with a part it stands in for. */
export function partner(...standsInFor: string[]): Group {
  const cell = new THREE.Group();
  setProject('DS', datasetRow({ id: 'guide' }));
  setProject('projKey', 'guide');
  setPairs([{ projects: ['guide', 'partner'], rows: standsInFor.map(part => ({ target: { project: 'guide', occurrences: [part] }, cells: { pair: { both: 'out' as const } } })), align: [{ project: 'guide' }], assemble: [{ project: 'guide', partner: 'partner' }] }]);
  setPartners([loadedProject('partner', { cell })]);
  return cell;
}

/** Where parts lie when a page opens: where their first moves pick them up. */
const picked = (moves: Named<PageMove>[]): Named<PageLay>[] => [...new Set(moves.flatMap(({ parts }) => parts))].map(part => {
  const own = moves.filter(({ parts }) => parts.includes(part)).sort((a, b) => a.start - b.start), turned = own.find(({ turn }) => turn);
  return { parts: [part], at: own.find(({ from }) => from)?.from ?? [0, 0, 0], ...(turned?.turn && { turn: turned.turn[0] }), ...(turned?.about && { about: turned.about }) };
});

/** Opens a guide whose pages, moves and copies name parts. */
export function open(pages: NamedPage[], { copies = [], ...fields }: Omit<NonNullable<Parameters<typeof guideOf>[1]>, 'copies'> & { copies?: NamedCopy[] } = {}, has?: GuideBuild['has']): Guide {
  const guide = guideOf(pages.map(({ id, shows, opens, moving }) => ({ id, stage: 'Stage', shows, ...(opens && { opens }), ...(moving && { moving }) })), fields);
  const part = (key: string): number => { const at = guide.parts.findIndex(own => (typeof own === 'string' ? own : own[0]) === key); return at < 0 ? guide.parts.push(key) - 1 : at; };
  const list = (keys: readonly string[]): number => guide.lists.push(keys.map(part)) - 1;
  const named = <T extends { parts: string[] }>({ parts, ...rest }: T) => ({ ...rest, of: list(parts) });
  guide.pages.forEach((page, i) => {
    const { follows, ms = 500, view, lay = [], moves, order, marks, acts, focus, cover, drawn } = must(pages[i], 'page');
    Object.assign(page, { ms, lead: 500 }, follows && { follows }, view && { view }, (moves || lay.length > 0) && { lay: [...lay, ...picked(moves ?? [])].map(named) }, moves && { moves: moves.map(named) }, order && { order: order.map(list) }, marks && { marks: marks.map(named) }, acts && { acts: list(acts) }, focus && { focus: list(focus) },
      cover && { cover: { ...(cover.view && { view: cover.view }), ...(cover.focus && { focus: list(cover.focus) }) } }, drawn && { drawn: drawn.map(([key, ...rest]) => [part(key), ...rest]) });
  });
  guide.copies.push(...copies.map(({ lay, standsFor, ...copy }) => ({ page: 0, ...named(copy), ...(lay && { lay: lay.map(named) }), ...(standsFor && { standsFor: list(standsFor) }) })));
  setCursor('cur', 0);
  setCursor('t', 0);
  openTestGuide(guide, has);
  setGuide('guideRev', (GUIDE_STATE.guideRev || 0) + 1);
  return guide;
}

export const thing = (id: string, initialState: string, more: Partial<DrawnThing> = {}): DrawnThing => ({ key: 'belt|' + id, id, kind: 'belt', descriptor: 'belt', initialState, ...more });
/** Draws the things of the open guide with one instance for each. */
export function draw(create: (record: DrawnThing) => SmartObjectInstance): void {
  registerSmartObjectDriver('belt', { create: ({ record }) => create(record) });
  syncSmartObjectRegistry();
}

/** Where a part is and how it is turned, on the page as it is drawn now. */
export const pose = ({ position, quaternion }: Mesh): number[] => [...position.toArray(), ...quaternion.toArray()].map(n => Math.round(n * 1e6) / 1e6 + 0);
/** The poses of parts on page `index` at `progress`. */
export const at = (index: number, progress: number, ...meshes: Mesh[]): number[][] => { showPage(index, progress); return meshes.map(pose); };
