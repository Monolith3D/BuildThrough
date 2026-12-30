import type { TopoDS_Face } from '../core/step-assembly/occt-types.ts';
import type { Oc } from './step_kernel.ts';

export function edgeToleranceMm(oc: Oc, face: TopoDS_Face): number {
  const explorer = new oc.TopExp_Explorer(face, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  let tolerance = 0;
  while (explorer.More()) {
    tolerance = Math.max(tolerance, oc.BRep_Tool.Tolerance(oc.TopoDS.Edge(explorer.Current())));
    explorer.Next();
  }
  explorer.delete();
  return tolerance;
}

export function missesChord(oc: Oc, face: TopoDS_Face, chord: number): boolean {
  const location = new oc.TopLoc_Location();
  const triangulation = oc.BRep_Tool.Triangulation(face, location, 0);
  const surface = new oc.BRepAdaptor_Surface(face, true);
  const points: number[][] = [];
  const uvs: number[][] = [];
  const offs: number[] = [];
  const free: boolean[][] = [];
  const transform = location.Transformation();
  const on = (u: number, v: number): number[] => {
    const p = surface.Value(u, v);
    const xyz = [p.X(), p.Y(), p.Z()];
    p.delete();
    return xyz;
  };
  for (let i = 1; triangulation?.HasUVNodes() && String(surface.GetType()) !== 'GeomAbs_Plane' && i <= triangulation.NbNodes(); i += 1) {
    const node = triangulation.Node(i);
    const point = node.Transformed(transform);
    const uv = triangulation.UVNode(i);
    const xyz = [point.X(), point.Y(), point.Z()];
    const here = on(uv.X(), uv.Y());
    points.push(xyz);
    uvs.push([uv.X(), uv.Y()]);
    offs.push(Math.hypot(...here.map((v, k) => (xyz[k] ?? NaN) - v)));
    free.push([[1e-3, 0], [0, 1e-3]].map(([du = 0, dv = 0]) => Math.hypot(...on(uv.X() + du, uv.Y() + dv).map((v, k) => v - (here[k] ?? NaN))) < 1e-9));
    for (const value of [node, point, uv]) value.delete();
  }
  let misses = false;
  for (let t = 1; points.length && triangulation && !misses && t <= triangulation.NbTriangles(); t += 1) {
    const triangle = triangulation.Triangle(t);
    const idx = [1, 2, 3].map(k => triangle.Value(k) - 1);
    const p = idx.map(i => points[i] ?? []);
    const [u, v] = [1, 2].map(j => [0, 1, 2].map(k => (p[j]?.[k] ?? 0) - (p[0]?.[k] ?? 0))) as [number[], number[]];
    const n = [1, 2, 0].map((k, j) => (u[k] ?? 0) * (v[(j + 2) % 3] ?? 0) - (u[(j + 2) % 3] ?? 0) * (v[k] ?? 0));
    const mean = (w: number[], k: number, of: number[][]): number => idx.reduce((s, i, c) => s + (of[i]?.[k] ?? NaN) * (w[c] ?? 0), 0);
    const param = (w: number[], k: number): number => {
      const kept = idx.map((i, c) => (free[i]?.[k] ? 0 : w[c] ?? 0));
      const sum = kept.reduce((a, b) => a + b, 0);
      return sum ? mean(kept, k, uvs) / sum : mean(w, k, uvs);
    };
    misses = [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]].some(w => Math.abs(on(param(w, 0), param(w, 1)).reduce((s, val, k) => s + (val - mean(w, k, points)) * (n[k] ?? 0), 0)) / Math.hypot(...n) - Math.max(...idx.map((i, c) => (w[c] ? offs[i] ?? 0 : 0))) > chord);
    triangle.delete();
  }
  surface.delete();
  location.delete();
  return misses;
}
