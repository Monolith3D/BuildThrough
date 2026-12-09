# Distances between tessellated solids for the join checks, exact for the tessellations and vectorized.
#
# A solid's tessellation has its vertices on the solid's surface, and each face's triangles lie within
# that face's deflection of it (zero for a plane bounded by lines). So for any two solids, with d_ij the
# distance between triangle i of one and triangle j of the other and e_i, e_j their faces' deflections:
#
#   min over i, j of (d_ij - e_i - e_j)  <=  the solids' distance  <=  min over i, j of (d_ij + e_i + e_j)
#
# The lower bound proves a pair apart (a sweep advances by it), the upper bound proves it in contact. Only
# a pair the two bounds leave undecided needs an exact B-rep distance. A vertex of one solid that lies
# inside the other's tessellation farther from it than that tessellation's deflection is inside the other
# solid: the two overlap, without any exact distance.
import time

import numpy as np
from scipy.spatial import cKDTree

EPS = 1e-12
# A pair left out because it is farther than what it could change is left out only this much beyond (mm): far above
# the rounding of the distances computed here, so what is left out could not have changed an answer.
MARGIN = 1e-7
FIRST_PIECE = 64   # the triangle pairs of a batch measured first (nearest first), then four times as many each time


class BoundsBudgetExpired(Exception):
    """Optional refinement ran out of time; its caller must ask an exact probe."""


def check_bounds_deadline(deadline):
    if deadline is not None and time.time() >= deadline:
        raise BoundsBudgetExpired()


def _dot(a, b):
    return np.einsum('ij,ij->i', a, b)


def point_triangle_d2(p, a, b, c):
    """Squared distances from points p to triangles abc (all K x 3), by the closest point on each triangle."""
    ab, ac, ap = b - a, c - a, p - a
    d1, d2 = _dot(ab, ap), _dot(ac, ap)
    bp = p - b
    d3, d4 = _dot(ab, bp), _dot(ac, bp)
    cp = p - c
    d5, d6 = _dot(ab, cp), _dot(ac, cp)
    vc = d1 * d4 - d3 * d2
    vb = d5 * d2 - d1 * d6
    va = d3 * d6 - d5 * d4
    out = np.full(len(p), np.inf)
    done = np.zeros(len(p), dtype=bool)

    def put(mask, q):
        m = mask & ~done
        if m.any():
            diff = p[m] - q[m]
            out[m] = np.einsum('ij,ij->i', diff, diff)
            done[m] = True

    with np.errstate(divide='ignore', invalid='ignore', over='ignore'):
        put((d1 <= 0) & (d2 <= 0), a)
        put((d3 >= 0) & (d4 <= d3), b)
        v = np.nan_to_num(d1 / (d1 - d3))
        put((vc <= 0) & (d1 >= 0) & (d3 <= 0), a + v[:, None] * ab)
        put((d6 >= 0) & (d5 <= d6), c)
        w = np.nan_to_num(d2 / (d2 - d6))
        put((vb <= 0) & (d2 >= 0) & (d6 <= 0), a + w[:, None] * ac)
        w2 = np.nan_to_num((d4 - d3) / ((d4 - d3) + (d5 - d6)))
        put((va <= 0) & ((d4 - d3) >= 0) & ((d5 - d6) >= 0), b + w2[:, None] * (c - b))
        denom = va + vb + vc
        vv = np.nan_to_num(vb / denom)
        ww = np.nan_to_num(vc / denom)
        put(~done, a + vv[:, None] * ab + ww[:, None] * ac)
    # A degenerate triangle (no area) may answer nonsense here: its edges answer for it.
    out[~np.isfinite(out)] = np.inf
    return out


def segment_segment_d2(p1, q1, p2, q2):
    """Squared distances between segments p1q1 and p2q2 (K x 3), by their closest points."""
    d1, d2, r = q1 - p1, q2 - p2, p1 - p2
    a, e, f = _dot(d1, d1), _dot(d2, d2), _dot(d2, r)
    c, b = _dot(d1, r), _dot(d1, d2)
    s = np.zeros(len(p1))
    t = np.zeros(len(p1))
    small_a, small_e = a <= EPS, e <= EPS
    with np.errstate(divide='ignore', invalid='ignore', over='ignore'):
        m = small_a & ~small_e
        t[m] = np.clip(f[m] / e[m], 0, 1)
        m = ~small_a & small_e
        s[m] = np.clip(-c[m] / a[m], 0, 1)
        g = ~small_a & ~small_e
        denom = a * e - b * b
        sg = np.where(denom > EPS * np.maximum(a * e, 1.0), np.clip((b * f - c * e) / denom, 0, 1), 0.0)
        tg = (b * sg + f) / e
        sg = np.where(tg < 0, np.clip(-c / a, 0, 1), np.where(tg > 1, np.clip((b - c) / a, 0, 1), sg))
        tg = np.clip(tg, 0, 1)
    s[g] = np.nan_to_num(sg[g])
    t[g] = np.nan_to_num(tg[g])
    diff = (p1 + s[:, None] * d1) - (p2 + t[:, None] * d2)
    return _dot(diff, diff)


