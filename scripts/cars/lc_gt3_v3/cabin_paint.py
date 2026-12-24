"""
The cabin's painted metal: one satin grey over floor, sills, tunnel, bulkheads and roof, with what a welded shell has on it: ribs
pressed into the sheets, sealant in the corners, and flanges held by a row of spot welds. The paint is a strip of the trim sheet,
laid on by where a point is: dirty and scuffed in the driver's footwell, clean everywhere else.
"""
import math

import numpy as np

import blocks as K
from skin import grid, grid_normals
from smooth import unit
from trim_sheet import strip

FLOOR = 0.105                                    # the floor's height
LANES = ((0.090, 0.690), (-0.690, -0.150))       # the floor either side of the tunnel, from edge to edge


def grime(V, N):
    """How far across the strip of paint a point lies: 0 in the middle of a floor, 0.3 in the corners where the driver's shoes get to,
    0.6 and more up the walls and wherever they don't"""
    x, y, z = V.T
    shoes = np.clip((0.16 - y) / 0.30, 0, 1) * (x > 0.02)               # the driver's footwell; elsewhere nothing but the clean rows
    high = np.clip((z - FLOOR) / 0.95, 0, 1) ** 0.8
    wall = 0.62 - 0.32 * shoes * np.clip(1 - high / 0.35, 0, 1) + 0.30 * high
    a, b = np.where(x[:, None] > 0, LANES[0], LANES[1]).T
    floor = 0.02 + 0.28 * shoes * np.clip(np.abs(2 * (x - a) / (b - a) - 1), 0, 1)
    return np.where((z < FLOOR + 0.012) & (N[:, 2] > 0.5), floor, wall)


def paint(p, first):
    """The shell's grey on the trim sheet's pieces of p since `first`"""
    names = p.pieces()
    for i in range(first, len(p.V)):
        if names[i] == K.DETAIL:
            V, N = p.V[i], p.N[i]
            along = V[:, 0] if np.abs(N[:, 1]).mean() > 0.7 else V[:, 1]
            p.U[i] = strip("shell", along + 0.31 * V[:, 2], grime(V, N))
    return p


def rib(p, run, n, wide=0.030, high=0.0080, spacing=0.0):
    """A rib pressed into a sheet, along a run of points that lie on it; `n` the way out of the sheet, one or one for each point;
    `spacing`: how close its points lie on a sheet that isn't flat"""
    P = np.asarray(run, float)
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    n = np.broadcast_to(np.asarray(n, float), P.shape)
    ends = np.array([0.0, 0.35, 1.0]) * wide                   # rounded off over its own width at each end
    between = np.linspace(wide, far[-1] - wide, int((far[-1] - 2 * wide) / spacing) + 2)[1:-1] if spacing else []
    s = np.concatenate([ends, between, far[-1] - ends[::-1]])
    at = lambda A: np.stack([np.interp(s, far, A[:, i]) for i in range(3)], 1)
    Q, m = at(P), unit(at(n))
    side = unit(np.cross(m, np.gradient(Q, axis=0)))
    near = np.clip(np.minimum(s, far[-1] - s) / wide, 0, 1)
    up, half = np.sin(0.5 * math.pi * near) ** 1.2 * high, wide / 2 * np.sqrt(np.clip(1 - (1 - near) ** 2, 0.02, 1))
    across = np.linspace(-1, 1, 5)
    G = np.stack([Q + side * (half * a)[:, None] + m * (up * math.cos(0.5 * math.pi * a) ** 2 - 0.0003 * (abs(a) == 1))[:, None] for a in across])
    N = grid_normals(G)
    N = N * np.sign((N * m[None]).sum(-1, keepdims=True))
    N[0] = N[-1] = m
    N[:, 0], N[:, -1] = m[0], m[-1]
    first = len(p.V)
    grid(p, G, K.DETAIL, N=N)
    return paint(p, first)


def ribs(p, runs, n, **kw):
    for run in runs:
        rib(p, run, n, **kw)


def caulk(p, run, r=0.0055):
    """A bead of sealant along a corner, half sunk in it"""
    return K.pipe(p, run, r, "caulk", 6)


def flange(p, run, side, wide=0.017):
    """The edge of one sheet spot-welded on another, along a run of points on it; `side` points across it"""
    return K.tape(p, run, side, wide, "spots", 0.0022)
