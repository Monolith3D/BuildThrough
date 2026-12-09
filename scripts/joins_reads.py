# The join system's geometry reads: plain answers an authoring agent asks of the CAD where a join
# happens. How far apart two parts are and where, what is near a part, what a part meets when it moves
# out of its seat, a part's holes and bores, and a slice of the scene. It reads a CAD source the way
# the checks' OCCT worker does (scripts/joins_flatten_step.py, whose loading and tessellation it
# reuses) and answers in the source frame. The caller (server/joins/reads.ts) places the parts, turns
# frames and names parts.
#
# Engines: every answer is computed on the tessellations (each triangle within its face's deflection
# of the solid, zero for a plane bounded by lines), and says the band that leaves. Where a request
# asks "exact", OCCT answers on the B-rep (BRepExtrema for a distance, the solid classifier for a
# point). Nothing here decides a motion: it measures.
#
#   python joins_reads.py --worker        JSON lines in, JSON lines out
#   {"load": true, "key": "<design>", "source": "<step>", "occ": {"<occId>": "<path>"} | "named": {"<occId>": [names]}}
#   {"distance": true, "key", "pairs": [[a, b]], "poses": {"<occId>": [x, y, z]}, "exact"?: true}
#   {"nearby": true, "key", "part": a, "others": [b...], "within": mm, "poses"}
#   {"cast": true, "key", "movers": [a...], "others": [b...], "legs": [[x, y, z]...], "poses", "touch": mm, "all"?: true}
#   {"features": true, "key", "part": a, "region"?: [x0, y0, z0, x1, y1, z1]}
#   {"section": true, "key", "parts": [...], "poses", "origin": [x, y, z], "normal": [x, y, z], "u": [x, y, z]}
#   {"rest": true, "key", "parts": [...], "poses", "dirs": [[x, y, z]...], "tol": mm (contact), "band": mm (settling, a measure)}
#     each face also answers settledArea: the hull of every vertex within 3 percent of the part's largest extent of the
#     lowest point, the footprint the face ranks by
# A pose is a translation [x, y, z] or a rigid 3 x 4 row-major matrix [12] of a part from its seat (source
# frame, mm). Points and face directions answered are in the source frame with the parts posed.
import json
import os
import sys
import time
from collections import OrderedDict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
import joins_flatten_step as F  # noqa: E402
from joins_meshdist import _near_batches, bounds as mesh_bounds, deepest as mesh_deepest, overlap as mesh_overlap, segment_crosses_triangle, triangle_triangle_d  # noqa: E402

from OCP.Bnd import Bnd_Box  # noqa: E402
from OCP.BRep import BRep_Tool  # noqa: E402
from OCP.BRepAdaptor import BRepAdaptor_Surface  # noqa: E402
from OCP.BRepBndLib import BRepBndLib  # noqa: E402
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace  # noqa: E402
from OCP.BRepClass import BRepClass_FaceClassifier  # noqa: E402
from OCP.BRepLib import BRepLib_FindSurface  # noqa: E402
from OCP.BRepClass3d import BRepClass3d_SolidClassifier  # noqa: E402
from OCP.BRepExtrema import BRepExtrema_DistShapeShape  # noqa: E402
from OCP.BRepGProp import BRepGProp, BRepGProp_Face  # noqa: E402
from OCP.BRepAdaptor import BRepAdaptor_Curve  # noqa: E402
from OCP.GeomAbs import GeomAbs_CurveType as CT  # noqa: E402
from OCP.GProp import GProp_GProps  # noqa: E402
from OCP.TopAbs import TopAbs_EDGE, TopAbs_REVERSED, TopAbs_SHELL, TopAbs_VERTEX  # noqa: E402
from OCP.BRepCheck import BRepCheck_Analyzer  # noqa: E402
from OCP.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_IndexedMapOfShape  # noqa: E402
from OCP.GeomAbs import GeomAbs_SurfaceType as ST  # noqa: E402
from OCP.gp import gp_Pnt, gp_Trsf, gp_Vec  # noqa: E402
from OCP.TopAbs import TopAbs_FACE, TopAbs_IN, TopAbs_ON  # noqa: E402
from OCP.TopExp import TopExp, TopExp_Explorer  # noqa: E402
from OCP.TopLoc import TopLoc_Location  # noqa: E402
from OCP.TopoDS import TopoDS  # noqa: E402

DESIGNS_KEPT = 3
SURFACE = {ST.GeomAbs_Plane: 'plane', ST.GeomAbs_Cylinder: 'cylinder', ST.GeomAbs_Cone: 'cone', ST.GeomAbs_Sphere: 'sphere',
           ST.GeomAbs_Torus: 'torus', ST.GeomAbs_BezierSurface: 'freeform', ST.GeomAbs_BSplineSurface: 'freeform',
           ST.GeomAbs_SurfaceOfRevolution: 'revolved', ST.GeomAbs_SurfaceOfExtrusion: 'extruded', ST.GeomAbs_OffsetSurface: 'offset'}


def unit(v):
    v = np.asarray(v, dtype=np.float64)
    n = np.linalg.norm(v)
    return v / n if n > 0 else v


