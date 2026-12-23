"""What the cabin is put together from: linings that follow the body's form from inside, bent tubes, boxes, straps, hoses."""
import math

import numpy as np

import bay_print
import trim_sheet as D
import wheel_plan as W
from form import land
from milled import cloth, set_on, slab
from skin import REPEAT as OUTSIDE
from skin import WOVEN, Part, bar_skin, cap, frames, grid, grid_normals, panel, tube
from smooth import polyline_resample, unit
from turned import disc_cap, revolve
from wheel_print import TWILL

# the cabin's materials (palette.py); a name with "interior" or "seat" in it is kept readable in a dark cabin by the game
CARBON, FLOCK, CAGE, NYLON, BLACK, ALLOY = "interior_carbon", "interior_flock", "interior_cage", "trim_black_satin", "liner_black", "alloy_anodised"
CLOTH, BARE, DETAIL, PRINT, SUEDE = "seat_cloth", "alloy_bare", "interior_details", "interior_print", "grip_suede"
SHEETS = {DETAIL: D, bay_print.SHEET: bay_print}                                # the pictures of small stuff: the cabin's, and the engine bay's
REPEAT = {CARBON: TWILL, CLOTH: 0.030, FLOCK: 0.040, WOVEN: OUTSIDE}           # metres that one repeat of each cloth covers


def turn(axis, deg):
    """The matrix that turns by deg about x, y or z"""
    c, s = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    i, j = {"x": (1, 2), "y": (2, 0), "z": (0, 1)}[axis]
    M = np.eye(3)
    M[i, i] = M[j, j] = c
    M[i, j], M[j, i] = -s, s
    return M


def lining(p, form, fam, loops, sink, material, h=0.07, angle=9):
    """The inside of a piece of body: the same region of the form, `sink` further in, facing inwards. It reaches 3 mm past its
    outline, so that it crosses the strips that close its edges (reveal) and no light comes between"""
    t = Part("t")
    panel(t, form, fam, loops, material, corner=0.004, sink=sink, h=h, angle=angle, edge_h=0.05, edges=[(-0.006, 0.0, 0.0)] * len(loops))
    V, N, T = t.arrays()
    return p.add(V, -N, T[:, ::-1], material)


def reveal(p, form, run, d0, d1, material, towards=None):
    """The return round an opening: a strip along a line of the form from d0 to d1 under it, facing the point `towards`, or
    both ways"""
    run = polyline_resample(run, spacing=0.020)
    n = form.normal(run)
    A, B = run - n * d0, run - n * (d1 + 0.001)
    if towards is None:
        return bridge(p, A, B, material)
    return draped(p, np.stack([A, B]), material, out=np.asarray(towards, float) - 0.5 * (A + B))


def bridge(p, A, B, material):
    """A strip between two runs of as many points, seen from both sides"""
    G = np.stack([A, B])
    n = grid_normals(G) * 0.0002
    draped(p, G + n, material)
    return draped(p, G - n, material, flip=True)


def bent(points, r, step=12.0):
    """A run of straight bars with true bends of radius r (one for all, or one for each inner point) between them"""
    P = [np.asarray(q, float) for q in points]
    out = [P[0]]
    for i in range(1, len(P) - 1):
        a, b = P[i - 1] - P[i], P[i + 1] - P[i]
        la, lb = np.linalg.norm(a), np.linalg.norm(b)
        a, b = a / la, b / lb
        half = 0.5 * math.acos(np.clip(a @ b, -1, 1))
        rr = r[i - 1] if np.ndim(r) else r
        cut = min(rr / math.tan(half), 0.48 * la, 0.48 * lb)
        if math.pi - 2 * half < 0.03 or cut < 1e-5:
            out.append(P[i])
            continue
        rr = cut * math.tan(half)
        m = P[i] + unit(a + b) * rr / math.sin(half)
        u, w = unit(P[i] + a * cut - m), unit(P[i] + b * cut - m)
        full = math.acos(np.clip(u @ w, -1, 1))
        n = max(2, int(math.ceil(math.degrees(full) / step)))
        out += [m + rr * (math.sin(full * (1 - k / n)) * u + math.sin(full * k / n) * w) / math.sin(full) for k in range(n + 1)]
    return np.array(out + [P[-1]])


def bar(p, points, r=0.0190, material=CAGE, bend=0.09, segs=16, mirror=False):
    P = bent(points, bend) if len(points) > 2 else np.asarray(points, float)
    tube(p, P, r, material, segs=segs)
    if mirror:
        tube(p, P * [-1, 1, 1], r, material, segs=segs)
    return p


