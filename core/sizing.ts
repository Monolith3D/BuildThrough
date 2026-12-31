import * as THREE from 'three';
import type { Build, BuildProject } from './build-projects.js';
import type { DatasetRow } from './datasets.js';
import { bundleLacksData, fetchData } from './data-transport.js';
import { invalidate } from './instance.js';
import { geometryBox } from './meshlib.js';
import { isPhaseSurfaceAvailable } from './phase-surfaces.js';
import { effectiveMatrixMm } from './placement.js';
import { loadSitePlugins, type PluginContext } from './project-plugins.js';
import { recipeSizer } from './recipe-sizer.js';
import type { Box3 } from './size-recipe.js';
import type { BuilderRegistryEntry } from './state.js';
import { MODEL_STATE } from './state-model.js';
import type { PlanarTravel } from './configure-travel.js';

export type Size = Readonly<Record<string, number>>;
export interface Drawing { write(): string; undo(): void; travel?: PlanarTravel }
export interface Sized {
  readonly quantities?: ReadonlyMap<string, number>;
  readonly key: string;
  readonly outline?: Box3;
  boxOf(part: string, asLoaded: Box3): Box3;
  shapeOf?(part: string): string | null;
  draw(): Drawing;
}
export interface Sizer<Doc = unknown> {
  readonly file: string;
  readonly onPages: boolean;
  readonly calculatesShapes?: boolean;
  shapes?(doc: Doc): Iterable<string>;
  problems(doc: unknown): string[];
  at(doc: Doc, of: PluginContext, interactive?: boolean): Sized | null;
}
export interface ProjectSizes { readonly sizer: Sizer; readonly doc: unknown; readonly failure?: Error }
export type View = 'configure' | 'pages' | 'picture';

const sizers = new Map<string, Sizer>([[recipeSizer.file, recipeSizer]]);
export const registerSizer = (sizer: Sizer): void => { sizers.set(sizer.file, sizer); };
export const sizerFor = (file: string | undefined): Sizer | null => (file ? sizers.get(file) ?? null : null);

export async function readSizes({ base, sizes = '' }: Pick<DatasetRow, 'base' | 'sizes'>): Promise<ProjectSizes | null> {
  if (sizes) await loadSitePlugins();
  const sizer = sizerFor(sizes);
  if (!sizer) return null;
  const path = base.replace(/\/?$/, '/') + sizes;
  try {
    const response = bundleLacksData(path) ? null : await fetchData(path);
    if (!response || response.status === 404) return { sizer, doc: null };
    if (!response.ok) throw new Error('HTTP ' + String(response.status));
    const doc: unknown = await response.json(), problems = sizer.problems(doc);
    if (problems.length) throw new Error(problems.join('; '));
    return { sizer, doc };
  } catch (error) {
    console.warn('[sizing] ' + path + ' could not be read', error);
    return { sizer, doc: null, failure: error as Error };
  }
}

export const SIZE_UNAVAILABLE_NOTICE = 'This size cannot be shown yet. The guide shows its standard size.';
export const sizeUndrawn = ({ projects, size }: Build): boolean =>
  projects.some(({ ds, matrix, sizes }) => !!ds?.sizes && !sizes?.doc && !!matrix?.dimensions?.some(own => (size[own.id] ?? own.default) !== own.default));

export function atSize(build: Build, project: BuildProject, view: View): Sized | null {
  const { sizes, role } = project;
  if (!sizes?.doc || !(sizes.sizer.onPages || view === 'configure' || (view === 'pages' && role !== 'guide'))) return null;
  return sizes.sizer.at(sizes.doc, { build, project }, view === 'configure' && isPhaseSurfaceAvailable('builder.configure-travel', project.id));
}

export function boxAround(shapes: readonly (readonly [THREE.BufferGeometry, THREE.Matrix4])[]): Box3 | null {
  const box = new THREE.Box3();
  for (const [shape, at] of shapes) {
    const own = geometryBox(shape);
    if (own) box.union(own.clone().applyMatrix4(at));
  }
  return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
}
const seatOf = (entry: BuilderRegistryEntry): THREE.Matrix4 => new THREE.Matrix4().fromArray(effectiveMatrixMm(entry)).transpose();
export function boxAsLoaded(entry: BuilderRegistryEntry): Box3 | null {
  if (!entry.shapes?.length) return null;
  const at = seatOf(entry);
  return boxAround(entry.shapes.map(shape => [shape, at]));
}

export function spotAtSize({ registry }: BuildProject, sized: Sized | null): (part: string, point: readonly number[]) => number[] | null {
  return (part, point) => {
    const entry = registry.get(part);
    if (!entry || !Array.isArray(entry.m)) return null;
    const was = boxAsLoaded(entry) ?? { min: [0, 0, 0], max: [0, 0, 0] }, now = sized?.boxOf(part.replace(/^occ\|/, ''), was), at = new THREE.Vector3().fromArray(point).applyMatrix4(seatOf(entry)).toArray();
    return now ? at.map((v, i) => v + ((now.min[i] as number) + (now.max[i] as number) - (was.min[i] as number) - (was.max[i] as number)) / 2) : at;
  };
}

export function grownAtSize({ registry }: BuildProject, sized: Sized | null): ((part: string) => Box3 | null) | undefined {
  return sized?.key ? part => {
    const entry = registry.get(part), was = entry && boxAsLoaded(entry) || { min: [0, 0, 0], max: [0, 0, 0] }, now = entry && sized.boxOf(part.replace(/^occ\|/, ''), was);
    return now ? { min: now.min.map((v, i) => v - (was.min[i] as number)), max: now.max.map((v, i) => v - (was.max[i] as number)) } as Box3 : null;
  } : undefined;
}

const drawn = new Map<string, { key: string; registry: BuildProject['registry']; doc: unknown; arrived: number | undefined; drawing: Drawing }>();
let revision = 0, boxKey = '';
export const sizesRevision = (): number => revision;
export const sizedBoxKey = (): string => boxKey;
export const travelOf = (id: string): PlanarTravel | undefined => drawn.get(id)?.drawing.travel;
export function drawSizes(build: Build, view: View): void {
  const wanted = new Map(build.projects.flatMap(project => { const sized = atSize(build, project, view); return sized?.key ? [[project.id, { sized, key: sized.key, registry: project.registry, doc: project.sizes?.doc, arrived: MODEL_STATE.arrivals }] as const] : []; }));
  const changed = () => { revision++; invalidate(); };
  for (const [id, was] of drawn) {
    const now = wanted.get(id);
    if (now && now.key === was.key && now.registry === was.registry && now.doc === was.doc && now.arrived === was.arrived) continue;
    was.drawing.undo();
    drawn.delete(id);
    changed();
  }
  for (const [id, { sized, ...now }] of wanted) if (!drawn.has(id)) {
    drawn.set(id, { ...now, drawing: sized.draw() });
    changed();
  }
  boxKey = [...drawn.values()].map(({ drawing }) => drawing.write()).join(';');
}
