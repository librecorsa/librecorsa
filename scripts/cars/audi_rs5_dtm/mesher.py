"""Polygonising field.py's solid: surface nets, projection onto the surface, outlines cut through the triangles, and
simplification (meshoptimizer, through simplify.mjs) that keeps those outlines. numpy only."""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from field import at as field_at

HERE = os.path.dirname(os.path.abspath(__file__))


def surface_nets(fn, lo, hi, h):
    """Triangles of fn = 0 in the box lo..hi at cell size h: (verts, tris), wound outwards"""
    ax = [np.arange(l, u + h, h, dtype=np.float64) for l, u in zip(lo, hi)]
    F = np.asarray(fn(ax[0][:, None, None], ax[1][None, :, None], ax[2][None, None, :]))
    F = np.broadcast_to(F, tuple(len(a) for a in ax)).astype(np.float32)
    S = F < 0
    nx, ny, nz = S.shape
    cnt = np.zeros((nx - 1, ny - 1, nz - 1), dtype=np.uint8)
    for i in (0, 1):
        for j in (0, 1):
            for k in (0, 1):
                cnt += S[i: nx - 1 + i, j: ny - 1 + j, k: nz - 1 + k]
    act = np.argwhere((cnt > 0) & (cnt < 8))
    index = np.full(cnt.shape, -1, dtype=np.int32)
    index[act[:, 0], act[:, 1], act[:, 2]] = np.arange(len(act))
    corner = np.array([(i, j, k) for i in (0, 1) for j in (0, 1) for k in (0, 1)])
    C = np.stack([F[act[:, 0] + c[0], act[:, 1] + c[1], act[:, 2] + c[2]] for c in corner], axis=1)
    acc = np.zeros((len(act), 3))
    num = np.zeros(len(act))
    for a in range(8):
        for b in range(a + 1, 8):
            if np.abs(corner[a] - corner[b]).sum() != 1:
                continue
            fa, fb = C[:, a], C[:, b]
            hit = (fa < 0) != (fb < 0)
            t = np.where(hit, fa / np.where(hit, fa - fb, 1), 0)
            acc += np.where(hit[:, None], corner[a] + t[:, None] * (corner[b] - corner[a]), 0)
            num += hit
    V = (act + acc / num[:, None]) * h + np.array(lo)
    quads = []
    for axis in range(3):
        a, b = (axis + 1) % 3, (axis + 2) % 3
        s0 = [slice(None)] * 3
        s1 = [slice(None)] * 3
        s0[axis], s1[axis] = slice(0, -1), slice(1, None)
        A, B = S[tuple(s0)], S[tuple(s1)]
        E = np.argwhere(A != B)
        lim = np.array(cnt.shape)
        ok = (E[:, a] > 0) & (E[:, b] > 0) & (E[:, a] < lim[a]) & (E[:, b] < lim[b]) & (E[:, axis] < lim[axis])
        E = E[ok]
        inside_first = A[E[:, 0], E[:, 1], E[:, 2]]
        def cell(da, db):
            c = E.copy()
            c[:, a] -= da
            c[:, b] -= db
            return index[c[:, 0], c[:, 1], c[:, 2]]
        q = np.stack([cell(1, 1), cell(0, 1), cell(0, 0), cell(1, 0)], axis=1)
        q[~inside_first] = q[~inside_first][:, ::-1]
        quads.append(q)
    Q = np.concatenate(quads)
    Q = Q[(Q >= 0).all(axis=1)]
    # split each quad along its shorter diagonal
    d1 = np.linalg.norm(V[Q[:, 0]] - V[Q[:, 2]], axis=1)
    d2 = np.linalg.norm(V[Q[:, 1]] - V[Q[:, 3]], axis=1)
    k = d1 <= d2
    T = np.concatenate([Q[k][:, [0, 1, 2]], Q[k][:, [0, 2, 3]], Q[~k][:, [0, 1, 3]], Q[~k][:, [1, 2, 3]]])
    return V, T, F


