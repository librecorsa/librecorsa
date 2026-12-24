"""
The paint's map: every painted panel unfolded flat onto one square picture, so that a livery is a picture of its own.

A piece is one panel, cut only along its shut lines and never mirrored: the two doors are two pieces, so lettering reads the right
way round on both. Each is unfolded with as little stretch as its shape allows, to the same scale, and turned the way it is seen from
outside the car: the sides upright, whatever faces up with the nose to the left, the nose from ahead. One rule for every livery drawn on it: the start
number on the roof reads from behind the car (paint_canvas.py, on_roof), the one on the bonnet from ahead. A piece's rolled edges and flanges show the
gutter beside it, which every livery gets filled with the edge's own colours (paint_canvas.py, spread), so its colour runs on round the edge.
Where the pieces lie is in LAYOUT, worked out once by pack(): empty it to have the next build look for places again.
"""
import math

import numpy as np

from smooth import unit

PAINT = "body_paint_primary"
SIZE = 4096                      # the picture's width and height in texels, for the player's car
SCALE = 1.0                      # millimetres a texel
GUTTER = 4                       # texels kept clear round every piece, for its colour to run on into
ASIDE = np.array([1.0, 0.0])     # a rolled edge is laid beside its piece, but one whole picture further: it looks the same there, and nobody can draw on it by mistake
# the pieces: which panel, which side of the car (0: both), and how it is looked at
PIECES = {"nose": ("nose", 0, "front"), "bonnet": ("bonnet", 0, "top"), "roof": ("roof", 0, "top"), "hatch": ("hatch", 0, "top"), "deck": ("deck", 0, "top"),
          "banner": ("banner", 0, "front"), "tail": ("tail", 0, "back"), "wing_top": ("wing_top", 0, "top"), "wing_under": ("wing_under", 0, "under")}
for _s, _k in (("left", 1), ("right", -1)):
    PIECES.update({f"{n}_{_s}": (n, _k, "side") for n in ("wing", "door", "cheek", "quarter", "plate")})
    PIECES[f"mirror_{_s}"] = ("mirror", _k, "top")
PARTS = {"mirror": "mirrors", "plate": "wing_plane"}         # the parts that aren't called what their panel is ("plate": the rear wing's end plates)
# where each piece's middle lies on the picture (texels, from the left and from the top), and by how many quarter turns it is turned; some lie at a slant, to fit. A livery's picture
# depends on it
LAYOUT = {"banner": (699.2, 1585.7, 1), "bonnet": (3405.4, 2451.5, 1), "cheek_left": (649.5, 519.7, 1), "cheek_right": (1543.7, 3033.5, 2), "deck": (691.3, 3038.6, 2),
          "door_left": (1204.4, 1652.4, 3), "door_right": (2004.5, 1588.4, 1), "hatch": (1333.3, 609.9, 0), "mirror_left": (3419.0, 519.1, 0), "mirror_right": (2131.0, 3535.1, 0),
          "nose": (2620.0, 2045.0, 1), "plate_left": (3686.1, 2491.7, 3), "plate_right": (755.7, 806.1, 0), "quarter_left": (3647.6, 870.3, 2.87778),
          "quarter_right": (2446.8, 583.6, 0.12222), "roof": (1454.6, 3028.6, 2), "tail": (891.3, 170.5, 2), "wing_left": (3150.7, 3712.1, 0), "wing_right": (321.8, 1283.7, 1.08889),
          "wing_top": (168.2, 3162.0, 0), "wing_under": (1274.0, 3974.4, 0)}

ROUNDS = {"banner": 1500}        # a long thin arc takes the solver many more steps than the rest


def views(kind, side):
    """What runs to the right and what runs up in a piece's picture"""
    if kind == "side":
        return np.array([0.0, side, 0.0]), np.array([0.0, 0.0, 1.0])
    if kind == "front":
        return np.array([1.0, 0.0, 0.0]), np.array([0.0, 0.0, 1.0])
    if kind == "back":
        return np.array([-1.0, 0.0, 0.0]), np.array([0.0, 0.0, 1.0])
    if kind == "under":                                              # (from below and behind: what is nearer to the eye stands higher)
        return np.array([-1.0, 0.0, 0.0]), np.array([0.0, 1.0, 0.0])
    return np.array([0.0, 1.0, 0.0]), np.array([-1.0, 0.0, 0.0])


