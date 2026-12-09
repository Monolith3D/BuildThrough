"""Exact working bounds must place the B-rep, rather than turn its enclosing box."""
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
import joins_flatten_step as worker
from OCP.BRepPrimAPI import BRepPrimAPI_MakeSphere
from OCP.TopLoc import TopLoc_Location

worker.SOLIDS[('working', 'sphere')] = [(BRepPrimAPI_MakeSphere(2).Shape(), TopLoc_Location())]
c = math.sqrt(0.5)
answer = worker.placement_bounds({'working': {}}, {
    'key': 'working', 'parts': ['sphere'],
    'poses': {'sphere': [c, 0, c, 0, 0, 1, 0, 0, -c, 0, c, 7]},
    'frame': [1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 30],
})
assert answer['ok'], answer
expected = [98, -2, 35, 102, 2, 39]
assert all(abs(a - b) < 1e-6 for a, b in zip(answer['boxes']['sphere'], expected)), answer
missing = worker.placement_bounds({'working': {}}, {'key': 'working', 'parts': ['missing']})
assert not missing['ok'] and missing['reload'], missing
print('PASS: exact rotated B-rep support bounds, source-to-world frame, missing-solid refusal')