def plaque(w, h, r, step=30.0):
    """A rounded rectangle's outline about (0, 0), metres"""
    a, b, r = 5e2 * w, 5e2 * h, 1e3 * r
    return W.fillet([(a, b, r), (-a, b, r), (-a, -b, r), (a, -b, r)], step)


def box(p, at, size, material, M=None, r=0.006, bevel=0.002, edge=None, holes=(), colour=None, back=True):
    """A box with rounded corners and a bevel round its face: `size` is (x, y, z), its face towards +y, turned by M about its
    middle. In the trim sheet's material it takes one of its flat colours"""
    w, d, h = size
    t = Part("box")
    r = min(r, 0.49 * min(w, h))
    slab(t, [plaque(w, h, r, 15.0 if r > 0.009 else 30.0 if max(w, h) > 0.100 else 45.0)] + [np.asarray(q) for q in holes], -d / 2, d / 2, material, edge=edge, bevel=min(bevel, 0.4 * d), back=None if back else False, back_bevel=0.0)
    if material in SHEETS:
        coloured(t, 0, colour or "black")
    return p.merge(t.moved(np.eye(3) if M is None else M, at))


def weave(p, only=None):
    """Lays the cloth on every piece that has no picture of its own yet, straight on from the side it mostly faces; `only`: just on the
    pieces of this material"""
    for i, (V, N, m) in enumerate(zip(p.V, p.N, p.pieces())):
        if i not in p.U and only in (None, m):
            p.U[i] = cloth(REPEAT.get(m, TWILL))(V, N)
    return p


def brick(p, at, size, material, M=None, colour=None):
    """A plain box of twelve triangles, for what is too small or too far away for a bevel"""
    w, d, h = np.asarray(size, float) / 2
    M = np.eye(3) if M is None else np.asarray(M)
    q = Part("brick")
    for i, s in ((0, 1), (0, -1), (1, 1), (1, -1), (2, 1), (2, -1)):
        n = np.zeros(3)
        n[i] = s
        a, b = np.roll(n, 1) * s, np.roll(n, 2)
        V = np.array([(n + a * u + b * v) * (w, d, h) for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
        q.add(V, np.tile(n, (4, 1)), [[0, 1, 2], [0, 2, 3]] if np.cross(a, b) @ n > 0 else [[0, 2, 1], [0, 3, 2]], material)
    if material in SHEETS:
        coloured(q, 0, colour or "black")
    return p.merge(q.moved(M, at))


def loft(p, loops, material, caps=(False, False), out=None):
    """A skin through closed loops of as many points each"""
    G = np.stack([np.asarray(q, float) for q in loops])
    mid = G.mean(1, keepdims=True)
    shut = np.concatenate([G, G[:, :1]], 1)
    N = grid_normals(G, closed_v=True)
    N = np.concatenate([N, N[:, :1]], 1)
    if (N[:, :-1] * (G - mid)).sum() < 0:
        N = -N
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(shut[0], axis=0), axis=1))]
    deep = np.r_[0, np.cumsum(np.linalg.norm(np.diff(mid[:, 0], axis=0), axis=1))]
    p.U[len(p.V)] = np.stack(np.broadcast_arrays(far[None], deep[:, None]), -1).reshape(-1, 2) / REPEAT.get(material, TWILL)
    grid(p, shut, material, N=N)
    for k, on in ((0, caps[0]), (-1, caps[1])):
        if on:
            cap(p, G[k], material, (mid[k] - mid[1 if k == 0 else -2])[0])
    return p


def draped(p, G, material, **kw):
    """A sheet through a grid of points with its cloth laid along it, so that it runs true round every bend"""
    G = np.asarray(G, float)
    far = [np.concatenate([np.zeros_like(d[:1]), np.cumsum(d, 0)]) for d in (np.linalg.norm(np.diff(G, axis=0), axis=2), np.linalg.norm(np.diff(G, axis=1), axis=2).T)]
    u, v = far[0].mean(1)[:, None] * np.ones(G.shape[1]), (far[1] - far[1][len(far[1]) // 2]).T
    p.U[len(p.V)] = np.stack([v, u], -1).reshape(-1, 2) / REPEAT.get(material, TWILL)
    return grid(p, G, material, **kw)


def rope(p, P, r, material, segs=7):
    """A closed roll of cloth along a ring of points, the weave wound straight round it"""
    G, N, _t = bar_skin(P, r, segs, True)
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(G.mean(1), axis=0), axis=1))]
    p.U[len(p.V)] = np.stack(np.broadcast_arrays(np.linspace(0, 2 * math.pi * r, segs + 1)[None], far[:, None]), -1).reshape(-1, 2) / REPEAT.get(material, TWILL)
    return grid(p, np.concatenate([G, G[:, :1]], 1), material, N=np.concatenate([N, N[:, :1]], 1))


