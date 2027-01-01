import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import joins_flatten_step as F
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.TopAbs import TopAbs_SHELL
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.TopLoc import TopLoc_Location


def box(low, high): return BRepPrimAPI_MakeBox(gp_Pnt(*low), gp_Pnt(*high)).Solid()
def pin(low, radius, length, along=(0, 0, 1)): return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*low), gp_Dir(*along)), radius, length).Solid()


def measured(a, b, depth, poses=None, less=0.005, more=0.005):
    """What the worker says of two parts whose shared material reaches `depth` mm into one of them."""
    solids = {'a': a, 'b': b}
    for occ, solid in solids.items():
        F.SOLIDS[('fixture', occ)] = [(solid, TopLoc_Location())]
    F.VOLUMES.clear()
    scenes = {'fixture': {occ: [F.mesh_of(solid, TopLoc_Location(), F.MESH_DEFLECTION)] for occ, solid in solids.items()}}
    ask = {'key': 'fixture', 'pairs': [['a', 'b']], 'poses': poses or {}}
    under, over = [F.distance_common(scenes, {**ask, 'within': depth + off}) for off in (-less, more)]
    return {'corners': F.distance_depth(scenes, ask)['depth'][0], 'under': under['fits'][0], 'over': over['fits'][0], 'volume': over['volume'][0], 'unasked': 'fits' in F.distance_common(scenes, ask)}


def unproven(other, **broken):
    """What the worker says, with room to spare, of two crossing parts when a step of its proof does not work out."""
    kept = {name: getattr(F, name) for name in broken}
    scenes = {'fixture': {occ: [F.mesh_of(solid, TopLoc_Location(), F.MESH_DEFLECTION)] for occ, solid in (('a', bar), ('b', other))}}
    F.SOLIDS.update({('fixture', 'a'): [(bar, TopLoc_Location())], ('fixture', 'b'): [(other, TopLoc_Location())]})
    F.VOLUMES.clear()
    try:
        for name, make in broken.items():
            setattr(F, name, make(kept[name]))
        said = F.distance_common(scenes, {'key': 'fixture', 'pairs': [['a', 'b']], 'within': 4})
        return [said['volume'][0], said['fits'][0]]
    except RuntimeError as error:
        return str(error)
    finally:
        for name, made in kept.items():
            setattr(F, name, made)


def bare(_): return lambda *_: (_ for _ in ()).throw(RuntimeError('a face of the solid has no tessellation'))
def empty(made): return lambda *asked: F.Mesh(made(*asked).vertices, F.np.zeros((0, 3), dtype=F.np.int64), F.np.zeros(0))


def common(done, inside):
    def make(real):
        class Common:
            def __init__(self, a, b): self.op = real(a, b)
            def IsDone(self): return done
            def Shape(self): return next(F.subshapes(self.op.Shape(), inside)) if inside else self.op.Shape()
        return Common
    return make


bar = box([-50, -5, 0], [50, 5, 10])
over = box([-5, -50, 9], [5, 50, 40])
drilled = F.solids_in(BRepAlgoAPI_Cut(box([-10, -10, 0], [10, 10, 4]), pin([0, 0, -1], 2.5, 6)).Shape())[0]
print(json.dumps({
    'crossing6': measured(bar, box([-5, -50, 4], [5, 50, 40]), 5),
    'crossing1': measured(bar, box([-5, -50, 9], [5, 50, 40]), 1),
    # The same crossing, the bar turned a quarter about Z and moved there from 30 mm away.
    'posed': measured(box([-5, -50, 0], [5, 50, 10]), box([-5, -50, -20], [5, 50, 11]), 1, {'a': [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 10, 0, 0, 0, 1]}),
    'press': measured(pin([0, 0, 0], 2.9, 4), drilled, 0.4, less=0.001, more=0.02),
    # A round bar: its mesh lies a little inside it, which must not pass for less depth.
    'round': measured(bar, pin([0, -50, 13.499], 5, 100, along=(0, 1, 0)), 1.501, less=0.001, more=0.02),
    # The deepest point lies on the middle of a face, between any regular samples of it.
    'ridge': measured(box([-4, -2, 0], [4, 2, 3.5]), box([-2, -5, 0.5], [2, 5, 4]), 1.75),
    'unproven': {
        'whole': unproven(over), 'touching': unproven(box([-5, -50, 10], [5, 50, 40])), 'bare': unproven(over, mesh_of=bare), 'empty': unproven(over, mesh_of=empty),
        'shell': unproven(over, BRepAlgoAPI_Common=common(True, TopAbs_SHELL)), 'stopped': unproven(over, BRepAlgoAPI_Common=common(False, None)),
    },
}))