def grid_normals(V, F, lo, h):
    """Unit normals at V from the sampled field (previews: quicker than the field's own gradient)"""
    G = np.gradient(F, h)
    p = (V - np.array(lo)) / h
    i = np.clip(np.floor(p).astype(int), 0, np.array(F.shape) - 2)
    t = p - i
    N = np.zeros_like(V)
    for a in (0, 1):
        for b in (0, 1):
            for c in (0, 1):
                w = np.where(a, t[:, 0], 1 - t[:, 0]) * np.where(b, t[:, 1], 1 - t[:, 1]) * np.where(c, t[:, 2], 1 - t[:, 2])
                for k in range(3):
                    N[:, k] += w * G[k][i[:, 0] + a, i[:, 1] + b, i[:, 2] + c]
    return N / np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)


def project(fn, V, gradient, limit, steps=3):
    """Newton steps onto fn = 0, none longer than `limit`"""
    V = V.copy()
    for _ in range(steps):
        f = field_at(fn, V)
        g = gradient(fn, V)
        d = -(f / np.maximum((g * g).sum(axis=1), 0.05))[:, None] * g
        n = np.linalg.norm(d, axis=1, keepdims=True)
        V += d * np.minimum(1, limit / np.maximum(n, 1e-12))
    return V


class Mesh:
    """Triangles with a zone number each; vertices are shared across zones until `wedge`"""

    def __init__(self, V, T, zone=None):
        self.V, self.T = V, T
        self.zone = np.zeros(len(T), dtype=np.int32) if zone is None else zone
        self.names = ["body"]

    def cut(self, g, eps=2e-4, where=None):
        """Split the triangles crossed by g = 0 (g: a function of the vertices). `where`: a mask of the triangles that
        may be split (default all)."""
        v = np.asarray(g(self.V), dtype=np.float64)
        v = np.where(np.abs(v) < eps, 0.0, v)
        T, Z = self.T, self.zone
        s = np.sign(v[T])
        crossed = (s.max(axis=1) > 0) & (s.min(axis=1) < 0)
        if where is not None:
            crossed &= where(self.V[T].mean(axis=1))
        if not crossed.any():
            return self
        X, SX, ZX = T[crossed], s[crossed], Z[crossed]
        # unique crossed edges get one new vertex each
        E = np.concatenate([X[:, [0, 1]], X[:, [1, 2]], X[:, [2, 0]]])
        ES = np.concatenate([SX[:, [0, 1]], SX[:, [1, 2]], SX[:, [2, 0]]])
        hit = ES[:, 0] * ES[:, 1] < 0
        key = np.sort(E, axis=1)
        k = key[:, 0].astype(np.int64) * len(self.V) + key[:, 1]
        uk, inv = np.unique(k[hit], return_inverse=True)
        a, b = uk // len(self.V), uk % len(self.V)
        t = v[a] / (v[a] - v[b])
        new = self.V[a] + t[:, None] * (self.V[b] - self.V[a])
        eid = np.full(len(E), -1, dtype=np.int64)
        eid[hit] = inv + len(self.V)
        eid = eid.reshape(3, -1).T                       # per crossed triangle: new vertex on edge 01, 12, 20
        out, oz = [T[~crossed]], [Z[~crossed]]
        nhit = (eid >= 0).sum(axis=1)
        # one corner on the line: the opposite edge is cut
        one = nhit == 1
        for e in range(3):
            m = one & (eid[:, e] >= 0)
            p, q, r = X[m][:, e], X[m][:, (e + 1) % 3], X[m][:, (e + 2) % 3]
            n = eid[m][:, e]
            out += [np.stack([p, n, r], 1), np.stack([n, q, r], 1)]
            oz += [ZX[m], ZX[m]]
        # two edges cut: the corner they share is alone on its side
        two = nhit == 2
        for e in range(3):
            m = two & (eid[:, e] < 0)                    # edge e whole, corner e + 2 alone
            p, q, r = X[m][:, e], X[m][:, (e + 1) % 3], X[m][:, (e + 2) % 3]
            nq, nr = eid[m][:, (e + 1) % 3], eid[m][:, (e + 2) % 3]   # on q-r, on r-p
            out += [np.stack([nq, r, nr], 1), np.stack([p, q, nq], 1), np.stack([p, nq, nr], 1)]
            oz += [ZX[m]] * 3
        self.V = np.concatenate([self.V, new])
        self.T = np.concatenate(out)
        self.zone = np.concatenate(oz)
        return self

    def centroids(self):
        return self.V[self.T].mean(axis=1)

    def paint(self, name, g, only=None, cut=True, where=None):
        """Cut along g = 0 and give the triangles inside (g < 0, and `only` true at their centres) the zone `name`"""
        if cut:
            self.cut(g, where=where)
        c = self.centroids()
        m = np.asarray(g(c)) < 0
        if only is not None:
            m &= only(c)
        if name not in self.names:
            self.names.append(name)
        self.zone[m] = self.names.index(name)
        return int(m.sum())

    def drop(self, name):
        k = self.zone != self.names.index(name)
        self.T, self.zone = self.T[k], self.zone[k]

    def weld_degenerate(self):
        T = self.T
        k = (T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 0] != T[:, 2])
        p = self.V[T]
        k &= np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) > 1e-14
        self.T, self.zone = T[k], self.zone[k]
        return self

    def wedge(self):
        """Vertices split between zones: (V, T, zone per vertex, zone per triangle)"""
        key = self.T.astype(np.int64) * (len(self.names) + 1) + self.zone[:, None]
        u, inv = np.unique(key.ravel(), return_inverse=True)
        vi = u // (len(self.names) + 1)
        return self.V[vi], inv.reshape(-1, 3).astype(np.int32), (u % (len(self.names) + 1)).astype(np.int32), self.zone.copy()


