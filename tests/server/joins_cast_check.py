"""How far a part goes along +z before it meets another one, by the cast of the reads worker, on shapes built in OCCT."""
import json
import math
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import joins_reads as R
import numpy as np
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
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


shim, bush, box = ring(4, 2.5, 1), ring(8, 2.5, 5), solid(BRepPrimAPI_MakeBox(10., 10., 3.).Shape())
shaft = solid(BRepPrimAPI_MakeCylinder(2.5, 20).Shape())
print(json.dumps({
    'sameShims': way(shim, shim, (0, 0, 74)), 'turnedShim': way(shim, shim, (0, 0, 74), 0.1), 'sameBushes': way(bush, bush, (0, 0, 40)),
    'sameBoxes': way(box, box, (0, 0, 20)), 'boxesAside': way(box, box, (3, 4, 20)),
    'shaftThroughItsRing': way(shaft, shim, (0, 0, 30)), 'shimBesideShim': way(shim, shim, (8, 0, 30)),
}))
