# The join system's OCCT worker: reads a CAD source STEP once and answers two questions about its parts.
#
#   flatten: every requested Builder occurrence becomes its own product, named by its occurrence id and
#            placed where the source places it, written as one flat STEP SolidCraft inserts. A repeated
#            part shares one definition across its placements, and a geometry answer about shared bodies
#            cannot say which placement it means: in the flat file every placement is its own body.
#   catalog: every requested occurrence's solids, each with its identity (a hash of its exact B-rep in
#            its definition's frame, so the same definition placed twice is one identity), its world
#            placement and its tight world box. The checks key their answers by these identities.
#
# A stored tree's part is asked by its instance path below the root. A model evaluation names every
# solid it makes (its STEP solid names, stable at every size, such as 'a_093_A_250_seal_tape_wall_L_1'),
# and its part is asked by those names. A name the source does not have, or has twice, is not guessed:
# the part is answered missing, with the reason.
#
# Run with the CadQuery venv's Python (STUDIO_NATIVE_OCCT_PYTHON) as a worker speaking JSON lines:
#   python joins_flatten_step.py --worker
#   {"source": "<step>", "occ": {"<occId>": "<path>"}, "out": "<flat step>"}             flatten by path
#        with "without": {"<occId>": ["<path>", ...]}: the paths below its own that other occurrences are bound to
#   {"source": "<step>", "named": {"<occId>": ["<solid name>", ...]}, "out": "<flat>"}  flatten by name
#   {"catalog": true, "source": "<step>", "occ": {...} | "named": {...}}                    the solids
#   {"mesh": true, "source": "<step>", "named": {...}, "deflection": mm}                    the triangles
#   {"scene": true, "key": "<design>", "source": "<step>", "occ" | "named": {...}}           tessellate parts for distances
#   {"bounds": true, "key": "<design>", "pairs": [[a, b]], "poses": {"<occId>": [12]}, "cap": mm, "certify": true, "within"?: mm}
#   {"depth": true, "key": "<design>", "pairs": [[a, b]], "poses": {...}}: how deep each pair overlaps at least
#   {"common": true, "key": "<design>", "pairs": [[a, b]], "poses": {...}}: the exact common solid of each pair's
#        B-reps at the poses (OCCT boolean common): its volume (mm3) and surface area (mm2), and the smaller
#        part's volume, -1 where it cannot be made: the witness that tells two solids touching or sliding
#        along each other (none, or a sliver thinner than contact) from one entering the other's material
#        per pair: a lower and an upper bound of the distance of its solids at those poses (3 x 4 row-major,
#        source frame, a part not named stays at its seat), and whether they certainly overlap
#        (scripts/joins_meshdist.py says how the bounds hold)
#   {"advance": true, "key": "<design>", "pairs": [[a, b]], "starts": [fraction], "from": {...}, "to": {...}
#    | "turn": {"axis", "center", "angle"}, "touch": mm, "cap": mm, "minLength": mm, "depth": n, "maxMs": ms}
#        per pair, a moving from its "from" pose to its "to" pose (or turned from it about the axis through the
#        centre by the angle, radians, source frame), b where it is, from its start fraction onward: the
#        first fraction where it is within touch by the bounds ("within"), where the bounds leave it
#        undecided ("undecided", with them), or that it stays apart to the end ("apart"); "paused" when
#        maxMs ran out (with its "continue", which the next request of the same advancement passes in "continues"
#        to go on from what this one proved), "bare" when a part has no tessellation
# answers {"ok": true, "placed": {"<occId>": [16 numbers row-major, mm]}, "missing": [...], "why": {...}}
# or {"ok": true, "solids": {"<occId>": [{"hash", "matrix", "box"}]}, "missing": [...], "why": {...}}.
# The source is only read and kept loaded for the next request. Nothing is healed or changed.
import base64
import hashlib
import io
import json
import struct
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
from joins_meshdist import BoundsBudgetExpired, check_bounds_deadline, Mesh, _near_batches, bounds as mesh_bounds, deepest as mesh_deepest, overlap as mesh_overlap, swept_bounds, triangle_triangle_d, turned_bounds, _turn_matrix  # noqa: E402

from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.GeomAbs import GeomAbs_CurveType, GeomAbs_Sphere, GeomAbs_SurfaceType
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepClass3d import BRepClass3d_SolidClassifier
from OCP.BRepGProp import BRepGProp
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.GProp import GProp_GProps
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepBuilderAPI import BRepBuilderAPI_Copy, BRepBuilderAPI_Transform
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.BRepTools import BRepTools
from OCP.gp import gp_Pnt, gp_Trsf
from OCP.IFSelect import IFSelect_ReturnStatus
from OCP.ShapeFix import ShapeFix_Shape
from OCP.ShapeUpgrade import ShapeUpgrade_ShapeDivideClosed
from OCP.Interface import Interface_Static
from OCP.STEPCAFControl import STEPCAFControl_Reader, STEPCAFControl_Writer
from OCP.STEPControl import STEPControl_AsIs
from OCP.StepRepr import StepRepr_RepresentationItem
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label, TDF_LabelSequence
from OCP.TDocStd import TDocStd_Document
from OCP.Quantity import Quantity_ColorRGBA
from OCP.XCAFDoc import XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_ColorCurv
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_IN, TopAbs_ON, TopAbs_REVERSED, TopAbs_SOLID
from OCP.TopoDS import TopoDS
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopTools import TopTools_FormatVersion
from OCP.XCAFDoc import XCAFDoc_DocumentTool

IDENTITY = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]


def name_of(label):
    attr = TDataStd_Name()
    if label.FindAttribute(TDataStd_Name.GetID_s(), attr):
        return attr.Get().ToExtString()
    return ''


def matrix_of(loc):
    t = loc.Transformation()
    rows = []
    for i in range(1, 4):
        rows.extend([t.Value(i, 1), t.Value(i, 2), t.Value(i, 3), t.Value(i, 4)])
    return rows + [0.0, 0.0, 0.0, 1.0]


def solids_in(shape):
    out = []
    explorer = TopExp_Explorer(shape, TopAbs_SOLID)
    while explorer.More():
        out.append(explorer.Current())
        explorer.Next()
    return out


def identity_of(solid):
    """The exact B-rep of a solid in its definition's frame, hashed: one identity for one shape."""
    buf = io.BytesIO()
    BRepTools.Write_s(solid, buf, False, False, TopTools_FormatVersion.TopTools_FormatVersion_VERSION_1)
    return hashlib.sha256(buf.getvalue()).hexdigest()[:40]


def world_box(solid, loc):
    box = Bnd_Box()
    BRepBndLib.AddOptimal_s(solid.Moved(loc), box, False, False)
    return list(box.Get())


