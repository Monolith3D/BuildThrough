"""Writes the pairs of parts of joins_seat_ways.test.ts as STEP files into the folder argv[1], and prints the box of each."""
import json
import os
import sys

from OCP.Bnd import Bnd_Box
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer


def block(low, high):
    return BRepPrimAPI_MakeBox(gp_Pnt(*map(float, low)), gp_Pnt(*map(float, high))).Shape()


def rod(radius, low, high, along=(0., 0., 1.)):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*(low * x for x in along)), gp_Dir(*along)), float(radius), float(high - low)).Shape()


def cut(shape, *tools):
    for tool in tools:
        shape = BRepAlgoAPI_Cut(shape, tool).Shape()
    return shape


def slot(lips):
    return cut(block((-7.5, -20, -6), (7.5, 20, 6)), block((-3, -21, -1), (3, 21, 6 - lips)), block((-1.7, -21, 0), (1.7, 21, 7)))


X, bore = (1., 0., 0.), cut(rod(6, 0, 8), rod(2.5, -1, 9))
pairs = {f'nut {lips}': (block((-2.75, -2.75, 4.2 - lips), (2.75, 2.75, 6 - lips)), slot(lips)) for lips in (0.8, 1.1, 1.5, 2, 3)}
pairs |= {
    'set screw': (rod(2, 2.2, 4.7, X), cut(rod(5, -6, 6), rod(2, 0, 6, X))),
    'sliding shaft': (rod(2.5, -5, 15), bore), 'pressed shaft': (rod(2.6, -5, 15), bore),
    'block on a plate': (block((-3, -3, 0), (3, 3, 4)), block((-8, -8, -3), (8, 8, 0))),
    'thin shims': (block((-3, -3, 0), (3, 3, 0.2)), block((-3, -3, -0.2), (3, 3, 0))),
}
boxes = {}
for name, shapes in pairs.items():
    for role, shape in zip(('mover', 'receiver'), shapes):
        writer, box, file = STEPControl_Writer(), Bnd_Box(), f'{name} {role}.step'.replace(' ', '-')
        writer.Transfer(shape, STEPControl_AsIs)
        writer.Write(os.path.join(sys.argv[1], file))
        BRepBndLib.AddOptimal_s(shape, box, False, False)
        ends = box.Get()
        boxes.setdefault(name, {})[role] = {'file': file, 'min': ends[:3], 'max': ends[3:]}
print('\n' + json.dumps(boxes))
