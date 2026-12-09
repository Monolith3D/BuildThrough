"""Fixtures for the rest-faces read: the worker's rest handler on boxes built in OCCT, put down along the
directions the caller passes (argv[1], JSON: the CAD direction of each gizmo face, in its order)."""
import json
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import joins_reads as R
from OCP.BRepAlgoAPI import BRepAlgoAPI_Fuse
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeSphere
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS


def part(boxes):
    return R.Part([(BRepPrimAPI_MakeBox(gp_Pnt(*low), *size).Solid(), TopLoc_Location()) for low, size in boxes])


def fused(*shapes):
    """One solid of the shapes fused."""
    shape = shapes[0]
    for other in shapes[1:]:
        shape = BRepAlgoAPI_Fuse(shape, other).Shape()
    explorer = TopExp_Explorer(shape, TopAbs_SOLID)
    solids = []
    while explorer.More():
        solids.append(TopoDS.Solid_s(explorer.Current()))
        explorer.Next()
    assert len(solids) == 1, f'{len(solids)} solids'
    return R.Part([(solids[0], TopLoc_Location())])


# Two round bars, radius 5 mm and 50 mm long, along (1, 0, 1) from (0, -10, 0) and (0, 10, 0), joined by a block at
# their upper ends: put down on BOTTOM the bars' lowest generators rise away from the bench, and it touches at the two
# rims only, (3.54, -10, -3.54) and (3.54, 10, -3.54).
inclined = fused(
    BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, -10, 0), gp_Dir(1, 0, 1)), 5, 50).Shape(),
    BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 10, 0), gp_Dir(1, 0, 1)), 5, 50).Shape(),
    BRepPrimAPI_MakeBox(gp_Pnt(30, -10, 30), 10, 20, 10).Shape())

# A 2.6 mm plate on three trimmed spherical supports (the review's reproduction): each a patch of a radius 5 mm sphere,
# latitude 30 to 60 degrees and 30 degrees of longitude from 30 degrees, at (0, 0, 0), (0, 20, 0) and (0, 0, 20).
# Toward +x (RIGHT) each patch's lowest point is the corner where its latitude-30 arc ends, (3.75, y + 2.165, z + 2.5),
# not the full circle's lowest point (outside the arc): the three corners hold it on a 200 mm² triangle.
supported = []
for y, z in [(0, 0), (20, 0), (0, 20)]:
    frame = gp_Ax2(gp_Pnt(0, y, z), gp_Dir(0, 0, 1), gp_Dir(math.cos(math.pi / 6), math.sin(math.pi / 6), 0))
    supported.append(BRepPrimAPI_MakeSphere(frame, 5, math.pi / 6, math.pi / 3, math.pi / 6).Shape())
supports = fused(BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 2.6, 23, 23).Shape(), *supported)

# A thin plate on two spherical sectors (the review's round 5 reproduction): a radius 5 mm sphere, latitude 30 to 60
# degrees and longitude -10 to 10 degrees, centred at (0, 0, 0) and (0, 0, 20), fused to a 0.5 x 60 x 20 box from
# (3.8, -30, 2.5). Toward +x each sector touches only at the middle of its latitude-30 arc, (4.33, 0, 2.5) and
# (4.33, 0, 22.5): two points, the arc curving away from the bench on both sides of them.
sectors = []
for z in (0, 20):
    frame = gp_Ax2(gp_Pnt(0, 0, z), gp_Dir(0, 0, 1), gp_Dir(math.cos(math.radians(-10)), math.sin(math.radians(-10)), 0))
    sectors.append(BRepPrimAPI_MakeSphere(frame, 5, math.pi / 6, math.pi / 3, math.radians(20)).Shape())
tangent = fused(BRepPrimAPI_MakeBox(gp_Pnt(3.8, -30, 2.5), 0.5, 60, 20).Shape(), *sectors)

dirs = json.loads(sys.argv[1])
state = {'designs': {'fixture': {
    # A flat plate, 100 x 60 x 4 mm.
    'plate': part([([0, 0, 0], [100, 60, 4])]),
    # A screw-like block seated on the plate's top near one end.
    'block': part([([80, 25, 4], [10, 10, 10])]),
    # An L in XZ, 20 mm deep: a 40 x 4 foot along +x and a 4 x 56 upright on it at x 0..4, so the mass sits near x = 0.
    'ell': part([([0, 0, 0], [40, 20, 4]), ([0, 0, 4], [4, 20, 56])]),
    # A round bar, radius 5 mm and 50 mm long, lying along x (it rolls on its side), and the same bar standing on z.
    'lying': R.Part([(BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 5), gp_Dir(1, 0, 0)), 5, 50).Solid(), TopLoc_Location())]),
    'standing': R.Part([(BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 5, 50).Solid(), TopLoc_Location())]),
    # A quarter round about z, radius 5 mm and 10 mm long, its sector from 30 to 120 degrees: put down toward -x its
    # round face's own lowest generator (x = -5) is cut away, and it touches only along its edge at 120 degrees.
    'quarter': R.Part([(BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1), gp_Dir(math.cos(math.radians(30)), math.sin(math.radians(30)), 0)), 5, 10, math.radians(90)).Solid(), TopLoc_Location())]),
    # A spherical cap, radius 5 mm, above latitude 30 degrees (a flat base of radius 4.33 at z = 2.5): toward +x the
    # sphere's own lowest point (5, 0, 0) is not on it, and it touches at its rim.
    'inclined': inclined,
    'supports': supports,
    'tangent': tangent,
    'cap': R.Part([(BRepPrimAPI_MakeSphere(5, math.radians(30), math.radians(90)).Solid(), TopLoc_Location())]),
}}}


def rest(parts):
    return R.rest(state, {'key': 'fixture', 'parts': parts, 'dirs': dirs})


print(json.dumps({'plate': rest(['plate']), 'plateWithBlock': rest(['plate', 'block']), 'ell': rest(['ell']),
                  'lying': rest(['lying']), 'standing': rest(['standing']), 'quarter': rest(['quarter']), 'cap': rest(['cap']),
                  'inclined': rest(['inclined']), 'supports': rest(['supports']),
                  'tangent': rest(['tangent'])}))
