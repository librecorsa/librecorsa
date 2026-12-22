"""
The roll cage, welded up from 38 and 35 mm tube. Its front leg runs up the windscreen pillar on the line where the driver sees
that pillar, so tube and pillar cover the same bit of the road; everything else hangs off it: main hoop behind the seats, roof
bars either side of the hatch, crossed bars in the doors, the bar for the belts, and two stays back over the fuel cell.
"""
import math

import numpy as np

import blocks as K
import cockpit as C
import trim_sheet as D
from cabin_shell import SILL_Z, SKIN
from dash_form import Dash
from form import TOPV, land
from milled import slab
from panels import BASE
from skin import Part, frames, grid, tube
from smooth import polyline_resample, unit

TUBE, STAY = 0.0190, 0.0175
HOOP_Y = 0.800
ROOF = 0.046                       # how far under the paint the roof's tubes run (their middles)
UP = K.turn("x", 90)               # what stands on the floor


def front_leg(L):
    """The front leg's middle on the driver's side, from the foot of the pillar to the roof"""
    side, top = L["screen_side"], L["dlo_top"]
    a = polyline_resample(side, n=12)
    b = polyline_resample(top[top[:, 1] < 0.13], n=12)
    mid = 0.5 * (a + b)
    P = mid + unit(C.EYE - mid) * 0.052
    # close to the pillar's lining, but never touching it
    n = BASE.normal(mid)
    need = SKIN + TUBE + 0.004
    deep = ((mid - P) * n).sum(1, keepdims=True)
    return P - n * np.maximum(need - deep, 0)


def under_roof(x, y, d=ROOF):
    q = land(BASE, TOPV, np.array([[x, y]]))
    return (q - BASE.normal(q) * d)[0]


def side_tube(L):
    """The long tube on the driver's side: its foot on the sill, its leg along the pillar, the points of its rail under the roof, and the
    whole run of it from the sill back to the hoop"""
    leg = front_leg(L)
    rail = [leg[-1], under_roof(0.608, 0.30), under_roof(0.606, 0.55), under_roof(0.590, HOOP_Y - 0.02)]
    foot = np.array([0.742, -0.470, SILL_Z])
    knee = leg[0] + [0.012, -0.035, -0.045]
    return foot, leg, rail, np.concatenate([K.bent([foot, [0.742, -0.440, 0.640], knee, leg[1]], 0.12, 7)[:-1], leg[1:-1], K.bent([leg[-2], *rail], 0.10, 7)[1:]])


