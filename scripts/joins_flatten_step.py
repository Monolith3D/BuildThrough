import functools
import hashlib
import io
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
from joins_meshdist import (  # noqa: E402
    BoundsBudgetExpired, Mesh, _near_batches, _pose_tris, _turn_matrix, nearest_triangle, point_triangle_d2,
    bounds as mesh_bounds, check_bounds_deadline, deepest as mesh_deepest,
    overlap as mesh_overlap, swept_bounds, triangle_triangle_d, turned_bounds,
)

from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_Copy, BRepBuilderAPI_Transform
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.BRepTools import BRepTools
from OCP.GeomAbs import GeomAbs_CurveType, GeomAbs_Sphere, GeomAbs_SurfaceType
from OCP.gp import gp_Pnt, gp_Trsf, gp_Vec
from OCP.GProp import GProp_GProps
from OCP.IFSelect import IFSelect_ReturnStatus
from OCP.Interface import Interface_Static
from OCP.Quantity import Quantity_ColorRGBA
from OCP.ShapeFix import ShapeFix_Shape
from OCP.ShapeUpgrade import ShapeUpgrade_ShapeDivideClosed
from OCP.STEPCAFControl import STEPCAFControl_Reader, STEPCAFControl_Writer
from OCP.STEPControl import STEPControl_AsIs
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label, TDF_LabelSequence
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN, TopAbs_ON, TopAbs_REVERSED, TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS
from OCP.TopTools import TopTools_FormatVersion
from OCP.XCAFDoc import XCAFDoc_ColorCurv, XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_DocumentTool

IDENTITY = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]
SOURCES_KEPT, SCENES_KEPT, MAX_OPTIONAL_FINE_TRIANGLES, ADVANCE_SWEEP_BUDGET = 3, 3, 4096, 4096
BARE_FACE_SETTINGS = ((5, False, 0.5), (20, False, 0.8), (0.1, True, 0.5), (0.3, True, 0.8))
MESH_DEFLECTION, FINE_DEFLECTION, LOOK_MM, MIN_STEP_MM, CREEP_MM, INITIAL_ARC_MM = 0.003, 0.0005, 0.1, 1e-3, 0.05, 25.0
MAX_PIECES = 4000  # of a shared solid looked at before its depth stays unproven
SOLIDS, FINE, VOLUMES = {}, {}, {}


def _ok(**kw): return {'ok': True, **kw}
def is_identity_r(r): return bool(np.allclose(r, np.eye(3), atol=1e-12))
def boxes_overlap(alo, ahi, blo, bhi, margin=0.0): return bool(np.all(alo <= bhi + margin) and np.all(blo <= ahi + margin))
def matrix_of(loc): t = loc.Transformation(); return [t.Value(i, j) for i in range(1, 4) for j in range(1, 5)] + [0.0, 0.0, 0.0, 1.0]
def new_xcaf(): doc = TDocStd_Document(TCollection_ExtendedString('MDTV-XCAF')); return doc, XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
def set_name(label, text): TDataStd_Name.Set_s(label, TCollection_ExtendedString(text))
def solids_in(shape): return list(subshapes(shape, TopAbs_SOLID))
def _solids_or_self(shape): return solids_in(shape) or [shape]
def shape_volume(shape): return _gprop(shape, BRepGProp.VolumeProperties_s)
def shape_area(shape): return _gprop(shape, BRepGProp.SurfaceProperties_s)
def point_in_solid(shape, p, tol=1e-6): return BRepClass3d_SolidClassifier(shape, gp_Pnt(float(p[0]), float(p[1]), float(p[2])), tol).State() in (TopAbs_IN, TopAbs_ON)
def asked_ids(request): return set(request.get('occ', {})) | set(request.get('local', {}))
def rel_pose(ra, ta, rb, tb): return ra.T @ rb, ra.T @ (tb - ta)
def _pair_rt(poses, a, b): return rel_pose(*pose_rt(poses, a), *pose_rt(poses, b))
def move_shape(shape, r, t=None): return shape if (t is not None and is_identity_r(r) and not np.any(t)) else shape.Moved(loc_of(r, t))
def world_box(solid, loc): return list(shape_box(solid.Moved(loc)).Get())
def stamp_of(source): s = os.stat(source); return (s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_ino)
def _deadline(request): return time.time() + max(0.0, float(request.get('maxMs', 15000))) / 1000


def unit(v):
    v = np.asarray(v, dtype=np.float64)
    n = np.linalg.norm(v)
    return v / n if n > 0 else v


def lru_touch(cache, key, limit, make=None, on_evict=None):
    if key in cache:
        val = cache.pop(key)
    else:
        while len(cache) >= limit:
            gone = next(iter(cache))
            cache.pop(gone)
            if on_evict:
                on_evict(gone)
        val = make() if callable(make) else make
    cache[key] = val
    return val


def name_of(label):
    attr = TDataStd_Name()
    return attr.Get().ToExtString() if label.FindAttribute(TDataStd_Name.GetID_s(), attr) else ''


def subshapes(shape, kind, cast=None):
    explorer = TopExp_Explorer(shape, kind)
    while explorer.More():
        cur = explorer.Current()
        explorer.Next()
        yield cast(cur) if cast else cur


def _gprop(shape, fn):
    props = GProp_GProps()
    fn(shape, props)
    return float(props.Mass())


def shape_box(shapes, optimal=True):
    box = Bnd_Box()
    for s in (shapes if isinstance(shapes, (list, tuple)) else (shapes,)):
        BRepBndLib.AddOptimal_s(s, box, False, False) if optimal else BRepBndLib.Add_s(s, box)
    return box


def pose_rt(poses, occ):
    m = poses.get(occ) if poses else None
    if m is None:
        return np.eye(3), np.zeros(3)
    a = np.asarray(m, dtype=np.float64)
    if a.size == 3:
        return np.eye(3), a.reshape(3)
    if a.size in (12, 16):
        a = a.reshape(-1, 4)
        return a[:3, :3], a[:3, 3]
    raise ValueError(f'pose for {occ} expects 3, 12 or 16 numbers, got {a.size}')


