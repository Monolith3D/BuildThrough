# The worker's distance bounds for a caller that decides contact by the lower bound alone (decide): at every pose of a
# cylinder sliding over, into and past a plate, and a pin in a bore, the decision (overlapping, or the lower bound
# within) is the one the whole answer gives, and a pair apart has the whole answer's lower bound and overlap. Run by
# tests/server/joins_native_checks.test.ts with the CadQuery venv's Python (it prints one JSON line).
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
import joins_flatten_step as worker  # noqa: E402

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder  # noqa: E402
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt  # noqa: E402
from OCP.TopLoc import TopLoc_Location  # noqa: E402

loc = TopLoc_Location()
plate = BRepPrimAPI_MakeBox(gp_Pnt(0, 0, -2), 40, 20, 2).Solid()
block = BRepPrimAPI_MakeBox(gp_Pnt(60, 0, 0), 10, 10, 10).Solid()
bore = BRepAlgoAPI_Cut(block, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(65, 5, -1), gp_Dir(0, 0, 1)), 2.0, 12).Shape()).Shape()
bore = worker.solids_in(bore)[0]
pin = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(10, 10, 0), gp_Dir(0, 0, 1)), 3, 5).Solid()
shaft = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(65, 5, -5), gp_Dir(0, 0, 1)), 1.995, 25).Solid()
key = 'decide-check'
scenes = {key: {}}
for name, solid in (('plate', plate), ('pin', pin), ('bore', bore), ('shaft', shaft)):
    scenes[key][name] = [worker.mesh_of(solid, loc, worker.MESH_DEFLECTION)]
    worker.SOLIDS[(key, name)] = [(solid, loc)]


def pose(dx, dy, dz):
    return [1, 0, 0, dx, 0, 1, 0, dy, 0, 0, 1, dz]


cases = []
for dz in (-0.3, -0.05, -0.012, -0.004, 0.0, 0.004, 0.008, 0.012, 0.016, 0.02, 0.025, 0.04, 0.1, 0.5):
    for dx in (0.0, 15.0, 31.5, 37.0):
        cases.append((('pin', 'plate'), {'pin': pose(dx, 0, dz)}))
for dz in (-3.0, 0.0, 4.0, 9.0):
    for dx in (0.0, 0.003, 0.01, 0.02, 0.06):
        cases.append((('shaft', 'bore'), {'shaft': pose(dx, 0, dz)}))
checked, contact, apart, differ = 0, 0, 0, []
for within in (0.02, 0.2):
    for pair, poses in cases:
        body = {'bounds': True, 'key': key, 'pairs': [list(pair)], 'poses': poses, 'cap': 5.0, 'within': within}
        whole, decided = worker.distance_bounds(scenes, body), worker.distance_bounds(scenes, {**body, 'decide': True})
        a = (whole['overlap'][0] or whole['lb'][0] <= within)
        b = (decided['overlap'][0] or decided['lb'][0] <= within)
        checked += 1
        contact += a
        apart += not a
        if a != b or (not a and (whole['lb'][0], whole['overlap'][0]) != (decided['lb'][0], decided['overlap'][0])):
            differ.append({'pair': pair, 'poses': poses, 'within': within, 'whole': whole, 'decided': decided})
print(json.dumps({'checked': checked, 'contact': contact, 'apart': apart, 'differ': differ[:3]}))