def basis(d):
    """Two unit vectors square to d and to each other."""
    a = np.array([1.0, 0.0, 0.0]) if abs(d[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    u = unit(np.cross(d, a))
    return u, np.cross(d, u)


def r3(v, digits=4):
    return [round(float(x), digits) + 0.0 for x in v]


# ------------------------------------------------------------------ parts: solids, faces, tessellations

class Solid:
    """One solid of a part where the source places it: its tessellation (the checks' own, F.mesh_of),
    the B-rep face of each triangle, and the welded topology the casts need (made when first asked)."""

    def __init__(self, solid, loc):
        self.solid, self.loc = solid, loc
        self.mesh = F.mesh_of(solid, loc, F.MESH_DEFLECTION)
        self.placed = solid.Moved(loc)
        faces, face_of = [], []
        explorer = TopExp_Explorer(self.placed, TopAbs_FACE)
        while explorer.More():
            face = TopoDS.Face_s(explorer.Current())
            explorer.Next()
            tri = BRep_Tool.Triangulation_s(face, TopLoc_Location())
            face_of.extend([len(faces)] * (tri.NbTriangles() if tri is not None else 0))
            faces.append(face)
        if len(face_of) != len(self.mesh.tris):
            raise RuntimeError('the faces and the tessellation of a solid disagree')
        self.faces = faces
        self.face_of = np.array(face_of, dtype=np.int64)
        self.info = {}
        self._topo = None

    def face(self, k):
        if k not in self.info:
            self.info[k] = face_info(self.faces[k])
        return self.info[k]

    @property
    def topo(self):
        """Welded vertices (the faces' own nodes merged where they coincide), each triangle's edges as
        face-boundary or interior, the unique edges with their triangles, and each vertex's and edge's
        deflection band."""
        if self._topo is None:
            m = self.mesh
            key = np.round(m.vertices, 6)
            wv, inv = np.unique(key, axis=0, return_inverse=True)
            inv = inv.reshape(-1)
            tw = inv[m.triangles]
            nt = len(tw)
            e = np.stack([tw[:, [0, 1]], tw[:, [1, 2]], tw[:, [2, 0]]], axis=1).reshape(-1, 2)
            lo, hi = e.min(axis=1), e.max(axis=1)
            code = lo * len(wv) + hi
            ucode, einv = np.unique(code, return_inverse=True)
            einv = einv.reshape(-1)
            owner = np.repeat(np.arange(nt), 3)
            face = self.face_of[owner]
            ne = len(ucode)
            fmin = np.full(ne, np.iinfo(np.int64).max)
            fmax = np.full(ne, -1)
            count = np.zeros(ne, dtype=np.int64)
            np.minimum.at(fmin, einv, face)
            np.maximum.at(fmax, einv, face)
            np.add.at(count, einv, 1)
            boundary_edge = (fmin != fmax) | (count == 1)
            # Up to two triangles per edge (the first and the last met), for the local entry test.
            order = np.argsort(einv, kind='stable')
            starts = np.searchsorted(einv[order], np.arange(ne), 'left')
            ends = np.searchsorted(einv[order], np.arange(ne), 'right') - 1
            adj = np.stack([owner[order][starts], owner[order][ends]], axis=1)
            vdefl = np.zeros(len(wv))
            np.maximum.at(vdefl, tw.reshape(-1), np.repeat(m.defl, 3))
            edefl = np.maximum(m.defl[adj[:, 0]], m.defl[adj[:, 1]])
            edges = np.stack([ucode // len(wv), ucode % len(wv)], axis=1)
            border = np.nonzero(boundary_edge)[0]
            # The edges that can be a first contact edge to edge: the convex ones. Where two triangles meet flat
            # (a plane's own diagonals) or in a valley (a bore's facets), something approaching meets a
            # vertex or a face of them first, and the vertex and face tests answer it.
            t1, t2 = adj[:, 0], adj[:, 1]
            opp = tw[t2].copy()
            other = ~((opp == edges[:, 0:1]) | (opp == edges[:, 1:2]))
            vo = wv[np.where(other.any(axis=1), opp[np.arange(len(opp)), np.argmax(other, axis=1)], edges[:, 0])]
            rise = np.einsum('ij,ij->i', m.normal[t1], vo - wv[edges[:, 0]])
            size = np.linalg.norm(vo - wv[edges[:, 0]], axis=1)
            convex = (count != 2) | (rise < -1e-7 * np.maximum(size, 1e-9))
            self._topo = {'v': wv, 'tw': tw, 'edges': edges, 'adj': adj, 'vdefl': vdefl, 'edefl': edefl,
                          'border': edges[border], 'borderFace': self.face_of[adj[border]], 'convex': convex}
        return self._topo


class Part:
    def __init__(self, items):
        self.solids = [Solid(solid, loc) for solid, loc in items]
        self.matrix = F.matrix_of(items[0][1]) if items else F.IDENTITY

    @property
    def box(self):
        lo = np.min([s.mesh.box[0] for s in self.solids], axis=0)
        hi = np.max([s.mesh.box[1] for s in self.solids], axis=0)
        return lo, hi


def face_info(face):
    """What a face is: its surface kind and, for the simple ones, the facts a reader needs (a plane's
    outward normal, a cylinder's axis and radius and whether it is a bore or a shaft)."""
    s = BRepAdaptor_Surface(face, True)
    kind = SURFACE.get(s.GetType(), 'other')
    u = (s.FirstUParameter() + s.LastUParameter()) / 2
    v = (s.FirstVParameter() + s.LastVParameter()) / 2
    p, n = gp_Pnt(), gp_Vec()
    BRepGProp_Face(face).Normal(u, v, p, n)
    normal = unit([n.X(), n.Y(), n.Z()])
    out = {'kind': kind}
    if kind == 'plane':
        out['normal'] = r3(normal, 6)
        out['point'] = r3([p.X(), p.Y(), p.Z()])
    elif kind in ('cylinder', 'cone'):
        g = s.Cylinder() if kind == 'cylinder' else s.Cone()
        ax = g.Axis()
        o = np.array([ax.Location().X(), ax.Location().Y(), ax.Location().Z()])
        d = np.array([ax.Direction().X(), ax.Direction().Y(), ax.Direction().Z()])
        q = np.array([p.X(), p.Y(), p.Z()])
        radial = (q - o) - np.dot(q - o, d) * d
        out['axis'] = r3(d, 6)
        out['origin'] = r3(o)
        if kind == 'cylinder':
            out['radius'] = round(g.Radius(), 4)
        else:
            out['semiAngleDeg'] = round(np.degrees(g.SemiAngle()), 3)
            out['refRadius'] = round(g.RefRadius(), 4)
        out['bore'] = bool(np.dot(normal, radial) < 0)
    elif kind in ('sphere', 'torus'):
        g = s.Sphere() if kind == 'sphere' else s.Torus()
        c = g.Location()
        out['center'] = r3([c.X(), c.Y(), c.Z()])
        out['radius'] = round(g.Radius() if kind == 'sphere' else g.MinorRadius(), 4)
    return out


def designs_of(state):
    return state.setdefault('designs', OrderedDict())


def load(state, request):
    started = time.time()
    designs = designs_of(state)
    key = request['key']
    if key not in designs:
        while len(designs) >= DESIGNS_KEPT:
            designs.popitem(last=False)
        designs[key] = {}
    designs.move_to_end(key)
    parts = designs[key]
    known = F.ensure(state.setdefault('sources', {}), request['source'])
    wanted = {k: v for k, v in request.get('occ', {}).items() if k not in parts}
    named = {k: v for k, v in request.get('named', {}).items() if k not in parts}
    local = {k: v for k, v in request.get('local', {}).items() if k not in parts}
    found, why = F.parts_of(known, {'occ': wanted, 'named': named, 'local': local, 'partFrames': request.get('partFrames', {}), 'transforms': request.get('transforms', {}), 'without': request.get('without', {})}) if (wanted or named or local) else ({}, {})
    triangles = 0
    for occ, items in found.items():
        try:
            parts[occ] = Part(items)
            triangles += sum(len(s.mesh.tris) for s in parts[occ].solids)
        except Exception as error:   # a part without a tessellation is answered missing, with the reason
            why[occ] = f'no tessellation: {error}'
    asked = set(request.get('occ', {})) | set(request.get('named', {})) | set(request.get('local', {}))
    return {'ok': True, 'loaded': sorted(asked & set(parts)), 'missing': sorted(asked - set(parts)), 'why': why,
            'placed': {occ: parts[occ].matrix for occ in asked & set(parts)},
            'boxes': {occ: [float(v) for v in np.concatenate(parts[occ].box)] for occ in asked & set(parts) if parts[occ].solids},
            'triangles': triangles,
            'ms': round((time.time() - started) * 1000)}


class NotLoaded(Exception):
    """A design or a part this worker does not hold (a new worker, or one let go): load it again."""


def parts_in(state, request, ids):
    designs = designs_of(state)
    if request['key'] not in designs:
        raise NotLoaded(request['key'])
    parts = designs[request['key']]
    lost = [i for i in ids if i not in parts]
    if lost:
        raise NotLoaded(', '.join(lost))
    return parts


def pose_rt(request, occ):
    m = request.get('poses', {}).get(occ)
    if m is None:
        return np.eye(3), np.zeros(3)
    a = np.asarray(m, dtype=np.float64)
    if a.size == 3:
        return np.eye(3), a.reshape(3)
    if a.size == 12:
        a = a.reshape(3, 4)
        return a[:, :3], a[:, 3]
    if a.size == 16:
        a = a.reshape(4, 4)
        return a[:3, :3], a[:3, 3]
    raise ValueError(f'pose for {occ} expects 3, 12 or 16 numbers, got {a.size}')


def posed_box(box, r, t):
    lo, hi = box
    if np.allclose(r, np.eye(3), atol=1e-12):
        return lo + t, hi + t
    c = np.array([[lo[0] if (k & 1) == 0 else hi[0], lo[1] if (k & 2) == 0 else hi[1], lo[2] if (k & 4) == 0 else hi[2]] for k in range(8)], dtype=np.float64)
    p = c @ r.T + t
    return p.min(axis=0), p.max(axis=0)


# ------------------------------------------------------------------ distance with the closest points

def closest_on_triangle(p, a, b, c):
    """The closest point to p on triangle abc (Ericson, Real-Time Collision Detection 5.1.5)."""
    ab, ac, ap = b - a, c - a, p - a
    d1, d2 = ab @ ap, ac @ ap
    if d1 <= 0 and d2 <= 0:
        return a
    bp = p - b
    d3, d4 = ab @ bp, ac @ bp
    if d3 >= 0 and d4 <= d3:
        return b
    vc = d1 * d4 - d3 * d2
    if vc <= 0 and d1 >= 0 and d3 <= 0:
        return a + d1 / (d1 - d3) * ab
    cp = p - c
    d5, d6 = ab @ cp, ac @ cp
    if d6 >= 0 and d5 <= d6:
        return c
    vb = d5 * d2 - d1 * d6
    if vb <= 0 and d2 >= 0 and d6 <= 0:
        return a + d2 / (d2 - d6) * ac
    va = d3 * d6 - d5 * d4
    if va <= 0 and (d4 - d3) >= 0 and (d5 - d6) >= 0:
        return b + (d4 - d3) / ((d4 - d3) + (d5 - d6)) * (c - b)
    den = 1.0 / (va + vb + vc)
    return a + ab * (vb * den) + ac * (vc * den)


def closest_segments(p1, q1, p2, q2):
    d1, d2, r = q1 - p1, q2 - p2, p1 - p2
    a, e, f = d1 @ d1, d2 @ d2, d2 @ r
    if a <= 1e-18 and e <= 1e-18:
        return p1, p2
    if a <= 1e-18:
        return p1, p2 + np.clip(f / e, 0, 1) * d2
    c = d1 @ r
    if e <= 1e-18:
        return p1 + np.clip(-c / a, 0, 1) * d1, p2
    b = d1 @ d2
    den = a * e - b * b
    s = np.clip((b * f - c * e) / den, 0, 1) if den > 1e-18 else 0.0
    t = (b * s + f) / e
    if t < 0:
        t, s = 0.0, np.clip(-c / a, 0, 1)
    elif t > 1:
        t, s = 1.0, np.clip((b - c) / a, 0, 1)
    return p1 + s * d1, p2 + t * d2


def closest_triangles(t1, t2):
    """The closest points of two triangles (3 x 3 each): every vertex to the other triangle, every edge
    pair, and a crossing edge (distance zero) where one goes through the other."""
    best = (np.inf, t1[0], t2[0])
    for k in range(3):
        q = closest_on_triangle(t1[k], *t2)
        d = np.linalg.norm(q - t1[k])
        if d < best[0]:
            best = (d, t1[k], q)
        q = closest_on_triangle(t2[k], *t1)
        d = np.linalg.norm(q - t2[k])
        if d < best[0]:
            best = (d, q, t2[k])
    for i in range(3):
        for j in range(3):
            a, b = closest_segments(t1[i], t1[(i + 1) % 3], t2[j], t2[(j + 1) % 3])
            d = np.linalg.norm(a - b)
            if d < best[0]:
                best = (d, a, b)
    return best


def nearest_pair(A, B, r, t, cap):
    """The pair of triangles of A and of B (B moved by rigid (r, t), in A's frame) that are nearest, with
    their distance, nearest blocks first, or None when nothing is within cap."""
    tb = B.tris @ r.T + t
    blo, bhi = tb.min(axis=1), tb.max(axis=1)
    state = {'limit': cap}
    best = None
    for i, j, _ in _near_batches(A, B, blo, bhi, lambda: state['limit']):
        d = triangle_triangle_d(A.tris[i], tb[j])
        k = int(np.argmin(d))
        if best is None or d[k] < best[0]:
            best = (float(d[k]), int(i[k]), int(j[k]))
            state['limit'] = min(cap, best[0])
    return best


def pair_distance(pa, pb, pa_pose, pb_pose, cap, exact=False):
    """The distance of two parts at their poses: the tessellations' distance and its bounds (each
    face's deflection either way), whether they certainly overlap, the closest points and the faces
    they are on, and with exact the B-rep distance by OCCT."""
    ra, ta = pa_pose
    rb, tb = pb_pose
    r = ra.T @ rb
    t = ra.T @ (tb - ta)
    best = None
    lb, ub = np.inf, np.inf
    for sa in pa.solids:
        for sb in pb.solids:
            low, high, _ = mesh_bounds(sa.mesh, sb.mesh, r, t, cap)
            lb, ub = min(lb, low), min(ub, high)
            hit = nearest_pair(sa.mesh, sb.mesh, r, t, cap)
            if hit and (best is None or hit[0] < best[0]):
                best = (hit[0], sa, hit[1], sb, hit[2])
    out = {'lb': float(max(lb, 0.0)) if np.isfinite(lb) else None, 'ub': float(ub) if np.isfinite(ub) else None}
    if best is None:
        out.update({'within': False, 'cap': cap})
        return out
    d, sa, i, sb, j = best
    _, qa, qb = closest_triangles(sa.mesh.tris[i], sb.mesh.tris[j] @ r.T + t)
    out.update({'d': d, 'a': r3(ra @ qa + ta), 'b': r3(ra @ qb + ta),
                'faceA': face_posed(sa.face(int(sa.face_of[i])), ra, ta),
                'faceB': face_posed(sb.face(int(sb.face_of[j])), rb, tb),
                'band': float(sa.mesh.defl[i] + sb.mesh.defl[j])})
    if d <= 0.05:
        out['overlap'] = bool(any(mesh_overlap(x.mesh, y.mesh, r, t) for x in pa.solids for y in pb.solids))
    if exact:
        out['exact'] = exact_distance(pa, pb, pa_pose, pb_pose)
    return out


def moved(shape, r, t):
    trsf = gp_Trsf()
    if np.allclose(r, np.eye(3), atol=1e-12):
        trsf.SetTranslation(gp_Vec(float(t[0]), float(t[1]), float(t[2])))
    else:
        trsf.SetValues(*np.column_stack((r, t)).reshape(12).tolist())
    return shape.Moved(TopLoc_Location(trsf))


def exact_distance(pa, pb, pa_pose, pb_pose):
    """The B-rep distance of two parts by OCCT, between the faces the tessellations put within reach of
    the least distance (every face pair whose triangles come within it and both deflections), so the
    whole solids are never measured face by face."""
    ra, ta = pa_pose
    rb, tb = pb_pose
    r = ra.T @ rb
    t = ra.T @ (tb - ta)
    reach = None
    for sa in pa.solids:
        for sb in pb.solids:
            hit = nearest_pair(sa.mesh, sb.mesh, r, t, 1.0e4)
            if hit:
                bound = hit[0] + sa.mesh.dmax + sb.mesh.dmax + 1e-6
                reach = bound if reach is None else min(reach, bound)
    if reach is None:
        return None
    best = None
    for sa in pa.solids:
        for sb in pb.solids:
            tb3 = sb.mesh.tris @ r.T + t
            pairs = set()
            for i, j, _ in _near_batches(sa.mesh, sb.mesh, tb3.min(axis=1), tb3.max(axis=1), lambda: reach):
                d = triangle_triangle_d(sa.mesh.tris[i], tb3[j])
                near = d <= reach
                pairs.update(zip(sa.face_of[i[near]].tolist(), sb.face_of[j[near]].tolist()))
            for fa, fb in sorted(pairs)[:256]:
                ext = BRepExtrema_DistShapeShape(moved(sa.faces[fa], ra, ta), moved(sb.faces[fb], rb, tb))
                if not ext.IsDone() or ext.NbSolution() < 1:
                    continue
                d = ext.Value()
                if best is None or d < best['d']:
                    a, b = ext.PointOnShape1(1), ext.PointOnShape2(1)
                    best = {'d': float(d), 'a': r3([a.X(), a.Y(), a.Z()]), 'b': r3([b.X(), b.Y(), b.Z()]),
                            'faceA': face_posed(sa.face(fa), ra, ta), 'faceB': face_posed(sb.face(fb), rb, tb), 'facePairs': len(pairs)}
    return best


def distance(state, request):
    started = time.time()
    ids = sorted({x for pair in request['pairs'] for x in pair})
    parts = parts_in(state, request, ids)
    cap = float(request.get('cap', 1.0e4))
    out = [pair_distance(parts[a], parts[b], pose_rt(request, a), pose_rt(request, b), cap, bool(request.get('exact'))) for a, b in request['pairs']]
    return {'ok': True, 'pairs': out, 'ms': round((time.time() - started) * 1000)}


def nearby(state, request):
    started = time.time()
    others = list(request['others'])
    parts = parts_in(state, request, [request['part'], *others])
    within = float(request['within'])
    a = parts[request['part']]
    pa_pose = pose_rt(request, request['part'])
    rows = {}
    for b in others:
        r = pair_distance(a, parts[b], pa_pose, pose_rt(request, b), within + 1.0)
        if r.get('d') is not None and r['d'] <= within + (r.get('band') or 0):
            rows[b] = r
    return {'ok': True, 'near': rows, 'ms': round((time.time() - started) * 1000)}


# ------------------------------------------------------------------ casting a part out along a leg

def grid_pairs(alo, ahi, blo, bhi, rlo, rhi, n=48):
    """Candidate pairs (i, j) of 2D boxes a_i and b_j that share a cell of an n x n grid over a region."""
    if not len(alo) or not len(blo):
        return np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64)
    cell = np.maximum(rhi - rlo, 1e-9) / n

    def cells(lo, hi):
        i0 = np.clip(np.floor((lo - rlo) / cell).astype(np.int64), 0, n - 1)
        i1 = np.clip(np.floor((hi - rlo) / cell).astype(np.int64), 0, n - 1)
        return i0, i1

    def expand(i0, i1):
        wx, wy = i1[:, 0] - i0[:, 0] + 1, i1[:, 1] - i0[:, 1] + 1
        cnt = wx * wy
        item = np.repeat(np.arange(len(cnt)), cnt)
        k = np.arange(int(cnt.sum())) - np.repeat(np.cumsum(cnt) - cnt, cnt)
        w = wx[item]
        return item, (i0[item, 0] + k % w) + (i0[item, 1] + k // w) * n

    a0, a1 = cells(alo, ahi)
    b0, b1 = cells(blo, bhi)
    ia, ca = expand(a0, a1)
    ib, cb = expand(b0, b1)
    order = np.argsort(cb, kind='stable')
    cb, ib = cb[order], ib[order]
    left, right = np.searchsorted(cb, ca, 'left'), np.searchsorted(cb, ca, 'right')
    cnt = right - left
    pa = np.repeat(ia, cnt)
    cell_of = np.repeat(ca, cnt)
    off = np.arange(int(cnt.sum())) - np.repeat(np.cumsum(cnt) - cnt, cnt)
    pb = ib[np.repeat(left, cnt) + off]
    # Each pair once: in the first cell of the two boxes' common cells.
    first = np.maximum(a0[pa, 0], b0[pb, 0]) + np.maximum(a0[pa, 1], b0[pb, 1]) * n
    keep = cell_of == first
    return pa[keep], pb[keep]


def cross2(a, b):
    return a[..., 0] * b[..., 1] - a[..., 1] * b[..., 0]


def segment_distance(p, a, b):
    """Distances from points p to segments ab (K x 3 each)."""
    ab = b - a
    t = np.clip(np.einsum('ij,ij->i', p - a, ab) / np.maximum(np.einsum('ij,ij->i', ab, ab), 1e-300), 0, 1)
    return np.linalg.norm(p - (a + t[:, None] * ab), axis=1)


def off_border(hit3, hit2, band, face, border, region):
    """Whether each hit (a point on a face, 3D and in the plane of projection) lies farther than its band
    from its face's own border (the face-boundary edges of the tessellation). A hit within the band of
    the border is a graze the tessellation cannot tell from a contact: two coincident surfaces (a shaft
    in a bore of its own size, a part on the plane its neighbour ends in) meet there in every
    tessellation of them, and in the solids they only touch."""
    ok = np.ones(len(hit3), dtype=bool)
    seg3, seg2, segface = border
    idx = np.nonzero(band > 1e-12)[0]
    if not len(idx) or not len(seg3):
        return ok
    grow = band[idx]
    i, j = grid_pairs(hit2[idx] - grow[:, None], hit2[idx] + grow[:, None], seg2.min(axis=1), seg2.max(axis=1), *region)
    same = (segface[j, 0] == face[idx[i]]) | (segface[j, 1] == face[idx[i]])
    i, j = i[same], j[same]
    if len(i):
        close = segment_distance(hit3[idx[i]], seg3[j, 0], seg3[j, 1]) <= grow[i]
        ok[idx[i[close]]] = False
    return ok


def vertex_face(P, Ph, pband, T, Th, tband, L, sign, region):
    """Points (2D P, depth Ph along the motion) against triangles (2D T, depths Th) that face them: the
    travel s at which each point enters a triangle, with the barycentric weights of the point there.
    sign +1: the points move (s = Th - Ph), -1: the triangles move toward the points (s = Ph - Th)."""
    empty = (np.zeros(0), np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64), np.zeros((0, 3)))
    if not len(P) or not len(T):
        return empty
    tlo, thi = T.min(axis=1), T.max(axis=1)
    i, j = grid_pairs(P, P, tlo, thi, *region)
    if not len(i):
        return empty
    p = P[i]
    a, b, c = T[j, 0], T[j, 1], T[j, 2]
    area = cross2(b - a, c - a)
    ok = np.abs(area) > 1e-14
    sgn = np.where(area >= 0, 1.0, -1.0)
    w0 = cross2(b - p, c - p) * sgn
    w1 = cross2(c - p, a - p) * sgn
    w2 = cross2(a - p, b - p) * sgn
    with np.errstate(divide='ignore', invalid='ignore'):
        inside = ok & (w0 >= -1e-12) & (w1 >= -1e-12) & (w2 >= -1e-12)
        wts = np.stack([w0, w1, w2], axis=1) / np.abs(area)[:, None]
        hT = np.einsum('ij,ij->i', wts, Th[j])
    s = (hT - Ph[i]) * sign
    keep = inside & np.isfinite(s) & (s >= -1e-6) & (s <= L)
    return s[keep], i[keep], j[keep], wts[keep]


def edge_edge(EA, EAh, eaband, EB, EBh, ebband, L, region):
    """Edges of the mover (2D, depths) against edges of the other part: where their projections cross
    robustly (each one's ends on either side of the other by more than the band), the travel at which
    they meet."""
    if not len(EA) or not len(EB):
        return np.zeros(0), np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64), np.zeros(0), np.zeros(0)
    i, j = grid_pairs(EA.min(axis=1), EA.max(axis=1), EB.min(axis=1), EB.max(axis=1), *region)
    if not len(i):
        z = np.zeros(0)
        return z, i, j, z, z
    p, r = EA[i, 0], EA[i, 1] - EA[i, 0]
    q, t = EB[j, 0], EB[j, 1] - EB[j, 0]
    den = cross2(r, t)
    lr, lt = np.linalg.norm(r, axis=1), np.linalg.norm(t, axis=1)
    band = eaband[i] + ebband[j]
    with np.errstate(divide='ignore', invalid='ignore'):
        # Signed distances of each edge's ends from the other edge's line.
        da0 = cross2(t, p - q) / lt
        da1 = cross2(t, p + r - q) / lt
        db0 = cross2(r, q - p) / lr
        db1 = cross2(r, q + t - p) / lr
        robust = (np.abs(den) > 1e-12 * np.maximum(lr * lt, 1e-300)) & (da0 * da1 < 0) & (db0 * db1 < 0)
        robust &= (np.minimum(np.abs(da0), np.abs(da1)) > np.maximum(band, 1e-9)) & (np.minimum(np.abs(db0), np.abs(db1)) > np.maximum(band, 1e-9))
        u = cross2(q - p, t) / den
        w = cross2(q - p, r) / den
    ha = EAh[i, 0] + u * (EAh[i, 1] - EAh[i, 0])
    hb = EBh[j, 0] + w * (EBh[j, 1] - EBh[j, 0])
    s = hb - ha
    keep = robust & np.isfinite(s) & (s >= -1e-6) & (s <= L) & (u >= 0) & (u <= 1) & (w >= 0) & (w <= 1)
    return s[keep], i[keep], j[keep], u[keep], w[keep]


def triangles_cross(t1, t2):
    """Whether triangles t1[k] and t2[k] cross (an edge of one through the other)."""
    k = len(t1)
    if not k:
        return np.zeros(0, dtype=bool)
    hit = np.zeros(k, dtype=bool)
    for a, b in ((0, 1), (1, 2), (2, 0)):
        hit |= segment_crosses_triangle(t1[:, a], t1[:, b], t2[:, 0], t2[:, 1], t2[:, 2])
        hit |= segment_crosses_triangle(t2[:, a], t2[:, b], t1[:, 0], t1[:, 1], t1[:, 2])
    return hit


def cast_solids(sa, ra, ta, sb, rb, tb, w, eps=1e-4):
    """The first travel along w (from rigid pose (ra, ta)) at which solid sa, moving, enters solid sb (at (rb, tb)):
    a vertex of one through a face of the other that faces the motion, or two edges meeting where the solids then
    interpenetrate and did not just before. None when it does not within the leg."""
    L = float(np.linalg.norm(w))
    if L <= 0:
        return None
    d = w / L
    u, v = basis(d)
    A, B = sa.topo, sb.topo
    VA, VB = A['v'] @ ra.T + ta, B['v'] @ rb.T + tb
    na_vecs, nb_vecs = sa.mesh.normal @ ra.T, sb.mesh.normal @ rb.T
    m = np.stack([u, v], axis=1)
    PA, PB = VA @ m, VB @ m
    hA, hB = VA @ d, VB @ d
    lo = np.maximum(PA.min(axis=0), PB.min(axis=0)) - 1e-6
    hi = np.minimum(PA.max(axis=0), PB.max(axis=0)) + 1e-6
    if np.any(lo > hi) or hB.max() < hA.min() - 1e-6 or hB.min() > hA.max() + L + 1e-6:
        return None
    region = (lo, hi)
    inA = np.all((PA >= lo) & (PA <= hi), axis=1) & (hA <= hB.max() + 1e-6)
    inB = np.all((PB >= lo) & (PB <= hi), axis=1) & (hB >= hA.min() - 1e-6)
    best = None

    def take(s, kind, detail):
        nonlocal best
        if len(s):
            k = int(np.argmin(s))
            if best is None or s[k] < best[0]:
                best = (max(float(s[k]), 0.0), kind, detail(k))

    # A's vertices into B's triangles that face them (their outward normal against the motion), kept off
    # the band of the face's own border.
    nb = nb_vecs @ d
    tj = np.nonzero(nb < -1e-9)[0]
    TBh = hB[B['tw'][tj]]
    TB = PB[B['tw'][tj]]
    keepT = np.all(TB.max(axis=1) >= lo, axis=1) & np.all(TB.min(axis=1) <= hi, axis=1) & (TBh.max(axis=1) >= hA.min() - 1e-6) & (TBh.min(axis=1) <= hA.max() + L + 1e-6)
    tj = tj[keepT]
    vi = np.nonzero(inA)[0]
    s, i, j, _ = vertex_face(PA[vi], hA[vi], A['vdefl'][vi], PB[B['tw'][tj]], hB[B['tw'][tj]], sb.mesh.defl[tj], L, 1.0, region)
    if len(s):
        band = A['vdefl'][vi[i]] + sb.mesh.defl[tj[j]]
        hit3 = VA[vi[i]] + s[:, None] * d
        keep = off_border(hit3, PA[vi[i]], band, sb.face_of[tj[j]], (VB[B['border']], PB[B['border']], B['borderFace']), region)
        s, i, j, band, hit3 = s[keep], i[keep], j[keep], band[keep], hit3[keep]
        take(s, 'vertex-face', lambda k: {'point': hit3[k], 'triB': int(tj[j[k]]), 'band': float(band[k])})
    # B's vertices into A's triangles that face the motion, kept off the band of A's face's border.
    na = na_vecs @ d
    ti = np.nonzero(na > 1e-9)[0]
    TA = PA[A['tw'][ti]]
    TAh = hA[A['tw'][ti]]
    keepA = np.all(TA.max(axis=1) >= lo, axis=1) & np.all(TA.min(axis=1) <= hi, axis=1) & (TAh.min(axis=1) <= hB.max() + 1e-6)
    ti = ti[keepA]
    qi = np.nonzero(inB)[0]
    s, i, j, _ = vertex_face(PB[qi], hB[qi], B['vdefl'][qi], PA[A['tw'][ti]], hA[A['tw'][ti]], sa.mesh.defl[ti], L, -1.0, region)
    if len(s):
        band = B['vdefl'][qi[i]] + sa.mesh.defl[ti[j]]
        # The hit on A where A is then: B's vertex, seen from A moved back by s.
        hit3 = VB[qi[i]] - s[:, None] * d
        keep = off_border(hit3, PB[qi[i]], band, sa.face_of[ti[j]], (VA[A['border']], PA[A['border']], A['borderFace']), region)
        s, i, j, band = s[keep], i[keep], j[keep], band[keep]
        take(s, 'face-vertex', lambda k: {'point': VB[qi[i[k]]], 'vertB': int(qi[i[k]]), 'band': float(band[k])})
    # Edges meeting, kept where the solids interpenetrate right after and did not right before.
    ea, eb = A['edges'], B['edges']
    EA, EB = PA[ea], PB[eb]
    ka = A['convex'] & np.all(EA.max(axis=1) >= lo, axis=1) & np.all(EA.min(axis=1) <= hi, axis=1) & (hA[ea].min(axis=1) <= hB.max() + 1e-6)
    kb = B['convex'] & np.all(EB.max(axis=1) >= lo, axis=1) & np.all(EB.min(axis=1) <= hi, axis=1) & (hB[eb].max(axis=1) >= hA.min() - 1e-6)
    ai, bi = np.nonzero(ka)[0], np.nonzero(kb)[0]
    s, i, j, uu, ww = edge_edge(EA[ai], hA[ea[ai]], A['edefl'][ai], EB[bi], hB[eb[bi]], B['edefl'][bi], L, region)
    if len(s):
        order = np.argsort(s)
        if best is not None:
            order = order[s[order] < best[0]]
        order = order[:4096]
        if len(order):
            ga, gb = ai[i[order]], bi[j[order]]
            # Each candidate's two triangles on either side, four pairs, a hair after and a hair before.
            ta4 = np.repeat(sa.mesh.tris[A['adj'][ga]], 2, axis=1) @ ra.T + ta   # (K, 4, 3, 3): a0 a0 a1 a1
            tb4 = np.tile(sb.mesh.tris[B['adj'][gb]], (1, 2, 1, 1)) @ rb.T + tb  # (K, 4, 3, 3): b0 b1 b0 b1
            k4 = len(order) * 4
            sk = s[order]
            after = triangles_cross((ta4 + ((sk + eps)[:, None, None, None]) * d).reshape(k4, 3, 3), tb4.reshape(k4, 3, 3)).reshape(-1, 4).any(axis=1)
            before = triangles_cross((ta4 + (np.maximum(sk - eps, 0.0)[:, None, None, None]) * d).reshape(k4, 3, 3), tb4.reshape(k4, 3, 3)).reshape(-1, 4).any(axis=1) & (sk > eps)
            ok = np.nonzero(after & ~before)[0]
            if len(ok):
                k = int(order[ok[0]])
                ga1, gb1 = int(ai[i[k]]), int(bi[j[k]])
                q = VB[eb[gb1, 0]] + ww[k] * (VB[eb[gb1, 1]] - VB[eb[gb1, 0]])
                take(np.array([s[k]]), 'edge-edge', lambda _k: {'point': q, 'edgeB': gb1, 'band': float(A['edefl'][ga1] + B['edefl'][gb1])})
    if best is None:
        return None
    s, kind, detail = best
    # The face of B met: the triangle a vertex went into, or of the triangles at B's vertex or edge, the one
    # that faces the motion most.
    if 'triB' in detail:
        tri = detail['triB']
    else:
        cand = np.nonzero(np.any(B['tw'] == detail['vertB'], axis=1))[0] if 'vertB' in detail else B['adj'][detail['edgeB']]
        tri = int(cand[np.argmin(nb_vecs[cand] @ d)])
    return {'s': s, 'kind': kind, 'point': r3(detail['point']), 'face': face_posed(sb.face(int(sb.face_of[tri])), rb, tb), 'band': detail['band'],
            'slope': round(float(abs(nb_vecs[tri] @ d)), 4)}


def seat_contact(pa, ra, ta, pb, rb, tb, touch):
    """Whether two parts touch or overlap where they are: by the tessellations' bounds."""
    r = ra.T @ rb
    t = ra.T @ (tb - ta)
    lb, ub, over = np.inf, np.inf, False
    for sa in pa.solids:
        for sb in pb.solids:
            low, high, _ = mesh_bounds(sa.mesh, sb.mesh, r, t, 1.0, within=touch)
            lb, ub = min(lb, low), min(ub, high)
    if lb <= 0.05:
        over = any(mesh_overlap(sa.mesh, sb.mesh, r, t) for sa in pa.solids for sb in pb.solids)
    return {'touch': bool(ub <= touch or over), 'overlap': bool(over), 'lb': float(max(lb, 0.0)), 'ub': float(ub)}


def seat_departure(pa, ra, ta, pb, rb, tb, w, touch):
    """The proof's seated-fit rule on a straight leg: follow contact until it leaves,
    or becomes deeper than the seat plus the 0.5 mm press fit allowance. Never skip
    a later feature of the same receiver merely because it touched at travel zero."""
    L = float(np.linalg.norm(w))
    d = w / L
    r = ra.T @ rb
    contact = lambda s, limit=touch: seat_contact(pa, ra, ta + s * d, pb, rb, tb, limit)
    depth = lambda s: max(mesh_deepest(a.mesh, b.mesh, r, ra.T @ (tb - ta - s * d)) for a in pa.solids for b in pb.solids)
    hair = min(0.3, L)
    if not contact(hair, touch / 2)['touch']:
        s = min(touch / 2, L)
        while s < hair and contact(s)['touch']:
            s = min(hair, s + touch / 2)
        return s, None
    baseline = max(depth(s) for s in [0, hair / 2, hair])
    along = lambda p, rot: float(np.dot(posed_box(p.box, rot, np.zeros(3))[1] - posed_box(p.box, rot, np.zeros(3))[0], np.abs(d)))
    follow = min(0.25, max(touch, min(along(pa, ra), along(pb, rb))) / 2)
    s = min(L, follow)
    while True:
        du = depth(s)
        if du > baseline + 0.5:
            fine = follow / 4
            looks = [(x, depth(x) > baseline + 0.5) for x in [s + n * fine for n in range(-3, 4)] if 0 < x <= L + 1e-12]
            for (x, deep), (_, next_deep) in zip(looks, looks[1:]):
                if deep and next_deep:
                    return x, {'s': x, 'kind': 'deeper-than-seated-fit', 'slope': 1, 'band': 0}
            # A depth spike its neighbours do not share is not resolved: the read answers it as not cleared, there.
            return s, {'s': s, 'kind': 'unresolved-seated-contact', 'slope': 1, 'band': 0}
        if not contact(s)['touch']:
            return s, None
        if s >= L:
            return None, None
        s = min(L, s + follow)


def cast_path(parts, request, movers, others, legs, boxes, start, all_parts, seat):
    """Per other part, the first travel along one path (legs in order) where a mover enters it."""
    hits = {}
    travelled = 0.0
    seated = {(mv, o) for o, c in seat.items() for mv in c['movers']} if request.get('seatedFit', False) else set()
    for leg_index, w in enumerate(legs):
        L = float(np.linalg.norm(w))
        if L <= 0:
            continue
        at = sum(legs[:leg_index], np.zeros(3))
        for o in others:
            if o in hits:
                continue
            ro, to = pose_rt(request, o)
            olo, ohi = posed_box(boxes[o], ro, to)
            best = None
            for mv in movers:
                rm, tm0 = start[mv]
                tm = tm0 + at
                released = 0.0
                if (mv, o) in seated:
                    released, entry = seat_departure(parts[mv], rm, tm, parts[o], ro, to, w, float(request.get('touch', 0.02)))
                    if entry is not None:
                        if best is None or entry['s'] < best['s']:
                            best = {**entry, 'mover': mv}
                        continue
                    if released is None:
                        continue
                    seated.remove((mv, o))
                    tm = tm + released * w / L
                remaining = w * (1 - released / L)
                mlo, mhi = posed_box(boxes[mv], rm, tm)
                slo, shi = np.minimum(mlo, mlo + remaining), np.maximum(mhi, mhi + remaining)
                if not (np.all(slo <= ohi + 0.05) and np.all(olo <= shi + 0.05)):
                    continue
                for sa in parts[mv].solids:
                    for sb in parts[o].solids:
                        h = cast_solids(sa, rm, tm, sb, ro, to, remaining)
                        if h:
                            h['s'] += released
                        if h and (best is None or h['s'] < best['s']):
                            best = {**h, 'mover': mv}
            if best:
                hits[o] = {**best, 'leg': leg_index, 'travel': travelled + best['s']}
        travelled += L
        if hits and not all_parts and min(h['travel'] for h in hits.values()) <= travelled:
            break
    return {'hits': hits, 'length': travelled}


def cast(state, request):
    """Movers along a path from their poses (each leg a displacement, in order), or along several paths
    (paths: [[legs]...]): per path and per other part, the first travel where a mover enters it and the
    face it meets, and at the start which parts the movers already touch."""
    started = time.time()
    # Following the seated fit is more work than the old first-entry cast. Keep
    # repeated immutable reads cheap without retaining another geometry scene.
    cache = state.setdefault('cast_answers', OrderedDict())
    cache_key = json.dumps(request, sort_keys=True)
    if cache_key in cache:
        cache.move_to_end(cache_key)
        return {**cache[cache_key], 'ms': round((time.time() - started) * 1000)}
    movers, others = list(request['movers']), [o for o in request['others'] if o not in request['movers']]
    parts = parts_in(state, request, [*movers, *others])
    paths = request['paths'] if 'paths' in request else [request['legs']]
    paths = [[np.asarray(x, dtype=np.float64) for x in legs] for legs in paths]
    touch = float(request.get('touch', 0.02))
    start = {m: pose_rt(request, m) for m in movers}
    boxes = {o: parts[o].box for o in [*movers, *others]}
    seat = {}
    for o in others:
        ro, to = pose_rt(request, o)
        olo, ohi = posed_box(boxes[o], ro, to)
        for mv in movers:
            rm, tm = start[mv]
            mlo, mhi = posed_box(boxes[mv], rm, tm)
            if np.all(mlo <= ohi + 0.05) and np.all(olo <= mhi + 0.05):
                c = seat_contact(parts[mv], rm, tm, parts[o], ro, to, touch)
                if c['touch']:
                    seat.setdefault(o, {'movers': [], 'overlap': False})
                    seat[o]['movers'].append(mv)
                    seat[o]['overlap'] |= c['overlap']
    results = [cast_path(parts, request, movers, others, legs, boxes, start, bool(request.get('all')), seat) for legs in paths]
    out = {'ok': True, 'seat': seat, 'ms': round((time.time() - started) * 1000)}
    if 'paths' in request:
        out['paths'] = results
    else:
        out.update(results[0])
    cache[cache_key] = out
    while len(cache) > 128:
        cache.popitem(last=False)
    return out


# ------------------------------------------------------------------ features of a part

def ray_hits(sol, origin, d, tmax=1.0e4):
    """Where a ray from origin along d crosses a solid's tessellation: (travel, triangle, entering) sorted."""
    m = sol.mesh
    a, b, c = m.tris[:, 0], m.tris[:, 1], m.tris[:, 2]
    e1, e2 = b - a, c - a
    h = np.cross(d, e2)
    det = np.einsum('ij,ij->i', e1, h)
    ok = np.abs(det) > 1e-14
    inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
    s = origin - a
    uu = inv * np.einsum('ij,ij->i', s, h)
    q = np.cross(s, e1)
    vv = inv * (q @ d)
    t = inv * np.einsum('ij,ij->i', e2, q)
    hit = ok & (uu >= -1e-9) & (vv >= -1e-9) & (uu + vv <= 1 + 1e-9) & (t > 1e-6) & (t <= tmax)
    idx = np.nonzero(hit)[0]
    order = np.argsort(t[idx])
    return [(float(t[idx[k]]), int(idx[k]), bool(m.normal[idx[k]] @ d < 0)) for k in order]


def inside(sol, p):
    c = BRepClass3d_SolidClassifier(sol.placed, gp_Pnt(*[float(x) for x in p]), 1e-6)
    return c.State() in (TopAbs_IN, TopAbs_ON)


def cylinders_of(sol):
    """The cylindrical faces of a solid as features: coaxial faces of one radius and one kind (a bore or
    a shaft) whose extents along the axis meet are one feature, with its extent and how much of the
    circle its faces cover."""
    lines = []
    for k in range(len(sol.faces)):
        tri = np.nonzero(sol.face_of == k)[0]
        if not len(tri):
            continue
        info = sol.face(k)
        if info['kind'] != 'cylinder':
            continue
        d, o, r = np.array(info['axis']), np.array(info['origin']), info['radius']
        pts = sol.mesh.tris[tri].reshape(-1, 3)
        for g in lines:
            if abs(abs(g['d'] @ d) - 1) < 1e-6 and np.linalg.norm(np.cross(o - g['o'], g['d'])) < 1e-3 and abs(g['r'] - r) < 1e-3 and g['bore'] == info['bore']:
                break
        else:
            g = {'d': d, 'o': o, 'r': r, 'bore': info['bore'], 'faces': []}
            lines.append(g)
        t = (pts - g['o']) @ g['d']
        radial = (pts - g['o']) - np.outer(t, g['d'])
        u, v = basis(g['d'])
        g['faces'].append((float(t.min()), float(t.max()), np.degrees(np.arctan2(radial @ v, radial @ u))))
    out = []
    for g in lines:
        faces = sorted(g['faces'], key=lambda f: f[0])
        run = None
        for f in faces:
            if run and f[0] <= run['t'][1] + 1e-3:
                run['t'] = (run['t'][0], max(run['t'][1], f[1]))
                run['angles'].append(f[2])
                run['faces'] += 1
            else:
                run = {'d': g['d'], 'o': g['o'], 'r': g['r'], 'bore': g['bore'], 't': (f[0], f[1]), 'angles': [f[2]], 'faces': 1}
                out.append(run)
    for g in out:
        a = np.sort(np.concatenate(g['angles']) % 360)
        gaps = np.diff(np.concatenate([a, [a[0] + 360]])) if len(a) else np.array([360.0])
        g['coverage'] = float(360 - max(0.0, float(gaps.max()) - 15.0)) if len(a) > 2 else 0.0
    return out


def end_state(sol, g, t, outward):
    """What is beyond one end of a cylindrical feature, a hair past it: material across the whole end
    (closed), material around a narrower opening (a step), nothing (open), or some of each."""
    d, o, r = g['d'], g['o'], g['r']
    u, v = basis(d)
    c = o + d * (t + outward * 0.05)
    ring = [inside(sol, c + 0.75 * r * (np.cos(a) * u + np.sin(a) * v)) for a in np.linspace(0, 2 * np.pi, 8, endpoint=False)]
    axis_in = inside(sol, c)
    if all(ring) and axis_in:
        return 'closed'
    if all(ring):
        return 'step'
    if not any(ring) and not axis_in:
        return 'open'
    return 'partly open'


def openness(sol, centre, d, reach):
    """From a point, along each of eight directions square to d: how far to the solid's material, or
    open (no material within reach)."""
    u, v = basis(d)
    out = []
    for k in range(8):
        a = k * np.pi / 4
        w = np.cos(a) * u + np.sin(a) * v
        hits = [h for h in ray_hits(sol, centre, w, reach) if h[2]]
        out.append({'dir': r3(w, 4), 'mm': round(hits[0][0], 3) if hits else None})
    return out


def features(state, request):
    started = time.time()
    part = parts_in(state, request, [request['part']])[request['part']]
    near_box = request.get('region')
    rows = []
    for si, sol in enumerate(part.solids):
        for g in cylinders_of(sol):
            d, o = g['d'], g['o']
            p0, p1 = o + d * g['t'][0], o + d * g['t'][1]
            if near_box is not None:
                lo, hi = np.array(near_box[:3]) - 2.0, np.array(near_box[3:]) + 2.0
                flo, fhi = np.minimum(p0, p1) - g['r'], np.maximum(p0, p1) + g['r']
                if np.any(flo > hi) or np.any(fhi < lo):
                    continue
            row = {'solid': si, 'kind': 'bore' if g['bore'] else 'shaft', 'diameter': round(2 * g['r'], 4), 'axis': r3(d, 6),
                   'from': r3(p0), 'to': r3(p1), 'length': round(g['t'][1] - g['t'][0], 4), 'coverageDeg': round(g['coverage'], 1), 'faces': g['faces']}
            if g['bore']:
                row['ends'] = [{'at': r3(p0), 'outward': r3(-d, 6), 'state': end_state(sol, g, g['t'][0], -1)},
                               {'at': r3(p1), 'outward': r3(d, 6), 'state': end_state(sol, g, g['t'][1], 1)}]
                lo, hi = part.box
                reach = float(np.linalg.norm(hi - lo))
                row['around'] = openness(sol, (p0 + p1) / 2, d, reach)
            rows.append(row)
    kinds = {}
    for sol in part.solids:
        for k in range(len(sol.faces)):
            kinds[sol.face(k)['kind']] = kinds.get(sol.face(k)['kind'], 0) + 1
    # The box in the part's own frame: its solids before their placement.
    own = Bnd_Box()
    for sol in part.solids:
        BRepBndLib.AddOptimal_s(sol.solid, own, False, False)
    return {'ok': True, 'features': rows, 'faceKinds': kinds, 'ownBox': list(own.Get()), 'matrix': part.matrix,
            'triangles': sum(len(s.mesh.tris) for s in part.solids), 'ms': round((time.time() - started) * 1000)}


# ------------------------------------------------------------------ a section through a plane

def chain(segments, tol=1e-6):
    """Segments (K x 2 x 2) joined end to end into polylines: (points, closed) each."""
    if not len(segments):
        return []
    keys = np.round(segments.reshape(-1, 2) / tol).astype(np.int64)
    uniq, inv = np.unique(keys, axis=0, return_inverse=True)
    inv = inv.reshape(-1, 2)
    pts = uniq * tol
    nbr = {}
    for k, (a, b) in enumerate(inv):
        if a == b:
            continue
        nbr.setdefault(int(a), []).append((int(b), k))
        nbr.setdefault(int(b), []).append((int(a), k))
    used = set()
    lines = []
    starts = sorted(nbr, key=lambda n: len(nbr[n]) != 1)   # open chains from their ends first
    for s in starts:
        for nxt, k in nbr[s]:
            if k in used:
                continue
            used.add(k)
            path = [s, nxt]
            cur = nxt
            while True:
                step = [(n, e) for n, e in nbr.get(cur, []) if e not in used]
                if not step:
                    break
                n, e = step[0]
                used.add(e)
                path.append(n)
                cur = n
                if n == s:
                    break
            lines.append((pts[path], path[0] == path[-1]))
    return lines


def simplify(points, tol):
    """Douglas-Peucker on a polyline."""
    if len(points) < 3:
        return points
    keep = np.zeros(len(points), dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        a, b = points[i], points[j]
        ab = b - a
        n = np.linalg.norm(ab)
        seg = points[i + 1:j] - a
        dist = np.abs(cross2(ab[None, :], seg)) / n if n > 1e-12 else np.linalg.norm(seg, axis=1)
        k = int(np.argmax(dist))
        if dist[k] > tol:
            keep[i + 1 + k] = True
            stack.append((i, i + 1 + k))
            stack.append((i + 1 + k, j))
    return points[keep]


def section(state, request):
    started = time.time()
    ids = list(request['parts'])
    parts = parts_in(state, request, ids)
    n = unit(request['normal'])
    origin = np.asarray(request['origin'], dtype=np.float64)
    u = unit(request['u']) if request.get('u') else basis(n)[0]
    v = np.cross(n, u)
    tol = float(request.get('simplify', 0.01))
    clip = request.get('clip')   # [u0, v0, u1, v1] in the plane, or none
    out = {}
    for occ in ids:
        r, t = pose_rt(request, occ)
        loops = []
        for sol in parts[occ].solids:
            tri = sol.mesh.tris @ r.T + t
            h = (tri - origin) @ n
            cut = (h.min(axis=1) < 0) & (h.max(axis=1) > 0)
            if not cut.any():
                continue
            T, H = tri[cut], h[cut]
            segs = []
            for a, b in ((0, 1), (1, 2), (2, 0)):
                cross = (H[:, a] < 0) != (H[:, b] < 0)
                with np.errstate(divide='ignore', invalid='ignore'):
                    f = H[:, a] / (H[:, a] - H[:, b])
                p = T[:, a] + f[:, None] * (T[:, b] - T[:, a])
                segs.append(np.where(cross[:, None], p, np.nan))
            segs = np.stack(segs, axis=1)   # (K, 3 edges, 3)
            pts2 = []
            for k in range(len(segs)):
                row = segs[k][~np.isnan(segs[k][:, 0])]
                if len(row) >= 2:
                    pts2.append(row[:2])
            if not pts2:
                continue
            seg = np.array(pts2) - origin
            seg2 = np.stack([seg @ u, seg @ v], axis=2)
            for pts, closed in chain(seg2):
                pts = simplify(pts, tol)
                if clip is not None:
                    lo, hi = np.array(clip[:2]), np.array(clip[2:])
                    if np.any(pts.max(axis=0) < lo) or np.any(pts.min(axis=0) > hi):
                        continue
                area = 0.5 * float(np.sum(pts[:-1, 0] * pts[1:, 1] - pts[1:, 0] * pts[:-1, 1])) if closed else 0.0
                loops.append({'closed': bool(closed), 'points': [[round(float(x), 3) + 0.0, round(float(y), 3) + 0.0] for x, y in pts],
                              'box': [round(float(x), 3) for x in (*pts.min(axis=0), *pts.max(axis=0))], 'area': round(area, 3)})
        if loops:
            out[occ] = loops
    return {'ok': True, 'u': r3(u, 6), 'v': r3(v, 6), 'loops': out, 'ms': round((time.time() - started) * 1000)}


# ------------------------------------------------------------------ the B-rep: faces, their surfaces, adjacency and contact

CURVE = {CT.GeomAbs_Line: 'line', CT.GeomAbs_Circle: 'circle', CT.GeomAbs_Ellipse: 'ellipse', CT.GeomAbs_Hyperbola: 'hyperbola',
         CT.GeomAbs_Parabola: 'parabola', CT.GeomAbs_BezierCurve: 'freeform', CT.GeomAbs_BSplineCurve: 'freeform', CT.GeomAbs_OffsetCurve: 'offset'}


def face_box(face, grow=0.0):
    b = Bnd_Box()
    BRepBndLib.AddOptimal_s(face, b, False, False)
    lo, hi = np.array(b.Get()[:3]), np.array(b.Get()[3:])
    return lo - grow, hi + grow


def face_posed(row, r, t):
    """A face row moved by rigid transform (r, t): points, directions, box and spline poles move with it."""
    if np.allclose(r, np.eye(3), atol=1e-12) and not np.any(t):
        return row
    out = dict(row)
    for k in ('point', 'origin', 'center'):
        if k in out:
            out[k] = r3(r @ np.array(out[k], dtype=np.float64) + t)
    for k in ('normal', 'axis'):
        if k in out:
            out[k] = r3(unit(r @ np.array(out[k], dtype=np.float64)), 6)
    if 'box' in out:
        lo, hi = posed_box((np.array(out['box'][:3], dtype=np.float64), np.array(out['box'][3:], dtype=np.float64)), r, t)
        out['box'] = r3(lo) + r3(hi)
    if 'bspline' in out:
        out['bspline'] = dict(out['bspline'], poles=[[r3(r @ np.array(p, dtype=np.float64) + t) for p in row_] for row_ in out['bspline']['poles']])
    return out


def bspline_of(face):
    """A B-spline face's defining data: degrees, poles (source frame), weights where rational, knots and multiplicities."""
    a = BRepAdaptor_Surface(face, True)
    if a.GetType() != ST.GeomAbs_BSplineSurface:
        return None
    b = a.BSpline()
    nu, nv = b.NbUPoles(), b.NbVPoles()
    rational = bool(b.IsURational() or b.IsVRational())
    out = {'degree': [b.UDegree(), b.VDegree()], 'rational': rational,
           'poles': [[r3([b.Pole(i, j).X(), b.Pole(i, j).Y(), b.Pole(i, j).Z()]) for j in range(1, nv + 1)] for i in range(1, nu + 1)],
           'uKnots': [round(b.UKnot(i), 6) for i in range(1, b.NbUKnots() + 1)], 'uMults': [b.UMultiplicity(i) for i in range(1, b.NbUKnots() + 1)],
           'vKnots': [round(b.VKnot(i), 6) for i in range(1, b.NbVKnots() + 1)], 'vMults': [b.VMultiplicity(i) for i in range(1, b.NbVKnots() + 1)],
           'uPeriodic': bool(b.IsUPeriodic()), 'vPeriodic': bool(b.IsVPeriodic())}
    if rational:
        out['weights'] = [[round(b.Weight(i, j), 6) for j in range(1, nv + 1)] for i in range(1, nu + 1)]
    return out


def brep_faces(sol):
    """Each face of a solid as the B-rep has it: its surface and the numbers that define it, area, orientation, box,
    edges by curve kind, and the faces it meets across its edges (by index in the solid)."""
    index = {}
    fmap = TopTools_IndexedMapOfShape()
    TopExp.MapShapes_s(sol.placed, TopAbs_FACE, fmap)
    for k, f in enumerate(sol.faces):
        index[fmap.FindIndex(f)] = k
    e2f = TopTools_IndexedDataMapOfShapeListOfShape()
    TopExp.MapShapesAndAncestors_s(sol.placed, TopAbs_EDGE, TopAbs_FACE, e2f)
    rows = []
    for k, f in enumerate(sol.faces):
        props = GProp_GProps()
        BRepGProp.SurfaceProperties_s(f, props)
        row = dict(sol.face(k))
        row['face'] = k
        row['area'] = round(props.Mass(), 4)
        row['orientation'] = 'reversed' if f.Orientation() == TopAbs_REVERSED else 'forward'
        spline = bspline_of(f) if row['kind'] == 'freeform' else None
        if spline:
            row['bspline'] = spline
        lo, hi = face_box(f)
        row['box'] = r3(lo) + r3(hi)
        emap = TopTools_IndexedMapOfShape()
        TopExp.MapShapes_s(f, TopAbs_EDGE, emap)
        curves, near = {}, set()
        for i in range(1, emap.Extent() + 1):
            edge = emap.FindKey(i)
            kind = CURVE.get(BRepAdaptor_Curve(TopoDS.Edge_s(edge)).GetType(), 'other')
            curves[kind] = curves.get(kind, 0) + 1
            for g in e2f.FindFromKey(edge):
                j = index.get(fmap.FindIndex(g))
                if j is not None and j != k:
                    near.add(j)
        row['edges'] = curves
        row['adjacent'] = sorted(near)
        rows.append(row)
    return rows


def solid_check(shape):
    """Whether a solid is closed (every shell without a free edge) and valid as the kernel checks it (BRepCheck): an
    open or invalid solid breaks volume and partition measures."""
    shells, e = [], TopExp_Explorer(shape, TopAbs_SHELL)
    while e.More():
        shells.append(BRep_Tool.IsClosed_s(e.Current()))
        e.Next()
    return {'closed': bool(shells) and all(shells), 'valid': bool(BRepCheck_Analyzer(shape).IsValid())}


def brep(state, request):
    started = time.time()
    occ = request['part']
    other = request.get('other')
    parts = parts_in(state, request, [occ] + ([other] if other else []))
    part = parts[occ]
    region = request.get('region')
    r, t = pose_rt(request, occ)
    solids, faces = [], []
    for si, sol in enumerate(part.solids):
        props = GProp_GProps()
        BRepGProp.VolumeProperties_s(sol.placed, props)
        c = props.CentreOfMass()
        counts = {}
        for kind, shape_kind in (('faces', TopAbs_FACE), ('edges', TopAbs_EDGE), ('vertices', TopAbs_VERTEX)):
            m = TopTools_IndexedMapOfShape()
            TopExp.MapShapes_s(sol.placed, shape_kind, m)
            counts[kind] = m.Extent()
        # Where a join places the part: its faces, box and centre move with it.
        rows = [face_posed(row, r, t) for row in brep_faces(sol)]
        kinds = {}
        for row in rows:
            kinds[row['kind']] = kinds.get(row['kind'], 0) + 1
        solids.append({'solid': si, 'volume': round(props.Mass(), 4), 'centre': r3(r @ np.array([c.X(), c.Y(), c.Z()]) + t), **counts, **solid_check(sol.placed), 'faceKinds': kinds})
        for row in rows:
            if region is not None:
                lo, hi = np.array(region[:3]), np.array(region[3:])
                if np.any(np.array(row['box'][:3]) > hi) or np.any(np.array(row['box'][3:]) < lo):
                    continue
            faces.append({'solid': si, **row})
    out = {'ok': True, 'solids': solids, 'faces': faces, 'matrix': part.matrix}
    if other:
        # The faces of the part within `touch` of the other's faces, each pair with its least distance (exact).
        touch = float(request.get('touch', 0.05))
        (ra, ta), (rb, tb) = pose_rt(request, occ), pose_rt(request, other)
        pairs = []
        for si, sa in enumerate(part.solids):
            for sj, sb in enumerate(parts[other].solids):
                fb = [(j, moved(g, rb, tb), face_box(moved(g, rb, tb), touch)) for j, g in enumerate(sb.faces)]
                for i, f in enumerate(sa.faces):
                    fa = moved(f, ra, ta)
                    alo, ahi = face_box(fa, touch)
                    for j, g, (blo, bhi) in fb:
                        if np.any(alo > bhi) or np.any(blo > ahi):
                            continue
                        d = BRepExtrema_DistShapeShape(fa, g)
                        if not d.IsDone() or d.Value() > touch:
                            continue
                        pa, pb = d.PointOnShape1(1), d.PointOnShape2(1)
                        pairs.append({'solid': si, 'face': i, 'otherSolid': sj, 'otherFace': j, 'distance': round(d.Value(), 5),
                                      'point': r3([pa.X(), pa.Y(), pa.Z()]), 'otherPoint': r3([pb.X(), pb.Y(), pb.Z()])})
        out['contact'] = pairs
        out['otherFaces'] = {f"{p['otherSolid']}:{p['otherFace']}": face_posed(dict(parts[other].solids[p['otherSolid']].face(p['otherFace'])), rb, tb) for p in pairs}
    out['ms'] = round((time.time() - started) * 1000)
    return out


# ------------------------------------------------------------------ resting on the bench

def hull_2d(points):
    """The convex hull of 2D points, counter-clockwise (Andrew's monotone chain), collinear points dropped."""
    pts = sorted(set(map(tuple, np.round(points, 5).tolist())))
    if len(pts) < 3:
        return np.array(pts, dtype=np.float64).reshape(-1, 2)

    def half(seq):
        out = []
        for p in seq:
            while len(out) >= 2 and (out[-1][0] - out[-2][0]) * (p[1] - out[-2][1]) - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0]) <= 1e-12:
                out.pop()
            out.append(p)
        return out

    lower, upper = half(pts), half(reversed(pts))
    return np.array(lower[:-1] + upper[:-1], dtype=np.float64)


def hull_area(h):
    if len(h) < 3:
        return 0.0
    x, y = h[:, 0], h[:, 1]
    return float(0.5 * (np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))))


