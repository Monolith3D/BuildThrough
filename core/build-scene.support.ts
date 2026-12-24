import type { Mesh } from 'three';
import type { BomDocument } from './bom.js';
import type { BuildProject, LoadedProject } from './build-projects.js';
import type { DatasetRow } from './datasets.js';
import type { Vec } from './guide.js';
import type { MatrixDocument } from './matrix-document.js';
import type { PairMatrix } from './pairs.js';
import type { SizeRecipe } from './size-recipe.js';
import type { Sizer } from './sizing.js';
import type { BuilderRegistryEntry } from './state.js';
import { datasetRow, listGuide, loadedProject, type DeepPartial } from './state-doubles.support.ts';

const THREE = await import('three');
const { combinedMatrix, currentBuild, setPartners, stageBuild } = await import('./build-projects.js');
const { standsOf } = await import('./build-scene.js');
const { buildSpecFromMatrix } = await import('./build-resolve.js');
const { setBuildState } = await import('./boot.js');
const { must } = await import('./checked.js');
const { applyCanonicalConfigureState } = await import('./configure-state.js');
const { defCfg } = await import('./config-resolve.js');
const { setPartNames } = await import('./part-names.js');
const { registerGeneratorPlugin } = await import('./project-plugins.js');
const { setPairs } = await import('./project-selector.js');
const { recipeSizer } = await import('./recipe-sizer.js');
const { ST } = await import('./state.js');
const { setAuthored } = await import('./state-authored.js');
const { setBuilderDocs } = await import('./state-builder-docs.js');
const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
const { setGuide } = await import('./state-guide.js');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { setProject } = await import('./state-project.js');
const { setSurfaces } = await import('./state-surfaces.js');

export interface Side extends Partial<Pick<LoadedProject, 'bom' | 'guide' | 'partNames' | 'sizes' | 'geometryMeta' | 'manifest' | 'drawnByGuide' | 'fixed'>> {
  matrix: MatrixDocument;
  boxes?: Record<string, [min: Vec, max: Vec]>;
  paths?: Record<string, string>;
  hidden?: string[];
  unlisted?: string[];
  choices?: Record<string, string>;
  ds?: DeepPartial<Omit<DatasetRow, 'generated'>> & { generated?: string };
}
export interface World { sides: Record<string, Side>; pairs: PairMatrix[]; size?: Record<string, number> }

export const tree = (axes: Record<string, string[]>, occurrences: string[], more: Partial<MatrixDocument> = {}): MatrixDocument => ({
  version: 1, sections: [{ id: 'all', label: 'All' }], axes: Object.entries(axes).map(([id, codes]) => ({ id, label: id, values: codes.map(code => ({ code, label: code })) })),
  rows: [{ id: 'parts', name: 'Parts', section: 'all', cells: {}, occurrences }], ...more,
});
export const billOf = (parts: Record<string, string>, rules: object = {}): BomDocument => ({
  schemaVersion: 2, data: [...new Set(Object.values(parts))].map(name => ({ name, componentId: name, category: 'bought' })),
  occurrences: Object.fromEntries(Object.entries(parts).map(([id, name]) => [id, { item: name, unit: id }])), rules,
});

export function boxPart(id: string, [min, max]: [min: Vec, max: Vec]): Mesh {
  const low = new THREE.Vector3(...min), high = new THREE.Vector3(...max), size = high.clone().sub(low), mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), new THREE.MeshStandardMaterial());
  mesh.position.copy(low.add(high).multiplyScalar(0.5));
  mesh.userData = { partKey: 'occ|' + id, cellVi: 0, seat: mesh.position.clone() };
  return mesh;
}
export const matrixAt = ([min, max]: [min: Vec, max: Vec], per = 1): number[] => [1, 0, 0, (min[0] + max[0]) / 2 / per, 0, 1, 0, (min[1] + max[1]) / 2 / per, 0, 0, 1, (min[2] + max[2]) / 2 / per, 0, 0, 0, 1];

