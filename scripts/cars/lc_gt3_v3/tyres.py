"""
The LC-GT3's slicks: 300/680-18 front, 310/705-18 rear, on a name of my own, Tarvane. The section is a GT3 slick's: a nearly
flat tread, a tight round shoulder, a sidewall that bulges just past the rim and a rib that guards the rim's edge.
One picture and one normal map, repeated twice round the tyre, carry the lettering, the shoulder's scrubbed band and the
moulding lines.
"""
import math

import bpy
import numpy as np

import lettering as A
from skin import Part
from smooth import Spline, step

R, W, RIM_R = {"F": 0.340, "R": 0.3525}, {"F": 0.315, "R": 0.325}, 0.2286
SIZE = {"F": "300/680-18", "R": "310/705-18"}
NAME = "TARVANE"
SEGS = 96                   # (the game's tread subdivision leaves 96 or more alone: tyre-subdivide.ts)
TEX = (2048, 512)
SIDE = 0.36                 # the share of the picture's height that one outer sidewall takes: the front's, then the rear's, then the tread
BAND = {"F": 0.0, "R": SIDE}


def section(axle):
    """The tyre's section from the inner bead over the tread to the outer bead: (x, r) in order, dense"""
    r, h = R[axle], W[axle] / 2
    H = r - RIM_R
    half = [(0.0, r), (0.30 * h, r - 0.0002), (0.60 * h, r - 0.0011), (0.80 * h, r - 0.0026), (h - 0.0215, r - 0.0052), (h - 0.0100, r - 0.0118), (h - 0.0030, r - 0.0235),
            (h - 0.0004, r - 0.40 * H), (h - 0.0002, r - 0.52 * H), (h - 0.0030, r - 0.68 * H), (h - 0.0080, RIM_R + 0.0235)]
    P = np.array(half)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    c = Spline(s, P)(np.linspace(0, s[-1], 400))
    rib = [(h - 0.0052, RIM_R + 0.0222), (h - 0.0052, RIM_R + 0.0192), (h - 0.0110, RIM_R + 0.0168), (h - 0.0200, RIM_R + 0.0120)]
    return c, np.array(rib)


def picture_rows(axle):
    """Where the outer sidewall's rows of the picture are, as radii: row 0 at the bead"""
    n = int(TEX[1] * SIDE)
    return np.linspace(RIM_R + 0.0168, R[axle] - 0.0100, n)


def tyre(axle):
    """A left tyre about its own axle, x out"""
    c, rib = section(axle)
    h = W[axle] / 2
    # fewer rows where the section runs straight
    turn = np.r_[0, np.cumsum(np.abs(np.diff(np.unwrap(np.arctan2(np.gradient(c[:, 1]), np.gradient(c[:, 0]))))))]
    along = np.linspace(0, 1, len(c))
    pick = lambda n: np.interp(np.linspace(0, 1, n), (turn / turn[-1] * 0.72 + along * 0.28), np.arange(len(c)))
    at = lambda i: np.stack([np.interp(i, np.arange(len(c)), c[:, k]) for k in (0, 1)], 1)
    out, ins = np.concatenate([at(pick(10)), rib]), at(pick(6))
    prof = np.concatenate([[(-(h - 0.0190), RIM_R + 0.0130)], (ins[::-1] * [-1, 1])[:-1], out])
    d = np.gradient(prof, axis=0)
    # normals from the smooth section, not from its few rows
    dense = np.concatenate([(c[::-1] * [-1, 1])[:-1], c])
    dn = np.gradient(dense, axis=0)
    k = np.array([np.argmin(np.hypot(*(dense - p).T)) for p in prof])
    d[1:-len(rib)] = dn[k][1:-len(rib)]
    n = np.stack([-d[:, 1], d[:, 0]], 1)
    n /= np.linalg.norm(n, axis=1, keepdims=True)
    rows = picture_rows(axle)
    outer = (prof[:, 0] > 0) & (prof[:, 1] < rows[-1])
    v = np.where(outer, BAND[axle] + np.interp(prof[:, 1], rows, np.linspace(0, SIDE, len(rows))), 0.0)
    first = int(np.argmax(outer))
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(prof, axis=0), axis=1))]
    edge = np.interp(rows[-1], prof[first - 1:first + 1, 1][::-1], [first, first - 1.0])
    s_edge = np.interp(edge, np.arange(len(s)), s)
    tread = 2 * SIDE + (1 - 2 * SIDE) * (s_edge - s) / s_edge
    # the two bands of the picture meet on one row of points: it's there twice, once for each
    prof, n = np.insert(prof, first, prof[first], 0), np.insert(n, first, n[first], 0)
    v = np.r_[tread[:first], tread[first], v[first:]]
    a = np.linspace(0, 2 * math.pi, SEGS + 1)
    p = Part("tyre")
    ca, sa = np.cos(a)[:, None], np.sin(a)[:, None]
    V = np.stack([np.broadcast_to(prof[:, 0], (SEGS + 1, len(prof))), prof[:, 1] * ca, prof[:, 1] * sa], -1)
    N = np.stack([np.broadcast_to(n[:, 0], (SEGS + 1, len(prof))), n[:, 1] * ca, n[:, 1] * sa], -1)
    U = np.stack([np.broadcast_to(-2 * a[:, None] / (2 * math.pi), (SEGS + 1, len(prof))), np.broadcast_to(v, (SEGS + 1, len(prof)))], -1)
    m = len(prof)
    i, j = np.meshgrid(np.arange(SEGS), np.delete(np.arange(m - 1), first), indexing="ij")
    q = (i * m + j).ravel()
    T = np.concatenate([np.stack([q, q + m, q + m + 1], 1), np.stack([q, q + m + 1, q + 1], 1)])
    V, N = V.reshape(-1, 3), N.reshape(-1, 3)
    f = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]])
    T = np.where(((f * N[T].mean(1)).sum(1) < 0)[:, None], T[:, ::-1], T)
    assert abs(prof[:, 0]).max() <= h + 1e-6 and prof[:, 1].max() <= R[axle] + 1e-6
    return p.add(V, N, T, "tyre_rubber", U.reshape(-1, 2))