def segment_crosses_triangle(p, q, a, b, c):
    """Whether segments pq cross triangles abc (K x 3)."""
    d = q - p
    e1, e2 = b - a, c - a
    h = np.cross(d, e2)
    det = _dot(e1, h)
    ok = np.abs(det) > 1e-14
    with np.errstate(divide='ignore', invalid='ignore', over='ignore'):
        inv = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0)
        s = p - a
        u = inv * _dot(s, h)
        qv = np.cross(s, e1)
        v = inv * _dot(d, qv)
        t = inv * _dot(e2, qv)
    return ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t >= 0) & (t <= 1)


def triangle_triangle_d(t1, t2):
    """Distances between triangles t1[k] and t2[k] (K x 3 x 3), 0 where they cross: the least of each
    vertex to the other triangle and each edge to each edge, the six vertex and nine edge cases stacked
    into one computation each (few large array operations rather than many small ones)."""
    k = len(t1)
    if not k:
        return np.zeros(0)
    nxt = (1, 2, 0)
    # Vertices of each against the other triangle: 6 K rows.
    p = np.concatenate([t1[:, 0], t1[:, 1], t1[:, 2], t2[:, 0], t2[:, 1], t2[:, 2]])
    tri = np.concatenate([t2, t2, t2, t1, t1, t1])
    best = point_triangle_d2(p, tri[:, 0], tri[:, 1], tri[:, 2]).reshape(6, k).min(axis=0)
    # Each edge of one against each edge of the other: 9 K rows.
    e1p = np.concatenate([t1[:, i] for i in range(3) for _ in range(3)])
    e1q = np.concatenate([t1[:, nxt[i]] for i in range(3) for _ in range(3)])
    e2p = np.concatenate([t2[:, j] for _ in range(3) for j in range(3)])
    e2q = np.concatenate([t2[:, nxt[j]] for _ in range(3) for j in range(3)])
    best = np.minimum(best, segment_segment_d2(e1p, e1q, e2p, e2q).reshape(9, k).min(axis=0))
    # An edge of one through the other: 6 K rows.
    sp = np.concatenate([t1[:, 0], t1[:, 1], t1[:, 2], t2[:, 0], t2[:, 1], t2[:, 2]])
    sq = np.concatenate([t1[:, 1], t1[:, 2], t1[:, 0], t2[:, 1], t2[:, 2], t2[:, 0]])
    cross = segment_crosses_triangle(sp, sq, tri[:, 0], tri[:, 1], tri[:, 2]).reshape(6, k).any(axis=0)
    d = np.sqrt(np.maximum(best, 0.0))
    d[cross] = 0.0
    return d


def triangle_faces_d(t1, faces):
    """Per k, the least distance of triangle t1[k] to the triangles faces[k, f] (K x F x 3 x 3), in one
    computation."""
    k, f = faces.shape[0], faces.shape[1]
    if not k:
        return np.zeros(0)
    rep_t1 = np.broadcast_to(t1[:, None], (k, f, 3, 3)).reshape(k * f, 3, 3)
    return triangle_triangle_d(rep_t1, faces.reshape(k * f, 3, 3)).reshape(k, f).min(axis=1)


class Mesh:
    """A solid's tessellation in one frame: its triangles (outward), each with its face's deflection."""

    def __init__(self, vertices, triangles, deflections):
        self.vertices = np.ascontiguousarray(vertices, dtype=np.float64).reshape(-1, 3)
        self.triangles = np.ascontiguousarray(triangles, dtype=np.int64).reshape(-1, 3)
        self.tris = self.vertices[self.triangles]
        self.defl = np.ascontiguousarray(deflections, dtype=np.float64).reshape(-1)
        self.lo = self.tris.min(axis=1)
        self.hi = self.tris.max(axis=1)
        self.box = (self.vertices.min(axis=0), self.vertices.max(axis=0))
        self.centroids = self.tris.mean(axis=1)
        self.points = np.vstack([self.vertices, self.centroids])
        self.tree = cKDTree(self.points)
        self.centre_tree = cKDTree(self.centroids) if len(self.centroids) else None
        self.dmax = float(self.defl.max()) if len(self.defl) else 0.0
        n = np.cross(self.tris[:, 1] - self.tris[:, 0], self.tris[:, 2] - self.tris[:, 0]) if len(self.tris) else np.zeros((0, 3))
        size = np.linalg.norm(n, axis=1) if len(n) else np.zeros(0)
        self.normal = np.where((size > 1e-15)[:, None], n / np.maximum(size, 1e-300)[:, None], 0.0)
        self.offset = np.einsum('ij,ij->i', self.normal, self.tris[:, 0]) if len(n) else np.zeros(0)
        self.order, self.starts, self.padded = _blocks(self.lo, self.hi)
        self.block_lo, self.block_hi = _block_boxes(self.lo, self.hi, self)
        # Each block's bounding sphere in the solid's own frame, for placing blocks before triangles.
        self.block_c = (self.block_lo + self.block_hi) / 2
        if len(self.padded):
            ok = self.padded >= 0
            v = self.tris[np.where(ok, self.padded, 0)]                       # (blocks, BLOCK, 3, 3)
            r = np.sqrt(((v - self.block_c[:, None, None, :]) ** 2).sum(axis=3)).max(axis=2)
            self.block_r = np.where(ok, r, 0.0).max(axis=1)
        else:
            self.block_r = np.zeros(0)


BLOCK = 64