def segment_gap(p, a, b):
    ab = b - a
    t = 0.0 if not np.any(ab) else float(np.clip(np.dot(p - a, ab) / np.dot(ab, ab), 0.0, 1.0))
    return float(np.linalg.norm(p - (a + t * ab)))


def hull_margin(h, c):
    """How far c lies inside the hull (its least distance to an edge), negative outside: the distance to the hull."""
    if len(h) == 0:
        return float('-inf')
    if len(h) == 1:
        return -float(np.linalg.norm(c - h[0]))
    if len(h) == 2 or hull_area(h) <= 1e-9:
        return -min(segment_gap(c, h[i], h[(i + 1) % len(h)]) for i in range(len(h)))
    inside = []
    for i in range(len(h)):
        a, b = h[i], h[(i + 1) % len(h)]
        e = b - a
        inside.append(float((e[0] * (c[1] - a[1]) - e[1] * (c[0] - a[0])) / np.linalg.norm(e)))
    if min(inside) >= 0:
        return min(inside)
    return -min(segment_gap(c, h[i], h[(i + 1) % len(h)]) for i in range(len(h)))


def mass_of(meshes):
    """The centre of mass of the tessellations at uniform density: their volume centroid (signed tetrahedra
    from the origin, each solid's triangles outward), or the centroid of their surface by area where a solid's
    volume is not positive or disagrees with its B-rep volume by more than 5 percent."""
    vol, moment, area, amoment, reliable = 0.0, np.zeros(3), 0.0, np.zeros(3), True
    for v, t, exact, _sol, _shift in meshes:
        a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
        six = np.einsum('ij,ij->i', a, np.cross(b, c))
        sv = float(six.sum()) / 6.0
        if sv <= 1e-9 or (exact is not None and exact > 0 and abs(sv - exact) > 0.05 * exact):
            reliable = False
        vol += sv
        moment += ((a + b + c) * six[:, None]).sum(axis=0) / 24.0
        ar = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)
        area += float(ar.sum())
        amoment += ((a + b + c) / 3.0 * ar[:, None]).sum(axis=0)
    if reliable and vol > 1e-9:
        return moment / vol, 'volume', vol
    return amoment / max(area, 1e-12), 'surface', vol


