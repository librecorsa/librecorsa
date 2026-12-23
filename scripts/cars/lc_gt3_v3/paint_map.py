"""
The paint's map: every painted panel unfolded flat onto one square picture, so that a livery is a picture of its own.

A piece is one panel, cut only along its shut lines and never mirrored: the two doors are two pieces, so lettering reads the right
way round on both. Each is unfolded with as little stretch as its shape allows, to the same scale, and turned the way it is seen from
outside the car: the sides upright, whatever faces up with the nose to the left, the nose from ahead. One rule for every livery drawn on it: the start
number on the roof reads from behind the car (paint_canvas.py, on_roof), the one on the bonnet from ahead. A piece's rolled edges and flanges carry
its colour on round the edge. Where the pieces lie is in LAYOUT, worked out once by pack(): empty it to have the next build look for places again.
"""
import math

import numpy as np

from smooth import unit

PAINT = "body_paint_primary"
SIZE = 4096                      # the picture's width and height in texels, for the player's car
SCALE = 1.0                      # millimetres a texel
GUTTER = 4                       # texels kept clear round every piece, for its colour to run on into
# the pieces: which panel, which side of the car (0: both), and how it is looked at
PIECES = {"nose": ("nose", 0, "front"), "bonnet": ("bonnet", 0, "top"), "roof": ("roof", 0, "top"), "hatch": ("hatch", 0, "top"), "deck": ("deck", 0, "top"),
          "banner": ("banner", 0, "front"), "tail": ("tail", 0, "back"), "wing_top": ("wing_top", 0, "top"), "wing_under": ("wing_under", 0, "under")}
for _s, _k in (("left", 1), ("right", -1)):
    PIECES.update({f"{n}_{_s}": (n, _k, "side") for n in ("wing", "door", "cheek", "quarter", "plate")})
    PIECES[f"mirror_{_s}"] = ("mirror", _k, "top")
PARTS = {"mirror": "mirrors", "plate": "wing_plane"}         # the parts that aren't called what their panel is ("plate": the rear wing's end plates)
# where each piece's middle lies on the picture (texels, from the left and from the top), and by how many quarter turns it is turned. A livery's picture depends on it
LAYOUT = {"roof": (990.0, 982.5, 0), "quarter_left": (2238.0, 737.3, 0), "wing_left": (2619.3, 1316.4, 0), "banner": (787.7, 95.0, 2),
          "quarter_right": (1037.9, 2241.3, 0), "hatch": (3329.3, 277.9, 0), "bonnet": (2800.4, 2312.8, 0), "cheek_right": (188.7, 485.5, 0),
          "door_right": (576.4, 2929.2, 0), "nose": (3776.7, 1321.4, 3), "wing_right": (2107.3, 3172.4, 0), "mirror_left": (106.0, 870.1, 0),
          "door_left": (3488.4, 3393.2, 0), "cheek_left": (188.7, 1189.5, 0), "mirror_right": (730.0, 886.1, 0), "deck": (666.6, 3719.3, 3),
          "plate_right": (1570.0, 3850.0, 0), "plate_left": (2020.0, 3850.0, 0)}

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
    a = quarter * math.pi / 2
    q = q @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]]) * 1e3 / SCALE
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
        LAYOUT.update(pack(P))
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
                    o.U[j] = coordinates(carried_on(t, p.V[i], local(p, i), o.V[j]))
    return report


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


# an order in which they fit, for the search to start from
ORDER = ["roof", "banner", "quarter_left", "cheek_left", "mirror_right", "wing_left", "quarter_right", "bonnet", "wing_right", "deck", "cheek_right", "door_right", "hatch", "door_left", "mirror_left", "nose", "plate_right", "plate_left"]


def pack(P, cell=16, tries=900, seed=1):
    """Looks for places for all the pieces at SCALE: one after the other, each as far up and to the left as it goes; then the order is changed a little and kept
    if it got better. Prints LAYOUT and returns it"""
    flat = pieces(P)
    n = SIZE // cell
    shapes = {}
    for name, (p, i, q) in flat.items():
        for quarter in (0, 1, 2, 3):
            a = quarter * math.pi / 2
            r = q @ np.array([[math.cos(a), math.sin(a)], [-math.sin(a), math.cos(a)]]) * [1e3 / SCALE, -1e3 / SCALE]
            m, lo = cover(r, local(p, i), cell)
            shapes[name, quarter] = m, lo, 0.5 * (r.min(0) + r.max(0)), np.fft.rfft2(m[::-1, ::-1].astype(np.float32), (2 * n, 2 * n))
    size = {k: int(shapes[k, 0][0].sum()) for k in flat}
    print("used", sum(size.values()) / n ** 2, flush=True)

    def place(order, turns):
        used, where, deep = np.zeros((n, n), np.float32), {}, 0
        for name in order:
            F = np.fft.rfft2(used, (2 * n, 2 * n))
            found = None
            for quarter in ((0, 2) if PIECES[name][2] == "side" else (0, 1, 2, 3)):
                m, lo, mid, G = shapes[name, quarter]
                h, w = m.shape
                if h > n or w > n:
                    continue
                y, x = np.nonzero(np.fft.irfft2(F * G, (2 * n, 2 * n))[h - 1:n, w - 1:n] < 0.5)
                if not len(y):
                    continue
                cost = np.maximum(y + h, deep) * 4.0 + y + 0.6 * x + (0 if quarter == turns.get(name, 0) else 40)
                k = int(np.argmin(cost))
                if found is None or cost[k] < found[0]:
                    found = (cost[k], quarter, x[k], y[k])
            if found is None:
                continue
            _c, quarter, x, y = found
            m, lo, mid, _G = shapes[name, quarter]
            used[y:y + m.shape[0], x:x + m.shape[1]] += m
            deep = max(deep, y + m.shape[0])
            where[name] = (round(float(x * cell + mid[0] - lo[0]), 1), round(float(y * cell + mid[1] - lo[1]), 1), quarter)
        return (sum(size[k] for k in where), -deep), where
    rng = np.random.default_rng(seed)
    order, turns = [k for k in ORDER if k in flat], {}
    best, where = place(order, turns)
    for attempt in range(tries):
        if len(where) == len(flat):
            break
        new, t = list(order), dict(turns)
        for _ in range(rng.integers(1, 4)):
            i, j = rng.integers(0, len(new), 2)
            new.insert(j, new.pop(i))
        if rng.random() < 0.5:
            t[new[rng.integers(0, len(new))]] = int(rng.integers(0, 4))
        score, got = place(new, t)
        if score >= best:
            if score > best:
                print("try", attempt, "placed", len(got), "of", len(flat), "down to", -score[1] / n, flush=True)
            best, where, order, turns = score, got, new, t
    print("LAYOUT =", where, flush=True)
    return where
