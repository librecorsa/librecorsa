"""Shared pieces: ducts, louvres, mesh, vents and plates that sit on the body, for the aero and opening modules."""
import math

import numpy as np

import form as F
from form import land
from skin import Part, cap, densify, fill, grid, plate, thin
from smooth import Spline, area2, inside, loop_distance, path, polyline_resample, round_corners, unit

BASE = F.Form()


def flat_loop(fam, L, corner=0.0, h=0.02):
    """A loop on the surface in the family's flat coordinates, evenly spaced, anticlockwise"""
    q = fam.flat(np.asarray(L, float)) if np.shape(L)[1] == 3 else np.asarray(L, float)
    if corner:
        q = round_corners(q, corner)
    q = thin(densify(q, h), 0.003)
    return q if area2(q) > 0 else q[::-1]


def closed(half, corner=0.0):
    """The left half of a flat loop, from the middle line's top round to its foot, made whole"""
    P = np.concatenate([half, (half[::-1] * [-1, 1])[1:-1]])
    return round_corners(P, corner) if corner else P


def drawn(keys, corner=0.0, per=6):
    """A closed flat loop through keys (x, z) or (x, z, "c")"""
    P = path(keys, per=per, closed=True)
    return round_corners(P, corner) if corner else P


def ring_flat(c, r, n):
    """A circle in flat coordinates"""
    a = np.linspace(0, 2 * math.pi, n, endpoint=False)
    return np.asarray(c, float) + r * np.stack([np.cos(a), np.sin(a)], 1)


def grow(q, d):
    t = unit(np.roll(q, -1, 0) - np.roll(q, 1, 0))
    return q + np.stack([t[:, 1], -t[:, 0]], 1) * d


def seal(part, L, form=BASE, closed=False, wide=0.012, under=0.0145):
    """A dark strip under a gap along L, so nothing inside the car shows through it"""
    P = polyline_resample(np.concatenate([L, L[:1]]) if closed else L, spacing=0.02 if closed else 0.05)
    n = form.normal(P)
    o = unit(np.cross(unit(np.gradient(P, axis=0)), n)) * wide
    grid(part, np.stack([P - n * under - o, P - n * under + o]), "liner_black", N=np.stack([n, n]))


def duct(part, fam, L, axis, depth, material, back=None, taper=0.0, corner=0.01, start=0.004, inset=0.0015, form=BASE, rows=2,
         back_material=None):
    """A duct behind an opening: walls from just under the panel's edge along `axis` for `depth`, narrowing by `taper`,
    closed at the back (or `back` along the way) by a panel"""
    q = flat_loop(fam, L, corner)
    q = grow(q, -inset)
    P = land(form, fam, q)
    n = form.normal(P)
    A = P - n * start
    ax = unit(np.asarray(axis, float))
    c = A.mean(0)
    end = A + ax * depth
    # the back stands square to the axis, not parallel to the body
    end = end - ax * ((end - (c + ax * depth)) @ ax)[:, None]
    ec = end.mean(0)
    end = ec + (end - ec) * (1 - taper)
    G = np.stack([A + (end - A) * t for t in np.linspace(0, 1, rows + 1)])
    grid(part, G, material, closed_v=True)
    # turn the walls inwards
    V, N, T = part.V[-1], part.N[-1], part.T[-1]
    if (N * (V - G.mean((0, 1)))).sum() > 0:
        part.N[-1], part.T[-1] = -N, T[:, ::-1]
    k = 1.0 if back is None else back
    B = A + (end - A) * k
    if back_material is not None:
        cap(part, B, back_material, -ax)
    return A, B


def recess(part, fam, L, depth, floor_material, wall_material=None, shift=None, corner=0.0, start=0.004, inset=0.0015, h=0.03, form=BASE):
    """A shaped hollow behind an opening: its floor lies `depth(q)` under the skin (q: flat points), moved by `shift(q)`,
    and walls join it to the opening's edge. Returns the floor as a function of flat points"""
    q = grow(flat_loop(fam, L, corner), -inset)

    def floor(f):
        P = land(form, fam, f)
        P = P - form.normal(P) * depth(f)[:, None]
        return P if shift is None else P + shift(f)

    P = land(form, fam, q)
    n = form.normal(P)
    A, B = P - n * np.minimum(start, depth(q) * 0.7)[:, None], floor(q)
    G = np.stack([A, B])
    tmp = Part("wall")
    grid(tmp, G, wall_material or floor_material, closed_v=True)
    V, N, T = tmp.arrays()
    if (N * (V - V.mean(0))).sum() > 0:
        N, T = -N, T[:, ::-1]
    part.add(V, N, T, wall_material or floor_material)
    lo, hi = q.min(0), q.max(0)
    xs, ys = np.arange(lo[0], hi[0], h), np.arange(lo[1], hi[1], h)
    g = np.stack(np.meshgrid(xs, ys, indexing="ij"), -1).reshape(-1, 2)
    g = g[inside(g, [q])]
    g = g[loop_distance(g, [q]) > 0.4 * h]
    Q, T, _back = fill([q], g)
    e = 5e-4
    V = floor(Q)
    N = unit(np.cross(floor(Q + [e, 0]) - floor(Q - [e, 0]), floor(Q + [0, e]) - floor(Q - [0, e])))
    m = form.normal(land(form, fam, Q))
    N[(N * m).sum(1) < 0] *= -1
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    if (fn * N[T].mean(1)).sum() < 0:
        T = T[:, ::-1]
    part.add(V, N, T, floor_material)
    return floor