CONTACT_MM = 0.02      # the checks' contact distance: what touches the bench plane
POINT_MM = 0.05        # a contact narrower than this both ways is a point, narrower one way a line
FACING_COS = np.cos(np.radians(1.0))


def hull_width(h):
    """The least width of a convex polygon (its narrowest caliper) and its greatest extent."""
    if len(h) < 2:
        return 0.0, 0.0
    span = float(max(np.linalg.norm(h[i] - h[j]) for i in range(len(h)) for j in range(i + 1, len(h)))) if len(h) <= 400 else float(np.linalg.norm(h.max(axis=0) - h.min(axis=0)))
    if len(h) < 3:
        return 0.0, span
    width = float('inf')
    for i in range(len(h)):
        a, b = h[i], h[(i + 1) % len(h)]
        e = b - a
        n = np.linalg.norm(e)
        if n < 1e-12:
            continue
        width = min(width, float(np.max(np.abs((h[:, 0] - a[0]) * e[1] - (h[:, 1] - a[1]) * e[0]) / n)))
    return (0.0 if width == float('inf') else width), span


EDGE_SAMPLES = 32       # points along an edge by parameter, its ends included: a flat edge's shape, an other curve's search
FLAT_COS = np.cos(np.radians(0.1))   # a planar edge lies flat on the bench when its plane's normal is this close to the bench's


