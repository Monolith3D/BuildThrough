# The distance bounds of the join checks measure only the triangle pairs that can change an answer. Here every
# answer is compared with the same measure over every triangle pair (no box, plane or block left out): a plate with
# a round hole, a pin in it and a box, at random rigid placements near one another, held still, moved along
# a leg and turned. A whole answer is the every-pair answer to the last bit, one asked against a threshold decides
# it as the every-pair answer does, a point's distance to a mesh is its least over every triangle, the block pairs
# within a limit are the pairs of the whole gap matrix, and a winding number is the one numpy's own norm and cross
# product give, to the last bit. Run by tests/server/joins_native_checks.test.ts with the CadQuery venv's Python
# (it prints one JSON line).
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts'))
import numpy as np  # noqa: E402
import joins_meshdist as md  # noqa: E402
from joins_flatten_step import mesh_of, solids_in  # noqa: E402

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut  # noqa: E402
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder  # noqa: E402
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt  # noqa: E402
from OCP.TopLoc import TopLoc_Location  # noqa: E402

DEFLECTION = 0.05   # coarse tessellations: every pair is measured here


def shapes():
    plate = BRepAlgoAPI_Cut(BRepPrimAPI_MakeBox(gp_Pnt(-20, -20, 0), 40, 40, 5).Shape(),
                            BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, -1), gp_Dir(0, 0, 1)), 3.0, 7).Shape()).Shape()
    return {
        'plate': solids_in(plate)[0],
        'pin': BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, -3), gp_Dir(0, 0, 1)), 2.98, 11).Solid(),
        'box': BRepPrimAPI_MakeBox(gp_Pnt(-4, -3, 5), 8, 6, 4).Solid(),
    }


def rotation(rng, size):
    axis = rng.normal(size=3)
    axis /= np.linalg.norm(axis)
    return md._turn_matrix(axis, rng.normal() * size)


def every_pair(A, B, R, t):
    """(lower, upper, mesh distance) over every triangle pair, B placed in A's frame by x -> R x + t."""
    tb = B.tris @ R.T + t
    lb = ub = dm = np.inf
    for i0 in range(0, len(A.tris), 64):
        i = np.repeat(np.arange(i0, min(i0 + 64, len(A.tris))), len(B.tris))
        j = np.tile(np.arange(len(B.tris)), min(64, len(A.tris) - i0))
        d = md.triangle_triangle_d(A.tris[i], tb[j])
        e = A.defl[i] + B.defl[j]
        lb, ub, dm = min(lb, float((d - e).min())), min(ub, float((d + e).min())), min(dm, float(d.min()))
    return lb, ub, dm


def every_pair_swept(A, B, R, t, w):
    """The lower bound of a straight leg over every triangle pair."""
    t0 = B.tris @ R.T + t
    t1 = t0 + w
    lb = np.inf
    for i0 in range(0, len(A.tris), 16):
        i = np.repeat(np.arange(i0, min(i0 + 16, len(A.tris))), len(B.tris))
        j = np.tile(np.arange(len(B.tris)), min(16, len(A.tris) - i0))
        pr = np.concatenate([t0[j], t1[j]], axis=1)
        d = md.triangle_faces_d(A.tris[i], pr[:, md._PRISM_INDEX, :])
        hit = np.zeros(len(i), dtype=bool)
        for v in range(3):
            hit |= md._inside_prisms(A.tris[i][:, v, :], pr)
        d[hit] = 0.0
        lb = min(lb, float((d - A.defl[i] - B.defl[j]).min()))
    return lb


def every_pair_turned(A, B, R, t, k, c, a0, a1):
    """The lower bound of a turn over every triangle pair."""
    q0, q1, half = md._turn_matrix(k, a0), md._turn_matrix(k, a1), 1.0 - np.cos(abs(a1 - a0) / 2.0)
    rel = B.tris @ R.T + t - c
    radial = rel - np.einsum('ijk,k->ij', rel, k)[:, :, None] * k
    sag = np.sqrt((radial * radial).sum(axis=2)).max(axis=1) * half
    t0, t1 = rel @ q0.T + c, rel @ q1.T + c
    lb = np.inf
    for i0 in range(0, len(A.tris), 4):
        i = np.repeat(np.arange(i0, min(i0 + 4, len(A.tris))), len(B.tris))
        j = np.tile(np.arange(len(B.tris)), min(4, len(A.tris) - i0))
        hull = np.concatenate([t0[j], t1[j]], axis=1)
        d = md.triangle_faces_d(A.tris[i], hull[:, md._HULL_INDEX, :])
        d[md._inside_hulls(A.tris[i][:, 0, :], hull)] = 0.0
        lb = min(lb, float((d - A.defl[i] - B.defl[j] - sag[j]).min()))
    return lb


def every_triangle_winding(mesh, points):
    """Generalized winding numbers over every triangle, with numpy's own norm and cross product."""
    out = np.zeros(len(points))
    for k, p in enumerate(points):
        a, b, c = mesh.tris[:, 0] - p, mesh.tris[:, 1] - p, mesh.tris[:, 2] - p
        la, lb, lc = np.linalg.norm(a, axis=1), np.linalg.norm(b, axis=1), np.linalg.norm(c, axis=1)
        num = np.einsum('ij,ij->i', a, np.cross(b, c))
        den = la * lb * lc + md._dot(a, b) * lc + md._dot(a, c) * lb + md._dot(b, c) * la
        out[k] = np.arctan2(num, den).sum() / (2 * np.pi)
    return out


