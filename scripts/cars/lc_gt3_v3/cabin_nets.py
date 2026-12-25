"""
The two nets that keep the driver's arms and head inside: one between the seats, one in the door's window. Black webbing,
sewn where the straps cross, with a red latch that lets each of them go.
"""
import numpy as np

import blocks as K
from cabin_cage import HOOP_Y, STAY, TUBE, side_tube, under_roof
from skin import Part, tube
from smooth import unit


def build(P, L):
    p = P["cabin_nets"] = Part("seat_belt_nets")
    centre_net(p)
    window_net(p, L)


def net(p, corners, across, down, width=0.024):
    """Webbing over a four-sided field: `corners` are front top, rear top, rear foot, front foot; `across` and `down` where the
    straps run, as shares of the way"""
    a, b, c, d = (np.array(k, float) for k in corners)
    at = lambda u, v: (a + (b - a) * u) * (1 - v) + (d + (c - d) * u) * v
    n = unit(np.cross(b - a, d - a))
    t = np.linspace(0, 1, 4)
    for v in across:
        K.tape(p, np.array([at(u, v) for u in t]), np.cross(n, b - a), width, "web", 0.0020)
    for u in down:
        K.tape(p, np.array([at(u, v) for v in t]) + n * 0.0022, np.cross(n, d - a), width, "web", 0.0020)
        for v in across:
            K.patch(p, "web_stitch", at(u, v) + n * 0.0011, unit(b - a), unit(a - d), 0.020, 0.0026, both=True)


def centre_net(p):
    """From the head restraint to an arm that hangs from the cage's bar in the dash, low enough to look over"""
    front, rear = np.array([-0.122, -0.335, 0.632]), np.array([0.105, 0.560, 0.905])
    foot = front + [0.0, 0.170, -0.300]
    net(p, (front, rear, rear - [0.010, 0.020, 0.420], foot), (0, 0.33, 0.66, 1), (0.02, 0.22, 0.42, 0.62, 0.82, 0.98))
    tie(p, rear, (0.100, HOOP_Y, 0.748))
    tie(p, rear - [0.010, 0.020, 0.420], (0.060, 0.640, 0.318), bar=False)
    tie(p, foot, (-0.098, -0.180, 0.303), bar=False)
    # the arm: a flat alloy bar bolted to the tube, down through the dash's floor, with the latch in its end
    a, b = np.array([-0.128, -0.421, 0.706]), np.array([-0.128, -0.388, 0.618])
    d = unit(b - a)
    M = np.stack([[1.0, 0, 0], np.cross(d, [1.0, 0, 0]), -d], 1)
    M[:, 0] *= np.sign(np.linalg.det(M))
    K.box(p, 0.5 * (a + b), (0.036, 0.0060, np.linalg.norm(b - a) + 0.030), K.BARE, M, r=0.012, bevel=0.0012)
    K.box(p, (a[0], -0.392, 0.6705), (0.060, 0.0060, 0.034), K.NYLON, K.turn("x", 90), r=0.008, bevel=0.0012)          # the slot it comes through
    K.stud(p, b + M[:, 1] * 0.0030 * np.sign(M[1, 1]), M @ K.turn("z", 0 if M[1, 1] > 0 else 180), 0.0090, 0.0060, "stud", 6)
    K.tape(p, np.array([front, 0.5 * (front + b) + [0, 0, -0.002], b + [0, 0.006, 0.002]]), np.cross(unit(b - front), [1.0, 0, 0]), 0.024, "web")
    latch(p, 0.6 * front + 0.4 * b + [0, 0.004, 0], K.turn("z", 90) @ K.turn("y", 14))


def tie(p, a, b, bar=True):
    """The strap from a corner of the net to where it's held: sewn round a tube of the cage, or bolted to the tunnel"""
    a, b = np.array(a, float), np.array(b, float)
    way = unit(b - a)
    side = unit(np.cross(way, [1.0, 0, 0]))
    if bar:
        t = unit(np.array([1.325, 0, 0.88]))                       # the diagonal behind the seats
        n = unit(-way - t * (-way @ t))
        m = np.cross(t, n)
        r = STAY + 0.0016
        ring = np.array([b + (n * np.cos(k) + m * np.sin(k)) * r for k in np.linspace(-2.6, 2.6, 13)])
        K.tape(p, ring, t, 0.024, "web")
        K.tape(p, np.array([a, b + n * (r + 0.001)]), side, 0.024, "web")
        K.patch(p, "web_stitch", a + (b - a) * 0.86, side, way, 0.020, 0.0026, both=True)
        return
    K.tape(p, np.array([a, b]), side, 0.024, "web")
    K.box(p, b, (0.032, 0.0040, 0.036), K.DETAIL, K.turn("x", 90), r=0.006, bevel=0.0008, colour="dark")
    K.stud(p, b + [0, 0, 0.002], K.turn("x", 90), 0.0075, 0.0060, "stud", 6)