def edges_of(sol, k):
    """A solid's face's edges as a contact reads them (where the source places the solid): each edge's exact ends, its
    kind (line, conic or other) with what its own lowest point toward a direction needs (a circle's or an ellipse's
    centre, in-plane axes and radii; another curve's adaptor), the normal of its plane where its geometry is planar (a
    conic's own, another curve's where BRepLib_FindSurface proves it planar), its parameter range, and EDGE_SAMPLES
    points along it by parameter."""
    key = ('edges', k)
    if key not in sol.info:
        out = []
        explorer = TopExp_Explorer(sol.faces[k], TopAbs_EDGE)
        while explorer.More():
            edge = TopoDS.Edge_s(explorer.Current())
            explorer.Next()
            if BRep_Tool.Degenerated_s(edge):
                continue
            c = BRepAdaptor_Curve(edge)
            f, l = c.FirstParameter(), c.LastParameter()
            row = {'f': f, 'l': l, 'ends': np.array([point_of(c.Value(f)), point_of(c.Value(l))]),
                   'samples': np.array([point_of(c.Value(x)) for x in np.linspace(f, l, EDGE_SAMPLES)])}
            kind = c.GetType()
            if kind == CT.GeomAbs_Line:
                row['kind'] = 'line'
            elif kind in (CT.GeomAbs_Circle, CT.GeomAbs_Ellipse):
                circle = kind == CT.GeomAbs_Circle
                g = c.Circle() if circle else c.Ellipse()
                row.update(kind='conic', c=point_of(g.Location()), x=point_of(g.XAxis().Direction()), y=point_of(g.YAxis().Direction()),
                           a=g.Radius() if circle else g.MajorRadius(), b=g.Radius() if circle else g.MinorRadius(),
                           normal=point_of(g.Axis().Direction()))
            else:
                row.update(kind='other', curve=c)
                found = BRepLib_FindSurface(edge, 1e-7, True)
                if found.Found():
                    plane = BRepAdaptor_Surface(BRepBuilderAPI_MakeFace(found.Surface(), 1e-7).Face(), False)
                    if plane.GetType() == ST.GeomAbs_Plane:
                        row['normal'] = point_of(plane.Plane().Axis().Direction())
            out.append(row)
        sol.info[key] = out
    return sol.info[key]


