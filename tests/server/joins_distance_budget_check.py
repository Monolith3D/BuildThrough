"""An expensive optional bounds read yields no contact or clearance when its budget runs out."""
import json
import os
import sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import joins_flatten_step as worker  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox  # noqa: E402
from OCP.TopLoc import TopLoc_Location  # noqa: E402

mesh = worker.mesh_of(BRepPrimAPI_MakeBox(1.0,1.0,1.0).Shape(),TopLoc_Location(),0.01)
scenes = {'made':{'a':[mesh]*7,'b':[mesh]}}
clock, calls = [0.0], []
old_time, old_bound = worker.time.time, worker.mesh_bounds


def slow_bound(*_args, **_kwargs):
    calls.append(1)
    clock[0] += 0.02
    return 1.0, 2.0, 1.5


try:
    worker.time.time = lambda:clock[0]
    worker.mesh_bounds = slow_bound
    result = worker.distance_bounds(scenes,{'key':'made','pairs':[['a','b']], 'maxMs':10})
finally:
    worker.time.time, worker.mesh_bounds = old_time, old_bound
print(json.dumps({'answer':result,'calls':len(calls)}))
assert len(calls) <= 1, 'a budget must stop further expensive component bounds'
assert result.get('unresolved') == [True], 'spent optional work proves neither clearance nor contact'
assert result['overlap'] == [False]

# A completed ordinary bound still gives its original certificate.
normal = worker.distance_bounds({'made':{'a':[mesh],'b':[mesh]}},
                               {'key':'made','pairs':[['a','b']],
                                'poses':{'b':[1,0,0,4,0,1,0,0,0,0,1,0]}})
assert normal['unresolved'] == [False]
assert normal['lb'][0] <= 3.0 <= normal['ub'][0]
assert normal['lb'][0] > 2.9
try:
    worker.mesh_bounds(mesh,mesh,worker.np.eye(3),worker.np.zeros(3),deadline=worker.time.time()-1)
except worker.BoundsBudgetExpired:
    pass
else:
    raise AssertionError('triangle refinement must check its own deadline')

# An advancement's point refinement obeys the same budget, before remeshing or another bound.
clock[0] = 0.0
calls.clear()
old_time, old_bound, old_swept = worker.time.time, worker.mesh_bounds, worker.swept_bounds
old_fine = worker.fine_of
try:
    worker.time.time = lambda:clock[0]
    worker.mesh_bounds = slow_bound
    worker.swept_bounds = lambda *_args, **_kwargs:0.0
    worker.fine_of = lambda _key,_occ,coarse:coarse
    advanced = worker.distance_advance({'made':{'a':[mesh],'b':[mesh]}},
                                      {'key':'made','pairs':[['a','b']],'starts':[0.0],
                                       'from':{'a':[1,0,0,0,0,1,0,0,0,0,1,100]},
                                       'to':{'a':[1,0,0,0,0,1,0,0,0,0,1,36]},
                                       'touch':0.02,'cap':5,'maxMs':10,'minLength':100})
    assert len(calls) == 1, 'point refinement must not overrun its budget inside advancement'
    first_event = advanced['events'][0]
    assert first_event.get('paused') is True and first_event.get('at') == 0.0 and 'continue' in first_event, advanced
    clock[0] = 0.0
    calls.clear()
    resumed = worker.distance_advance({'made':{'a':[mesh],'b':[mesh]}},
                                     {'key':'made','pairs':[['a','b']],'starts':[0.0],
                                      'continues':[first_event['continue']],
                                      'from':{'a':[1,0,0,0,0,1,0,0,0,0,1,100]},
                                      'to':{'a':[1,0,0,0,0,1,0,0,0,0,1,36]},
                                      'touch':0.02,'cap':5,'maxMs':10,'minLength':100})
finally:
    worker.time.time, worker.mesh_bounds, worker.swept_bounds = old_time, old_bound, old_swept
    worker.fine_of = old_fine
assert len(calls) == 1, 'resumed point refinement must not overrun its budget either'
assert resumed['events'] == [{'undecided':True,'at':0.0}], resumed

# Coincident copies keep the same solid but stress broad-phase candidate construction.
# The guard fails before any large candidate allocation on the old implementation.
dense = worker.Mesh(mesh.vertices,worker.np.tile(mesh.triangles,(12000,1)),worker.np.tile(mesh.defl,12000))
old_broadcast = worker.np.broadcast_to
large = []


def bounded_broadcast(array,shape,*args,**kwargs):
    if len(shape)==3 and shape[1:]==(16,16) and worker.np.prod(shape)>1_000_000:
        large.append(tuple(shape))
        raise AssertionError('optional bounds materialized an unbounded candidate array')
    return old_broadcast(array,shape,*args,**kwargs)


try:
    worker.np.broadcast_to=bounded_broadcast
    bounded=worker.distance_bounds({'dense':{'a':[dense],'b':[dense]}},
                                   {'key':'dense','pairs':[['a','b']],'maxMs':15000})
finally:
    worker.np.broadcast_to=old_broadcast
assert not large,large
assert bounded['unresolved']==[True],bounded
assert bounded['overlap']==[False]
