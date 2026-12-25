"""
Overhead: the escape hatch from inside with its two latches and foam, the vent let into it, whose mouth is in the hatch's
outside (top.py), and the cabin's lamp.
"""
import numpy as np

import blocks as K
from cabin_dash import vent as outlet
from cabin_print import label, opens
from cabin_shell import SKIN
from form import TOPV, land
from panels import BASE
from skin import Part
from smooth import unit

VENT_Y = 0.405                      # under the mouth's deep end


def under(x, y, d):
    """The place d under the roof's paint, and its frame: x to the driver's left, y down into the cabin, z towards the nose"""
    q = land(BASE, TOPV, np.array([[x, y]]))
    n = -unit(BASE.normal(q)[0])
    z = unit(np.array([0, -1.0, 0]) - n * -n[1])
    return q[0] + n * d, np.stack([np.cross(n, z), n, z], 1)


def build(P, L):
    p = P["cabin_roof"] = Part("interior_roof")
    vent(p)
    hatch(p)
    lamp(p)


def vent(p):
    """A box under the hatch with a round nozzle to aim at the face, and the slide that shuts it"""
    c, M = under(0.0, VENT_Y, SKIN + 0.017)
    K.box(p, c, (0.210, 0.0260, 0.120), K.CARBON, M, r=0.018, bevel=0.0060)
    outlet(p, c + M @ [0.045, 0.0125, -0.004], M, 0, r=0.0360)
    K.box(p, c + M @ [-0.055, 0.0135, -0.004], (0.058, 0.0030, 0.030), K.NYLON, M, r=0.006, bevel=0.0010)
    K.box(p, c + M @ [-0.066, 0.0180, -0.004], (0.012, 0.0080, 0.024), K.ALLOY, M, r=0.004, bevel=0.0014)
    label(p, "air", M @ K.turn("y", 180), c + M @ [-0.055, 0.0132, -0.038], 0.044)
    for x in (-0.094, 0.094):
        for z in (-0.048, 0.048):
            K.stud(p, c + M @ [x, 0.0130, z], M, 0.0050, 0.0016, "socket_black", 8, "dark")


def hatch(p):
    """Its latches, one each side at the rear; the hinge at the front; and a pad where a helmet could touch"""
    for s in (1, -1):
        c, M = under(s * 0.185, 0.640, SKIN + 0.006)
        K.box(p, c + M[:, 1] * 0.003, (0.040, 0.0060, 0.110), K.ALLOY, M, r=0.008, bevel=0.0014)
        K.spin(p, [(0.006, 0.011), (0.016, 0.011), (0.017, 0.009)], M, c + M @ [0, 0, 0.034], segs=14, colour="dark", face="socket_black")
        K.box(p, c + M @ [0, 0.0150, -0.006], (0.020, 0.0060, 0.076), K.DETAIL, M, r=0.008, bevel=0.0018, colour="red")
        for z in (-0.047, 0.048):
            K.stud(p, c + M @ [0.012 * s, 0.0060, z], M, 0.0042, 0.0026, "socket", 8)
        c, M = under(s * 0.150, 0.290, SKIN + 0.006)
        K.box(p, c + M[:, 1] * 0.0025, (0.060, 0.0050, 0.034), K.ALLOY, M, r=0.005, bevel=0.0010)
        K.spin(p, [(-0.026, 0.0055), (0.026, 0.0055)], M @ K.turn("z", 90), c + M @ [0, 0.0070, 0.0], segs=10, colour="alloy")
        for x in (-0.020, 0.020):
            K.stud(p, c + M @ [x, 0.0050, -0.010], M, 0.0042, 0.0026, "socket", 8)
        opens(p, M @ K.turn("y", 180), under(s * 0.105, 0.665, SKIN + 0.0070)[0], 0.070, s > 0)          # the arrow points to its latch
    c, M = under(0.0, 0.575, SKIN + 0.005)
    K.box(p, c + M[:, 1] * 0.009, (0.220, 0.0160, 0.110), K.CLOTH, M, r=0.022, bevel=0.0070)
    K.weave(p)


def lamp(p):
    """A small light over the switch panel, on the lining ahead of the hatch"""
    c, M = under(0.110, 0.205, SKIN + 0.001)
    K.box(p, c + M[:, 1] * 0.006, (0.078, 0.0120, 0.040), K.NYLON, M, r=0.010, bevel=0.0026)
    label(p, "lamp", M, c + M[:, 1] * 0.0121, 0.058)
    for x in (-0.034, 0.034):
        K.stud(p, c + M @ [x, 0.0120, 0], M, 0.0032, 0.0012, "socket_black", 7, "dark")
