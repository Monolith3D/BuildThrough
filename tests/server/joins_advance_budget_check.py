"""The advancement's work: a long dense solid passed by a plate at a fixed gap is cleared by its swept bound, a true
contact is still met, a request that runs out is a pause the next request goes on from, and every pair goes on."""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import numpy as np  # noqa: E402
import joins_flatten_step as worker  # noqa: E402
from joins_meshdist import Mesh  # noqa: E402
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakePolygon  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeRevol  # noqa: E402
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt  # noqa: E402
from OCP.TopLoc import TopLoc_Location  # noqa: E402


def moved(x, y, z):
    return [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z]


def ask(scenes, pairs, start, end, max_ms=600000, continues=None):
    return worker.distance_advance(scenes, {'key': 'made', 'pairs': pairs, 'starts': [0.0] * len(pairs), 'continues': continues, 'from': start,
                                            'to': end, 'touch': 0.02, 'cap': 5, 'minLength': 1, 'depth': 12, 'maxMs': max_ms})


# A grooved rod 60 mm long (radius 3.6 to 4, about ten thousand triangles), and a strip 1.5 mm thick whose faces are
# long slivers along a line 8.06 mm from the rod's axis: each sliver's box covers the rod, as a large plate face
# triangulated around a hole does.
poly = BRepBuilderAPI_MakePolygon()
for r, z in [(0, 0)] + [(3.6 if k % 2 == 0 else 4.0, k * 0.5) for k in range(121)] + [(0, 60)]:
    poly.Add(gp_Pnt(r, 0, z))
poly.Close()
rod = worker.mesh_of(BRepPrimAPI_MakeRevol(BRepBuilderAPI_MakeFace(poly.Wire()).Face(), gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1))).Shape(), TopLoc_Location(), 0.02)
corners = np.array([[-100, -88.6, 0], [100, 111.4, 0], [0, 12, 0]], dtype=np.float64)
strip = Mesh(np.vstack([corners, corners + [0, 0, 1.5]]), [[0, 2, 1], [3, 4, 5], [0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4], [2, 0, 3], [2, 3, 5]], np.zeros(8))
scenes = {'made': {'rod': [rod], 'strip': [strip]}}
out = {'rodTriangles': len(rod.tris)}

# Carried down 63 mm, the whole rod passes the strip 4.06 mm away: one swept bound clears it, no pose is asked.
passed = ask(scenes, [['rod', 'strip']], {'rod': moved(0, 0, 2)}, {'rod': moved(0, 0, -61)})
out['passed'] = passed
assert passed['events'] == [{'apart': True}], passed
assert passed['calls'] == {'swept': 1, 'bounds': 0}, f'a plate at a fixed gap is cleared by one swept bound: {passed}'

# Moved 5 mm toward the strip the rod reaches into it: met where its end comes down to the strip's top, never cleared.
shift = 5 / np.sqrt(2)
met = ask(scenes, [['rod', 'strip']], {'rod': moved(-shift, shift, 3)}, {'rod': moved(-shift, shift, -60)})
out['met'] = met
event = met['events'][0]
assert ('within' in event or 'undecided' in event) and abs(event['at'] - 1.5 / 63) < 0.002, met

# A request that runs out after a finished piece is a pause with its continuation, and the next request passing it
# goes on from there: the whole leg, found not to clear, is not asked again, its first half is.
box = worker.mesh_of(BRepPrimAPI_MakeBox(1.0, 1.0, 1.0).Shape(), TopLoc_Location(), 0.01)
scenes = {'made': {'a': [box], 'b': [box], 'c': [worker.mesh_of(BRepPrimAPI_MakeBox(1.0, 1.0, 1.0).Shape(), TopLoc_Location(), 0.01)]}}
clock, legs = [0.0], []
original_time, original_bound = worker.time.time, worker.swept_bounds


def slow_bound(A, B, R, t, w, cap, **kwargs):
    # Zero is a valid conservative lower bound. It grants no clearance certificate.
    legs.append((id(B), round(float(np.linalg.norm(w)), 6), kwargs.get('budget')))
    clock[0] += cost[0]
    if clock[0] > cut[0]:
        raise worker.BoundsBudgetExpired()
    return 0.0


try:
    worker.time.time = lambda: clock[0]
    worker.swept_bounds = slow_bound
    cost, cut = [0.02], [np.inf]
    first = ask(scenes, [['a', 'b']], {'a': moved(0, 0, 100)}, {'a': moved(0, 0, 36)}, max_ms=10)
    second = ask(scenes, [['a', 'b']], {'a': moved(0, 0, 100)}, {'a': moved(0, 0, 36)}, max_ms=10, continues=[json.loads(json.dumps(first['events'][0]['continue']))])
    out['slices'] = {'first': first, 'second': second, 'legs': [length for _, length, _ in legs]}
    assert first['events'][0]['paused'] and first['events'][0]['at'] == 0.0, 'a request that runs out is a pause at the last proven point, never clearance'
    assert [length for _, length, _ in legs] == [64.0, 32.0], 'the next request goes on from what the last proved'
    assert all(budget is not None and budget <= 4096 for _, _, budget in legs), 'optional advancement must bound its triangle work'
    # One piece that does not finish within a whole request: the bounds cannot decide it, measured exactly.
    legs.clear()
    cost, cut = [0.02], [clock[0] + 0.005]
    stuck = ask(scenes, [['a', 'c']], {'a': moved(0, 0, 100)}, {'a': moved(0, 0, 36)}, max_ms=5)
    out['stuck'] = stuck
    assert stuck['events'] == [{'undecided': True, 'at': 0.0}], stuck
    # Two pairs in one request take turns: both go on, not only the first.
    legs.clear()
    cost, cut = [0.003], [np.inf]
    both = ask(scenes, [['a', 'b'], ['a', 'c']], {'a': moved(0, 0, 50)}, {'a': moved(0, 0, 0)}, max_ms=10)
    out['both'] = both
    assert {id(scenes['made']['b'][0]), id(scenes['made']['c'][0])} <= {who for who, _, _ in legs}, legs
    assert all('paused' in e for e in both['events']), both
finally:
    worker.time.time, worker.swept_bounds = original_time, original_bound

print(json.dumps(out))
