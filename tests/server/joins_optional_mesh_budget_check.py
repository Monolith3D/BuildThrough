"""Large optional work stays unresolved; small and already cached certificates still work."""
import os
import sys
import unittest
from unittest.mock import patch
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import joins_flatten_step as worker  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeSphere  # noqa: E402
from OCP.TopLoc import TopLoc_Location  # noqa: E402


class OptionalWork(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.shape=BRepPrimAPI_MakeBox(1.0,1.0,1.0).Shape()
        cls.mesh=worker.mesh_of(cls.shape,TopLoc_Location(),0.01)
        # Repeated faces preserve the surface and its valid conservative bounds.
        cls.large=worker.Mesh(cls.mesh.vertices,worker.np.tile(cls.mesh.triangles,(500,1)),
                              worker.np.full(len(cls.mesh.triangles)*500,2.0))
        cls.sphere=worker.mesh_of(BRepPrimAPI_MakeSphere(5.0).Shape(),TopLoc_Location(),0.005)

    def setUp(self):
        self.key='optional-work-'+self._testMethodName

    def tearDown(self):
        for table in [worker.FINE,worker.SOLIDS]:
            for k in list(table):
                if k[0]==self.key:del table[k]

    def request(self,**extra):
        return {'key':self.key,'pairs':[['a','b']],'maxMs':15000,**extra}

    def test_large_uncached_fine_mesh_is_not_built_in_optional_work(self):
        self.assertGreater(len(self.large.tris),4096)
        for name in ['a','b']:worker.SOLIDS[(self.key,name)]=[(self.shape,TopLoc_Location())]
        with patch.object(worker,'mesh_of',return_value=self.large)as refined:
            answer=worker.distance_bounds({self.key:{'a':[self.large],'b':[self.large]}},
                self.request(poses={'b':[1,0,0,0,0,1,0,0,0,0,1,4]},within=0.2,decide=True))
        self.assertEqual(refined.call_count,0,'a large new tessellation cannot be interrupted by the request budget')
        self.assertEqual(answer['unresolved'],[True])

    def test_cached_fine_mesh_keeps_its_certificate(self):
        for name in ['a','b']:worker.FINE[(self.key,name)]=[self.mesh]
        answer=worker.distance_bounds({self.key:{'a':[self.large],'b':[self.large]}},
            self.request(poses={'b':[1,0,0,0,0,1,0,0,0,0,1,4]},within=0.2,decide=True))
        self.assertEqual(answer['unresolved'],[False])
        self.assertGreater(answer['lb'][0],2.9)

    def test_large_optional_overlap_witness_yields(self):
        self.assertGreater(2*len(self.sphere.tris)*len(self.sphere.vertices),1_000_000)
        with patch.object(worker,'mesh_bounds',return_value=(0.0,1.0,0.0)),patch.object(worker,'mesh_overlap',return_value=False)as witness:
            answer=worker.distance_bounds({self.key:{'a':[self.sphere],'b':[self.sphere]}},self.request())
        self.assertEqual(witness.call_count,0,'do not begin an oversized containment witness in optional work')
        self.assertEqual(answer['unresolved'],[True])

    def test_small_overlap_witness_still_certifies(self):
        answer=worker.distance_bounds({self.key:{'a':[self.mesh],'b':[self.mesh]}},
            self.request(poses={'b':[1,0,0,0.5,0,1,0,0.5,0,0,1,0.5]}))
        self.assertEqual(answer['unresolved'],[False])
        self.assertEqual(answer['overlap'],[True])


if __name__=='__main__':unittest.main()