def whole(T):
    """Which triangles of a sheet hang together by their edges with most of the others: a sliver in a sharp corner may touch the rest in one point only"""
    parent = np.arange(len(T))

    def root(i):
        while parent[i] != i:
            parent[i] = i = parent[parent[i]]
        return i
    first = {}
    for i, t in enumerate(T.tolist()):
        for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
            k = first.setdefault((min(a, b), max(a, b)), i)
            parent[root(i)] = root(k)
    of = np.array([root(i) for i in range(len(T))])
    return of == np.bincount(of).argmax()


def unwrap(V, T, rounds=60):
    """A sheet of triangles laid flat with the least stretch, in metres (Blender's solver, `rounds` steps of it). Slivers that only touch it in a corner go on past its edge"""
    main = whole(T)
    if not main.all():
        use = np.unique(T[main])
        at = np.full(len(V), -1)
        at[use] = np.arange(len(use))
        q = np.zeros((len(V), 2))
        q[use] = unwrap(V[use], at[T[main]], rounds)
        rest = np.nonzero(at < 0)[0]
        if len(rest):
            q[rest] = carried_on(q[use], V[use], at[T[main]], V[rest], far=0.03, texel=1.0, down=False)
        return q
    import bpy
    me = bpy.data.meshes.new("unwrap")
    me.from_pydata([tuple(v) for v in V], [], [tuple(int(i) for i in t) for t in T])
    me.uv_layers.new(name="UVMap")
    o = bpy.data.objects.new("unwrap", me)
    bpy.context.scene.collection.objects.link(o)
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.unwrap(method="MINIMUM_STRETCH", fill_holes=True, correct_aspect=False, iterations=rounds, no_flip=True, margin=0.0)
    bpy.ops.object.mode_set(mode="OBJECT")
    uv = np.empty(2 * len(me.loops), np.float32)
    me.uv_layers[0].data.foreach_get("uv", uv)
    at = np.empty(len(me.loops), np.int32)
    me.loops.foreach_get("vertex_index", at)
    q = np.zeros((len(V), 2))
    q[at] = uv.reshape(-1, 2)
    bpy.data.objects.remove(o, do_unlink=True)
    bpy.data.meshes.remove(me)
    a, b, c = (V[T[:, k]] for k in range(3))
    real = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1).sum()
    return q * math.sqrt(real / flat_area(q, T).__abs__().sum())


def flat_area(q, T):
    a, b, c = (q[T[:, k]] for k in range(3))
    d, e = b - a, c - a
    return 0.5 * (d[:, 0] * e[:, 1] - d[:, 1] * e[:, 0])


def upright(q, V, w, kind, side):
    """The flat piece turned, never mirrored, to lie the way it is seen from outside; weighted by the points' share w of its area"""
    right, up = views(kind, side)
    want = np.stack([V @ right, V @ up], 1)
    q, want = q - (q * w[:, None]).sum(0), want - (want * w[:, None]).sum(0)
    c, s = (w * (q * want).sum(1)).sum(), (w * (q[:, 0] * want[:, 1] - q[:, 1] * want[:, 0])).sum()
    a = math.atan2(s, c)
    return q @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])


def stretch(q, V, T):
    """Each triangle's longest and shortest stretch on the picture, and its area on the car"""
    a, b, c = (V[T[:, k]] for k in range(3))
    n = np.cross(b - a, c - a)
    area = 0.5 * np.linalg.norm(n, axis=1)
    x = unit(b - a)
    y = np.cross(unit(n), x)
    M = np.stack([np.stack([((b - a) * x).sum(1), ((c - a) * x).sum(1)], 1), np.stack([0 * area, ((c - a) * y).sum(1)], 1)], 1)
    Q = np.stack([q[T[:, 1]] - q[T[:, 0]], q[T[:, 2]] - q[T[:, 0]]], 2)
    ok = area > 1e-9
    s = np.linalg.svd(Q[ok] @ np.linalg.inv(M[ok]), compute_uv=False)
    return s[:, 0], s[:, 1], area[ok]


