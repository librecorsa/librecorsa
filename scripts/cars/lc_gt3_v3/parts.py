"""Shared pieces: ducts, louvres, mesh, vents and plates that sit on the body, for the aero and opening modules."""
import math

import numpy as np

import form as F
from form import land
from skin import Part, cap, densify, fill, grid, plate, thin
from smooth import Spline, area2, inside, loop_distance, polyline_resample, round_corners, unit

BASE = F.Form()


def flat_loop(fam, L, corner=0.0, h=0.02):
    """A loop on the surface in the family's flat coordinates, evenly spaced, anticlockwise"""
    q = fam.flat(np.asarray(L, float)) if np.shape(L)[1] == 3 else np.asarray(L, float)
    if corner:
        q = round_corners(q, corner)
    q = thin(densify(q, h), 0.003)
    return q if area2(q) > 0 else q[::-1]


def grow(q, d):
    t = unit(np.roll(q, -1, 0) - np.roll(q, 1, 0))
    return q + np.stack([t[:, 1], -t[:, 0]], 1) * d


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
    plate(part, [(0, -root), (s[-1], -root), (s[-1], top), (0, top)], embed, thick, material, h=h, corner=min(0.004, top * 0.4), edge_h=0.03, angle=9)


def slat_rows(q, axis, n, margin):
    """n even bands across a flat loop along coordinate `axis`: (position, lo, hi of the other coordinate)"""
    lo, hi = q[:, axis].min() + margin, q[:, axis].max() - margin
    out = []
    for t in np.linspace(lo, hi, n):
        r = np.roll(q, -1, 0)
        a, b = q[:, axis] - t, r[:, axis] - t
        hit = (a > 0) != (b > 0)
        x = q[hit, 1 - axis] + (r[hit, 1 - axis] - q[hit, 1 - axis]) * (a[hit] / (a[hit] - b[hit]))
        if len(x) >= 2:
            out.append((t, x.min(), x.max()))
    return out


def louvres(part, fam, L, axis, n, chord, rise, material, margin=0.012, clear=0.003, thick=0.004, form=BASE, drop=0.004, bow=0.18):
    """Louvre blades across an opening: each climbs `rise` over its `chord` (along coordinate `axis`), its rear edge just
    under the panel's skin, so the slots between them open to the rear"""
    q = flat_loop(fam, L)
    for t, a, b in slat_rows(q, axis, n, margin):
        a, b = a + clear, b - clear
        if b - a < 0.02:
            continue
        w = b - a

        def embed(p, t=t, a=a):
            f = np.empty((len(p), 2))
            f[:, 1 - axis] = np.clip(a + p[:, 0], a, a + w)
            f[:, axis] = t + (p[:, 1] - chord)
            P = land(form, fam, f)
            N = form.normal(P)
            u = np.clip(p[:, 1] / chord, -0.1, 1.1)
            h = -rise * (1 - u) - bow * rise * 4 * u * (1 - u) * -0.5
            return P + N * (h - drop)[:, None]

        plate(part, [(0, 0), (w, 0), (w, chord), (0, chord)], embed, thick, material, h=0.06, edge_h=0.05, corner=0.004, round_n=2, angle=9)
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


def fin(part, outline, x, thick, material, lean=0.0, z0=0.0, bend=None, h=0.08, corner=0.01, holes=()):
    """An upright plate seen from the side: `outline` in (y, z) at sideways position x; `lean` tips its top outwards,
    `bend(y, z)` moves it sideways"""
    def embed(q):
        y, z = q[:, 0], q[:, 1]
        dx = (z - z0) * lean + (bend(y, z) if bend else 0.0)
        return np.stack([x + dx, y, z], 1)
    plate(part, outline, embed, thick, material, h=h, corner=corner, round_n=2, holes=holes, angle=8)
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


def along(L, gaps, start, end):
    """Points along a run from `start` to `end` metres from its two ends, about `gaps` apart"""
    P = np.asarray(L, float)
    s = np.r_[0.0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    n = max(2, int(round((s[-1] - start - end) / gaps)) + 1)
    t = np.linspace(start, s[-1] - end, n)
    return np.stack([np.interp(t, s, P[:, i]) for i in range(3)], 1)
