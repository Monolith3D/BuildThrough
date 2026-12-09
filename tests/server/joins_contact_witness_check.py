"""A small exact face witness can settle contact without refining a whole large part."""
import os
import sys
import unittest
import copy
from unittest.mock import patch
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..', 'scripts'))
import joins_flatten_step as worker  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeSphere  # noqa: E402
from OCP.TopLoc import TopLoc_Location  # noqa: E402


class ContactWitness(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.shape = BRepPrimAPI_MakeSphere(5.0).Shape()
        cls.large = cls.large_mesh(cls.shape)

    @staticmethod
    def large_mesh(shape):
        small = worker.mesh_of(shape, TopLoc_Location(), 0.2)
        repeats = max(2, 4097 // len(small.tris) + 1)
        large = worker.Mesh(small.vertices, worker.np.tile(small.triangles, (repeats, 1)),
                            worker.np.tile(small.defl, repeats))
        # Duplicate triangles keep the very same surface and conservative bands.
        large.cad_faces = getattr(small, 'cad_faces', [])
        large.triangle_faces = worker.np.tile(getattr(small, 'triangle_faces', []), repeats)
        return large

    def answer(self, gap=0.0, **extra):
        return worker.distance_bounds({'contact': {'a': [self.large], 'b': [self.large]}}, {
            'key': 'contact', 'pairs': [['a', 'b']], 'within': 0.02, 'decide': True,
            'poses': {'b': [1, 0, 0, 10 + gap, 0, 1, 0, 0, 0, 0, 1, 0]}, **extra,
        })

    def test_exact_face_contact_avoids_large_optional_refinement(self):
        self.assertGreater(len(self.large.tris), 4096)
        with patch.object(worker, 'fine_of', wraps=worker.fine_of) as refinement:
            answer = self.answer()
        self.assertEqual(answer['unresolved'], [False], 'exact touching faces certify contact')
        self.assertLessEqual(answer['ub'][0], 0.02)
        self.assertEqual(refinement.call_count, 0, 'the whole part is never refined for this witness')

    def test_a_nearby_gap_cannot_be_reported_as_contact(self):
        answer = self.answer(0.04)
        self.assertTrue(answer['unresolved'][0] or answer['lb'][0] > 0.02)
        self.assertFalse(answer['ub'][0] <= 0.02)

    def test_missing_face_provenance_stays_unresolved(self):
        with patch.object(self.large, 'cad_faces', []):
            self.assertEqual(self.answer()['unresolved'], [True])

    def test_expired_optional_work_stays_unresolved(self):
        self.assertEqual(self.answer(maxMs=0)['unresolved'], [True])

    def test_witness_uses_the_complete_rigid_placement(self):
        # This source sphere is off the origin. Its rotation and translation both
        # matter: after the pose its centre is (0, 10, 0), tangent to a.
        b = self.large_mesh(BRepPrimAPI_MakeSphere(worker.gp_Pnt(5, 0, 0), 5.0).Shape())
        answer = worker.distance_bounds({'rigid': {'a': [self.large], 'b': [b]}}, {
            'key': 'rigid', 'pairs': [['a', 'b']], 'within': 0.02, 'decide': True,
            'poses': {'b': [0, -1, 0, 0, 1, 0, 0, 5, 0, 0, 1, 0]},
        })
        self.assertEqual(answer['unresolved'], [False])
        self.assertLessEqual(answer['ub'][0], 0.02)

    def test_an_unavailable_exact_witness_remains_unknown(self):
        with patch.object(worker, 'BRepExtrema_DistShapeShape', side_effect=RuntimeError('native failure'), create=True):
            self.assertEqual(self.answer()['unresolved'], [True])

    def test_an_unsuccessful_witness_has_a_small_face_budget(self):
        bodies = [copy.copy(self.large) for _ in range(16)]
        with patch.object(worker, 'BRepExtrema_DistShapeShape', create=True) as native:
            native.return_value.IsDone.return_value = True
            native.return_value.NbSolution.return_value = 1
            native.return_value.Value.return_value = 1.0  # no within-threshold witness
            answer = worker.distance_bounds({'many': {'a': bodies, 'b': [self.large]}}, {
                'key': 'many', 'pairs': [['a', 'b']], 'within': 0.02, 'decide': True,
                'poses': {'b': [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0]},
            })
        self.assertEqual(answer['unresolved'], [True])
        self.assertLessEqual(native.call_count, 8, 'no whole-part face enumeration')


if __name__ == '__main__':
    unittest.main()