def simplify(V, T, zone_v, N, target, error, keep=None, weights=(0.35, 0.35, 0.35), flags=("ErrorAbsolute",)):
    """meshoptimizer's attribute-aware simplifier. V may hold several vertices at one place (one per zone): it treats
    those as seams and moves both sides together. `error` in metres; `keep`: vertices that must stay."""
    with tempfile.TemporaryDirectory() as d:
        V.astype("<f4").tofile(os.path.join(d, "v.bin"))
        T.astype("<u4").tofile(os.path.join(d, "t.bin"))
        N.astype("<f4").tofile(os.path.join(d, "n.bin"))
        (np.zeros(len(V), np.uint8) if keep is None else keep.astype(np.uint8)).tofile(os.path.join(d, "l.bin"))
        with open(os.path.join(d, "job.json"), "w") as f:
            json.dump({"target": int(target) * 3, "error": float(error), "weights": list(weights), "flags": list(flags)}, f)
        r = subprocess.run(["node", os.path.join(HERE, "simplify.mjs"), d], capture_output=True, text=True)
        if r.returncode:
            raise RuntimeError(r.stderr)
        T2 = np.fromfile(os.path.join(d, "out.bin"), dtype="<u4").reshape(-1, 3).astype(np.int32)
    return T2, r.stdout.strip()


