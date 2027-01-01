import time
import numpy as np
from scipy.spatial import cKDTree

EPS, MARGIN, FIRST_PIECE, BLOCK, SUPER, CHUNK, SWEPT_BUDGET = 1e-12, 1e-7, 64, 64, 16, 4096, 250000
_E1, _E1N = (0, 0, 0, 1, 1, 1, 2, 2, 2), (1, 1, 1, 2, 2, 2, 0, 0, 0)
_E2, _E2N, _NXT = (0, 1, 2, 0, 1, 2, 0, 1, 2), (1, 2, 0, 1, 2, 0, 1, 2, 0), (1, 2, 0)
_PRISM_PLANES = ((0, 1, 2), (3, 5, 4), (0, 3, 4, 1), (1, 4, 5, 2), (2, 5, 3, 0))
_PRISM_INDEX = np.array(((0, 1, 2), (3, 4, 5), (0, 1, 4), (0, 4, 3), (1, 2, 5), (1, 5, 4), (2, 0, 3), (2, 3, 5)))
_HULL_TETRAS = tuple((a, b, c, d) for a in range(6) for b in range(a + 1, 6) for c in range(b + 1, 6) for d in range(c + 1, 6))
_HULL_INDEX = np.array(tuple((a, b, c) for a in range(6) for b in range(a + 1, 6) for c in range(b + 1, 6)))


class BoundsBudgetExpired(Exception):
    pass


def check_bounds_deadline(deadline):
    if deadline is not None and time.time() >= deadline:
        raise BoundsBudgetExpired()


def _dot(a, b): return np.einsum('ij,ij->i', a, b)
def _pose_tris(pts, r, t): return pts @ r.T + t


def point_triangle_d2(p, a, b, c, return_q=False):
    ab, ac, ap, bp, cp = b - a, c - a, p - a, p - b, p - c
    d1, d2, d3, d4, d5, d6 = _dot(ab, ap), _dot(ac, ap), _dot(ab, bp), _dot(ac, bp), _dot(ab, cp), _dot(ac, cp)
    vc, vb, va = d1 * d4 - d3 * d2, d5 * d2 - d1 * d6, d3 * d6 - d5 * d4
    out, done, pts = np.full(len(p), np.inf), np.zeros(len(p), dtype=bool), (np.empty_like(p) if return_q else None)

    def put(mask, q):
        m = mask & ~done
        if not m.any():
            return
        qm = q(m) if callable(q) else q[m]
        diff = p[m] - qm
        out[m] = _dot(diff, diff)
        if pts is not None:
            pts[m] = qm
        done[m] = True

    with np.errstate(divide='ignore', invalid='ignore', over='ignore'):
        put((d1 <= 0) & (d2 <= 0), a)
        put((d3 >= 0) & (d4 <= d3), b)
        put((vc <= 0) & (d1 >= 0) & (d3 <= 0), lambda m: a[m] + np.nan_to_num(d1[m] / (d1[m] - d3[m]))[:, None] * ab[m])
        put((d6 >= 0) & (d5 <= d6), c)
        put((vb <= 0) & (d2 >= 0) & (d6 <= 0), lambda m: a[m] + np.nan_to_num(d2[m] / (d2[m] - d6[m]))[:, None] * ac[m])
        d43, d56 = d4 - d3, d5 - d6
        put((va <= 0) & (d43 >= 0) & (d56 >= 0), lambda m: b[m] + np.nan_to_num(d43[m] / (d43[m] + d56[m]))[:, None] * (c[m] - b[m]))
        put(~done, lambda m: a[m] + np.nan_to_num(vb[m] / (den := va[m] + vb[m] + vc[m]))[:, None] * ab[m] + np.nan_to_num(vc[m] / den)[:, None] * ac[m])
    out[~np.isfinite(out)] = np.inf
    return (out, pts) if return_q else out


