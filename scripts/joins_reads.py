import json
import os
import sys
from collections import Counter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
import joins_flatten_step as F  # noqa: E402
from joins_flatten_step import _ok, boxes_overlap, unit  # noqa: E402
from joins_meshdist import (  # noqa: E402
    _E1, _E1N, _E2, _E2N, _dot, _near_batches, _pose_tris, bounds as mesh_bounds,
    deepest as mesh_deepest, overlap as mesh_overlap, point_triangle_d2,
    segment_segment_d2, triangle_triangle_d, triangles_cross,
)

from OCP.BRep import BRep_Tool  # noqa: E402
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface  # noqa: E402
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace  # noqa: E402
from OCP.BRepCheck import BRepCheck_Analyzer  # noqa: E402
from OCP.BRepClass import BRepClass_FaceClassifier  # noqa: E402
from OCP.BRepExtrema import BRepExtrema_DistShapeShape  # noqa: E402
from OCP.BRepGProp import BRepGProp, BRepGProp_Face  # noqa: E402
from OCP.BRepLib import BRepLib_FindSurface  # noqa: E402
from OCP.GeomAbs import GeomAbs_CurveType as CT, GeomAbs_SurfaceType as ST  # noqa: E402
from OCP.gp import gp_Pnt, gp_Vec  # noqa: E402
from OCP.GProp import GProp_GProps  # noqa: E402
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN, TopAbs_ON, TopAbs_REVERSED, TopAbs_SHELL, TopAbs_VERTEX  # noqa: E402
from OCP.TopExp import TopExp  # noqa: E402
from OCP.TopoDS import TopoDS  # noqa: E402
from OCP.TopTools import TopTools_IndexedDataMapOfShapeListOfShape, TopTools_IndexedMapOfShape  # noqa: E402

DESIGNS_KEPT, NotLoaded = 3, F.NotLoaded
SURFACE = {ST.GeomAbs_Plane: 'plane', ST.GeomAbs_Cylinder: 'cylinder', ST.GeomAbs_Cone: 'cone', ST.GeomAbs_Sphere: 'sphere',
           ST.GeomAbs_Torus: 'torus', ST.GeomAbs_BezierSurface: 'freeform', ST.GeomAbs_BSplineSurface: 'freeform',
           ST.GeomAbs_SurfaceOfRevolution: 'revolved', ST.GeomAbs_SurfaceOfExtrusion: 'extruded', ST.GeomAbs_OffsetSurface: 'offset'}
CURVE = {CT.GeomAbs_Line: 'line', CT.GeomAbs_Circle: 'circle', CT.GeomAbs_Ellipse: 'ellipse', CT.GeomAbs_Hyperbola: 'hyperbola',
         CT.GeomAbs_Parabola: 'parabola', CT.GeomAbs_BezierCurve: 'freeform', CT.GeomAbs_BSplineCurve: 'freeform', CT.GeomAbs_OffsetCurve: 'offset'}
CONTACT_MM, POINT_MM, EDGE_SAMPLES, SETTLE_SHARE, SETTLE_MIN_MM = 0.02, 0.05, 32, 0.03, 0.2
SEAT_FIT_MM, FACING_WIDTH_MM, FACING_SLOPE = 0.5, 0.05, 0.02
FACING_COS, FLAT_COS = np.cos(np.radians(1.0)), np.cos(np.radians(0.1))

def point_of(p): return np.array([p.X(), p.Y(), p.Z()])
def r3(v, digits=4): return [round(float(x), digits) + 0.0 for x in v]
def face_kinds(rows): return dict(Counter(row['kind'] for row in rows))
def pose_rt(request, occ): return F.pose_rt(request.get('poses'), occ)
def _split_box(b): n = len(b) // 2; return np.asarray(b[:n], dtype=np.float64), np.asarray(b[n:], dtype=np.float64)
def cross2(a, b): return a[..., 0] * b[..., 1] - a[..., 1] * b[..., 0]
def hull_area(h): return float(0.5 * cross2(h, np.roll(h, -1, axis=0)).sum()) if len(h) >= 3 else 0.0
def on_face(face, p, tol=1e-4): return BRepClass_FaceClassifier(face, gp_Pnt(*map(float, p)), tol).State() in (TopAbs_IN, TopAbs_ON)


def basis(d):
    u = unit(np.cross(d, np.array([1.0, 0.0, 0.0]) if abs(d[0]) < 0.9 else np.array([0.0, 1.0, 0.0])))
    return u, np.cross(d, u)


def shape_map(shape, kind):
    m = TopTools_IndexedMapOfShape()
    TopExp.MapShapes_s(shape, kind, m)
    return m