def refine(fn, gradient, V, T, where, angle=9.0, shortest=0.0022, rounds=3):
    """Halve the edges over which the surface turns more than `angle` degrees and put the new vertices on it, so that a
    tight fillet has enough triangles across it. `where`: a mask of the points that may be touched."""
    lim = np.cos(np.radians(angle))
    for _ in range(rounds):
        g = gradient(fn, V)
        g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
        E = np.sort(np.stack([T, np.roll(T, -1, 1)], 2).reshape(-1, 2), axis=1)         # edges 01, 12, 20
        key, first, inv = np.unique(E[:, 0].astype(np.int64) * len(V) + E[:, 1], return_index=True, return_inverse=True)
        e = E[first]
        split = ((g[e[:, 0]] * g[e[:, 1]]).sum(1) < lim) & (np.linalg.norm(V[e[:, 0]] - V[e[:, 1]], axis=1) > shortest)
        split[split] = where(V[e[split]].mean(1))
        if not split.any():
            break
        mid = V[e[split]].mean(1)
        mid = project(fn, mid, gradient, 0.002, steps=2)
        nid = np.full(len(e), -1, np.int64)
        nid[split] = np.arange(split.sum()) + len(V)
        M_ = nid[inv].reshape(-1, 3)
        V = np.concatenate([V, mid])
        n = (M_ >= 0).sum(1)
        out = [T[n == 0]]
        a, b, c = T[n == 3].T
        x, y, z = M_[n == 3].T
        out += [np.stack(q, 1) for q in ((a, x, z), (x, b, y), (z, y, c), (x, y, z))]
        for k in range(3):
            m = (n == 1) & (M_[:, k] >= 0)
            a, b, c, x = T[m, k], T[m, (k + 1) % 3], T[m, (k + 2) % 3], M_[m, k]
            out += [np.stack([a, x, c], 1), np.stack([x, b, c], 1)]
            m = (n == 2) & (M_[:, k] < 0)                                              # edge k whole
            a, b, c, y, z = T[m, k], T[m, (k + 1) % 3], T[m, (k + 2) % 3], M_[m, (k + 1) % 3], M_[m, (k + 2) % 3]
            out += [np.stack([a, b, y], 1), np.stack([a, y, z], 1), np.stack([z, y, c], 1)]
        T = np.concatenate(out).astype(T.dtype)
    return V, T


def simplify_tiled(V, T, N, error, turn, size=0.5, passes=(0.0, 0.5, 0.25)):
    """`simplify` in cubes of `size` metres with their borders held, then again with the cubes moved. meshoptimizer
    works in single precision on coordinates scaled to what it is given: over a whole car its rounding is a millimetre
    at the far end, and a normal's weight grows with the length. `turn`: the error in metres that a normal one radian
    out counts for."""
    def one(k):
        v, t, n = compact(V, T[k], N)
        used = np.unique(T[k])
        w = turn / max(np.ptp(v, axis=0).max(), 1e-6)
        t, _ = simplify(v - v.min(0), t, None, n, 1, error, weights=(w,) * 3, flags=("ErrorAbsolute", "LockBorder"))
        return used[t]

    with ThreadPoolExecutor(4) as pool:
        for off in passes:
            cell = np.floor(V[T].mean(1) / size + off).astype(np.int64)
            _, inv = np.unique(cell, axis=0, return_inverse=True)
            inv = inv.ravel()
            o = np.argsort(inv, kind="stable")
            parts = np.split(o, np.nonzero(np.diff(inv[o]))[0] + 1)
            T = np.concatenate(list(pool.map(one, parts))).astype(T.dtype)
    return T


def compact(V, T, *attrs):
    used = np.zeros(len(V), bool)
    used[T.ravel()] = True
    remap = np.cumsum(used) - 1
    return (V[used], remap[T].astype(np.int32)) + tuple(a[used] for a in attrs)


def border_loops(T):
    """Directed boundary edges of a triangle set chained into loops of vertex indices"""
    E = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    s = set(map(tuple, E.tolist()))
    nxt = {}
    for a, b in s:
        if (b, a) not in s:
            nxt.setdefault(a, []).append(b)
    loops = []
    while nxt:
        a = next(iter(nxt))
        loop = [a]
        while True:
            outs = nxt.get(loop[-1])
            if not outs:
                break
            b = outs.pop()
            if not outs:
                del nxt[loop[-1]]
            if b == a:
                break
            loop.append(b)
        loops.append(loop)
    return loops