export function openBuild(guide: string, { sides, pairs, size = {} }: World): (id: string) => BuildProject {
  ST.spreadRoot = new THREE.Group();
  ST.pivot = new THREE.Group();
  ST.pivot.add(ST.spreadRoot);
  ST._m4 = new THREE.Matrix4();
  setModel('BUILD', null);
  setModel('OCCURRENCE_SLOT_REP', new Map());
  setGuide('OPEN', null);
  setSurfaces('configOn', false);
  setSurfaces('introScene', false);
  setMatrix('MAT', null);
  const partners = Object.entries(sides).flatMap(([id, { matrix, boxes = {}, paths, hidden = [], unlisted = [], ds: row, bom = null, partNames = null, sizes = null, geometryMeta = {}, manifest = { all: { parts: Object.keys(boxes).map(part => ({ occId: part, comp: part, name: part, path: paths?.[part] ?? id })) } }, ...more }]) => {
    const cell = new THREE.Group(), ds = datasetRow({ id, project: id, base: `p/${id}/`, ...row }), names = (parts: string[]) => parts.map(part => 'occ|' + part);
    const registry: LoadedProject['registry'] = new Map(Object.entries(boxes).map(([part, box]) => {
      const mesh = boxPart(part, box);
      cell.add(mesh);
      return ['occ|' + part, { meshes: [mesh], shapes: [mesh.geometry], name: part, comp: part, occId: part, path: paths?.[part] ?? id, m: matrixAt(box, 10) }];
    })), shown = listGuide({ hidden: [{ parts: names(hidden) }], unlisted: names(unlisted) });
    ST.spreadRoot.add(cell);
    if (id !== guide) return [loadedProject(id, { ds, registry, cell, matrix, guide: shown, bom, partNames, sizes, geometryMeta, manifest, ...more })];
    setProject('projKey', id);
    setProject('dsKey', id);
    setProject('DS', ds);
    setModel('registry', registry);
    setModel('cells', [{ group: cell, root: cell }]);
    setModel('MANIFEST', manifest);
    setBuilderDocs('_deliv', { ...(bom ? { bom } : {}) });
    setPartNames(partNames);
    setAuthored('AUTHORED', { geometryMeta } as never);
    setGuide('GUIDE', shown);
    return [];
  });
  setPairs(pairs);
  setPartners(partners);
  setMatrix('MAT', combinedMatrix(must(sides[guide], guide).matrix));
  setMatrix('SIZES', must(sides[guide], guide).sizes ?? null);
  const field = MATRIX_STATE.MAT?.combination?.field ?? ((name: string) => name.replace(guide + '.', ''));
  setConfiguration('treeCfg', { ...defCfg(), ...Object.fromEntries(Object.entries(sides).flatMap(([id, { choices = {} }]) => Object.entries(choices).map(([axis, code]) => [field(id + '.' + axis), code]))) });
  setConfiguration('cfgSize', { ...size });
  setBuildState(buildSpecFromMatrix(CONFIGURATION_STATE.treeCfg));
  return id => must(stageBuild().projects.find(project => project.id === id), id);
}
/** Which projects of the build find no place, and why. */
export const unplaced = (): string[] => [...standsOf(currentBuild()).lost].map(([id, { message }]) => id + ': ' + message);
export function configure(sized = true): void {
  setSurfaces('configOn', sized);
  applyCanonicalConfigureState();
}
export const beamLength = { id: 'length', label: 'Length', min: 100, max: 200, step: 50, default: 100, surface: 'builder.configure-sizing' };
export const beamSizer: Sizer = {
  surface: beamLength.surface, file: 'beam.json', onPages: false, problems: () => [],
  at: (_doc, { build: { size: { length = 100 } }, project }) => ({
    key: length === 100 ? '' : String(length),
    boxOf: (part, { min, max }) => part === 'beam' ? { min: [min[0] * length / 100, min[1] + length - 100, min[2]], max: [max[0] * length / 100, max[1] + length - 100, max[2]] } : { min, max },
    draw() {
      const { position, scale } = partOf(project, 'beam');
      return { write() { scale.x = length / 100; position.y += length - 100; return String(length); }, undo() { scale.x = 1; position.y -= length - 100; } };
    },
  }),
};
export const beamSizes = { sizer: beamSizer, doc: {} };
export const partOf = ({ registry }: { registry: ReadonlyMap<string, BuilderRegistryEntry> }, id: string): Mesh => must(registry.get('occ|' + id)?.meshes[0], id);
export const parts = (): Mesh[] => { const found: Mesh[] = []; ST.spreadRoot.traverseVisible(node => { if (node instanceof THREE.Mesh) found.push(node as Mesh); }); return found; };