def load(source):
    """Every leaf placement of a source by its instance path below the root, with shape and world location."""
    doc = TDocStd_Document(TCollection_ExtendedString('MDTV-XCAF'))
    reader = STEPCAFControl_Reader()
    reader.SetNameMode(True)
    reader.SetColorMode(True)
    if reader.ReadFile(source) != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise RuntimeError(f'STEP read failed: {source}')
    reader.Transfer(doc)
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    roots = TDF_LabelSequence()
    tool.GetFreeShapes(roots)
    leaves = {}
    numbered = {}
    placements = []

    def segment(label, product, counts):
        # The import's own path segment (pipeline/step_structure_extract.ts): the instance name, else the product's,
        # numbered among its siblings, so siblings of one name are told apart where the raw names repeat.
        base = name_of(label) or name_of(product) or 'unnamed'
        counts[base] = counts.get(base, 0) + 1
        count = counts[base]
        if re.search(r':[0-9]+$', base):
            return base if count == 1 else f'{base}#{count}'
        return f'{base}:{count}'

    def walk(label, trail, numbered_trail, loc):
        if tool.IsAssembly_s(label):
            comps = TDF_LabelSequence()
            tool.GetComponents_s(label, comps, False)
            counts = {}
            for i in range(1, comps.Length() + 1):
                comp = comps.Value(i)
                ref = TDF_Label()
                tool.GetReferredShape_s(comp, ref)
                walk(ref, trail + [name_of(comp)], numbered_trail + [segment(comp, ref, counts)], loc.Multiplied(tool.GetLocation_s(comp)))
        else:
            shape = tool.GetShape_s(label)
            leaves['+'.join(trail)] = (shape, loc)
            numbered['+'.join(numbered_trail)] = (shape, loc)
            placements.append((shape, loc))

    root_counts = {}
    for i in range(1, roots.Length() + 1):
        root = roots.Value(i)
        walk(root, [], [segment(root, root, root_counts)], TopLoc_Location())
    return {'doc': doc, 'reader': reader, 'leaves': leaves, 'numbered': numbered, 'placements': placements, 'stamp': stamp_of(source)}


def names_of(known):
    """Every named solid of a source (the STEP name of the entity it was made from): name -> [(solid, location)].
    Instance names repeat in a tree, so every placement is walked, not the leaves by path."""
    if 'names' not in known:
        transfer = known['reader'].ChangeReader().WS().TransferReader()
        found = {}
        for shape, loc in known['placements']:
            for solid in solids_in(shape):
                entity = transfer.EntityFromShapeResult(solid, 1)
                if entity is None:
                    entity = transfer.EntityFromShapeResult(solid.Located(TopLoc_Location()), 1)
                name = ''
                if entity is not None:
                    item = entity if isinstance(entity, StepRepr_RepresentationItem) else StepRepr_RepresentationItem.DownCast(entity)
                    if item is not None:
                        name = item.Name().ToCString()
                if name:
                    found.setdefault(name, []).append((solid, loc))
        known['names'] = found
    return known['names']


def rigid_trsf(matrix):
    values = np.asarray(matrix, dtype=float).reshape((4, 4))
    rotation = values[:3, :3]
    if not np.all(np.isfinite(values)) or not np.allclose(values[3], [0, 0, 0, 1], atol=1e-8, rtol=0) or not np.allclose(rotation @ rotation.T, np.eye(3), atol=1e-8, rtol=0) or abs(np.linalg.det(rotation) - 1) > 1e-8:
        raise ValueError('expected a proper rigid transform')
    transform = gp_Trsf()
    transform.SetValues(*values[:3].reshape(12).tolist())
    return transform


def parts_of(known, request):
    """occId -> [(solid, location)], and why each missing part is missing."""
    out, why = {}, {}
    leaves = known['leaves']
    for occ, path in request.get('occ', {}).items():
        # A raw path first, as the identity files name them; then the import's numbered path, root and sibling numbers
        # included, which tells apart siblings whose raw names repeat (a STEP composed from separate part files).
        found = leaves.get(path)
        if found is None:
            found = known.get('numbered', {}).get(path)
        if found is None:
            # A source path spelled with a container the identity file leaves out: match the tail, if only one does.
            tails = [v for p, v in leaves.items() if p.endswith('+' + path) or path.endswith('+' + p)]
            if len(tails) == 1:
                found = tails[0]
            elif len(tails) > 1:
                why[occ] = f'{len(tails)} instances end with {path}'
                continue
        if found is None:
            # A path naming an assembly of the source (a pulley the Builder shows as one part: its core, flanges, hub
            # and set screws) is every leaf below it, in the source's order: the first leaf places the part. A leaf at
            # or below a path the source map binds to another occurrence ("without") is that occurrence's, not this one's.
            others = tuple(o + '+' for o in request.get('without', {}).get(occ, []))
            under = [(p, v) for p, v in leaves.items() if p.startswith(path + '+')]
            below = [v for p, v in under if not (p + '+').startswith(others)]
            if below:
                out[occ] = [(solid, loc) for shape, loc in below for solid in (solids_in(shape) or [shape])]
                continue
            why[occ] = f'every leaf below {path} is bound to another occurrence' if under else f'no instance at {path}'
            continue
        shape, loc = found
        out[occ] = [(solid, loc) for solid in (solids_in(shape) or [shape])]
    if request.get('named'):
        names = names_of(known)
        for occ, wanted in request['named'].items():
            picked, bad = [], None
            for name in wanted:
                hits = names.get(name, [])
                if len(hits) != 1:
                    bad = f'solid {name} is {"missing" if not hits else f"named {len(hits)} times"} in the source'
                    break
                picked.append(hits[0])
            if bad:
                why[occ] = bad
            else:
                out[occ] = picked
    part_frames = request.get('partFrames', {})
    for occ, matrix in request.get('local', {}).items():
        if len(matrix) != 16 or not all(np.isfinite(matrix)):
            why[occ] = 'invalid component-local placement'
            continue
        try:
            transform = gp_Trsf()
            transform.SetValues(*[float(value) for value in matrix[:12]])
            placement = TopLoc_Location(transform)
            part_frame = part_frames.get(occ)
            if part_frame is not None:
                fkey = tuple(float(v) for v in part_frame)
                framed = known.setdefault('framed', {})
                if fkey not in framed:
                    pt = rigid_trsf(part_frame)
                    framed[fkey] = [BRepBuilderAPI_Transform(solid.Moved(loc), pt, True).Shape() for shape, loc in known['placements'] for solid in (solids_in(shape) or [shape])]
                out[occ] = [(solid, placement) for solid in framed[fkey]]
            else:
                out[occ] = [(solid, placement.Multiplied(loc)) for shape, loc in known['placements'] for solid in (solids_in(shape) or [shape])]
        except Exception as error:
            why[occ] = f'invalid component-local placement: {error}'
            continue
    for occ, matrix in request.get('transforms', {}).items():
        if occ not in out:
            continue
        try:
            placement = TopLoc_Location(rigid_trsf(matrix))
            out[occ] = [(solid, placement.Multiplied(loc)) for solid, loc in out[occ]]
        except Exception as error:
            del out[occ]
            why[occ] = f'invalid source registration: {error}'
    return out, why


SOURCES_KEPT = 3   # sources kept read at once, the least recently used let go (a check moves between a few designs)


def stamp_of(source):
    # What the file is on disk: a replacement or an edit with its time put back changes it too (project.ts fileStamp).
    s = os.stat(source)
    return (s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_ino)


def ensure(sources, source):
    known = sources.pop(source, None)
    if known is None or known['stamp'] != stamp_of(source):
        while len(sources) >= SOURCES_KEPT:
            sources.pop(next(iter(sources)))
        known = load(source)
    sources[source] = known
    return known


def catalog(sources, request):
    started = time.time()
    known = ensure(sources, request['source'])
    parts, why = parts_of(known, request)
    solids = {}
    for occ, items in parts.items():
        solids[occ] = [{'hash': identity_of(solid), 'matrix': matrix_of(loc), 'box': world_box(solid, loc)} for solid, loc in items]
    asked = set(request.get('occ', {})) | set(request.get('named', {})) | set(request.get('local', {}))
    return {'ok': True, 'solids': solids, 'missing': sorted(asked - set(solids)), 'why': why, 'ms': round((time.time() - started) * 1000)}


