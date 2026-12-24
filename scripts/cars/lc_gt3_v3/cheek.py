"""
What is cut into the front of the LC-GT3 v3's form: the cheeks, hollows under the lamps between the snout that carries the oval and
the upright post at each corner, and the step under the bonnet's edge that makes it cast a shadow. form.py takes both off its
views of the nose and the side.
"""
import numpy as np

from smooth import smax, smin, step

SHELL = 0.50                         # the height of the bonnet's edge, which is the front end's shut line
LEDGE, DEEP = 0.428, 0.050           # the edge the cheeks are cut in under, and how deep they are
DOWN = 0.036                         # how far under it they are that deep
SNOUT, FLANK = (0.612, 0.10), 0.070  # half the width of the middle that stays, at the ledge, and how much it gains per metre down; how far past it the cheek is that deep
POST, FACE = (0.892, 0.05), 0.042    # the same for the inner edge of the corner's post
RIDGE = np.array([(0.798, 0.428), (0.738, 0.236)])      # the cheek's floor is folded along this line, from under the lamp's kink down to the mouth
PROUD, FALL = 0.0125, (0.115, 0.225) # how far the fold stands out of the floor, and how fast that falls away from it, to the snout and to the duct


def under(z, x):
    """The face stands this far in under the bonnet's edge (past the line itself, so both panels are cut on smooth ground). The
    step runs out with the bonnet, before the lamps"""
    return 0.011 * step(z, SHELL - 0.0005, SHELL - 0.0032) * step(np.abs(x), 0.592, 0.530)


def across(x, z):
    """Where a point lies past the cheek's three edges, the snout's, the ledge's and the post's: 0 on the edge, 1 where the cheek is at
    its full depth"""
    d, x = LEDGE - z, np.abs(x)
    return (x - SNOUT[0] - SNOUT[1] * d) / FLANK, d / DOWN, (POST[0] + POST[1] * d - x) / FACE


def share(*edges):
    t = edges[0]
    for e in edges[1:]:
        t = smin(t, e, 0.34)
    return smin(smax(t, np.zeros_like(t), 0.14), np.ones_like(t), 0.22)


def past(z, x):
    """How far a point lies past the fold, to the outside, square to it"""
    t = np.diff(RIDGE, axis=0)[0] / np.linalg.norm(np.diff(RIDGE, axis=0))
    return -(np.abs(x) - RIDGE[0, 0]) * t[1] + (z - RIDGE[0, 1]) * t[0]


def nose(z, x):
    d = np.clip(past(z, x), -0.16, 0.13)
    return (DEEP - PROUD + smax(FALL[1] * d, -FALL[0] * d, 0.0022)) * share(*across(x, z)) + under(z, x)


def side(y, z):
    """Behind the post the side is cut in too, and comes out again to the wheel opening; the dive planes stand in it"""
    return DEEP * share((LEDGE - z) / DOWN) * step(y, -1.77, -2.01)