def loc_of(r, t=None):
    trsf = gp_Trsf()
    if t is None:
        trsf.SetValues(*[float(x) for x in r[:12]])
    elif is_identity_r(r):
        trsf.SetTranslation(gp_Vec(float(t[0]), float(t[1]), float(t[2])))
    else:
        trsf.SetValues(*np.column_stack((r, t)).reshape(12).tolist())
    return TopLoc_Location(trsf)


def posed_box(box, r, t):
    lo, hi = box
    if is_identity_r(r):
        return lo + t, hi + t
    c, h = (lo + hi) * 0.5, (hi - lo) * 0.5
    rc, rh = r @ c + t, np.abs(r) @ h
    return rc - rh, rc + rh


def identity_of(solid):
    buf = io.BytesIO()
    BRepTools.Write_s(solid, buf, False, False, TopTools_FormatVersion.TopTools_FormatVersion_VERSION_1)
    return hashlib.sha256(buf.getvalue()).hexdigest()[:40]


def load(source):
    doc, tool = new_xcaf()
    reader = STEPCAFControl_Reader()
    reader.SetNameMode(True); reader.SetColorMode(True)
    if reader.ReadFile(source) != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise RuntimeError(f'STEP read failed: {source}')
    reader.Transfer(doc)
    roots = TDF_LabelSequence()
    tool.GetFreeShapes(roots)
    leaves, numbered, placements = {}, {}, []

    def segment(label, product, counts):
        base = name_of(label) or name_of(product) or 'unnamed'
        count = counts[base] = counts.get(base, 0) + 1
        return (base if count == 1 else f'{base}#{count}') if re.search(r':[0-9]+$', base) else f'{base}:{count}'

    def walk(label, trail, num_trail, loc):
        if tool.IsAssembly_s(label):
            comps, counts = TDF_LabelSequence(), {}
            tool.GetComponents_s(label, comps, False)
            for i in range(1, comps.Length() + 1):
                comp, ref = comps.Value(i), TDF_Label()
                tool.GetReferredShape_s(comp, ref)
                walk(ref, trail + [name_of(comp)], num_trail + [segment(comp, ref, counts)], loc.Multiplied(tool.GetLocation_s(comp)))
        else:
            shape = tool.GetShape_s(label)
            leaves['+'.join(trail)] = numbered['+'.join(num_trail)] = (shape, loc)
            placements.append((shape, loc))

    root_counts = {}
    for i in range(1, roots.Length() + 1):
        root = roots.Value(i)
        walk(root, [], [segment(root, root, root_counts)], TopLoc_Location())
    return {'doc': doc, 'leaves': leaves, 'numbered': numbered, 'placements': placements, 'stamp': stamp_of(source)}


def rigid_trsf(matrix):
    values = np.asarray(matrix, dtype=float).reshape((4, 4))
    rot = values[:3, :3]
    if (not np.all(np.isfinite(values)) or not np.allclose(values[3], [0, 0, 0, 1], atol=1e-8, rtol=0)
            or not np.allclose(rot @ rot.T, np.eye(3), atol=1e-8, rtol=0) or abs(np.linalg.det(rot) - 1) > 1e-8):
        raise ValueError('expected a proper rigid transform')
    trsf = gp_Trsf()
    trsf.SetValues(*values[:3].reshape(12).tolist())
    return trsf


def parts_of(known, request):
    out, why, leaves = {}, {}, known['leaves']
    for occ, path in request.get('occ', {}).items():
        found = leaves.get(path) or known.get('numbered', {}).get(path)
        if found is None:
            tails = [v for p, v in leaves.items() if p.endswith('+' + path) or path.endswith('+' + p)]
            if len(tails) == 1:
                found = tails[0]
            elif len(tails) > 1:
                why[occ] = f'{len(tails)} instances end with {path}'
                continue
        if found is None:
            others = tuple(o + '+' for o in request.get('without', {}).get(occ, []))
            under = [(p, v) for p, v in leaves.items() if p.startswith(path + '+')]
            items_src = [v for p, v in under if not (p + '+').startswith(others)]
            if not items_src:
                why[occ] = f'every leaf below {path} is bound to another occurrence' if under else f'no instance at {path}'
                continue
        else:
            items_src = [found]
        out[occ] = [(s, loc) for shape, loc in items_src for s in _solids_or_self(shape)]
    part_frames = request.get('partFrames', {})
    for occ, matrix in request.get('local', {}).items():
        if len(matrix) != 16 or not all(np.isfinite(matrix)):
            why[occ] = 'invalid component-local placement'
            continue
        try:
            placement, part_frame = loc_of(matrix), part_frames.get(occ)
            if part_frame is not None:
                fkey, framed = tuple(float(v) for v in part_frame), known.setdefault('framed', {})
                if fkey not in framed:
                    pt = rigid_trsf(part_frame)
                    framed[fkey] = [BRepBuilderAPI_Transform(s.Moved(loc), pt, True).Shape() for shape, loc in known['placements'] for s in _solids_or_self(shape)]
                out[occ] = [(s, placement) for s in framed[fkey]]
            else:
                out[occ] = [(s, placement.Multiplied(loc)) for shape, loc in known['placements'] for s in _solids_or_self(shape)]
        except Exception as error:
            why[occ] = f'invalid component-local placement: {error}'
    for occ, matrix in request.get('transforms', {}).items():
        if occ not in out:
            continue
        try:
            placement = TopLoc_Location(rigid_trsf(matrix))
            out[occ] = [(s, placement.Multiplied(loc)) for s, loc in out[occ]]
        except Exception as error:
            del out[occ]
            why[occ] = f'invalid source registration: {error}'
    return out, why


def ensure(sources, source):
    known = sources.get(source)
    if known is not None and known['stamp'] != stamp_of(source):
        sources.pop(source)
    return lru_touch(sources, source, SOURCES_KEPT, lambda: load(source))