def _spread(v):
    """The bits of 10-bit integers spread three apart (for a Z-order code)."""
    v = v.astype(np.int64) & 0x3FF
    v = (v | (v << 16)) & 0x030000FF
    v = (v | (v << 8)) & 0x0300F00F
    v = (v | (v << 4)) & 0x030C30C3
    v = (v | (v << 2)) & 0x09249249
    return v


def _blocks(lo, hi):
    """Triangles in the Z-order of their centres, cut into blocks of BLOCK: (order, block starts, and per
    block its triangle indices padded with -1)."""
    n = len(lo)
    if not n:
        return np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64), np.zeros((0, BLOCK), dtype=np.int64)
    c = (lo + hi) / 2
    span = np.maximum(c.max(axis=0) - c.min(axis=0), 1e-9)
    q = np.floor((c - c.min(axis=0)) / span * 1023).astype(np.int64)
    code = _spread(q[:, 0]) | (_spread(q[:, 1]) << 1) | (_spread(q[:, 2]) << 2)
    order = np.argsort(code, kind='stable')
    starts = np.arange(0, n, BLOCK)
    padded = np.full((len(starts) * BLOCK,), -1, dtype=np.int64)
    padded[:n] = order
    return order, starts, padded.reshape(-1, BLOCK)


def _block_boxes(lo, hi, mesh):
    """Each block's box, from its triangles' boxes (in whatever frame they are given)."""
    if not len(mesh.order):
        return np.zeros((0, 3)), np.zeros((0, 3))
    return np.minimum.reduceat(lo[mesh.order], mesh.starts, axis=0), np.maximum.reduceat(hi[mesh.order], mesh.starts, axis=0)


def _gap(lo1, hi1, lo2, hi2):
    g = np.maximum(np.maximum(lo1 - hi2, lo2 - hi1), 0.0)
    return np.sqrt((g * g).sum(axis=-1))


def _axes_gap(tris, lo, hi):
    """A lower bound of the distance between triangles (... x 3 x 3) and boxes (lo, hi: ... x 3): their separation
    along the triangle's normal and along each edge crossed with each box axis, the separating axes of a triangle
    and a box besides the box's own (which the gap of the boxes covers). A projection never lengthens a distance,
    so a large triangle across a box's corner (a plate's face around a hole) is told apart from a box in the hole."""
    edges = np.roll(tris, -1, axis=-2) - tris
    axes = np.concatenate([np.cross(edges[..., 0, :], edges[..., 1, :])[..., None, :],
                           np.cross(edges[..., :, None, :], np.eye(3)).reshape(edges.shape[:-2] + (9, 3))], axis=-2)
    size = np.sqrt((axes * axes).sum(axis=-1))
    proj = np.einsum('...vd,...ad->...av', tris, axes)
    centre = np.einsum('...d,...ad->...a', (lo + hi) / 2, axes)
    reach = np.einsum('...d,...ad->...a', (hi - lo) / 2, np.abs(axes))
    with np.errstate(divide='ignore', invalid='ignore'):
        gap = np.maximum(proj.min(axis=-1) - centre - reach, centre - reach - proj.max(axis=-1)) / size
    return np.where(size > 1e-12, np.nan_to_num(gap, nan=0.0, posinf=0.0, neginf=0.0), 0.0).max(axis=-1)


def _beyond_plane(A, i, points, limit):
    """Whether all of the points (K x P x 3) lie on one side of triangle i's plane of A, farther than the limit
    (per candidate): then the candidate is farther apart than the limit. A degenerate triangle never is."""
    h = np.einsum('kpj,kj->kp', points, A.normal[i]) - A.offset[i][:, None]
    flat = ~A.normal[i].any(axis=1)
    return ~flat & ((h.min(axis=1) > limit) | (h.max(axis=1) < -limit))


# Blocks are gathered SUPER at a time (consecutive in Z-order, so near one another) into larger boxes: two
# large boxes farther apart than a limit hold no pair of blocks within it, so their blocks are never compared.
SUPER = 16
CHUNK = 4096   # the most block pairs whose triangles are sorted out at once (the first few, nearest first, far fewer)


def _block_pairs(alo, ahi, blo, bhi, limit, deadline=None):
    """Every pair of blocks (a of the first boxes, b of the second) whose boxes are within the limit, in the order
    of a then b, with its gap: the pairs and gaps of the whole gap matrix, without making it for blocks of large
    boxes farther apart than the limit."""
    check_bounds_deadline(deadline)
    na, nb = len(alo), len(blo)
    if na * nb <= SUPER * SUPER * 64:
        g = _gap(alo[:, None, :], ahi[:, None, :], blo[None, :, :], bhi[None, :, :])
        ba, bb = np.nonzero(g <= limit)
        return ba, bb, g[ba, bb]
    sa, sb = np.arange(0, na, SUPER), np.arange(0, nb, SUPER)
    if deadline is not None and len(sa) * len(sb) > 1_000_000:
        raise BoundsBudgetExpired()
    sg = _gap(np.minimum.reduceat(alo, sa, axis=0)[:, None, :], np.maximum.reduceat(ahi, sa, axis=0)[:, None, :],
              np.minimum.reduceat(blo, sb, axis=0)[None, :, :], np.maximum.reduceat(bhi, sb, axis=0)[None, :, :])
    pa, pb = np.nonzero(sg <= limit)
    check_bounds_deadline(deadline)
    if deadline is not None and len(pa) * SUPER * SUPER > 1_000_000:
        raise BoundsBudgetExpired()
    step = np.arange(SUPER)
    ca = np.broadcast_to((pa[:, None] * SUPER + step)[:, :, None], (len(pa), SUPER, SUPER)).reshape(-1)
    cb = np.broadcast_to((pb[:, None] * SUPER + step)[:, None, :], (len(pb), SUPER, SUPER)).reshape(-1)
    real = (ca < na) & (cb < nb)
    ca, cb = ca[real], cb[real]
    g = _gap(alo[ca], ahi[ca], blo[cb], bhi[cb])
    near = g <= limit
    ca, cb, g = ca[near], cb[near], g[near]
    order = np.lexsort((cb, ca))
    return ca[order], cb[order], g[order]