def segment_segment_d2(p1, q1, p2, q2, return_pts=False):
    d1, d2, r = q1 - p1, q2 - p2, p1 - p2
    a, e, f, c, b = _dot(d1, d1), _dot(d2, d2), _dot(d2, r), _dot(d1, r), _dot(d1, d2)
    s, t, small_a, small_e = np.zeros(len(p1)), np.zeros(len(p1)), a <= EPS, e <= EPS
    with np.errstate(divide='ignore', invalid='ignore', over='ignore'):
        m = small_a & ~small_e
        t[m] = np.clip(f[m] / e[m], 0, 1)
        m = ~small_a & small_e
        s[m] = np.clip(-c[m] / a[m], 0, 1)
        g, denom = ~small_a & ~small_e, a * e - b * b
        sg = np.where(denom > EPS * np.maximum(a * e, 1.0), np.clip((b * f - c * e) / denom, 0, 1), 0.0)
        tg = (b * sg + f) / e
        sg = np.where(tg < 0, np.clip(-c / a, 0, 1), np.where(tg > 1, np.clip((b - c) / a, 0, 1), sg))
        tg = np.clip(tg, 0, 1)
    s[g], t[g] = np.nan_to_num(sg[g]), np.nan_to_num(tg[g])
    c1, c2 = p1 + s[:, None] * d1, p2 + t[:, None] * d2
    diff = c1 - c2
    d2_val = _dot(diff, diff)
    return (d2_val, c1, c2) if return_pts else d2_val


def segment_crosses_triangle(p, q, a, b, c):
    d, e1, e2 = q - p, b - a, c - a
    h = np.cross(d, e2)
    det = _dot(e1, h)
    ok = np.abs(det) > 1e-14
    with np.errstate(divide='ignore', invalid='ignore', over='ignore'):
        inv, s = np.where(ok, 1.0 / np.where(ok, det, 1.0), 0.0), p - a
        u, qv = inv * _dot(s, h), np.cross(s, e1)
        v, t = inv * _dot(d, qv), inv * _dot(e2, qv)
    return ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (t >= 0) & (t <= 1)


def _tri_vertex_pairs(t1, t2):
    k = len(t1)
    p = np.concatenate([t1, t2], axis=1).transpose(1, 0, 2).reshape(6 * k, 3)
    sq = np.concatenate([t1[:, _NXT], t2[:, _NXT]], axis=1).transpose(1, 0, 2).reshape(6 * k, 3)
    return p, sq, np.concatenate([np.tile(t2, (3, 1, 1)), np.tile(t1, (3, 1, 1))])


def triangles_cross(t1, t2):
    if not len(t1):
        return np.zeros(0, dtype=bool)
    p, sq, tri = _tri_vertex_pairs(t1, t2)
    return segment_crosses_triangle(p, sq, tri[:, 0], tri[:, 1], tri[:, 2]).reshape(6, len(t1)).any(axis=0)


def triangle_triangle_d(t1, t2):
    k = len(t1)
    if not k:
        return np.zeros(0)
    p, sq, tri = _tri_vertex_pairs(t1, t2)
    best = point_triangle_d2(p, tri[:, 0], tri[:, 1], tri[:, 2]).reshape(6, k).min(axis=0)
    flat = lambda x, idx: x[:, idx].transpose(1, 0, 2).reshape(9 * k, 3)
    best = np.minimum(best, segment_segment_d2(flat(t1, _E1), flat(t1, _E1N), flat(t2, _E2), flat(t2, _E2N)).reshape(9, k).min(axis=0))
    d = np.sqrt(np.maximum(best, 0.0))
    d[segment_crosses_triangle(p, sq, tri[:, 0], tri[:, 1], tri[:, 2]).reshape(6, k).any(axis=0)] = 0.0
    return d


def triangle_faces_d(t1, faces):
    k, f = faces.shape[0], faces.shape[1]
    if not k:
        return np.zeros(0)
    return triangle_triangle_d(np.broadcast_to(t1[:, None], (k, f, 3, 3)).reshape(k * f, 3, 3), faces.reshape(k * f, 3, 3)).reshape(k, f).min(axis=1)


