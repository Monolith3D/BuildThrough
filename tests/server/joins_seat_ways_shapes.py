"""Writes the pairs of parts of joins_seat_ways.support.ts as STEP files into the folder argv[1], and prints the box of each."""
import json
import os
import sys

from OCP.Bnd import Bnd_Box
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer


def block(low, high):
    return BRepPrimAPI_MakeBox(gp_Pnt(*map(float, low)), gp_Pnt(*map(float, high))).Shape()


def rod(radius, low, high, along=(0., 0., 1.), at=0.):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(low * along[0] + at, low * along[1], low * along[2]), gp_Dir(*along)), float(radius), float(high - low)).Shape()


def cut(shape, *tools):
    for tool in tools:
        shape = BRepAlgoAPI_Cut(shape, tool).Shape()
    return shape


def fuse(shape, *more):
    for other in more:
        shape = BRepAlgoAPI_Fuse(shape, other).Shape()
    return shape


def ridges(radius, room):
    return [rod(radius, -3.5 + k - room, -3 + k + room) for k in range(3)]


def screw(at, up):
    head, shank = sorted((0, up)), sorted((0, -3 * up))
    return fuse(rod(1.5, *shank, Z, at), rod(2.75, *head, Z, at))


def slot(lips, far=4):
    return cut(block((-7.5, -4, -6), (7.5, far, 6)), block((-3, -5, -1), (3, far + 1, 6 - lips)), block((-1.7, -5, 0), (1.7, far + 1, 7)))


X, Z, bore = (1., 0., 0.), (0., 0., 1.), cut(rod(6, 0, 8), rod(2.5, -1, 9))
pairs = {f'nut {lips}': (block((-2.75, -2.75, 4.2 - lips), (2.75, 2.75, 6 - lips)), slot(lips)) for lips in (0.8, 1.1, 1.5, 2, 3)}
pairs |= {
    'nut in a long slot': (block((-2.75, -2.75, 3.4), (2.75, 2.75, 5.2)), slot(0.8, 496)),
    'nut on the bench': (block((-2.75, -2.75, 3.4), (2.75, 2.75, 5.2)), slot(0.8), block((-9, -9, -8), (9, 9, -6))),
    'threaded screw': (rod(1.5, -2, 2), cut(rod(2.05, -2, 2), rod(1.25, -3, 3))),
    'blind screw': (rod(1.5, 0, 4), cut(rod(3, -0.8, 4), rod(1.25, 0, 5))),
    'headed screw': (fuse(rod(1.5, -3, 0), rod(2.75, 0, 1)), cut(block((-8, -8, -0.8), (8, 8, 0)), rod(1.25, -3, 3))),
    'held screw': (fuse(rod(1.2, -4, 0), rod(2.75, 0, 1), *ridges(1.5, 0)), cut(rod(4, -4, 0), rod(1.25, -5, 1), *ridges(1.55, 0.02))),
    # A nut that came with its bolt, and two screws of one adjustment with their heads on opposite sides.
    'nut on its bolt': (cut(rod(2.75, -4, 0), rod(1.25, -5, 1), *ridges(1.55, 0.02)), block((10, -5, -5), (20, 5, 0)), fuse(rod(1.2, -5, 0), rod(3.5, 0, 0.8), *ridges(1.5, 0))),
    'opposed screws': (screw(7, -1), cut(fuse(block((-12, -5, -0.8), (-2, 8, 0)), block((2, -5, 0), (12, 8, 0.8)), block((-12, 6, -0.8), (12, 8, 0.8))), rod(1.25, -4, 4, Z, -7), rod(1.25, -4, 4, Z, 7)), screw(-7, 1)),
    'set screw': (rod(2, 2.2, 4.7, X), cut(rod(5, -6, 6), rod(2, 0, 6, X))),
    'sliding shaft': (rod(2.5, -5, 15), bore), 'pressed shaft': (rod(2.6, -5, 15), bore),
    'block on a plate': (block((-3, -3, 0), (3, 3, 4)), block((-8, -8, -3), (8, 8, 0))),
    'thin shims': (block((-3, -3, 0), (3, 3, 0.2)), block((-3, -3, -0.2), (3, 3, 0))),
}
boxes = {}
for name, shapes in pairs.items():
    for role, shape in zip(('mover', 'receiver', 'other'), shapes):
        writer, box, file = STEPControl_Writer(), Bnd_Box(), f'{name} {role}.step'.replace(' ', '-')
        writer.Transfer(shape, STEPControl_AsIs)
        writer.Write(os.path.join(sys.argv[1], file))
        BRepBndLib.AddOptimal_s(shape, box, False, False)
        ends = box.Get()
        boxes.setdefault(name, {})[role] = {'file': file, 'min': ends[:3], 'max': ends[3:]}
print('\n' + json.dumps(boxes))