def window_net(p, L):
    """Beside the driver's shoulder, behind the view to the mirror: hung between two rods. The lower one lies along the door's edge, from
    a socket on the hoop to one on the front leg. The upper one ends in the red catch on the tube over the pillar: one push and the net falls"""
    _foot, _leg, _rail, run = side_tube(L)
    on_tube = lambda k, v: np.array([np.interp(v, run[:, k], run[:, i]) for i in range(3)])            # where it is v high (k = 2) or this far back (k = 1)
    front, rear = on_tube(2, 0.884), np.array([0.735, HOOP_Y, 0.864])
    at = lambda y: rear + (front - rear) * (rear[1] - y) / (rear[1] - front[1])
    top, back = under_roof(0.640, 0.330, 0.060), under_roof(0.632, 0.660, 0.060)
    net(p, (top, back, at(0.680), at(0.285)), (0, 0.33, 0.66, 1), (0.0, 0.33, 0.66, 1.0))
    tube(p, [front, rear], 0.0055, K.ALLOY, segs=8)
    for q, way, up, ears in ((front, unit(rear - front), unit(on_tube(2, 0.920) - on_tube(2, 0.890)), (0.3, 1.0, 0.1)), (rear, unit(front - rear), np.array([0, 0, 1.0]), (1.0, 0, 0))):
        collar(p, q, up, TUBE, "dark", ears)
        x = unit(np.cross(way, [0, 0, 1.0]))
        K.spin(p, [(TUBE, 0.0095), (TUBE + 0.026, 0.0095), (TUBE + 0.028, 0.0080), (TUBE + 0.028, 0.0055)], np.stack([x, way, np.cross(x, way)], 1), q, segs=12, colour="alloy")
    # the upper rod, and the catch it is held in, between the pillar and the foam on the tube
    held = on_tube(1, 0.190)
    t = unit(on_tube(1, 0.200) - on_tube(1, 0.180))
    collar(p, held, t, TUBE, "dark")
    x = unit(np.cross(t, [0, 0, 1.0]))
    M = np.stack([x, t, np.cross(x, t)], 1)
    c = held + M @ [0, 0.004, -0.036]
    K.box(p, c, (0.026, 0.0560, 0.026), K.DETAIL, M, r=0.006, bevel=0.0022, colour="red")
    K.box(p, c + M @ [0, -0.010, -0.0150], (0.016, 0.0240, 0.008), K.DETAIL, M, r=0.004, bevel=0.0016, colour="black")          # its button
    tube(p, K.bent([back + unit(back - top) * 0.030, top, c + t * 0.026], 0.05), 0.0055, K.ALLOY, segs=8)


def collar(p, at, along, r, colour, clear=(0.3, 1.0, 0.1)):
    """A clamp of two halves round a tube, with its two bolts square to the way `clear`"""
    t = unit(np.asarray(along, float))
    x = unit(np.cross(t, clear))
    M = np.stack([x, t, np.cross(x, t)], 1)
    K.spin(p, [(-0.013, r), (-0.013, r + 0.0045), (-0.0118, r + 0.0056), (0.0118, r + 0.0056), (0.013, r + 0.0045), (0.013, r)], M, at, segs=18, colour=colour, crisp=30)
    for s in (1, -1):
        K.box(p, np.asarray(at) + M @ [s * (r + 0.008), 0, 0], (0.014, 0.0220, 0.012), K.DETAIL, M, r=0.003, bevel=0.0010, colour=colour)
        K.stud(p, np.asarray(at) + M @ [s * (r + 0.0095), 0, 0.006], M @ K.turn("x", 90), 0.0042, 0.0030, "socket", 8)


def latch(p, at, M):
    """A seat belt's kind of latch: a dark housing, its steel tongue, and the red tab to pull"""
    K.box(p, at, (0.042, 0.0130, 0.034), K.DETAIL, M, r=0.006, bevel=0.0020, colour="dark")
    K.box(p, at + M @ [0.028, 0, 0], (0.030, 0.0026, 0.026), K.BARE, M, r=0.004, bevel=0.0006)
    K.tape(p, at + np.array([[-0.004, -0.010, -0.014], [-0.002, -0.006, -0.032], [0.002, 0.002, -0.050]]), (0, 1, 0), 0.016, "red_web")
    K.patch(p, "web_stitch", at + [-0.004, -0.010, -0.010], (0, 1, 0), (0, 0, 1), 0.014, 0.0030, both=True)
