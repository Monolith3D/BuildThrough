import type { TopoDS_Face, TopoDS_Shape } from '../core/step-assembly/occt-types.js';
import type { Oc } from './step_kernel.ts';
import { progress } from './step_kernel.ts';
import { chordToleranceMm } from './mesh_rules.ts';

export function sani(value: unknown): string {
  return String(value ?? '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

interface ShapeMesh { vertices: Float64Array; normals: Float64Array; faces: Int32Array; materials: string[]; tris: number; toleranceMm: number; invalidFaces: number; looseFaces: number }

export function edgeToleranceMm(oc: Oc, face: TopoDS_Face): number {
  const explorer = new oc.TopExp_Explorer(face, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  let tolerance = 0;
  while (explorer.More()) { tolerance = Math.max(tolerance, oc.BRep_Tool.Tolerance(oc.TopoDS.Edge(explorer.Current()))); explorer.Next(); }
  explorer.delete();
  return tolerance;
}

export function shapeMesh(oc: Oc, shape: TopoDS_Shape, deflectionOf: (body: TopoDS_Shape) => number, angular = 0.5, faceMaterial?: (face: TopoDS_Face, body: TopoDS_Shape) => string): ShapeMesh {
  const vertices: number[] = [], normals: number[] = [], faces: number[] = [], materials: string[] = [];
  let toleranceMm = 0, invalidFaces = 0, looseFaces = 0;
  const valid = (face: TopoDS_Face): boolean => { const check = new oc.BRepCheck_Analyzer(face, true), ok = check.IsValid(); check.delete(); return ok; };
  for (const body of shapeBodies(oc, shape)) {
    const deflection = deflectionOf(body), explorer = new oc.TopExp_Explorer(body, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    toleranceMm = Math.max(toleranceMm, deflection);
    mesh(oc, body, deflection, angular);
    while (explorer.More()) {
      const face = oc.TopoDS.Face(explorer.Current());
      if (edgeToleranceMm(oc, face) > deflection) looseFaces += 1;
      if (missesChord(oc, face, deflection) && !valid(face)) invalidFaces += 1;
      else for (let pass = 1; pass <= 8 && missesChord(oc, face, deflection); pass += 1) mesh(oc, face, deflection / 2 ** pass, angular / 2 ** pass);
      const location = new oc.TopLoc_Location(), triangulation = oc.BRep_Tool.Triangulation(face, location, 0);
      const base = vertices.length / 3, transform = location.Transformation(), sign = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1, material = faceMaterial ? faceMaterial(face, body) : null;
      if (triangulation) oc.BRepLib_ToolTriangulatedShape.ComputeNormals(face, triangulation);
      for (let index = 1; triangulation && index <= triangulation.NbNodes(); index += 1) {
        const node = triangulation.Node(index), normal = triangulation.Normal(index), point = node.Transformed(transform), direction = normal.Transformed(transform);
        vertices.push(point.X(), point.Y(), point.Z());
        normals.push(sign * direction.X(), sign * direction.Y(), sign * direction.Z());
        for (const value of [node, normal, point, direction]) value.delete();
      }
      for (let index = 1; triangulation && index <= triangulation.NbTriangles(); index += 1) {
        const triangle = triangulation.Triangle(index), [a, b, c] = [1, 2, 3].map(k => triangle.Value(k) - 1) as [number, number, number];
        triangle.delete();
        faces.push(base + a + 1, base + (sign < 0 ? c : b) + 1, base + (sign < 0 ? b : c) + 1);
        if (material !== null) materials.push(material);
      }
      location.delete();
      explorer.Next();
    }
    explorer.delete();
  }
  return { vertices: Float64Array.from(vertices), normals: Float64Array.from(normals), faces: Int32Array.from(faces), materials, tris: faces.length / 3, toleranceMm, invalidFaces, looseFaces };
}

function mesh(oc: Oc, shape: TopoDS_Shape, deflection: number, angle: number): void {
  oc.BRepTools.Clean(shape, false);
  const mesher = new oc.BRepMesh_IncrementalMesh(shape, deflection, false, angle, true);
  try { mesher.Perform(progress(oc)); } catch {  }
  mesher.delete();
}

export function missesChord(oc: Oc, face: TopoDS_Face, chord: number): boolean {
  const location = new oc.TopLoc_Location(), triangulation = oc.BRep_Tool.Triangulation(face, location, 0), surface = new oc.BRepAdaptor_Surface(face, true);
  const points: number[][] = [], uvs: number[][] = [], offs: number[] = [], free: boolean[][] = [], transform = location.Transformation(), on = (u: number, v: number): number[] => { const p = surface.Value(u, v), xyz = [p.X(), p.Y(), p.Z()]; p.delete(); return xyz; };
  for (let i = 1; triangulation?.HasUVNodes() && String(surface.GetType()) !== 'GeomAbs_Plane' && i <= triangulation.NbNodes(); i += 1) {
    const node = triangulation.Node(i), point = node.Transformed(transform), uv = triangulation.UVNode(i), xyz = [point.X(), point.Y(), point.Z()], here = on(uv.X(), uv.Y());
    points.push(xyz); uvs.push([uv.X(), uv.Y()]); offs.push(Math.hypot(...here.map((value, k) => (xyz[k] ?? NaN) - value)));
    free.push([[1e-3, 0], [0, 1e-3]].map(([du = 0, dv = 0]) => Math.hypot(...on(uv.X() + du, uv.Y() + dv).map((value, k) => value - (here[k] ?? NaN))) < 1e-9));
    for (const value of [node, point, uv]) value.delete();
  }
  let misses = false;
  for (let t = 1; points.length && triangulation && !misses && t <= triangulation.NbTriangles(); t += 1) {
    const triangle = triangulation.Triangle(t), at = [1, 2, 3].map(k => triangle.Value(k) - 1), p = at.map(i => points[i] ?? []);
    const [u, v] = [1, 2].map(j => [0, 1, 2].map(k => (p[j]?.[k] ?? 0) - (p[0]?.[k] ?? 0))) as [number[], number[]], n = [1, 2, 0].map((k, j) => (u[k] ?? 0) * (v[(j + 2) % 3] ?? 0) - (u[(j + 2) % 3] ?? 0) * (v[k] ?? 0));
    const mean = (w: number[], k: number, of: number[][]): number => at.reduce((sum, i, c) => sum + (of[i]?.[k] ?? NaN) * (w[c] ?? 0), 0), param = (w: number[], k: number): number => { const kept = at.map((i, c) => (free[i]?.[k] ? 0 : w[c] ?? 0)), sum = kept.reduce((a, b) => a + b, 0); return sum ? mean(kept, k, uvs) / sum : mean(w, k, uvs); };
    misses = [[1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.5, 0, 0.5]].some(w => Math.abs(on(param(w, 0), param(w, 1)).reduce((sum, value, k) => sum + (value - mean(w, k, points)) * (n[k] ?? 0), 0)) / Math.hypot(...n) - Math.max(...at.map((i, c) => (w[c] ? offs[i] ?? 0 : 0))) > chord);
    triangle.delete();
  }
  for (const value of [surface, location]) value.delete();
  return misses;
}

function shapeBodies(oc: Oc, shape: TopoDS_Shape): TopoDS_Shape[] {
  const out: TopoDS_Shape[] = [], kind = oc.TopAbs_ShapeEnum;
  for (const [find, avoid] of [[kind.TopAbs_SOLID, kind.TopAbs_SHAPE], [kind.TopAbs_SHELL, kind.TopAbs_SOLID], [kind.TopAbs_FACE, kind.TopAbs_SHELL]] as const) {
    const explorer = new oc.TopExp_Explorer(shape, find, avoid);
    while (explorer.More()) { out.push(explorer.Current()); explorer.Next(); }
    explorer.delete();
  }
  return out;
}

export function ruleMesh(oc: Oc, shape: TopoDS_Shape, faceMaterial?: (face: TopoDS_Face, body: TopoDS_Shape) => string): ShapeMesh {
  return shapeMesh(oc, shape, body => {
    const box = new oc.Bnd_Box();
    oc.BRepBndLib.AddOptimal(body, box, false, false);
    return chordToleranceMm(box.IsVoid() ? 0 : Math.hypot(box.GetXMax() - box.GetXMin(), box.GetYMax() - box.GetYMin(), box.GetZMax() - box.GetZMin()));
  }, Math.PI, faceMaterial);
}
