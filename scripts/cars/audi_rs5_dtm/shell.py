"""The painted shell: field.py polygonised, outlines.py cut into it, simplified, with exact normals. Works on the right
half; `Shell.zones(side)` gives each side's triangles by zone."""
from __future__ import annotations

import numpy as np

import field as F
import mesher as M
import outlines as O

TRIM = 0.011     # the black frit and seal round each pane

# Zones that exist on one side only: what they are on the other
RIGHT_ONLY = {"exhaust_hole": "paint"}
LEFT_ONLY = {"gap_hatch": "paint"}


def outer_field(x, y, z):
    return F.body(x, y, z, cavities=False)


# Sharp edges the marching cubes would round: where these surfaces meet the skin its vertices are put on both
EDGES = [
    (lambda p: p[:, 2] - F.DESIGN_Z, None),
    (lambda p: np.hypot(p[:, 0], p[:, 2] - 0.2725) - F.F_OPEN_R, lambda p: p[:, 1] > 0.68),
    (lambda p: np.hypot(p[:, 0] - F.WHEELBASE, p[:, 2] - 0.285) - F.R_OPEN_R, lambda p: p[:, 1] > 0.56),
    (lambda p: p[:, 1] - 0.640, lambda p: (p[:, 0] < -0.3) & (p[:, 2] < 0.29)),
    (lambda p: 0.030 + 0.16 * np.maximum(p[:, 0] - 3.20, 0) - p[:, 2], lambda p: p[:, 0] > 3.0),
    (lambda p: p[:, 0] - 3.742, lambda p: p[:, 1] > 0.76),
    (lambda p: p[:, 2] - 0.004, None),
]


def sharpen(V, h, reach=0.62):
    skin = lambda q: F.at(outer_field, q)
    near = np.abs(skin(V)) < reach * h
    for g, where in EDGES:
        m = near & (np.abs(g(V)) < reach * h)
        if where is not None:
            m &= where(V)
        i = np.nonzero(m)[0]
        p = V[i]
        for _ in range(5):
            for fn in (skin, g):
                e = 3e-4
                G = np.stack([(fn(p + e * a) - fn(p - e * a)) / (2 * e) for a in np.eye(3)], 1)
                p = p - (fn(p) / np.maximum((G * G).sum(1), 1e-6))[:, None] * G
        ok = np.linalg.norm(p - V[i], axis=1) < 1.6 * h
        V[i[ok]] = p[ok]
    return V


def build(h=0.006, error=0.0001, turn=0.010, log=print):
    return reduce(*polygonise(h, log), error, turn, log)