class Mesh:
    def __init__(self, vertices, triangles, deflections):
        self.vertices = np.ascontiguousarray(vertices, dtype=np.float64).reshape(-1, 3)
        self.triangles = np.ascontiguousarray(triangles, dtype=np.int64).reshape(-1, 3)
        self.tris = self.vertices[self.triangles]
        self.defl = np.ascontiguousarray(deflections, dtype=np.float64).reshape(-1)
        self.lo, self.hi = self.tris.min(axis=1), self.tris.max(axis=1)
        self.box = (self.vertices.min(axis=0), self.vertices.max(axis=0))
        self.centroids = self.tris.mean(axis=1)
        self.points = np.vstack([self.vertices, self.centroids])
        self.tree = cKDTree(self.points)
        self.centre_tree = cKDTree(self.centroids) if len(self.centroids) else None
        self.dmax = float(self.defl.max()) if len(self.defl) else 0.0
        n = np.cross(self.tris[:, 1] - self.tris[:, 0], self.tris[:, 2] - self.tris[:, 0])
        size = np.linalg.norm(n, axis=1)
        self.normal = np.where((size > 1e-15)[:, None], n / np.maximum(size, 1e-300)[:, None], 0.0)
        self.offset = _dot(self.normal, self.tris[:, 0])
        self.order, self.starts, self.padded = _blocks(self.lo, self.hi)
        self.block_lo, self.block_hi = _block_boxes(self.lo, self.hi, self)
        self.block_c = (self.block_lo + self.block_hi) / 2
        if len(self.padded):
            ok = self.padded >= 0
            r = np.sqrt(((self.tris[np.where(ok, self.padded, 0)] - self.block_c[:, None, None, :]) ** 2).sum(axis=3)).max(axis=2)
            self.block_r = np.where(ok, r, 0.0).max(axis=1)
        else:
            self.block_r = np.zeros(0)


def _spread(v):
    v = v.astype(np.int64) & 0x3FF
    for shift, mask in ((16, 0x030000FF), (8, 0x0300F00F), (4, 0x030C30C3), (2, 0x09249249)):
        v = (v | (v << shift)) & mask
    return v


def _blocks(lo, hi):
    n = len(lo)
    if not n:
        return np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64), np.zeros((0, BLOCK), dtype=np.int64)
    c = (lo + hi) / 2
    q = np.floor((c - c.min(axis=0)) / np.maximum(c.max(axis=0) - c.min(axis=0), 1e-9) * 1023).astype(np.int64)
    order = np.argsort(_spread(q[:, 0]) | (_spread(q[:, 1]) << 1) | (_spread(q[:, 2]) << 2), kind='stable')
    starts = np.arange(0, n, BLOCK)
    padded = np.full(len(starts) * BLOCK, -1, dtype=np.int64)
    padded[:n] = order
    return order, starts, padded.reshape(-1, BLOCK)


def _block_boxes(lo, hi, mesh):
    if not len(mesh.order):
        return np.zeros((0, 3)), np.zeros((0, 3))
    return np.minimum.reduceat(lo[mesh.order], mesh.starts, axis=0), np.maximum.reduceat(hi[mesh.order], mesh.starts, axis=0)


def _gap(lo1, hi1, lo2, hi2):
    g = np.maximum(np.maximum(lo1 - hi2, lo2 - hi1), 0.0)
    return np.sqrt((g * g).sum(axis=-1))