def sidewall(axle, col, height, X, tx):
    """Paints one sidewall's rows of the two pictures; returns how far apart its rows are"""
    rows = picture_rows(axle)
    n, w = len(rows), len(X)
    mid = float(rows.mean())
    ty = (rows[-1] - rows[0]) / (n - 1)
    at = lambda r: r - mid
    r = rows[:, None]
    big, _w = A.strokes(NAME, 0.0350, stroke=0.24, gap=0.20, lean=0.16)
    small, _w = A.strokes("GT SLICK", 0.0130, stroke=0.20)
    size, _w = A.strokes(SIZE[axle], 0.0130, stroke=0.18)
    name = A.paint((n, w), (tx, ty), big, 0.0350 * 0.24, (-0.200, at(0.2870)))
    halo = A.paint((n, w), (tx, ty), big, 0.0350 * 0.24 + 0.0030, (-0.200, at(0.2870)))
    mould = np.maximum(A.paint((n, w), (tx, ty), small, 0.0130 * 0.20, (0.215, at(0.2960))), A.paint((n, w), (tx, ty), size, 0.0130 * 0.18, (0.215, at(0.2765))))
    # a printed stripe that runs from the name to the size and back
    bar = lambda x0, x1, r0, r1: np.clip(np.minimum(X - x0, x1 - X) / tx + 0.5, 0, 1) * np.clip(np.minimum(r - r0, r1 - r) / ty + 0.5, 0, 1)
    stripe = np.maximum(bar(0.335, 0.4475, 0.2850, 0.2890), bar(-0.4475, -0.345, 0.2850, 0.2890))
    col[:] = np.array([0.026, 0.026, 0.027])
    col += (0.010 * mould)[..., None]
    col[:] = col * (1 - name[..., None]) + np.array([0.62, 0.62, 0.60]) * name[..., None]
    col[:] = col * (1 - stripe[..., None]) + np.array([0.72, 0.30, 0.015]) * stripe[..., None]
    height += 0.0007 * mould + 0.0004 * halo
    for r0 in (0.2520, 0.2545, R[axle] - 0.0275):             # fine raised lines at the bead and under the shoulder
        height += 0.0006 * np.exp(-((r - r0) / 0.0007) ** 2)
    teeth = 0.5 + 0.5 * np.sign(np.sin(X[None] * 2 * math.pi / (math.pi * 0.285 / 128)))
    height += 0.0004 * teeth * step(r, R[axle] - 0.0250, R[axle] - 0.0240) * step(r, R[axle] - 0.0170, R[axle] - 0.0180)
    return ty


def pictures():
    """The colour and the normal map. Along: half the tyre's circumference; up: the front's outer sidewall from bead to
    shoulder, the rear's, then the tread and the inner side"""
    w, h = TEX
    n = int(h * SIDE)
    tx = math.pi * 0.285 / w                 # (true at the middle of the lettering)
    X = (np.arange(w) + 0.5 - w / 2) * tx
    col = np.empty((h, w, 3), np.float32)
    height = np.zeros((h, w), np.float32)
    texel_v = np.full(h, 0.0017)
    for axle, start in (("F", 0), ("R", n)):
        band = slice(start, start + n)
        texel_v[band] = sidewall(axle, col[band], height[band], X, tx)
    n = 2 * n
    # the tread: greyer than the sidewall, scrubbed lighter towards its edges
    rng = np.random.default_rng(3)
    noise = rng.random((h - n, w // 4)).repeat(4, 1)
    noise = 0.5 * noise + 0.25 * np.roll(noise, 5, 1) + 0.25 * np.roll(noise, 2, 0)
    up = np.linspace(0, 1, h - n)[:, None]
    scrub = np.exp(-((up - 0.05) / 0.05) ** 2) + np.exp(-((up - 0.68) / 0.05) ** 2)
    col[n:] = (np.array([0.034, 0.033, 0.033]) * (0.88 + 0.24 * noise)[..., None]) + (0.018 * scrub * (0.6 + 0.8 * noise))[..., None]
    srgb = np.where(col < 0.0031308, col * 12.92, 1.055 * np.power(np.maximum(col, 1e-6), 1 / 2.4) - 0.055)
    out = []
    for label, px, space in (("lc_tyre_colour", srgb, "sRGB"), ("lc_tyre_normal", A.heights_to_normals(height, (tx, texel_v)), "Non-Color")):
        img = bpy.data.images.new(label, w, h, alpha=False)
        img.colorspace_settings.name = space
        a = np.ones((h, w, 4), np.float32)
        a[..., :3] = px
        img.pixels.foreach_set(a.ravel())
        img.pack()
        out.append(img)
    return out