export function drawnFrom(id: string): string[] {
  ST.spreadRoot.updateMatrixWorld(true);
  const all = parts(), home = must(all.find(mesh => mesh.userData.partKey === 'occ|' + id), id).matrixWorld.clone().invert(), round = (n: number) => Math.round(n * 1e3) / 1e3 + 0;
  return all.map(mesh => [mesh.userData.partKey, ...home.clone().multiply(mesh.matrixWorld).toArray().map(round)].join(' ')).sort();
}
export const middleOf = (mesh: Mesh): number[] => { mesh.updateWorldMatrix(true, false); return new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).toArray().map(Math.round); };
export const openRegistry = (): LoadedProject['registry'] => MODEL_STATE.registry;

const width = { id: 'width', label: 'Width', min: 100, max: 400, step: 50, default: 200 };
const wide = (codes: string[], part: string, min: [number, number, number], max: [number, number, number]): Partial<Side> => {
  const each = <T>(value: (code: string) => T) => Object.fromEntries(codes.map(code => [code, value(code)]));
  const recipe: SizeRecipe = {
    format: 'monolith-size-recipe-v1', axis: 'family', families: each(tree => ({ tree, size: { width: 200 } })), parts: each(() => ({ [part]: { x: ['min', 'max'], y: 'min', z: 'min' } })),
    stretch: { box: each(() => ({ min, max })), hold: { x: 'mid', y: 'min', z: 'min' }, grow: { x: { width: 1 } } },
  };
  return { boxes: { [part]: [min, max] }, sizes: { sizer: recipeSizer, doc: recipe } };
};
registerGeneratorPlugin({ id: 'chassis', contributorReferenceBox: ({ build: { size }, project: { config } }) => { const half = Number(size.width) / 2, low = config.family === 'B' ? 20 : 0; return { min: [-half, 60, low], max: [half, 65, low + 40] }; } });
export const everyAlignment = (size: number): World => ({
  size: { width: size },
  sides: {
    chassis: { matrix: tree({ family: ['A', 'B'] }, ['plate'], { dimensions: [width] }), choices: { family: 'B' }, ds: { generated: 'chassis' }, ...wide(['A', 'B'], 'plate', [-100, -50, 0], [100, 50, 10]) },
    clips: { matrix: tree({ opt: ['O'] }, ['left', 'right']), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], right: [[40, 0, 0], [60, 20, 20]] } },
    foot: { matrix: tree({ mount: ['M'] }, ['pad', 'stand']), boxes: { pad: [[0, 0, 0], [10, 20, 30]], stand: [[40, 0, 0], [50, 10, 10]] }, paths: { pad: 'foot:1+pad:1', stand: 'show:1+stand:1' } },
    shell: { matrix: tree({ family: ['X', 'Y'] }, ['panel'], { dimensions: [width] }), choices: { family: 'Y' }, ...wide(['X', 'Y'], 'panel', [-100, 0, 0], [100, 5, 40]) },
  },
  pairs: [
    { projects: ['chassis', 'clips'], rows: [], align: [{ project: 'clips', datum: { occurrences: ['plate'], min: [-50, 100, 0], max: [50, 200, 10], span: 'x' } }] },
    { projects: ['chassis', 'foot'], rows: [], align: [{ project: 'foot', paths: ['foot:1'], origins: [{ at: [0, 0, 30] }], points: [{ at: [{ size: 'width', times: -0.5 }, -50, 0], rotate: [0, 0, 90] }, { at: [{ size: 'width', times: 0.5 }, 50, 0], rotate: [0, 0, -90] }] }] },
    { projects: ['chassis', 'shell'], rows: [], align: [{ project: 'shell', matchBounds: true }] },
  ],
});
export const only = (world: World, ...ids: string[]): World => ({ ...world, sides: Object.fromEntries(ids.map(id => [id, must(world.sides[id], id)])) });
