"""
The switch panel at the driver's right knee, on its console over the tunnel: what the game or a real GT3 car switches, in four
framed groups and a row of knobs. Where everything sits and what is printed beside it is in cabin_print.py (PANEL, KNOBS).
"""
import math

import numpy as np

import blocks as K
import cabin_print as Q
from cabin_dash import looking, wound
from milled import inset, slab
from skin import Part, tube

TOWER = dict(at=np.array([0.062, -0.030, 0.612]), left=17.0, tilt=46.0)
FACE_Y = 0.0030                                 # the plate's face stands this far over the housing's edge
I = np.eye(3)


def build(P, L):
    p = P["cabin_switches"] = Part("interior_switches")
    M, at = looking(TOWER["left"], TOWER["tilt"]), TOWER["at"]
    w, h = (v * 1e-3 for v in Q.FACE)
    t = Part("panel")
    outline = wound(K.plaque(w, h, 0.012, 15.0))
    slab(t, [outline], -0.0300, 0.0004, K.CARBON, bevel=0.0016, front=False, back=False)
    first = len(t.V)
    slab(t, [inset(outline, 0.0030)], -0.0040, FACE_Y, K.PRINT, edge=K.ALLOY, bevel=0.0010, bevel_material=K.BARE, back=False)
    for i in range(first, len(t.V)):
        t.U[i] = Q.on_panel(t.V[i][:, 0], t.V[i][:, 2])
    for x in (0.0825, -0.0825):
        for z in (0.1325, 0.045, -0.050, -0.1325):
            K.stud(t, (x, FACE_Y, z), I, 0.0030, 0.0013, "socket", 10, turned=900 * x + 3000 * z)
    for name, (_c, _z0, _z1, z, _zl, items) in Q.PANEL.items():
        kinds = [k for _t, k, _colour, _on in items]
        for x, (_text, kind, colour, on) in zip(Q.COLUMNS, items):
            {"toggle": toggle, "covered": covered, "start": start, "key": key}[kind](t, x * 1e-3, z * 1e-3, colour, on)
        # a bent rod either side of each toggle, so that a knee or a glove can't throw it
        where = sorted({round(x + s * 9.5, 1) for x, k in zip(Q.COLUMNS, kinds) if k == "toggle" for s in (1, -1)})
        for x in where:
            guard(t, x * 1e-3, z * 1e-3)
    for name, (x, _scale, now) in Q.KNOBS.items():
        knob(t, x * 1e-3, Q.KNOB_Z * 1e-3, Q.knob_angle(name, now))
    p.merge(t.moved(M, at))
    console(p, M, at, outline)


def console(p, M, at, outline):
    """The housing behind the panel, which runs down into a foot on the tunnel"""
    back = lambda k, y: at + np.stack([outline[:, 0] * k, np.full(len(outline), y), outline[:, 1] * k], 1) @ M.T
    foot = lambda k, z, dy=0.0: np.stack([-0.030 + outline[:, 0] * k * 0.94, 0.000 + dy - outline[:, 1] * k * 0.92, np.full(len(outline), z)], 1)
    a, b = back(0.955, -0.045), foot(0.90, 0.400)
    K.loft(p, [back(1.0, -0.0285), back(0.985, -0.0350), a, 0.62 * a + 0.38 * b, 0.25 * a + 0.75 * b, foot(0.92, 0.345), foot(1.0, 0.312), foot(1.06, 0.302)], K.CARBON)
    # a flange screwed to the tunnel
    for x, y in ((0.052, 0.105), (0.052, -0.105), (-0.112, 0.105), (-0.112, -0.105)):
        K.stud(p, (x, y, 0.3015), K.turn("x", 90), 0.0050, 0.0030, "socket", 10)


def toggle(t, x, z, _colour, on):
    """A bat-handled switch in its nut"""
    K.spin(t, [(0, 0.0074), (0.0026, 0.0074), (0.0030, 0.0068)], I, (x, FACE_Y, z), segs=6, colour="alloy", crisp=25)
    K.spin(t, [(0.0030, 0.0052), (0.0062, 0.0052), (0.0070, 0.0044), (0.0070, 0.0)], I, (x, FACE_Y, z), segs=12, colour="alloy", crisp=25)
    s = 1 if on else -1
    d = np.array([0, math.cos(math.radians(16)), s * math.sin(math.radians(16))])
    a = np.array([x, FACE_Y + 0.0055, z])
    first = len(t.V)
    tube(t, np.array([a + d * k for k in (0, 0.0060, 0.0130, 0.0165, 0.0178)]), [0.0018, 0.0020, 0.0033, 0.0030, 0.0014], K.DETAIL, segs=8)
    K.coloured(t, first, "alloy")