def _axes_gap(tris, lo, hi):
    edges = np.roll(tris, -1, axis=-2) - tris
    axes = np.concatenate([np.cross(edges[..., 0, :], edges[..., 1, :])[..., None, :],
                           np.cross(edges[..., :, None, :], np.eye(3)).reshape(edges.shape[:-2] + (9, 3))], axis=-2)
    size = np.sqrt((axes * axes).sum(axis=-1))
    proj = np.einsum('...vd,...ad->...av', tris, axes)
    centre, reach = np.einsum('...d,...ad->...a', (lo + hi) / 2, axes), np.einsum('...d,...ad->...a', (hi - lo) / 2, np.abs(axes))
    with np.errstate(divide='ignore', invalid='ignore'):
        gap = np.maximum(proj.min(axis=-1) - centre - reach, centre - reach - proj.max(axis=-1)) / size
    return np.where(size > 1e-12, np.nan_to_num(gap, nan=0.0, posinf=0.0, neginf=0.0), 0.0).max(axis=-1)


def _beyond_plane(A, i, points, limit):
    h = np.einsum('kpj,kj->kp', points, A.normal[i]) - A.offset[i][:, None]
    return A.normal[i].any(axis=1) & ((h.min(axis=1) > limit) | (h.max(axis=1) < -limit))


def _block_pairs(alo, ahi, blo, bhi, limit, deadline=None):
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
    _, bb, _ = _block_pairs(A.block_lo, A.block_hi, lo, hi, limit, deadline=deadline)
    j = B.padded[np.unique(bb)].reshape(-1)
    return j[j >= 0]


def _reach(own, other, padded, lo, hi, tris, olo, ohi, slo, shi, lim):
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
    check_bounds_deadline(deadline)
    if not len(A.lo) or not len(blo):
        return
    b_lo, b_hi = _block_boxes(blo, bhi, B)
    ba, bb, bg = _block_pairs(A.block_lo, A.block_hi, b_lo, b_hi, limit(), deadline=deadline)
    order = np.argsort(bg, kind='stable')
    ba, bb, bg, back, k, size = ba[order], bb[order], bg[order], (np.zeros(3) if w is None else -w), 0, 2
    while k < len(ba):
        check_bounds_deadline(deadline)
        lim = limit()
        if bg[k] > lim:
            return
        piece = slice(k, k + size)
        keep, k, size = bg[piece] <= lim, k + size, min(CHUNK, size * 3)
        sa, sb = ba[piece][keep], bb[piece][keep]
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
            if len(i):
                o = np.argsort(gg, kind='stable')
                yield i[o], j[o], gg[o]


def bounds(A, B, R, t, cap=np.inf, within=None, below=None, below_early=False, deadline=None, return_pair=False):
    check_bounds_deadline(deadline)
    if not len(A.tris) or not len(B.tris):
        return (0.0, np.inf, np.inf, None) if return_pair else (0.0, np.inf, np.inf)
    dsum, state, lb, dm, best_ij = A.dmax + B.dmax, {'ub': np.inf, 'limit': cap}, np.inf, np.inf, None
    cb, rb = _pose_tris(B.block_c, R, t), B.block_r[:, None]
    sel = _near_blocks_of(A, B, cb - rb, cb + rb, cap, deadline=deadline)
    tb = np.empty_like(B.tris)
    tb[sel] = _pose_tris(B.tris[sel], R, t)
    blo, bhi = np.full((len(B.tris), 3), np.inf), np.full((len(B.tris), 3), -np.inf)
    blo[sel], bhi[sel] = tb[sel].min(axis=1), tb[sel].max(axis=1)
    finish = lambda lo_v, hi_v: (lo_v, hi_v, dm, best_ij) if return_pair else (lo_v, hi_v, dm)
    for bi, bj, bgg in _near_batches(A, B, blo, bhi, lambda: state['limit'], deadline=deadline, placed=tb):
        check_bounds_deadline(deadline)
        k, size = 0, FIRST_PIECE
        while k < len(bi):
            check_bounds_deadline(deadline)
            i, j, gg, k, size = bi[k:k + size], bj[k:k + size], bgg[k:k + size], k + size, min(size * 4, 4096)
            lim = state['limit']
            if np.isfinite(state['ub']):
                lim = np.minimum(lim, state['ub'] + A.defl[i] + B.defl[j] + MARGIN)
                keep = gg <= lim
                i, j, lim = i[keep], j[keep], lim[keep]
                if not len(i):
                    continue
            near = ~_beyond_plane(A, i, tb[j], lim)
            i, j = i[near], j[near]
            if not len(i):
                continue
            d, e = triangle_triangle_d(A.tris[i], tb[j]), A.defl[i] + B.defl[j]
            if return_pair:
                km = int(np.argmin(d))
                if float(d[km]) < dm:
                    dm, best_ij = float(d[km]), (int(i[km]), int(j[km]))
            else:
                dm = min(dm, float(d.min()))
            lb, state['ub'] = min(lb, float((d - e).min())), min(state['ub'], float((d + e).min()))
            state['limit'] = min(cap, state['ub'] + dsum)
            if within is not None and state['ub'] <= within:
                return finish(min(lb, 0.0), state['ub'])
            if below is not None and below_early and lb <= below:
                return finish(lb, state['ub'])
        if below is not None and lb <= below:
            return finish(lb, state['ub'])
    return finish(min(lb, state['limit'] - dsum), state['ub'])