def unwrapped(p, first, along=(0.0, 1.0, 0.0)):
    """Cloth on the pieces of p since `first`, each opened out flat with as little stretch as Blender manages; the cloth runs
    along the car, and is the same size everywhere"""
    import bpy
    names = p.pieces()
    base = np.cumsum([0] + [len(v) for v in p.V])
    for i in range(first, len(p.V)):
        V, T = p.V[i], p.T[i] - base[i]
        me = bpy.data.meshes.new("unwrap")
        me.from_pydata(V.tolist(), [], T.tolist())
        me.uv_layers.new(name="a")
        o = bpy.data.objects.new("unwrap", me)
        bpy.context.scene.collection.objects.link(o)
        bpy.context.view_layer.objects.active = o
        o.select_set(True)
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.unwrap(method="MINIMUM_STRETCH", iterations=20, margin=0)
        bpy.ops.object.mode_set(mode="OBJECT")
        uv, at = np.empty(2 * len(me.loops)), np.empty(len(me.loops), int)
        me.uv_layers[0].data.foreach_get("uv", uv)
        me.loops.foreach_get("vertex_index", at)
        q = np.zeros((len(V), 2))
        q[at] = uv.reshape(-1, 2)
        bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.meshes.remove(me)
        # true size, and turned so that `along` runs up the cloth
        e1, e2, f1, f2 = V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]], q[T[:, 1]] - q[T[:, 0]], q[T[:, 2]] - q[T[:, 0]]
        det = f1[:, 0] * f2[:, 1] - f1[:, 1] * f2[:, 0]
        size = math.sqrt(0.5 * np.linalg.norm(np.cross(e1, e2), axis=1).sum() / max(0.5 * np.abs(det).sum(), 1e-12))
        E, F = np.concatenate([e1, e2]) @ np.asarray(along, float), np.concatenate([f1, f2])
        g = np.linalg.lstsq(F, E, rcond=None)[0]
        g = g / max(np.linalg.norm(g), 1e-9)
        p.U[i] = np.stack([q @ [g[1], -g[0]], q @ g], 1) * size / REPEAT.get(names[i], TWILL)
    return p


def tape(p, run, side, width, strip="web", thick=0.0020, material=DETAIL):
    """Webbing along a run of points: `side` points across it (one vector, or one for each point)"""
    P = np.asarray(run, float)
    s = unit(np.broadcast_to(np.asarray(side, float), P.shape))
    t = unit(np.gradient(P, axis=0))
    s = unit(s - (s * t).sum(1, keepdims=True) * t)
    n = np.cross(t, s)
    e, d = s * width / 2, n * thick / 2
    G = np.stack([P + e + d, P - e + d, P - e - d, P + e - d], 1)
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    for i, j, nn, a, b in ((0, 1, n, 0, 1), (1, 2, -s, 0.98, 1), (2, 3, -n, 1, 0), (3, 0, s, 0, 0.02)):
        p.U[len(p.V)] = np.concatenate([SHEETS[material].strip(strip, far, k) for k in (a, b)])
        grid(p, np.stack([G[:, i], G[:, j]]), material, N=np.stack([nn, nn]))
    return p


