"""How far a part goes along +z before it meets another one, by the cast of the reads worker, on shapes built in OCCT:
as two solids on their own, and as a part that leaves its seat."""
import json
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import joins_reads as R
import numpy as np
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCone, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.TopAbs import TopAbs_SOLID
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS


def solid(shape):
    return R.Solid(TopoDS.Solid_s(TopExp_Explorer(shape, TopAbs_SOLID).Current()), TopLoc_Location())


def ring(outer, inner, height):
    return solid(BRepAlgoAPI_Cut(BRepPrimAPI_MakeCylinder(outer, height).Shape(), BRepPrimAPI_MakeCylinder(inner, height).Shape()).Shape())


def way(mover, other, at, turn=0.0):
    c, s = math.cos(turn), math.sin(turn)
    hit = R.cast_solids(mover, np.eye(3), np.zeros(3), other, np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]]), np.array(at, dtype=float), np.array([0., 0., 90.]))
    return None if hit is None else round(hit['s'], 3)


def block(low, high):
    return BRepPrimAPI_MakeBox(gp_Pnt(*map(float, low)), gp_Pnt(*map(float, high))).Shape()


def rod(radius, low, high, along=(0., 0., 1.)):
    start = gp_Pnt(*(low * x for x in along))
    return BRepPrimAPI_MakeCylinder(gp_Ax2(start, gp_Dir(*along)), float(radius), float(high - low)).Shape()


def cut(shape, *tools):
    for tool in tools:
        shape = BRepAlgoAPI_Cut(shape, tool).Shape()
    return shape


def off_seat(mover, other):
    """How far the part goes from its seat: None when it leaves, 0 when it cannot."""
    parts = {k: R.Part([(TopoDS.Solid_s(TopExp_Explorer(shape, TopAbs_SOLID).Current()), TopLoc_Location())]) for k, shape in (('mover', mover), ('other', other))}
    here, none = np.eye(3), np.zeros(3)
    contact = R.seat_contact(parts['mover'], here, none, parts['other'], here, none, 0.02)
    assert contact['touch'], 'the part touches at its seat'
    seat = {'other': {'movers': ['mover'], 'overlap': contact['overlap']}}
    hits = R.cast_path(parts, {'seatedFit': True, 'touch': 0.02}, ['mover'], ['other'], [np.array([0., 0., 30.])], {k: p.box for k, p in parts.items()},
                       {'mover': (here, none)}, {'other': ((here, none), R.F.posed_box(parts['other'].box, here, none))}, True, seat)['hits']
    return round(hits['other']['travel'], 3) if hits else None


def slot(lips):
    return cut(block((-7.5, -20, -6), (7.5, 20, 6)), block((-3, -21, -1), (3, 21, 6 - lips)), block((-1.7, -21, 0), (1.7, 21, 7)))


def nut(top):
    return block((-2.75, -2.75, top - 1.8), (2.75, 2.75, top))


def alone(shape):
    return R.Solid(TopoDS.Solid_s(TopExp_Explorer(shape, TopAbs_SOLID).Current()), TopLoc_Location())


def ringed(core, depth, pitch):
    """A screw whose thread is drawn as single rings."""
    shape = rod(core, -2, 14)
    for k in range(int(11 / pitch)):
        for low, high, z in ((core, core + depth, k * pitch), (core + depth, core, (k + 0.45) * pitch)):
            shape = BRepAlgoAPI_Fuse(shape, BRepPrimAPI_MakeCone(gp_Ax2(gp_Pnt(0, 0, z), gp_Dir(0, 0, 1)), low, high, 0.45 * pitch).Shape()).Shape()
    return shape


X = (1., 0., 0.)
LIPS = (0.8, 1.1, 1.5, 2, 3)
shim, bush, box = ring(4, 2.5, 1), ring(8, 2.5, 5), solid(BRepPrimAPI_MakeBox(10., 10., 3.).Shape())
shaft = solid(BRepPrimAPI_MakeCylinder(2.5, 20).Shape())
print(json.dumps({
    'sameShims': way(shim, shim, (0, 0, 74)), 'turnedShim': way(shim, shim, (0, 0, 74), 0.1), 'sameBushes': way(bush, bush, (0, 0, 40)),
    'sameBoxes': way(box, box, (0, 0, 20)), 'boxesAside': way(box, box, (3, 4, 20)),
    'nutUnderItsLips': [off_seat(nut(6 - lips), slot(lips)) for lips in LIPS],
    'nutDrawnIntoItsLips': [off_seat(nut(6.2 - lips), slot(lips)) for lips in LIPS],
    'nutBelowItsLips': [way(alone(nut(5.7 - lips)), alone(slot(lips)), (0, 0, 0)) for lips in LIPS],
    'boxAgainstABoard': off_seat(block((-3, -3, 0), (3, 3, 4)), block((-8, -8, 4), (8, 8, 5))),
    'boxAgainstASheet': off_seat(block((-3, -3, 0), (3, 3, 4)), block((-8, -8, 4), (8, 8, 4.8))),
    'shaftInItsBore': off_seat(rod(2.5, -5, 15), cut(rod(6, 0, 8), rod(2.5, -1, 9))),
    'pressedShafts': [off_seat(rod(radius, -5, 15), cut(rod(6, 0, 8), rod(2.5, -1, 9))) for radius in (2.6, 2.8, 2.9)],
    'setScrewAcrossItsHole': [off_seat(rod(2, 2.2, 4.7, X), cut(rod(5, -6, 6), rod(hole, 0, 6, X))) for hole in (1.65, 2)],
    'ringedScrewInItsHole': off_seat(ringed(2, 0.45, 0.8), cut(block((-7, -7, 3), (7, 7, 7)), rod(2.05, 2, 8))),
    'screwOffItsPlate': off_seat(BRepAlgoAPI_Fuse(rod(1.5, -8, 0), rod(2.75, 0, 3)).Shape(), cut(block((-8, -8, -4), (8, 8, 0)), rod(1.7, -5, 1))),
    'insertInItsPocket': off_seat(rod(2.85, 0, 4), cut(block((-6, -6, -4), (6, 6, 4)), rod(2.5, 0, 5))),
    'shaftThroughItsRing': way(shaft, shim, (0, 0, 30)), 'shimBesideShim': way(shim, shim, (8, 0, 30)),
}))
