"""
What can be seen of the LC-GT3. Two things are worked out from the finished parts, by looking along rays: which triangles nobody can ever look at, wherever
the eye is, which are then left out; and how much light gets to each point of the engine bay, which is written on its points as a shade of grey.

Both are done with the bonnet off, through the glass, and without the wheels, which turn.
"""
import math

import numpy as np

from cockpit import EYE
from palette import TABLE

CLEAR = [k for k, d in TABLE.items() if "alpha" in d or "honeycomb" in d]
AWAY = ("bonnet",)                             # parts that come off
FAR = 0.30                                     # a triangle that sees nothing this far away, in any direction, is shut in
BAY = "bay_"                                    # the parts under the bonnet: these stay only if an eye outside can see them
REACH, DARK = 0.42, 0.60                       # how far off a thing still takes light away, and what is left where no light gets to (the game darkens hollows once more by itself)


def directions(n):
    g = (1 + 5 ** 0.5) / 2
    z = 1 - (2 * np.arange(n) + 1) / n
    a = 2 * math.pi * np.arange(n) / g
    return np.stack([np.sqrt(1 - z * z) * np.cos(a), np.sqrt(1 - z * z) * np.sin(a), z], 1)


def eyes():
    """Where somebody may look from: all round the car, all over the cabin, and into the engine bay with the bonnet off"""
    D = directions(110)
    round_it = np.array([0, 0, 0.5]) + D[D[:, 2] > -0.75] * [2.6, 4.2, 2.6]
    cabin = np.array([(x, y, z) for x in (-0.50, -0.30, -0.10, 0.10, 0.30, 0.50) for y in (-0.20, 0.05, 0.30, 0.60) for z in (0.62, 0.80, 0.96, 1.10)] + [EYE])
    up = D[D[:, 2] > 0.12]
    bay = [np.array([0, -1.40, 0.55]) + up * r for r in (1.1, 2.6)]
    bay.append(np.array([(x, y, 0.98) for x in (-0.50, -0.25, 0.0, 0.25, 0.50) for y in (-1.95, -1.65, -1.35, -1.10)]))      # from close above
    bay.append(np.array([(s * x, y, z) for s in (1, -1) for x, y, z in ((1.7, -1.35, 0.40), (1.7, -1.80, 0.60), (1.7, -0.90, 0.60), (0.9, -1.35, -0.60), (0.3, -3.60, 0.45), (0.8, -3.40, 0.30))]))
    return np.concatenate([round_it, cabin]), np.concatenate(bay)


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


def drop_hidden(P, keep=(), whole=()):
    """Takes out the triangles that are shut in; `keep`, `whole`: materials and parts that are left alone. How many went, by part. Before one goes it is looked for once
    more, from every place in `eyes`. In the engine bay it is those alone that count"""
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

    def is_seen(C, n, places, E):
        at = places @ C + n * 2e-4
        E = E[(E - C.mean(0)) @ n > 0]
        for p in at:
            d = E - p
            far = np.linalg.norm(d, axis=1)
            d /= far[:, None]
            if any(tree.ray_cast(Vector(p), Vector(w), k)[0] is None for w, k in zip(d.tolist(), far.tolist())):
                return True
        return False
    car, bay = (rng.permutation(e) for e in eyes())
    both = np.concatenate([more, first])
    sets = [(q, turned(directions(90), len(q), rng)) for q in (first, more)]
    sets = [(q, D, [[Vector(d) for d in k] for k in D]) for q, D in sets]
    gone = {}
    for name, p in P.items():
        if not p.n or name in whole:
            continue
        V, _N, T = p.arrays()
        C = V[T]
        n = np.cross(C[:, 1] - C[:, 0], C[:, 2] - C[:, 0])
        n /= np.maximum(np.linalg.norm(n, axis=1), 1e-12)[:, None]
        inside = name.startswith(BAY)
        seen = np.array([m in keep or m in CLEAR or (is_seen(C[i], n[i], first, bay) if inside else looks_out(C[i], n[i], *sets[0])) for i, m in enumerate(p.M)])
        _u, k = np.unique(np.round(V / 1e-5).astype(np.int64), axis=0, return_inverse=True)
        k = np.sort(k.reshape(-1)[T], axis=1)
        edges = np.stack([k[:, [0, 1]], k[:, [1, 2]], k[:, [0, 2]]], 1)
        edges = edges[..., 0] * (k.max() + 1) + edges[..., 1]
        for i in np.flatnonzero(~seen & np.isin(edges, edges[seen]).any(1)):
            seen[i] = is_seen(C[i], n[i], more, bay) if inside else looks_out(C[i], n[i], *sets[1])
        if not inside:
            for i in np.flatnonzero(~seen):
                seen[i] = is_seen(C[i], n[i], both, car)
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