def lip(part, form, run, height, thick, material, lean=(0.0, 0.0, 0.0), root=0.006, h=0.05):
    """An upstanding strip along a run of points on the body, `height` tall (a number, or one per point along it)"""
    P = polyline_resample(run, spacing=0.012)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    k = np.linspace(0, s[-1], max(4, int(s[-1] / 0.05)))
    N = unit(form.normal(P) + np.asarray(lean))
    cp = Spline(k, np.stack([np.interp(k, s, P[:, i]) for i in range(3)], 1))
    cn = Spline(k, np.stack([np.interp(k, s, N[:, i]) for i in range(3)], 1))
    hh = np.broadcast_to(np.asarray(height, float), (len(height),) if np.ndim(height) else (2,))
    top = float(hh.max())
    share = lambda t: np.interp(t / s[-1], np.linspace(0, 1, len(hh)), hh) / top

    def embed(q):
        t = np.clip(q[:, 0], 0, s[-1])
        return cp(t) + unit(cn(t)) * (q[:, 1] * np.where(q[:, 1] > 0, share(t), 1.0))[:, None]
    plate(part, [(0, -root), (s[-1], -root), (s[-1], top), (0, top)], embed, thick, material, h=h, corner=min(0.004, top * 0.4), edge_h=0.05, angle=9, round_n=1)


def across(q, axis, t):
    """Where a flat loop starts and ends along the other coordinate, at `t` on coordinate `axis`; None outside it"""
    r = np.roll(q, -1, 0)
    a, b = q[:, axis] - t, r[:, axis] - t
    hit = (a > 0) != (b > 0)
    x = q[hit, 1 - axis] + (r[hit, 1 - axis] - q[hit, 1 - axis]) * (a[hit] / (a[hit] - b[hit]))
    return (x.min(), x.max()) if len(x) >= 2 else None


def louvres(part, fam, L, axis, n, overlap, rise, material, clear=0.0035, thick=0.0035, form=BASE, drop=0.0035, corner=0.02, end=0.12, down=None, edge_h=0.035):
    """n blades across an opening, stacked along coordinate `axis`. Each one climbs `rise` from its front edge, which is
    tucked under the blade before it, to its rear edge just under the skin, so the slots between them open to the rear. The
    last blade keeps the width it has `end` of a blade ahead of the opening's rear edge. `down`: sink the blades along this
    direction instead of square to the skin, so their ends line up seen along it"""
    q = flat_loop(fam, L, corner)
    lo, hi = q[:, axis].min() + clear, q[:, axis].max() - clear
    pitch = (hi - lo) / n
    chord = pitch + overlap
    for k in range(n):
        rear = lo + pitch * (k + 1) - (0.0 if k < n - 1 else 0.002)
        ts = np.linspace(rear - chord, rear, 7)
        ends = [across(q, axis, float(np.clip(t, lo + 0.25 * pitch, hi - end * pitch))) for t in ts]
        a = np.array([e[0] + clear for e in ends])
        b = np.array([e[1] - clear for e in ends])

        def embed(p, ts=ts, a=a, b=b, rear=rear):
            t = rear - chord + p[:, 1]
            f = np.empty((len(p), 2))
            f[:, axis] = np.clip(t, lo - 0.02, hi)
            u, A, B = p[:, 0], np.interp(t, ts, a), np.interp(t, ts, b)
            f[:, 1 - axis] = A + (B - A) * np.clip(u, 0, 1)
            P = land(form, fam, f)
            N = form.normal(P)
            v = np.clip(p[:, 1] / chord, 0, 1)
            into = -N if down is None else np.asarray(down, float)
            return P - N * drop + into * (rise * (1 - v) ** 1.35)[:, None]

        w = float((b - a).mean())
        plate(part, [(0, 0), (w, 0), (w, chord), (0, chord)], lambda p, e=embed, w=w: e(p / [w, 1.0]), thick, material, h=0.045, edge_h=edge_h, corner=0.002, round_n=1, angle=9)
    return part


