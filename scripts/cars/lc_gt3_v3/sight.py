"""
What can be seen of the LC-GT3. Two things are worked out from the finished parts, by looking along rays: which triangles nobody can ever look at, wherever
the eye is, which are then left out; and how much light gets to each point of the engine bay, which is written on its points as a shade of grey.

Both are done with the bonnet off, through the glass, and without the wheels, which turn.
"""
import math

import numpy as np

from palette import TABLE

CLEAR = [k for k, d in TABLE.items() if "alpha" in d or "honeycomb" in d]
AWAY = ("bonnet",)                             # parts that come off
FAR = 0.30                                     # a triangle that sees nothing this far away, in any direction, is shut in
REACH, DARK = 0.42, 0.34                       # how far off a thing still takes light away, and what is left where no light gets to


def directions(n):
    g = (1 + 5 ** 0.5) / 2
    z = 1 - (2 * np.arange(n) + 1) / n
    a = 2 * math.pi * np.arange(n) / g
    return np.stack([np.sqrt(1 - z * z) * np.cos(a), np.sqrt(1 - z * z) * np.sin(a), z], 1)


def solid(P):
    """Everything that stands in the way, as a tree to look through"""
    from mathutils.bvhtree import BVHTree
    V, T, k = [], [], 0
    for name, p in P.items():
        if p.n and not name.startswith(AWAY):
            v, _n, t = p.arrays()
            t = t[[m not in CLEAR for m in p.M]]
            V.append(v)
            T.append(t + k)
            k += len(v)
    return BVHTree.FromPolygons(np.concatenate(V).tolist(), np.concatenate(T).tolist())


def turned(D, n, rng):
    """n copies of the directions D, each turned another way"""
    out = []
    for _ in range(n):
        q, r = np.linalg.qr(rng.standard_normal((3, 3)))
        out.append(rng.permutation(D @ (q * np.sign(np.diag(r)))))
    return np.stack(out)


def drop_hidden(P, keep=()):
    """Takes out the triangles that are shut in; `keep`: materials that are left alone. How many went, by part"""
    from mathutils import Vector
    rng = np.random.default_rng(5)
    # each triangle is looked out from at seven places, in 90 directions of its own at each; one that shares an edge with a triangle that is seen
    # may peep out by a corner, so it is looked out from at sixteen more
    first = np.array([(1, 1, 1), (2.8, 0.1, 0.1), (0.1, 2.8, 0.1), (0.1, 0.1, 2.8), (1.45, 1.45, 0.1), (0.1, 1.45, 1.45), (1.45, 0.1, 1.45)]) / 3
    more = np.concatenate([[(a, 1 - a, 0.004), (0.004, a, 1 - a), (1 - a, 0.004, a)] for a in (0.12, 0.31, 0.69, 0.88)] + [rng.dirichlet((1, 1, 1), 4)])
    tree = solid(P)

    def looks_out(C, n, places, D, rays):
        at = np.einsum("sk,kc->sc", places, C) + n * 2e-4
        lean = D @ n > 0.03
        return any(tree.ray_cast(Vector(at[s]), rays[s][j], FAR)[0] is None for s in range(len(places)) for j in np.flatnonzero(lean[s]))
    sets = [(q, turned(directions(90), len(q), rng)) for q in (first, more)]
    sets = [(q, D, [[Vector(d) for d in k] for k in D]) for q, D in sets]
    gone = {}
    for name, p in P.items():
        if not p.n:
            continue
        V, _N, T = p.arrays()
        C = V[T]
        n = np.cross(C[:, 1] - C[:, 0], C[:, 2] - C[:, 0])
        n /= np.maximum(np.linalg.norm(n, axis=1), 1e-12)[:, None]
        seen = np.array([m in keep or m in CLEAR or looks_out(C[i], n[i], *sets[0]) for i, m in enumerate(p.M)])
        _u, k = np.unique(np.round(V / 1e-5).astype(np.int64), axis=0, return_inverse=True)
        k = np.sort(k.reshape(-1)[T], axis=1)
        edges = np.stack([k[:, [0, 1]], k[:, [1, 2]], k[:, [0, 2]]], 1)
        edges = edges[..., 0] * (k.max() + 1) + edges[..., 1]
        for i in np.flatnonzero(~seen & np.isin(edges, edges[seen]).any(1)):
            seen[i] = looks_out(C[i], n[i], *sets[1])
        if not seen.all():
            gone[name] = int((~seen).sum())
            ends = np.cumsum([0] + [len(t) for t in p.T])
            p.T = [t[seen[a:b]] for t, a, b in zip(p.T, ends[:-1], ends[1:])]
            p.M = [m for m, s in zip(p.M, seen) if s]
    return gone


def light(P, names, rays=40):
    """How much light each point of these parts gets from round about, 0 to 1, as `shade` on the part. A point's light is the mean over the triangles
    round it, looked at a little way in from their corners, so that the end of a tube in its bracket doesn't darken the whole tube"""
    from mathutils import Vector
    tree, D = solid(P), directions(rays)
    inward = np.full((3, 3), 0.24) + 0.28 * np.eye(3)
    for name in names:
        p = P[name]
        V, N, T = p.arrays()
        _u, first, back = np.unique(np.round(np.concatenate([V / 1e-4, N * 20], 1)).astype(np.int64), axis=0, return_index=True, return_inverse=True)
        back = back.reshape(-1)
        at, n = np.einsum("ck,tkx->tcx", inward, V[T]).reshape(-1, 3), np.einsum("ck,tkx->tcx", inward, N[T]).reshape(-1, 3)
        total, count = np.zeros(len(first)), np.zeros(len(first))
        for k, v, m in zip(back[T.ravel()], at, n):
            d = m / max(np.linalg.norm(m), 1e-9) + D * 0.98    # (more of them along the normal, as light counts)
            q, light_ = Vector(v + m * 1.5e-3), 0.0
            for w in d / np.linalg.norm(d, axis=1)[:, None]:
                far = tree.ray_cast(q, Vector(w), REACH)[3]
                light_ += 1.0 if far is None else (far / REACH) ** 1.2
            total[k] += light_ / rays
            count[k] += 1
        p.shade = (DARK + (1 - DARK) * total / np.maximum(count, 1))[back]