def triangles(solid, loc, deflection):
    """A solid's faces as triangles in world coordinates: positions (x, y, z per vertex) and indices."""
    placed = solid.Moved(loc)
    BRepMesh_IncrementalMesh(placed, deflection, False, 0.35, True)
    positions, indices = [], []
    explorer = TopExp_Explorer(placed, TopAbs_FACE)
    while explorer.More():
        face = TopoDS.Face_s(explorer.Current())
        explorer.Next()
        where = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, where)
        if tri is None:
            continue
        t = where.Transformation()
        base = len(positions) // 3
        for i in range(1, tri.NbNodes() + 1):
            p = tri.Node(i).Transformed(t)
            positions.extend([p.X(), p.Y(), p.Z()])
        flip = face.Orientation() == TopAbs_REVERSED
        for i in range(1, tri.NbTriangles() + 1):
            a, b, c = tri.Triangle(i).Get()
            if flip:
                b, c = c, b
            indices.extend([base + a - 1, base + b - 1, base + c - 1])
    return positions, indices


def mesh(sources, request):
    """Each requested part's solids tessellated, as little-endian float32 positions and uint32 indices, base64."""
    started = time.time()
    known = ensure(sources, request['source'])
    parts, why = parts_of(known, request)
    deflection = float(request.get('deflection', 0.05))
    out = {}
    for occ, items in parts.items():
        positions, indices = [], []
        for solid, loc in items:
            p, i = triangles(solid, loc, deflection)
            base = len(positions) // 3
            positions.extend(p)
            indices.extend(base + k for k in i)
        out[occ] = {
            'positions': base64.b64encode(struct.pack('<%df' % len(positions), *positions)).decode('ascii'),
            'indices': base64.b64encode(struct.pack('<%dI' % len(indices), *indices)).decode('ascii'),
            'vertices': len(positions) // 3, 'triangles': len(indices) // 3,
        }
    asked = set(request.get('occ', {})) | set(request.get('named', {})) | set(request.get('local', {}))
    return {'ok': True, 'meshes': out, 'missing': sorted(asked - set(out)), 'why': why, 'ms': round((time.time() - started) * 1000)}


# ------------------------------------------------------------------ distances between tessellations

MESH_DEFLECTION = 0.003  # mm: requested; a face's own achieved deflection is used when larger
FINE_DEFLECTION = 0.0005  # mm: a part's second tessellation, made only for pairs the first leaves undecided
SCENES_KEPT = 3          # designs whose tessellations are kept at once
SOLIDS = {}              # (design, occId) -> the part's solids where the source places them, for FINE
FINE = {}                # (design, occId) -> its fine tessellation, made on demand


def exact_face(face):
    """A plane bounded by straight edges: its triangles are the face itself, no deflection."""
    if BRepAdaptor_Surface(face, False).GetType() != GeomAbs_SurfaceType.GeomAbs_Plane:
        return False
    explorer = TopExp_Explorer(face, TopAbs_EDGE)
    while explorer.More():
        edge = TopoDS.Edge_s(explorer.Current())
        explorer.Next()
        if BRep_Tool.Degenerated_s(edge):
            continue
        if BRepAdaptor_Curve(edge).GetType() != GeomAbs_CurveType.GeomAbs_Line:
            return False
    return True


# Settings a face the mesher left bare is meshed again with, alone, until it is covered: coarser absolute
# deflections, then deflections relative to the face's size (a planar face bounded by arcs the absolute
# settings fail on is covered by these). Each face's triangles carry the deflection the mesher achieved.
BARE_FACE_SETTINGS = ((5, False, 0.5), (20, False, 0.8), (0.1, True, 0.5), (0.3, True, 0.8))


def mesh_of(solid, loc, deflection):
    """A solid's tessellation where the source places it, each triangle outward with its face's deflection.
    A face the mesher leaves bare is meshed again alone, coarser (the other faces keep theirs); a solid
    with a face still bare has no tessellation (its pairs are then measured exactly)."""
    placed = solid.Moved(loc)
    BRepMesh_IncrementalMesh(placed, deflection, False, 0.35, True)
    explorer = TopExp_Explorer(placed, TopAbs_FACE)
    while explorer.More():
        face = TopoDS.Face_s(explorer.Current())
        explorer.Next()
        for factor, relative, angular in BARE_FACE_SETTINGS:
            if BRep_Tool.Triangulation_s(face, TopLoc_Location()) is not None:
                break
            BRepMesh_IncrementalMesh(face, factor if relative else deflection * factor, relative, angular, False)
    verts, tris, defl, faces, triangle_faces = [], [], [], [], []
    explorer = TopExp_Explorer(placed, TopAbs_FACE)
    while explorer.More():
        face = TopoDS.Face_s(explorer.Current())
        explorer.Next()
        face_index = len(faces)
        faces.append(face)
        where = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, where)
        if tri is None:
            raise RuntimeError('a face of the solid has no tessellation')
        t = where.Transformation()
        base = len(verts)
        for i in range(1, tri.NbNodes() + 1):
            p = tri.Node(i).Transformed(t)
            verts.append((p.X(), p.Y(), p.Z()))
        flip = face.Orientation() == TopAbs_REVERSED
        e = 0.0 if exact_face(face) else max(tri.Deflection(), deflection) * 1.25 + 1e-4
        for i in range(1, tri.NbTriangles() + 1):
            a, b, c = tri.Triangle(i).Get()
            if flip:
                b, c = c, b
            tris.append((base + a - 1, base + b - 1, base + c - 1))
            defl.append(e)
            triangle_faces.append(face_index)
    mesh = Mesh(np.array(verts, dtype=np.float64).reshape(-1, 3), np.array(tris, dtype=np.int64).reshape(-1, 3), np.array(defl))
    mesh.cad_faces = faces
    mesh.triangle_faces = np.array(triangle_faces, dtype=np.int64)
    return mesh


def scene(sources, scenes, request):
    """Tessellate parts of a design for the distance bounds, kept for the design until another is asked."""
    started = time.time()
    key = request['key']
    # A few designs are kept (a family's reference and its extremes), the least recently used let go.
    if key not in scenes:
        while len(scenes) >= SCENES_KEPT:
            gone = next(iter(scenes))
            scenes.pop(gone)
            for kept in (SOLIDS, FINE):
                for k in [k for k in kept if k[0] == gone]:
                    kept.pop(k)
        scenes[key] = {}
    scenes[key] = scenes.pop(key)
    asked = set(request.get('occ', {})) | set(request.get('named', {})) | set(request.get('local', {}))
    if asked and asked <= set(scenes[key]):
        # Every part asked is tessellated for this design already: nothing to read (reading the source again only to
        # find them would put another kept source out).
        return {'ok': True, 'meshed': sorted(asked), 'bare': {}, 'missing': [], 'why': {}, 'triangles': 0, 'ms': round((time.time() - started) * 1000)}
    known = ensure(sources, request['source'])
    parts, why = parts_of(known, request)
    deflection = float(request.get('deflection', MESH_DEFLECTION))
    meshes = scenes[key]
    made = 0
    bare = {}
    for occ, items in parts.items():
        if occ in meshes:
            continue
        SOLIDS[(key, occ)] = items
        try:
            meshes[occ] = [mesh_of(solid, loc, deflection) for solid, loc in items]
            made += sum(len(m.tris) for m in meshes[occ])
        except Exception as error:   # no bounds for this part: its pairs are measured exactly
            meshes[occ] = None
            bare[occ] = str(error)
    return {'ok': True, 'meshed': sorted(set(parts)), 'bare': bare, 'missing': sorted(asked - set(meshes)), 'why': why, 'triangles': made, 'ms': round((time.time() - started) * 1000)}