def polygonise(h, log=print):
    """The right half, one fine mesh: (V, T, zone, names)"""
    lo, hi = (-0.96, -3 * h, 0.0), (3.86, 0.995, 1.17)
    lo = (lo[0], lo[1], 0.004 - 2.5 * h)
    V, T, _ = M.surface_nets(lambda x, y, z: F.body(x, np.abs(y), z), lo, hi, h)
    log("nets", len(V), len(T))
    V = M.project(F.body, V, F.gradient, 0.6 * h, steps=2)
    V = sharpen(V, h)
    V, T = M.refine(F.body, F.gradient, V, T, lambda p: (p[:, 1] > -h) & (F.at(outer_field, p) > -0.002))
    log("refined", len(V), len(T))
    m = M.Mesh(V, T)
    m.weld_degenerate()
    m.cut(lambda p: p[:, 1])
    k = m.centroids()[:, 1] > 0
    m.T, m.zone = m.T[k], m.zone[k]
    m.V[np.abs(m.V[:, 1]) < 3e-4, 1] = 0.0
    m.weld_degenerate()
    m.names[0] = "paint"

    # wheelhouses, ducts and the undersides: whatever the cavities cut out of the solid
    c = m.centroids()
    m.names.append("house")
    deep = F.at(outer_field, m.V)
    m.zone[(deep[m.T].min(axis=1) < -0.0006) | (F.at(outer_field, c) < -0.0016)] = 1

    skin = lambda p: F.at(outer_field, p) > -0.0022
    zone = lambda n: (lambda c: m.zone == m.names.index(n))
    only_paint = zone("paint")

    def pane(name, g, trim=TRIM):
        m.paint("trim", g, only=only_paint, where=skin)
        m.paint(name, lambda p: g(p) + trim, only=zone("trim"), where=skin)

    pane("glass_screen", O.SCREEN, 0.016)
    m.paint("strip_front", lambda p: O.STRIP_X(p[:, 1]) - p[:, 0], only=zone("glass_screen"), where=lambda c: (c[:, 2] > 0.9) & (c[:, 0] < 1.3))
    pane("glass_door", O.FRONT_WINDOW)
    pane("glass_quarter", O.QUARTER_WINDOW)
    pane("glass_rear", O.REAR_SCREEN, 0.014)
    m.paint("strip_rear", lambda p: p[:, 0] - O.REAR_STRIP_X(p[:, 1]), only=zone("glass_rear"), where=lambda c: (c[:, 2] > 0.9) & (c[:, 0] > 2.4))
    for name, g in (("headlamp", O.HEADLAMP), ("taillamp", O.TAILLAMP), ("grille", O.GRILLE), ("vent", O.BONNET_VENT),
                    ("exhaust_hole", O.EXHAUST), ("outlet", O.ARCH_OUTLET)):
        m.paint(name, g, only=only_paint, where=skin)
    for name, lines in (("gap", O.DOOR_LINES + O.BONNET_LINES + O.BOOT_LINES), ("gap_hatch", [O.ROOF_HATCH])):
        for g in lines:
            near = lambda c: (np.abs(g.signed(c)) < 0.012) & skin(c)
            m.cut(lambda p: g.signed(p) - g.half, eps=1e-4, where=near)
            m.cut(lambda p: g.signed(p) + g.half, eps=1e-4, where=near)
            m.paint(name, g, only=only_paint, cut=False)
    m.weld_degenerate()
    log("zoned", len(m.T), {n: int((m.zone == i).sum()) for i, n in enumerate(m.names)})

    return m.V, m.T, m.zone, m.names


def reduce(V, T, zone, names, error, turn, log=print):
    """Simplified and shaded"""
    m = M.Mesh(V, T, zone)
    m.names = names
    V, T, zv, _ = m.wedge()
    N = normals(V, T)
    house = names.index("house")
    k = zv[T[:, 0]] == house
    # each has the border between them held by the other's absence, so they still meet
    skin = M.simplify_tiled(V, T[~k], N, error, turn)
    log("simplified", len(T) - k.sum(), "->", len(skin))
    # the wheelhouses and ducts, coarser
    hidden = M.simplify_tiled(V, T[k], N, 0.002, 0.004, size=1.0, passes=(0.0, 0.5))
    log("houses", k.sum(), "->", len(hidden))
    V, T2, zv = M.compact(V, np.vstack([skin, hidden]), zv)
    V, T2, N, zone = shading(V, T2, zv[T2[:, 0]])
    log("shaded", len(V))
    return Shell(V, T2, N, zone, names)


# where the exact surface is read in each triangle: barycentric, three rings towards the corners and the middle
_B = np.array([(1, 1, 1), (4, 1, 1), (1, 4, 1), (1, 1, 4), (10, 1, 1), (1, 10, 1), (1, 1, 10), (5, 5, 1), (1, 5, 5), (5, 1, 5)], float)
_B /= _B.sum(1, keepdims=True)
_FIT = np.linalg.inv(_B.T @ _B) @ _B.T


