# The OCCT worker's part lookup, without a CAD file: a part named by its solids gets exactly those solids,
# a name the source has twice or not at all is missing with the reason, two different solids with the same
# box have different identities, and a path naming an assembly is every leaf below it that no other occurrence is bound
# to. Run by tests/server/joins_review2.test.ts with the CadQuery venv's Python (it prints one JSON line).
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
import joins_flatten_step as worker  # noqa: E402

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox  # noqa: E402
from OCP.gp import gp_Pnt  # noqa: E402
from OCP.TopLoc import TopLoc_Location  # noqa: E402

filled = BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 10, 10, 20).Solid()
core = BRepPrimAPI_MakeBox(gp_Pnt(3, 3, -1), 4, 4, 22).Solid()
hollow = worker.solids_in(BRepAlgoAPI_Cut(filled, core).Shape())[0]
loc = TopLoc_Location()
known = {'leaves': {}, 'names': {'shell': [(hollow, loc)], 'solid': [(filled, loc)], 'twice': [(hollow, loc), (filled, loc)]}}
parts, why = worker.parts_of(known, {'named': {'occ-shell': ['shell'], 'occ-solid': ['solid'], 'occ-twice': ['twice'], 'occ-none': ['nothing']}})
# A path naming an assembly (a pulley shown as one part) is every leaf below it, the first leaf first.
tree = {'leaves': {'frame:1+pulley:1+core:1': (hollow, loc), 'frame:1+pulley:1+flange:1': (filled, loc), 'frame:1+pulley:10+core:1': (filled, loc)}}
whole, whole_why = worker.parts_of(tree, {'occ': {'occ-pulley': 'frame:1+pulley:1', 'occ-core': 'frame:1+pulley:1+core:1', 'occ-gone': 'frame:1+pulley:2'}})
# Where the source map binds the core to an occurrence of its own, the pulley is the leaves left: the flange. A path
# that only starts like a leaf's name ('core' for 'core:1') is not that leaf's. With every leaf bound, none is left.
core_path, flange_path = 'frame:1+pulley:1+core:1', 'frame:1+pulley:1+flange:1'
less, less_why = worker.parts_of(tree, {'occ': dict.fromkeys(['occ-pulley', 'occ-near', 'occ-bare'], 'frame:1+pulley:1'), 'without': {'occ-pulley': [core_path], 'occ-near': [core_path[:-2]], 'occ-bare': [core_path, flange_path]}})

# A STEP composed from separate part files repeats raw sibling names (two 'nut' instances under one assembly): the raw
# path names one of them only, the import's numbered path (root and sibling numbers) names each.
import shutil  # noqa: E402
import tempfile  # noqa: E402
from OCP.STEPCAFControl import STEPCAFControl_Writer  # noqa: E402
from OCP.STEPControl import STEPControl_StepModelType  # noqa: E402
from OCP.TCollection import TCollection_ExtendedString  # noqa: E402
from OCP.TDataStd import TDataStd_Name  # noqa: E402
from OCP.TDocStd import TDocStd_Document  # noqa: E402
from OCP.XCAFDoc import XCAFDoc_DocumentTool  # noqa: E402
from OCP.gp import gp_Trsf, gp_Vec  # noqa: E402
def write_twins(file, second):
    doc = TDocStd_Document(TCollection_ExtendedString('MDTV-XCAF'))
    shapes = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    nut = shapes.AddShape(BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 2, 2, 2).Solid(), False)
    TDataStd_Name.Set_s(nut, TCollection_ExtendedString('nut'))
    top = shapes.NewShape()
    TDataStd_Name.Set_s(top, TCollection_ExtendedString('toolhead'))
    for x in (0, second):
        move = gp_Trsf()
        move.SetTranslation(gp_Vec(x, 0, 0))
        comp = shapes.AddComponent(top, nut, TopLoc_Location(move))
        TDataStd_Name.Set_s(comp, TCollection_ExtendedString('nut'))
    shapes.UpdateAssemblies()
    writer = STEPCAFControl_Writer()
    writer.SetNameMode(True)
    writer.Transfer(doc, STEPControl_StepModelType.STEPControl_AsIs)
    writer.Write(file)


twin_dir = tempfile.mkdtemp()
twin_step = os.path.join(twin_dir, 'twins.step')
write_twins(twin_step, 10)
sources = {}
twins = worker.ensure(sources, twin_step)
twin_parts, twin_why = worker.parts_of(twins, {'occ': {'first': 'toolhead:1+nut:1', 'second': 'toolhead:1+nut:2', 'raw': 'nut'}})
twin_x = {k: round(worker.world_box(*v[0])[0], 3) for k, v in twin_parts.items()}
# The source replaced by a rename with its time put back is read again.
was = os.stat(twin_step)
write_twins(twin_step + '.new', 20)
os.replace(twin_step + '.new', twin_step)
os.utime(twin_step, ns=(was.st_atime_ns, was.st_mtime_ns))
moved_parts, _ = worker.parts_of(worker.ensure(sources, twin_step), {'occ': {'second': 'toolhead:1+nut:2'}})
shutil.rmtree(twin_dir, ignore_errors=True)

print(json.dumps({
    'twins_raw_keys': len(twins['leaves']),
    'twins_numbered': twin_x,
    'replaced_x': round(worker.world_box(*moved_parts['second'][0])[0], 3),
    'shell': parts.get('occ-shell', [[None]])[0][0] is hollow,
    'solid': parts.get('occ-solid', [[None]])[0][0] is filled,
    'twice': why.get('occ-twice', ''),
    'none': why.get('occ-none', ''),
    'same_box': worker.world_box(hollow, loc) == worker.world_box(filled, loc),
    'identities_differ': worker.identity_of(hollow) != worker.identity_of(filled),
    'assembly': [solid.IsSame(hollow) for solid, _ in whole.get('occ-pulley', [])] == [True, False],
    'assembly_without': [[solid.IsSame(hollow) for solid, _ in less.get(occ, [])] for occ in ['occ-pulley', 'occ-near', 'occ-bare']] == [[False], [True, False], []],
    'assembly_bare': less_why.get('occ-bare', ''),
    'assembly_leaf': [solid.IsSame(hollow) for solid, _ in whole.get('occ-core', [])] == [True],
    'assembly_gone': whole_why.get('occ-gone', ''),
    'identity_stable': worker.identity_of(filled) == worker.identity_of(BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 10, 10, 20).Solid()),
}))