MAX_OPTIONAL_FINE_TRIANGLES = 4096


def fine_of(key, occ, coarse, deadline=None):
    """A part's fine tessellation (FINE_DEFLECTION), made once when first asked, or its first one when the
    finer cannot be made. It is made on a copy of the solid: a tessellation is kept on the shape, shared by
    every placement of it, and the mesher keeps a finer one it finds, so meshing the source's own shape
    finely would make every later tessellation of that part (and of its other placements) fine too."""
    check_bounds_deadline(deadline)
    if (key, occ) not in FINE:
        if deadline is not None and sum(len(m.tris) for m in coarse) > MAX_OPTIONAL_FINE_TRIANGLES:
            raise BoundsBudgetExpired()
        items = SOLIDS.get((key, occ))
        try:
            FINE[(key, occ)] = [mesh_of(BRepBuilderAPI_Copy(solid).Shape(), loc, FINE_DEFLECTION) for solid, loc in items] if items else coarse
        except Exception:   # the first tessellation stands
            FINE[(key, occ)] = coarse
    return FINE[(key, occ)]


def bounded_overlap(A, B, r, t, deadline):
    """An optional containment witness cannot monopolize a request with a large point search."""
    check_bounds_deadline(deadline)
    if deadline is not None and len(A.tris) * len(B.vertices) + len(B.tris) * len(A.vertices) > 1_000_000:
        raise BoundsBudgetExpired()
    return mesh_overlap(A, B, r, t, deadline=deadline)


def pose_of(poses, occ):
    m = poses.get(occ)
    if m is None:
        return np.eye(3), np.zeros(3)
    a = np.array(m, dtype=np.float64).reshape(3, 4)
    return a[:, :3], a[:, 3]