def pieces(P):
    """Every piece on its own: {name: (part, piece's number in it, flat points in metres)}"""
    out = {}
    for name, (panel, side, kind) in PIECES.items():
        p = P.get(PARTS.get(panel, panel))
        if p is None:
            continue
        size = lambda i: np.linalg.norm(np.cross(*(p.V[i][local(p, i)[:, k]] - p.V[i][local(p, i)[:, 0]] for k in (1, 2))), axis=1).sum()
        mine = [i for i, m in enumerate(p.pieces()) if m == PAINT and (side == 0 or side * p.V[i][:, 0].mean() > 0)]
        i = max(mine, key=size)
        V, T = p.V[i], local(p, i)
        q = p.flat[i] if i in p.flat else unwrap(V, T, ROUNDS.get(name, 60))
        if flat_area(q, T).sum() < 0:
            q = q * [-1, 1]
        w = np.zeros(len(V))
        np.add.at(w, T.ravel(), np.repeat(np.abs(flat_area(q, T)), 3))
        out[name] = (p, i, upright(q, V, w / w.sum(), kind, side))
    return out


def local(p, i):
    """The triangles of a part's piece, counted from its own first point"""
    return p.T[i] - sum(len(v) for v in p.V[:i])


def placed(name, q):
    """A piece's flat points in the picture: texels from its left and top edge"""
    x, y, quarter = LAYOUT[name]
    q = turned(q, quarter) * 1e3 / SCALE
    lo, hi = q.min(0), q.max(0)
    q = q - 0.5 * (lo + hi)
    return np.stack([x + q[:, 0], y - q[:, 1]], 1)


def coordinates(t):
    """Texture coordinates of a place in the picture, the way Blender counts them: up from the lower left corner"""
    return np.stack([t[:, 0] / SIZE, 1 - t[:, 1] / SIZE], 1)


def lay(P):
    """Gives every painted piece of the car its place on the picture"""
    report = {}
    flat = pieces(P)
    if set(PIECES) - set(LAYOUT) and not set(PIECES) - set(flat):
        LAYOUT.clear()
        LAYOUT.update(pack({k: (q, local(p, i)) for k, (p, i, q) in flat.items()}))
    for name, (p, i, q) in flat.items():
        if name not in LAYOUT:
            print("no place on the map for", name, flush=True)
            p.U[i] = np.zeros((len(p.V[i]), 2))
            continue
        t = placed(name, q)
        p.U[i] = coordinates(t)
        hi, lo, area = stretch(q, p.V[i], local(p, i))
        order = np.argsort(hi)
        k = np.searchsorted(np.cumsum(area[order]), 0.98 * area.sum())
        report[name] = (round(float(area.sum()), 3), round(float(np.average(hi, weights=area)), 3), round(float(hi[order][min(k, len(hi) - 1)]), 3), round(float(lo.min()), 3))
        others = [p] + ([P["front_openings"]] if name == "nose" and "front_openings" in P else [])
        for o in others:
            for j, m in enumerate(o.pieces()):
                if m == PAINT and not (o is p and j == i) and j not in o.U and (PIECES[name][1] == 0 or PIECES[name][1] * o.V[j][:, 0].mean() > 0):
                    o.U[j] = coordinates(carried_on(t, p.V[i], local(p, i), o.V[j])) + ASIDE
    shared = clashes(P)
    print("on the map twice:", dict(shared) or "nothing", flush=True)
    assert sum(shared.values()) < 20, "two places of the car share a place on the map, so a livery can't draw on both"        # (a corner's texel or two may)
    return report