class Solid:
    def __init__(self, solid, loc):
        self.solid, self.loc = solid, loc
        self.mesh = F.mesh_of(solid, loc, F.MESH_DEFLECTION)
        self.placed, self.faces, self.face_of = self.mesh.placed, self.mesh.cad_faces, self.mesh.triangle_faces
        self.info, self._topo = {}, None

    def face(self, k):
        if k not in self.info:
            self.info[k] = face_info(self.faces[k])
        return self.info[k]

    @property
    def topo(self):
        if self._topo is None:
            m = self.mesh
            wv, inv = np.unique(np.round(m.vertices, 6), axis=0, return_inverse=True)
            tw = inv.reshape(-1)[m.triangles]
            nt, nv = len(tw), len(wv)
            e = tw[:, [[0, 1], [1, 2], [2, 0]]].reshape(-1, 2)
            ucode, einv = np.unique(e.min(axis=1) * nv + e.max(axis=1), return_inverse=True)
            einv, ne = einv.reshape(-1), len(ucode)
            owner, order, count = np.repeat(np.arange(nt), 3), np.argsort(einv, kind='stable'), np.bincount(einv, minlength=ne)
            ends = np.cumsum(count) - 1
            starts = ends - count + 1
            of = self.face_of[owner[order]]
            boundary = (count == 1) | (np.minimum.reduceat(of, starts) != np.maximum.reduceat(of, starts)) if ne else np.zeros(0, dtype=bool)
            adj = np.stack([owner[order][starts], owner[order][ends]], axis=1)
            vdefl = np.zeros(nv)
            np.maximum.at(vdefl, tw.reshape(-1), np.repeat(m.defl, 3))
            edges = np.stack([ucode // nv, ucode % nv], axis=1) if nv else np.zeros((0, 2), dtype=np.int64)
            border, opp = np.nonzero(boundary)[0], tw[adj[:, 1]]
            other = (opp != edges[:, 0:1]) & (opp != edges[:, 1:2])
            vo = wv[np.where(other.any(axis=1), opp[np.arange(ne), np.argmax(other, axis=1)], edges[:, 0])] if ne else np.zeros((0, 3))
            diff = vo - wv[edges[:, 0]]
            convex = (count != 2) | (_dot(m.normal[adj[:, 0]], diff) < -1e-7 * np.maximum(np.linalg.norm(diff, axis=1), 1e-9))
            self._topo = {'v': wv, 'tw': tw, 'edges': edges, 'adj': adj, 'vdefl': vdefl,
                          'edefl': np.maximum(m.defl[adj[:, 0]], m.defl[adj[:, 1]]),
                          'border': edges[border], 'borderFace': self.face_of[adj[border]], 'convex': convex}
        return self._topo


class Part:
    def __init__(self, items):
        self.solids = [Solid(solid, loc) for solid, loc in items]
        self.matrix = F.matrix_of(items[0][1]) if items else F.IDENTITY

    @property
    def box(self):
        return np.min([s.mesh.box[0] for s in self.solids], axis=0), np.max([s.mesh.box[1] for s in self.solids], axis=0)


def face_info(face):
    s = BRepAdaptor_Surface(face, True)
    kind, p, n = SURFACE.get(s.GetType(), 'other'), gp_Pnt(), gp_Vec()
    BRepGProp_Face(face).Normal((s.FirstUParameter() + s.LastUParameter()) / 2, (s.FirstVParameter() + s.LastVParameter()) / 2, p, n)
    normal, q, out = unit(point_of(n)), point_of(p), {'kind': kind}
    if kind == 'plane':
        out.update(normal=r3(normal, 6), point=r3(q))
    elif kind in ('cylinder', 'cone'):
        g = s.Cylinder() if kind == 'cylinder' else s.Cone()
        ax = g.Axis()
        o, d = point_of(ax.Location()), point_of(ax.Direction())
        out.update(axis=r3(d, 6), origin=r3(o), bore=bool(np.dot(normal, (q - o) - np.dot(q - o, d) * d) < 0))
        out.update({'radius': round(g.Radius(), 4)} if kind == 'cylinder' else {'semiAngleDeg': round(np.degrees(g.SemiAngle()), 3), 'refRadius': round(g.RefRadius(), 4)})
    elif kind in ('sphere', 'torus'):
        g = s.Sphere() if kind == 'sphere' else s.Torus()
        out.update(center=r3(point_of(g.Location())), radius=round(g.Radius() if kind == 'sphere' else g.MinorRadius(), 4))
    return out


def load(state, request):
    parts = F.lru_touch(state.setdefault('designs', {}), request['key'], DESIGNS_KEPT, dict)
    known = F.ensure(state.setdefault('sources', {}), request['source'])
    unloaded = {f: {k: v for k, v in request.get(f, {}).items() if k not in parts} for f in ('occ', 'local')}
    found, why = F.parts_of(known, {**unloaded, **{f: request.get(f, {}) for f in ('partFrames', 'transforms', 'without')}}) if any(unloaded.values()) else ({}, {})
    triangles = 0
    for occ, items in found.items():
        try:
            parts[occ] = Part(items)
            triangles += sum(len(s.mesh.tris) for s in parts[occ].solids)
        except Exception as error:
            why[occ] = f'no tessellation: {error}'
    asked = F.asked_ids(request)
    present = asked & set(parts)
    return _ok(loaded=sorted(present), missing=sorted(asked - set(parts)), why=why,
               placed={occ: parts[occ].matrix for occ in present},
               boxes={occ: [float(v) for v in np.concatenate(parts[occ].box)] for occ in present if parts[occ].solids}, triangles=triangles)


def parts_in(state, request, ids):
    designs = state.setdefault('designs', {})
    if request['key'] not in designs:
        raise NotLoaded(f'not loaded in this worker: {request["key"]}')
    parts = designs[request['key']]
    if lost := [i for i in ids if i not in parts]:
        raise NotLoaded(f'not loaded in this worker: {", ".join(lost)}')
    return parts


def closest_triangles(t1, t2):
    p, tri = np.vstack([t1, t2]), np.vstack([np.broadcast_to(t2, (3, 3, 3)), np.broadcast_to(t1, (3, 3, 3))])
    dv, qv = point_triangle_d2(p, tri[:, 0], tri[:, 1], tri[:, 2], return_q=True)
    de, c1, c2 = segment_segment_d2(t1[list(_E1)], t1[list(_E1N)], t2[list(_E2)], t2[list(_E2N)], return_pts=True)
    d2, qa, qb = np.concatenate([dv, de]), np.vstack([t1, qv[3:], c1]), np.vstack([qv[:3], t2, c2])
    k = int(np.argmin(d2))
    return float(np.sqrt(max(d2[k], 0.0))), qa[k], qb[k]


def exact_distance(pa, pb, pa_pose, pb_pose, reach):
    (ra, ta), (rb, tb), best = pa_pose, pb_pose, None
    r, t = F.rel_pose(ra, ta, rb, tb)
    for sa in pa.solids:
        for sb in pb.solids:
            tb3, pairs = _pose_tris(sb.mesh.tris, r, t), set()
            for i, j, _ in _near_batches(sa.mesh, sb.mesh, tb3.min(axis=1), tb3.max(axis=1), lambda: reach):
                near = triangle_triangle_d(sa.mesh.tris[i], tb3[j]) <= reach
                pairs.update(zip(sa.face_of[i[near]].tolist(), sb.face_of[j[near]].tolist()))
            for fa, fb in sorted(pairs)[:256]:
                ext = BRepExtrema_DistShapeShape(F.move_shape(sa.faces[fa], ra, ta), F.move_shape(sb.faces[fb], rb, tb))
                if ext.IsDone() and ext.NbSolution() >= 1 and (best is None or ext.Value() < best['d']):
                    best = {'d': float(ext.Value()), 'a': r3(point_of(ext.PointOnShape1(1))), 'b': r3(point_of(ext.PointOnShape2(1))),
                            'faceA': face_posed(sa.face(fa), ra, ta), 'faceB': face_posed(sb.face(fb), rb, tb), 'facePairs': len(pairs)}
    return best


def pair_distance(pa, pb, pa_pose, pb_pose, cap, exact=False):
    (ra, ta), (rb, tb) = pa_pose, pb_pose
    r, t = F.rel_pose(ra, ta, rb, tb)
    best, lb, ub, reach = None, np.inf, np.inf, np.inf
    for sa in pa.solids:
        for sb in pb.solids:
            low, high, dm, ij = mesh_bounds(sa.mesh, sb.mesh, r, t, cap, return_pair=True)
            lb, ub = min(lb, low), min(ub, high)
            if ij is not None:
                reach = min(reach, dm + sa.mesh.dmax + sb.mesh.dmax + 1e-6)
                if best is None or dm < best[0]:
                    best = (dm, sa, ij[0], sb, ij[1])
    out = {'lb': float(max(lb, 0.0)) if np.isfinite(lb) else None, 'ub': float(ub) if np.isfinite(ub) else None}
    if best is None:
        return {**out, 'within': False, 'cap': cap}
    d, sa, i, sb, j = best
    _, qa, qb = closest_triangles(sa.mesh.tris[i], _pose_tris(sb.mesh.tris[j], r, t))
    out.update(d=d, a=r3(ra @ qa + ta), b=r3(ra @ qb + ta), faceA=face_posed(sa.face(int(sa.face_of[i])), ra, ta),
               faceB=face_posed(sb.face(int(sb.face_of[j])), rb, tb), band=float(sa.mesh.defl[i] + sb.mesh.defl[j]))
    if d <= 0.05:
        out['overlap'] = bool(any(mesh_overlap(x.mesh, y.mesh, r, t) for x in pa.solids for y in pb.solids))
    if exact:
        out['exact'] = exact_distance(pa, pb, pa_pose, pb_pose, reach)
    return out


def distance(state, request):
    parts = parts_in(state, request, sorted({x for pair in request['pairs'] for x in pair}))
    cap, exact = float(request.get('cap', 1.0e4)), bool(request.get('exact'))
    return _ok(pairs=[pair_distance(parts[a], parts[b], pose_rt(request, a), pose_rt(request, b), cap, exact) for a, b in request['pairs']])


def nearby(state, request):
    others, within = list(request['others']), float(request['within'])
    parts = parts_in(state, request, [request['part'], *others])
    a, pa_pose, rows = parts[request['part']], pose_rt(request, request['part']), {}
    for b in others:
        r = pair_distance(a, parts[b], pa_pose, pose_rt(request, b), within + 1.0)
        if r.get('d') is not None and r['d'] <= within + (r.get('band') or 0):
            rows[b] = r
    return _ok(near=rows)


def spread(count):
    return np.arange(int(count.sum())) - np.repeat(np.cumsum(count) - count, count)


def grid_pairs(alo, ahi, blo, bhi, rlo, rhi, n=48):
    if not len(alo) or not len(blo):
        return np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64)
    cell = np.maximum(rhi - rlo, 1e-9) / n
    idx_of = lambda x: np.clip(np.floor((x - rlo) / cell).astype(np.int64), 0, n - 1)

    def expand(i0, i1):
        wx = i1[:, 0] - i0[:, 0] + 1
        cnt = wx * (i1[:, 1] - i0[:, 1] + 1)
        item = np.repeat(np.arange(len(cnt)), cnt)
        k, w = spread(cnt), wx[item]
        return item, (i0[item, 0] + k % w) + (i0[item, 1] + k // w) * n

    a0, a1, b0, b1 = idx_of(alo), idx_of(ahi), idx_of(blo), idx_of(bhi)
    ia, ca = expand(a0, a1)
    ib, cb = expand(b0, b1)
    order = np.argsort(cb, kind='stable')
    cb, ib = cb[order], ib[order]
    left, right = np.searchsorted(cb, ca, 'left'), np.searchsorted(cb, ca, 'right')
    cnt = right - left
    pa, pb = np.repeat(ia, cnt), ib[np.repeat(left, cnt) + spread(cnt)]
    keep = np.repeat(ca, cnt) == (np.maximum(a0[pa, 0], b0[pb, 0]) + np.maximum(a0[pa, 1], b0[pb, 1]) * n)
    return pa[keep], pb[keep]


def segment_distance(p, a, b):
    ab = b - a
    return np.linalg.norm(p - (a + np.clip(_dot(p - a, ab) / np.maximum(_dot(ab, ab), 1e-300), 0, 1)[:, None] * ab), axis=1)


def off_border(hit3, hit2, band, face, border, region):
    ok, (seg3, seg2, segface), idx = np.ones(len(hit3), dtype=bool), border, np.nonzero(band > 1e-12)[0]
    if not len(idx) or not len(seg3):
        return ok
    grow = band[idx]
    i, j = grid_pairs(hit2[idx] - grow[:, None], hit2[idx] + grow[:, None], seg2.min(axis=1), seg2.max(axis=1), *region)
    same = (segface[j, 0] == face[idx[i]]) | (segface[j, 1] == face[idx[i]])
    i, j = i[same], j[same]
    if len(i):
        ok[idx[i[segment_distance(hit3[idx[i]], seg3[j, 0], seg3[j, 1]) <= grow[i]]]] = False
    return ok


def vertex_face(P, Ph, T, Th, L, sign, region):
    empty = (np.zeros(0), np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64), np.zeros((0, 3)))
    if not len(P) or not len(T):
        return empty
    i, j = grid_pairs(P, P, T.min(axis=1), T.max(axis=1), *region)
    if not len(i):
        return empty
    p, a, b, c = P[i], T[j, 0], T[j, 1], T[j, 2]
    area = cross2(b - a, c - a)
    sgn = np.where(area >= 0, 1.0, -1.0)
    w0, w1, w2 = cross2(b - p, c - p) * sgn, cross2(c - p, a - p) * sgn, cross2(a - p, b - p) * sgn
    with np.errstate(divide='ignore', invalid='ignore'):
        inside = (np.abs(area) > 1e-14) & (w0 >= -1e-12) & (w1 >= -1e-12) & (w2 >= -1e-12)
        wts = np.stack([w0, w1, w2], axis=1) / np.abs(area)[:, None]
        s = (_dot(wts, Th[j]) - Ph[i]) * sign
    keep = inside & np.isfinite(s) & (s >= -1e-6) & (s <= L)
    return s[keep], i[keep], j[keep], wts[keep]


def edge_edge(EA, EAh, eaband, EB, EBh, ebband, L, region):
    z, zi = np.zeros(0), np.zeros(0, dtype=np.int64)
    if not len(EA) or not len(EB):
        return z, zi, zi, z, z
    i, j = grid_pairs(EA.min(axis=1), EA.max(axis=1), EB.min(axis=1), EB.max(axis=1), *region)
    if not len(i):
        return z, i, j, z, z
    p, r, q, t = EA[i, 0], EA[i, 1] - EA[i, 0], EB[j, 0], EB[j, 1] - EB[j, 0]
    den, lr, lt, band = cross2(r, t), np.linalg.norm(r, axis=1), np.linalg.norm(t, axis=1), np.maximum(eaband[i] + ebband[j], 1e-9)
    with np.errstate(divide='ignore', invalid='ignore'):
        da0, da1, db0, db1 = cross2(t, p - q) / lt, cross2(t, p + r - q) / lt, cross2(r, q - p) / lr, cross2(r, q + t - p) / lr
        robust = ((np.abs(den) > 1e-12 * np.maximum(lr * lt, 1e-300)) & (da0 * da1 < 0) & (db0 * db1 < 0)
                  & (np.minimum(np.abs(da0), np.abs(da1)) > band) & (np.minimum(np.abs(db0), np.abs(db1)) > band))
        u, w = cross2(q - p, t) / den, cross2(q - p, r) / den
    s = (EBh[j, 0] + w * (EBh[j, 1] - EBh[j, 0])) - (EAh[i, 0] + u * (EAh[i, 1] - EAh[i, 0]))
    keep = robust & np.isfinite(s) & (s >= -1e-6) & (s <= L) & (u >= 0) & (u <= 1) & (w >= 0) & (w <= 1)
    return s[keep], i[keep], j[keep], u[keep], w[keep]


def cast_solids(sa, ra, ta, sb, rb, tb, w, eps=1e-4):
    L = float(np.linalg.norm(w))
    if L <= 0:
        return None
    d = w / L
    uv, A, B = np.column_stack(basis(d)), sa.topo, sb.topo
    VA, VB, na_vecs, nb_vecs = _pose_tris(A['v'], ra, ta), _pose_tris(B['v'], rb, tb), sa.mesh.normal @ ra.T, sb.mesh.normal @ rb.T
    PA, PB, hA, hB = VA @ uv, VB @ uv, VA @ d, VB @ d
    lo, hi = np.maximum(PA.min(axis=0), PB.min(axis=0)) - 1e-6, np.minimum(PA.max(axis=0), PB.max(axis=0)) + 1e-6
    if np.any(lo > hi) or hB.max() < hA.min() - 1e-6 or hB.min() > hA.max() + L + 1e-6:
        return None
    region, best = (lo, hi), None
    in_reg = lambda pts: np.all(pts.max(axis=1) >= lo, axis=1) & np.all(pts.min(axis=1) <= hi, axis=1)
    best_tri = lambda cand: int(cand[np.argmin(nb_vecs[cand] @ d)])

    def take(s, kind, detail, earlier=0.0):
        nonlocal best
        if len(s) and (best is None or s[k := int(np.argmin(s))] < best[0] - earlier):
            k = int(np.argmin(s))
            best = (max(float(s[k]), 0.0), kind, *detail(k))

    def _vf_pass(Vp, Pp, hp, in_p, vdefl, sol_t, Vt, Pt, ht, n_t, topo_t, sign, kind, own=None):
        ti = np.nonzero((n_t @ d) * sign < -1e-9)[0]
        T, Th = Pt[topo_t['tw'][ti]], ht[topo_t['tw'][ti]]
        ti = ti[in_reg(T) & (Th.max(axis=1) >= hp.min() - (0.0 if sign > 0 else L) - 1e-6) & (Th.min(axis=1) <= hp.max() + (L if sign > 0 else 0.0) + 1e-6)]
        vi = np.nonzero(in_p)[0]
        s, i, j, _ = vertex_face(Pp[vi], hp[vi], Pt[topo_t['tw'][ti]], ht[topo_t['tw'][ti]], L, sign, region)
        if not len(s):
            return
        band, hit3 = vdefl[vi[i]] + sol_t.mesh.defl[ti[j]], Vp[vi[i]] + (sign * s)[:, None] * d
        keep = off_border(hit3, Pp[vi[i]], band, sol_t.face_of[ti[j]], (Vt[topo_t['border']], Pt[topo_t['border']], topo_t['borderFace']), region)
        s, i, j, band, hit3 = s[keep], i[keep], j[keep], band[keep], hit3[keep]
        detail = ((lambda k: (hit3[k], int(ti[j[k]]), float(band[k]))) if sign > 0 else
                  (lambda k: (Vp[vi[i[k]]], best_tri(np.nonzero(np.any(B['tw'] == vi[i[k]], axis=1))[0]) if own is None else int(own[vi[i[k]]]), float(band[k]))))
        take(s, kind, detail, 0.0 if own is None else 1e-6)

    def _middle_pass(V, topo, sol, facing, clear_h, sol_t, Vt, Pt, ht, n_t, topo_t, sign):
        own = np.nonzero(facing > 1e-9)[0]
        if not len(own):
            return
        M = V[topo['tw'][own]].mean(axis=1)
        P, h = M @ uv, M @ d
        _vf_pass(M, P, h, np.all((P >= lo) & (P <= hi), axis=1) & ((h - clear_h) * sign <= 1e-6), sol.mesh.defl[own], sol_t, Vt, Pt, ht, n_t, topo_t, sign, 'face-face', own)

    _vf_pass(VA, PA, hA, np.all((PA >= lo) & (PA <= hi), axis=1) & (hA <= hB.max() + 1e-6), A['vdefl'], sb, VB, PB, hB, nb_vecs, B, 1.0, 'vertex-face')
    _vf_pass(VB, PB, hB, np.all((PB >= lo) & (PB <= hi), axis=1) & (hB >= hA.min() - 1e-6), B['vdefl'], sa, VA, PA, hA, na_vecs, A, -1.0, 'face-vertex')
    ea, eb = A['edges'], B['edges']
    EA, EB = PA[ea], PB[eb]
    ai = np.nonzero(A['convex'] & in_reg(EA) & (hA[ea].min(axis=1) <= hB.max() + 1e-6))[0]
    bi = np.nonzero(B['convex'] & in_reg(EB) & (hB[eb].max(axis=1) >= hA.min() - 1e-6))[0]
    s, i, j, _, ww = edge_edge(EA[ai], hA[ea[ai]], A['edefl'][ai], EB[bi], hB[eb[bi]], B['edefl'][bi], L, region)
    if len(s):
        order = np.argsort(s)
        order = (order[s[order] < best[0]] if best is not None else order)[:4096]
        if len(order):
            ga, gb, sk = ai[i[order]], bi[j[order]], s[order]
            ta4 = _pose_tris(np.repeat(sa.mesh.tris[A['adj'][ga]], 2, axis=1), ra, ta)
            tb4 = _pose_tris(np.tile(sb.mesh.tris[B['adj'][gb]], (1, 2, 1, 1)), rb, tb)
            k4 = len(order) * 4
            cross_at = lambda shift: triangles_cross((ta4 + shift[:, None, None, None] * d).reshape(k4, 3, 3), tb4.reshape(k4, 3, 3)).reshape(-1, 4).any(axis=1)
            if len(ok := np.nonzero(cross_at(sk + eps) & ~(cross_at(np.maximum(sk - eps, 0.0)) & (sk > eps)))[0]):
                k = int(order[ok[0]])
                ga1, gb1 = int(ai[i[k]]), int(bi[j[k]])
                q = VB[eb[gb1, 0]] + ww[k] * (VB[eb[gb1, 1]] - VB[eb[gb1, 0]])
                take(np.array([s[k]]), 'edge-edge', lambda _k: (q, best_tri(B['adj'][gb1]), float(A['edefl'][ga1] + B['edefl'][gb1])))
    _middle_pass(VA, A, sa, na_vecs @ d, hB.max(), sb, VB, PB, hB, nb_vecs, B, 1.0)
    _middle_pass(VB, B, sb, -(nb_vecs @ d), hA.min(), sa, VA, PA, hA, na_vecs, A, -1.0)
    if best is None:
        return None
    s, kind, point, tri, band = best
    return {'s': s, 'kind': kind, 'point': r3(point), 'face': face_posed(sb.face(int(sb.face_of[tri])), rb, tb), 'band': band, 'slope': round(float(abs(nb_vecs[tri] @ d)), 4)}


def seat_contact(pa, ra, ta, pb, rb, tb, touch):
    r, t = F.rel_pose(ra, ta, rb, tb)
    lb = ub = np.inf
    for sa in pa.solids:
        for sb in pb.solids:
            low, high, _ = mesh_bounds(sa.mesh, sb.mesh, r, t, 1.0, within=touch)
            lb, ub = min(lb, low), min(ub, high)
    over = lb <= 0.05 and any(mesh_overlap(sa.mesh, sb.mesh, r, t) for sa in pa.solids for sb in pb.solids)
    return {'touch': bool(ub <= touch or over), 'overlap': bool(over), 'lb': float(max(lb, 0.0)), 'ub': float(ub)}


def shared_areas(P, Q):
    Q = np.where((cross2(Q[:, 1] - Q[:, 0], Q[:, 2] - Q[:, 0]) < 0)[:, None, None], Q[:, ::-1], Q)
    poly, live, rows = P, np.ones(P.shape[:2], dtype=bool), np.arange(len(P))[:, None]
    for k in range(3):
        a, e = Q[:, k, None], (Q[:, (k + 1) % 3] - Q[:, k])[:, None]
        last = np.maximum(live.sum(axis=1) - 1, 0)
        before = np.where(np.arange(poly.shape[1]) == 0, last[:, None], np.arange(poly.shape[1]) - 1)
        side, prev = cross2(e, poly - a), poly[rows, before]
        was = side[rows, before]
        with np.errstate(divide='ignore', invalid='ignore'):
            crossing = prev + (poly - prev) * (was / (was - side))[..., None]
        both = np.stack([crossing, poly], axis=2).reshape(len(P), -1, 2)
        keep = np.stack([live & ((side >= 0) != (was >= 0)), live & (side >= 0)], axis=2).reshape(len(P), -1)
        order = np.argsort(~keep, axis=1, kind='stable')[:, :max(int(keep.sum(axis=1).max(initial=0)), 1)]
        poly, live = both[rows, order], keep[rows, order]
    return np.where(live[..., None], poly, poly[:, :1]), live.sum(axis=1)


def heights_over(points, T, H, region):
    i, j = grid_pairs(points, points, T.min(axis=1), T.max(axis=1), *region)
    p, a, b, c = points[i], T[j, 0], T[j, 1], T[j, 2]
    whole = cross2(b - a, c - a)
    with np.errstate(divide='ignore', invalid='ignore'):
        parts = np.stack([cross2(b - p, c - p), cross2(c - p, a - p), cross2(a - p, b - p)], axis=1) / whole[:, None]
    keep = np.isfinite(parts).all(axis=1) & (parts >= -1e-9).all(axis=1)
    order = np.argsort(i[keep], kind='stable')
    return i[keep][order], _dot(parts, H[j])[keep][order]


def disc_in_contact(centres, ways, radius, P, h, Q, g, region):
    turn = np.arange(8) * np.pi / 4
    rim = (centres[:, None] + radius * np.column_stack([np.cos(turn), np.sin(turn)])).reshape(-1, 2)
    (ia, ha), (ib, hb) = heights_over(rim, P, h, region), heights_over(rim, Q, g, region)
    left, right = np.searchsorted(ib, ia, 'left'), np.searchsorted(ib, ia, 'right')
    count = right - left
    at, way = np.repeat(ia, count), hb[np.repeat(left, count) + spread(count)] - np.repeat(ha, count)
    met = np.zeros(len(rim), dtype=bool)
    met[at[(way > -SEAT_FIT_MM) & (way < ways[at // 8] + SEAT_FIT_MM + 4 * radius)]] = True
    return met.reshape(-1, 8).all(axis=1)


def facing_contact(sa, ra, ta, sb, rb, tb, w):
    L = float(np.linalg.norm(w))
    d, uv = w / L, np.column_stack(basis(w / L))

    def facing(sol, rot, move, sign):
        n = (sol.mesh.normal @ rot.T) @ d
        solid = np.array([sol.face(k)['kind'] not in ('freeform', 'offset') for k in range(len(sol.faces))], dtype=bool)
        t = np.nonzero((n * sign > FACING_SLOPE) & solid[sol.face_of])[0]
        v = _pose_tris(sol.mesh.vertices, rot, move)[sol.mesh.triangles[t]]
        return t, v @ uv, v @ d, n[t]

    (_, P, h, _), (tb_, Q, g, nb) = facing(sa, ra, ta, 1.0), facing(sb, rb, tb, -1.0)
    if not len(P) or not len(Q):
        return None
    lo, hi = np.maximum(P.min(axis=(0, 1)), Q.min(axis=(0, 1))) - 1e-6, np.minimum(P.max(axis=(0, 1)), Q.max(axis=(0, 1))) + 1e-6
    if np.any(lo > hi):
        return None
    i, j = grid_pairs(P.min(axis=1), P.max(axis=1), Q.min(axis=1), Q.max(axis=1), lo, hi)
    first, last = g.min(axis=1)[j] - h.max(axis=1)[i], g.max(axis=1)[j] - h.min(axis=1)[i]
    across = np.minimum(P.max(axis=1)[i], Q.max(axis=1)[j]) - np.maximum(P.min(axis=1)[i], Q.min(axis=1)[j])
    keep = (last > -SEAT_FIT_MM) & (first <= L) & (across.min(axis=1) > 1e-4)
    if not keep.any():
        return None
    turn, move = F.rel_pose(ra, ta, rb, tb)
    radius = max(FACING_WIDTH_MM / 2, 1.1 * mesh_deepest(sa.mesh, sb.mesh, turn, move, tries=96))
    i, j, first = i[keep], j[keep], first[keep]
    order, best = np.argsort(first, kind='stable'), None

    def heights(T, H, at):
        a, b, u, v = T[:, 1] - T[:, 0], T[:, 2] - T[:, 0], (H[:, 1] - H[:, 0])[:, None], (H[:, 2] - H[:, 0])[:, None]
        rel = at - T[:, :1]
        with np.errstate(divide='ignore', invalid='ignore'):
            return H[:, :1] + (cross2(rel, b[:, None]) * u + cross2(a[:, None], rel) * v) / cross2(a, b)[:, None]

    for part in (order[n:n + 4096] for n in range(0, len(order), 4096)):
        if best is not None and first[part[0]] >= best[0]:
            break
        ia, jb = i[part], j[part]
        shared, corners = shared_areas(P[ia], Q[jb])
        ways = heights(Q[jb], g[jb], shared) - heights(P[ia], h[ia], shared)
        way = np.where((corners >= 3) & np.isfinite(ways).all(axis=1), ways.min(axis=1), np.inf)
        meets = np.nonzero((way > -SEAT_FIT_MM) & (way <= (L if best is None else best[0])))[0]
        if not len(meets):
            continue
        real = np.arange(shared.shape[1]) < corners[meets, None]
        middles = (shared[meets] * real[..., None]).sum(axis=1) / corners[meets, None]
        wide = disc_in_contact(middles, way[meets], radius, P, h, Q, g, (lo, hi))
        if wide.any():
            k = int(np.nonzero(wide)[0][np.argmin(way[meets][wide])])
            middle, k = middles[k], int(meets[k])
            best = (float(way[k]), middle @ uv.T + float(heights(Q[jb[k:k + 1]], g[jb[k:k + 1]], middle[None, None])[0, 0]) * d, int(jb[k]))
    if best is None:
        return None
    s, point, k = best
    return {'s': max(s, 0.0), 'kind': 'facing-at-seat', 'point': r3(point), 'face': face_posed(sb.face(int(sb.face_of[tb_[k]])), rb, tb), 'band': 0, 'slope': round(float(abs(nb[k])), 4)}


def seat_departure(pa, ra, ta, pb, rb, tb, w, touch):
    L = float(np.linalg.norm(w))
    d, r, hair = w / L, ra.T @ rb, min(0.3, L)
    contact = lambda s, limit=touch: seat_contact(pa, ra, ta + s * d, pb, rb, tb, limit)
    depth = lambda s: max(mesh_deepest(a.mesh, b.mesh, r, ra.T @ (tb - ta - s * d)) for a in pa.solids for b in pb.solids)
    if not contact(hair, touch / 2)['touch']:
        s = min(touch / 2, L)
        while s < hair and contact(s)['touch']:
            s = min(hair, s + touch / 2)
        return s, None
    baseline = max(depth(s) for s in (0, hair / 2, hair))
    along = lambda p, rot: float(np.dot(F.posed_box(p.box, rot, np.zeros(3))[1] - F.posed_box(p.box, rot, np.zeros(3))[0], np.abs(d)))
    follow = min(0.25, max(touch, min(along(pa, ra), along(pb, rb))) / 2)
    s = min(L, follow)
    while True:
        if depth(s) > baseline + SEAT_FIT_MM:
            fine = follow / 4
            looks = [(x, depth(x) > baseline + SEAT_FIT_MM) for x in (s + n * fine for n in range(-3, 4)) if 0 < x <= L + 1e-12]
            for (x, deep), (_, next_deep) in zip(looks, looks[1:]):
                if deep and next_deep:
                    return x, {'s': x, 'kind': 'deeper-than-seated-fit', 'slope': 1, 'band': 0}
            return s, {'s': s, 'kind': 'unresolved-seated-contact', 'slope': 1, 'band': 0}
        if not contact(s)['touch']:
            return s, None
        if s >= L:
            return None, None
        s = min(L, s + follow)


def cast_path(parts, request, movers, others, legs, boxes, start, other_info, all_parts, seat):
    hits, travelled, touch = {}, 0.0, float(request.get('touch', 0.02))
    seated = {(mv, o) for o, c in seat.items() for mv in c['movers']} if request.get('seatedFit', False) else set()
    for leg_index, w in enumerate(legs):
        L = float(np.linalg.norm(w))
        if L <= 0:
            continue
        at = sum(legs[:leg_index], np.zeros(3))
        for o in others:
            if o in hits:
                continue
            (ro, to), (olo, ohi), best = *other_info[o], None
            for mv in movers:
                rm, tm0 = start[mv]
                tm, released = tm0 + at, 0.0
                if (mv, o) in seated:
                    for sa in parts[mv].solids:
                        for sb in parts[o].solids:
                            if (h := facing_contact(sa, rm, tm, sb, ro, to, w)) and (best is None or h['s'] < best['s']):
                                best = {**h, 'mover': mv}
                    released, entry = seat_departure(parts[mv], rm, tm, parts[o], ro, to, w, touch)
                    if entry is not None:
                        if best is None or entry['s'] < best['s']:
                            best = {**entry, 'mover': mv}
                        continue
                    if released is None:
                        continue
                    seated.remove((mv, o)); tm = tm + released * w / L
                remaining = w * (1 - released / L)
                mlo, mhi = F.posed_box(boxes[mv], rm, tm)
                if not boxes_overlap(np.minimum(mlo, mlo + remaining), np.maximum(mhi, mhi + remaining), olo, ohi, 0.05):
                    continue
                for sa in parts[mv].solids:
                    for sb in parts[o].solids:
                        if h := cast_solids(sa, rm, tm, sb, ro, to, remaining):
                            h['s'] += released
                            if best is None or h['s'] < best['s']:
                                best = {**h, 'mover': mv}
            if best:
                hits[o] = {**best, 'leg': leg_index, 'travel': travelled + best['s']}
        travelled += L
        if hits and not all_parts and min(h['travel'] for h in hits.values()) <= travelled:
            break
    return {'hits': hits, 'length': travelled}


def cast(state, request):
    cache, cache_key = state.setdefault('cast_answers', {}), json.dumps(request, sort_keys=True)
    if cache_key in cache:
        return F.lru_touch(cache, cache_key, 128)
    movers, others = list(request['movers']), [o for o in request['others'] if o not in request['movers']]
    parts = parts_in(state, request, [*movers, *others])
    paths = [[np.asarray(x, dtype=np.float64) for x in legs] for legs in (request['paths'] if 'paths' in request else [request['legs']])]
    touch, start, boxes = float(request.get('touch', 0.02)), {m: pose_rt(request, m) for m in movers}, {o: parts[o].box for o in [*movers, *others]}
    mover_boxes, other_info, seat = {m: F.posed_box(boxes[m], *start[m]) for m in movers}, {}, {}
    for o in others:
        ro, to = pose_rt(request, o)
        olo, ohi = F.posed_box(boxes[o], ro, to)
        other_info[o] = ((ro, to), (olo, ohi))
        for mv in movers:
            if boxes_overlap(*mover_boxes[mv], olo, ohi, 0.05) and (c := seat_contact(parts[mv], *start[mv], parts[o], ro, to, touch))['touch']:
                row = seat.setdefault(o, {'movers': [], 'overlap': False})
                row['movers'].append(mv); row['overlap'] |= c['overlap']
    results = [cast_path(parts, request, movers, others, legs, boxes, start, other_info, bool(request.get('all')), seat) for legs in paths]
    out = _ok(seat=seat, **({'paths': results} if 'paths' in request else results[0]))
    return F.lru_touch(cache, cache_key, 128, lambda: out)


def ray_hits(sol, origin, d, tmax=1.0e4):
    m = sol.mesh
    a, b, c = m.tris[:, 0], m.tris[:, 1], m.tris[:, 2]
    e1, e2 = b - a, c - a
    h = np.cross(d, e2)
    det = _dot(e1, h)
    ok = np.abs(det) > 1e-14
    inv, s = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0), origin - a
    uu, q = inv * _dot(s, h), np.cross(s, e1)
    vv, t = inv * (q @ d), inv * _dot(e2, q)
    idx = np.nonzero(ok & (uu >= -1e-9) & (vv >= -1e-9) & (uu + vv <= 1 + 1e-9) & (t > 1e-6) & (t <= tmax))[0]
    return [(float(t[k]), int(k), bool(m.normal[k] @ d < 0)) for k in idx[np.argsort(t[idx])]]


def cylinders_of(sol):
    lines = []
    for k in range(len(sol.faces)):
        tri = np.nonzero(sol.face_of == k)[0]
        if not len(tri) or (info := sol.face(k))['kind'] != 'cylinder':
            continue
        d, o, r = np.array(info['axis']), np.array(info['origin']), info['radius']
        for g in lines:
            if abs(abs(g['d'] @ d) - 1) < 1e-6 and np.linalg.norm(np.cross(o - g['o'], g['d'])) < 1e-3 and abs(g['r'] - r) < 1e-3 and g['bore'] == info['bore']:
                break
        else:
            g = {'d': d, 'o': o, 'r': r, 'bore': info['bore'], 'uv': basis(d), 'faces': []}
            lines.append(g)
        pts = sol.mesh.tris[tri].reshape(-1, 3) - g['o']
        t = pts @ g['d']
        radial, (u, v) = pts - np.outer(t, g['d']), g['uv']
        g['faces'].append((float(t.min()), float(t.max()), np.degrees(np.arctan2(radial @ v, radial @ u))))
    out = []
    for g in lines:
        run = None
        for f0, f1, ang in sorted(g['faces'], key=lambda f: f[0]):
            if run and f0 <= run['t'][1] + 1e-3:
                run['t'] = (run['t'][0], max(run['t'][1], f1)); run['angles'].append(ang); run['faces'] += 1
            else:
                run = {**g, 't': (f0, f1), 'angles': [ang], 'faces': 1}; out.append(run)
    for g in out:
        a = np.sort(np.concatenate(g['angles']) % 360)
        gaps = np.diff(np.concatenate([a, [a[0] + 360]])) if len(a) else np.array([360.0])
        g['coverage'] = float(360 - max(0.0, float(gaps.max()) - 15.0)) if len(a) > 2 else 0.0
    return out


def end_state(sol, g, t, outward):
    d, o, r = g['d'], g['o'], g['r']
    u, v = basis(d)
    c = o + d * (t + outward * 0.05)
    ring = [F.point_in_solid(sol.placed, c + 0.75 * r * (np.cos(a) * u + np.sin(a) * v)) for a in np.linspace(0, 2 * np.pi, 8, endpoint=False)]
    axis_in = F.point_in_solid(sol.placed, c)
    return ('closed' if axis_in else 'step') if all(ring) else ('open' if not any(ring) and not axis_in else 'partly open')


def openness(sol, centre, d, reach):
    u, v = basis(d)
    return [{'dir': r3(w, 4), 'mm': round(hits[0], 3) if (hits := [h[0] for h in ray_hits(sol, centre, w, reach) if h[2]]) else None}
            for k in range(8) for w in (np.cos(k * np.pi / 4) * u + np.sin(k * np.pi / 4) * v,)]


def features(state, request):
    part = parts_in(state, request, [request['part']])[request['part']]
    near_box = _split_box(request['region']) if request.get('region') is not None else None
    reach, rows = (float(np.linalg.norm(part.box[1] - part.box[0])) if part.solids else 0.0), []
    for si, sol in enumerate(part.solids):
        for g in cylinders_of(sol):
            d, o = g['d'], g['o']
            p0, p1 = o + d * g['t'][0], o + d * g['t'][1]
            if near_box is not None and not boxes_overlap(np.minimum(p0, p1) - g['r'], np.maximum(p0, p1) + g['r'], *near_box, 2.0):
                continue
            row = {'solid': si, 'kind': 'bore' if g['bore'] else 'shaft', 'diameter': round(2 * g['r'], 4), 'axis': r3(d, 6),
                   'from': r3(p0), 'to': r3(p1), 'length': round(g['t'][1] - g['t'][0], 4), 'coverageDeg': round(g['coverage'], 1), 'faces': g['faces']}
            if g['bore']:
                row.update(ends=[{'at': r3(p0), 'outward': r3(-d, 6), 'state': end_state(sol, g, g['t'][0], -1)},
                                 {'at': r3(p1), 'outward': r3(d, 6), 'state': end_state(sol, g, g['t'][1], 1)}],
                           around=openness(sol, (p0 + p1) / 2, d, reach))
            rows.append(row)
    return _ok(features=rows, faceKinds=face_kinds(sol.face(k) for sol in part.solids for k in range(len(sol.faces))),
               ownBox=list(F.shape_box([s.solid for s in part.solids]).Get()), matrix=part.matrix, triangles=sum(len(s.mesh.tris) for s in part.solids))


def chain(segments, tol=1e-6):
    if not len(segments):
        return []
    uniq, inv = np.unique(np.round(segments.reshape(-1, 2) / tol).astype(np.int64), axis=0, return_inverse=True)
    pts, nbr = uniq * tol, {}
    for k, (a, b) in enumerate(inv.reshape(-1, 2)):
        if a != b:
            nbr.setdefault(int(a), []).append((int(b), k)); nbr.setdefault(int(b), []).append((int(a), k))
    used, lines = set(), []
    for s in sorted(nbr, key=lambda n: len(nbr[n]) != 1):
        for nxt, k in nbr[s]:
            if k in used:
                continue
            used.add(k); path, cur = [s, nxt], nxt
            while (step := next(((n, e) for n, e in nbr.get(cur, []) if e not in used), None)) is not None:
                cur, e = step; used.add(e); path.append(cur)
                if cur == s:
                    break
            lines.append((pts[path], path[0] == path[-1]))
    return lines


def simplify(points, tol):
    if len(points) < 3:
        return points
    keep = np.zeros(len(points), dtype=bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        ab, seg = points[j] - points[i], points[i + 1:j] - points[i]
        n = np.linalg.norm(ab)
        dist = np.abs(cross2(ab[None, :], seg)) / n if n > 1e-12 else np.linalg.norm(seg, axis=1)
        k = int(np.argmax(dist))
        if dist[k] > tol:
            keep[i + 1 + k] = True; stack.extend(((i, i + 1 + k), (i + 1 + k, j)))
    return points[keep]


def section(state, request):
    ids = list(request['parts'])
    parts = parts_in(state, request, ids)
    n, origin = unit(request['normal']), np.asarray(request['origin'], dtype=np.float64)
    u = unit(request['u']) if request.get('u') else basis(n)[0]
    v = np.cross(n, u)
    uv, tol = np.column_stack((u, v)), float(request.get('simplify', 0.01))
    clip, out = (_split_box(request['clip']) if request.get('clip') is not None else None), {}
    for occ in ids:
        r, t = pose_rt(request, occ)
        loops = []
        for sol in parts[occ].solids:
            tri = _pose_tris(sol.mesh.tris, r, t)
            h = (tri - origin) @ n
            cut = (h.min(axis=1) < 0) & (h.max(axis=1) > 0)
            if not cut.any():
                continue
            T, H = tri[cut], h[cut]
            Ha, Hb, Ta, Tb = H, np.roll(H, -1, axis=1), T, np.roll(T, -1, axis=1)
            cross = (Ha < 0) != (Hb < 0)
            ha, hb = Ha[cross], Hb[cross]
            p = Ta[cross] + (ha / (ha - hb))[:, None] * (Tb[cross] - Ta[cross])
            for pts, closed in chain((p.reshape(-1, 2, 3) - origin) @ uv):
                pts = simplify(pts, tol)
                if clip is not None and not boxes_overlap(pts.min(axis=0), pts.max(axis=0), *clip):
                    continue
                loops.append({'closed': bool(closed), 'points': [[round(float(x), 3) + 0.0, round(float(y), 3) + 0.0] for x, y in pts],
                              'box': [round(float(x), 3) for x in (*pts.min(axis=0), *pts.max(axis=0))], 'area': round(hull_area(pts[:-1]) if closed else 0.0, 3)})
        if loops:
            out[occ] = loops
    return _ok(u=r3(u, 6), v=r3(v, 6), loops=out)


def face_box(face, grow=0.0):
    g = F.shape_box(face).Get()
    return np.array(g[:3]) - grow, np.array(g[3:]) + grow


def face_posed(row, r, t):
    if F.is_identity_r(r) and not np.any(t):
        return row
    out = dict(row)
    for k in ('point', 'origin', 'center'):
        if k in out:
            out[k] = r3(r @ np.array(out[k], dtype=np.float64) + t)
    for k in ('normal', 'axis'):
        if k in out:
            out[k] = r3(unit(r @ np.array(out[k], dtype=np.float64)), 6)
    if 'box' in out:
        lo, hi = F.posed_box(_split_box(out['box']), r, t)
        out['box'] = r3(lo) + r3(hi)
    if 'bspline' in out:
        out['bspline'] = dict(out['bspline'], poles=[[r3(r @ np.array(p, dtype=np.float64) + t) for p in row_] for row_ in out['bspline']['poles']])
    return out


def bspline_of(face):
    a = BRepAdaptor_Surface(face, True)
    if a.GetType() != ST.GeomAbs_BSplineSurface:
        return None
    b = a.BSpline()
    nu, nv, rational = b.NbUPoles(), b.NbVPoles(), bool(b.IsURational() or b.IsVRational())
    out = {'degree': [b.UDegree(), b.VDegree()], 'rational': rational,
           'poles': [[r3(point_of(b.Pole(i, j))) for j in range(1, nv + 1)] for i in range(1, nu + 1)],
           'uKnots': [round(b.UKnot(i), 6) for i in range(1, b.NbUKnots() + 1)], 'uMults': [b.UMultiplicity(i) for i in range(1, b.NbUKnots() + 1)],
           'vKnots': [round(b.VKnot(i), 6) for i in range(1, b.NbVKnots() + 1)], 'vMults': [b.VMultiplicity(i) for i in range(1, b.NbVKnots() + 1)],
           'uPeriodic': bool(b.IsUPeriodic()), 'vPeriodic': bool(b.IsVPeriodic())}
    if rational:
        out['weights'] = [[round(b.Weight(i, j), 6) for j in range(1, nv + 1)] for i in range(1, nu + 1)]
    return out


def brep_faces(sol):
    fmap, e2f = shape_map(sol.placed, TopAbs_FACE), TopTools_IndexedDataMapOfShapeListOfShape()
    index = {fmap.FindIndex(f): k for k, f in enumerate(sol.faces)}
    TopExp.MapShapesAndAncestors_s(sol.placed, TopAbs_EDGE, TopAbs_FACE, e2f)
    rows = []
    for k, f in enumerate(sol.faces):
        lo, hi = face_box(f)
        row = dict(sol.face(k), face=k, area=round(F.shape_area(f), 4), box=r3(lo) + r3(hi), orientation='reversed' if f.Orientation() == TopAbs_REVERSED else 'forward')
        if row['kind'] == 'freeform' and (spline := bspline_of(f)):
            row['bspline'] = spline
        emap, curves, near = shape_map(f, TopAbs_EDGE), Counter(), set()
        for i in range(1, emap.Extent() + 1):
            edge = emap.FindKey(i)
            curves[CURVE.get(BRepAdaptor_Curve(TopoDS.Edge_s(edge)).GetType(), 'other')] += 1
            near.update(j for g in e2f.FindFromKey(edge) if (j := index.get(fmap.FindIndex(g))) is not None and j != k)
        row.update(edges=dict(curves), adjacent=sorted(near))
        rows.append(row)
    return rows


def solid_check(shape):
    shells = [BRep_Tool.IsClosed_s(s) for s in F.subshapes(shape, TopAbs_SHELL)]
    return {'closed': bool(shells) and all(shells), 'valid': bool(BRepCheck_Analyzer(shape).IsValid())}


def brep(state, request):
    occ, other = request['part'], request.get('other')
    parts = parts_in(state, request, [occ] + ([other] if other else []))
    part = parts[occ]
    region, (r, t), solids, faces = (_split_box(request['region']) if request.get('region') is not None else None), pose_rt(request, occ), [], []
    for si, sol in enumerate(part.solids):
        props = GProp_GProps()
        BRepGProp.VolumeProperties_s(sol.placed, props)
        counts = {kind: shape_map(sol.placed, sk).Extent() for kind, sk in (('faces', TopAbs_FACE), ('edges', TopAbs_EDGE), ('vertices', TopAbs_VERTEX))}
        rows = [face_posed(row, r, t) for row in brep_faces(sol)]
        solids.append({'solid': si, 'volume': round(props.Mass(), 4), 'centre': r3(r @ point_of(props.CentreOfMass()) + t), **counts, **solid_check(sol.placed), 'faceKinds': face_kinds(rows)})
        faces.extend({'solid': si, **row} for row in rows if region is None or boxes_overlap(*_split_box(row['box']), *region))
    out = _ok(solids=solids, faces=faces, matrix=part.matrix)
    if other:
        touch, (rb, tb), pairs = float(request.get('touch', 0.05)), pose_rt(request, other), []
        for si, sa in enumerate(part.solids):
            for sj, sb in enumerate(parts[other].solids):
                fb = [(j, fg, face_box(fg, touch)) for j, g in enumerate(sb.faces) for fg in (F.move_shape(g, rb, tb),)]
                for i, f in enumerate(sa.faces):
                    fa = F.move_shape(f, r, t)
                    alo, ahi = face_box(fa, touch)
                    for j, g, (blo, bhi) in fb:
                        if boxes_overlap(alo, ahi, blo, bhi) and (d := BRepExtrema_DistShapeShape(fa, g)).IsDone() and d.Value() <= touch:
                            pairs.append({'solid': si, 'face': i, 'otherSolid': sj, 'otherFace': j, 'distance': round(d.Value(), 5),
                                          'point': r3(point_of(d.PointOnShape1(1))), 'otherPoint': r3(point_of(d.PointOnShape2(1)))})
        out.update(contact=pairs, otherFaces={f"{p['otherSolid']}:{p['otherFace']}": face_posed(dict(parts[other].solids[p['otherSolid']].face(p['otherFace'])), rb, tb) for p in pairs})
    return out


def hull_2d(points):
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

    return np.array(half(pts)[:-1] + half(reversed(pts))[:-1], dtype=np.float64)


def hull_margin(h, c):
    if not len(h):
        return float('-inf')
    if len(h) == 1:
        return -float(np.linalg.norm(c - h[0]))
    b = np.roll(h, -1, axis=0)
    if len(h) > 2 and hull_area(h) > 1e-9:
        e = b - h
        inside = cross2(e, c - h) / np.linalg.norm(e, axis=1)
        if inside.min() >= 0:
            return float(inside.min())
    return -float(segment_distance(np.broadcast_to(c, h.shape), h, b).min())


def mass_of(meshes):
    vol, moment, area, amoment, reliable = 0.0, np.zeros(3), 0.0, np.zeros(3), True
    for v, t, exact, _sol, _shift in meshes:
        a, b, c = v[t[:, 0]], v[t[:, 1]], v[t[:, 2]]
        six = _dot(a, np.cross(b, c))
        sv = float(six.sum()) / 6.0
        if sv <= 1e-9 or (exact is not None and exact > 0 and abs(sv - exact) > 0.05 * exact):
            reliable = False
        vol += sv; moment += ((a + b + c) * six[:, None]).sum(axis=0) / 24.0
        ar = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)
        area += float(ar.sum()); amoment += ((a + b + c) / 3.0 * ar[:, None]).sum(axis=0)
    return (moment / vol, 'volume', vol) if (reliable and vol > 1e-9) else (amoment / max(area, 1e-12), 'surface', vol)


def hull_width(h):
    if len(h) < 2:
        return 0.0, 0.0
    span = float(np.linalg.norm(h[:, None] - h[None, :], axis=-1).max()) if len(h) <= 400 else float(np.linalg.norm(h.max(axis=0) - h.min(axis=0)))
    if len(h) < 3:
        return 0.0, span
    edges = np.roll(h, -1, axis=0) - h
    widths = [float(np.max(np.abs(cross2(h - a, e))) / n) for a, e, n in zip(h, edges, np.linalg.norm(edges, axis=1)) if n >= 1e-12]
    return (min(widths) if widths else 0.0), span


def edges_of(sol, k):
    key = ('edges', k)
    if key not in sol.info:
        out = []
        for edge in F.subshapes(sol.faces[k], TopAbs_EDGE, TopoDS.Edge_s):
            if BRep_Tool.Degenerated_s(edge):
                continue
            c = BRepAdaptor_Curve(edge)
            f, l, kind = c.FirstParameter(), c.LastParameter(), c.GetType()
            row = {'f': f, 'l': l, 'ends': np.array([point_of(c.Value(f)), point_of(c.Value(l))]),
                   'samples': np.array([point_of(c.Value(x)) for x in np.linspace(f, l, EDGE_SAMPLES)])}
            if kind == CT.GeomAbs_Line:
                row['kind'] = 'line'
            elif kind in (CT.GeomAbs_Circle, CT.GeomAbs_Ellipse):
                circle = kind == CT.GeomAbs_Circle
                g = c.Circle() if circle else c.Ellipse()
                row.update(kind='conic', c=point_of(g.Location()), x=point_of(g.XAxis().Direction()), y=point_of(g.YAxis().Direction()),
                           a=g.Radius() if circle else g.MajorRadius(), b=g.Radius() if circle else g.MinorRadius(), normal=point_of(g.Axis().Direction()))
            else:
                row.update(kind='other', curve=c)
                if (found := BRepLib_FindSurface(edge, 1e-7, True)).Found():
                    plane = BRepAdaptor_Surface(BRepBuilderAPI_MakeFace(found.Surface(), 1e-7).Face(), False)
                    if plane.GetType() == ST.GeomAbs_Plane:
                        row['normal'] = point_of(plane.Plane().Axis().Direction())
            out.append(row)
        sol.info[key] = out
    return sol.info[key]


def edge_lowest(row, d):
    if row['kind'] == 'line':
        return np.zeros((0, 3))
    if row['kind'] == 'conic':
        ang = row['f'] + ((float(np.arctan2(row['b'] * (row['y'] @ d), row['a'] * (row['x'] @ d))) - row['f']) % (2 * np.pi))
        return np.zeros((0, 3)) if ang > row['l'] + 1e-9 else (row['c'] + row['a'] * np.cos(ang) * row['x'] + row['b'] * np.sin(ang) * row['y'])[None, :]
    c, ss, h, out, g = row['curve'], np.linspace(row['f'], row['l'], EDGE_SAMPLES), row['samples'] @ d, [], (np.sqrt(5) - 1) / 2
    for i in range(1, EDGE_SAMPLES - 1):
        if h[i] >= h[i - 1] and h[i] >= h[i + 1]:
            lo, hi = ss[i - 1], ss[i + 1]
            for _ in range(40):
                m1, m2 = hi - g * (hi - lo), lo + g * (hi - lo)
                lo, hi = (lo, m2) if point_of(c.Value(m1)) @ d >= point_of(c.Value(m2)) @ d else (m1, hi)
            out.append(point_of(c.Value((lo + hi) / 2)))
    return np.array(out).reshape(-1, 3)


def generator_on_face(face, start, axis, s0, s1, samples=33, steps=14):
    if s1 < s0:
        return None
    ss = np.linspace(s0, s1, samples) if s1 > s0 else np.array([s0])
    hits = [i for i, x in enumerate(ss) if on_face(face, start + x * axis)]
    if not hits:
        return None

    def bisect(a, b):
        for _ in range(steps):
            m = (a + b) / 2
            a, b = (m, b) if on_face(face, start + m * axis) else (a, m)
        return a

    return (ss[hits[0]] if hits[0] == 0 else bisect(ss[hits[0]], ss[hits[0] - 1]),
            ss[hits[-1]] if hits[-1] == len(ss) - 1 else bisect(ss[hits[-1]], ss[hits[-1] + 1]))


def contact_points(meshes, d, uv, top, tol):
    low, out, lowest_all, lines_in = top - tol, [], None, [False]
    for v, t, _exact, sol, (rot, shift) in meshes:
        d_local, h = rot.T @ d, v @ d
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
            flat = p3 @ uv
            if lowest_all is None or float(np.max(hp)) > lowest_all[0]:
                lowest_all = (float(np.max(hp)), flat[int(np.argmax(hp))][None, :])
            if sol is None or face < 0:
                out.append(flat); continue
            info, mine = sol.face(face), sol.face_of == face
            kind, slack = info.get('kind'), float(np.max(sol.mesh.defl[mine], initial=0.0)) + 1e-6
            in_plane = lambda pts: bool(len(hh := (_pose_tris(np.atleast_2d(pts), rot, shift)) @ d)) and bool(np.all((hh >= low) & (hh <= top + slack)))

            def keep(pts, line=False):
                out.append(_pose_tris(np.atleast_2d(pts), rot, shift) @ uv); lines_in[0] = lines_in[0] or line

            if kind == 'plane' and abs(float((rot @ unit(info.get('normal', [0, 0, 0]))) @ d)) >= FACING_COS:
                ta, tb = tt, np.roll(tt, -1, axis=1)
                ha, hb = h[ta], h[tb]
                cross, pts = (ha >= low) != (hb >= low), [p3]
                if cross.any():
                    pa, pb = v[ta[cross]], v[tb[cross]]
                    pts.append(pa + ((low - ha[cross]) / (hb[cross] - ha[cross]))[:, None] * (pb - pa))
                out.append(np.concatenate(pts) @ uv); lines_in[0] = True; continue
            if kind == 'sphere':
                low_pt = np.asarray(info['center'], dtype=np.float64) + float(info['radius']) * d_local
                if in_plane(low_pt) and on_face(sol.faces[face], low_pt):
                    keep(low_pt); continue
            if kind == 'cylinder' and not info.get('bore'):
                a = unit(info['axis'])
                e = d_local - (d_local @ a) * a
                s_all = ((v[np.unique(t[mine].reshape(-1))] - shift) @ rot) @ a
                if np.linalg.norm(e) > 1e-9 and abs(float(a @ d_local)) * float(s_all.max() - s_all.min()) <= tol:
                    start = np.asarray(info['origin'], dtype=np.float64) + float(info['radius']) * unit(e)
                    s_rel = s_all - float(start @ a)
                    if (span := generator_on_face(sol.faces[face], start, a, float(s_rel.min()), float(s_rel.max()))) is not None:
                        line = start + np.linspace(span[0], span[1], 9)[:, None] * a
                        if in_plane(line):
                            keep(line[[0, -1]], line=True); continue
            for row in edges_of(sol, face):
                ends = [p for p in row['ends'] if in_plane(p)]
                if len(ends) == 2 and row['kind'] == 'line':
                    keep(ends, line=True)
                elif 'normal' in row and abs(float((rot @ unit(row['normal'])) @ d)) >= FLAT_COS and in_plane(row['samples']):
                    keep(row['samples'], line=True)
                elif pts_e := ends + [p for p in edge_lowest(row, d_local) if in_plane(p)]:
                    keep(pts_e)
    if not out and lowest_all is not None:
        out.append(lowest_all[1])
    return (np.concatenate(out) if out else np.zeros((0, 2))), lines_in[0]


def settled_area(meshes, d, uv, settle, top):
    pts = np.concatenate([v[(v @ d) >= top - settle] for v, *_ in meshes]) @ uv
    return hull_area(hull_2d(pts)) if len(pts) >= 3 else 0.0


def rest_on(meshes, d, centre, tol, band, settle=SETTLE_MIN_MM):
    d = unit(d)
    uv, top = np.column_stack(basis(d)), max(float(np.max(v @ d)) for v, *_ in meshes)
    flat, lined = contact_points(meshes, d, uv, top, tol)
    hull = hull_2d(flat)
    width, span, area = *hull_width(hull), hull_area(hull)
    kind = 'area' if len(hull) >= 3 and width >= POINT_MM else 'line' if lined and span >= POINT_MM else 'point'
    points = len({(round(float(x) / POINT_MM), round(float(y) / POINT_MM)) for x, y in flat}) if kind == 'point' else 0
    near = hull_2d(contact_points(meshes, d, uv, top, band)[0]) if band > tol else hull
    return {'contact': kind, 'area': round(area if kind == 'area' else 0.0, 3), 'margin': round(hull_margin(hull, centre @ uv), 4),
            'height': round(top - float(centre @ d), 4), 'lengthMm': round(span, 3), 'widthMm': round(width, 3),
            'nearArea': round(hull_area(near), 3), 'settledArea': round(settled_area(meshes, d, uv, settle, top), 3),
            'contacts': int(len(flat)), 'hull': int(len(hull)), 'points': points}


def rest(state, request):
    ids = list(request['parts'])
    parts = parts_in(state, request, ids)
    tol, band, meshes = float(request.get('tol', CONTACT_MM)), float(request.get('band', 0.2)), []
    for occ in ids:
        r, t = pose_rt(request, occ)
        for sol in parts[occ].solids:
            try:
                exact = abs(F.shape_volume(sol.placed))
            except Exception:
                exact = None
            meshes.append((_pose_tris(sol.mesh.vertices, r, t), sol.mesh.triangles, exact, sol, (r, t)))
    if not meshes:
        return _ok(faces=[], centre=None, method=None, volume=0.0)
    centre, method, volume = mass_of(meshes)
    lo, hi = np.min([v.min(axis=0) for v, *_ in meshes], axis=0), np.max([v.max(axis=0) for v, *_ in meshes], axis=0)
    settle = max(SETTLE_MIN_MM, SETTLE_SHARE * float(np.max(hi - lo)))
    return _ok(faces=[rest_on(meshes, np.asarray(d, dtype=np.float64), centre, tol, band, settle) for d in request['dirs']],
               centre=r3(centre), method=method, volume=round(volume, 3), settleMm=round(settle, 3))


HANDLERS = {'load': load, 'distance': distance, 'nearby': nearby, 'cast': cast, 'features': features, 'section': section, 'brep': brep, 'rest': rest}
READS_PROFILE = {'env': 'JOINS_READS_PROFILE', 'threshold': 0.3, 'log_keys': ('movers', 'others', 'paths', 'legs', 'pairs', 'part'), 'top': 40}


def main():
    state = {}
    F.run_worker('joins_reads.py', {k: (lambda fn: lambda req: F.profiled(fn, state, req, **READS_PROFILE))(fn) for k, fn in HANDLERS.items()},
                 format_error=lambda e: f'{type(e).__name__}: {e}')


if __name__ == '__main__':
    main()