def build(P, L):
    p = P["cabin_cage"] = Part("interior_cage")
    foot, leg, rail, run = side_tube(L)
    corner = leg[-1]
    k = int(np.argmin(np.linalg.norm(run - corner, axis=1)))
    corner, bend = run[k], unit(run[k + 1] - run[k - 1])            # where the header meets the leg, in its bend
    x = np.linspace(-0.590, 0.590, 15)
    head = np.array([under_roof(q, 0.086 + 0.02 * (abs(q) / 0.59) ** 2) for q in x])
    head[0], head[-1] = corner * [-1, 1, 1], corner
    tube(p, head, TUBE, K.CAGE, segs=14)
    dash = Dash(L)
    for s in (1, -1):
        f = np.array([s, 1.0, 1.0])
        shoulder = rail[-1]
        tube(p, run * f, TUBE, K.CAGE, segs=16)
        gaiter(p, run, dash, f)
        # the hoop's leg, and its foot on the sill
        hoop = K.bent([[0.735, HOOP_Y, SILL_Z], [0.735, HOOP_Y, 0.800], shoulder, under_roof(0.30, HOOP_Y), under_roof(0.0, HOOP_Y)], [0.16, 0.10, 0.3])
        tube(p, hoop * f, TUBE, K.CAGE, segs=16)
        for q in (foot, np.array([0.735, HOOP_Y, SILL_Z])):
            base_plate(p, q * f)
        # the door's cross, and the plates over the middle of it
        a0, a1 = np.array([0.742, -0.446, 0.270]), np.array([0.742, -0.440, 0.600])
        b0, b1 = np.array([0.735, HOOP_Y, 0.260]), np.array([0.735, HOOP_Y, 0.610])
        out = np.array([0.022, 0, 0])
        for u, v in ((a0, b1), (a1, b0)):
            m = 0.5 * (u + v) + out
            tube(p, K.bent([u, m, v], 0.6) * f, STAY, K.CAGE, segs=14)
            for e in (u, v):
                K.weld(p, K.joint(m * f, (e - m) * f, STAY, e * f, (0, 0, 1), TUBE))
        c = 0.5 * (a0 + b1) + out
        diamond(p, c, f)
        # roof: from the screen's header to the hoop, beside the hatch
        bar = np.array([under_roof(0.300, y, 0.044) for y in np.linspace(0.095, HOOP_Y, 8)]) * f
        tube(p, bar, STAY, K.CAGE, segs=14)
        K.weld(p, K.joint(bar[1], bar[0] - bar[1], STAY, bar[0], (1, 0, 0), TUBE))
        K.weld(p, K.joint(bar[-2], bar[-1] - bar[-2], STAY, bar[-1], (1, 0, 0), TUBE))
        K.weld(p, K.joint(head[-2] * f, (head[-1] - head[-2]) * f, TUBE, corner * f, bend * f, TUBE))
        # back over the fuel cell
        stay = np.array([under_roof(0.500, HOOP_Y + 0.01, 0.055), [0.500, 1.545, 0.888]]) * f
        tube(p, stay, STAY, K.CAGE, segs=14)
        K.weld(p, K.joint(stay[1], stay[0] - stay[1], STAY, stay[0], (1, 0, 0), TUBE))
        gusset(p, corner, under_roof(0.608, 0.235), under_roof(0.455, 0.103), f)
        gusset(p, under_roof(0.590, HOOP_Y - 0.004), under_roof(0.606, 0.66), under_roof(0.46, HOOP_Y), f)
        # foam on the rail and along the hoop beside the head
        along = polyline_resample(np.array([q for q in run if 0.222 < q[1] < 0.72 and q[2] > 1.0]), spacing=0.045)
        padding(p, along * f, straps=(0.06, 0.36, 0.66, 0.94))
        K.weld(p, K.joint(np.array([0.60 * s, HOOP_Y, 0.715]), (s, 0, 0), TUBE, np.array([0.735 * s, HOOP_Y, 0.715]), (0, 0, 1), TUBE))
    tube(p, [(-0.735, HOOP_Y, 0.715), (0.735, HOOP_Y, 0.715)], TUBE, K.CAGE, segs=16)             # the belts' bar
    a, b = np.array([0.600, HOOP_Y, 1.080]), np.array([-0.725, HOOP_Y, 0.275])
    tube(p, [a, b], STAY, K.CAGE, segs=14)
    m = 0.5 * (a + b)
    K.weld(p, K.joint(m, b - m, STAY, b, (0, 0, 1), TUBE))
    tube(p, [(-0.742, -0.440, 0.706), (0.742, -0.440, 0.706)], STAY, K.CAGE, segs=10)             # inside the dash
    a, b = np.array([-0.500, 1.500, 0.905]), np.array([0.440, HOOP_Y + 0.02, 1.130])
    tube(p, [a, b], STAY, K.CAGE, segs=14)
    m = 0.5 * (a + b)
    K.weld(p, K.joint(m, a - m, STAY, a, (0, 1, 0.1), STAY))
    padding(p, np.array([under_roof(k, HOOP_Y) for k in np.linspace(0.230, 0.500, 5)]), straps=(0.12, 0.88))