def clashes(P, size=2048, apart=0.01):
    """Where the paint of two places on the car, more than `apart` metres from each other, lies on the same texels of the map, one piece against itself too: {(part, part): texels}.
    The rolled edges don't count, as they lie aside"""
    from collections import Counter

    from paint_raster import shares, triangles
    V, T, U, name, n = [], [], [], [], 0
    for part, p in P.items():
        for i, m in enumerate(p.pieces()):
            if m == PAINT and i in p.U:
                V.append(p.V[i])
                U.append(p.U[i])
                T.append(local(p, i) + n)
                name += [part] * len(p.T[i])
                n += len(p.V[i])
    if not T:
        return Counter()
    V, T, U, name = np.concatenate(V), np.concatenate(T), np.concatenate(U), np.array(name)
    q = np.stack([U[:, 0], 1 - U[:, 1]], 1) * size
    out = Counter()
    # the last triangle on a texel against the first: where they aren't the same place, two lie there
    order = np.arange(len(T))[::-1]
    a, b = triangles(q, T, (size, size), inside=-1e-6), triangles(q, T[order], (size, size), inside=-1e-6)
    y, x = np.nonzero(a >= 0)
    first, last = order[b[y, x]], a[y, x]
    at = []
    for which, tris in ((a, T), (b, T[order])):
        share, t = shares(q, tris, which)
        at.append((V[t] * share[..., None]).sum(1))
    far = np.linalg.norm(at[0] - at[1], axis=1) > apart
    out.update(zip(name[last[far]].tolist(), name[first[far]].tolist()))
    return out


def rim(T):
    """The edges of a sheet of triangles that only one of them has, from point to point the way the triangle turns"""
    E = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    key = np.sort(E, 1)
    _u, at, count = np.unique(key, axis=0, return_inverse=True, return_counts=True)
    return E[count[at.reshape(-1)] == 1]


def carried_on(t, V, T, W, far=3.0, texel=SCALE / 1e3, down=True):
    """Where the points W of a rolled edge go: past the nearest place on the piece's own edge, square to it, as far as the paint runs but no
    further than its gutter (`far` texels). `down`: the picture counts downwards"""
    E = rim(T)
    a, d = V[E[:, 0]], V[E[:, 1]] - V[E[:, 0]]
    out = np.empty((len(W), 2))
    way = t[E[:, 1]] - t[E[:, 0]]
    square = unit(np.stack([-way[:, 1], way[:, 0]], 1)) * (1 if down else -1)              # (the piece lies to the left of its edge)
    for k in range(0, len(W), 400):
        w = W[k:k + 400]
        u = np.clip(((w[:, None] - a) * d).sum(2) / np.maximum((d * d).sum(1), 1e-14), 0, 1)
        gap = np.linalg.norm(w[:, None] - a - u[..., None] * d, axis=2)
        j = gap.argmin(1)
        i = np.arange(len(w))
        out[k:k + 400] = t[E[j, 0]] + way[j] * u[i, j][:, None] + square[j] * np.minimum(gap[i, j] / texel, far)[:, None]
    return out


# ---------------------------------------------------------------------------------------------------------------------
# Working out where they lie
# ---------------------------------------------------------------------------------------------------------------------
def cover(q, T, cell):
    """Which cells of a grid the flat piece touches, with its gutter"""
    from paint_raster import triangles
    lo = q.min(0) - GUTTER - cell
    n = np.ceil((q.max(0) + GUTTER + cell - lo) / cell).astype(int)
    fine = 4
    got = triangles((q - lo) / cell * fine, T, (n[1] * fine, n[0] * fine)) >= 0
    r = int(math.ceil((GUTTER / cell) * fine)) + 1
    for _ in range(r):
        m = got.copy()
        m[1:] |= got[:-1]
        m[:-1] |= got[1:]
        m[:, 1:] |= got[:, :-1]
        m[:, :-1] |= got[:, 1:]
        got = m
    return got.reshape(n[1], fine, n[0], fine).any((1, 3)), lo


# degrees by which these may be turned as well, to lie better beside the others
SLANTS = {"wing_left": -8.0, "wing_right": 8.0, "quarter_left": -11.0, "quarter_right": 11.0}