def winding(mesh, points):
    out = np.zeros(len(points))
    if getattr(mesh, 'corners', None) is None:
        mesh.corners = tuple(np.ascontiguousarray(mesh.tris[:, k]) for k in range(3))
    a0, b0, c0 = mesh.corners
    a, b, c, bc = np.empty_like(a0), np.empty_like(b0), np.empty_like(c0), np.empty_like(a0)
    for k, p in enumerate(points):
        np.subtract(a0, p, out=a); np.subtract(b0, p, out=b); np.subtract(c0, p, out=c)
        la, lb, lc = np.sqrt(np.add.reduce(a * a, axis=1)), np.sqrt(np.add.reduce(b * b, axis=1)), np.sqrt(np.add.reduce(c * c, axis=1))
        bc[:, 0] = b[:, 1] * c[:, 2] - b[:, 2] * c[:, 1]
        bc[:, 1] = b[:, 2] * c[:, 0] - b[:, 0] * c[:, 2]
        bc[:, 2] = b[:, 0] * c[:, 1] - b[:, 1] * c[:, 0]
        den = la * lb * lc + _dot(a, b) * lc + _dot(a, c) * lb + _dot(b, c) * la
        out[k] = np.arctan2(_dot(a, bc), den).sum() / (2 * np.pi)
    return out


def nearest_triangle(mesh, p):
    def best(tris):
        d2 = point_triangle_d2(np.broadcast_to(p, (len(tris), 3)), tris[:, 0], tris[:, 1], tris[:, 2])
        return float(np.sqrt(d2.min())), int(d2.argmin())
    if mesh.centre_tree is not None and len(mesh.order):
        lim = float(mesh.centre_tree.query(p, k=1)[0]) + MARGIN
        idx = mesh.padded[np.nonzero(_gap(mesh.block_lo, mesh.block_hi, p[None, :], p[None, :]) <= lim)[0]].reshape(-1)
        idx = idx[idx >= 0]
        idx = idx[_gap(mesh.lo[idx], mesh.hi[idx], p[None, :], p[None, :]) <= lim]
        if len(idx):
            d, n = best(mesh.tris[idx])
            if d <= lim:
                return d, int(idx[n])
    return best(mesh.tris)


def point_mesh_distance(mesh, p): return nearest_triangle(mesh, p)[0]


def _inside_distances(A, pts, tries=8, deadline=None):
    check_bounds_deadline(deadline)
    if not len(pts) or A.centre_tree is None:
        return
    lo, hi = A.box
    pts = pts[np.all((pts >= lo) & (pts <= hi), axis=1)]
    if not len(pts):
        return
    depth, _ = A.tree.query(pts, k=1)
    keep = depth > A.dmax + 1e-4
    pts, depth = pts[keep], depth[keep]
    if not len(pts):
        return
    _, near = A.centre_tree.query(pts, k=1)
    behind = _dot(pts - A.centroids[near], A.normal[near]) < 0
    tried = 0
    for p in pts[behind][np.argsort(-depth[behind])][:96]:
        check_bounds_deadline(deadline)
        if abs(winding(A, p[None, :])[0]) <= 0.5:
            continue
        tried += 1
        yield point_mesh_distance(A, p)
        if tried >= tries:
            return


