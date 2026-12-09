import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import path from 'node:path';
import * as native from './solidcraft.ts';
import type { Project, Sample } from './project.ts';
import type { Pose } from './operations.ts';
import type { FrameRotation } from './working.ts';
import type { Vec3 } from './vec.ts';
export type { BuildGeometry, Catalog, DistanceBound, SolidRef, SourceTurn } from './solidcraft.ts';
export { GeometryUnavailable, ReadsWorkerGone, remainingMs } from './solidcraft.ts';

export interface GeometryMover {
  readonly alive: boolean
  sourcePoses(poses: Map<string, Pose>): Record<string, number[]>
  measure(poses: Map<string, Pose>, pairs: [string, string][], deadline?: number): Promise<Map<string, number>>
  reset(deadline?: number): Promise<void>
}
type Hinge = { axis: Vec3; origin: Vec3 } | null;
export interface GeometryScene {
  g: native.BuildGeometry
  mover(hinge: Hinge, rotations: Map<string, FrameRotation> | undefined, parts: Iterable<string>): GeometryMover
}
export interface GeometryLane { id: number; state: Record<string, unknown> }
type Placements = Record<string, number[]>;
export type GeometryReadQuery =
  | { distance: true; pairs: [string, string][]; poses: Placements; exact: boolean }
  | { nearby: true; part: string; others: string[]; within: number; poses: Placements }
  | { cast: true; movers: string[]; others: string[]; legs?: number[][]; paths?: number[][][]; poses: Placements; touch: number; all: boolean; seatedFit?: boolean }
  | { features: true; part: string; region?: number[] }
  | { section: true; parts: string[]; poses: Placements; origin: number[]; normal: number[]; u: number[]; simplify: number; clip?: number[] }
  | { brep: true; part: string; other?: string; poses: Placements; touch: number; region?: number[] }
  | { rest: true; parts: string[]; poses: Placements; dirs: number[][]; tol: number; band: number };
export type GeometryReadRequest =
  | (GeometryReadQuery & { key: string })
  | { load: true; key: string; source: string; named?: Record<string, string[]>; occ?: Record<string, string>; local?: Record<string, number[]>; partFrames?: Record<string, number[]> };
export interface GeometryReads {
  readonly generation: number
  readonly pid: number | null
  request(body: GeometryReadRequest, timeoutMs?: number): Promise<Record<string, unknown>>
  close(): void
  kill(): void
}

export interface GeometryEngine {
  readonly name: string
  solidCatalog: typeof native.solidCatalog
  knownCatalog: typeof native.knownCatalog
  buildSources: typeof native.buildSources
  withGeometry<T>(project: Project, sample: Sample, catalog: native.Catalog, work: (scene: GeometryScene) => Promise<T>, deadline?: number): Promise<T>
  mover: (g: native.BuildGeometry, hinge: Hinge, rotations?: Map<string, FrameRotation>) => Pick<GeometryMover, 'sourcePoses'>
  ensureMeshes: typeof native.ensureMeshes
  meshParts: typeof native.meshParts
  toSource: typeof native.toSolidCraft
  pointToSource: typeof native.pointToSolidCraft
  closeSession: typeof native.closeSession
  killSession: typeof native.killSession
  invalidateDesign: typeof native.invalidateDesign
  sessionInfo: typeof native.sessionInfo
  inLane<T>(lane: GeometryLane, work: () => Promise<T>): Promise<T>
  lanesFor(n: number): GeometryLane[]
  laneCount: typeof native.laneCount
  placementBounds: typeof native.placementBounds
  distanceBounds: typeof native.distanceBounds
  distanceCommon: typeof native.distanceCommon
  distanceDepth: typeof native.distanceDepth
  distanceAdvance: typeof native.distanceAdvance
  readonly reads: GeometryReads
}

const defaultEngine: GeometryEngine = {
  name: 'opencascade',
  solidCatalog: native.solidCatalog, knownCatalog: native.knownCatalog, buildSources: native.buildSources,
  withGeometry: (project, sample, catalog, work, deadline) => native.withGeometry(project, sample, catalog, ({ g, solidcraft }) => work({
    g,
    mover: (hinge, rotations, parts) => {
      const mover = new native.Mover(null, g, hinge, rotations);
      const involved = [...parts];
      return {
        get alive() { return !!mover.sc?.alive; },
        sourcePoses: poses => mover.sourcePoses(poses),
        measure: async (poses, pairs, deadline) => {
          if (!process.env['SOLIDCRAFT_CLI']) return native.distanceExact(project, sample, g, pairs, mover.sourcePoses(poses), deadline);
          if (!mover.sc) {
            const sc = await solidcraft(involved);
            const lost = involved.filter(id => !g.occurrence.has(id));
            if (lost.length) throw new native.GeometryUnavailable(`not in the SolidCraft session: ${lost.slice(0, 3).map(id => `${project.occ.get(id)?.name ?? id} (${g.unmappedWhy.get(id) ?? 'unmapped'})`).join(', ')}`);
            mover.sc = sc;
          }
          return native.distances(mover.sc, g, mover.moveCommands(poses), pairs, deadline);
        },
        reset: resetDeadline => mover.reset(resetDeadline),
      };
    },
  }), deadline),
  mover: (g, hinge, rotations) => new native.Mover(null, g, hinge, rotations),
  ensureMeshes: native.ensureMeshes, meshParts: native.meshParts, toSource: native.toSolidCraft, pointToSource: native.pointToSolidCraft,
  closeSession: native.closeSession, killSession: native.killSession, invalidateDesign: native.invalidateDesign,
  sessionInfo: native.sessionInfo, inLane: (lane, work) => native.inLane(lane as native.Lane, work),
  lanesFor: native.lanesFor, laneCount: native.laneCount,
  placementBounds: native.placementBounds, distanceBounds: native.distanceBounds,
  distanceCommon: native.distanceCommon, distanceDepth: native.distanceDepth, distanceAdvance: native.distanceAdvance,
  reads: native.readsInLanes,
};