def shading(V, T, zone, fold=32.0):
    """Normals for the finished triangles: (V, T, N, zone), vertices split where the surface folds.

    A big flat triangle beside a tight fillet must keep its flat normal, or the highlight runs into it in spikes. So each
    triangle first gets the three corner normals whose blend follows the exact surface best over its whole area. At each
    vertex the corners within `fold` degrees of the largest triangle's share one normal, weighted by area."""
    p = V[T]
    q = np.einsum("sk,tkc->tsc", _B, p)
    g = F.gradient(F.body, q.reshape(-1, 3))
    g = (g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)).reshape(q.shape)
    n = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    area = np.linalg.norm(n, axis=1)
    n /= np.maximum(area, 1e-12)[:, None]
    off = (g * n[:, None]).sum(2) < 0.35                    # samples that fell across a fold or a thin sheet
    g = np.where(off[..., None], n[:, None], g)
    c = np.einsum("ks,tsc->tkc", _FIT, g)
    c /= np.maximum(np.linalg.norm(c, axis=2, keepdims=True), 1e-9)

    corner = T.ravel()
    cn, w = c.reshape(-1, 3), np.repeat(area, 3) + 1e-12
    left = np.ones(len(corner), bool)
    new, N, src = np.zeros(len(corner), np.int64), [], []
    count, lim = 0, np.cos(np.radians(fold))
    while left.any():
        i = np.nonzero(left)[0]
        i = i[np.lexsort((-w[i], corner[i]))]
        first = np.r_[True, corner[i][1:] != corner[i][:-1]]
        group = np.cumsum(first) - 1
        seed = cn[i[first]]
        near = ((cn[i] * seed[group]).sum(1) > lim) | first
        i, group = i[near], group[near]
        acc = np.zeros((group[-1] + 1, 3))
        np.add.at(acc, group, cn[i] * w[i, None])
        N.append(acc)
        src.append(corner[i[np.r_[True, group[1:] != group[:-1]]]])
        new[i] = count + group
        count += len(acc)
        left[i] = False
    N, src = np.concatenate(N), np.concatenate(src)
    N[V[src][:, 1] < 1e-6, 1] = 0.0                         # the two halves meet smoothly on the centre line
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-9)
    return V[src], new.reshape(-1, 3).astype(np.int32), N, zone


def normals(V, T):
    """The field's gradient just inside each vertex's own patch, so an edge between two zones stays sharp"""
    c = V[T].mean(axis=1)
    acc = np.zeros_like(V)
    cnt = np.zeros(len(V))
    p = V[T]
    fn = np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0])
    geo = np.zeros_like(V)
    for k in range(3):
        np.add.at(acc, T[:, k], c - V[T[:, k]])
        np.add.at(cnt, T[:, k], 1)
        np.add.at(geo, T[:, k], fn)
    d = acc / np.maximum(cnt, 1)[:, None]
    n = np.linalg.norm(d, axis=1, keepdims=True)
    q = V + d * np.minimum(1.0, 0.0012 / np.maximum(n, 1e-9))
    g = F.gradient(F.body, q)
    g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
    geo /= np.maximum(np.linalg.norm(geo, axis=1, keepdims=True), 1e-12)
    bad = (g * geo).sum(axis=1) < 0.35
    g[bad] = geo[bad]
    g[V[:, 1] < 1e-6, 1] = 0.0                       # the two halves meet smoothly on the centre line
    return g / np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)


class Shell:
    def __init__(self, V, T, N, zone, names):
        self.V, self.T, self.N, self.zone, self.names = V, T, N, zone, names

    def zones(self, side):
        """{zone: (V, T, N)} of one side: +1 the right (y > 0 in the regulations' frame), -1 the left"""
        alias = LEFT_ONLY if side > 0 else RIGHT_ONLY
        names = np.array([alias.get(n, n) for n in self.names])
        out = {}
        for name in sorted(set(names)):
            k = np.isin(self.zone, np.nonzero(names == name)[0])
            if not k.any():
                continue
            V, T, N = M.compact(self.V, self.T[k], self.N)
            if side < 0:
                V, N, T = V * [1, -1, 1], N * [1, -1, 1], T[:, ::-1]
            out[name] = (V, T, N)
        return out

    def save(self, path):
        np.savez_compressed(path, V=self.V, T=self.T, N=self.N, zone=self.zone, names=np.array(self.names))

    @staticmethod
    def load(path):
        d = np.load(path)
        return Shell(d["V"], d["T"], d["N"], d["zone"], [str(n) for n in d["names"]])