def point_of(p):
    return np.array([p.X(), p.Y(), p.Z()])


def edge_lowest(row, d):
    """An edge's own lowest points toward d inside its parameter range, exact: none for a line (its ends are its
    extremes), a circle's or an ellipse's lowest point where the arc reaches it, and for another curve each local
    lowest sample refined along its parameter (golden section)."""
    if row['kind'] == 'line':
        return np.zeros((0, 3))
    if row['kind'] == 'conic':
        ang = float(np.arctan2(row['b'] * (row['y'] @ d), row['a'] * (row['x'] @ d)))
        ang = row['f'] + ((ang - row['f']) % (2 * np.pi))
        if ang > row['l'] + 1e-9:
            return np.zeros((0, 3))
        return (row['c'] + row['a'] * np.cos(ang) * row['x'] + row['b'] * np.sin(ang) * row['y'])[None, :]
    c, ss = row['curve'], np.linspace(row['f'], row['l'], EDGE_SAMPLES)
    h = row['samples'] @ d
    out = []
    g = (np.sqrt(5) - 1) / 2
    for i in range(1, EDGE_SAMPLES - 1):
        if h[i] >= h[i - 1] and h[i] >= h[i + 1]:
            lo, hi = ss[i - 1], ss[i + 1]
            for _ in range(40):
                m1, m2 = hi - g * (hi - lo), lo + g * (hi - lo)
                if point_of(c.Value(m1)) @ d >= point_of(c.Value(m2)) @ d:
                    hi = m2
                else:
                    lo = m1
            out.append(point_of(c.Value((lo + hi) / 2)))
    return np.array(out).reshape(-1, 3)