def _inside(A, pts, tries=8, deadline=None): return any(d > A.dmax + 1e-4 for d in _inside_distances(A, pts, tries, deadline))
def _deepest_inside(A, pts, tries=8): return max(0.0, max((d - A.dmax for d in _inside_distances(A, pts, tries)), default=0.0))
def deepest(A, B, R, t): return max(_deepest_inside(A, _pose_tris(B.vertices, R, t)), _deepest_inside(B, (A.vertices - t) @ R))
def overlap(A, B, R, t, deadline=None): return _inside(A, _pose_tris(B.vertices, R, t), deadline=deadline) or _inside(B, (A.vertices - t) @ R, deadline=deadline)


def _turn_matrix(k, angle):
    x, y, z = k
    c, s = np.cos(angle), np.sin(angle)
    q = 1.0 - c
    return np.array([[c + x * x * q, x * y * q - z * s, x * z * q + y * s],
                     [y * x * q + z * s, c + y * y * q, y * z * q - x * s],
                     [z * x * q - y * s, z * y * q + x * s, c + z * z * q]])


def _inside_prisms(points, prisms):
    centre, inside = prisms.mean(axis=1), np.ones(len(points), dtype=bool)
    for face in _PRISM_PLANES:
        o, a, b = prisms[:, face[0]], prisms[:, face[1]], prisms[:, face[2]]
        n = np.cross(a - o, b - o)
        n = np.where((_dot(n, centre - o) > 0)[:, None], -n, n)
        inside &= (_dot(n, n) < 1e-18) | (_dot(n, points - o) <= 0)
    return inside & ~(np.abs(_dot(np.cross(prisms[:, 1] - prisms[:, 0], prisms[:, 2] - prisms[:, 0]), prisms[:, 3] - prisms[:, 0])) < 1e-12)


def _inside_hulls(points, hulls):
    inside = np.zeros(len(points), dtype=bool)
    for a, b, c, d in _HULL_TETRAS:
        p0, p1, p2, p3 = hulls[:, a], hulls[:, b], hulls[:, c], hulls[:, d]
        e1, e2, e3, dp = p1 - p0, p2 - p0, p3 - p0, points - p0
        c12 = np.cross(e1, e2)
        vol = _dot(c12, e3)
        ok = np.abs(vol) > 1e-15
        if not ok.any():
            continue
        safe = np.where(ok, vol, 1.0)
        w1, w2, w3 = _dot(np.cross(dp, e2), e3) / safe, _dot(np.cross(e1, dp), e3) / safe, _dot(c12, dp) / safe
        inside |= ok & (w1 >= 0) & (w2 >= 0) & (w3 >= 0) & (w1 + w2 + w3 <= 1)
    return inside


