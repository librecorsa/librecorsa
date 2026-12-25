"""
The dash's shape as one section that changes across the car: a flocked top that falls away from the glass and rises in a long
hood over the driver's display, a brow with a rolled lip, and a carbon face set back under it that turns in under the dash.

Nothing here stands higher than 7.2 degrees under the driver's level gaze: over it are the bonnet and the wings' crests.
"""
import math

import numpy as np

from smooth import smax, step, unit

HOOD_X, HOOD_TOP, HOOD_FALL = 0.362, 0.8760, 0.135       # its middle, its crest at the brow, and how fast it falls forwards
ENDS = 0.835                                             # the dash is this wide either side of the middle
UNDER_Z = 0.670
JOINTS = (0.548, 0.182, -0.150, -0.512)                  # where the face is split into panels
TOP_ROWS, FLOCK_ROWS, FACE_TOP, FACE_FOOT = 11, 18, 18, 24          # rows of the section: how many are the top, where the flock ends, the face


def hood(x):
    return step(np.abs(np.asarray(x, float) - HOOD_X), 0.168, 0.106)


def brow_y(x):
    """The dash's edge towards the driver: it draws forward to the doors at its ends"""
    return -0.302 - 0.075 * step(np.abs(x), 0.62, 0.82) + 0.010 * hood(x)


class Dash:
    def __init__(self, L):
        self.foot = np.concatenate([L["screen_foot"], [[0.750, -0.318, 0.868], [0.840, -0.300, 0.868]]])

    def front(self, x):
        """Where the top meets what hangs from the glass"""
        ax = np.abs(x)
        y1 = brow_y(x)
        y = np.interp(ax, self.foot[:, 0], self.foot[:, 1]) - 0.010
        return np.minimum(y, y1 - 0.040), np.interp(ax, self.foot[:, 0], self.foot[:, 2]) - 0.032

    def low(self, x):
        return 0.024 * step(np.abs(x), 0.68, 0.78)       # its ends stay under the wings' skin

    def top(self, x, y):
        """The height of the flocked top"""
        x, y = np.broadcast_arrays(np.asarray(x, float), np.asarray(y, float))
        y0, z0 = self.front(x)
        y1 = brow_y(x)
        t = np.clip((y - y0) / (y1 - y0), 0, 1)
        base = z0 + (0.824 - z0) * (1 - (1 - t) ** 1.8)
        line = HOOD_TOP - (y1 - y) * HOOD_FALL - 1.6 * np.maximum(-0.50 - y, 0) ** 2 * 4
        return base + hood(x) * smax(line - base, np.zeros_like(base), 0.010) * step(t, 0.0, 0.62) - self.low(x)

    def section(self, x):
        """The section at each x: rows of points from the glass, over the brow and down the face to the firewall"""
        x = np.atleast_1d(np.asarray(x, float))
        y0, _z0 = self.front(x)
        y1, h = brow_y(x), hood(x)
        T = 0.024 - 0.0125 * h                           # how thick the brow is, and how round
        R = 0.0105 - 0.0055 * h
        rows = [(y, self.top(x, y)) for y in (y0 + (y1 - R - y0) * t for t in np.linspace(0, 1, TOP_ROWS))]
        zt = rows[-1][1] - R
        slope = 0.10 * h
        for a in np.radians((30, 60, 90)):
            rows.append((y1 - R + R * math.sin(a), zt + R * math.cos(a)))
        zb = rows[TOP_ROWS - 1][1] - T
        r = np.minimum(R, 0.0045)
        rows += [(y1, zb + r), (y1 - 0.3 * r, zb + 0.3 * r), (y1 - r, zb), (y1 - 0.024, zb - 0.024 * slope)]
        assert len(rows) == FLOCK_ROWS
        # the face: up behind the lip, then down, leaning away towards its foot
        rows += [(y1 - 0.024, zb - 0.024 * slope + 0.0015), (y1 - 0.044, zb - 0.044 * slope), (y1 - 0.0495, zb - 0.0495 * slope - 0.006), (y1 - 0.052, 0.5 * (zb + 0.690)), (y1 - 0.058, np.full_like(x, 0.700)), (y1 - 0.064, np.full_like(x, 0.684)),
                 (y1 - 0.080, np.full_like(x, UNDER_Z)), (np.full_like(x, -0.930), np.full_like(x, UNDER_Z - 0.004))]
        return np.stack([np.stack([x, y, z], 1) for y, z in rows])

    def on_face(self, x, z):
        """A point of the face at height z, and the face's normal there (towards the driver)"""
        S = self.section([x])[:, 0]
        F = S[FACE_TOP + 1:FACE_FOOT]
        y = np.interp(-z, -F[:, 2], F[:, 1])
        k = min(max(int(np.searchsorted(-F[:, 2], -z)), 1), len(F) - 1)
        d = F[k] - F[k - 1]
        return np.array([x, y, z]), unit(np.array([0.0, -d[2], d[1]]))

    def on_top(self, x, y):
        """A point of the top, and its normal"""
        e = 1e-3
        z = float(self.top(x, y))
        n = np.array([-(float(self.top(x + e, y)) - float(self.top(x - e, y))) / (2 * e), -(float(self.top(x, y + e)) - float(self.top(x, y - e))) / (2 * e), 1.0])
        return np.array([x, y, z]), unit(n)