def turned(q, quarter):
    a = quarter * math.pi / 2
    return q @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]])


def pack(flat, cell=8, hours=2.0, seed=1):
    """Looks for places for all the pieces ({name: (flat points, triangles)}) at SCALE. One after the other goes as deep into a corner of the picture as it can, the small ones last, into
    the holes of the others. The big ones' order, their corners and turns are then changed a little again and again, and a change stays if more finds room, or, less
    and less often, although it doesn't. It fills three quarters of the picture, so it takes long. Prints LAYOUT and returns it"""
    import time
    n = SIZE // cell
    shapes = {}
    for name, (q, T) in flat.items():
        slant = SLANTS.get(name, 0.0) / 90
        for quarter in [k + s for s in {0.0, slant} for k in range(4)]:
            r = turned(q, quarter) * [1e3 / SCALE, -1e3 / SCALE]
            m, lo = cover(r, T, cell)
            if max(m.shape) <= n:
                shapes.setdefault(name, []).append((quarter, m, 0.5 * (r.min(0) + r.max(0)) - lo, np.fft.rfft2(m[::-1, ::-1].astype(np.float32), (2 * n, 2 * n))))
    size = {k: int(v[0][1].sum()) for k, v in shapes.items()}
    whole_ = sum(size.values())
    big = sorted((k for k in size if size[k] > 0.02 * n * n), key=lambda k: -size[k])
    small = sorted((k for k in size if k not in big), key=lambda k: -size[k])
    print("used", whole_ / n ** 2, flush=True)
    rng = np.random.default_rng(seed)

    def place(order, turn, corner):
        used, where = np.zeros((n, n), np.float32), {}
        for name in order + small:
            F, found = np.fft.rfft2(used, (2 * n, 2 * n)), None
            for k, (quarter, m, mid, G) in enumerate(shapes[name]):
                if turn.get(name, k) != k:
                    continue
                h, w = m.shape
                y, x = np.nonzero(np.fft.irfft2(F * G, (2 * n, 2 * n))[h - 1:n, w - 1:n] < 0.5)
                if len(y):
                    c = corner[name]
                    a, b = (n - h - y if c & 1 else y), (n - w - x if c & 2 else x)
                    cost = 3 * b + a if c & 4 else 3 * a + b
                    j = int(np.argmin(cost))
                    if found is None or cost[j] < found[0]:
                        found = cost[j], quarter, x[j], y[j], m, mid
            if found:
                _c, quarter, x, y, m, mid = found
                used[y:y + m.shape[0], x:x + m.shape[1]] += m
                where[name] = (round(float(x * cell + mid[0]), 1), round(float(y * cell + mid[1]), 1), round(quarter, 5))
        return sum(size[k] for k in where), where
    plan = [big[i] for i in rng.permutation(len(big))], {}, {k: int(rng.integers(0, 8)) for k in size}
    now, where = place(*plan)
    best, kept, t = now, where, time.time()
    while len(where) < len(flat) and time.time() - t < 3600 * hours:
        order, turn, corner = list(plan[0]), dict(plan[1]), dict(plan[2])
        for _ in range(rng.integers(1, 4)):
            what, k = rng.random(), big[rng.integers(0, len(big))]
            if what < 0.55:
                order.remove(k)
                order.insert(rng.integers(0, len(order) + 1), k)
            elif what < 0.8:
                corner[k] = int(rng.integers(0, 8))
            elif rng.random() < 0.3:
                turn.pop(k, None)
            else:
                turn[k] = int(rng.integers(0, len(shapes[k])))
        got, where = place(order, turn, corner)
        heat = 0.03 * whole_ * max(0.0, 1 - (time.time() - t) / (3600 * hours)) ** 1.5 + 1
        if got >= now or rng.random() < math.exp((got - now) / heat):
            plan, now = (order, turn, corner), got
        if got > best:
            best, kept = got, where
            print(round(time.time() - t), "s, placed", len(where), "of", len(flat), round(got / whole_, 3), flush=True)
    print("LAYOUT =", kept, flush=True)
    return kept