def gaiter(p, run, dash, f):
    """Where the leg comes up through the dash: a rubber boot of three folds, clamped to the tube, on a ring screwed to the top"""
    up = [i for i in range(1, len(run)) if 0.74 < run[i][2] < 0.93]
    over = [run[i][2] - float(dash.top(run[i][0], run[i][1])) for i in up]
    k = next(j for j, d in enumerate(over) if d > 0)
    i = up[k]
    a, b = run[i - 1], run[i]
    da = a[2] - float(dash.top(a[0], a[1]))
    c = a + (b - a) * (-da / (over[k] - da))
    t = unit(b - a)
    _q, n = dash.on_top(c[0], c[1])
    n[0] = min(n[0], 0.0)
    n = unit(n * [0.4, 1, 1])
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(run, axis=0), axis=1))]
    s0 = far[i - 1] + np.linalg.norm(c - a)
    at = lambda s: np.array([np.interp(s0 + s, far, run[:, j]) for j in range(3)])

    def ring(s, r, lean):
        """A circle round the leg, `lean` of the way from the dash's own slope to square on the tube"""
        axis = unit(n * (1 - lean) + t * lean)
        u = unit(np.cross(axis, [0.0, 1.0, 0.2]))
        v = np.cross(axis, u)
        th = np.linspace(0, 2 * math.pi, 18, endpoint=False)
        return at(s) + (u * np.cos(th)[:, None] + v * np.sin(th)[:, None]) * r
    flat = [ring(0, 0.0435, 0) + n * d for d in (-0.004, 0.0022)] + [ring(0, 0.0425, 0) + n * 0.0032, ring(0, 0.0355, 0) + n * 0.0032]
    q = Part("boot")
    K.loft(q, flat, K.ALLOY)
    # under the ring a sleeve of the dash's own flock closes the leg in, down to the dash's foot
    down = np.linspace(0, float(np.interp(0.664, run[:i + 1, 2], far[:i + 1])) - s0, 5)
    K.loft(q, [ring(d, 0.0300, 0.0 if d == 0 else 1.0) for d in down[::-1]] + [ring(0.0, 0.0300, 0.0)], K.FLOCK)
    K.loft(q, [ring(down[-1] + d, r, 1.0) for d, r in ((0.004, 0.0300), (0.003, 0.0330), (-0.006, 0.0330), (-0.008, 0.0300), (-0.008, TUBE))], K.NYLON)
    folds = [(0.0030, 0.0350, 0.02), (0.0075, 0.0365, 0.15), (0.0115, 0.0315, 0.3), (0.0160, 0.0335, 0.45), (0.0200, 0.0285, 0.6), (0.0245, 0.0300, 0.75), (0.0285, 0.0252, 0.9), (0.0320, 0.0240, 1.0), (0.0400, 0.0235, 1.0), (0.0410, TUBE - 0.0004, 1.0)]
    first = len(q.V)
    K.loft(q, [ring(s, r, lean) for s, r, lean in folds], K.DETAIL)
    K.coloured(q, first, "rubber")
    first = len(q.V)
    K.loft(q, [ring(s, r, 1.0) for s, r in ((0.0340, 0.0236), (0.0342, 0.0249), (0.0382, 0.0249), (0.0384, 0.0232))], K.DETAIL)          # its clamp
    K.coloured(q, first, "alloy")
    M = np.stack([np.cross(n, unit([0, 0.3, 1.0] - n * (n @ [0, 0.3, 1.0]))), n, unit([0, 0.3, 1.0] - n * (n @ [0, 0.3, 1.0]))], 1)
    for k in range(4):
        a = math.pi / 2 * k + 0.7
        K.stud(q, c + n * 0.0030 + M @ [0.0392 * math.cos(a), 0, 0.0392 * math.sin(a)], M, 0.0027, 0.0012, "socket_black", 8, "dark")
    V = [v * f for v in q.V]
    if f[0] < 0:
        q.T = [T[:, ::-1] for T in q.T]
        q.N = [N * f for N in q.N]
    q.V = V
    p.merge(q)


