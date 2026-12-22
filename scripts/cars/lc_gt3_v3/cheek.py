"""
What is cut into the front of the LC-GT3 v3's form: the cheeks, hollows under the lamps and beside the oval, and the step under
the bonnet's edge that makes it cast a shadow. form.py takes both off its views of the nose and the side.
"""
import numpy as np

from smooth import smax, smin, step

SHELL = 0.50                         # the height of the bonnet's edge, which is the front end's shut line
LEDGE, DEEP = 0.436, 0.050           # the edge the cheeks are cut in under, and how deep they are
STEEP = (0.045, 0.036)               # how far past their edges they are that deep: sideways, down
SNOUT = (0.600, 0.10)                # half the width of the middle that stays, at the ledge, and how much it gains per metre down


def under(z):
    """The face stands this far in under the bonnet's edge (past the line itself, so both panels are cut on smooth ground)"""
    return 0.011 * step(z, SHELL - 0.0005, SHELL - 0.0032)


def across(x, z):
    """Where a point lies past the cheek's two edges, the snout's and the ledge's: 0 on the edge, 1 where it is at full depth"""
    return (np.abs(x) - SNOUT[0] - SNOUT[1] * (LEDGE - z)) / STEEP[0], (LEDGE - z) / STEEP[1]


def share(x, z):
    u, v = across(x, z)
    t = smin(u, v, 0.16)
    return smin(smax(t, np.zeros_like(t), 0.14), np.ones_like(t), 0.22)


def nose(z, x):
    return DEEP * share(x, z) + under(z)


def side(y, z):
    return DEEP * share(np.full_like(z, 0.95), z) * step(y, -1.77, -2.01) + 0.6 * under(z) * (y < -1.35)