def contact_witness(ma, mb, r, t, within, deadline):
    """An exact distance between two trimmed B-rep faces is an upper bound for
    the distance of their complete parts. Try a small set of nearby faces, not
    every body/face combination or a finer mesh of the whole part. Failure to
    find a witness proves nothing: the usual bounds/exact fallback still owns it.
    Triangle centres only select candidates; they never certify contact."""
    transform = gp_Trsf()
    transform.SetValues(*np.column_stack((r, t)).reshape(12).tolist())
    where = TopLoc_Location(transform)
    candidates, considered = [], 0
    for A in ma:
        for B in mb:
            check_bounds_deadline(deadline)
            considered += 1
            if considered > 64:
                break
            if not getattr(A, 'cad_faces', None) or not getattr(B, 'cad_faces', None):
                continue
            if len(A.triangle_faces) != len(A.tris) or len(B.triangle_faces) != len(B.tris):
                continue
            if not len(B.centroids) or not len(A.centroids):
                continue
            # A small nearest-centre search avoids starting optional work over
            # every triangle pair. Its incompleteness can only miss a witness.
            sampled = np.linspace(0, len(A.centroids) - 1, min(256, len(A.centroids)), dtype=np.int64)
            distance, indices = B.centre_tree.query((A.centroids[sampled] - t) @ r, k=min(4, len(B.tris)))
            distance, indices = np.asarray(distance).reshape(-1), np.asarray(indices).reshape(-1)
            count = min(32, len(distance))
            near = np.argpartition(distance, count - 1)[:count]
            width = min(4, len(B.tris))
            for at in near[np.argsort(distance[near], kind='stable')]:
                candidates.append((float(distance[at]), A, B, int(A.triangle_faces[sampled[at // width]]), int(B.triangle_faces[indices[at]])))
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
            exact = BRepExtrema_DistShapeShape(A.cad_faces[fa], B.cad_faces[fb].Moved(where))
            check_bounds_deadline(deadline)
            if exact.IsDone() and exact.NbSolution() > 0:
                distance = float(exact.Value())
                if np.isfinite(distance) and 0 <= distance <= within:
                    return distance
        except BoundsBudgetExpired:
            raise
        except Exception:
            pass
    return None


def distance_bounds(scenes, request):
    started = time.time()
    if request['key'] not in scenes:
        return {'ok': False, 'error': 'the distance scene of this design is not loaded', 'reload': True}
    meshes = scenes[request['key']]
    poses = request.get('poses', {})
    cap = float(request.get('cap', 1.0e9))
    certify = bool(request.get('certify', True))
    within = request.get('within')
    within = None if within is None else float(within)
    # A caller that decides contact by the lower bound alone (in contact when it is within, or the solids overlap;
    # apart by the lower bound otherwise): a pair whose lower bound is within, by the tessellations that decide it,
    # answers that at once. A pair that is not answers in full, as without it.
    decide = bool(request.get('decide')) and within is not None
    deadline = started + max(0.0, float(request.get('maxMs', 15000))) / 1000
    lows, highs, dists, over, unresolved = [], [], [], [], []
    for a, b in request['pairs']:
        unresolved.append(False)
        try:
            check_bounds_deadline(deadline)
            if a not in meshes or b not in meshes:
                return {'ok': False, 'error': f'no tessellation of {a if a not in meshes else b} in the scene', 'reload': True}
            ma, mb = meshes[a], meshes[b]
            if ma is None or mb is None:   # a part the mesher could not cover: no bounds, measured exactly
                unresolved[-1] = True
                lows.append(-1.0e9); highs.append(1.0e9); dists.append(1.0e9); over.append(False)
                continue
            ra, ta = pose_of(poses, a)
            rb, tb = pose_of(poses, b)
            # B in A's seat frame: x -> Ra^T (Rb x + tb - ta)
            r = ra.T @ rb
            t = ra.T @ (tb - ta)
            lo, hi, dm, ov = np.inf, np.inf, np.inf, False
            below = within if decide else None
            for A in ma:
                for B in mb:
                    low, high, d = mesh_bounds(A, B, r, t, cap, within=within, below=below, deadline=deadline)
                    check_bounds_deadline(deadline)
                    lo, hi, dm = min(lo, low), min(hi, high), min(dm, d)
                    if within is not None and hi <= within:
                        break
                    if decide and lo <= within:
                        break
                if within is not None and hi <= within:
                    lo = min(lo, 0.0)   # the solids not looked at: 0 is still a lower bound
                    break
                if decide and lo <= within:
                    break
            large_refinement = any((request['key'], occ) not in FINE and sum(len(m.tris) for m in meshes[occ]) > MAX_OPTIONAL_FINE_TRIANGLES for occ in (a, b))
            if within is not None and lo <= within < hi and large_refinement:
                witness = contact_witness(ma, mb, r, t, within, deadline)
                if witness is not None:
                    lows.append(0.0); highs.append(witness); dists.append(float(dm) if np.isfinite(dm) else 1.0e9); over.append(False)
                    continue
            if decide and lo <= within and not hi <= within:
                # The first tessellations put it within or leave it undecided: the fine ones decide, and the first fine
                # pair within answers it. Within by the first upper bound, the fine lower bound is within too.
                fa, fb = fine_of(request['key'], a, ma, deadline=deadline), fine_of(request['key'], b, mb, deadline=deadline)
                lo = hi = np.inf
                for A in fa:
                    for B in fb:
                        # Only whether the fine lower bound is within is read here: it may answer at the first piece that is.
                        low, high, d = mesh_bounds(A, B, r, t, cap, within=within, below=within, below_early=True, deadline=deadline)
                        check_bounds_deadline(deadline)
                        lo, hi, dm = min(lo, low), min(hi, high), min(dm, d)
                        if lo <= within:
                            break
                    if lo <= within:
                        break
                ma, mb = fa, fb
                if lo <= within:
                    check_bounds_deadline(deadline)
                    lows.append(float(lo)); highs.append(float(hi) if np.isfinite(hi) else 1.0e9); dists.append(float(dm) if np.isfinite(dm) else 1.0e9); over.append(False)
                    continue
            elif within is not None and lo <= within < hi:
                # Undecided by the first tessellations: again on the fine ones (their band is a sixth as wide).
                fa, fb = fine_of(request['key'], a, ma, deadline=deadline), fine_of(request['key'], b, mb, deadline=deadline)
                lo = hi = np.inf
                for A in fa:
                    for B in fb:
                        low, high, d = mesh_bounds(A, B, r, t, cap, within=within, deadline=deadline)
                        check_bounds_deadline(deadline)
                        lo, hi, dm = min(lo, low), min(hi, high), min(dm, d)
                ma, mb = fa, fb
            # Within the threshold by the upper bound already: no overlap needed to say so.
            if certify and lo <= 0.05 and not (within is not None and hi <= within):
                ov = any(bounded_overlap(A, B, r, t, deadline) for A in ma for B in mb)
            check_bounds_deadline(deadline)
            lows.append(float(lo))
            highs.append(float(hi) if np.isfinite(hi) else 1.0e9)
            dists.append(float(dm) if np.isfinite(dm) else 1.0e9)
            over.append(bool(ov))
        except BoundsBudgetExpired:
            unresolved[-1] = True
            lows.append(0.0); highs.append(1.0e9); dists.append(1.0e9); over.append(False)
    return {'ok': True, 'lb': lows, 'ub': highs, 'd': dists, 'overlap': over, 'unresolved': unresolved, 'ms': round((time.time() - started) * 1000)}


def distance_depth(scenes, request):
    """Per pair at the poses, how deep its solids overlap at least (the deepest vertex of either inside the
    other), -1 for a part the mesher could not cover."""
    started = time.time()
    if request['key'] not in scenes:
        return {'ok': False, 'error': 'the distance scene of this design is not loaded', 'reload': True}
    meshes = scenes[request['key']]
    poses = request.get('poses', {})
    out = []
    for a, b in request['pairs']:
        if a not in meshes or b not in meshes:
            return {'ok': False, 'error': f'no tessellation of {a if a not in meshes else b} in the scene', 'reload': True}
        ma, mb = meshes[a], meshes[b]
        if ma is None or mb is None:
            out.append(-1.0)
            continue
        ra, ta = pose_of(poses, a)
        rb, tb = pose_of(poses, b)
        r = ra.T @ rb
        t = ra.T @ (tb - ta)
        out.append(float(max(mesh_deepest(A, B, r, t) for A in ma for B in mb)))
    return {'ok': True, 'depth': out, 'ms': round((time.time() - started) * 1000)}


def posed(solid, loc, poses, occ):
    """A solid where the source places it, then moved by its pose (3 x 4 row-major, source frame)."""
    placed = solid.Moved(loc)
    m = poses.get(occ)
    if m is None:
        return placed
    t = gp_Trsf()
    t.SetValues(*[float(x) for x in m[:12]])
    return placed.Moved(TopLoc_Location(t))


def distance_common(scenes, request):
    """Per pair at the poses, the exact volume its solids have in common (OCCT's boolean common of the
    B-reps), -1 for a part whose solids are not kept or a boolean that fails. Two solids that touch, or
    slide along each other on a shared boundary, have none: that is how a graze is told from material
    entry, exactly."""
    started = time.time()
    key = request['key']
    if key not in scenes:
        return {'ok': False, 'error': 'the distance scene of this design is not loaded', 'reload': True}
    poses = request.get('poses', {})
    out, small, areas = [], [], []
    for a, b in request['pairs']:
        ia, ib = SOLIDS.get((key, a)), SOLIDS.get((key, b))
        if not ia or not ib:
            out.append(-1.0)
            small.append(-1.0)
            areas.append(-1.0)
            continue
        small.append(min(solid_volume(key, a, ia), solid_volume(key, b, ib)))
        total, area = 0.0, 0.0
        for sa, la in ia:
            for sb, lb in ib:
                xa, xb = posed(sa, la, poses, a), posed(sb, lb, poses, b)
                ba, bb = Bnd_Box(), Bnd_Box()
                BRepBndLib.Add_s(xa, ba)
                BRepBndLib.Add_s(xb, bb)
                if ba.IsOut(bb):
                    continue
                op = BRepAlgoAPI_Common(xa, xb)
                if not op.IsDone():
                    total = -1.0
                    break
                props = GProp_GProps()
                BRepGProp.VolumeProperties_s(op.Shape(), props)
                total += max(0.0, float(props.Mass()))
                faces = GProp_GProps()
                BRepGProp.SurfaceProperties_s(op.Shape(), faces)
                area += max(0.0, float(faces.Mass()))
            if total < 0:
                break
        out.append(total)
        areas.append(area if total >= 0 else -1.0)
    return {'ok': True, 'volume': out, 'small': small, 'area': areas, 'ms': round((time.time() - started) * 1000)}


def _contained(sa, la, sb, lb, A, B, r, t, where):
    alo, ahi = A.box
    blo, bhi = B.box
    corners = np.array([[blo[0] if (k & 1) == 0 else bhi[0], blo[1] if (k & 2) == 0 else bhi[1], blo[2] if (k & 4) == 0 else bhi[2]] for k in range(8)], dtype=np.float64) @ r.T + t
    if np.any(alo > corners.max(axis=0) + 1e-6) or np.any(corners.min(axis=0) > ahi + 1e-6):
        return False
    if len(A.vertices):
        p = A.vertices[0]
        clf = BRepClass3d_SolidClassifier(sb.Moved(lb).Moved(where), gp_Pnt(float(p[0]), float(p[1]), float(p[2])), 1e-6)
        if clf.State() in (TopAbs_IN, TopAbs_ON):
            return True
    if len(B.vertices):
        p = r @ B.vertices[0] + t
        clf = BRepClass3d_SolidClassifier(sa.Moved(la), gp_Pnt(float(p[0]), float(p[1]), float(p[2])), 1e-6)
        if clf.State() in (TopAbs_IN, TopAbs_ON):
            return True
    return False


def _exact_solid_pair(sa, la, sb, lb, A, B, r, t, where, best):
    if A is not None and B is not None and len(A.tris) and len(B.tris) and getattr(A, 'cad_faces', None) and getattr(B, 'cad_faces', None):
        if _contained(sa, la, sb, lb, A, B, r, t, where):
            return 0.0
        tb = B.tris @ r.T + t
        blo, bhi = tb.min(axis=1), tb.max(axis=1)
        margin = A.dmax + B.dmax + 1e-6
        ub = best
        state = {'limit': ub + margin if np.isfinite(ub) else np.inf}
        pair_lb = {}
        for i, j, _ in _near_batches(A, B, blo, bhi, lambda: state['limit']):
            d = triangle_triangle_d(A.tris[i], tb[j])
            ed = A.defl[i] + B.defl[j]
            lb = np.maximum(0.0, d - ed)
            hit_ub = float(np.min(d + ed))
            if hit_ub < ub:
                ub = hit_ub
                state['limit'] = ub + margin
            keep = lb <= ub + 1e-9
            if not np.any(keep):
                continue
            for fa, fb, v in zip(A.triangle_faces[i[keep]].tolist(), B.triangle_faces[j[keep]].tolist(), lb[keep].tolist()):
                k = (fa, fb)
                if k not in pair_lb or v < pair_lb[k]:
                    pair_lb[k] = v
        for (fa, fb), lb_val in sorted(pair_lb.items(), key=lambda kv: kv[1]):
            if lb_val >= best:
                break
            ext = BRepExtrema_DistShapeShape(A.cad_faces[fa], B.cad_faces[fb].Moved(where))
            if ext.IsDone() and ext.NbSolution() > 0:
                d = float(ext.Value())
                if np.isfinite(d) and d < best:
                    best = d
                    if best <= 0.0:
                        return 0.0
        return best
    xa, xb = sa.Moved(la), sb.Moved(lb).Moved(where)
    boxa, boxb = Bnd_Box(), Bnd_Box()
    BRepBndLib.Add_s(xa, boxa)
    BRepBndLib.Add_s(xb, boxb)
    if np.isfinite(best) and boxa.Distance(boxb) >= best:
        return best
    ext = BRepExtrema_DistShapeShape(xa, xb)
    if ext.IsDone() and (ext.NbSolution() > 0 or ext.InnerSolution()):
        d = float(ext.Value())
        if np.isfinite(d) and d < best:
            best = d
    return best


def distance_exact(scenes, request):
    started = time.time()
    key = request['key']
    if key not in scenes:
        return {'ok': False, 'error': 'the distance scene of this design is not loaded', 'reload': True}
    meshes = scenes[key]
    poses = request.get('poses', {})
    out = []
    for a, b in request['pairs']:
        ia, ib = SOLIDS.get((key, a)), SOLIDS.get((key, b))
        if not ia or not ib:
            return {'ok': False, 'error': f'no solids of {a if not ia else b}', 'reload': True}
        ma, mb = meshes.get(a), meshes.get(b)
        ra, ta = pose_of(poses, a)
        rb, tb = pose_of(poses, b)
        r = ra.T @ rb
        t = ra.T @ (tb - ta)
        trsf = gp_Trsf()
        trsf.SetValues(*np.column_stack((r, t)).reshape(12).tolist())
        where = TopLoc_Location(trsf)
        best = np.inf
        for ka, (sa, la) in enumerate(ia):
            A = ma[ka] if ma is not None and ka < len(ma) else None
            for kb, (sb, lb) in enumerate(ib):
                B = mb[kb] if mb is not None and kb < len(mb) else None
                best = _exact_solid_pair(sa, la, sb, lb, A, B, r, t, where, best)
                if best <= 0.0:
                    break
            if best <= 0.0:
                break
        out.append(float(best) if np.isfinite(best) else None)
    return {'ok': True, 'distances': out, 'ms': round((time.time() - started) * 1000)}


def placement_bounds(scenes, request):
    """Tight B-rep bounds in the requested world frame, including a held working rotation."""
    key = request['key']
    if key not in scenes:
        return {'ok': False, 'error': 'the distance scene is not loaded', 'reload': True}
    poses, out = request.get('poses', {}), {}
    for occ in request['parts']:
        items = SOLIDS.get((key, occ))
        if not items:
            return {'ok': False, 'error': f'no solids of {occ}', 'reload': True}
        bounds = Bnd_Box()
        for solid, loc in items:
            shape = posed(solid, loc, poses, occ)
            frame = request.get('frame')
            if frame:
                trsf = gp_Trsf()
                trsf.SetValues(*[float(x) for x in frame[:12]])
                shape = shape.Moved(TopLoc_Location(trsf))
            BRepBndLib.AddOptimal_s(shape, bounds, False, False)
        out[occ] = list(bounds.Get())
    return {'ok': True, 'boxes': out}


VOLUMES = {}


def solid_volume(key, occ, items):
    """A part's volume, mm3, from its exact solids (kept per design)."""
    if (key, occ) not in VOLUMES:
        total = 0.0
        for solid, loc in items:
            props = GProp_GProps()
            BRepGProp.VolumeProperties_s(solid.Moved(loc), props)
            total += abs(float(props.Mass()))
        VOLUMES[(key, occ)] = total
    return VOLUMES[(key, occ)]


LOOK_MM = 0.1       # how far on a stalled advancement looks for certain contact (the finding is placed there)
MIN_STEP_MM = 1e-3  # a step shorter than this is a stall
CREEP_MM = 0.05     # steps shorter than this try to pass the rest of the part on its swept bound
INITIAL_ARC_MM = 25.0  # a turn's first parts, in travel of the mover's farthest point
ADVANCE_SWEEP_BUDGET = 4096  # Optional bounds work, unresolved pairs still reach exact distance probes.


class Advance:
    """One pair's advancement along a straight leg or a turn in one request: proven apart up to u, the parts of the
    rest of the leg not yet asked (the next on top of the stack, so together they cover u to the end in order) and
    the open part being stepped through. A pause hands these back as its continuation, and the caller's next request
    of the same advancement passes it in again: nothing is kept here between requests."""

    def __init__(self, key, meshes, a, b, s0, request, going_on):
        start, end, turn = request.get('from', {}), request.get('to', {}), request.get('turn')
        cap, touch = float(request.get('cap', 5.0)), float(request['touch'])
        min_length, max_depth = float(request.get('minLength', 1.0)), int(request.get('depth', 12))
        self.key, self.a, self.b = key, a, b
        self.ma, self.mb, self.fine = list(meshes[a]), list(meshes[b]), False
        self.cap, self.touch, self.min_length = cap, touch, min_length
        ra, ta0 = pose_of(start, a)
        rb, tb = pose_of(start, b)
        r = ra.T @ rb
        t = ra.T @ (tb - ta0)
        if turn is None:
            # A straight leg: b moves against a (in a's frame) by the opposite of a's travel.
            _, ta1 = pose_of(end, a)
            w = -(ra.T @ (ta1 - ta0))
            self.span = float(np.linalg.norm(w))
            self.sweep = lambda g0, g1, A, B, decide: swept_bounds(A, B, r, t + w * g0, w * (g1 - g0), cap, decide=decide, budget=ADVANCE_SWEEP_BUDGET, deadline=self.deadline)
            self.placed = lambda g: (r, t + w * g)
            self.rate = lambda d: self.span
            arcs = 1
        else:
            # A turn of a about an axis through a point (the source frame): in a's frame b turns the other way.
            k = ra.T @ np.asarray(turn['axis'], dtype=np.float64)
            k = k / np.linalg.norm(k)
            c = ra.T @ (np.asarray(turn['center'], dtype=np.float64) - ta0)
            angle = float(turn['angle'])

            def radius_of(points):
                return float(np.linalg.norm(np.cross(points - c, k), axis=1).max())
            # The farthest a point of each solid is from the axis (a vertex's, and its deflection more).
            reach_a = max(radius_of(np.vstack([A.vertices for A in self.ma])) + max(A.dmax for A in self.ma), 1e-9)
            reach_b = radius_of(np.vstack([B.vertices for B in self.mb]) @ r.T + t) + max(B.dmax for B in self.mb)
            self.span = abs(angle) * reach_a
            self.sweep = lambda g0, g1, A, B, decide: turned_bounds(A, B, r, t, k, c, -angle * g0, -angle * g1, cap, decide=decide, budget=ADVANCE_SWEEP_BUDGET, deadline=self.deadline)

            def placed(g):
                q = _turn_matrix(k, -angle * g)
                return q @ r, q @ (t - c) + c
            self.placed = placed
            # A point of a reaches b only within b's reach of the axis plus their gap.
            self.rate = lambda d: abs(angle) * max(1e-9, min(reach_a, reach_b + d))
            # A turn starts in arcs of at most INITIAL_ARC_MM at the mover's farthest point (the hull of a wide turn
            # is mostly empty space, asked whole it costs more than its arcs), a leg whole.
            arcs = max(1, int(np.ceil((1.0 - s0) * self.span / INITIAL_ARC_MM)))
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
        # No overlap test: the advancement comes from a pose proven apart and never steps past half of touch, so a
        # pair cannot be inside another here without coming within touch first.
        self.calls['bounds'] += 1
        rg, tg = self.placed(g)
        lo = hi = np.inf
        for A in self.ma:
            for B in self.mb:
                low, high, _ = mesh_bounds(A, B, rg, tg, self.cap, within=self.touch, deadline=self.deadline)
                check_bounds_deadline(self.deadline)
                lo, hi = min(lo, low), min(hi, high)
                if hi <= self.touch:
                    return min(lo, 0.0), hi
        return lo, hi

    def piece(self):
        """One piece of the advancement, the swept bound of the next part of the leg or a step through the open
        part: the event once there is one. A piece cut short leaves the advancement as it was."""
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
                self.u = f1     # the parts cover the rest in order: everything up to f1 is proven apart
            elif depth == 0 or (f1 - f0) * self.span <= self.min_length:
                self.part, self.last = (f0, f1), -np.inf
            else:
                mid = (f0 + f1) / 2
                self.stack += [(mid, f1, depth - 1), (f0, mid, depth - 1)]
            return None
        lo, hi = self.at(u)
        if hi > touch and lo <= touch / 2 + MIN_STEP_MM and not self.fine:
            # Stalled on the first tessellations: this pair goes on with the fine ones.
            fa, fb = fine_of(self.key, self.a, self.ma, deadline=self.deadline), fine_of(self.key, self.b, self.mb, deadline=self.deadline)
            self.ma, self.mb, self.fine = list(fa), list(fb), True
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
            # Creeping along at a gap that does not close (a pair sliding past at about touch): the longest stretch
            # of the rest of this part, of a few tried, whose swept bound stays more than half of touch away is
            # passed in one, as the steps would pass it.
            stop = self.part[1]
            for _ in range(4):
                if (stop - u) * self.span <= CREEP_MM:
                    break
                if self.leg_bound(u, stop, touch / 2) > touch / 2:
                    step = max(step, stop - u)
                    break
                stop = u + (stop - u) / 4
        self.last, self.u = lo, u + step
        if self.u > self.part[1]:
            self.part = None
        return None


def distance_advance(scenes, request):
    """Per pair, from a fraction of a straight leg or a turn onward: where it first comes within touch by
    the bounds, where the bounds first leave it undecided, or that it stays apart to the end.

    The leg is halved, seat side first, while its swept bound does not clear touch, down to minLength of
    travel: the first part that does not clear is swept by conservative advancement on the bounds at
    poses, and past it the search goes on. Each step is the lower bound less half of touch, as the exact
    advancement steps, so the pair never comes within half of touch unseen. Where the steps creep (a pair
    sliding past at about touch), a stretch whose swept bound stays more than half of touch away is passed
    in one, with the same guarantee. Where the steps stall near
    contact, a pose a little further on (LOOK_MM of travel) certainly within touch or certainly overlapping
    settles it as contact without an exact distance, and otherwise the pose is undecided (measured exactly
    by the caller).

    The pairs take turns, a piece of work each, those that finished none in their last request first, so every
    pair goes on. When maxMs runs out the pairs still going are paused where they are proven apart, each with its
    continuation, which the caller's next request of the same advancement passes in again ("continues", per pair)
    to go on from what this one proved. Undecided is only what the bounds cannot decide: a pose near contact,
    bounds too large to finish, or one piece that does not finish within a whole request."""
    started = time.time()
    if request['key'] not in scenes:
        return {'ok': False, 'error': 'the distance scene of this design is not loaded', 'reload': True}
    meshes = scenes[request['key']]
    deadline = started + max(0.0, float(request.get('maxMs', 15000))) / 1000
    starts = request.get('starts') or [0.0] * len(request['pairs'])
    continues = request.get('continues') or [None] * len(starts)
    events, calls, going = [None] * len(starts), {'swept': 0, 'bounds': 0}, []
    for index, ((a, b), s0, going_on) in enumerate(zip(request['pairs'], starts, continues)):
        if a not in meshes or b not in meshes:
            return {'ok': False, 'error': f'no tessellation of {a if a not in meshes else b} in the scene', 'reload': True}
        if meshes[a] is None or meshes[b] is None:
            events[index] = {'bare': True, 'at': float(s0)}
            continue
        kept = Advance(request['key'], meshes, a, b, float(s0), request, going_on)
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
                event = kept.piece()
                kept.worked = True
            except BoundsBudgetExpired:
                # Bounds too large to finish, or the first piece of this request still unfinished when it ran out:
                # undecided. A piece cut short after others is a pause, and goes on in the next request.
                event = {'undecided': True, 'at': min(kept.u, 1.0)} if first or time.time() < deadline else None
            first = False
            if event is not None:
                events[index] = event
                going.remove(item)
    for index, kept in going:
        events[index] = {'paused': True, 'at': min(kept.u, 1.0), 'continue': {'stack': kept.stack, 'part': kept.part, 'last': None if np.isinf(kept.last) else kept.last, 'waited': not kept.worked}}
    return {'ok': True, 'events': events, 'calls': calls, 'ms': round((time.time() - started) * 1000)}


def export_copy(solid):
    """An independent copy of a placed solid to write to the flat STEP. A complete sphere made of one closed face is
    written bounded only by a vertex loop, which a reader may skip and then refuse the face: such a sphere is split
    once on its closed face, the same exact sphere with an explicit boundary. Every other solid, and a sphere whose split
    is not the same one valid solid, is copied as it is."""
    shape = BRepBuilderAPI_Copy(solid).Shape()
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    if not faces.More():
        return shape
    face = TopoDS.Face_s(faces.Current())
    faces.Next()
    if faces.More():
        return shape
    surface = BRepAdaptor_Surface(face)
    if surface.GetType() != GeomAbs_Sphere:
        return shape
    radius = surface.Sphere().Radius()
    volume, area = GProp_GProps(), GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, volume)
    BRepGProp.SurfaceProperties_s(shape, area)
    whole = abs(volume.Mass() - 4 * np.pi * radius ** 3 / 3) <= 1e-9 * 4 * np.pi * radius ** 3 / 3 \
        and abs(area.Mass() - 4 * np.pi * radius ** 2) <= 1e-9 * 4 * np.pi * radius ** 2
    if not BRepCheck_Analyzer(shape).IsValid() or not whole:
        return shape
    divider = ShapeUpgrade_ShapeDivideClosed(shape)
    divider.SetNbSplitPoints(1)
    if not divider.Perform():
        return shape
    split = divider.Result()
    if not BRepCheck_Analyzer(split).IsValid():
        # A sphere read back from a file may leave its new seam edges out of tolerance: repaired, it is the same sphere.
        fix = ShapeFix_Shape(split)
        fix.Perform()
        split = fix.Shape()
    same = GProp_GProps()
    BRepGProp.VolumeProperties_s(split, same)
    if not BRepCheck_Analyzer(split).IsValid() or len(solids_in(split)) != 1 or abs(same.Mass() - volume.Mass()) > 1e-9 * volume.Mass():
        return shape
    return split


def flatten(sources, request):
    started = time.time()
    known = ensure(sources, request['source'])
    parts, why = parts_of(known, request)
    out_doc = TDocStd_Document(TCollection_ExtendedString('MDTV-XCAF'))
    out_tool = XCAFDoc_DocumentTool.ShapeTool_s(out_doc.Main())
    placed = {}
    for occ, items in parts.items():
        # Each solid its own top-level product named <occId>~<k>: no wrapper product a reader may
        # collapse, and every body names the part it belongs to.
        for k, (solid, loc) in enumerate(items):
            label = out_tool.AddShape(export_copy(solid.Moved(loc)), False)
            TDataStd_Name.Set_s(label, TCollection_ExtendedString(f'{occ}~{k}'))
        placed[occ] = matrix_of(items[0][1]) if occ in request.get('occ', {}) or occ in request.get('local', {}) else IDENTITY
    # A reader may fold a file's only root product into the file and lose its name: a tiny anchor
    # solid far from everything keeps every part a named root.
    anchor = out_tool.AddShape(BRepPrimAPI_MakeBox(gp_Pnt(-1.0e6, -1.0e6, -1.0e6), 0.01, 0.01, 0.01).Shape(), False)
    TDataStd_Name.Set_s(anchor, TCollection_ExtendedString('joins-anchor'))
    Interface_Static.SetCVal_s('write.step.schema', 'AP214IS')
    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True)
    writer.SetColorMode(True)
    writer.Transfer(out_doc, STEPControl_AsIs)
    if writer.Write(request['out']) != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise RuntimeError(f"STEP write failed: {request['out']}")
    asked = set(request.get('occ', {})) | set(request.get('named', {})) | set(request.get('local', {}))
    return {'ok': True, 'placed': placed, 'missing': sorted(asked - set(placed)), 'why': why, 'ms': round((time.time() - started) * 1000)}


def extract_subtree(sources, request):
    """Export one source subtree, retaining its leaf names, solids and exact source placements."""
    known = ensure(sources, request['source'])
    prefix = request['extract']
    excluded = request.get('exclude', [])
    if not isinstance(excluded, list) or not all(isinstance(value, str) and value for value in excluded):
        raise ValueError('subtree exclusions must be nonempty source path fragments')
    selected = [(name, shape, loc) for name, (shape, loc) in known['leaves'].items() if (name == prefix or name.startswith(prefix + '+')) and not any(value in name for value in excluded)]
    if not selected:
        raise ValueError('no source leaves at ' + prefix)
    doc = TDocStd_Document(TCollection_ExtendedString('MDTV-XCAF'))
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    root = tool.NewShape()
    colors = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    source_colors = XCAFDoc_DocumentTool.ColorTool_s(known['doc'].Main()) if known.get('doc') else None
    TDataStd_Name.Set_s(root, TCollection_ExtendedString(prefix.split('+')[-1]))
    for name, shape, loc in selected:
        label = tool.AddShape(shape, False)
        if source_colors is not None:
            for kind in [XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_ColorCurv]:
                color = Quantity_ColorRGBA()
                if source_colors.GetColor(shape, kind, color):
                    colors.SetColor(label, color, kind)
                faces = TopExp_Explorer(shape, TopAbs_FACE)
                while faces.More():
                    face = faces.Current()
                    if source_colors.GetColor(face, kind, color):
                        colors.SetColor(tool.AddSubShape(label, face), color, kind)
                    faces.Next()
        TDataStd_Name.Set_s(label, TCollection_ExtendedString(name.split('+')[-1]))
        component = tool.AddComponent(root, label, loc)
        TDataStd_Name.Set_s(component, TCollection_ExtendedString(name[len(prefix):].lstrip('+') or name.split('+')[-1]))
    tool.UpdateAssemblies()
    Interface_Static.SetCVal_s('write.step.schema', 'AP214IS')
    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True)
    writer.SetColorMode(True)
    writer.Transfer(doc, STEPControl_AsIs)
    if writer.Write(request['out']) != IFSelect_ReturnStatus.IFSelect_RetDone:
        raise RuntimeError('subtree STEP write failed')
    return {'ok': True, 'sourcePaths': [name for name, _, _ in selected], 'leaves': len(selected)}


def profiled(fn, scenes, request):
    """A request answered under the profiler when JOINS_WORKER_PROFILE names a folder: a slow one leaves its
    statistics there (for finding where the time of a check goes)."""
    folder = os.environ.get('JOINS_WORKER_PROFILE')
    if not folder:
        return fn(scenes, request)
    import cProfile
    import pstats
    prof = cProfile.Profile()
    started = time.time()
    answer = prof.runcall(fn, scenes, request)
    if time.time() - started > 3.0:
        name = os.path.join(folder, f'{fn.__name__}-{int(started * 1000)}.txt')
        with open(name, 'w', encoding='utf-8') as out:
            out.write(json.dumps({k: v for k, v in request.items() if k in ('pairs', 'cap', 'touch', 'within', 'turn')}) + chr(10))
            pstats.Stats(prof, stream=out).sort_stats('cumulative').print_stats(30)
    return answer


def main():
    if sys.argv[1:] != ['--worker']:
        raise SystemExit('usage: joins_flatten_step.py --worker')
    # OCCT prints transfer statistics on the process's stdout. The protocol keeps its own copy of
    # that descriptor and the process's stdout goes to stderr, so a statistic never breaks a line.
    protocol = os.dup(1)
    os.dup2(2, 1)
    out = os.fdopen(protocol, 'w', encoding='utf-8')
    sys.stdout = sys.stderr
    sources = {}
    scenes = {}
    out.write(json.dumps({'ready': True, 'pid': os.getpid()}) + '\n')
    out.flush()
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
            if request.get('extract'):
                answer = extract_subtree(sources, request)
            elif request.get('placementBounds'):
                answer = profiled(placement_bounds, scenes, request)
            elif request.get('bounds'):
                answer = profiled(distance_bounds, scenes, request)
            elif request.get('advance'):
                answer = profiled(distance_advance, scenes, request)
            elif request.get('depth'):
                answer = profiled(distance_depth, scenes, request)
            elif request.get('common'):
                answer = profiled(distance_common, scenes, request)
            elif request.get('exact'):
                answer = profiled(distance_exact, scenes, request)
            elif request.get('scene'):
                answer = scene(sources, scenes, request)
            elif request.get('catalog'):
                answer = catalog(sources, request)
            elif request.get('mesh'):
                answer = mesh(sources, request)
            else:
                answer = flatten(sources, request)
        except Exception as error:  # every failure is an answer, never a dead pipe
            answer = {'ok': False, 'error': str(error)}
        out.write(json.dumps(answer) + '\n')
        out.flush()


if __name__ == '__main__':
    main()