def patch(p, name, at, across, up, size, off=0.0, both=False, material=DETAIL):
    """A square of a sheet's small pictures laid on something: a sewn joint, a plug's face"""
    x, z = unit(np.asarray(across, float)), unit(np.asarray(up, float))
    n = np.cross(z, x)
    w, h = np.broadcast_to(size, 2)
    for s in (1, -1) if both else (1,):
        V = np.array([at + n * off * s + x * a * w / 2 * s + z * b * h / 2 for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
        # (seen from where n points, x runs to the left)
        p.add(V, np.tile(n * s, (4, 1)), _facing(V, n * s), material, uv=SHEETS[material].cell(name, [1, -1, -1, 1], [-1, -1, 1, 1]))
    return p


def _facing(V, n):
    T = np.array([[0, 1, 2], [0, 2, 3]])
    return T if np.cross(V[1] - V[0], V[2] - V[0]) @ n > 0 else T[:, ::-1]


def spin(p, prof, M, at, material=DETAIL, segs=16, colour="alloy", crisp=30.0, strip=None, face=None, face_r=None):
    """A turned part: `prof` lists (height, radius) up its axle, which stands along M's y at `at`. Its sides in a flat colour
    of the trim sheet, or in a strip that runs round it; `face`: the small picture on its end"""
    t = Part("spin")
    P = np.array(prof, float)
    first = len(t.V)
    revolve(t, P, segs, material, crisp=crisp)
    D = SHEETS.get(material)
    if D:
        for i in range(first, len(t.V)):
            if strip:
                V = t.V[i]
                a = np.arctan2(V[:, 2], V[:, 1])
                t.U[i] = D.strip(strip, a * P[:, 1].max(), np.clip((V[:, 0] - P[:, 0].min()) / max(np.ptp(P[:, 0]), 1e-6), 0, 1))
            else:
                t.U[i] = np.tile(D.plain(colour), (len(t.V[i]), 1))
    if face:
        r = face_r or P[-1, 1]
        disc_cap(t, P[-1, 0], r, segs, material if D else DETAIL)
        V = t.V[-1]
        t.U[len(t.V) - 1] = SHEETS[material if D else DETAIL].cell(face, -V[:, 2] / r * 0.98, V[:, 1] / r * 0.98)
    return p.merge(set_on(Part("s"), t, (0, 0), 0).moved(M, at))


def stud(p, at, M, r=0.005, h=0.003, face="socket", segs=10, colour="alloy", turned=0.0, material=DETAIL):
    """A fastener stood on a face, along M's y, for next to no triangles"""
    return spin(p, [(0, r), (h * 0.65, r), (h, r * 0.86)], np.asarray(M) @ turn("y", turned), at, material, segs=segs, colour=colour, crisp=70, face=face)


def pipe(p, P, r, strip="sleeve", segs=8, wraps=1, caps=False, material=DETAIL):
    """A round run in one of a sheet's strips, which goes `wraps` times round it"""
    P = np.asarray(P, float)
    t, a, b = frames(P)
    rr = np.broadcast_to(np.asarray(r, float), (len(P),))[:, None, None]
    th = np.linspace(0, 2 * math.pi, segs + 1)
    N = a[:, None] * np.cos(th)[None, :, None] + b[:, None] * np.sin(th)[None, :, None]
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    share = np.abs((np.linspace(0, wraps, segs + 1) + 1) % 2 - 1) if wraps > 1 else np.linspace(0, 1, segs + 1)
    p.U[len(p.V)] = SHEETS[material].strip(strip, far[:, None], share[None]).reshape(-1, 2)
    grid(p, P[:, None] + N * rr, material, N=N)
    if caps:
        for k, s in ((0, -1), (-1, 1)):
            q = Part("cap")
            cap(q, (P[k] + N[k] * rr[k])[:-1], material, t[k] * s)
            q.U[0] = np.tile(SHEETS[material].plain("black"), (len(q.V[0]), 1))
            p.merge(q)
    return p


def coloured(p, first, name):
    """The pieces of p since `first` in one flat colour of their sheet"""
    names = p.pieces()
    for i in range(first, len(p.V)):
        p.U[i] = np.tile(SHEETS.get(names[i], D).plain(name), (len(p.V[i]), 1))
    return p


def hose(p, run, r, segs=12):
    """A ribbed air hose along a run of points"""
    return pipe(p, polyline_resample(run, spacing=0.024), r, "duct", segs)


def weld(p, ring, r=0.0032, axis=None):
    """A weld bead round a joint: `ring` a closed loop of points"""
    P = np.vstack([ring, ring[:1]])
    return pipe(p, P, r, "weld", 4)


def joint(centre, along, r, onto, side, big, n=12):
    """Where a tube of radius r that comes in along a line meets a round one of radius `big`, whose axis runs through `onto`
    along `side`: a loop of points"""
    t, s = unit(np.asarray(along, float)), unit(np.asarray(side, float))
    a = unit(np.cross(t, [0.3, 0.5, 0.8]))
    b = np.cross(t, a)
    out = []
    for th in np.linspace(0, 2 * math.pi, n, endpoint=False):
        o = np.asarray(centre, float) + (a * math.cos(th) + b * math.sin(th)) * (r + 0.001)
        # how far along t the line meets the cylinder
        w = o - np.asarray(onto, float)
        w, d = w - s * (w @ s), t - s * (t @ s)
        A, B, C = d @ d, 2 * w @ d, w @ w - (big + 0.001) ** 2
        disc = max(B * B - 4 * A * C, 0.0)
        out.append(o + t * (-B - math.sqrt(disc)) / (2 * A))
    return np.array(out)


def sheet(p, form, fam, a, b, sink, material):
    """A lining over a rectangle of the family's flat coordinates, a[0] to a[-1] by b[0] to b[-1]"""
    A, B = np.meshgrid(a, b, indexing="ij")
    P = land(form, fam, np.stack([A.ravel(), B.ravel()], 1))
    P = P - form.normal(P) * sink
    G = P.reshape(len(a), len(b), 3)
    return draped(p, G, material, out=np.array([0, 0.3, 0.7]) - G)