def shelves(part, fam, L, axis, n, depth, material, clear=0.0, thick=0.0042, form=BASE, proud=-0.0025, corner=0.02, tilt=0.0, h=0.06):
    """n thin fins across an opening at even steps of coordinate `axis`, standing square to the skin from `proud` over it
    (negative: under it) to `depth` below; `tilt` moves their inner edge along `axis`"""
    q = flat_loop(fam, L, corner)
    lo, hi = q[:, axis].min(), q[:, axis].max()
    for k in range(n):
        t = lo + (hi - lo) * (k + 1) / (n + 1)
        a, b = across(q, axis, t)
        a, b = a + clear, b - clear

        def embed(p, t=t, a=a, b=b):
            f = np.empty((len(p), 2))
            f[:, axis] = t
            f[:, 1 - axis] = np.clip(a + p[:, 0], a, b)
            P = land(form, fam, f)
            g = f.copy()
            g[:, axis] += tilt * p[:, 1] / (depth + proud)
            Q = land(form, fam, g)
            return Q + form.normal(P) * (proud - p[:, 1])[:, None]
        w = b - a
        plate(part, [(0, 0), (w, 0), (w, depth + proud), (0, depth + proud)], embed, thick, material, h=h, edge_h=h, corner=0.002, round_n=1, angle=8)
    return part


def hexmesh(part, q, embed, cell, wire, material, depth=0.004):
    """A honeycomb of real wires over a flat region: each wire a low ridge, so it catches light and stays cheap"""
    lo, hi = q.min(0), q.max(0)
    s = cell / math.sqrt(3)             # the hexagon's side
    segs = set()
    nx, ny = int((hi[0] - lo[0]) / cell) + 3, int((hi[1] - lo[1]) / (1.5 * s)) + 3
    for j in range(-1, ny):
        for i in range(-1, nx):
            cx, cy = lo[0] + (i + 0.5 * (j % 2)) * cell, lo[1] + j * 1.5 * s
            p = [(cx + s * math.sin(math.radians(60 * k)), cy + s * math.cos(math.radians(60 * k))) for k in range(6)]
            for k in range(6):
                a, b = p[k], p[(k + 1) % 6]
                key = tuple(sorted(((round(a[0], 5), round(a[1], 5)), (round(b[0], 5), round(b[1], 5)))))
                segs.add(key)
    S = np.array(sorted(segs))
    ia, ib = inside(S[:, 0], [q]), inside(S[:, 1], [q])
    # wires that cross the edge run on to it
    A, B = S[:, 0].copy(), S[:, 1].copy()
    for k in np.nonzero(ia != ib)[0]:
        x, y = (A[k], B[k]) if ia[k] else (B[k], A[k])
        for _ in range(8):
            m = (x + y) / 2
            if inside(m[None], [q])[0]:
                x = m
            else:
                y = m
        if ia[k]:
            B[k] = x
        else:
            A[k] = x
    ok = ia | ib
    A, B = A[ok], B[ok]
    d = unit(B - A)
    o = np.stack([-d[:, 1], d[:, 0]], 1) * wire / 2
    n = len(A)
    Pa, Pb = embed(A), embed(B)
    e = 1e-4
    nrm = unit(np.cross(embed(A + [e, 0]) - Pa, embed(A + [0, e]) - Pa))
    side = unit(embed(A + o) - Pa)
    V = np.concatenate([embed(A + o) - nrm * depth, Pa, embed(A - o) - nrm * depth, embed(B + o) - nrm * depth, Pb, embed(B - o) - nrm * depth])
    N1, N2 = unit(nrm + side * 1.2), unit(nrm - side * 1.2)
    i = np.arange(n)
    # two flat faces per wire, each with its own normal
    VV = np.concatenate([V[i], V[n + i], V[4 * n + i], V[3 * n + i], V[n + i], V[2 * n + i], V[5 * n + i], V[4 * n + i]])
    NN = np.concatenate([N1] * 4 + [N2] * 4)
    T = np.concatenate([np.stack([i, 3 * n + i, 2 * n + i], 1), np.stack([i, 2 * n + i, n + i], 1),
                        np.stack([4 * n + i, 7 * n + i, 6 * n + i], 1), np.stack([4 * n + i, 6 * n + i, 5 * n + i], 1)])
    fn = np.cross(VV[T[:, 1]] - VV[T[:, 0]], VV[T[:, 2]] - VV[T[:, 0]])
    flip = (fn * NN[T].mean(1)).sum(1) < 0
    T[flip] = T[flip][:, ::-1]
    part.add(VV, NN, T, material)
    return part