def catalog(sources, request):
    parts, why = parts_of(ensure(sources, request['source']), request)
    solids = {occ: [{'hash': identity_of(s), 'matrix': matrix_of(loc), 'box': world_box(s, loc)} for s, loc in items] for occ, items in parts.items()}
    return _ok(solids=solids, missing=sorted(asked_ids(request) - set(solids)), why=why)


def exact_face(face):
    if BRepAdaptor_Surface(face, False).GetType() != GeomAbs_SurfaceType.GeomAbs_Plane:
        return False
    return all(BRep_Tool.Degenerated_s(e) or BRepAdaptor_Curve(e).GetType() == GeomAbs_CurveType.GeomAbs_Line for e in subshapes(face, TopAbs_EDGE, TopoDS.Edge_s))


def _extract_triangulation(placed, deflection, retry_bare=False):
    BRepMesh_IncrementalMesh(placed, deflection, False, 0.35, True)
    faces = list(subshapes(placed, TopAbs_FACE, TopoDS.Face_s))
    if retry_bare:
        for face in faces:
            for factor, relative, angular in BARE_FACE_SETTINGS:
                if BRep_Tool.Triangulation_s(face, TopLoc_Location()) is not None:
                    break
                BRepMesh_IncrementalMesh(face, factor if relative else deflection * factor, relative, angular, False)
    verts, tris, defl, tri_faces = [], [], [], []
    for face_index, face in enumerate(faces):
        where = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, where)
        if tri is None:
            if retry_bare:
                raise RuntimeError('a face of the solid has no tessellation')
            continue
        t, base, flip = where.Transformation(), len(verts), face.Orientation() == TopAbs_REVERSED
        verts.extend((p.X(), p.Y(), p.Z()) for p in (tri.Node(i).Transformed(t) for i in range(1, tri.NbNodes() + 1)))
        e = (0.0 if exact_face(face) else max(tri.Deflection(), deflection) * 1.25 + 1e-4) if retry_bare else 0.0
        for i in range(1, tri.NbTriangles() + 1):
            a, b, c = tri.Triangle(i).Get()
            tris.append((base + a - 1, base + (c if flip else b) - 1, base + (b if flip else c) - 1))
            if retry_bare:
                defl.append(e); tri_faces.append(face_index)
    return verts, tris, defl, faces, tri_faces


class NotLoaded(Exception):
    pass


