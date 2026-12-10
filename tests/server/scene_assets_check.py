"""Exact source registration and subtree selection, on a small real solid."""
import json
import os
import sys
import tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import joins_flatten_step as worker
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.TopLoc import TopLoc_Location

shape = BRepPrimAPI_MakeBox(2, 3, 4).Solid()
loc = TopLoc_Location()
known = {'leaves': {'Root+Keep:1': (shape, loc), 'Root+Other:1': (shape, loc)}, 'placements': [(shape, loc)]}
matrix = [1, 0, 0, 50, 0, 1, 0, -25, 0, 0, 1, 10, 0, 0, 0, 1]
parts, why = worker.parts_of(known, {'occ': {'one': 'Root+Keep:1'}, 'transforms': {'one': matrix}})
box = worker.world_box(*parts['one'][0])
assert all(abs(a-b) < 1e-6 for a, b in zip(box, [50, -25, 10, 52, -22, 14])), box
bad = matrix.copy()
bad[0] = -1
parts, why = worker.parts_of(known, {'occ': {'one': 'Root+Keep:1'}, 'transforms': {'one': bad}})
assert 'one' not in parts and 'proper rigid' in why['one']
with tempfile.TemporaryDirectory() as folder:
    source = Path(folder) / 'source.step'
    source.write_text('source cache fixture')
    known['stamp'] = worker.stamp_of(str(source))
    output = Path(folder) / 'selected.step'
    receipt = worker.extract_subtree({str(source): known}, {'source': str(source), 'extract': 'Root', 'exclude': ['Other'], 'out': str(output)})
    assert receipt['sourcePaths'] == ['Root+Keep:1']
    loaded = worker.load(str(output))
    assert list(loaded['leaves']) == ['Keep:1'], list(loaded['leaves'])
    assert worker.world_box(*loaded['leaves']['Keep:1']) == worker.world_box(shape, loc)
    if len(sys.argv)>1:
        import shutil
        shutil.copyfile(output, sys.argv[1])
print(json.dumps({'registration': True, 'reflectionRefused': True, 'subtree': True}))