def on_face(face, p, tol=1e-4):
    """Whether a point (where the source places the solid) lies on the trimmed face, not only on its surface."""
    state = BRepClass_FaceClassifier(face, gp_Pnt(*map(float, p)), tol).State()
    return state in (TopAbs_IN, TopAbs_ON)


def generator_on_face(face, start, axis, s0, s1, samples=33, steps=14):
    """The part of the line start + s * axis, s in [s0, s1], that lies on the trimmed face: its two ends, or None
    where no sample of it does. Sampled, then each end found by bisection against the face's own boundary."""
    if s1 < s0:
        return None
    ss = np.linspace(s0, s1, samples) if s1 > s0 else np.array([s0])
    inside = [on_face(face, start + x * axis) for x in ss]
    hits = [i for i, ok in enumerate(inside) if ok]
    if not hits:
        return None

    def edge(a, b):
        # a is on the face, b is not: the boundary between them.
        for _ in range(steps):
            m = (a + b) / 2
            if on_face(face, start + m * axis):
                a = m
            else:
                b = m
        return a

    lo = ss[hits[0]] if hits[0] == 0 else edge(ss[hits[0]], ss[hits[0] - 1])
    hi = ss[hits[-1]] if hits[-1] == len(ss) - 1 else edge(ss[hits[-1]], ss[hits[-1] + 1])
    return lo, hi