def _catch_not_loaded(fn):
    @functools.wraps(fn)
    def wrapped(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except NotLoaded as err:
            return {'ok': False, 'error': str(err), 'reload': True}
    return wrapped


def _require_scene(scenes, key):
    if key not in scenes:
        raise NotLoaded('the distance scene of this design is not loaded')
    return scenes[key]


def _require_meshes(meshes, *ids):
    for occ in ids:
        if occ not in meshes:
            raise NotLoaded(f'no tessellation of {occ} in the scene')
    return tuple(meshes[occ] for occ in ids)


def _require_solids(key, *ids):
    out = [SOLIDS.get((key, occ)) for occ in ids]
    for occ, items in zip(ids, out):
        if not items:
            raise NotLoaded(f'no solids of {occ}')
    return tuple(out) if len(out) > 1 else out[0]


def _drop_scene(gone):
    for kept in (SOLIDS, FINE):
        for k in [k for k in kept if k[0] == gone]:
            kept.pop(k)


def exact_extrema(a, b, allow_inner=False):
    """The OpenCascade distance of two shapes and its solver, None without a usable answer. One shape inside the other
    is an answer only with allow_inner, and then the solver may have no nearest points."""
    ext = BRepExtrema_DistShapeShape(a, b)
    if ext.IsDone() and (ext.NbSolution() > 0 or (allow_inner and ext.InnerSolution())):
        d = float(ext.Value())
        if np.isfinite(d):
            return d, ext
    return None


def _extrema_dist(a, b, allow_inner=False):
    found = exact_extrema(a, b, allow_inner)
    return found and found[0]


def mesh_of(solid, loc, deflection):
    placed = solid.Moved(loc)
    verts, tris, defl, faces, triangle_faces = _extract_triangulation(placed, deflection, retry_bare=True)
    m = Mesh(np.array(verts, dtype=np.float64).reshape(-1, 3), np.array(tris, dtype=np.int64).reshape(-1, 3), np.array(defl))
    m.placed, m.cad_faces, m.triangle_faces = placed, faces, np.array(triangle_faces, dtype=np.int64)
    return m


def scene(sources, scenes, request):
    key = request['key']
    meshes = lru_touch(scenes, key, SCENES_KEPT, dict, _drop_scene)
    asked = asked_ids(request)
    if asked and asked <= set(meshes):
        return _ok(meshed=sorted(asked), bare={}, missing=[], why={}, triangles=0)
    parts, why = parts_of(ensure(sources, request['source']), request)
    deflection, made, bare = float(request.get('deflection', MESH_DEFLECTION)), 0, {}
    for occ, items in parts.items():
        if occ in meshes:
            continue
        SOLIDS[(key, occ)] = items
        try:
            meshes[occ] = [mesh_of(solid, loc, deflection) for solid, loc in items]
            made += sum(len(m.tris) for m in meshes[occ])
        except Exception as error:
            meshes[occ], bare[occ] = None, str(error)
    return _ok(meshed=sorted(set(parts)), bare=bare, missing=sorted(asked - set(meshes)), why=why, triangles=made)


def fine_of(key, occ, coarse, deadline=None):
    check_bounds_deadline(deadline)
    if (key, occ) not in FINE:
        if deadline is not None and sum(len(m.tris) for m in coarse) > MAX_OPTIONAL_FINE_TRIANGLES:
            raise BoundsBudgetExpired()
        items = SOLIDS.get((key, occ))
        try:
            FINE[(key, occ)] = [mesh_of(BRepBuilderAPI_Copy(s).Shape(), loc, FINE_DEFLECTION) for s, loc in items] if items else coarse
        except Exception:
            FINE[(key, occ)] = coarse
    return FINE[(key, occ)]


def bounded_overlap(A, B, r, t, deadline):
    check_bounds_deadline(deadline)
    if deadline is not None and len(A.tris) * len(B.vertices) + len(B.tris) * len(A.vertices) > 1_000_000:
        raise BoundsBudgetExpired()
    return mesh_overlap(A, B, r, t, deadline=deadline)


def contact_witness(ma, mb, r, t, within, deadline):
    where, candidates, considered = loc_of(r, t), [], 0
    for A in ma:
        for B in mb:
            check_bounds_deadline(deadline)
            considered += 1
            if considered > 64:
                break
            if (not getattr(A, 'cad_faces', None) or not getattr(B, 'cad_faces', None)
                    or len(A.triangle_faces) != len(A.tris) or len(B.triangle_faces) != len(B.tris)
                    or not len(A.centroids) or not len(B.centroids)):
                continue
            sampled = np.linspace(0, len(A.centroids) - 1, min(256, len(A.centroids)), dtype=np.int64)
            width = min(4, len(B.tris))
            dist, indices = B.centre_tree.query((A.centroids[sampled] - t) @ r, k=width)
            dist, indices = np.asarray(dist).reshape(-1), np.asarray(indices).reshape(-1)
            count = min(32, len(dist))
            near = np.argpartition(dist, count - 1)[:count]
            for at in near[np.argsort(dist[near], kind='stable')]:
                candidates.append((float(dist[at]), A, B, int(A.triangle_faces[sampled[at // width]]), int(B.triangle_faces[indices[at]])))
        if considered > 64:
            break
    seen, calls = set(), 0
    for _, A, B, fa, fb in sorted(candidates, key=lambda row: row[0]):
        check_bounds_deadline(deadline)
        key = (id(A), id(B), fa, fb)
        if key in seen:
            continue
        seen.add(key)
        if calls >= 8:
            break
        calls += 1
        try:
            d = _extrema_dist(A.cad_faces[fa], B.cad_faces[fb].Moved(where))
            check_bounds_deadline(deadline)
            if d is not None and 0 <= d <= within:
                return d
        except BoundsBudgetExpired:
            raise
        except Exception:
            pass
    return None


def _pair_bounds(ma, mb, r, t, cap, within, deadline, dm=np.inf, below=None, below_early=False, stop_within=False):
    lo = hi = np.inf
    for A in ma:
        for B in mb:
            low, high, d = mesh_bounds(A, B, r, t, cap, within=within, below=below, below_early=below_early, deadline=deadline)
            check_bounds_deadline(deadline)
            lo, hi, dm = min(lo, low), min(hi, high), min(dm, d)
            if stop_within and within is not None and hi <= within:
                return min(lo, 0.0), hi, dm
            if below is not None and lo <= below:
                return lo, hi, dm
    return lo, hi, dm


@_catch_not_loaded
def distance_bounds(scenes, request):
    key = request['key']
    meshes = _require_scene(scenes, key)
    poses, cap, certify = request.get('poses', {}), float(request.get('cap', 1.0e9)), bool(request.get('certify', True))
    within = None if request.get('within') is None else float(request['within'])
    decide, deadline = bool(request.get('decide')) and within is not None, _deadline(request)
    lows, highs, dists, over, unresolved = [], [], [], [], []

    def emit(lo, hi, dm, ov=False, unres=False):
        lows.append(float(lo)); highs.append(float(hi) if np.isfinite(hi) else 1.0e9)
        dists.append(float(dm) if np.isfinite(dm) else 1.0e9); over.append(bool(ov)); unresolved.append(unres)

    for a, b in request['pairs']:
        try:
            check_bounds_deadline(deadline)
            ma, mb = _require_meshes(meshes, a, b)
            if ma is None or mb is None:
                emit(-1.0e9, 1.0e9, 1.0e9, False, True); continue
            r, t = _pair_rt(poses, a, b)
            lo, hi, dm = _pair_bounds(ma, mb, r, t, cap, within, deadline, below=within if decide else None, stop_within=True)
            if within is not None and lo <= within < hi:
                if any((key, occ) not in FINE and sum(len(m.tris) for m in meshes[occ]) > MAX_OPTIONAL_FINE_TRIANGLES for occ in (a, b)):
                    if (witness := contact_witness(ma, mb, r, t, within, deadline)) is not None:
                        emit(0.0, witness, dm); continue
                ma, mb = fine_of(key, a, ma, deadline=deadline), fine_of(key, b, mb, deadline=deadline)
                lo, hi, dm = _pair_bounds(ma, mb, r, t, cap, within, deadline, dm=dm, below=within if decide else None, below_early=decide)
                if decide and lo <= within:
                    check_bounds_deadline(deadline); emit(lo, hi, dm); continue
            ov = certify and lo <= 0.05 and not (within is not None and hi <= within) and any(bounded_overlap(A, B, r, t, deadline) for A in ma for B in mb)
            check_bounds_deadline(deadline); emit(lo, hi, dm, ov)
        except BoundsBudgetExpired:
            emit(0.0, 1.0e9, 1.0e9, False, True)
    return _ok(lb=lows, ub=highs, d=dists, overlap=over, unresolved=unresolved)


@_catch_not_loaded
def distance_depth(scenes, request):
    meshes, poses, out = _require_scene(scenes, request['key']), request.get('poses', {}), []
    for a, b in request['pairs']:
        ma, mb = _require_meshes(meshes, a, b)
        out.append(-1.0 if (ma is None or mb is None) else float(max(mesh_deepest(A, B, *_pair_rt(poses, a, b)) for A in ma for B in mb)))
    return _ok(depth=out)


def posed(solid, loc, poses, occ):
    placed, m = solid.Moved(loc), poses.get(occ)
    return placed if m is None else move_shape(placed, m)


def solid_volume(key, occ, items):
    if (key, occ) not in VOLUMES:
        VOLUMES[(key, occ)] = sum(abs(shape_volume(s.Moved(loc))) for s, loc in items)
    return VOLUMES[(key, occ)]


def fits_within(solid, sides, limit):
    """Whether the whole surface of the shared solid of two parts is shown to lie within `limit` of the surface of each.
    The distance to one triangle is convex, so over a flat piece it is largest at a corner: one triangle within the
    limit of all three corners settles the piece, and a piece no triangle settles is cut in four. How far either mesh
    may lie off its curved face is taken from the limit. A solid that cannot be meshed shows nothing."""
    try:
        shared, pieces = mesh_of(solid, TopLoc_Location(), MESH_DEFLECTION), 0
    except Exception:
        return False
    if not all(len(mesh.tris) for mesh in (shared, *(mesh for mesh, _ in sides))):
        return False
    for mesh, (r, t) in sides:
        left = list(zip((shared.tris - t) @ r, limit - shared.defl))
        while left:
            (piece, room), pieces = left.pop(), pieces + 1
            depth, n = nearest_triangle(mesh, piece.mean(axis=0))
            most = room - mesh.defl[n]
            if depth > most or pieces > MAX_PIECES:
                return False
            if point_triangle_d2(piece, *np.broadcast_to(mesh.tris[n][:, None], (3, 3, 3))).max() > most * most:
                a, b, c = piece
                ab, bc, ca = (a + b) / 2, (b + c) / 2, (c + a) / 2
                left += [(np.array(cut), room) for cut in ((a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca))]
    return True


@_catch_not_loaded
def distance_common(scenes, request):
    key = request['key']
    meshes = _require_scene(scenes, key)
    poses, limit, out, small, areas, fits = request.get('poses', {}), request.get('within'), [], [], [], []
    for a, b in request['pairs']:
        ia, ib = SOLIDS.get((key, a)), SOLIDS.get((key, b))
        if not ia or not ib:
            out.append(-1.0); small.append(-1.0); areas.append(-1.0); fits.append(False); continue
        small.append(min(solid_volume(key, a, ia), solid_volume(key, b, ib)))
        total, area, fit = 0.0, 0.0, limit is not None and bool(meshes.get(a) and meshes.get(b))
        for i, (sa, la) in enumerate(ia):
            for j, (sb, lb) in enumerate(ib):
                xa, xb = posed(sa, la, poses, a), posed(sb, lb, poses, b)
                if shape_box(xa, False).IsOut(shape_box(xb, False)):
                    continue
                op = BRepAlgoAPI_Common(xa, xb)
                if not op.IsDone():
                    total = -1.0; break
                volume, shared = shape_volume(op.Shape()), solids_in(op.Shape())
                total += max(0.0, volume)
                area += max(0.0, shape_area(op.Shape()))
                if fit:
                    sides = ((meshes[a][i], pose_rt(poses, a)), (meshes[b][j], pose_rt(poses, b)))
                    fit = bool(shared or volume == 0) and all(fits_within(s, sides, limit) for s in shared)
            if total < 0:
                break
        out.append(total); areas.append(area if total >= 0 else -1.0); fits.append(fit and total >= 0)
    return _ok(volume=out, small=small, area=areas, **({'fits': fits} if limit is not None else {}))


def _contained(sa, la, sb, lb, A, B, r, t, where):
    if not boxes_overlap(*A.box, *posed_box(B.box, r, t), 1e-6):
        return False
    return bool((len(A.vertices) and point_in_solid(sb.Moved(lb).Moved(where), A.vertices[0]))
                or (len(B.vertices) and point_in_solid(sa.Moved(la), r @ B.vertices[0] + t)))


def _exact_solid_pair(sa, la, sb, lb, A, B, r, t, where, best):
    if A is not None and B is not None and len(A.tris) and len(B.tris) and getattr(A, 'cad_faces', None) and getattr(B, 'cad_faces', None):
        if _contained(sa, la, sb, lb, A, B, r, t, where):
            return 0.0
        tb, margin, ub = _pose_tris(B.tris, r, t), A.dmax + B.dmax + 1e-6, best
        state, pair_lb = {'limit': ub + margin if np.isfinite(ub) else np.inf}, {}
        for i, j, _ in _near_batches(A, B, tb.min(axis=1), tb.max(axis=1), lambda: state['limit']):
            d, ed = triangle_triangle_d(A.tris[i], tb[j]), A.defl[i] + B.defl[j]
            lb, hit_ub = np.maximum(0.0, d - ed), float(np.min(d + ed))
            if hit_ub < ub:
                ub = hit_ub; state['limit'] = ub + margin
            keep = lb <= ub + 1e-9
            if np.any(keep):
                for fa, fb, v in zip(A.triangle_faces[i[keep]].tolist(), B.triangle_faces[j[keep]].tolist(), lb[keep].tolist()):
                    if v < pair_lb.get((fa, fb), np.inf):
                        pair_lb[(fa, fb)] = v
        for (fa, fb), lb_val in sorted(pair_lb.items(), key=lambda kv: kv[1]):
            if lb_val >= best:
                break
            d = _extrema_dist(A.cad_faces[fa], B.cad_faces[fb].Moved(where))
            if d is not None and d < best:
                best = d
                if best <= 0.0:
                    return 0.0
        return best
    xa, xb = sa.Moved(la), sb.Moved(lb).Moved(where)
    if np.isfinite(best) and shape_box(xa, False).Distance(shape_box(xb, False)) >= best:
        return best
    d = _extrema_dist(xa, xb, allow_inner=True)
    return min(best, d) if d is not None else best


@_catch_not_loaded
def distance_exact(scenes, request):
    key = request['key']
    meshes, poses, out = _require_scene(scenes, key), request.get('poses', {}), []
    for a, b in request['pairs']:
        ia, ib = _require_solids(key, a, b)
        ma, mb, (r, t) = meshes.get(a), meshes.get(b), _pair_rt(poses, a, b)
        where, best = loc_of(r, t), np.inf
        for ka, (sa, la) in enumerate(ia):
            A = ma[ka] if ma is not None and ka < len(ma) else None
            for kb, (sb, lb) in enumerate(ib):
                best = _exact_solid_pair(sa, la, sb, lb, A, mb[kb] if mb is not None and kb < len(mb) else None, r, t, where, best)
                if best <= 0.0:
                    break
            if best <= 0.0:
                break
        out.append(float(best) if np.isfinite(best) else None)
    return _ok(distances=out)


@_catch_not_loaded
def placement_bounds(scenes, request):
    key = request['key']
    _require_scene(scenes, key)
    poses, frame = request.get('poses', {}), request.get('frame')
    return _ok(boxes={occ: list(shape_box([move_shape(posed(s, l, poses, occ), frame) if frame else posed(s, l, poses, occ) for s, l in _require_solids(key, occ)]).Get()) for occ in request['parts']})


def lathed(mesh, k, c, sides=48, most=32):
    rel = mesh.tris - c
    along = rel @ k
    out = np.linalg.norm(rel - along[:, :, None] * k, axis=2).max(axis=1)
    low, high, cuts = along.min(axis=1), along.max(axis=1), np.unique(np.round(along, 4))
    cuts[0], cuts[-1] = low.min(), high.max()
    if len(cuts) > most:
        cuts = np.linspace(cuts[0], cuts[-1], most)
    u = unit(np.cross(k, np.eye(3)[np.argmin(np.abs(k))]))
    turn = 2 * np.pi * np.arange(sides) / sides
    rim = (np.cos(turn)[:, None] * u + np.sin(turn)[:, None] * np.cross(k, u)) / np.cos(np.pi / sides)
    j, n = np.arange(sides), (np.arange(sides) + 1) % sides
    ring = np.vstack([np.column_stack([j, n, n + sides]), np.column_stack([j, n + sides, j + sides]),
                      np.column_stack([np.full(sides, 2 * sides), n, j]), np.column_stack([np.full(sides, 2 * sides + 1), j + sides, n + sides])])
    points, tris, slack, radii = [], [], [], np.zeros(len(cuts) - 1)
    for q, (z0, z1) in enumerate(zip(cuts[:-1], cuts[1:])):
        edge = min(1e-4, 0.25 * (z1 - z0))
        inside = (low < z1 - edge) & (high > z0 + edge)
        if inside.any():
            r = radii[q] = out[inside].max()
            tris.append(ring + len(points) * (2 * sides + 2)); slack.append(np.full(len(ring), mesh.defl[inside].max()))
            points.append(np.vstack([c + z0 * k + r * rim, c + z1 * k + r * rim, c + z0 * k, c + z1 * k]))
    if not points:
        return None, None
    corners = radii / np.cos(np.pi / sides)

    def holds(others):
        rel = others - c
        z = rel @ k
        band = lambda side: corners[np.clip(np.searchsorted(cuts, z, side) - 1, 0, len(corners) - 1)]
        return bool(((z >= cuts[0]) & (z <= cuts[-1]) & (np.linalg.norm(np.cross(rel, k), axis=1) <= np.maximum(band('left'), band('right')))).any())
    return Mesh(np.vstack(points), np.vstack(tris), np.concatenate(slack)), holds


class Advance:
    def __init__(self, key, meshes, a, b, s0, request, going_on):
        start, end, turn = request.get('from', {}), request.get('to', {}), request.get('turn')
        self.key, self.a, self.b, self.ma, self.mb, self.fine = key, a, b, list(meshes[a]), list(meshes[b]), False
        self.cap, self.touch, self.min_length, max_depth = float(request.get('cap', 5.0)), float(request['touch']), float(request.get('minLength', 1.0)), int(request.get('depth', 12))
        ra, ta0 = pose_rt(start, a)
        r, t = rel_pose(ra, ta0, *pose_rt(start, b))
        if turn is None:
            w = -(ra.T @ (pose_rt(end, a)[1] - ta0))
            self.span = float(np.linalg.norm(w))
            self.sweep = lambda g0, g1, A, B, decide: swept_bounds(A, B, r, t + w * g0, w * (g1 - g0), self.cap, decide=decide, budget=ADVANCE_SWEEP_BUDGET, deadline=self.deadline)
            self.placed, self.rate, arcs = (lambda g: (r, t + w * g)), (lambda _d: self.span), 1
        else:
            k = unit(ra.T @ np.asarray(turn['axis'], dtype=np.float64))
            c, angle = ra.T @ (np.asarray(turn['center'], dtype=np.float64) - ta0), float(turn['angle'])
            v = ra.T @ np.asarray(turn.get('travel', [0.0, 0.0, 0.0]), dtype=np.float64)
            far = float(np.linalg.norm(v))
            rad = lambda pts: float(np.linalg.norm(np.cross(pts - c, k), axis=1).max())
            reach_a = max(rad(np.vstack([A.vertices for A in self.ma])) + max(A.dmax for A in self.ma), 1e-9)
            reach_b = rad(_pose_tris(np.vstack([B.vertices for B in self.mb]), r, t)) + max(B.dmax for B in self.mb) + far
            self.span = abs(angle) * reach_a + far
            round_of = {id(A): lathed(A, k, c) for A in self.ma} if far else {}

            def sweep(g0, g1, A, B, decide):
                slack, (whole, holds) = far * (g1 - g0) / 2, round_of.get(id(A), (None, None))
                if whole is not None and not holds(_pose_tris(B.vertices, r, t - v * g0)):
                    low = swept_bounds(whole, B, r, t - v * g0, -v * (g1 - g0), self.cap, decide=decide, budget=ADVANCE_SWEEP_BUDGET, deadline=self.deadline)
                    if low > decide:
                        return low
                if (g1 - g0) * self.span > 2 * INITIAL_ARC_MM:
                    return -np.inf
                return turned_bounds(A, B, r, t - v * (g0 + g1) / 2, k, c, -angle * g0, -angle * g1, self.cap, decide=decide + slack, budget=ADVANCE_SWEEP_BUDGET, deadline=self.deadline) - slack
            self.sweep = sweep
            self.placed = lambda g: (q := _turn_matrix(k, -angle * g), q @ r, q @ (t - v * g - c) + c)[1:]
            self.rate = lambda d: abs(angle) * max(1e-9, min(reach_a, reach_b + d)) + far
            arcs = 1 if far else max(1, int(np.ceil((1.0 - s0) * self.span / INITIAL_ARC_MM)))
        edges = [s0 + (1.0 - s0) * q / arcs for q in range(arcs + 1)]
        self.stack = [(edges[q], edges[q + 1], max_depth) for q in range(arcs - 1, -1, -1)]
        self.u, self.part, self.last, self.worked, self.waited = s0, None, -np.inf, False, False
        if going_on:
            self.stack, self.part = [tuple(x) for x in going_on['stack']], going_on['part'] and tuple(going_on['part'])
            self.last, self.waited = -np.inf if going_on['last'] is None else going_on['last'], going_on['waited']

    def leg_bound(self, g0, g1, decide):
        self.calls['swept'] += 1
        low = np.inf
        for A in self.ma:
            for B in self.mb:
                low = min(low, self.sweep(g0, g1, A, B, decide))
                if low <= decide:
                    return low
        return low

    def at(self, g):
        self.calls['bounds'] += 1
        return _pair_bounds(self.ma, self.mb, *self.placed(g), self.cap, self.touch, self.deadline, stop_within=True)[:2]

    def piece(self):
        touch, u = self.touch, self.u
        if self.part is not None and u > self.part[1]:
            self.part = None
        if self.part is None:
            while self.stack and self.stack[-1][1] <= u:
                self.stack.pop()
            if not self.stack or u >= 1.0:
                return {'apart': True}
            f0, f1, depth = self.stack[-1]
            f0 = max(f0, u)
            low = self.leg_bound(f0, f1, touch)
            self.stack.pop()
            if low > touch:
                self.u = f1
            elif depth == 0 or (f1 - f0) * self.span <= self.min_length:
                self.part, self.last = (f0, f1), -np.inf
            else:
                mid = (f0 + f1) / 2
                self.stack += [(mid, f1, depth - 1), (f0, mid, depth - 1)]
            return None
        lo, hi = self.at(u)
        if hi > touch and lo <= touch / 2 + MIN_STEP_MM and not self.fine:
            self.ma, self.mb, self.fine = list(fine_of(self.key, self.a, self.ma, deadline=self.deadline)), list(fine_of(self.key, self.b, self.mb, deadline=self.deadline)), True
            lo, hi = self.at(u)
        if hi <= touch:
            return {'within': True, 'at': u}
        if lo <= touch / 2 + MIN_STEP_MM:
            ahead = min(1.0, u + LOOK_MM / self.rate(lo))
            _, hi2 = self.at(ahead)
            rg, tg = self.placed(ahead)
            if hi2 <= touch or any(bounded_overlap(A, B, rg, tg, self.deadline) for A in self.ma for B in self.mb):
                return {'within': True, 'at': ahead}
            return {'undecided': True, 'at': u, 'lb': float(lo), 'ub': float(hi)}
        step = (lo - touch / 2) / self.rate(lo)
        if step * self.span < CREEP_MM and lo >= self.last - CREEP_MM / 10:
            stop = self.part[1]
            for _ in range(4):
                if (stop - u) * self.span <= CREEP_MM:
                    break
                if self.leg_bound(u, stop, touch / 2) > touch / 2:
                    step = max(step, stop - u); break
                stop = u + (stop - u) / 4
        self.last, self.u = lo, u + step
        if self.u > self.part[1]:
            self.part = None
        return None


@_catch_not_loaded
def distance_advance(scenes, request):
    key = request['key']
    meshes, deadline = _require_scene(scenes, key), _deadline(request)
    starts = request.get('starts') or [0.0] * len(request['pairs'])
    continues = request.get('continues') or [None] * len(starts)
    events, calls, going = [None] * len(starts), {'swept': 0, 'bounds': 0}, []
    for index, ((a, b), s0, going_on) in enumerate(zip(request['pairs'], starts, continues)):
        ma, mb = _require_meshes(meshes, a, b)
        if ma is None or mb is None:
            events[index] = {'bare': True, 'at': float(s0)}; continue
        kept = Advance(key, meshes, a, b, float(s0), request, going_on)
        kept.deadline, kept.calls = deadline, calls
        going.append((index, kept))
    going.sort(key=lambda item: not item[1].waited)
    first = True
    while going and time.time() < deadline:
        for item in list(going):
            if time.time() >= deadline:
                break
            index, kept = item
            try:
                event = kept.piece(); kept.worked = True
            except BoundsBudgetExpired:
                event = {'undecided': True, 'at': min(kept.u, 1.0)} if first or time.time() < deadline else None
            first = False
            if event is not None:
                events[index] = event; going.remove(item)
    for index, kept in going:
        events[index] = {'paused': True, 'at': min(kept.u, 1.0), 'continue': {'stack': kept.stack, 'part': kept.part, 'last': None if np.isinf(kept.last) else kept.last, 'waited': not kept.worked}}
    return _ok(events=events, calls=calls)


def export_copy(solid):
    shape = BRepBuilderAPI_Copy(solid).Shape()
    faces = subshapes(shape, TopAbs_FACE, TopoDS.Face_s)
    face = next(faces, None)
    if face is None or next(faces, None) is not None or (surface := BRepAdaptor_Surface(face)).GetType() != GeomAbs_Sphere:
        return shape
    r, vol, area = surface.Sphere().Radius(), shape_volume(shape), shape_area(shape)
    exp_v, exp_a = 4 * np.pi * r ** 3 / 3, 4 * np.pi * r ** 2
    if not BRepCheck_Analyzer(shape).IsValid() or abs(vol - exp_v) > 1e-9 * exp_v or abs(area - exp_a) > 1e-9 * exp_a:
        return shape
    divider = ShapeUpgrade_ShapeDivideClosed(shape)
    divider.SetNbSplitPoints(1)
    if not divider.Perform():
        return shape
    split = divider.Result()
    if not BRepCheck_Analyzer(split).IsValid():
        fix = ShapeFix_Shape(split); fix.Perform(); split = fix.Shape()
    return shape if (not BRepCheck_Analyzer(split).IsValid() or len(solids_in(split)) != 1 or abs(shape_volume(split) - vol) > 1e-9 * vol) else split


def _write_step(doc, path, error):
    Interface_Static.SetCVal_s('write.step.schema', 'AP214IS')
    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True); writer.SetColorMode(True)
    writer.Transfer(doc, STEPControl_AsIs)
    if writer.Write(path) != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise RuntimeError(error)


def flatten(sources, request):
    parts, why = parts_of(ensure(sources, request['source']), request)
    out_doc, out_tool = new_xcaf()
    placed = {}
    for occ, items in parts.items():
        for k, (solid, loc) in enumerate(items):
            set_name(out_tool.AddShape(export_copy(solid.Moved(loc)), False), f'{occ}~{k}')
        placed[occ] = matrix_of(items[0][1]) if occ in request.get('occ', {}) or occ in request.get('local', {}) else IDENTITY
    set_name(out_tool.AddShape(BRepPrimAPI_MakeBox(gp_Pnt(-1.0e6, -1.0e6, -1.0e6), 0.01, 0.01, 0.01).Shape(), False), 'joins-anchor')
    _write_step(out_doc, request['out'], f"STEP write failed: {request['out']}")
    return _ok(placed=placed, missing=sorted(asked_ids(request) - set(placed)), why=why)


def extract_subtree(sources, request):
    known = ensure(sources, request['source'])
    prefix, excluded = request['extract'], request.get('exclude', [])
    if not isinstance(excluded, list) or not all(isinstance(v, str) and v for v in excluded):
        raise ValueError('subtree exclusions must be nonempty source path fragments')
    selected = [(name, shape, loc) for name, (shape, loc) in known['leaves'].items()
                if (name == prefix or name.startswith(prefix + '+')) and not any(v in name for v in excluded)]
    if not selected:
        raise ValueError('no source leaves at ' + prefix)
    doc, tool = new_xcaf()
    root = tool.NewShape()
    colors = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    src_colors = XCAFDoc_DocumentTool.ColorTool_s(known['doc'].Main()) if known.get('doc') else None
    set_name(root, prefix.split('+')[-1])
    color = Quantity_ColorRGBA()
    for name, shape, loc in selected:
        label = tool.AddShape(shape, False)
        if src_colors is not None:
            for kind in (XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_ColorCurv):
                if src_colors.GetColor(shape, kind, color):
                    colors.SetColor(label, color, kind)
                for face in subshapes(shape, TopAbs_FACE):
                    if src_colors.GetColor(face, kind, color):
                        colors.SetColor(tool.AddSubShape(label, face), color, kind)
        leaf = name.split('+')[-1]
        set_name(label, leaf)
        set_name(tool.AddComponent(root, label, loc), name[len(prefix):].lstrip('+') or leaf)
    tool.UpdateAssemblies()
    _write_step(doc, request['out'], 'subtree STEP write failed')
    return _ok(sourcePaths=[name for name, _, _ in selected], leaves=len(selected))


def profiled(fn, *args, env='JOINS_WORKER_PROFILE', threshold=3.0, log_keys=('pairs', 'cap', 'touch', 'within', 'turn'), top=30):
    folder = os.environ.get(env)
    if not folder:
        return fn(*args)
    import cProfile, pstats
    prof, started = cProfile.Profile(), time.time()
    reply = prof.runcall(fn, *args)
    if time.time() - started > threshold:
        with open(os.path.join(folder, f'{fn.__name__}-{int(started * 1000)}.txt'), 'w', encoding='utf-8') as out:
            out.write(json.dumps({k: v for k, v in args[-1].items() if k in log_keys}) + '\n')
            pstats.Stats(prof, stream=out).sort_stats('cumulative').print_stats(top)
    return reply


def run_worker(name, handlers, default=None, format_error=str):
    if sys.argv[1:] != ['--worker']:
        raise SystemExit(f'usage: {name} --worker')
    protocol = os.dup(1); os.dup2(2, 1)
    out = os.fdopen(protocol, 'w', encoding='utf-8')
    sys.stdout = sys.stderr
    out.write(json.dumps({'ready': True, 'pid': os.getpid()}) + '\n'); out.flush()
    for line in sys.stdin:
        if not line.strip():
            continue
        started = time.time()
        try:
            request = json.loads(line)
            fn = next((fn for key, fn in handlers.items() if request.get(key)), default)
            reply = fn(request) if fn is not None else {'ok': False, 'error': 'unknown request'}
            if isinstance(reply, dict) and reply.get('ok') and 'ms' not in reply:
                reply = {**reply, 'ms': round((time.time() - started) * 1000)}
        except NotLoaded as err:
            reply = {'ok': False, 'error': str(err), 'reload': True}
        except Exception as error:
            reply = {'ok': False, 'error': format_error(error)}
        out.write(json.dumps(reply) + '\n'); out.flush()


def main():
    sources, scenes = {}, {}
    handlers = {
        'extract': lambda req: extract_subtree(sources, req), 'scene': lambda req: scene(sources, scenes, req),
        'catalog': lambda req: catalog(sources, req),
        **{k: (lambda fn: lambda req: profiled(fn, scenes, req))(fn) for k, fn in (
            ('placementBounds', placement_bounds), ('bounds', distance_bounds), ('advance', distance_advance),
            ('depth', distance_depth), ('common', distance_common), ('exact', distance_exact),
        )},
    }
    run_worker('joins_flatten_step.py', handlers, default=lambda req: flatten(sources, req))


if __name__ == '__main__':
    main()
