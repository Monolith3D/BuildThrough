import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import joins_reads as R
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.gp import gp_Pnt
from OCP.TopLoc import TopLoc_Location


def part(boxes):
    return R.Part([(BRepPrimAPI_MakeBox(gp_Pnt(*low), *size).Solid(), TopLoc_Location()) for low, size in boxes])


def run(lip=False, into=False):
    mover = part([([0, 0, 0], [10, 10, 10] if into else [1, 1, 1])])
    # Bottom seated interference of 0.1 mm, with an optional later lip of the same receiver.
    receiver = part([([-1, -1, -20], [12, 12, 20.1])] if into else [([-1, -1, -1], [3, 3, 1.1])] + ([([-1, -1, 4], [3, 3, 0.2])] if lip else []))
    state = {'designs': {'fixture': {'mover': mover, 'receiver': receiver}}}
    return R.cast(state, {'key': 'fixture', 'movers': ['mover'], 'others': ['receiver'], 'legs': [[0, 0, -5 if into else 10]], 'touch': 0.02, 'seatedFit': True})


def spike():
    """A mover sliding out along a wall it overlaps by 0.1 mm, whose measured depth jumps at one sample only."""
    mover, wall = part([([0, 0, 0], [1, 1, 1])]), part([([-1, -1, -1], [1.1, 3, 13])])
    deepest = R.mesh_deepest
    R.mesh_deepest = lambda a, b, rot, shift: deepest(a, b, rot, shift) + (1.0 if abs(shift[2] + 0.25) < 1e-9 else 0.0)
    try:
        state = {'designs': {'fixture': {'mover': mover, 'receiver': wall}}}
        return R.cast(state, {'key': 'fixture', 'movers': ['mover'], 'others': ['receiver'], 'legs': [[0, 0, 10]], 'touch': 0.02, 'seatedFit': True})
    finally:
        R.mesh_deepest = deepest


print(json.dumps({'clearPocket': run(), 'lipPocket': run(lip=True), 'drivenIntoFloor': run(into=True), 'depthSpike': spike()}))
