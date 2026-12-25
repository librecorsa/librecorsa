"""Turned and milled pieces about an axle (x): revolved sections, bolts, and boxes laid round a circle."""
import math

import numpy as np

from skin import cap, grid
from smooth import unit


def polar(x, r, a):
    """Points at x along the axle, radius r and angle a (radians, from +y towards +z)"""
    x, r, a = np.broadcast_arrays(np.asarray(x, float), r, a)
    return np.stack([x, r * np.cos(a), r * np.sin(a)], -1)


def revolve(part, prof, segs, material, centre=(0.0, 0.0), phase=0.0, crisp=30.0, lobes=None):
    """A section turned about the axle: `prof` lists (x, r) clockwise round the material (x to the right, r up), so the
    outside faces out. Corners sharper than `crisp` degrees stay corners. `centre`: (y, z) of the axis; `lobes(a, r)`
    changes the radius round the circle"""
    P = np.array(prof, float)
    a = phase + np.linspace(0, 2 * math.pi, segs, endpoint=False)
    d = unit(np.diff(P, axis=0))
    n = np.stack([-d[:, 1], d[:, 0]], 1)
    runs, k = [], 0
    for i in range(1, len(d)):
        if math.degrees(math.acos(np.clip(d[i] @ d[i - 1], -1, 1))) > crisp:
            runs.append((k, i))
            k = i
    runs.append((k, len(d)))
    for i0, i1 in runs:
        Q = P[i0:i1 + 1]
        m = np.concatenate([n[i0:i0 + 1], unit(n[i0:i1 - 1] + n[i0 + 1:i1]) if i1 - i0 > 1 else n[:0], n[i1 - 1:i1]])
        r = Q[:, 1:2] * np.ones(segs)
        if lobes is not None:
            r = lobes(a[None], r)
        G = polar(Q[:, 0:1], r, a[None])
        if lobes is None:
            N = np.stack([m[:, 0:1] * np.ones(segs), m[:, 1:2] * np.cos(a), m[:, 1:2] * np.sin(a)], -1)
        else:
            t = np.roll(G, -1, 1) - np.roll(G, 1, 1)
            along = np.gradient(G, axis=0) if len(G) > 1 else G
            N = unit(np.cross(t, along))
            N *= np.sign((N * np.stack([m[:, 0:1] * np.ones(segs), m[:, 1:2] * np.cos(a), m[:, 1:2] * np.sin(a)], -1)).sum(-1, keepdims=True))
        grid(part, G + [0, *centre], material, closed_v=True, N=N)
    return part


def disc_cap(part, x, r, segs, material, centre=(0.0, 0.0), phase=0.0, out=1.0):
    a = phase + np.linspace(0, 2 * math.pi, segs, endpoint=False)
    return cap(part, polar(x, r, a) + [0, *centre], material, (out, 0, 0))


def bolt(part, x, centre, r, height, segs, material):
    """A round head on a face at x, its rim chamfered and its face a little hollow"""
    revolve(part, [(x, r), (x + height * 0.72, r), (x + height, r * 0.80), (x + height * 0.70, r * 0.52)], segs, material, centre=centre, crisp=25)
    return disc_cap(part, x + height * 0.70, r * 0.52, segs, material, centre=centre)


def arc_box(part, x, r, a, n, material):
    """A box bent round the axle: x[0] to x[1] along it, r[0] to r[1] out from it, from angle a[0] to a[1] in n steps"""
    t = np.linspace(a[0], a[1], n + 1)
    e = polar(0, 1, t)
    for k in (0, 1):
        s = 2.0 * k - 1
        G = polar(np.array(x)[:, None], r[k], t[None])
        grid(part, G, material, N=np.broadcast_to(e * s, G.shape))
        G = polar(x[k], np.array(r)[:, None], t[None])
        grid(part, G, material, N=np.broadcast_to([s, 0, 0], G.shape))
        G = polar(np.array(x)[:, None], np.array(r)[None], t[-k])
        grid(part, G, material, N=np.broadcast_to(np.cross([1.0, 0, 0], e[-k]) * s, G.shape))
    return part


def block(part, x, r, s, a, material, slope=0.0):
    """A box laid on a circle about the axle: from x[0] to x[1] along it, radius r[0] to r[1], s wide round it, middle at
    angle a; the top is narrower by `slope`"""
    e, t = np.array([0, math.cos(a), math.sin(a)]), np.array([0, -math.sin(a), math.cos(a)])
    c = lambda i, j, k: np.array([x[i] + (slope if i == 0 else -slope) * k, 0, 0]) + e * r[k] + t * (s / 2 - slope * k) * (1 if j else -1)
    faces = [((0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1), e), ((1, 0, 0), (1, 1, 0), (1, 1, 1), (1, 0, 1), np.array([1.0, 0, 0])), ((0, 0, 0), (0, 1, 0), (0, 1, 1), (0, 0, 1), np.array([-1.0, 0, 0])),
             ((0, 1, 0), (1, 1, 0), (1, 1, 1), (0, 1, 1), t), ((0, 0, 0), (1, 0, 0), (1, 0, 1), (0, 0, 1), -t)]
    for *q, n in faces:
        V = np.array([c(*k) for k in q])
        T = np.array([[0, 1, 2], [0, 2, 3]])
        if np.cross(V[1] - V[0], V[2] - V[0]) @ n < 0:
            T = T[:, ::-1]
        part.add(V, np.tile(n, (4, 1)), T, material)
    return part
