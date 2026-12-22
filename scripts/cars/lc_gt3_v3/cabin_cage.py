"""
The roll cage. Its front leg runs up the windscreen pillar on the line where the driver sees that pillar, so tube and pillar
cover the same bit of the road; everything else hangs off it: main hoop behind the seats, roof bars either side of the hatch,
crossed bars in the doors, the bar for the belts, and two stays back over the fuel cell.
"""
import numpy as np

import blocks as K
import cockpit as C
from cabin_shell import FLOOR_Z, SKIN
from form import TOPV, land
from panels import BASE
from skin import Part, grid, tube
from smooth import polyline_resample, unit

TUBE, STAY = 0.0200, 0.0175
HOOP_Y = 0.800
ROOF = 0.046                       # how far under the paint the roof's tubes run (their middles)


def front_leg(L):
    """The front leg's middle on the driver's side, from the foot of the pillar to the roof"""
    side, top = L["screen_side"], L["dlo_top"]
    a = polyline_resample(side, n=12)
    b = polyline_resample(top[top[:, 1] < 0.13], n=12)
    mid = 0.5 * (a + b)
    P = mid + unit(C.EYE - mid) * 0.052
    # never nearer to the pillar's lining than a finger's width
    n = BASE.normal(mid)
    need = SKIN + TUBE + 0.006
    deep = ((mid - P) * n).sum(1, keepdims=True)
    return P - n * np.maximum(need - deep, 0)


def under_roof(x, y, d=ROOF):
    q = land(BASE, TOPV, np.array([[x, y]]))
    return (q - BASE.normal(q) * d)[0]


def build(P, L):
    p = P["cabin_cage"] = Part("interior_cage")
    leg = front_leg(L)
    for s in (1, -1):
        f = np.array([s, 1.0, 1.0])
        knee = leg[0] + [0.012, -0.035, -0.045]
        foot = np.array([0.742, -0.470, FLOOR_Z + 0.004])
        corner = leg[-1]
        shoulder = under_roof(0.590, HOOP_Y - 0.02)
        rail = [corner, under_roof(0.608, 0.30), under_roof(0.606, 0.55), shoulder]
        run = np.concatenate([K.bent([foot, [0.742, -0.440, 0.640], knee, leg[1]], 0.12)[:-1], leg[1:-1], K.bent([leg[-2], *rail], 0.10)[1:]])
        tube(p, run * f, TUBE, K.CAGE, segs=16)
        up = run[:int(np.argmax(run[:, 2] > 0.95)) + 1]
        boot = np.array([[np.interp(z, up[:, 2], up[:, i]) for i in range(3)] for z in (0.790, 0.830, 0.842, 0.856, 0.860)])
        tube(p, boot * f, [0.040, 0.036, 0.029, 0.026, 0.021], K.FOAM, segs=20)                   # where it goes into the dash
        # the hoop's leg, and its foot on the sill
        hoop = K.bent([[0.735, HOOP_Y, FLOOR_Z + 0.004], [0.735, HOOP_Y, 0.800], shoulder, under_roof(0.30, HOOP_Y), under_roof(0.0, HOOP_Y)], [0.16, 0.10, 0.3])
        tube(p, hoop * f, TUBE, K.CAGE, segs=16)
        for q in (foot, np.array([0.735, HOOP_Y, FLOOR_Z])):
            K.box(p, q * f, (0.095, 0.006, 0.110), K.CAGE, K.turn("x", 90), r=0.012)
        # the door's cross, and the bar along the sill's top
        a0, a1 = np.array([0.742, -0.446, 0.270]), np.array([0.742, -0.440, 0.600])
        b0, b1 = np.array([0.735, HOOP_Y, 0.260]), np.array([0.735, HOOP_Y, 0.610])
        for u, v in ((a0, b1), (a1, b0)):
            m = 0.5 * (u + v) + [0.022, 0, 0]
            tube(p, K.bent([u, m, v], 0.6) * f, STAY, K.CAGE, segs=14)
        K.box(p, (0.5 * (a0 + b1) + [0.022, 0, 0]) * f, (0.150, 0.005, 0.090), K.CAGE, K.turn("z", 90 * s), r=0.02)
        # roof: from the screen's header to the hoop, beside the hatch
        tube(p, np.array([under_roof(0.300, y, 0.044) for y in np.linspace(0.118, HOOP_Y - 0.012, 7)]) * f, STAY, K.CAGE, segs=14)
        # back over the fuel cell
        tube(p, np.array([under_roof(0.500, HOOP_Y + 0.01, 0.055), [0.500, 1.545, 0.888]]) * f, STAY, K.CAGE, segs=14)
        gusset(p, corner, under_roof(0.608, 0.24), under_roof(0.46, 0.105), f)
        # foam on the rail and the hoop beside the head
        pad = np.array([q for q in run if 0.17 < q[1] < 0.70 and q[2] > 1.0])
        tube(p, polyline_resample(pad, spacing=0.04) * f, 0.0320, K.FOAM, segs=16)
    x = np.linspace(-0.590, 0.590, 15)
    head = np.array([under_roof(k, 0.086 + 0.02 * (abs(k) / 0.59) ** 2) for k in x])
    head[0], head[-1] = leg[-1] * [-1, 1, 1], leg[-1]
    tube(p, head, TUBE, K.CAGE, segs=16)
    tube(p, [(-0.735, HOOP_Y, 0.715), (0.735, HOOP_Y, 0.715)], TUBE, K.CAGE, segs=16)             # the belts' bar
    tube(p, [(0.600, HOOP_Y, 1.080), (-0.725, HOOP_Y, 0.200)], STAY, K.CAGE, segs=14)
    tube(p, [(-0.742, -0.440, 0.640), (0.742, -0.440, 0.640)], STAY, K.CAGE, segs=14)             # under the dash
    tube(p, [(-0.500, 1.500, 0.905), (0.440, HOOP_Y + 0.02, 1.130)], STAY, K.CAGE, segs=14)


def gusset(p, corner, along, across, f):
    """A folded plate in the corner between the leg, the roof rail and the header"""
    V = np.array([corner, along, across]) * f
    n = unit(np.cross(V[1] - V[0], V[2] - V[0]))
    for s in (1, -1):
        q = V + n * 0.004 * s
        p.add(q, np.tile(n * s, (3, 1)), [[0, 1, 2]] if s > 0 else [[0, 2, 1]], K.CAGE)
    grid(p, np.stack([V[1:] + n * 0.004, V[1:] - n * 0.004]), K.CAGE, out=V[1:] - V[0])
