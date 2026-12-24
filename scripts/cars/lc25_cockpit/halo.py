"""The halo: one even hoop, and the pillar in front of the driver as a part of its own, so the game can leave it out of the
driver's view. The hoop is whole under the pillar's top, and the pillar's ends flow into the hoop and the cowl."""
import numpy as np
from scipy.interpolate import CubicSpline
from scipy.spatial import cKDTree

from shapes import Part, frames, grid, join, smin, smooth_path, solid, unit

RADIUS = 0.0265                     # the hoop's tube with its fairing
# The hoop's centre line on the car's left, from the front to where it lands behind the driver
HOOP = [(0, .884, .2880), (.060, .8832, .2820), (.120, .8802, .2620), (.180, .8745, .2270), (.235, .8660, .1800), (.285, .8555, .1200), (.318, .8450, .0550),
        (.3345, .8330, -.0150), (.3400, .8200, -.0900), (.3420, .8050, -.1700), (.3425, .7900, -.2500), (.3420, .7740, -.3300), (.3400, .7580, -.4050)]
# The pillar's centre line, from the hoop down to the cowl, and its section across that line: half width, half length
PILLAR = [(0, .8800, .3020), (0, .8765, .3420), (0, .8650, .3900), (0, .8360, .4400), (0, .7930, .4990), (0, .7450, .5600), (0, .6980, .6150), (0, .6700, .6470)]
HALF_WIDTH = .0118
TAPER = (0, 420, 1199), (.010, .031, .034)                   # half its length, from the hoop to the cowl


def hoop_line():
    p = np.array(HOOP)
    full = np.vstack([p[:0:-1] * [-1, 1, 1], p])
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(full, axis=0), axis=1))]
    return CubicSpline(s, full)(np.linspace(0, s[-1], 3000))


class Hoop:
    def __init__(self):
        self.line = hoop_line()
        self.tree = cKDTree(self.line)

    def tube(self, p):
        d, _ = self.tree.query(p)
        return d - RADIUS

    def __call__(self, p):
        """The tube and, behind the driver, the legs it stands on, blended into it, with their flanges on the body"""
        q = np.abs(p * [1, 0, 0]) + p * [0, 1, 1]
        leg = rounded(q - [.3405, .776, -.250], [.0205, .040, .148], .019)
        flange = rounded(q - [.3405, .7475, -.255], [.034, .0065, .168], .006)
        return smin(smin(self.tube(p), leg, .030), flange, .022)


def rounded(p, half, r):
    d = np.abs(p) - (np.asarray(half) - r)
    return np.linalg.norm(np.maximum(d, 0), axis=1) + np.minimum(d.max(1), 0) - r


class Pillar:
    def __init__(self):
        self.line = smooth_path(PILLAR, 1200)
        self.way = unit(np.gradient(self.line, axis=0))
        self.tree = cKDTree(self.line[:, 1:])

    def __call__(self, p):
        """A slim aerofoil across the pillar's line: round in front, drawn out behind"""
        _, i = self.tree.query(p[:, 1:])
        t = self.way[i]
        off = p[:, 1:] - self.line[i, 1:]
        ahead = off[:, 0] * t[:, 2] - off[:, 1] * t[:, 1]
        ahead = np.copysign(np.linalg.norm(off, axis=1), ahead)              # (past the line's ends the section closes round them)
        long = np.interp(i, TAPER[0], TAPER[1]) * np.where(ahead > 0, 1.0, 1.10)
        k = np.sqrt((p[:, 0] / HALF_WIDTH) ** 2 + (ahead / long) ** 2)
        g = np.sqrt((p[:, 0] / HALF_WIDTH ** 2) ** 2 + (ahead / long ** 2) ** 2)
        return k * (k - 1) / np.maximum(g, 1e-6)                           # (close to the distance near the surface)


def hoop_front(hoop, z_end):
    """The hoop's round front as an even sheet, finer than the pillar's ends need to lie on it without gaps"""
    line = hoop.line[hoop.line[:, 2] > z_end]
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))]
    line = np.stack([np.interp(np.linspace(0, s[-1], 73), s, line[:, k]) for k in range(3)], 1)
    _, side, up = frames(line)
    a = np.linspace(0, 2 * np.pi, 28, endpoint=False)
    return grid(line[:, None] + RADIUS * (side[:, None] * np.cos(a)[None, :, None] + up[:, None] * np.sin(a)[None, :, None]), "black", close=True, crease=180)


def build(cowl):
    """(hoop, pillar) as parts; `cowl(x, z)` is the body's height under the pillar's foot"""
    hoop, bare = Hoop(), Pillar()
    legs = solid(hoop, (-.39, .735, -.435), (.39, .925, -.02), .006, 2000, keep=lambda c: (c[:, 1] > .7435) & (c[:, 2] < -.050))
    ring = join([hoop_front(hoop, -.100), legs])                              # (they overlap: the legs' own edge is ragged)

    def ground(p):
        return (p[:, 1] - cowl(p[:, 0], p[:, 2])) * .985

    def pillar(p):
        wide = np.interp(p[:, 1], [.880, .904], [.055, .014])               # (a wide sweep under the hoop, none over it)
        return smin(smin(bare(p), hoop.tube(p), wide), ground(p), .036)

    # The blended surface runs on over the hoop and the cowl; the pillar is the part that stands clear of both
    post = solid(pillar, (-.12, .655, .20), (.12, .930, .76), .004, 4000)
    return ring, trimmed(post, lambda p: np.minimum(hoop.tube(p), ground(p)) - .0003)


def trimmed(part, clear):
    """The part where `clear` is positive, its triangles cut along the edge"""
    h, pos, nrm, tri = clear(part.pos), [part.pos], [part.nrm], []
    base = len(part.pos)
    for t in part.tri:
        up = h[t] >= 0
        if up.all():
            tri.append(t)
        elif up.any():
            k = int(np.argmax(up)) if up.sum() == 1 else int(np.argmin(up))
            a, b, c = t[k], t[(k + 1) % 3], t[(k + 2) % 3]
            for q in (b, c):
                w = h[a] / (h[a] - h[q])
                pos.append(part.pos[None, a] * (1 - w) + part.pos[None, q] * w)
                nrm.append(unit(part.nrm[None, a] * (1 - w) + part.nrm[None, q] * w))
            tri += [[a, base, base + 1]] if up.sum() == 1 else [[base, b, c], [base, c, base + 1]]
            base += 2
    used, tri = np.unique(np.array(tri), return_inverse=True)
    return Part(np.vstack(pos)[used], np.vstack(nrm)[used], np.zeros((len(used), 2)), tri.reshape(-1, 3))