def mesh_sheet(part, q, embed, h=0.08):
    """The honeycomb where nobody gets close: one sheet that carries it as a cut-out texture (palette.py), in a real rim"""
    lo, hi = q.min(0), q.max(0)
    g = np.stack(np.meshgrid(np.arange(lo[0] + h / 2, hi[0], h), np.arange(lo[1] + h / 2, hi[1], h), indexing="ij"), -1).reshape(-1, 2)
    g = g[inside(g, [q])]
    g = g[loop_distance(g, [q]) > 0.3 * h]
    Q, T, _back = fill([q], g)
    V, e = embed(Q), 1e-4
    N = unit(np.cross(embed(Q + [e, 0]) - V, embed(Q + [0, e]) - V))
    out = unit(BASE.normal(V).mean(0))
    N = N * np.sign(N @ out)[:, None]
    fn = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    T = np.where(((fn * N[T].mean(1)).sum(1) < 0)[:, None], T[:, ::-1], T)
    part.add(V, N, T, "grille_mesh_sheet")
    return part


def fin(part, outline, x, thick, material, lean=0.0, z0=0.0, bend=None, h=0.08, corner=0.01, holes=(), edge_h=0.05, taper=None, face=None):
    """An upright plate seen from the side: `outline` in (y, z) at sideways position x; `lean` tips its top outwards,
    `bend(y, z)` moves it sideways, `taper(points)` scales its thickness; `face`: another material for its left side"""
    def embed(q):
        y, z = q[:, 0], q[:, 1]
        dx = (z - z0) * lean + (bend(y, z) if bend else 0.0)
        return np.stack([x + dx, y, z], 1)
    plate(part, outline, embed, thick, material, h=h, corner=corner, round_n=1, holes=holes, angle=8, edge_h=edge_h, taper=taper, face=face)
    return part


def fasteners(part, form, P, material="alloy_bare", r=0.0085, segs=14):
    """Quarter-turn fasteners set in the skin at the points P: a dished ring and a slotted head"""
    P = np.asarray(P, float).reshape(-1, 3)
    N = form.normal(P)
    for p, n in zip(P, N):
        u = unit(np.cross(n, [0.0, 0.0, 1.0] if abs(n[2]) < 0.9 else [0.0, 1.0, 0.0]))
        v = np.cross(n, u)
        th = np.linspace(0, 2 * math.pi, segs, endpoint=False)
        ring = lambda rr, hh: p + rr * (np.cos(th)[:, None] * u + np.sin(th)[:, None] * v) + n * hh
        G = np.stack([ring(r * 1.32, -0.0004), ring(r * 1.25, 0.0006), ring(r * 1.02, 0.0007), ring(r * 0.95, 0.0002), ring(r * 0.9, 0.0010), ring(r * 0.4, 0.0014)])
        grid(part, G, material, closed_v=True, out=n)
        cap(part, G[-1], material, n)
    return part


def bolt(part, at, n, r=0.0060, high=0.0050, material="steel_dark", washer=0.0016, segs=6):
    """A bolt's head on a washer, its foot at `at`, pointing along n: six-sided, or round with a hollow (segs over 6)"""
    n = unit(np.asarray(n, float))
    u = unit(np.cross(n, [0.0, 0.0, 1.0] if abs(n[2]) < 0.9 else [0.0, 1.0, 0.0]))
    v, at = np.cross(n, u), np.asarray(at, float)

    def rings(prof, m, k):
        a = np.linspace(0, 2 * math.pi, k, endpoint=False)
        o = np.cos(a)[:, None] * u + np.sin(a)[:, None] * v
        for (r0, h0), (r1, h1) in zip(prof[:-1], prof[1:]):
            A, B = at + o * r0 + n * h0, at + o * r1 + n * h1
            if k > 8:
                N = unit(o * (h1 - h0) + n * (r0 - r1))
                grid(part, np.stack([A, B]), m, closed_v=True, N=np.stack([N, N]))
            else:                                       # flat sides
                for i in range(k):
                    j = (i + 1) % k
                    N = unit((o[i] + o[j]) * (h1 - h0) + 2 * n * (r0 - r1))
                    grid(part, np.stack([A[[i, j]], B[[i, j]]]), m, N=np.tile(N, (2, 2, 1)))
        cap(part, at + o * prof[-1][0] + n * prof[-1][1], m, n)
    if washer:
        rings([(r * 1.65, -0.0005), (r * 1.65, washer), (r * 0.9, washer)], material, 14)
    if segs > 6:
        rings([(r, washer), (r, washer + high * 0.8), (r * 0.85, washer + high), (r * 0.5, washer + high), (r * 0.5, washer + high * 0.5)], material, segs)
    else:
        rings([(r, washer), (r, washer + high * 0.85), (r * 0.86, washer + high)], material, 6)
    return part


def along(L, gaps, start, end):
    """Points along a run from `start` to `end` metres from its two ends, about `gaps` apart"""
    P = np.asarray(L, float)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    n = max(2, int(round((s[-1] - start - end) / gaps)) + 1)
    t = np.linspace(start, s[-1] - end, n)
    return np.stack([np.interp(t, s, P[:, i]) for i in range(3)], 1)