def main():
    rng = np.random.default_rng(20261030)
    meshes = {k: mesh_of(v, TopLoc_Location(), DEFLECTION) for k, v in shapes().items()}
    pairs = [('plate', 'pin'), ('pin', 'plate'), ('plate', 'box'), ('box', 'pin')]
    out = {'still': 0, 'legs': 0, 'turns': 0, 'points': 0, 'windings': 0, 'blocks': 0, 'within': 0, 'differ': []}

    def differ(what, **kw):
        out['differ'].append({'what': what, **{k: (v if not isinstance(v, np.ndarray) else v.tolist()) for k, v in kw.items()}})

    for a, b in pairs:
        A, B = meshes[a], meshes[b]
        for n in range(3):
            R = rotation(rng, [0.0, 0.02, 0.3][n % 3])
            t = rng.normal(size=3) * [0.02, 0.3, 2.0][n % 3]
            whole = every_pair(A, B, R, t)
            got = md.bounds(A, B, R, t, np.inf)
            out['still'] += 1
            if got != whole:
                differ('bounds', pair=[a, b], whole=whole, got=got)
            for within in (0.0, 0.02, 0.2, whole[1], whole[0]):
                low, high, _ = md.bounds(A, B, R, t, np.inf, within=within)
                out['within'] += 1
                if (high <= within) != (whole[1] <= within) or (high > within and (low, high) != whole[:2]):
                    differ('within', pair=[a, b], within=within, whole=whole, got=[low, high])
                low, high, _ = md.bounds(A, B, R, t, np.inf, within=within, below=within, below_early=True)
                if (low <= within) != (whole[0] <= within) or (low > within and (low, high) != whole[:2]):
                    differ('below', pair=[a, b], within=within, whole=whole, got=[low, high])
            pts = B.vertices[::13] @ R.T + t
            out['windings'] += len(pts)
            if not np.array_equal(md.winding(A, pts), every_triangle_winding(A, pts)):
                differ('winding', pair=[a, b])
            for p in (B.vertices[::97] @ R.T + t):
                q = np.repeat(p[None, :], len(A.tris), axis=0)
                every = float(np.sqrt(md.point_triangle_d2(q, A.tris[:, 0], A.tris[:, 1], A.tris[:, 2]).min()))
                out['points'] += 1
                if md.point_mesh_distance(A, p) != every:
                    differ('point', pair=[a, b], point=p, every=every, got=md.point_mesh_distance(A, p))
        for n in range(2):
            R, t, w = rotation(rng, 0.2), rng.normal(size=3) * 1.5, rng.normal(size=3) * 6.0
            cap = 50.0
            whole = min(every_pair_swept(A, B, R, t, w), cap - A.dmax - B.dmax)
            got = md.swept_bounds(A, B, R, t, w, cap)
            out['legs'] += 1
            # A leg that meets (a lower bound at most 0) answers so at its first piece that does.
            if (got <= 0) != (whole <= 0) or (whole > 0 and got != whole):
                differ('swept', pair=[a, b], whole=whole, got=got)
            for limit in (0.02, 0.5, max(whole, 0.0)):
                if (md.swept_bounds(A, B, R, t, w, cap, decide=limit) > limit) != (whole > limit):
                    differ('swept decide', pair=[a, b], limit=limit, whole=whole)
        for n in range(2):
            R, t = rotation(rng, 0.2), rng.normal(size=3) * 1.5
            k = rng.normal(size=3)
            k /= np.linalg.norm(k)
            c = rng.normal(size=3) * 4.0
            a0, a1 = sorted(rng.normal(size=2) * 0.4)
            cap = 50.0
            whole = min(every_pair_turned(A, B, R, t, k, c, a0, a1), cap - A.dmax - B.dmax)
            got = md.turned_bounds(A, B, R, t, k, c, a0, a1, cap)
            out['turns'] += 1
            if (got <= 0) != (whole <= 0) or (whole > 0 and got != whole):
                differ('turned', pair=[a, b], whole=whole, got=got)
            for limit in (0.02, 0.5, max(whole, 0.0)):
                if (md.turned_bounds(A, B, R, t, k, c, a0, a1, cap, decide=limit) > limit) != (whole > limit):
                    differ('turned decide', pair=[a, b], limit=limit, whole=whole)
    # The block pairs within a limit, with their gaps, in the order of the whole gap matrix.
    for a, b in pairs:
        A, B = meshes[a], meshes[b]
        R, t = rotation(rng, 0.3), rng.normal(size=3)
        lo, hi = md._block_boxes((B.tris @ R.T + t).min(axis=1), (B.tris @ R.T + t).max(axis=1), B)
        for limit in (0.0, 0.5, 5.0, 50.0):
            g = md._gap(A.block_lo[:, None, :], A.block_hi[:, None, :], lo[None, :, :], hi[None, :, :])
            ba, bb = np.nonzero(g <= limit)
            ca, cb, cg = md._block_pairs(A.block_lo, A.block_hi, lo, hi, limit)
            # With the smallest superblocks too, so the two-level path is the one compared.
            keep, md.SUPER = md.SUPER, 2
            try:
                da, db, dg = md._block_pairs(A.block_lo, A.block_hi, lo, hi, limit)
            finally:
                md.SUPER = keep
            out['blocks'] += 1
            for x, y, z in ((ca, cb, cg), (da, db, dg)):
                if not (np.array_equal(x, ba) and np.array_equal(y, bb) and np.array_equal(z, g[ba, bb])):
                    differ('blocks', pair=[a, b], limit=limit)
    out['differ'] = out['differ'][:5]
    print(json.dumps(out))


if __name__ == '__main__':
    main()
