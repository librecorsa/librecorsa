"""Small turned things stood on the body's skin, in the plain colours of the outside's sheet (exterior_print.py)."""
import numpy as np

import exterior_print as X
from form import land
from panels import BASE
from skin import Part
from smooth import unit
from turned import disc_cap, revolve

SHEET = X.SHEET


def spot(fam, at, up=(0.0, 1.0, 0.0), form=BASE):
    """A place on the skin: the point, and axes there as columns, out of the skin, along `up`, and across"""
    c = land(form, fam, np.array([at], float))[0]
    n = form.normal(c[None])[0]
    u = unit(np.asarray(up, float) - n * (np.asarray(up, float) @ n))
    return c, np.stack([n, u, np.cross(n, u)], 1)


def stood(p, at, make):
    """What `make(q)` turns about the x axis, stood on a place from spot()"""
    c, M = at
    q = Part("tmp")
    make(q)
    return p.merge(q.moved(M, c))


def spun(q, prof, segs, colour, crisp=30.0):
    """A turned piece in one of the sheet's plain colours, or in a material of its own"""
    if colour in X.PLAIN:
        return X.dyed(q, colour, lambda t: revolve(t, prof, segs, SHEET, crisp=crisp))
    return revolve(q, prof, segs, colour, crisp=crisp)


def lid(q, x, r, segs, colour):
    if colour in X.PLAIN:
        return X.dyed(q, colour, lambda t: disc_cap(t, x, r, segs, SHEET))
    return disc_cap(q, x, r, segs, colour)