def _near_blocks_of(A, B, lo, hi, limit, deadline=None):
    """B's triangles in the blocks whose boxes (lo, hi, A's frame) come within the limit of one of A's blocks."""
    _, bb, _ = _block_pairs(A.block_lo, A.block_hi, lo, hi, limit, deadline=deadline)
    near = np.unique(bb)
    j = B.padded[near].reshape(-1)
    return j[j >= 0]


def _reach(own, other, padded, lo, hi, tris, olo, ohi, slo, shi, lim):
    """Per block pair (own block, other block), which of the own block's triangles come within lim of the other
    block: by their boxes (lo, hi against olo, ohi) and, with tris, along the separating axes (against slo, shi).
    Each is asked first of the other block's group (SUPER blocks consecutive in Z-order), so a triangle no group
    comes near is never asked of the group's blocks."""
    def near(i, k, lo2, hi2, slo2, shi2):
        ok = (i >= 0) & (_gap(lo[i], hi[i], lo2[k][:, None, :], hi2[k][:, None, :]) <= lim)
        if tris is not None and ok.any():
            at = np.nonzero(ok)
            ok[at] = _axes_gap(tris[i[at]], slo2[k[at[0]]], shi2[k[at[0]]]) <= lim
        return ok
    starts = np.arange(0, len(olo), SUPER)
    groups = [f.reduceat(x, starts, axis=0) for f, x in ((np.minimum, olo), (np.maximum, ohi), (np.minimum, slo), (np.maximum, shi))]
    asked, at = np.unique(own * len(starts) + other // SUPER, return_inverse=True)
    first = near(padded[asked // len(starts)], asked % len(starts), *groups)
    return near(np.where(first[at.reshape(-1)], padded[own], -1), other, olo, ohi, slo, shi)


def _near_batches(A, B, blo, bhi, limit, batch=24, deadline=None, placed=None, w=None):
    """Batches of the triangle pairs (i of A, j of B) whose boxes are within the limit, nearest blocks first.
    A's triangles are in its own frame, B's boxes (blo, bhi) in A's frame. `limit` is a function, asked
    again before each batch: a caller that learns a smaller one prunes what is left. Each batch is
    (i, j, box gap), sorted by the gap. A triangle is left out also when it is farther than the limit from the
    other side's block along a separating axis: A's triangles from B's boxes, and B's triangles (`placed`, in A's
    frame, moved along w) from A's block boxes moved back along w, as B's triangle along w meets A's block only
    where it meets that at its start."""
    check_bounds_deadline(deadline)
    if not len(A.lo) or not len(blo):
        return
    b_lo, b_hi = _block_boxes(blo, bhi, B)
    ba, bb, bg = _block_pairs(A.block_lo, A.block_hi, b_lo, b_hi, limit(), deadline=deadline)
    order = np.argsort(bg, kind='stable')
    ba, bb, bg = ba[order], bb[order], bg[order]
    back = np.zeros(3) if w is None else -w
    k, size = 0, 2
    while k < len(ba):
        check_bounds_deadline(deadline)
        lim = limit()
        if bg[k] > lim:
            return
        piece = slice(k, k + size)
        keep = bg[piece] <= lim
        k += size
        size = min(CHUNK, size * 3)
        sa, sb = ba[piece][keep], bb[piece][keep]
        # Each side's triangles near the other side's block, the side with fewer blocks here first: a pair none of
        # its triangles reach is not asked of the other.
        sides = [lambda: _reach(sa, sb, A.padded, A.lo, A.hi, A.tris, b_lo, b_hi, b_lo, b_hi, lim),
                 lambda: _reach(sb, sa, B.padded, blo, bhi, placed, A.block_lo, A.block_hi, A.block_lo + np.minimum(back, 0.0), A.block_hi + np.maximum(back, 0.0), lim)]
        ok = [None, None]
        for side in sorted((0, 1), key=lambda q: len(np.unique((sa, sb)[q]))):
            ok[side] = sides[side]()
            alive = ok[side].any(axis=1)
            sa, sb, ok = sa[alive], sb[alive], [x if x is None else x[alive] for x in ok]
        for q in range(0, len(sa), batch):
            check_bounds_deadline(deadline)
            n, x, y = np.nonzero(ok[0][q:q + batch][:, :, None] & ok[1][q:q + batch][:, None, :])
            if not len(n):
                continue
            i, j = A.padded[sa[q:q + batch]][n, x], B.padded[sb[q:q + batch]][n, y]
            gg = _gap(A.lo[i], A.hi[i], blo[j], bhi[j])
            near = gg <= limit()
            i, j, gg = i[near], j[near], gg[near]
            if not len(i):
                continue
            o = np.argsort(gg, kind='stable')
            yield i[o], j[o], gg[o]


def bounds(A, B, R, t, cap=np.inf, within=None, below=None, below_early=False, deadline=None):
    """(lower, upper, mesh distance) of the distance between the solids of A and B, B placed in A's frame by
    x -> R x + t. A pair farther apart than `cap` answers a lower bound of cap less the deflections.

    The triangle pairs are taken nearest blocks first, and the upper bound found so far limits the rest.
    With within (a threshold), an answer whose upper bound is within it returns at once (its lower bound
    then 0, still a bound). With below, an answer whose lower bound is at most it returns at once too (the
    lower bound then is the least found so far, at most `below`, the upper bound the least so far): for a caller
    that only asks whether the lower bound is that low. Any other answer is the whole one. The lower bound is
    read against `below` where each batch of blocks ends, so the upper bound is the batch's too, unless
    below_early asks for it after every piece (for a caller that reads only the lower bound)."""
    check_bounds_deadline(deadline)
    if not len(A.tris) or not len(B.tris):
        return 0.0, np.inf, np.inf
    dsum = A.dmax + B.dmax
    state = {'ub': np.inf, 'limit': cap}
    lb, dm = np.inf, np.inf
    # B's blocks placed by their spheres: only the triangles of blocks within the cap are placed.
    cb, rb = B.block_c @ R.T + t, B.block_r[:, None]
    sel = _near_blocks_of(A, B, cb - rb, cb + rb, cap, deadline=deadline)
    tb = np.empty_like(B.tris)
    tb[sel] = B.tris[sel] @ R.T + t
    blo, bhi = np.full((len(B.tris), 3), np.inf), np.full((len(B.tris), 3), -np.inf)
    blo[sel], bhi[sel] = tb[sel].min(axis=1), tb[sel].max(axis=1)
    for bi, bj, bgg in _near_batches(A, B, blo, bhi, lambda: state['limit'], deadline=deadline, placed=tb):
        check_bounds_deadline(deadline)
        # A batch is measured nearest pairs first, a few at a time: each piece's upper bound prunes the rest of the
        # batch, and an answer within `within` returns as soon as it is (its bounds then those found so far).
        k, size = 0, FIRST_PIECE
        while k < len(bi):
            check_bounds_deadline(deadline)
            i, j, gg = bi[k:k + size], bj[k:k + size], bgg[k:k + size]
            k += size
            size = min(size * 4, 4096)
            lim = state['limit']
            if np.isfinite(state['ub']):
                # A pair farther than the upper bound found so far by more than its own deflections can lower
                # neither bound nor the mesh distance (only its own faces' deflections widen it, not the largest).
                lim = np.minimum(lim, state['ub'] + A.defl[i] + B.defl[j] + MARGIN)
                keep = gg <= lim
                i, j, lim = i[keep], j[keep], lim[keep]
                if not len(i):
                    continue
            near = ~_beyond_plane(A, i, tb[j], lim)
            i, j = i[near], j[near]
            if not len(i):
                continue
            d = triangle_triangle_d(A.tris[i], tb[j])
            e = A.defl[i] + B.defl[j]
            dm = min(dm, float(d.min()))
            lb = min(lb, float((d - e).min()))
            state['ub'] = min(state['ub'], float((d + e).min()))
            state['limit'] = min(cap, state['ub'] + dsum)
            if within is not None and state['ub'] <= within:
                return min(lb, 0.0), state['ub'], dm
            if below is not None and below_early and lb <= below:
                return lb, state['ub'], dm
        if below is not None and lb <= below:
            return lb, state['ub'], dm
    # Every pair left out is farther than the limit, so at least the limit less the deflections apart.
    return min(lb, state['limit'] - dsum), state['ub'], dm


def winding(mesh, points):
    """Generalized winding numbers of points with respect to a closed triangle mesh (about 1 inside, 0 outside)."""
    out = np.zeros(len(points))
    # Each corner of every triangle in an array of its own, kept with the mesh (the same values as tris[:, k]).
    if getattr(mesh, 'corners', None) is None:
        mesh.corners = tuple(np.ascontiguousarray(mesh.tris[:, k]) for k in range(3))
    a0, b0, c0 = mesh.corners
    # The corners relative to each point, in arrays made once (the same differences as a0 - p).
    a, b, c, bc = np.empty_like(a0), np.empty_like(b0), np.empty_like(c0), np.empty_like(a0)
    for k, p in enumerate(points):
        np.subtract(a0, p, out=a)
        np.subtract(b0, p, out=b)
        np.subtract(c0, p, out=c)
        # The lengths and the cross product as np.linalg.norm and np.cross make them, element by element.
        la, lb, lc = np.sqrt(np.add.reduce(a * a, axis=1)), np.sqrt(np.add.reduce(b * b, axis=1)), np.sqrt(np.add.reduce(c * c, axis=1))
        bc[:, 0] = b[:, 1] * c[:, 2] - b[:, 2] * c[:, 1]
        bc[:, 1] = b[:, 2] * c[:, 0] - b[:, 0] * c[:, 2]
        bc[:, 2] = b[:, 0] * c[:, 1] - b[:, 1] * c[:, 0]
        num = np.einsum('ij,ij->i', a, bc)
        den = la * lb * lc + _dot(a, b) * lc + _dot(a, c) * lb + _dot(b, c) * la
        out[k] = np.arctan2(num, den).sum() / (2 * np.pi)
    return out


def point_mesh_distance(mesh, p):
    """The distance from one point to a mesh: the least over its triangles. The nearest triangle centre is on the
    mesh, so no triangle whose box is farther than it can be the nearest: only the others are measured, each as it
    is measured among all of them."""
    n = len(mesh.tris)
    if mesh.centre_tree is not None and len(mesh.order):
        near, _ = mesh.centre_tree.query(p, k=1)
        lim = float(near) + MARGIN
        g = _gap(mesh.block_lo, mesh.block_hi, p[None, :], p[None, :])
        idx = mesh.padded[np.nonzero(g <= lim)[0]].reshape(-1)
        idx = idx[idx >= 0]
        idx = idx[_gap(mesh.lo[idx], mesh.hi[idx], p[None, :], p[None, :]) <= lim]
        if len(idx):
            q = np.repeat(p[None, :], len(idx), axis=0)
            t = mesh.tris[idx]
            d2 = point_triangle_d2(q, t[:, 0], t[:, 1], t[:, 2]).min()
            if np.sqrt(d2) <= lim:
                return float(np.sqrt(d2))
    q = np.repeat(p[None, :], n, axis=0)
    return float(np.sqrt(point_triangle_d2(q, mesh.tris[:, 0], mesh.tris[:, 1], mesh.tris[:, 2]).min()))


def _inside(A, pts, tries=8, deadline=None):
    """Whether some point is inside A's solid: inside its tessellation and farther from it than its deflection."""
    check_bounds_deadline(deadline)
    if not len(pts) or A.centre_tree is None:
        return False
    lo, hi = A.box
    pts = pts[np.all((pts >= lo) & (pts <= hi), axis=1)]
    if not len(pts):
        return False
    depth, _ = A.tree.query(pts, k=1)            # deepest candidates first
    # A point as near a vertex of the tessellation as its deflection cannot be certified inside.
    keep = depth > A.dmax + 1e-4
    pts, depth = pts[keep], depth[keep]
    if not len(pts):
        return False
    # Only the points behind the triangle whose centre is nearest are tried (the winding number decides,
    # this only chooses which points it is asked about): a solid whose points are all in front of the
    # other's surface near them is answered at once.
    _, near = A.centre_tree.query(pts, k=1)
    behind = np.einsum('ij,ij->i', pts - A.centroids[near], A.normal[near]) < 0
    pts, depth = pts[behind], depth[behind]
    pts = pts[np.argsort(-depth)][:96]
    # Each point's winding number is its own: asked one point at a time, in order, until the tries are spent.
    tried = 0
    for p in pts:
        check_bounds_deadline(deadline)
        if abs(winding(A, p[None, :])[0]) <= 0.5:
            continue
        tried += 1
        if point_mesh_distance(A, p) > A.dmax + 1e-4:
            return True
        if tried >= tries:
            return False
    return False


def _deepest_inside(A, pts, tries=8):
    """How deep the deepest of some points is inside A's solid, beyond its deflection: 0 when none is certainly
    inside. The points tried are the deepest by their distance to A's vertices, behind A's surface near them,
    each confirmed inside by its winding number, and its depth is its distance to A's tessellation."""
    if not len(pts) or A.centre_tree is None:
        return 0.0
    lo, hi = A.box
    pts = pts[np.all((pts >= lo) & (pts <= hi), axis=1)]
    if not len(pts):
        return 0.0
    depth, _ = A.tree.query(pts, k=1)
    keep = depth > A.dmax + 1e-4
    pts, depth = pts[keep], depth[keep]
    if not len(pts):
        return 0.0
    _, near = A.centre_tree.query(pts, k=1)
    behind = np.einsum('ij,ij->i', pts - A.centroids[near], A.normal[near]) < 0
    pts, depth = pts[behind], depth[behind]
    pts = pts[np.argsort(-depth)][:96]
    best, tried = 0.0, 0
    for p in pts:
        if abs(winding(A, p[None, :])[0]) <= 0.5:
            continue
        tried += 1
        best = max(best, point_mesh_distance(A, p) - A.dmax)
        if tried >= tries:
            return best
    return best


def deepest(A, B, R, t):
    """How deep the solids overlap, at least: the deepest vertex of either inside the other (0 when none is)."""
    return max(_deepest_inside(A, B.vertices @ R.T + t), _deepest_inside(B, (A.vertices - t) @ R))


def overlap(A, B, R, t, deadline=None):
    """Whether the solids certainly overlap: a vertex of one inside the other, beyond that one's deflection."""
    if _inside(A, B.vertices @ R.T + t, deadline=deadline):
        return True
    Ri = R.T
    return _inside(B, (A.vertices - t) @ Ri.T, deadline=deadline)


# ------------------------------------------------------------------ a straight leg in one answer

_PRISM_FACES = ((0, 1, 2), (3, 4, 5), (0, 1, 4), (0, 4, 3), (1, 2, 5), (1, 5, 4), (2, 0, 3), (2, 3, 5))
_PRISM_PLANES = ((0, 1, 2), (3, 5, 4), (0, 3, 4, 1), (1, 4, 5, 2), (2, 5, 3, 0))
_PRISM_INDEX = np.array(_PRISM_FACES)


def _inside_prisms(points, prisms):
    """Whether points (K x 3) lie inside the convex prisms (K x 6 x 3) swept by triangles along a segment."""
    centre = prisms.mean(axis=1)
    inside = np.ones(len(points), dtype=bool)
    for face in _PRISM_PLANES:
        o, a, b = prisms[:, face[0]], prisms[:, face[1]], prisms[:, face[2]]
        n = np.cross(a - o, b - o)
        flat = np.einsum('ij,ij->i', n, n) < 1e-18
        side = np.einsum('ij,ij->i', n, centre - o)
        n = np.where((side > 0)[:, None], -n, n)      # outward
        inside &= flat | (np.einsum('ij,ij->i', n, points - o) <= 0)
    # A flat prism (the leg along the triangle's own plane) has no inside: its faces answer for it.
    vol_flat = np.abs(np.einsum('ij,ij->i', np.cross(prisms[:, 1] - prisms[:, 0], prisms[:, 2] - prisms[:, 0]), prisms[:, 3] - prisms[:, 0])) < 1e-12
    return inside & ~vol_flat


# A swept bound asked only whether it clears a threshold gives up (cannot clear, so the caller halves the leg)
# past this many triangle pairs: a long leg or a wide turn of large parts near each other is cheaper halved.
SWEPT_BUDGET = 250000


def swept_bounds(A, B, R, t, w, cap, decide=None, budget=SWEPT_BUDGET, deadline=None):
    """A lower bound of the distance between A and B over a straight leg: B placed in A's frame by
    x -> R x + t and moved along w (A's frame) relative to A, every point of the leg at once.

    With decide (a threshold), only whether the bound is past it is asked: the pairs of triangles that
    could bring it under are the only ones looked at, nearest first, and the answer returns at the
    first that does (a value at or under decide), or a value past it. Past SWEPT_BUDGET triangle pairs it
    answers that it cannot clear (minus infinity)."""
    check_bounds_deadline(deadline)
    if not len(A.tris) or not len(B.tris):
        return 0.0
    dsum = A.dmax + B.dmax
    limit = cap if decide is None else min(cap, decide + dsum + 1e-3)
    # B's blocks swept by their spheres first: only the triangles of blocks that come near are swept.
    cb, rb = B.block_c @ R.T + t, B.block_r[:, None]
    sel = _near_blocks_of(A, B, np.minimum(cb, cb + w) - rb, np.maximum(cb, cb + w) + rb, limit, deadline=deadline)
    if not len(sel):
        return limit - dsum
    t0, t1 = np.empty_like(B.tris), np.empty_like(B.tris)
    t0[sel] = B.tris[sel] @ R.T + t
    t1[sel] = t0[sel] + w
    plo, phi = np.full((len(B.tris), 3), np.inf), np.full((len(B.tris), 3), -np.inf)
    plo[sel] = np.minimum(t0[sel].min(axis=1), t1[sel].min(axis=1))
    phi[sel] = np.maximum(t0[sel].max(axis=1), t1[sel].max(axis=1))
    lb, spent = np.inf, 0
    for ik, jk, gk in _near_batches(A, B, plo, phi, lambda: limit, deadline=deadline, placed=t0, w=w):
        check_bounds_deadline(deadline)
        spent += len(ik)
        if decide is not None and spent > budget:
            return -np.inf
        # The answer is at most limit less the deflections: a pair farther than that by more than its own
        # deflections cannot lower it.
        lk = np.minimum(limit, limit - dsum + A.defl[ik] + B.defl[jk] + MARGIN)
        keep = gk <= lk
        ik, jk, lk = ik[keep], jk[keep], lk[keep]
        for q in range(0, len(ik), 4096):
            check_bounds_deadline(deadline)
            i, j = ik[q:q + 4096], jk[q:q + 4096]
            pr = np.concatenate([t0[j], t1[j]], axis=1)
            near = ~_beyond_plane(A, i, pr, lk[q:q + 4096])
            i, j, pr = i[near], j[near], pr[near]
            if not len(i):
                continue
            d = triangle_faces_d(A.tris[i], pr[:, _PRISM_INDEX, :])
            hit = np.zeros(len(i), dtype=bool)
            for v in range(3):
                hit |= _inside_prisms(A.tris[i][:, v, :], pr)
            d[hit] = 0.0
            lb = min(lb, float((d - A.defl[i] - B.defl[j]).min()))
            if lb <= 0 or (decide is not None and lb <= decide):
                return lb
    return min(lb, limit - dsum)


# ------------------------------------------------------------------ a turn in one answer

_HULL_TRIPLES = tuple((a, b, c) for a in range(6) for b in range(a + 1, 6) for c in range(b + 1, 6))
_HULL_TETRAS = tuple((a, b, c, d) for a in range(6) for b in range(a + 1, 6) for c in range(b + 1, 6) for d in range(c + 1, 6))
_HULL_INDEX = np.array(_HULL_TRIPLES)


def _turn_matrix(k, angle):
    """The rotation of `angle` radians about the unit axis k (Rodrigues)."""
    x, y, z = k
    c, s = np.cos(angle), np.sin(angle)
    q = 1.0 - c
    return np.array([[c + x * x * q, x * y * q - z * s, x * z * q + y * s],
                     [y * x * q + z * s, c + y * y * q, y * z * q - x * s],
                     [z * x * q - y * s, z * y * q + x * s, c + z * z * q]])


def _inside_hulls(points, hulls):
    """Whether points (K x 3) lie in the convex hulls of six points each (K x 6 x 3): in one of its tetrahedra."""
    inside = np.zeros(len(points), dtype=bool)
    for a, b, c, d in _HULL_TETRAS:
        p0, p1, p2, p3 = hulls[:, a], hulls[:, b], hulls[:, c], hulls[:, d]
        vol = np.einsum('ij,ij->i', np.cross(p1 - p0, p2 - p0), p3 - p0)
        ok = np.abs(vol) > 1e-15
        if not ok.any():
            continue
        safe = np.where(ok, vol, 1.0)
        w1 = np.einsum('ij,ij->i', np.cross(points - p0, p2 - p0), p3 - p0) / safe
        w2 = np.einsum('ij,ij->i', np.cross(p1 - p0, points - p0), p3 - p0) / safe
        w3 = np.einsum('ij,ij->i', np.cross(p1 - p0, p2 - p0), points - p0) / safe
        inside |= ok & (w1 >= 0) & (w2 >= 0) & (w3 >= 0) & (w1 + w2 + w3 <= 1)
    return inside


def turned_bounds(A, B, R, t, k, c, a0, a1, cap, decide=None, budget=SWEPT_BUDGET, deadline=None):
    """A lower bound of the distance between A and B over a turn: B placed in A's frame by x -> R x + t,
    then turned relative to A about the unit axis k through c, from a0 to a1 radians, every angle at once.

    A point at radius r from the axis keeps its radius and runs along an arc within r (1 - cos(da / 2)) of
    its chord, and every chord of a triangle's points lies in the convex hull of the triangle at the two
    ends. So each triangle over the turn lies within that sagitta of the hull of its two end positions,
    and its distance to a triangle of A is at least their distance less the sagitta (and the deflections).
    With decide, only whether the bound is past it is asked, as in swept_bounds."""
    check_bounds_deadline(deadline)
    if not len(A.tris) or not len(B.tris):
        return 0.0
    k = np.asarray(k, dtype=np.float64)
    k = k / np.linalg.norm(k)
    c = np.asarray(c, dtype=np.float64)
    dsum = A.dmax + B.dmax
    limit = cap if decide is None else min(cap, decide + dsum + 1e-3)
    q0, q1, half = _turn_matrix(k, a0), _turn_matrix(k, a1), 1.0 - np.cos(abs(a1 - a0) / 2.0)
    # B's blocks turned by their spheres first (a sphere's centre runs along its own arc, within its
    # sagitta of the chord): only the triangles of blocks that come near are turned.
    cb = B.block_c @ R.T + t - c
    cr = np.linalg.norm(cb - np.outer(cb @ k, k), axis=1) * half + B.block_r
    c0, c1 = cb @ q0.T + c, cb @ q1.T + c
    sel = _near_blocks_of(A, B, np.minimum(c0, c1) - cr[:, None], np.maximum(c0, c1) + cr[:, None], limit, deadline=deadline)
    if not len(sel):
        return limit - dsum
    rel = B.tris[sel] @ R.T + t - c
    radial = rel - np.einsum('ijk,k->ij', rel, k)[:, :, None] * k
    sag = np.zeros(len(B.tris))
    sag[sel] = np.sqrt((radial * radial).sum(axis=2)).max(axis=1) * half
    t0, t1 = np.empty_like(B.tris), np.empty_like(B.tris)
    t0[sel] = rel @ q0.T + c
    t1[sel] = rel @ q1.T + c
    plo, phi = np.full((len(B.tris), 3), np.inf), np.full((len(B.tris), 3), -np.inf)
    plo[sel] = np.minimum(t0[sel].min(axis=1), t1[sel].min(axis=1)) - sag[sel][:, None]
    phi[sel] = np.maximum(t0[sel].max(axis=1), t1[sel].max(axis=1)) + sag[sel][:, None]
    lb, spent = np.inf, 0
    for ik, jk, gk in _near_batches(A, B, plo, phi, lambda: limit, deadline=deadline):
        check_bounds_deadline(deadline)
        spent += len(ik)
        if decide is not None and spent > budget:
            return -np.inf
        # As in swept_bounds, with each triangle's sagitta beside its deflections.
        lk = limit - dsum + A.defl[ik] + B.defl[jk] + sag[jk] + MARGIN
        keep = gk <= lk
        ik, jk, lk = ik[keep], jk[keep], lk[keep]
        for q in range(0, len(ik), 4096):
            check_bounds_deadline(deadline)
            i, j = ik[q:q + 4096], jk[q:q + 4096]
            hull = np.concatenate([t0[j], t1[j]], axis=1)
            near = ~_beyond_plane(A, i, hull, np.minimum(limit + sag[j], lk[q:q + 4096]))
            i, j, hull = i[near], j[near], hull[near]
            if not len(i):
                continue
            d = triangle_faces_d(A.tris[i], hull[:, _HULL_INDEX, :])
            d[_inside_hulls(A.tris[i][:, 0, :], hull)] = 0.0
            lb = min(lb, float((d - A.defl[i] - B.defl[j] - sag[j]).min()))
            if lb <= 0 or (decide is not None and lb <= decide):
                return lb
    return min(lb, limit - dsum)