def _swept_loop(A, B, blo_b, bhi_b, cap, decide, budget, deadline, place, face_index, inside_fn, w=None):
    check_bounds_deadline(deadline)
    if not len(A.tris) or not len(B.tris):
        return 0.0
    dsum = A.dmax + B.dmax
    limit = cap if decide is None else min(cap, decide + dsum + 1e-3)
    sel = _near_blocks_of(A, B, blo_b, bhi_b, limit, deadline=deadline)
    if not len(sel):
        return limit - dsum
    t0, t1, sag = place(sel)
    plo, phi = np.full((len(B.tris), 3), np.inf), np.full((len(B.tris), 3), -np.inf)
    plo[sel], phi[sel] = np.minimum(t0[sel].min(axis=1), t1[sel].min(axis=1)), np.maximum(t0[sel].max(axis=1), t1[sel].max(axis=1))
    if sag is not None:
        plo[sel] -= sag[sel][:, None]; phi[sel] += sag[sel][:, None]
    lb, spent = np.inf, 0
    for ik, jk, gk in _near_batches(A, B, plo, phi, lambda: limit, deadline=deadline, placed=t0 if w is not None else None, w=w):
        check_bounds_deadline(deadline)
        spent += len(ik)
        if decide is not None and spent > budget:
            return -np.inf
        base = limit - dsum + A.defl[ik] + B.defl[jk]
        lk = (base + sag[jk] + MARGIN) if sag is not None else np.minimum(limit, base + MARGIN)
        keep = gk <= lk
        ik, jk, lk = ik[keep], jk[keep], lk[keep]
        for q in range(0, len(ik), 4096):
            check_bounds_deadline(deadline)
            i, j = ik[q:q + 4096], jk[q:q + 4096]
            geom = np.concatenate([t0[j], t1[j]], axis=1)
            plim = np.minimum(limit + sag[j], lk[q:q + 4096]) if sag is not None else lk[q:q + 4096]
            near = ~_beyond_plane(A, i, geom, plim)
            i, j, geom = i[near], j[near], geom[near]
            if not len(i):
                continue
            d = triangle_faces_d(A.tris[i], geom[:, face_index, :])
            d[inside_fn(A.tris[i], geom)] = 0.0
            lb = min(lb, float((d - A.defl[i] - B.defl[j] - (sag[j] if sag is not None else 0.0)).min()))
            if lb <= 0 or (decide is not None and lb <= decide):
                return lb
    return min(lb, limit - dsum)


def swept_bounds(A, B, R, t, w, cap, decide=None, budget=SWEPT_BUDGET, deadline=None):
    cb, rb = _pose_tris(B.block_c, R, t), B.block_r[:, None]

    def place(sel):
        t0, t1 = np.empty_like(B.tris), np.empty_like(B.tris)
        t0[sel] = _pose_tris(B.tris[sel], R, t)
        t1[sel] = t0[sel] + w
        return t0, t1, None

    inside = lambda ta, pr: _inside_prisms(ta[:, 0, :], pr) | _inside_prisms(ta[:, 1, :], pr) | _inside_prisms(ta[:, 2, :], pr)
    return _swept_loop(A, B, np.minimum(cb, cb + w) - rb, np.maximum(cb, cb + w) + rb, cap, decide, budget, deadline, place, _PRISM_INDEX, inside, w=w)


def turned_bounds(A, B, R, t, k, c, a0, a1, cap, decide=None, budget=SWEPT_BUDGET, deadline=None):
    k = np.asarray(k, dtype=np.float64)
    k, c = k / np.linalg.norm(k), np.asarray(c, dtype=np.float64)
    q0, q1, half = _turn_matrix(k, a0), _turn_matrix(k, a1), 1.0 - np.cos(abs(a1 - a0) / 2.0)
    cb = _pose_tris(B.block_c, R, t) - c
    cr = np.linalg.norm(cb - np.outer(cb @ k, k), axis=1) * half + B.block_r
    c0, c1 = cb @ q0.T + c, cb @ q1.T + c

    def place(sel):
        rel = _pose_tris(B.tris[sel], R, t) - c
        radial = rel - np.einsum('ijk,k->ij', rel, k)[:, :, None] * k
        sag = np.zeros(len(B.tris))
        sag[sel] = np.sqrt((radial * radial).sum(axis=2)).max(axis=1) * half
        t0, t1 = np.empty_like(B.tris), np.empty_like(B.tris)
        t0[sel], t1[sel] = rel @ q0.T + c, rel @ q1.T + c
        return t0, t1, sag

    return _swept_loop(A, B, np.minimum(c0, c1) - cr[:, None], np.maximum(c0, c1) + cr[:, None], cap, decide, budget, deadline,
                       place, _HULL_INDEX, lambda ta, hull: _inside_hulls(ta[:, 0, :], hull))