def guard(t, x, z):
    y = FACE_Y
    tube(t, np.array([(x, y - 0.001, z - 0.0125), (x, y + 0.0125, z - 0.0125), (x, y + 0.0165, z - 0.0085), (x, y + 0.0165, z + 0.0085), (x, y + 0.0125, z + 0.0125), (x, y - 0.001, z + 0.0125)]), 0.00125, K.BARE, segs=6, caps=False)


def covered(t, x, z, colour, _on):
    """The fire switch: a red cover on a hinge, to lift before the switch under it can be thrown"""
    y = FACE_Y
    K.box(t, (x, y + 0.0012, z), (0.0215, 0.0024, 0.0265), K.DETAIL, r=0.002, bevel=0.0005, colour="dark")
    prof = [(12.0, 2.0, 1.0), (12.0, 13.0, 3.5), (4.0, 17.5, 4), (-9.0, 16.0, 3), (-12.5, 9.5, 2.5), (-12.5, 2.0, 1.0)]        # seen from the side: (z, y)
    q = Part("cover")
    loop = wound(K.W.fillet(prof, 25))
    slab(q, [loop], -0.0085, 0.0085, K.DETAIL, bevel=0.0012)
    K.coloured(q, 0, colour)
    t.merge(q.moved([[0, 1.0, 0], [0, 0, 1.0], [1.0, 0, 0]], (x, y, z)))
    first = len(t.V)
    tube(t, [(x - 0.0108, y + 0.0042, z + 0.0125), (x + 0.0108, y + 0.0042, z + 0.0125)], 0.0019, K.DETAIL, segs=8)
    K.coloured(t, first, "alloy")
    for k in (0, 1, 2):
        K.brick(t, (x, y + 0.0147 - 0.0024 * k, z - 0.0112 - 0.0007 * k), (0.0130, 0.0010, 0.0022), K.DETAIL, K.turn("x", 28), colour=colour)


def start(t, x, z, colour, _on):
    """The starter's button: a wide lit cap in a steel collar"""
    c = (x, FACE_Y, z)
    K.spin(t, [(0, 0.0125), (0.0046, 0.0125), (0.0060, 0.0112), (0.0060, 0.0102), (0.0024, 0.0098)], I, c, segs=28, colour="alloy", crisp=25)
    K.spin(t, [(0.0022, 0.0096), (0.0078, 0.0096), (0.0088, 0.0086), (0.0084, 0.0060), (0.0080, 0.0)], I, c, segs=24, colour=colour, crisp=50)


def key(t, x, z, colour, _on):
    """A lit push key in a black frame"""
    K.box(t, (x, FACE_Y + 0.0012, z), (0.0215, 0.0024, 0.0165), K.DETAIL, r=0.0025, bevel=0.0007, colour="black", back=False)
    K.box(t, (x, FACE_Y + 0.0034, z), (0.0180, 0.0048, 0.0130), K.DETAIL, r=0.0018, bevel=0.0010, colour=colour, back=False)


def knob(t, x, z, turn):
    c = (x, FACE_Y, z)
    K.spin(t, [(0, 0.0112), (0.0012, 0.0112), (0.0020, 0.0104), (0.0020, 0.0092)], I, c, segs=24, colour="dark", crisp=25)
    K.spin(t, [(0.0020, 0.0094), (0.0135, 0.0094), (0.0150, 0.0082)], I, c, segs=24, strip="knurl", crisp=30)
    K.spin(t, [(0.0150, 0.0082), (0.0146, 0.0050), (0.0146, 0.0)], I, c, segs=20, colour="dark", crisp=30)
    M = K.turn("y", -math.degrees(turn))
    K.brick(t, np.array(c) + M @ [0, 0.0152, 0.0048], (0.0016, 0.0006, 0.0076), K.DETAIL, M, colour="white")
