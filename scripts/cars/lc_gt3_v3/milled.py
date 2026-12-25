"""Parts milled from flat stock: slabs with a true bevel round every edge, and small turned parts set on a face."""
import math

import numpy as np

from skin import Part, cap, fill, grid
from smooth import area2, unit
from turned import disc_cap, revolve

# an axle along x (turned.py) stood on a face: along y, with angles counted from up (z) towards the driver's left (x)
STAND = np.array([[0.0, 0, 1], [1, 0, 0], [0, 1, 0]])


def inset(q, d):
    """A closed loop (anticlockwise) drawn in by d, each point along the bisector of its two edges"""
    a, b = unit(q - np.roll(q, 1, 0)), unit(np.roll(q, -1, 0) - q)
    na, nb = np.stack([-a[:, 1], a[:, 0]], 1), np.stack([-b[:, 1], b[:, 0]], 1)
    m = unit(na + nb)
    return q + m * d / np.maximum((m * na).sum(1, keepdims=True), 0.5)


def slab(part, loops, y0, y1, face, edge=None, bevel=0.0008, bevel_material=None, back=None, back_bevel=None, front=True, weave=None):
    """A slab from y0 (its back) to y1 (the face the driver sees): `loops` are its outline and any holes, (x, z) in metres.
    The bevels are flat and crisp. `edge`, `bevel_material`, `back`: the materials there, `face` where not given; back=False leaves the back open.
    `weave`: metres a repeat of a cloth takes, laid flat on the faces and wrapped round the edges"""
    edge, bevel_material = edge or face, bevel_material or edge or face
    back_bevel = bevel if back_bevel is None else back_bevel
    Q = []
    for i, q in enumerate(loops):
        q = np.asarray(q, float)
        Q.append(q if (area2(q) > 0) == (i == 0) else q[::-1])
    at = lambda q, y: np.stack([q[:, 0], np.full(len(q), y), q[:, 1]], 1)

    def lid(y, d, n, material):
        held = [inset(q, d) for q in Q]
        P, T, _b = fill(held, np.empty((0, 2)))
        # (x, z) anticlockwise faces -y
        part.add(at(P, y), np.tile([0, n, 0], (len(P), 1)), T[:, ::-1] if n > 0 else T, material, uv=P / weave if weave else None)
        return held
    held = lid(y1, bevel, 1.0, face) if front else [inset(q, bevel) for q in Q]
    low = lid(y0, back_bevel, -1.0, back or face) if back is not False else Q
    for q, a, b in zip(Q, held, low):
        t = unit(np.roll(q, -1, 0) - np.roll(q, 1, 0))
        o = np.stack([t[:, 1], 0 * t[:, 0], -t[:, 0]], 1)
        up = np.array([0, 1.0, 0])
        rows = [(at(a, y1), at(q, y1 - bevel), bevel_material, unit(o + up))] if bevel else []
        rows.append((at(q, y1 - bevel), at(q, y0 + (back_bevel if back is not False else 0)), edge, o))
        if back is not False and back_bevel:
            rows.append((at(q, y0 + back_bevel), at(b, y0), edge, unit(o - up)))
        shut = np.r_[np.arange(len(q)), 0]
        far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(q[shut], axis=0), axis=1))]
        for A, B, m, n in rows:
            if weave:
                part.U[len(part.V)] = np.concatenate([np.stack([far, y], 1) for y in (A[shut, 1], B[shut, 1])]) / weave
                grid(part, np.stack([A[shut], B[shut]]), m, N=np.stack([n[shut], n[shut]]))
            else:
                grid(part, np.stack([A, B]), m, closed_v=True, N=np.stack([n, n]))
    return part


def set_on(part, sub, at, y, turn=0.0):
    """A part turned about x, stood on the face at (x, z), height y, and swung round by `turn` (clockwise as the driver sees it)"""
    c, s = math.cos(turn), math.sin(turn)
    M = np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]]) @ STAND
    return part.merge(sub.moved(M, (at[0], y, at[1])))


def screw(r=0.0030, height=0.0014, material="alloy_bare", segs=12, socket=True):
    """A button-head screw with a hexagon socket"""
    p = Part("screw")
    if not socket:
        revolve(p, [(0, r), (height * 0.6, r), (height, r * 0.72)], segs, material, crisp=60)
        return disc_cap(p, height, r * 0.72, segs, material)
    revolve(p, [(0, r), (height * 0.5, r), (height, r * 0.62)], segs, material, crisp=60)
    a = np.linspace(0, 2 * math.pi, segs, endpoint=False)
    hexa = r * 0.42 / np.cos((a + math.pi / 6) % (math.pi / 3) - math.pi / 6)
    ring = lambda x, rr: np.stack([np.full(segs, x), rr * np.cos(a), rr * np.sin(a)], 1)
    grid(p, np.stack([ring(height, np.full(segs, r * 0.62)), ring(height, hexa)]), material, closed_v=True, out=(1, 0, 0))
    return cap(p, ring(height, hexa) + [0.00002, 0, 0], "liner_black", (1, 0, 0))


def laid(part, first, uv):
    """Texture coordinates for every piece added since `first`: uv(points, normals)"""
    for i in range(first, len(part.V)):
        part.U[i] = uv(part.V[i], part.N[i])


def cloth(size):
    """Coordinates for a repeating cloth `size` metres a repeat, laid straight on to each piece from the side it mostly faces"""
    def uv(V, N):
        k = int(np.argmax(np.abs(N).mean(0)))
        a, b = [i for i in range(3) if i != k]
        return V[:, [a, b]] / size
    return uv