def contact_points(meshes, d, u, w, top, tol):
    """What touches the bench plane, within tol of the lowest along d, in the plane (u, w). Only a plane facing the
    bench touches over an area: its corners and edge crossings, exact (its tessellation is the face). Everything else
    touches along a line or at points, never over the band of facets around it, and every line or point admitted is
    checked against the bench plane at every point of it (between the lowest less tol and the face's deflection
    beyond it) and is part of the trimmed face: a shaft's lowest generator where its axis lies in the plane and only
    the part of it on the face; a sphere's lowest point where it is on the face; otherwise every edge of the face by
    one rule: its exact ends and its own exact lowest point inside its parameter range, each kept only where it is on
    the plane, and the whole edge only where its exact geometry lies along the plane (a straight edge with both ends
    on it, a planar edge in the bench plane). Nothing touching at all: the lowest node.
    Answers the points in the plane and whether any of them came as a line (a segment, not separate points)."""
    low = top - tol
    out, lowest_all, lines_in = [], None, [False]
    for v, t, _exact, sol, xform in meshes:
        rot, shift = xform
        d_local = rot.T @ d
        h = v @ d
        near_tri = (h[t] >= low).any(axis=1)
        if not np.any(near_tri):
            continue
        by_face = {}
        for k in np.nonzero(near_tri)[0]:
            by_face.setdefault(int(sol.face_of[k]) if sol is not None else -1, []).append(k)
        for face, tris in by_face.items():
            tt = t[np.array(tris)]
            idx = np.unique(tt.reshape(-1))
            idx = idx[h[idx] >= low]
            if not len(idx):
                continue
            p3, hp = v[idx], h[idx]
            flat = np.stack([p3 @ u, p3 @ w], axis=1)
            if lowest_all is None or float(np.max(hp)) > lowest_all[0]:
                lowest_all = (float(np.max(hp)), flat[int(np.argmax(hp))][None, :])
            if sol is None or face < 0:
                out.append(flat)
                continue
            info = sol.face(face)
            kind = info.get('kind')
            mine = sol.face_of == face
            slack = float(np.max(sol.mesh.defl[mine], initial=0.0)) + 1e-6

            def in_plane(pts):
                hh = (np.atleast_2d(pts) @ rot.T + shift) @ d
                return bool(len(hh)) and bool(np.all((hh >= low) & (hh <= top + slack)))

            def keep(pts, line=False):
                q = np.atleast_2d(pts) @ rot.T + shift
                out.append(np.stack([q @ u, q @ w], axis=1))
                lines_in[0] = lines_in[0] or line

            if kind == 'plane' and abs(float((rot @ unit(info.get('normal', [0, 0, 0]))) @ d)) >= FACING_COS:
                pts = [p3]
                for i, j in ((0, 1), (1, 2), (2, 0)):
                    hi, hj = h[tt[:, i]], h[tt[:, j]]
                    cross = (hi >= low) != (hj >= low)
                    if np.any(cross):
                        pi, pj = v[tt[cross, i]], v[tt[cross, j]]
                        pts.append(pi + ((low - hi[cross]) / (hj[cross] - hi[cross]))[:, None] * (pj - pi))
                q = np.concatenate(pts)
                out.append(np.stack([q @ u, q @ w], axis=1))
                lines_in[0] = True
                continue
            if kind == 'sphere':
                # Its own lowest point, where the trimmed patch has it; else the patch touches at its edges.
                low_pt = np.asarray(info['center'], dtype=np.float64) + float(info['radius']) * d_local
                if in_plane(low_pt) and on_face(sol.faces[face], low_pt):
                    keep(low_pt)
                    continue
            if kind == 'cylinder' and not info.get('bore'):
                # The shaft's lowest generator: only with its axis in the plane, only the part of it on the trimmed
                # face, and only where every point of that part is on the plane. An inclined shaft touches at its rim,
                # a shaft cut short of its lowest generator along its real edges.
                a = unit(info['axis'])
                e = d_local - (d_local @ a) * a
                every = np.unique(t[mine].reshape(-1))
                s_all = ((v[every] - shift) @ rot) @ a
                if np.linalg.norm(e) > 1e-9 and abs(float(a @ d_local)) * float(s_all.max() - s_all.min()) <= tol:
                    start = np.asarray(info['origin'], dtype=np.float64) + float(info['radius']) * unit(e)
                    s_rel = s_all - float(start @ a)
                    span = generator_on_face(sol.faces[face], start, a, float(s_rel.min()), float(s_rel.max()))
                    if span is not None:
                        line = start + np.linspace(span[0], span[1], 9)[:, None] * a
                        if in_plane(line):
                            keep(line[[0, -1]], line=True)
                            continue
            # Every edge of the face alike: its exact ends and its own exact lowest point inside its range, each kept
            # only on the plane. The whole edge counts only where its exact geometry lies along the plane: a straight
            # edge with both ends on it, a planar edge whose plane is the bench plane (its points by parameter).
            for row in edges_of(sol, face):
                ends = [p for p in row['ends'] if in_plane(p)]
                if len(ends) == 2 and row['kind'] == 'line':
                    keep(np.array(ends), line=True)
                    continue
                if 'normal' in row and abs(float((rot @ unit(row['normal'])) @ d)) >= FLAT_COS and in_plane(row['samples']):
                    keep(row['samples'], line=True)
                    continue
                if ends:
                    keep(np.array(ends))
                lowest = [p for p in edge_lowest(row, d_local) if in_plane(p)]
                if lowest:
                    keep(np.array(lowest))
    if not out and lowest_all is not None:
        out.append(lowest_all[1])
    return (np.concatenate(out) if out else np.zeros((0, 2))), lines_in[0]


SETTLE_SHARE = 0.03     # a part settles onto everything within this share of its largest extent of the lowest point
SETTLE_MIN_MM = 0.2


def settled_area(meshes, d, u, w, settle):
    """The footprint a part settles on put down along d: the convex hull, in the bench plane, of every vertex within
    settle of the lowest along d. A part rocks onto its bumps, bosses and ribs (a phone with a camera bump lies on its
    back), so this is what it lies on, with no search for the rocking angle."""
    top = max(float(np.max(v @ d)) for v, _t, _e, _s, _x in meshes)
    near = [v[(v @ d) >= top - settle] for v, _t, _e, _s, _x in meshes]
    pts = np.concatenate([np.stack([p @ u, p @ w], axis=1) for p in near if len(p)]) if any(len(p) for p in near) else np.zeros((0, 2))
    return hull_area(hull_2d(pts)) if len(pts) >= 3 else 0.0


def rest_on(meshes, d, centre, tol, band, settle=SETTLE_MIN_MM):
    """The parts put down with direction d toward the bench. What touches: the points within tol (the contact
    distance) of the lowest along d, curved faces reduced to the line or point they touch with, and its kind: an
    area, a line or a point. Its footprint (the convex hull's area in the bench plane), how far the centre of mass
    projects inside it (or how far beside a line or point), and the centre's height. Within band: the footprint
    it would settle on if it rocked onto everything that close, a measure only, never its support."""
    d = unit(d)
    u, w = basis(d)
    top = max(float(np.max(v @ d)) for v, _t, _e, _s, _x in meshes)
    c2 = np.array([float(centre @ u), float(centre @ w)])
    flat, lined = contact_points(meshes, d, u, w, top, tol)
    hull = hull_2d(flat)
    width, span = hull_width(hull)
    area = hull_area(hull)
    # An area: a plane facing the bench, or lines and points apart from each other (two rods, the edges of a channel).
    # Else a line where one touches along a segment, else points: one, or separate ones it rocks across.
    kind = 'area' if len(hull) >= 3 and width >= POINT_MM else 'line' if lined and span >= POINT_MM else 'point'
    points = len({(round(float(x) / POINT_MM), round(float(y) / POINT_MM)) for x, y in flat}) if kind == 'point' else 0
    near = hull_2d(contact_points(meshes, d, u, w, top, band)[0]) if band > tol else hull
    return {'contact': kind, 'area': round(area if kind == 'area' else 0.0, 3), 'margin': round(hull_margin(hull, c2), 4),
            'height': round(top - float(centre @ d), 4), 'lengthMm': round(span, 3), 'widthMm': round(width, 3),
            'nearArea': round(hull_area(near), 3), 'settledArea': round(settled_area(meshes, d, u, w, settle), 3),
            'contacts': int(len(flat)), 'hull': int(len(hull)), 'points': points}


def rest(state, request):
    """For parts at their seats (posed), put down along each direction: what touches, its footprint, whether the
    centre of mass is over it, and the centre's height. Directions and answers are in the source frame."""
    started = time.time()
    ids = list(request['parts'])
    parts = parts_in(state, request, ids)
    tol = float(request.get('tol', CONTACT_MM))
    band = float(request.get('band', 0.2))
    meshes = []
    for occ in ids:
        r, t = pose_rt(request, occ)
        for sol in parts[occ].solids:
            props = GProp_GProps()
            exact = None
            try:
                BRepGProp.VolumeProperties_s(sol.placed, props)
                exact = abs(float(props.Mass()))
            except Exception:   # no exact volume: the mesh volume stands alone
                exact = None
            meshes.append((sol.mesh.vertices @ r.T + t, sol.mesh.triangles, exact, sol, (r, t)))
    if not meshes:
        return {'ok': True, 'faces': [], 'centre': None, 'method': None, 'volume': 0.0, 'ms': round((time.time() - started) * 1000)}
    centre, method, volume = mass_of(meshes)
    lo = np.min(np.concatenate([v for v, _t, _e, _s, _x in meshes]), axis=0)
    hi = np.max(np.concatenate([v for v, _t, _e, _s, _x in meshes]), axis=0)
    settle = max(SETTLE_MIN_MM, SETTLE_SHARE * float(np.max(hi - lo)))
    rows = [rest_on(meshes, np.asarray(d, dtype=np.float64), centre, tol, band, settle) for d in request['dirs']]
    return {'ok': True, 'faces': rows, 'centre': r3(centre), 'method': method, 'volume': round(volume, 3), 'settleMm': round(settle, 3),
            'ms': round((time.time() - started) * 1000)}


# ------------------------------------------------------------------ the worker

HANDLERS = {'load': load, 'distance': distance, 'nearby': nearby, 'cast': cast, 'features': features, 'section': section, 'brep': brep, 'rest': rest}


def profiled(fn, state, request):
    """A request answered under the profiler when JOINS_READS_PROFILE names a folder: a slow one leaves its
    statistics there."""
    folder = os.environ.get('JOINS_READS_PROFILE')
    if not folder:
        return fn(state, request)
    import cProfile
    import pstats
    prof = cProfile.Profile()
    started = time.time()
    reply = prof.runcall(fn, state, request)
    if time.time() - started > 0.3:
        with open(os.path.join(folder, f'{fn.__name__}-{int(started * 1000)}.txt'), 'w', encoding='utf-8') as out:
            out.write(json.dumps({k: v for k, v in request.items() if k in ('movers', 'others', 'paths', 'legs', 'pairs', 'part')}) + chr(10))
            pstats.Stats(prof, stream=out).sort_stats('cumulative').print_stats(40)
    return reply


def answer(state, request):
    for name, fn in HANDLERS.items():
        if request.get(name):
            try:
                return profiled(fn, state, request)
            except NotLoaded as missing:
                return {'ok': False, 'error': f'not loaded in this worker: {missing}', 'reload': True}
    return {'ok': False, 'error': 'unknown request'}


def main():
    if sys.argv[1:] != ['--worker']:
        raise SystemExit('usage: joins_reads.py --worker')
    # OCCT prints transfer statistics on stdout: the protocol keeps its own copy of the descriptor.
    protocol = os.dup(1)
    os.dup2(2, 1)
    out = os.fdopen(protocol, 'w', encoding='utf-8')
    sys.stdout = sys.stderr
    state = {}
    out.write(json.dumps({'ready': True, 'pid': os.getpid()}) + '\n')
    out.flush()
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            reply = answer(state, json.loads(line))
        except Exception as error:   # every failure is an answer, never a dead pipe
            reply = {'ok': False, 'error': f'{type(error).__name__}: {error}'}
        out.write(json.dumps(reply) + '\n')
        out.flush()


if __name__ == '__main__':
    main()
