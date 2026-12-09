// A portable engine for axis-aligned box fixtures, with no native processes or source files.
import { geometryEngine, GeometryUnavailable } from '../../server/joins/engine.ts';
import type { BuildGeometry, Catalog, GeometryEngine, GeometryMover } from '../../server/joins/engine.ts';
import type { Pose } from '../../server/joins/operations.ts';
import type { FrameRotation } from '../../server/joins/working.ts';
import type { Box } from '../../server/joins/vec.ts';
import { boxDistance, shiftBox } from '../../server/joins/vec.ts';

/** `hollow`: a part made of several boxes (a plate with a hole through it), measured as their union. */
export function memoryEngine(catalog: Catalog, bodies = new Map<string, Box>(), hollow = new Map<string, Box[]>()): GeometryEngine & { calls: { bounds: number; exact: number; meshes: number } } {
  const base = geometryEngine('solidcraft');
  const calls = { bounds: 0, exact: 0, meshes: 0 };
  const unavailable = (): never => { throw new GeometryUnavailable('operation unsupported by the in-memory box fixture'); };
  const box = (id: string, poses: Record<string, number[]>): Box => {
    const solid = catalog.solids.get(id)?.[0];
    if (!solid) throw new GeometryUnavailable(`no box for ${id}`);
    const m = poses[id];
    if (m && [0,1,2,4,5,6,8,9,10].some((k,i) => Math.abs((m[k] ?? 0) - (i % 4 === 0 ? 1 : 0)) > 1e-9)) unavailable();
    return shiftBox(bodies.get(id) ?? solid.box, [m?.[3] ?? 0, m?.[7] ?? 0, m?.[11] ?? 0]);
  };
  const piecesOf = (id: string, poses: Record<string, number[]>): Box[] => {
    const at = box(id, poses), solid = catalog.solids.get(id)?.[0] as { box: Box };
    const shift = [0, 1, 2].map(i => (at.min[i] as number) - (bodies.get(id) ?? solid.box).min[i]!) as [number, number, number];
    return hollow.get(id)?.map(b => shiftBox(b, shift)) ?? [at];
  };
  const distanceOf = (a: string, b: string, poses: Record<string, number[]>): number => Math.min(...piecesOf(a, poses).flatMap(x => piecesOf(b, poses).map(y => boxDistance(x, y))));
  const overlapOf = (one: Box, two: Box): number[] => one.min.map((v,i) => Math.max(0,Math.min(one.max[i]!,two.max[i]!) - Math.max(v,two.min[i]!)));
  const volumeOf = (b: Box): number => b.max.reduce((v,x,i) => v*(x-b.min[i]!),1);
  const posesOf = (poses: Map<string, Pose>): Record<string, number[]> => Object.fromEntries([...poses].map(([id,p]) => {
    if (p.angle) unavailable();
    return [id,[1,0,0,p.offset[0],0,1,0,p.offset[1],0,0,1,p.offset[2]]];
  }));
  const mover = (hinge: {axis: number[]; origin: number[]} | null, rotations?: Map<string,FrameRotation>): GeometryMover => {
    if (hinge || rotations?.size) unavailable();
    return {
    alive: true,
    sourcePoses: posesOf,
    measure: async (poses, pairs) => {
      calls.exact++;
      return new Map(pairs.map(([a,b]) => [`${a}|${b}`,distanceOf(a,b,posesOf(poses))]));
    },
    reset: async () => undefined,
    };
  };
  const engine: GeometryEngine & { calls: typeof calls } = {
    ...base, name: 'memory', calls,
    solidCatalog: async () => catalog, knownCatalog: () => catalog,
    buildSources: () => ({ files: [], source: new Map() }),
    withGeometry: async (_project, sample, _catalog, work) => {
      const g: BuildGeometry = {
        buildKey: sample.key, sourceHash: catalog.key, files: [], occurrence: new Map(), unmapped: [], unmappedWhy: new Map(),
        rotation: [[1,0,0],[0,1,0],[0,0,1]], translation: [0,0,0], residualMm: 0, fitted: true,
        loadMs: 0, flattenMs: 0, insertMs: 0, meshKey: sample.key, meshed: new Set(), meshGen: 0, meshMs: 0, boundCalls: 0,
      };
      return work({ g, mover });
    },
    mover: (_g,hinge,rotations) => mover(hinge,rotations), ensureMeshes: async () => { calls.meshes++; }, meshParts: unavailable,
    placementBounds: async (_project,_sample,_g,poses) => new Map([...catalog.solids.keys()].map(id => [id,box(id,poses)])),
    distanceBounds: async (_project,_sample,_g,pairs,poses) => {
      calls.bounds++;
      return pairs.map(([a,b]) => { const distance = distanceOf(a,b,poses); return { lb: distance, ub: distance, overlap: false }; });
    },
    // Let geometry.ts perform its own conservative advancement using the exact box bounds.
    distanceAdvance: async (_project,_sample,_g,pairs,starts) => ({ events: pairs.map((_,i) => ({kind:'bare' as const,at:starts[i] ?? 0})),calls:0 }),
    distanceDepth: async (_project,_sample,_g,pairs,poses) => pairs.map(([a,b]) => Math.max(0,...piecesOf(a,poses).flatMap(one => piecesOf(b,poses).map(two =>
      Math.min(...one.min.map((v,i) => Math.min(one.max[i]!,two.max[i]!) - Math.max(v,two.min[i]!))))))),
    distanceCommon: async (_project,_sample,_g,pairs,poses) => pairs.map(([a,b]) => {
      const as=piecesOf(a,poses),bs=piecesOf(b,poses),d=as.flatMap(one => bs.map(two => overlapOf(one,two)));
      const sum=(f: (x: number[]) => number): number => d.reduce((t,x) => t+f(x),0);
      return {volume:sum(x => x[0]!*x[1]!*x[2]!),small:Math.min(as.reduce((t,x) => t+volumeOf(x),0),bs.reduce((t,x) => t+volumeOf(x),0)),area:sum(x => 2*(x[0]!*x[1]!+x[0]!*x[2]!+x[1]!*x[2]!))};
    }),
    toSource: (_g,v) => v, pointToSource: (_g,v) => v,
    closeSession: async () => undefined, killSession: () => undefined, invalidateDesign: () => undefined,
    sessionInfo: () => ({running:false}),
    lanesFor: () => [{id:0,state:{}}], laneCount: () => 1, inLane: (_lane,work) => work(),
    reads: { generation: 0, pid: null, request: unavailable, close: () => undefined, kill: () => undefined },
  };
  return engine;
}