const scoped = new AsyncLocalStorage<GeometryEngine>();
const require = createRequire(import.meta.url);
let configured: { setting: string; engine: GeometryEngine } | undefined;
const resolvedEngines = new Set<GeometryEngine>();
const remember = (engine: GeometryEngine): GeometryEngine => { resolvedEngines.add(engine); return engine; };
const cleanupEngines = (): Iterable<GeometryEngine> => {
  const local = scoped.getStore();
  return local ? [local] : resolvedEngines;
};

export function geometryEngine(setting = process.env['STUDIO_GEOMETRY_ENGINE'] ?? 'opencascade'): GeometryEngine {
  const local = scoped.getStore();
  if (local) return local;
  if (setting === 'opencascade' || setting === 'solidcraft') return remember(defaultEngine);
  if (configured?.setting === setting) return remember(configured.engine);
  const split = setting.lastIndexOf('#');
  const file = setting.slice(0, split), name = setting.slice(split + 1);
  if (split < 1 || !path.isAbsolute(file) || !name) throw new native.GeometryUnavailable(`unknown geometry engine ${JSON.stringify(setting)}: use opencascade or an absolute module path#factoryExport (STUDIO_GEOMETRY_ENGINE)`);
  try {
    const module = require(file) as Record<string, unknown>;
    const factory = module[name];
    if (typeof factory !== 'function') throw new Error(`no factory export ${name}`);
    const engine = (factory as () => GeometryEngine)();
    for (const key of Object.keys(defaultEngine) as (keyof GeometryEngine)[]) {
      if (typeof engine?.[key] !== typeof defaultEngine[key]) throw new Error(`missing or invalid engine member ${key}`);
    }
    for (const key of ['request', 'close', 'kill'] as const) if (typeof engine.reads[key] !== 'function') throw new Error(`missing reads.${key}`);
    if (!Number.isInteger(engine.reads.generation) || engine.reads.generation < 0) throw new Error('invalid reads.generation');
    if (engine.reads.pid !== null && typeof engine.reads.pid !== 'number') throw new Error('invalid reads.pid');
    configured = { setting, engine };
    return remember(engine);
  } catch (error) {
    throw new native.GeometryUnavailable(`geometry engine ${JSON.stringify(setting)} unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const withGeometryEngine = <T>(engine: GeometryEngine, work: () => T): T => scoped.run(engine, work);

export const solidCatalog: GeometryEngine['solidCatalog'] = (...args) => geometryEngine().solidCatalog(...args);
export const knownCatalog: GeometryEngine['knownCatalog'] = (...args) => geometryEngine().knownCatalog(...args);
export const buildSources: GeometryEngine['buildSources'] = (...args) => geometryEngine().buildSources(...args);
export const withGeometry: GeometryEngine['withGeometry'] = (...args) => geometryEngine().withGeometry(...args);
export const ensureMeshes: GeometryEngine['ensureMeshes'] = (...args) => geometryEngine().ensureMeshes(...args);
export const meshParts: GeometryEngine['meshParts'] = (...args) => geometryEngine().meshParts(...args);
export const placementBounds: GeometryEngine['placementBounds'] = (...args) => geometryEngine().placementBounds(...args);
export const distances = native.distances;
export const distanceBounds: GeometryEngine['distanceBounds'] = (...args) => geometryEngine().distanceBounds(...args);
export const distanceCommon: GeometryEngine['distanceCommon'] = (...args) => geometryEngine().distanceCommon(...args);
export const distanceDepth: GeometryEngine['distanceDepth'] = (...args) => geometryEngine().distanceDepth(...args);
export const distanceAdvance: GeometryEngine['distanceAdvance'] = (...args) => geometryEngine().distanceAdvance(...args);
export const toSource: GeometryEngine['toSource'] = (...args) => geometryEngine().toSource(...args);
export const pointToSource: GeometryEngine['pointToSource'] = (...args) => geometryEngine().pointToSource(...args);
export const closeSession: GeometryEngine['closeSession'] = async () => { for (const engine of cleanupEngines()) await engine.closeSession(); };
export const killSession: GeometryEngine['killSession'] = () => { for (const engine of cleanupEngines()) engine.killSession(); };
export const closeReads = (): void => { for (const engine of cleanupEngines()) engine.reads.close(); };
export const killReads = (): void => { for (const engine of cleanupEngines()) engine.reads.kill(); };
export const invalidateDesign: GeometryEngine['invalidateDesign'] = (...args) => geometryEngine().invalidateDesign(...args);
export const sessionInfo: GeometryEngine['sessionInfo'] = (...args) => geometryEngine().sessionInfo(...args);
export const inLane: GeometryEngine['inLane'] = (...args) => geometryEngine().inLane(...args);
export const lanesFor: GeometryEngine['lanesFor'] = (...args) => geometryEngine().lanesFor(...args);
export const laneCount: GeometryEngine['laneCount'] = (...args) => geometryEngine().laneCount(...args);
export const createMover: GeometryEngine['mover'] = (...args) => geometryEngine().mover(...args);