def padding(p, P, straps, r=0.0325):
    """A sleeve of foam round a tube, sewn shut along its underside, its ends cut square, held by straps"""
    t, a, b = frames(P)
    segs = 16
    th = np.linspace(0, 2 * math.pi, segs + 1)
    N = a[:, None] * np.cos(th)[None, :, None] + b[:, None] * np.sin(th)[None, :, None]
    far = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    p.U[len(p.V)] = np.stack(np.broadcast_arrays(th[None] * r, far[:, None]), -1).reshape(-1, 2) / K.REPEAT[K.CLOTH]
    grid(p, P[:, None] + N * r, K.CLOTH, N=N)
    for k, s in ((0, -1), (-1, 1)):
        ring = np.stack([P[k] + N[k] * q for q in (r, r * 0.55)])
        p.U[len(p.V)] = np.concatenate([D.cell("foam_end", np.cos(th) * q, np.sin(th) * q) for q in (0.88, 0.50)])
        grid(p, ring, K.DETAIL, N=np.broadcast_to(t[k] * s, ring.shape))
    for k in straps:
        c = np.array([np.interp(k * far[-1], far, P[:, i]) for i in range(3)])
        i = min(int(np.searchsorted(far, k * far[-1])), len(P) - 1)
        ring = c + N[i] * (r + 0.0010)
        K.tape(p, ring, t[i], 0.022, "web", 0.0016)
        K.box(p, c + N[i][2] * (r + 0.0022), (0.0260, 0.0030, 0.0200), K.ALLOY, np.stack([t[i], N[i][2], np.cross(t[i], N[i][2])], 1), r=0.003, bevel=0.0006)


def base_plate(p, at):
    """A foot: a plate on the box sill, set outwards so that its four bolts clear the tube, and the weld round the tube"""
    out = np.sign(at[0]) * 0.024
    K.box(p, at + [out, 0, 0.0025], (0.088, 0.0060, 0.130), K.CAGE, UP, r=0.012, bevel=0.0012)
    for x in (-0.031, 0.031):
        for y in (-0.050, 0.050):
            K.spin(p, [(0, 0.0105), (0.0012, 0.0105), (0.0012, 0.0070)], UP, at + [out + x, y, 0.0055], segs=14, colour="alloy")
            K.stud(p, at + [out + x, y, 0.0067], UP, 0.0078, 0.0060, "stud", 6, turned=700 * x + 300 * y)
    a = np.linspace(0, 2 * math.pi, 12, endpoint=False)
    K.weld(p, at + np.stack([(TUBE + 0.001) * np.cos(a), (TUBE + 0.001) * np.sin(a), 0 * a + 0.0060], 1))


def diamond(p, c, f):
    """The plate that ties the crossed bars together, with a hole in its middle"""
    q = Part("plate")
    a = np.linspace(0, 2 * math.pi, 18, endpoint=False)
    slab(q, [K.W.fillet([(92, 0, 14), (0, 46, 18), (-92, 0, 14), (0, -46, 18)], 20), 0.016 * np.stack([np.cos(a), np.sin(a)], 1)], -0.0015, 0.0015, K.CAGE, bevel=0.0006)
    for s in (1, -1):
        p.merge(Part("p").merge(q).moved(K.turn("z", 90), (c + [s * (STAY + 0.0005), 0, 0]) * f))


def gusset(p, corner, along, across, f):
    """A folded plate in the corner between two tubes, with a hole and a rolled edge"""
    A, B, Q = corner * f, along * f, across * f
    x, n = unit(B - A), unit(np.cross(B - A, Q - A))
    z = np.cross(n, x)
    flat = lambda v: np.array([(v - A) @ x, (v - A) @ z])
    b, q = flat(B), flat(Q)
    m = 0.5 * (b + q)
    inner = 0.86 * m                       # its free edge curves in towards the corner
    loop = 1e3 * np.array([[0.0, 0.0], b, 0.5 * (b + inner), 0.5 * (q + inner), q])
    loop = [(*v, r) for v, r in zip(loop, (1, 2, 60, 60, 2))]
    a = np.linspace(0, 2 * math.pi, 14, endpoint=False)
    hole = 0.56 * m + 0.0125 * np.stack([np.cos(a), np.sin(a)], 1)
    g = Part("gusset")
    if np.cross(np.append(b, 0), np.append(q, 0))[2] < 0:
        loop = loop[::-1]
    slab(g, [K.W.fillet(loop, 16), hole], -0.0016, 0.0016, K.CAGE, bevel=0.0007)
    # slab's own frame is (x, thickness, z), right-handed with y = z x x
    p.merge(g.moved(np.stack([x, np.cross(z, x), z], 1), A))
