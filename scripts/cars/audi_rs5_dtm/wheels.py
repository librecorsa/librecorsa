"""The RS 5 DTM's wheels: 12 x 18 and 13 x 18 inch centre-lock forged rims with ten slim spokes, 300/680-18 and
320/710-18 slicks, carbon discs, six-piston callipers. The mesh tools and the tyre are the LC-GT3's (lc_gt3_wheels.py)."""
from __future__ import annotations

import math

import lc_gt3_wheels as W

DISC_R = {"F": 0.190, "R": 0.1775}
CALIPER_ANG = {"F": 28.0, "R": 152.0}      # behind the axle at the front, ahead of it at the rear


class SlimTen(W.Face):
    """Ten spokes evenly spaced, in pairs that part from five roots at the hub"""
    PAIRS = 5
    HALF_ANGLE = math.radians(17.6)
    R_ROOT, R_TIP = 0.050, 0.214
    W_ROOT, W_TIP = 0.0245, 0.0150
    R_FI, R_WI, R_WO = 0.062, 0.079, 0.2075
    RHO_C, RHO_O, RHO_H = 0.0055, 0.010, 0.010
    CHAMFER = 0.0022
    CROWN = 0.0016


def setup():
    """The LC-GT3's wheel builder with this car's parts: the same open face front and rear"""
    W.Face, W.DishFace = SlimTen, SlimTen
    W.DISC_R = DISC_R
    W.CALIPER_ANG = CALIPER_ANG
    return W
